// 08 DX-05, P-311. Reproduces an external RDB table in the isolated PG so that
// row reads, row calculations and SQL writes use the same rules as the
// built-in RDB (DE-13 5-1). Only catalog-checked definitions enter scratch SQL.
import { randomUUID } from "node:crypto";
import type { ExternalSession } from "@work-system/db/external-rdb";
import {
  type Column,
  type CreateScratchTable,
  quote,
  ReferencedRowChange,
  type ReplayRow,
  type ReplaySnapshot,
  withCreatedRowReplay,
} from "@work-system/db/row-preview";
import type { dataChange } from "@work-system/protocol/data-pulls";
import { isRowChange, lifetime } from "@work-system/protocol/fold-row-change";
import { sqlCell } from "@work-system/protocol/row-key";
import { z } from "zod";
import { type CommandContext, CommandError } from "../../registry.ts";
import { currentRequest } from "../account/request.ts";
import { withExternalSchemaRead } from "./external-rdb.ts";
import {
  externalTableNames,
  replayExternalStructure,
} from "./external-structure-replay.ts";
import type { QueryRuntime } from "./query.ts";
import type { RowOverlay } from "./row-edits.ts";

type Change = z.infer<typeof dataChange>;
type Cell = string | null;
type Target = { schema: string; table: string };
const cells = z.record(z.string(), sqlCell);
export type ExternalRow = z.infer<typeof cells>;

export const unsupportedExternalTable = () =>
  new CommandError(
    "invalid_input",
    "This table's definition isn't supported for editing rows.",
  );
export const readOnlyExternal = () =>
  new CommandError("read_only", "This database connection is read-only.", 403);

// The scratch copy always uses this name. The isolated PG starts each lease
// from an empty public schema, so nothing else can occupy it.
export const scratchTarget = {
  schema: "public",
  table: "external_insert_preview",
};

// Column types the built-in row writer reproduces (DE-02, DE-13 5-1).
const valueTypes = [
  "bool",
  "int2",
  "int4",
  "int8",
  "float4",
  "float8",
  "numeric",
  "text",
  "bpchar",
  "varchar",
  "date",
  "time",
  "timestamp",
  "timestamptz",
  "interval",
  "uuid",
  "json",
  "jsonb",
];
const textTypes = new Set(["text", "varchar", "bpchar"]);

export type ExternalColumn = Column & { typeSchema: string; enum: boolean };
export type ExternalTable = Awaited<ReturnType<typeof inspectExternalTable>>;
export type ExternalIntent = "read" | "insert" | "update" | "delete";

/** A cast that names the column's type without depending on search_path. */
export function externalCast(column: { type: string; typeSchema: string }) {
  return quote(column.typeSchema) + "." + quote(column.type);
}

// Cell texts are compared between the external database and the isolated PG.
// Both sessions print values with the same settings.
async function sameTextOutput(
  conn: ExternalSession["tx"],
  signal: AbortSignal,
) {
  await conn`set local timezone='UTC'`.signal(signal);
  await conn`set local datestyle='ISO, MDY'`.signal(signal);
  await conn`set local intervalstyle='postgres'`.signal(signal);
  await conn`set local extra_float_digits=1`.signal(signal);
}

/**
 * Reads the table definition from the external catalog. pg_catalog comes
 * first in search_path, and the table's own schema second so that its enum
 * types deparse without a schema name and resolve in the copy.
 */
