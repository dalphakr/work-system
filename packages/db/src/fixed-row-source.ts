// Fixed browsing of heap tables and signed product views. Ordinary views use
// the restricted read lease; materialized views also require safe provenance.

import type { SQL } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
import { PostgresJsSession } from "drizzle-orm/postgres-js";
import { parse } from "libpg-query";
import type postgres from "postgres";
import {
  externalReadGeneration,
  isExternalProductTransaction,
} from "./external-read.ts";
import type { Transaction } from "./index.ts";
import {
  lockOrdinaryDdl,
  withCheckedOrdinaryDdlRead,
} from "./ordinary-ddl-read.ts";
import { ReadCatalog, UnprovedRead, unproved } from "./read-catalog.ts";
import { quote } from "./row-preview.ts";
import { bindFixedRowViewer, type PluginSqlView } from "./user-sql.ts";

export { bindFixedRowViewer, UnprovedRead };

type Target = { schema: string; table: string };

async function checkSource(
  c: postgres.ISql,
  target: Target,
  seen: Set<number>,
): Promise<{ oid: number; scoped: boolean }> {
  const { schema, table } = target;
  if (schema === "information_schema" || /^(pg_|work_system_)/.test(schema))
    unproved();
  if (schema === "work_system") {
    const verified = await new ReadCatalog(c, ["pg_catalog"]).relation([
      schema,
      table,
    ]);
    return { oid: verified.id, scoped: true };
  }
  const [r] = await c<
    { oid: number; kind: string; definition: string | null }[]
  >`
    select t.oid,t.relkind as kind,case when t.relkind in ('v','m') then pg_get_viewdef(t.oid) end as definition
    from pg_class t join pg_namespace n on n.oid=t.relnamespace
    where n.nspname::text=${schema} and t.relname::text=${table}
      and t.relkind in ('r','v','m') and not t.relrowsecurity
      and has_schema_privilege(n.oid,'USAGE') and has_table_privilege(t.oid,'SELECT')
      and (t.relkind='v' or t.relam=(select oid from pg_am where amname='heap'))
      and not exists(select from pg_inherits where inhparent=t.oid)
      and not exists(select from pg_attribute a join pg_type ty on ty.oid=a.atttypid
        where a.attrelid=t.oid and a.attnum>0 and not a.attisdropped and
          (a.attgenerated='v' or a.attcollation<>ty.typcollation or (ty.oid not in
           (16,17,20,21,23,25,114,700,701,1042,1043,1082,1083,1114,1184,1186,1700,2950,3802)
           and not (ty.typtype='e' and exists(select from pg_namespace tn where tn.oid=ty.typnamespace
             and tn.nspname !~ '^(pg_|work_system)' and tn.nspname<>'information_schema')))))
      and not exists(select from pg_index i join pg_class ix on ix.oid=i.indexrelid
        where i.indrelid=t.oid and (ix.relam>=16384 or i.indexprs is not null or i.indpred is not null
          or exists(select from unnest(i.indclass) cl where cl>=16384)))
    `;
  if (!r || seen.has(r.oid)) unproved();
  if (!r.definition) return { oid: r.oid, scoped: false };
  seen.add(r.oid);
  const node = (await parse(r.definition)).stmts?.[0]?.stmt;
  if (!node || !("SelectStmt" in node)) unproved();
  const s = node.SelectStmt;
  if (
    Object.keys(s).some(
      (k) => !["targetList", "fromClause", "limitOption", "op"].includes(k),
    ) ||
    s.fromClause?.length !== 1 ||
    !s.targetList?.every(
      (t) =>
        "ResTarget" in t && t.ResTarget.val && "ColumnRef" in t.ResTarget.val,
    )
  )
    unproved();
  const from = s.fromClause[0];
  if (
    !from ||
    !("RangeVar" in from) ||
    !from.RangeVar.schemaname ||
    !from.RangeVar.relname
  )
    unproved();
  const base = await checkSource(
    c,
    { schema: from.RangeVar.schemaname, table: from.RangeVar.relname },
    seen,
  );
  // Stored rows of a materialization cannot be rebound to today's viewer.
  if (r.kind === "m" && base.scoped) unproved();
  return { oid: r.oid, scoped: base.scoped };
}

