// DE-06 / DR-23. Read the approved version under the caller's PR lock. This
// function accepts only its structured definition and never commits separately.
import type { Transaction } from "./index.ts";
import { installProductRowTriggers } from "./install-row-triggers.ts";
import { OrdinaryDdlGuardError } from "./ordinary-ddl-read.ts";
import {
  productForeignKeys,
  trackingFence,
  trackingFunctions,
} from "./original-row-tracker.ts";
import {
  OriginalInsertError,
  type OriginalWriteScope,
  withOriginalWriter,
} from "./original-writer.ts";
import { relation } from "./row-preview.ts";
import { SqlPolicyError } from "./sql-policy.ts";
import { createApprovedTable, type NewTable } from "./table-create-preview.ts";

export {
  OriginalInsertError,
  type OriginalWriteScope,
} from "./original-writer.ts";
export type { NewTable } from "./table-create-preview.ts";

export async function applyOriginalTableCreate(
  tx: Transaction,
  scope: OriginalWriteScope,
  table: NewTable,
): Promise<number> {
  try {
    return await withOriginalWriter(tx, scope, [], async (conn) => {
      const [gate] =
        await conn`select pg_try_advisory_xact_lock(128006,12) as held,
        current_setting('standard_conforming_strings') as strings`;
      if (!gate?.held) throw new OrdinaryDdlGuardError("busy");
      const [ready] = await conn`select
        has_schema_privilege('ws_sql_writer','public','USAGE')
        and has_schema_privilege('ws_sql_writer','public','CREATE')
        and (
          select count(*)=5 from pg_class a join pg_namespace n on n.oid=a.relnamespace
          where n.nspname='work_system_ref'
            and a.relname in ('members','projects','channels','threads','issues')
            and a.relkind='r'
            and has_schema_privilege('ws_sql_writer',n.oid,'USAGE')
            and has_column_privilege('ws_sql_writer',a.oid,'id','REFERENCES')
        ) as ok`;
      if (!ready?.ok)
        throw new OriginalInsertError(
          "sql_setup_required",
          "The original table writer is unavailable.",
        );
      await createApprovedTable(conn, table);
      await conn`select set_config('standard_conforming_strings',${gate.strings}, true)`;
      const name = relation({
        schema: table.schema,
        table: table.definition.name,
      });
      const [created] =
        await conn`select to_regclass(${name})::oid::bigint::float8 as oid`;
      if (!created?.oid) throw new OriginalInsertError("conflict");
      const columns = table.definition.columns;
      const expected = columns.flatMap((c) =>
        c.references?.schema === "work_system"
          ? [
              {
                column: c.name,
                anchor: c.references.table,
                action: c.references.onDelete,
              },
            ]
          : [],
      );
      // DE-13 5-1: original row tracking does not support self-referencing tables.
      // Their creation and approved inserts still commit in the same transaction.
      const selfReference = columns.some(
        ({ references }) =>
          references?.schema === table.schema &&
          references.table === table.definition.name,
      );
      if (!selfReference && columns.some((c) => c.primaryKey || c.unique)) {
        // P-279: track every keyed table the product creates, including ones
        // that refer to other user tables (③). Without the global fence yet,
        // the server's tracking pass attaches it later.
        const functions = await trackingFunctions(conn);
        if (functions && (await trackingFence(conn, functions.invalidate))) {
          const [eligible] = await conn`with actual as (
            select column_name::text,anchor::text,case confdeltype when 'n' then 'SET NULL' else 'CASCADE' end as action
            from (${productForeignKeys(conn)}) fk where fk.conrelid=${created.oid}::oid),
          approved as (select * from jsonb_to_recordset(${JSON.stringify(expected)}::text::jsonb)
            as x("column" text,anchor text,action text))
          select not exists((select * from approved except all select * from actual)
            union all (select * from actual except all select * from approved))
            and not exists(select from pg_attribute a join pg_type t on t.oid=a.atttypid where a.attrelid=${created.oid}::oid and a.attnum>0 and not a.attisdropped
              and ((case when ${Boolean(functions.wider)} then t.typtype<>'e' and a.atttypid not in ('bool'::regtype,'int2'::regtype,'int4'::regtype,'int8'::regtype,
                  'float4'::regtype,'float8'::regtype,'numeric'::regtype,'text'::regtype,'bpchar'::regtype,'varchar'::regtype,'date'::regtype,'time'::regtype,
                  'timestamp'::regtype,'timestamptz'::regtype,'interval'::regtype,'uuid'::regtype,'json'::regtype,'jsonb'::regtype)
                else a.atttypid not in ('int2'::regtype,'int4'::regtype,'int8'::regtype,'text'::regtype,'uuid'::regtype,'bool'::regtype,'timestamptz'::regtype) end)
                -- Witness keys compare rendered JSON; these renderings are not stable keys.
                or a.atttypid in ('timestamptz'::regtype,'interval'::regtype,'json'::regtype,'jsonb'::regtype)
                  and exists(select from pg_constraint k where k.conrelid=a.attrelid and k.contype in ('p','u') and a.attnum=any(k.conkey))))
            as supported`;
          if (eligible?.supported)
            await installProductRowTriggers(
              conn,
              { schema: table.schema, table: table.definition.name },
              String(created.oid),
            );
        }
      }
      return created.oid;
    });
  } catch (error) {
    if (error instanceof SqlPolicyError)
      throw new OriginalInsertError("conflict", error.message);
    if (
      error instanceof Error &&
      "code" in error &&
      typeof error.code === "string"
    ) {
      if (error.code === "55P03") throw new OrdinaryDdlGuardError("busy");
      if (/^(22|23|42)/.test(error.code) && error.code !== "42501")
        throw new OriginalInsertError("conflict");
    }
    throw error;
  }
}