export async function inspectExternalTable(
  session: Pick<ExternalSession, "tx" | "writable">,
  input: Target,
  signal: AbortSignal,
  intent: ExternalIntent = "read",
) {
  const { tx } = session;
  await sameTextOutput(tx, signal);
  await tx
    .unsafe(`set local search_path=pg_catalog,${quote(input.schema)},pg_temp`)
    .signal(signal);
  const name = quote(input.schema) + "." + quote(input.table);
  const [found] = await tx<
    {
      oid: string;
      insert: boolean;
      update: boolean;
      delete: boolean;
    }[]
  >`select c.oid::text oid,has_table_privilege(c.oid,'INSERT') "insert",
      has_table_privilege(c.oid,'UPDATE') "update",has_table_privilege(c.oid,'DELETE') "delete"
      from pg_class c join pg_namespace n on n.oid=c.relnamespace
      where n.nspname=${input.schema} and c.relname=${input.table} and c.relkind='r'
        and has_table_privilege(c.oid,'SELECT')`.signal(signal);
  if (!found) throw new CommandError("not_found", "Table not found.", 404);
  if (intent !== "read" && (!session.writable || !found[intent]))
    throw readOnlyExternal();
  await tx
    .unsafe(`lock table only ${name} in access share mode`)
    .signal(signal);
  // Defaults and CHECKs are copied verbatim, so they may depend only on the
  // table itself, built-in catalog objects and the table's own enum types.
  const catalogOnly = (classid: string, objid: string) => `not exists(
      select from pg_depend dep where dep.classid='${classid}'::regclass and dep.objid=${objid}
      and not ((dep.refclassid='pg_class'::regclass and dep.refobjid=c.oid)
        or (dep.refclassid in ('pg_proc'::regclass,'pg_type'::regclass,'pg_collation'::regclass,'pg_operator'::regclass) and dep.refobjid<16384)
        or (dep.refclassid='pg_type'::regclass and exists(select from pg_attribute ea join pg_type et on et.oid=ea.atttypid
          where ea.attrelid=c.oid and ea.attnum>0 and not ea.attisdropped and et.oid=dep.refobjid and et.typtype='e'))))`;
  const [table] = await tx
    .unsafe<{ oid: string; observed: Date; supported: boolean }[]>(
      `select c.oid::text oid,statement_timestamp() observed,(
        c.relpersistence='p' and not c.relispartition and not c.relrowsecurity and not c.relhasrules
        and c.relam=(select oid from pg_am where amname='heap')
        and current_setting('server_encoding')='UTF8'
        and not exists(select from pg_inherits where inhrelid=c.oid or inhparent=c.oid)
        and not exists(select from pg_trigger tg where tg.tgrelid=c.oid and not tg.tgisinternal)
        and not exists(select from pg_constraint k where k.conrelid=c.oid and (
          not k.convalidated or k.condeferrable or to_jsonb(k)->>'conenforced'='false'
          or k.contype not in ('p','u','n','c','f')
          or (k.contype='c' and not ${catalogOnly("pg_constraint", "k.oid")})
          or (k.contype='f' and not (k.confrelid<>c.oid and cardinality(k.conkey)=1 and k.confmatchtype='s'
            and exists(select from pg_class p join pg_namespace pn on pn.oid=p.relnamespace
              where p.oid=k.confrelid and p.relkind='r' and has_table_privilege(p.oid,'SELECT')
                and has_schema_privilege(pn.oid,'USAGE'))))))
        and not exists(select from pg_attribute a join pg_type t on t.oid=a.atttypid
          where a.attrelid=c.oid and a.attnum>0 and not a.attisdropped and (
            a.attgenerated<>'' or a.attcollation<>t.typcollation
            or (a.atthasdef and a.attidentity='' and not exists(select from pg_attrdef d
              where d.adrelid=c.oid and d.adnum=a.attnum and ${catalogOnly("pg_attrdef", "d.oid")}))
            or not (t.typname = any($2::text[]) and t.typnamespace='pg_catalog'::regnamespace
              or (t.typtype='e' and t.typnamespace=c.relnamespace))))
        and not exists(select from pg_index i join pg_class idx on idx.oid=i.indexrelid
          where i.indrelid=c.oid and (
            idx.relam>=16384 or not i.indisvalid or not i.indisready or not i.indislive
            or i.indexprs is not null or i.indpred is not null
            or (i.indisunique and not exists(select from pg_constraint k
              where k.conrelid=c.oid and k.conindid=i.indexrelid and k.contype in ('p','u')))
            or exists(select from unnest(i.indclass) op join pg_opclass oc on oc.oid=op where not oc.opcdefault or oc.oid>=16384)
            or exists(select from unnest(i.indcollation) col where col not in (0,'default'::regcollation))))
      ) supported from pg_class c where c.oid=$1::oid`,
      [found.oid, valueTypes],
    )
    .signal(signal);
  if (!table?.supported) throw unsupportedExternalTable();
  const columns = await tx<ExternalColumn[]>`
    select a.attname as name,t.typname as type,tn.nspname as "typeSchema",t.typtype='e' as enum,
      a.attnotnull as notnull,a.attidentity as identity,format_type(a.atttypid,a.atttypmod) as "sqlType",
      case when a.attidentity='' then pg_get_expr(d.adbin,d.adrelid) end as "defaultExpression"
    from pg_attribute a join pg_type t on t.oid=a.atttypid join pg_namespace tn on tn.oid=t.typnamespace
    left join pg_attrdef d on d.adrelid=a.attrelid and d.adnum=a.attnum
    where a.attrelid=${table.oid}::oid and a.attnum>0 and not a.attisdropped order by a.attnum`.signal(
    signal,
  );
  const keys = await tx<
    {
      name: string;
      definition: string;
      primary: boolean;
      nullsEqual: boolean;
      columns: string[];
    }[]
  >`
    select k.conname as name,pg_get_constraintdef(k.oid) as definition,k.contype='p' as primary,
      coalesce((to_jsonb(i)->>'indnullsnotdistinct')::boolean,false) as "nullsEqual",
      array(select a.attname::text from unnest(k.conkey) with ordinality part(n,o)
        join pg_attribute a on a.attrelid=k.conrelid and a.attnum=part.n order by part.o) as columns
    from pg_constraint k join pg_index i on i.indexrelid=k.conindid
    where k.conrelid=${table.oid}::oid and k.contype in ('p','u')
    order by (k.contype='p') desc,k.oid`.signal(signal);
  const checks = await tx<{ name: string; definition: string }[]>`
    select conname as name,pg_get_constraintdef(oid) as definition from pg_constraint
    where conrelid=${table.oid}::oid and contype='c' order by oid`.signal(
    signal,
  );
  const enums = await tx<{ name: string; labels: string[] }[]>`
    select distinct t.typname as name,
      array(select e.enumlabel::text from pg_enum e where e.enumtypid=t.oid order by e.enumsortorder) as labels
    from pg_attribute a join pg_type t on t.oid=a.atttypid
    where a.attrelid=${table.oid}::oid and a.attnum>0 and not a.attisdropped and t.typtype='e'
    order by 1`.signal(signal);
  const references = await tx<
    {
      name: string;
      column: string;
      schema: string;
      table: string;
      keyColumn: string;
      keyType: string;
      keyTypeSchema: string;
    }[]
  >`
    select k.conname as name,ca.attname as column,pn.nspname as schema,p.relname as table,
      pa.attname as "keyColumn",pt.typname as "keyType",ptn.nspname as "keyTypeSchema"
    from pg_constraint k join pg_class p on p.oid=k.confrelid join pg_namespace pn on pn.oid=p.relnamespace
    join pg_attribute pa on pa.attrelid=p.oid and pa.attnum=k.confkey[1]
    join pg_type pt on pt.oid=pa.atttypid join pg_namespace ptn on ptn.oid=pt.typnamespace
    join pg_attribute ca on ca.attrelid=k.conrelid and ca.attnum=k.conkey[1]
    where k.conrelid=${table.oid}::oid and k.contype='f' order by k.oid`.signal(
    signal,
  );
  const incoming = await tx<
    {
      name: string;
      schema: string;
      table: string;
      readable: boolean;
      onDelete: string;
      onUpdate: string;
      columns: string[];
      keyColumns: string[];
    }[]
  >`
    select k.conname as name,cn.nspname as schema,ch.relname as table,
      (has_schema_privilege(cn.oid,'USAGE') and has_table_privilege(ch.oid,'SELECT')) as readable,
      k.confdeltype as "onDelete",k.confupdtype as "onUpdate",
      array(select a.attname::text from unnest(k.conkey) with ordinality part(n,o)
        join pg_attribute a on a.attrelid=k.conrelid and a.attnum=part.n order by part.o) as columns,
      array(select a.attname::text from unnest(k.confkey) with ordinality part(n,o)
        join pg_attribute a on a.attrelid=k.confrelid and a.attnum=part.n order by part.o) as "keyColumns"
    from pg_constraint k join pg_class ch on ch.oid=k.conrelid join pg_namespace cn on cn.oid=ch.relnamespace
    where k.confrelid=${table.oid}::oid and k.contype='f' order by k.oid`.signal(
    signal,
  );
  const identities = await tx<
    {
      column: string;
      sequence: string;
      increment: string;
      start: string;
      min: string;
      max: string;
      cycle: boolean;
      readable: boolean;
      writable: boolean;
    }[]
  >`
    select a.attname as column,quote_ident(n.nspname)||'.'||quote_ident(c.relname) as sequence,
      s.seqincrement::text as increment,s.seqstart::text as start,s.seqmin::text as min,
      s.seqmax::text as max,s.seqcycle as cycle,
      has_sequence_privilege(c.oid,'SELECT') as readable,has_sequence_privilege(c.oid,'UPDATE') as writable
    from pg_attribute a join pg_depend d on d.refclassid='pg_class'::regclass and d.refobjid=a.attrelid
      and d.refobjsubid=a.attnum and d.classid='pg_class'::regclass and d.deptype='i'
    join pg_class c on c.oid=d.objid and c.relkind='S' join pg_namespace n on n.oid=c.relnamespace
    join pg_sequence s on s.seqrelid=c.oid
    where a.attrelid=${table.oid}::oid and a.attidentity<>'' order by a.attnum`.signal(
    signal,
  );
  if (identities.length !== columns.filter((c) => c.identity).length)
    throw unsupportedExternalTable();
  const positions = new Map<string, { value: string; called: boolean }>();
  for (const s of identities) {
    if (!s.readable) continue;
    const [state] = await tx
      .unsafe<{ value: string; called: boolean }[]>(
        `select last_value::text as value,is_called as called from ${s.sequence}`,
      )
      .signal(signal);
    if (state) positions.set(s.column, state);
  }
  return {
    oid: table.oid,
    observed: table.observed,
    privileges: {
      insert: found.insert,
      update: found.update,
      delete: found.delete,
    },
    columns,
    keys,
    checks,
    // A plain array, so a copy of several tables can create a shared enum once.
    enums: [...enums],
    references,
    incoming,
    identities: identities.map((s) => ({
      ...s,
      position: positions.get(s.column),
    })),
  };
}