export async function fixedRowSource(
  db: Transaction,
  actor: { workspaceId: string; memberId: string },
  sessionId: string,
  target: Target,
  pluginView?: PluginSqlView,
) {
  const session = db._.session;
  if (!(session instanceof PostgresJsSession)) unproved();
  const conn: postgres.ISql = session.client;
  await conn`set local search_path=pg_catalog,pg_temp`;
  if (isExternalProductTransaction()) await externalReadGeneration(conn);
  await lockOrdinaryDdl(conn);
  if (target.schema !== "work_system") {
    // Views and their expressions are only evaluated on a restricted lease.
    const [heap] =
      await conn`select from pg_class c join pg_namespace n on n.oid=c.relnamespace
      where n.nspname::text=${target.schema} and c.relname::text=${target.table} and c.relkind='r'`;
    if (!heap) unproved();
  }
  const source = await checkSource(conn, target, new Set());
  const [safeCasts] =
    await conn`select not exists(select from pg_attribute a join pg_cast k on k.castsource=a.atttypid
    where a.attrelid=${source.oid}::oid and a.attnum>0 and not a.attisdropped
      and k.casttarget='text'::regtype and (k.oid>=16384 or k.castfunc>=16384)) as ok`;
  if (!safeCasts?.ok) unproved();
  if (source.scoped)
    await bindFixedRowViewer({ db, actor, sessionId }, pluginView);
  return { oid: source.oid, query: fixedQuery(conn) };
}

export type FixedRowsQuery = <Row extends Record<string, unknown>>(
  statement: SQL,
) => Promise<Row[]>;

// Only server-constructed statements (quoted catalog identifiers, bound scalar
// values) reach this lease. The source view itself needs the ordinary SQL proof.
export function withFixedViewRows<T>(
  conn: postgres.ISql,
  target: Target,
  oid: number,
  work: (query: FixedRowsQuery) => Promise<T>,
  signal: AbortSignal,
) {
  return withCheckedOrdinaryDdlRead(
    conn,
    `select * from ${quote(target.schema)}.${quote(target.table)}`,
    async (lease) => {
      await lease`set local search_path=pg_catalog,pg_temp`.signal(signal);
      const [root] =
        await lease`select from pg_class c join pg_namespace n on n.oid=c.relnamespace
      where c.oid=${oid}::oid and n.nspname::text=${target.schema} and c.relname::text=${target.table}`.signal(
          signal,
        );
      if (!root) unproved();
      // A stored materialization, including one underneath another view, must
      // have a viewer-independent source. Never reuse a signed viewer's snapshot.
      const materialized = await lease<Target[]>`with recursive deps(id) as (
      select ${oid}::oid union select d.refobjid from deps x join pg_rewrite r on r.ev_class=x.id and r.rulename='_RETURN'
      join pg_depend d on d.classid='pg_rewrite'::regclass and d.objid=r.oid and d.refclassid='pg_class'::regclass)
      select n.nspname as schema,c.relname as table from deps join pg_class c on c.oid=id
      join pg_namespace n on n.oid=c.relnamespace where c.relkind='m'`.signal(
        signal,
      );
      for (const m of materialized) await checkSource(lease, m, new Set());
      return work(fixedQuery(lease, signal));
    },
  );
}

export function fixedQuery(
  lease: postgres.ISql,
  signal?: AbortSignal,
): FixedRowsQuery {
  const dialect = new PgDialect();
  return async <Row extends Record<string, unknown>>(statement: SQL) => {
    const q = dialect.sqlToQuery(statement);
    if (
      !q.params.every(
        (v): v is string | number | boolean =>
          typeof v === "string" ||
          typeof v === "number" ||
          typeof v === "boolean",
      )
    )
      throw new Error("Unexpected fixed row parameter.");
    return lease.unsafe<Row[]>(q.sql, q.params).signal(signal);
  };
}
