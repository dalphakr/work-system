import type postgres from "postgres";
import {
  referenceCheckTrigger,
  trackedRelation,
  trackingFence,
  trackingFunctions,
} from "./original-row-tracker.ts";
import { OriginalInsertError } from "./original-writer.ts";
import { relation } from "./row-preview.ts";
import { checkSchema } from "./sql-policy.ts";

// Internal only. Callers hold the DDL fence and the target's access
// exclusive lock. Bootstrapping the global fence remains an Owner operation.
export async function installProductRowTriggers(
  c: postgres.ISql,
  t: { schema: string; table: string },
  oid: string,
) {
  checkSchema(t.schema, false);
  const name = relation(t);
  const target =
    await c`select current_setting('role') as role, exists(select from pg_attribute a where a.attrelid=r.oid and a.attnum>0 and not a.attisdropped and a.atttypid='timestamptz'::regtype) as timestamp from pg_class r join pg_namespace n on n.oid=r.relnamespace where r.oid=${oid}::oid and n.nspname=${t.schema} and r.relname=${t.table}
   and r.relkind='r' and r.relowner='ws_sql_writer'::regrole and not exists(select from pg_trigger tg where tgrelid=r.oid and not ${referenceCheckTrigger(c)})`;
  const caller = target[0];
  const functions = await trackingFunctions(c);
  if (!caller || !functions || !(await trackingFence(c, functions.invalidate)))
    throw new OriginalInsertError("sql_setup_required");
  if (caller.timestamp && !functions.timestamp && !functions.wider)
    throw new OriginalInsertError("sql_setup_required");
  const follower = functions.wider
    ? "follow_original_row_v3"
    : caller.timestamp
      ? "follow_original_row_v2"
      : "follow_original_row";
  await c`reset role`;

  await c.unsafe(
    "create trigger ws_original_row_watch after update or delete on " +
      name +
      " for each row execute function work_system_internal." +
      follower +
      "()",
  );
  await c.unsafe(
    "create trigger ws_original_row_truncate after truncate on " +
      name +
      " for each statement execute function work_system_internal." +
      follower +
      "()",
  );
  for (const trig of ["ws_original_row_watch", "ws_original_row_truncate"])
    await c.unsafe(`alter table ${name} enable always trigger ${trig}`);
  if (!(await trackedRelation(c, oid)))
    throw new OriginalInsertError("sql_setup_required");
  await c`select set_config('role',${caller.role},true)`;
}