const literal = (s: string) => "'" + s.replaceAll("'", "''") + "'";

export function externalEnumDDL(
  e: ExternalTable["enums"][number],
  schema: string,
) {
  return `create type ${quote(schema)}.${quote(e.name)} as enum (${e.labels.map(literal).join(",")})`;
}

/** Statements that recreate the external table in the isolated PG. */
export function externalTableDDL(
  table: ExternalTable,
  target: Target = scratchTarget,
) {
  const schema = quote(target.schema);
  const enums = table.enums.map((e) => externalEnumDDL(e, target.schema));
  const definitions = table.columns.map((c) => {
    let column = quote(c.name) + " " + c.sqlType;
    const identity = table.identities.find((s) => s.column === c.name);
    if (identity)
      column += ` generated ${c.identity === "a" ? "always" : "by default"} as identity (increment by ${identity.increment} minvalue ${identity.min} maxvalue ${identity.max} start with ${identity.start} cache 1${identity.cycle ? " cycle" : ""})`;
    else if (c.defaultExpression) column += " default " + c.defaultExpression;
    if (c.notnull) column += " not null";
    return column;
  });
  for (const k of table.keys)
    definitions.push(`constraint ${quote(k.name)} ${k.definition}`);
  for (const k of table.checks)
    definitions.push(`constraint ${quote(k.name)} ${k.definition}`);
  return [
    ...enums,
    `create table ${schema}.${quote(target.table)} (${definitions.join(",")})`,
  ];
}

