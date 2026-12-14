import { createHash } from "node:crypto";
import { workspaces } from "@work-system/db/schema/account";
import {
  type BuiltinSchemaSnapshot,
  builtinRdbStructureCache as cache,
} from "@work-system/db/schema/builtin-rdb";
import { eq, sql } from "drizzle-orm";
import { type CommandContext, CommandError } from "../../registry.ts";
import { readableBuiltin } from "./builtin-access.ts";
import { reconcileTableChannels } from "./table-channel-identity.ts";

export const refreshIntervalMs = 5 * 60_000;
type Relation = BuiltinSchemaSnapshot["tables"][number];

// Shared by the listing and fixed metadata reads. Catalog aliases are n and c.
export const listedSchema = sql`n.nspname <> 'information_schema' and not pg_catalog.starts_with(n.nspname::text,'pg_')
       and not pg_catalog.starts_with(n.nspname::text,'work_system_')`;
export const listedRelation = sql`c.relkind in ('r','p','v','m')
        and (n.nspname <> 'work_system' or (c.relkind='v' and c.relname in
          ('members','projects','project_members','channels','threads','issues','pull_requests')))`;

export async function catalog(ctx: CommandContext) {
  // One statement gives the listing and structural signature the same DDL snapshot.
  // Hash catalog fields; never evaluate a user expression to observe a change.
  const rows = await ctx.db.execute<
    Omit<Relation, "name"> & {
      schema_name: string;
      schema_oid: number;
      shape: string;
      name: string | null;
    }
  >(sql`
    select n.nspname as schema_name,n.oid::bigint::float8 as schema_oid,
           c.relname as name,c.oid::bigint::float8 as oid,
           case c.relkind when 'v' then 'view' when 'm' then 'materialized_view' else 'table' end as kind,
           pg_catalog.obj_description(c.oid,'pg_class') as description,
           case when n.nspname <> 'work_system' and c.reltuples >= 0 then floor(c.reltuples::float8) end as estimated_rows,
           md5(jsonb_build_array(c.relkind,c.relpartbound::text,
             (select jsonb_agg(jsonb_build_array(a.attnum,a.attname,a.atttypid,a.atttypmod,a.attnotnull,
                        a.attcollation,a.attidentity,a.attgenerated,d.adbin::text,pg_catalog.col_description(c.oid,a.attnum))
                        order by a.attnum)
                from pg_catalog.pg_attribute a left join pg_catalog.pg_attrdef d on d.adrelid=a.attrelid and d.adnum=a.attnum
               where a.attrelid=c.oid and a.attnum>0 and not a.attisdropped),
             (select jsonb_agg(to_jsonb(k) order by k.oid) from pg_catalog.pg_constraint k where k.conrelid=c.oid),
             (select jsonb_agg(jsonb_build_array(i.relname,to_jsonb(x)-'indcheckxmin') order by x.indexrelid)
                from pg_catalog.pg_index x join pg_catalog.pg_class i on i.oid=x.indexrelid where x.indrelid=c.oid),
             (select w.ev_action::text from pg_catalog.pg_rewrite w where w.ev_class=c.oid and w.rulename='_RETURN')
           )::text) as shape
      from pg_catalog.pg_namespace n left join pg_catalog.pg_class c
        on c.relnamespace=n.oid and ${listedRelation}
     where ${listedSchema}
     order by n.nspname,c.relname
  `);
  const schemas: BuiltinSchemaSnapshot[] = [];
  const hash = createHash("sha256");
  for (const {
    schema_name,
    schema_oid,
    shape,
    name,
    oid,
    kind,
    description,
    estimated_rows,
  } of rows) {
    let schema = schemas.at(-1);
    if (schema?.name !== schema_name) {
      schema = { name: schema_name, tables: [] };
      schemas.push(schema);
      hash.update(JSON.stringify([schema_oid, schema_name]));
    }
    if (name !== null) {
      schema.tables.push({ oid, name, kind, description, estimated_rows });
      hash.update(JSON.stringify([oid, name, kind, description, shape]));
    }
  }
  return { schemas, fingerprint: hash.digest("hex") };
}

export async function observeStructure(
  ctx: CommandContext,
  id: string,
  sqlAvailable: () => Promise<boolean>,
  force: boolean,
) {
  const { db, actor } = ctx;
  const allowed = async () => {
    if (id !== actor.workspaceId || !(await readableBuiltin(ctx, id, false)))
      throw new CommandError("not_found", "Database not found.", 404);
  };
  await allowed();
  const load = async () =>
    (await db.select().from(cache).where(eq(cache.workspaceId, id)))[0];
  const fresh = (row: typeof cache.$inferSelect | undefined) =>
    row && Date.now() - row.fetchedAt.getTime() < refreshIntervalMs;
  if (!force) {
    const row = await load();
    if (row && fresh(row)) return { ...row, changed: false };
  }
  // Use the workspace/event lock first. Concurrent refreshes re-read the committed
  // baseline after the wait, including when the prior refresher rolled back.
  await db
    .select({ id: workspaces.id })
    .from(workspaces)
    .where(eq(workspaces.id, id))
    .for("no key update");
  await allowed();
  const previous = await load();
  if (!force && previous && fresh(previous))
    return { ...previous, changed: false };
  const snapshot = {
    ...(await catalog(ctx)),
    sqlSetupRequired: !(await sqlAvailable()),
    fetchedAt: new Date(Date.now()),
  };
  await db
    .insert(cache)
    .values({ workspaceId: id, ...snapshot })
    .onConflictDoUpdate({ target: cache.workspaceId, set: snapshot });
  const channelsChanged = await reconcileTableChannels(
    ctx,
    id,
    snapshot.schemas,
  );
  const changed =
    channelsChanged ||
    (!!previous && previous.fingerprint !== snapshot.fingerprint);
  const audience = { type: "rdb", id } as const;
  if (changed) await ctx.emit("rdb.schemaChanged", { rdbId: id }, audience);
  if (previous && previous.sqlSetupRequired !== snapshot.sqlSetupRequired)
    await ctx.emit(
      "rdb.updated",
      { rdbId: id, sql_setup_required: snapshot.sqlSetupRequired },
      audience,
    );
  return { ...snapshot, changed };
}

// A settings screen can be the first observer. Keep its initial readiness as
// the baseline for a later Refresh, and always answer get with live readiness.
export async function readSqlSetup(
  ctx: CommandContext,
  id: string,
  sqlAvailable: () => Promise<boolean>,
) {
  const [row] = await ctx.db
    .select({ id: cache.workspaceId })
    .from(cache)
    .where(eq(cache.workspaceId, id));
  if (row) return !(await sqlAvailable());
  return (await observeStructure(ctx, id, sqlAvailable, false))
    .sqlSetupRequired;
}