/**
 * Creates the copy, fills it with every original row the connection can read
 * and positions identity sequences past the original's values.
 */
export function externalScratch(
  session: ExternalSession,
  table: ExternalTable,
  input: Target & {
    sort?: { column: string } | null;
    filters?: readonly { column: string; operator: string }[];
  },
  signal: AbortSignal,
  target: Target = scratchTarget,
  structure: readonly Change[] = [],
): CreateScratchTable {
  return async (_source, scratch) => {
    const { tx } = session;
    // The isolated PG uses the C locale. A text range or sort from a different
    // database collation cannot be paged there with the original ordering.
    const ordered = new Set([
      input.sort?.column,
      ...(input.filters ?? [])
        .filter((f) => f.operator === ">" || f.operator === "<")
        .map((f) => f.column),
    ]);
    if (
      table.columns.some((c) => textTypes.has(c.type) && ordered.has(c.name))
    ) {
      const [locale] = await tx<{ binary: boolean }[]>`select
        coalesce(to_jsonb(d)->>'datlocprovider','c')='c' and d.datcollate in ('C','POSIX') as binary
        from pg_catalog.pg_database d where d.datname=current_database()`.signal(
        signal,
      );
      if (!locale?.binary)
        throw new CommandError(
          "invalid_input",
          "This preview cannot reproduce the external text ordering.",
        );
    }
    await sameTextOutput(scratch as ExternalSession["tx"], signal);
    await scratch`set local standard_conforming_strings=on`.signal(signal);
    await scratch`set local search_path=pg_catalog,public`.signal(signal);
    try {
      for (const statement of externalTableDDL(table, target))
        await scratch.unsafe(statement).signal(signal);
    } catch {
      if (signal.aborted) throw signal.reason;
      throw unsupportedExternalTable();
    } finally {
      await scratch`set local search_path=pg_catalog,pg_temp`.signal(signal);
    }
    const name = quote(target.schema) + "." + quote(target.table);
    // Transfer text in bounded batches, preserving bigint precision and SQL NULL.
    const fields = table.columns.map(
      (c) => `${quote(c.name)}::pg_catalog.text as ${quote(c.name)}`,
    );
    const read = `select pg_catalog.row_to_json(s)::pg_catalog.text as encoded from (select ${fields.join(",")} from only ${quote(input.schema)}.${quote(input.table)}) s`;
    for await (const rows of tx
      .unsafe<{ encoded: string }[]>(read)
      .signal(signal)
      .cursor(256)) {
      await scratch
        .unsafe(
          `insert into ${name} overriding system value select * from pg_catalog.json_populate_recordset(null::${name},$1::pg_catalog.text::pg_catalog.json)`,
          [`[${rows.map((r) => r.encoded).join(",")}]`],
        )
        .signal(signal);
    }
    for (const s of table.identities) {
      const step = BigInt(s.increment);
      const [state] = await scratch
        .unsafe<{ sequence: string; top: string | null }[]>(
          `select pg_catalog.pg_get_serial_sequence($1,$2) as sequence,${step > 0n ? "max" : "min"}(${quote(s.column)})::pg_catalog.text as top from ${name}`,
          [name, s.column],
        )
        .signal(signal);
      if (!state?.sequence) throw unsupportedExternalTable();
      const position = s.position ?? { value: s.start, called: false };
      const next = BigInt(position.value) + (position.called ? step : 0n);
      const top = state.top === null ? undefined : BigInt(state.top);
      const value =
        top !== undefined && (step > 0n ? top >= next : top <= next)
          ? { value: top, called: true }
          : { value: BigInt(position.value), called: position.called };
      await scratch
        .unsafe(
          "select pg_catalog.setval($1::pg_catalog.regclass,$2::pg_catalog.int8,$3)",
          [state.sequence, value.value.toString(), value.called],
        )
        .signal(signal);
    }
    try {
      await replayExternalStructure(scratch, name, structure, signal);
    } catch (error) {
      if (signal.aborted) throw signal.reason;
      if (error instanceof CommandError) throw error;
      throw new CommandError(
        "invalid_input",
        "This branch's table structure can't be shown here.",
      );
    }
    return { copiedOriginal: true };
  };
}

/**
 * Row changes of this branch on the table, as replay steps for the copy.
 * Structure changes run on the copy before these (external-structure-replay.ts).
 */
export function externalReplaySteps(
  changes: readonly Change[],
  rdb: string,
  target: Target,
  table: Pick<ExternalTable, "oid">,
) {
  const names = externalTableNames(changes, rdb, target);
  const steps: ReplayRow[] = [];
  for (const c of changes) {
    if (c.rdbId !== rdb || c.op === "entity" || c.op === "metric_view")
      continue;
    if (c.schemaName !== target.schema) continue;
    if (!isRowChange(c) || !names.includes(c.tableName)) continue;
    const id = lifetime(c);
    if (!id || c.createdTable || c.relationOid !== Number(table.oid))
      throw new CommandError(
        "conflict",
        "The external table has changed. Refresh the table.",
        409,
      );
    if (c.op === "insert") {
      steps.push({
        op: "insert",
        id: c.id,
        lifetime: id,
        values: cells.parse(c.after),
        match: {},
      });
      continue;
    }
    const before = cells.parse(c.before);
    if (c.op === "delete") {
      steps.push({
        op: "delete",
        id: c.id,
        lifetime: id,
        values: {},
        match: before,
      });
      continue;
    }
    // An update fixes only the columns it touched and the row's key. Another
    // column may have changed in the original since it was read.
    const after = cells.parse(c.after);
    const fixed = new Set([
      ...Object.keys(after),
      ...(c.rowKey?.columns.map((k) => k.name) ?? []),
    ]);
    steps.push({
      op: "update",
      id: c.id,
      lifetime: id,
      values: after,
      match: Object.fromEntries(
        Object.entries(before).filter(([n]) => fixed.has(n)),
      ),
    });
  }
  return steps;
}

/**
 * Opens a read of the external schema, checks the table definition and runs
 * work with the external session. Calculations happen inside the runtime's
 * cancellable slot.
 */
export async function withExternalTable<T>(
  ctx: CommandContext,
  runtime: QueryRuntime | undefined,
  overlay: RowOverlay | undefined,
  input: Target & { rdb: string },
  intent: ExternalIntent,
  work: (
    external: { session: ExternalSession; table: ExternalTable },
    signal: AbortSignal,
    runtime: QueryRuntime,
    overlay: RowOverlay,
  ) => Promise<T>,
) {
  if (!runtime || runtime.workspaceId !== ctx.actor.workspaceId || !overlay)
    throw new CommandError(
      "rdb_unavailable",
      "The isolated row writer is unavailable.",
      503,
    );
  return runtime.run(randomUUID(), (signal) =>
    withExternalSchemaRead(ctx, input, async (session) => {
      const table = await inspectExternalTable(session, input, signal, intent);
      return work({ session, table }, signal, runtime, overlay);
    }),
  );
}

/**
 * The copy of the external table with this branch's row changes replayed.
 * consume receives the same snapshot as the built-in replay. A table renamed
 * on the branch is read under its original name, and the branch's column
 * changes run on the copy first.
 */
export function withExternalReplay<T>(
  ctx: CommandContext,
  runtime: QueryRuntime | undefined,
  overlay: RowOverlay | undefined,
  input: Target & {
    rdb: string;
    sort?: { column: string } | null;
    filters?: readonly { column: string; operator: string }[];
  },
  changes: readonly Change[],
  consume: (
    snapshot: ReplaySnapshot,
    external: { session: ExternalSession; table: ExternalTable },
    signal: AbortSignal,
  ) => Promise<T>,
  options: {
    intent?: ExternalIntent;
    applied?: (step: ReplayRow, tid: string) => void;
  } = {},
) {
  const names = externalTableNames(changes, input.rdb, input);
  const original = { ...input, table: names[0] ?? input.table };
  const structure = changes.filter(
    (c) =>
      c.rdbId === input.rdb &&
      c.op === "structure" &&
      c.schemaName === input.schema &&
      c.targetKind === "table" &&
      c.tableName !== undefined &&
      names.includes(c.tableName),
  );
  return withExternalTable(
    ctx,
    runtime,
    overlay,
    original,
    options.intent ?? "read",
    (external, signal, runtime, overlay) =>
      runtime.pool.withProductViewer(
        { db: ctx.db, actor: ctx.actor, sessionId: currentRequest().sessionId },
        "member",
        (source) =>
          withCreatedRowReplay(
            source,
            overlay,
            scratchTarget,
            {},
            externalReplaySteps(changes, input.rdb, input, external.table),
            externalScratch(
              external.session,
              external.table,
              original,
              signal,
              scratchTarget,
              structure,
            ),
            (snapshot) => consume(snapshot, external, signal),
            options.applied,
          ),
        { signal },
      ),
  );
}

/**
 * Reference checks that the copy can't make: outgoing single-column foreign
 * keys against the original parent table, and rows of other tables that refer
 * to a key this change removes or replaces.
 */
export async function checkExternalReferences(
  { tx }: Pick<ExternalSession, "tx">,
  table: ExternalTable,
  before: Readonly<Record<string, Cell | undefined>> | null,
  after: Readonly<Record<string, Cell | undefined>> | null,
  signal: AbortSignal,
) {
  for (const r of table.references) {
    const value = after?.[r.column];
    if (value == null || (before && before[r.column] === value)) continue;
    const [parent] = await tx
      .unsafe(
        `select 1 from only ${quote(r.schema)}.${quote(r.table)} where ${quote(r.keyColumn)}=$1::${externalCast({ type: r.keyType, typeSchema: r.keyTypeSchema })} limit 1`,
        [value],
      )
      .signal(signal);
    if (!parent)
      throw new CommandError(
        "conflict",
        "The referenced row doesn't exist.",
        409,
      );
  }
  if (!before) return;
  const op = after ? "update" : "delete";
  for (const fk of table.incoming) {
    const changed = fk.keyColumns.some((n) => !after || after[n] !== before[n]);
    if (!changed || fk.keyColumns.some((n) => before[n] == null)) continue;
    if (!fk.readable) throw unsupportedExternalTable();
    const where = fk.columns
      .map((n, i) => {
        const key = table.columns.find((c) => c.name === fk.keyColumns[i]);
        if (!key) throw unsupportedExternalTable();
        return `${quote(n)}=$${i + 1}::${externalCast(key)}`;
      })
      .join(" and ");
    const [child] = await tx
      .unsafe(
        `select 1 from only ${quote(fk.schema)}.${quote(fk.table)} where ${where} limit 1`,
        fk.keyColumns.map((n) => before[n] ?? null),
      )
      .signal(signal);
    if (child)
      throw new ReferencedRowChange(
        !["a", "r"].includes(op === "delete" ? fk.onDelete : fk.onUpdate),
        op,
      );
  }
}
