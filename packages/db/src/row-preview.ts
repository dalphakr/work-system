// DV-08 first slice: a single authorized ordinary table. Unsupported definitions
// must never be silently omitted from the relation used to calculate an edit.
import type postgres from "postgres";
import { withCheckedOrdinaryDdlRead } from "./ordinary-ddl-read.ts";
import {
  productForeignKeys,
  trackedRelation,
  userReferenceCheckTrigger,
  userReferencedKeyTrigger,
} from "./original-row-tracker.ts";
import { readSignals } from "./read-signal.ts";
import { retainedIndexSupported } from "./retained-indexes.ts";
import { checkedReadStatements } from "./structured-read.ts";
import type { openWriteOverlay } from "./write-overlay.ts";

type Overlay = Awaited<ReturnType<typeof openWriteOverlay>>;
type Target = { schema: string; table: string };
type Cell = string | null;

export class UnsupportedRowPreview extends Error {
  constructor() {
    super("This table definition cannot be reproduced for a row preview.");
  }
}
export const quote = (s: string) => '"' + s.replaceAll('"', '""') + '"';
export function relation(t: Target) {
  return quote(t.schema) + "." + quote(t.table);
}
// postgres.js serializes a parameter it describes as json or jsonb with
// JSON.stringify, which turns the cell text into a JSON string. Binding the
// text and casting it keeps the value the user wrote.
export function placeholder(type: string | undefined, index: number) {
  return type === "json" || type === "jsonb"
    ? "$" + index + "::pg_catalog.text::pg_catalog." + type
    : "$" + index;
}
export type Column = {
  name: string;
  type: string;
  notnull: boolean;
  identity: string;
  // format_type and pg_get_expr under search_path pg_catalog, pg_temp.
  sqlType: string;
  defaultExpression: string | null;
};
// A matching identity is still part of the optimistic comparison, but Postgres
// forbids even SET id = <current value> on a GENERATED ALWAYS column.
export function isUnchangedIdentityUpdate(
  columns: readonly Column[],
  proposed: ReplayRow["values"],
  current: ReplayRow["match"],
) {
  return (
    columns.some(
      (c) => c.identity === "a" && Object.hasOwn(proposed, c.name),
    ) &&
    Object.entries(proposed).every(
      ([name, cell]) =>
        Object.hasOwn(current, name) &&
        current[name]?.type === cell.type &&
        current[name]?.text === cell.text,
    )
  );
}

export type UserReference = {
  name: string;
  definition: string;
  column: string;
  schema: string;
  table: string;
  keyColumn: string;
  keyType: string;
};

export type Sequence = {
  schema: string;
  name: string;
  writerOwns: boolean;
  increment: string;
  start: string;
  min: string;
  max: string;
  cycle: boolean;
};
export async function columnsFor(
  conn: postgres.ISql,
  target: Target,
  createdOid?: string,
  scratchProductReferences = false,
  previewPhysicalReferences = false,
  requireRolePrivileges = true,
  retainedIndexes = false,
) {
  const signal = readSignals.get(conn);
  const physical = conn`(c.relowner='ws_sql_writer'::regrole and exists(select from product_fks))`;
  // P-272. Defaults and CHECKs are copied verbatim into the isolated copy, so
  // they may depend only on the table itself and built-in catalog objects.
  // An enum used by one of the table's columns is recreated in the copy too.
  const catalogOnly = (classid: string, objid: typeof physical) =>
    conn`not exists(select from pg_depend dep where dep.classid=${classid}::regclass and dep.objid=${objid}
      and not ((dep.refclassid='pg_class'::regclass and dep.refobjid=c.oid)
        or (dep.refclassid in ('pg_proc'::regclass,'pg_type'::regclass,'pg_collation'::regclass,'pg_operator'::regclass) and dep.refobjid<16384)
        or (dep.refclassid='pg_type'::regclass and exists(select from pg_attribute ea join pg_type et on et.oid=ea.atttypid
          where ea.attrelid=c.oid and ea.attnum>0 and not ea.attisdropped and et.oid=dep.refobjid and et.typtype='e'))))`;
  const userSchema = (namespace: typeof physical) =>
    conn`exists(select from pg_namespace un where un.oid=${namespace}
      and un.nspname !~ '^(pg_|work_system)' and un.nspname<>'information_schema')`;
  // P-272 ⓑ. A single-column reference to another user table. The copy
  // mirrors the referenced key column (addUserReferences).
  const userReference = conn`(pg_constraint.contype='f' and c.oid::text<>${createdOid ?? ""}
    and pg_constraint.confrelid<>c.oid and cardinality(pg_constraint.conkey)=1 and cardinality(pg_constraint.confkey)=1 and pg_constraint.confmatchtype='s'
    and exists(select from pg_class p join pg_attribute pa on pa.attrelid=p.oid and pa.attnum=pg_constraint.confkey[1]
      join pg_type pt on pt.oid=pa.atttypid join pg_attribute ca on ca.attrelid=c.oid and ca.attnum=pg_constraint.conkey[1]
      where p.oid=pg_constraint.confrelid and p.relkind='r' and ${userSchema(conn`p.relnamespace`)}
        and pa.attcollation=pt.typcollation and not pa.attisdropped
        and (pt.typnamespace='pg_catalog'::regnamespace or pa.atttypid=ca.atttypid)))`;
  const [table] = await conn<
    { oid: string; observed: Date; watched: boolean; accessible: boolean }[]
  >`
    with target_rel as materialized (
      select c.oid from pg_class c join pg_namespace n on n.oid=c.relnamespace
      where n.nspname=${target.schema} and c.relname=${target.table}
    ), product_fks as materialized (select * from (${productForeignKeys(conn)}) fk
      where ${previewPhysicalReferences} and fk.conrelid=(select oid from target_rel))
    select c.oid::text as oid,
      (has_schema_privilege(n.oid,'USAGE') and has_table_privilege(c.oid,'SELECT')
       and has_schema_privilege('ws_sql_reader',n.oid,'USAGE') and has_table_privilege('ws_sql_reader',c.oid,'SELECT')
       and has_schema_privilege('ws_sql_writer',n.oid,'USAGE')
       and has_table_privilege('ws_sql_writer',c.oid,'INSERT')) as accessible,
      exists(select from pg_trigger tg where tgrelid=c.oid
        and not exists(select from product_fks fk where tg.oid in (fk.insert_trigger,fk.update_trigger))
        and not ${userReferenceCheckTrigger(conn)} and not ${userReferencedKeyTrigger(conn)}) as watched,
      statement_timestamp() as observed from pg_class c join pg_namespace n on n.oid=c.relnamespace
    where n.nspname=${target.schema} and c.relname=${target.table}
      and c.relkind='r' and c.relpersistence='p' and not c.relrowsecurity
      and c.relam=(select oid from pg_am where amname='heap')
      and not c.relispartition and not c.relhasrules
      and not exists(select from pg_inherits where inhrelid=c.oid or inhparent=c.oid)
      and not exists(select from pg_constraint where conrelid=c.oid
        and (contype not in ('p','u','n') and not (c.oid::text=${createdOid ?? ""} and contype='f')
          and not (${physical} and pg_constraint.oid in (select oid from product_fks))
          and not (contype='c' and c.oid::text<>${createdOid ?? ""} and ${catalogOnly("pg_constraint", conn`pg_constraint.oid`)})
          and not ${userReference}
          or not convalidated or not conenforced or (condeferrable and not (
            ${scratchProductReferences} and c.oid::text=${createdOid ?? ""} and contype='f'
            and condeferred and exists(select from pg_class target join pg_namespace ns on ns.oid=target.relnamespace
              where target.oid=confrelid and ns.nspname='work_system_ref')))))
      and not exists(select from pg_attribute a join pg_type t on t.oid=a.atttypid
        where a.attrelid=c.oid and a.attnum>0 and not a.attisdropped
        and (a.attgenerated<>'' or a.attcollation<>t.typcollation
          or (case when c.oid::text=${createdOid ?? ""} then
            t.typnamespace<>'pg_catalog'::regnamespace and t.typtype<>'e'
          else (a.atthasdef and a.attidentity='' and not exists(select from pg_attrdef d where d.adrelid=c.oid and d.adnum=a.attnum
              and ${catalogOnly("pg_attrdef", conn`d.oid`)}))
            or (a.atttypid not in ('bool'::regtype,'int2'::regtype,'int4'::regtype,'int8'::regtype,'float4'::regtype,'float8'::regtype,
              'numeric'::regtype,'text'::regtype,'bpchar'::regtype,'varchar'::regtype,'date'::regtype,'time'::regtype,
              'timestamp'::regtype,'timestamptz'::regtype,'interval'::regtype,'uuid'::regtype,'json'::regtype,'jsonb'::regtype)
              and not (t.typtype='e' and ${userSchema(conn`t.typnamespace`)}))
          end)))
      and not exists(select from pg_index i join pg_class idx on idx.oid=i.indexrelid
        where i.indrelid=c.oid and (
          not (${retainedIndexes} and ${retainedIndexSupported(conn)}) and (idx.relam>=16384 or not i.indisvalid or not i.indisready or not i.indislive or i.indexprs is not null or i.indpred is not null
          or (i.indisunique and not exists (select from pg_constraint k where k.conrelid=c.oid and k.conindid=i.indexrelid))
          or exists(select from unnest(i.indclass) op join pg_opclass oc on oc.oid=op where not oc.opcdefault or oc.oid>=16384)
          or exists(select from unnest(i.indcollation) col where col not in (0,'default'::regcollation)))))
    `.signal(signal);
  if (!table || (createdOid && table.oid !== createdOid))
    throw new UnsupportedRowPreview();
  if (requireRolePrivileges && !table.accessible)
    throw new UnsupportedRowPreview();
  const tracker = table.watched
    ? await trackedRelation(conn, table.oid)
    : undefined;
  if (table.watched && !tracker && !createdOid)
    throw new UnsupportedRowPreview();
  const columns = await conn<Column[]>`
    select a.attname as name,t.typname as type,a.attnotnull as notnull,a.attidentity as identity,
      format_type(a.atttypid,a.atttypmod) as "sqlType",
      case when a.attidentity='' then pg_get_expr(d.adbin,d.adrelid) end as "defaultExpression"
    from pg_attribute a join pg_type t on t.oid=a.atttypid
    left join pg_attrdef d on d.adrelid=a.attrelid and d.adnum=a.attnum
    where a.attrelid=${table.oid}::oid and a.attnum>0 and not a.attisdropped order by a.attnum`.signal(
    signal,
  );
  const keys = await conn<
    {
      name: string;
      definition: string;
      oid: string;
      primary: boolean;
      nullsEqual: boolean;
      columns: string[];
      columnNumbers: number[];
    }[]
  >`
    select k.oid::text as oid,k.conname as name, pg_get_constraintdef(k.oid) as definition,k.contype='p' as primary, i.indnullsnotdistinct as "nullsEqual",
      array(select a.attname::text from unnest(k.conkey) with ordinality part(n,i)
        join pg_attribute a on a.attrelid=k.conrelid and a.attnum=part.n order by part.i) as columns,
      array(select part.n::int from unnest(k.conkey) with ordinality part(n,i) order by part.i) as "columnNumbers"
    from pg_constraint k join pg_index i on i.indexrelid=k.conindid
    where k.conrelid=${table.oid}::oid and k.contype in ('p','u')
    order by (k.contype='p') desc, k.oid`.signal(signal);
  const checks = await conn<{ name: string; definition: string }[]>`
    select conname as name,pg_get_constraintdef(oid) as definition from pg_constraint
    where conrelid=${table.oid}::oid and contype='c' order by oid`.signal(
    signal,
  );
  const enums = await conn<
    { schema: string; name: string; labels: string[] }[]
  >`
    select distinct n.nspname as schema,t.typname as name,
      array(select e.enumlabel::text from pg_enum e where e.enumtypid=t.oid order by e.enumsortorder) as labels
    from pg_attribute a join pg_type t on t.oid=a.atttypid join pg_namespace n on n.oid=t.typnamespace
    where a.attrelid=${table.oid}::oid and a.attnum>0 and not a.attisdropped and t.typtype='e'
    order by 1,2`.signal(signal);
  const references = await conn<UserReference[]>`
    select k.conname as name,pg_get_constraintdef(k.oid) as definition,ca.attname as column,
      pn.nspname as schema,p.relname as table,pa.attname as "keyColumn",
      format_type(pa.atttypid,pa.atttypmod) as "keyType"
    from pg_constraint k join pg_class p on p.oid=k.confrelid join pg_namespace pn on pn.oid=p.relnamespace
    join pg_attribute pa on pa.attrelid=p.oid and pa.attnum=k.confkey[1]
    join pg_attribute ca on ca.attrelid=k.conrelid and ca.attnum=k.conkey[1]
    where k.conrelid=${table.oid}::oid and k.contype='f' and k.confrelid<>k.conrelid
      and pn.nspname !~ '^(pg_|work_system)'
    order by k.oid`.signal(signal);
  // ③ FKs of other tables that refer to this table.
  const incoming = await conn<IncomingReference[]>`
    select k.conname as name,pg_get_constraintdef(k.oid) as definition,
      ch.oid::text as "childOid",cn.nspname as schema,ch.relname as table,
      k.confdeltype as "onDelete",k.confupdtype as "onUpdate",
      array(select ca.attname::text from unnest(k.conkey) with ordinality part(n,i)
        join pg_attribute ca on ca.attrelid=k.conrelid and ca.attnum=part.n order by part.i) as columns,
      array(select format_type(ca.atttypid,ca.atttypmod) from unnest(k.conkey) with ordinality part(n,i)
        join pg_attribute ca on ca.attrelid=k.conrelid and ca.attnum=part.n order by part.i) as types,
      array(select pa.attname::text from unnest(k.confkey) with ordinality part(n,i)
        join pg_attribute pa on pa.attrelid=k.confrelid and pa.attnum=part.n order by part.i) as "keyColumns",
      array(select format_type(pa.atttypid,pa.atttypmod) from unnest(k.confkey) with ordinality part(n,i)
        join pg_attribute pa on pa.attrelid=k.confrelid and pa.attnum=part.n order by part.i) as "keyTypes",
      (ch.relkind='r' and not ch.relrowsecurity
        and has_schema_privilege('ws_sql_reader',cn.oid,'USAGE')
        and has_table_privilege('ws_sql_reader',ch.oid,'SELECT')) as readable
    from pg_constraint k join pg_class ch on ch.oid=k.conrelid join pg_namespace cn on cn.oid=ch.relnamespace
    where k.confrelid=${table.oid}::oid and k.contype='f' order by k.oid`.signal(
    signal,
  );
  return {
    oid: table.oid,
    accessible: table.accessible,
    observed: table.observed,
    columns,
    keys,
    checks,
    tracker,
    enums,
    references,
    incoming,
  };
}

export async function identityFor(
  conn: postgres.ISql,
  oid: string,
  column: string,
) {
  const signal = readSignals.get(conn);
  const [seq] = await conn<Sequence[]>`
    select n.nspname as schema,c.relname as name,c.relowner = (select oid from pg_roles where rolname='ws_sql_writer') as "writerOwns",s.seqincrement::text as increment,
      s.seqstart::text as start,s.seqmin::text as min,s.seqmax::text as max,s.seqcycle as cycle
    from pg_attribute a join pg_depend d on d.refclassid='pg_class'::regclass and d.refobjid=a.attrelid
      and d.refobjsubid=a.attnum and d.classid='pg_class'::regclass and d.deptype='i'
    join pg_class c on c.oid=d.objid and c.relkind='S' join pg_namespace n on n.oid=c.relnamespace
    join pg_sequence s on s.seqrelid=c.oid
    where a.attrelid=${oid}::oid and a.attname=${column} and s.seqcache=1
      and has_sequence_privilege('ws_sql_writer',c.oid,'SELECT')`.signal(
    signal,
  );
  if (!seq) throw new UnsupportedRowPreview();
  return seq;
}

export async function sequencePosition(conn: postgres.ISql, seq: Sequence) {
  const signal = readSignals.get(conn);
  // Switch only for this catalog-bound identity sequence on the READ ONLY lease.
  await conn`set local role ws_sql_writer`.signal(signal);
  const [state] = await conn
    .unsafe<{ value: string; called: boolean }[]>(
      `select last_value::text as value,is_called as called from ${relation({ schema: seq.schema, table: seq.name })}`,
    )
    .signal(signal);
  await conn`set local role ws_sql_reader`.signal(signal);
  if (!state) throw new UnsupportedRowPreview();
  return state;
}

export async function databaseSemantics(
  conn: postgres.ISql,
  signal?: AbortSignal,
) {
  const [row] = await conn`select jsonb_build_array(
    current_setting('server_version_num')::integer / 10000,
    d.encoding,d.datlocprovider,d.datcollate,d.datctype,d.datlocale,d.datcollversion,
    pg_database_collation_actual_version(d.oid))::text as signature
    from pg_catalog.pg_database d where d.datname=current_database()`.signal(
    signal,
  );
  return row?.signature;
}

// source is an authenticated member's read lease; the caller first checks RDB
// and branch write permission. No client-supplied type, key, or DDL is used.
export async function previewOriginalInsert(
  source: postgres.ISql,
  overlay: Overlay,
  target: Target,
  values: Readonly<Record<string, Cell>>,
) {
  return previewOriginalRow(source, overlay, target, values, { op: "insert" });
}

export class RowReplayConflict extends Error {}
export function castPlaceholder(type: string, index: number) {
  return type === "json" || type === "jsonb"
    ? `$${index}::pg_catalog.text::pg_catalog.${type}`
    : `$${index}::${type}`;
}
/** ③ A FK of another table that refers to the previewed table. */
export type IncomingReference = {
  name: string;
  definition: string;
  childOid: string;
  schema: string;
  table: string;
  // pg_constraint confdeltype and confupdtype: a no action, r restrict,
  // c cascade, n set null, d set default.
  onDelete: string;
  onUpdate: string;
  columns: string[];
  types: string[];
  keyColumns: string[];
  keyTypes: string[];
  readable: boolean;
};
/** ③ A FK from a new table created on this branch that refers to the previewed
 * table, together with the rows staged into that new table on the branch. */
export type StagedIncomingReference = {
  onDelete: string;
  onUpdate: string;
  columns: readonly string[];
  keyColumns: readonly string[];
  rows: readonly Readonly<Record<string, Cell>>[];
};
/** ③ Find staged new-table FKs on this branch with a row referring to old. */
export async function findStagedReferences(
  scratch: postgres.ISql,
  columns: readonly Column[],
  stagedIncoming: readonly StagedIncomingReference[] | undefined,
  old: ReadonlyMap<string, Cell>,
  keyChanged: (keyColumns: readonly string[]) => boolean,
  signal?: AbortSignal,
): Promise<StagedIncomingReference[]> {
  const found: StagedIncomingReference[] = [];
  for (const staged of stagedIncoming ?? []) {
    if (!keyChanged(staged.keyColumns)) continue;
    const keyValues = staged.keyColumns.map((n) => old.get(n) ?? null);
    if (keyValues.includes(null)) continue;
    const keyTypes = staged.keyColumns.map((n) => {
      const col = columns.find((c) => c.name === n);
      if (!col) throw new UnsupportedRowPreview();
      return col.sqlType;
    });
    for (const stagedRow of staged.rows) {
      const rowValues = staged.columns.map((n) => stagedRow[n] ?? null);
      if (rowValues.includes(null)) continue;
      const [same] = await scratch
        .unsafe<{ same: boolean }[]>(
          `select ${keyTypes
            .map(
              (type, i) =>
                `${castPlaceholder(type, i + 1)} = ${castPlaceholder(type, i + 1 + keyTypes.length)}`,
            )
            .join(" and ")} as same`,
          [...rowValues, ...keyValues],
        )
        .signal(signal);
      if (same?.same) {
        found.push(staged);
        break;
      }
    }
  }
  return found;
}
/** ③ DV-05, DV-08. The branch's own changes to rows of one table, so that a
 * check for rows referring to the previewed row sees the branch, not only the
 * original. */
export type BranchTableRows = {
  /** Native types of unique keys verified on the isolated, branch-created table. */
  stagedKeyTypes?: ReadonlyMap<string, string>;
  schema: string;
  table: string;
  // Original rows the branch deleted or updated, by their original key.
  removed: readonly BranchRowKey[];
  // Rows as the branch leaves them. An updated original row lists only the
  // columns the branch set; the rest are read from the original by origin.
  rows: readonly {
    values: Readonly<Record<string, Cell>>;
    origin?: BranchRowKey;
  }[];
};
export type BranchRowKey = {
  columns: readonly { name: string; type: string }[];
  values: readonly Cell[];
};
/** ③ A delete or referenced key change of a row that rows of other tables
 * refer to on this branch. PostgreSQL refuses it for NO ACTION and RESTRICT.
 * The cascading actions would change those other rows, which the calculation
 * doesn't record yet (P-284). */
export class ReferencedRowChange extends Error {
  constructor(
    readonly cascades: boolean,
    op: "delete" | "update",
  ) {
    super(
      !cascades
        ? "Rows in other tables refer to this row."
        : op === "delete"
          ? "Deleting it would also change rows in other tables, which isn't supported yet."
          : "Changing it would also change rows in other tables, which isn't supported yet.",
    );
  }
}
export type ReplayRow = {
  // Compare an alternative at this position without changing the published prefix.
  trial?: true;
  id: string;
  lifetime: string;
  op: "insert" | "update" | "delete";
  oid?: number;
  values: Record<string, { type: string; text: Cell }>;
  match: Record<string, { type: string; text: Cell }>;
};
type PreviewOperation =
  | { op: "insert" }
  | {
      op: "restore";
      key: {
        kind: "primary" | "unique";
        columns: { name: string; type: string }[];
        oldValues: { text: Cell }[];
      };
    }
  | {
      op: "update" | "delete" | "observe";
      lifetime?: string;
      key: {
        kind: "primary" | "unique";
        columns: { name: string; type: string }[];
        oldValues: { type: string; text: Cell }[];
      };
    };
export async function previewOriginalRow(
  source: postgres.ISql,
  overlay: Overlay,
  target: Target,
  values: Readonly<Record<string, Cell>>,
  operation: PreviewOperation,
  replay: readonly ReplayRow[] = [],
  create?: CreateScratchTable,
  prepare?: Parameters<typeof withRowReplay>[7] & {
    stagedIncoming?: readonly StagedIncomingReference[];
  },
) {
  const name = relation(target),
    signal = readSignals.get(source);
  const consume = async ({
    scratch,
    columns,
    keys,
    oid,
    observed,
    projection,
    blocked,
    replayConflicts,
    incoming,
    referencesTo,
  }: ReplaySnapshot) => {
    if (operation.op === "restore") {
      // The new insert has its own canonical key, but the deleted row's
      // original key definition must still exist and its values must match.
      const prior = operation.key;
      if (
        !keys.some(
          (k) =>
            k.primary === (prior.kind === "primary") &&
            k.columns.length === prior.columns.length &&
            k.columns.every(
              (n, i) =>
                n === prior.columns[i]?.name &&
                columns.find((c) => c.name === n)?.type ===
                  prior.columns[i]?.type &&
                Object.hasOwn(values, n) &&
                values[n] === prior.oldValues[i]?.text &&
                (k.nullsEqual || values[n] !== null),
            ),
        )
      )
        throw new UnsupportedRowPreview();
    }
    if (
      "lifetime" in operation &&
      operation.lifetime &&
      blocked.has(operation.lifetime)
    )
      throw new RowReplayConflict();
    const supplied = Object.keys(values);
    const typeOf = (n: string) => columns.find((c) => c.name === n)?.type;
    const params = supplied.map((n, i) => placeholder(typeOf(n), i + 1));
    const insert = supplied.length
      ? `(${supplied.map(quote).join(",")}) values (${params.join(",")})`
      : "default values";
    let statement = `insert into ${name} ${insert}`;
    const bindings = Object.values(values);
    if (operation.op === "restore") {
      statement = `insert into ${name} (${supplied.map(quote).join(",")}) overriding system value values (${params.join(",")})`;
    }
    // ③ The row before a delete or update, when other tables refer to this one.
    let before: Cell[] | undefined;
    if (
      operation.op === "update" ||
      operation.op === "delete" ||
      operation.op === "observe"
    ) {
      const key = operation.key;
      if (
        !key.columns.length ||
        key.columns.length !== key.oldValues.length ||
        !keys.some(
          (k) =>
            k.primary === (key.kind === "primary") &&
            k.columns.length === key.columns.length &&
            k.columns.every(
              (n, i) =>
                key.columns[i]?.name === n &&
                columns.some(
                  (c) =>
                    c.name === n &&
                    c.type === key.columns[i]?.type &&
                    c.type === key.oldValues[i]?.type,
                ) &&
                (k.nullsEqual || key.oldValues[i]?.text !== null),
            ),
        )
      )
        throw new UnsupportedRowPreview();
      const where = key.columns
        .map(
          (col, i) =>
            `${quote(col.name)} is not distinct from ${placeholder(col.type, bindings.length + i + 1)}`,
        )
        .join(" and ");
      bindings.push(...key.oldValues.map((v) => v.text));
      if (operation.op === "update" && !supplied.length)
        throw new UnsupportedRowPreview();
      if (
        operation.op !== "observe" &&
        (incoming.length || prepare?.stagedIncoming?.length)
      ) {
        const own = key.columns
          .map(
            (col, i) =>
              `${quote(col.name)} is not distinct from ${placeholder(col.type, i + 1)}`,
          )
          .join(" and ");
        [before] = await scratch
          .unsafe<Record<string, Cell>[]>(
            `select ${projection} from ${name} where ${own}`,
            key.oldValues.map((v) => v.text),
          )
          .values()
          .signal(signal);
      }
      statement =
        operation.op === "observe"
          ? `select ${projection} from ${name} where ${where}`
          : operation.op === "delete"
            ? `delete from ${name} where ${where}`
            : `update ${name} set ${supplied.map((n, i) => quote(n) + "=" + params[i]).join(",")} where ${where}`;
    }
    const rows = await scratch
      .unsafe<Record<string, Cell>[]>(
        operation.op === "observe"
          ? statement
          : `${statement} returning ${projection}`,
        bindings,
      )
      .values()
      .signal(signal);
    const row = rows[0];
    if (!row || rows.length !== 1) throw new UnsupportedRowPreview();
    const valueByName = new Map(
      columns.map((column, i) => [
        column.name,
        { type: column.type, text: row[i] ?? null },
      ]),
    );
    if (before) {
      const old = new Map(
        columns.map((column, i) => [column.name, before[i] ?? null]),
      );
      // A delete removes every referenced key. An update only matters when it
      // changes the key a FK refers to.
      const keyChanged = (keyColumns: readonly string[]) =>
        operation.op === "delete" ||
        keyColumns.some(
          (n) => old.get(n) !== (valueByName.get(n)?.text ?? null),
        );
      const affected = incoming.filter((fk) => keyChanged(fk.keyColumns));
      const referenced: { onDelete: string; onUpdate: string }[] = [
        ...(await referencesTo(affected, old)),
        ...(await findStagedReferences(
          scratch,
          columns,
          prepare?.stagedIncoming,
          old,
          keyChanged,
          signal,
        )),
      ];
      if (referenced.length)
        throw new ReferencedRowChange(
          referenced.every(
            (fk) =>
              !["a", "r"].includes(
                operation.op === "delete" ? fk.onDelete : fk.onUpdate,
              ),
          ),
          operation.op === "delete" ? "delete" : "update",
        );
    }
    const cellFor = (name: string) => {
      const cell = valueByName.get(name);
      if (!cell) throw new UnsupportedRowPreview();
      return cell;
    };
    const key = keys.find((k) =>
      k.columns.every((name) => cellFor(name).text !== null || k.nullsEqual),
    );
    const rowKey = key && {
      kind: key.primary ? ("primary" as const) : ("unique" as const),
      columns: key.columns.map((name) => ({
        name,
        type: cellFor(name).type,
      })),
      newValues: key.columns.map(cellFor),
    };
    return {
      replayConflicts,
      ...(rowKey && { rowKey }),
      relationOid: Number(oid),
      structureReadAt: observed.toISOString(),
      columns: columns.map(({ name, type }) => ({ name, type })),
      row: Object.fromEntries(
        columns.map((column, i) => [column.name, row[i]]),
      ),
      primaryKey: keys.find((k) => k.primary)?.columns ?? [],
    };
  };
  return create
    ? withCreatedRowReplay(
        source,
        overlay,
        target,
        values,
        replay,
        create,
        consume,
      )
    : withRowReplay(
        source,
        overlay,
        target,
        values,
        replay,
        consume,
        undefined,
        prepare,
      );
}
export type ReplaySnapshot = {
  scratch: postgres.ISql;
  columns: Column[];
  keys: readonly Awaited<ReturnType<typeof columnsFor>>["keys"][number][];
  oid: string;
  observed: Date;
  // ③ FKs of other tables that refer to this table, and those of them with
  // a row in the original that refers to the given key values.
  incoming: readonly IncomingReference[];
  referencesTo: (
    fks: readonly IncomingReference[],
    row: ReadonlyMap<string, Cell>,
    overrideBranchRows?: readonly BranchTableRows[],
  ) => Promise<IncomingReference[]>;
  projection: string;
  blocked: Set<string>;
  replayConflicts: string[];
  constraintFailures: Map<
    string,
    { code: string; constraint: string | undefined }
  >;
};
type Applied = (step: ReplayRow, tid: string) => void;
// Copy only submitted FK values visible through this reader's signed product
// view. Existing source rows may legitimately reference hidden product IDs.
export async function addPreviewReferences(
  conn: postgres.ISql,
  scratch: postgres.ISql,
  oid: string,
  target: Target,
  values: Readonly<Record<string, Cell>>,
  replay: readonly ReplayRow[],
  literals?: ReadonlyMap<string, ReadonlySet<string>>,
  columnNames?: ReadonlyMap<string, string>,
) {
  const signal = readSignals.get(conn);
  const refs = await conn<
    { name: string; column: string; anchor: string; deleteAction: string }[]
  >`
    select conname as name,column_name as column,anchor,confdeltype as "deleteAction" from (${productForeignKeys(conn)}) fk where fk.conrelid=${oid}::oid`.signal(
    signal,
  );
  if (!refs.length) return;
  await scratch`create temp table if not exists ws_preview_visible(anchor text, id text, primary key(anchor,id)) on commit drop`.signal(
    signal,
  );
  await scratch`create or replace function pg_temp.check_preview_reference() returns trigger language plpgsql as $check$
    declare v text := to_jsonb(new)->>tg_argv[0];
    begin
      if v is not null and not exists(select from pg_temp.ws_preview_visible where anchor=tg_argv[1] and id=v) then
        raise foreign_key_violation using message='The referenced row does not exist.', constraint=tg_name;
      end if;
      return new;
    end
  $check$`.signal(signal);
  await scratch`create schema if not exists work_system_ref`.signal(signal);
  const name = relation(target);
  for (const ref of refs) {
    const view = relation({ schema: "work_system", table: ref.anchor });
    const parent = relation({ schema: "work_system_ref", table: ref.anchor });
    const column = quote(ref.column);
    const finalName = columnNames?.get(ref.column) ?? ref.column;
    const ids = new Set(literals?.get(ref.column));
    for (const step of replay) {
      const id = step.values[finalName]?.text ?? step.values[ref.column]?.text;
      if (typeof id === "string") ids.add(id);
    }
    const requested = values[finalName] ?? values[ref.column];
    if (typeof requested === "string") ids.add(requested);
    await scratch
      .unsafe(
        `create table if not exists ${parent} (id pg_catalog.text primary key)`,
      )
      .signal(signal);
    // PostgreSQL rechecks FKs even on an unrelated UPDATE of a tuple copied in
    // this transaction. The original row proves existence, never permission to
    // write that ID to another row. Keep the two sets separate.
    await scratch
      .unsafe(
        `insert into ${parent} select distinct ${column} from ${name} where ${column} is not null on conflict do nothing`,
      )
      .signal(signal);
    if (ids.size) {
      await conn`set local search_path=public, work_system`.signal(signal);
      await checkedReadStatements(conn, `select id from ${view}`);
      await conn`set local search_path=pg_catalog,pg_temp`.signal(signal);
      const visible = await conn
        .unsafe<{ id: string }[]>(
          `select id from ${view} where id in (select jsonb_array_elements_text($1::text::jsonb))`,
          [JSON.stringify([...ids])],
        )
        .signal(signal);
      await scratch`insert into pg_temp.ws_preview_visible select ${ref.anchor},jsonb_array_elements_text(${JSON.stringify(visible.map((row) => row.id))}::text::jsonb) on conflict do nothing`.signal(
        signal,
      );
      await scratch
        .unsafe(
          `insert into ${parent} select id from pg_temp.ws_preview_visible where anchor=$1 on conflict do nothing`,
          [ref.anchor],
        )
        .signal(signal);
    }
    await scratch
      .unsafe(
        `alter table ${name} add constraint ${quote(ref.name)} foreign key (${column}) references ${parent}(id) ${ref.deleteAction === "n" ? "on delete set null" : "on delete cascade"}`,
      )
      .signal(signal);
    await scratch
      .unsafe(
        `create trigger ${quote(ref.name)} before insert or update of ${column} on ${name} for each row execute function pg_temp.check_preview_reference(${quote(finalName)},${quote(ref.anchor)})`,
      )
      .signal(signal);
  }
}

// P-272 ⓑ. The referenced table is mirrored by its key column only. Keys the
// copied rows already use exist in the original; a key the member submits is
// copied only when this reader can see it (or when it exists on this branch).
export async function addUserReferences(
  conn: postgres.ISql,
  scratch: postgres.ISql,
  target: Target,
  references: readonly UserReference[],
  values: Readonly<Record<string, Cell>>,
  replay: readonly ReplayRow[],
  literals?: ReadonlyMap<string, ReadonlySet<string>>,
  columnNames?: ReadonlyMap<string, string>,
  outgoingBranchRows?: readonly BranchTableRows[],
  skipTargets?: ReadonlySet<string>,
) {
  const signal = readSignals.get(conn);
  const name = relation(target);
  for (const ref of references) {
    const parent = relation({ schema: ref.schema, table: ref.table });
    if (skipTargets?.has(parent)) continue;
    const key = quote(ref.keyColumn);
    const column = quote(ref.column);
    const finalName = columnNames?.get(ref.column) ?? ref.column;
    await scratch
      .unsafe("create schema if not exists " + quote(ref.schema))
      .signal(signal);
    await scratch
      .unsafe(`create table if not exists ${parent} ()`)
      .signal(signal);
    await scratch
      .unsafe(
        `alter table ${parent} add column if not exists ${key} ${ref.keyType} unique`,
      )
      .signal(signal);
    await scratch
      .unsafe(
        `insert into ${parent} (${key}) select distinct ${column} from ${name} where ${column} is not null on conflict do nothing`,
      )
      .signal(signal);
    const requested = new Set(literals?.get(ref.column));
    for (const step of replay) {
      const text =
        step.values[finalName]?.text ?? step.values[ref.column]?.text;
      if (typeof text === "string") requested.add(text);
    }
    const submitted = values[finalName] ?? values[ref.column];
    if (typeof submitted === "string") requested.add(submitted);
    const branchParent = outgoingBranchRows?.find(
      (b) => b.schema === ref.schema && b.table === ref.table,
    );
    if (requested.size) {
      await conn`set local search_path=public, work_system`.signal(signal);
      await checkedReadStatements(conn, `select ${key} from ${parent}`);
      await conn`set local search_path=pg_catalog,pg_temp`.signal(signal);
      const visible = await conn
        .unsafe<{ value: string }[]>(
          `select ${key}::pg_catalog.text as value from ${parent} where ${key}::pg_catalog.text in (select pg_catalog.jsonb_array_elements_text($1::pg_catalog.text::pg_catalog.jsonb))`,
          [JSON.stringify([...requested])],
        )
        .signal(signal);
      const allowed = new Set(visible.map((row) => row.value));
      if (branchParent) {
        for (const branchRow of branchParent.rows) {
          const val = branchRow.values[ref.keyColumn];
          if (typeof val === "string") allowed.add(val);
        }
      }
      if (allowed.size) {
        await scratch
          .unsafe(
            `insert into ${parent} (${key}) select v::${ref.keyType} from pg_catalog.jsonb_array_elements_text($1::pg_catalog.text::pg_catalog.jsonb) as keys(v) on conflict do nothing`,
            [JSON.stringify([...allowed])],
          )
          .signal(signal);
      }
    }
    await scratch
      .unsafe(
        `alter table ${name} add constraint ${quote(ref.name)} ${ref.definition}`,
      )
      .signal(signal);
  }
}

export async function withRowReplay<T>(
  source: postgres.ISql,
  overlay: Overlay,
  target: Target,
  values: Readonly<Record<string, Cell>>,
  replay: readonly ReplayRow[],
  consume: (snapshot: ReplaySnapshot) => Promise<T>,
  applied?: Applied,
  prepare?: {
    beforeCopy?: (oid: number) => Promise<void>;
    extendColumns?: (scratch: postgres.ISql) => Promise<Column[]>;
    // Optional interleaved row and column-add sequence in recorded order.
    timeline?: readonly (
      | { kind: "rows"; steps: readonly ReplayRow[] }
      | { kind: "extend"; run: (scratch: postgres.ISql) => Promise<Column[]> }
    )[];
    // Renames or drops copied columns before the row steps are replayed.
    reshapeColumns?: (
      scratch: postgres.ISql,
      columns: Column[],
    ) => Promise<Column[]>;
    // Optional alterations targeting columns added inside `timeline`.
    postTimelineReshape?: (
      scratch: postgres.ISql,
      columns: Column[],
    ) => Promise<Column[]>;
    captureTupleVersions?: boolean;
    referenceLiterals?: ReadonlyMap<string, ReadonlySet<string>>;
    // Original column name -> name after reshapeColumns, and original dropped columns.
    columnNames?: ReadonlyMap<string, string>;
    droppedColumns?: ReadonlySet<string>;
    addedColumns?: ReadonlySet<string>;
    // ③ The branch's rows of tables that may refer to the target's rows.
    branchRows?: readonly BranchTableRows[];
    // P-284 2b: the branch's rows of parent tables that this table refers to,
    // so keys added or updated on this branch satisfy FK checks during replay.
    outgoingBranchRows?: readonly BranchTableRows[];
  },
) {
  if (
    !target.schema ||
    !target.table ||
    [target.schema, target.table, ...Object.keys(values)].some(
      (s) => s.includes("\0") || Buffer.byteLength(s) > 63,
    ) ||
    /^(pg_|work_system_)/.test(target.schema) ||
    ["information_schema", "work_system"].includes(target.schema)
  ) {
    throw new UnsupportedRowPreview();
  }
  const name = relation(target),
    signal = readSignals.get(source);
  return withCheckedOrdinaryDdlRead(
    source,
    `select * from ${name}`,
    async (conn) => {
      await conn`set local search_path=pg_catalog,pg_temp`.signal(signal);
      const {
        oid,
        observed,
        columns,
        keys,
        checks,
        enums,
        references,
        incoming,
      } = await columnsFor(conn, target, undefined, false, true);
      const referencesTo = async (
        fks: readonly IncomingReference[],
        row: ReadonlyMap<string, Cell>,
        overrideBranchRows?: readonly BranchTableRows[],
      ) => {
        const found: IncomingReference[] = [];
        const branchList = overrideBranchRows ?? prepare?.branchRows;
        for (const fk of fks) {
          const keyValues = fk.keyColumns.map((n) => row.get(n) ?? null);
          // MATCH SIMPLE: a row with a NULL in the FK refers to nothing.
          if (keyValues.includes(null)) continue;
          if (!fk.readable) throw new UnsupportedRowPreview();
          const branch = branchList?.find(
            (b) => b.schema === fk.schema && b.table === fk.table,
          );
          const params: Cell[] = [...keyValues];
          const where = fk.columns.map(
            (n, i) =>
              `${quote(n)} = ${castPlaceholder(fk.keyTypes[i] ?? fk.types[i] ?? "text", i + 1)}`,
          );
          // Original rows the branch deleted or updated are judged by the
          // branch's version of them below.
          for (const key of branch?.removed ?? []) {
            const same = key.columns.map((col, i) => {
              params.push(key.values[i] ?? null);
              return `${quote(col.name)} is not distinct from ${placeholder(col.type, params.length)}`;
            });
            where.push(`not (${same.join(" and ")})`);
          }
          const [hit] = await conn
            .unsafe<{ found: boolean }[]>(
              `select exists(select from ${relation(fk)} where ${where.join(" and ")}) as found`,
              params,
            )
            .signal(signal);
          if (hit?.found || (await branchRefers(fk, keyValues, branch)))
            found.push(fk);
        }
        return found;
      };
      const branchRefers = async (
        fk: IncomingReference,
        keyValues: Cell[],
        branch: BranchTableRows | undefined,
      ) => {
        for (const row of branch?.rows ?? []) {
          const values = fk.columns.map((n) => row.values[n]);
          if (values.includes(undefined) && row.origin) {
            const params = [...row.origin.values];
            const [original] = await conn
              .unsafe(
                `select ${fk.columns.map(quote).join(",")} from ${relation(fk)} where ${row.origin.columns
                  .map(
                    (col, i) =>
                      `${quote(col.name)} is not distinct from ${placeholder(col.type, i + 1)}`,
                  )
                  .join(" and ")}`,
                params,
              )
              .values()
              .signal(signal);
            if (!original) continue;
            fk.columns.forEach((_, i) => {
              values[i] ??= (original[i] as Cell | undefined) ?? null;
            });
          }
          // MATCH SIMPLE again, and a row without the column refers to nothing.
          if (values.some((v) => v === undefined || v === null)) continue;
          const [same] = await conn
            .unsafe<{ same: boolean }[]>(
              `select ${fk.types
                .map(
                  (type, i) =>
                    `${castPlaceholder(type, i + 1)} = ${castPlaceholder(fk.keyTypes[i] ?? type, i + 1 + fk.types.length)}`,
                )
                .join(" and ")} as same`,
              [...values, ...keyValues] as Cell[],
            )
            .signal(signal);
          if (same?.same) return true;
        }
        return false;
      };
      await prepare?.beforeCopy?.(Number(oid));
      const names = columns.map((c) => c.name);
      if (
        !names.length ||
        (!prepare?.extendColumns &&
          !prepare?.timeline &&
          !prepare?.reshapeColumns &&
          Object.keys(values).some((k) => !names.includes(k)))
      )
        throw new UnsupportedRowPreview();
      const identities: (Sequence & { column: string })[] = [];
      const defs: string[] = [];
      for (const c of columns) {
        let def = quote(c.name) + " " + c.sqlType;
        if (c.identity) {
          const seq = await identityFor(conn, oid, c.name);
          def += ` generated ${c.identity === "a" ? "always" : "by default"} as identity (start with ${seq.start} increment by ${seq.increment} minvalue ${seq.min} maxvalue ${seq.max}${seq.cycle ? " cycle" : " no cycle"})`;
          identities.push({ column: c.name, ...seq });
        }
        if (c.defaultExpression) def += " default " + c.defaultExpression;
        if (c.notnull) def += " not null";
        defs.push(def);
      }
      for (const key of [...keys, ...checks])
        defs.push("constraint " + quote(key.name) + " " + key.definition);
      const sourceSemantics = await databaseSemantics(conn, signal);
      // Text renderings of temporal, interval and float values follow these.
      const [rendering] = await conn<
        { zone: string; style: string; interval: string; digits: string }[]
      >`select current_setting('TimeZone') as zone,current_setting('DateStyle') as style,
        current_setting('IntervalStyle') as interval,current_setting('extra_float_digits') as digits`.signal(
        signal,
      );
      return overlay.preview(async (scratch) => {
        await scratch`set local search_path=pg_catalog,pg_temp`.signal(signal);
        if (
          !sourceSemantics ||
          sourceSemantics !== (await databaseSemantics(scratch, signal))
        )
          throw new UnsupportedRowPreview();
        if (rendering)
          await scratch`select set_config('TimeZone',${rendering.zone},true),set_config('DateStyle',${rendering.style},true),
            set_config('IntervalStyle',${rendering.interval},true),set_config('extra_float_digits',${rendering.digits},true)`.signal(
            signal,
          );
        signal?.throwIfAborted();
        if (target.schema !== "public")
          await scratch
            .unsafe("create schema " + quote(target.schema))
            .signal(signal);
        for (const e of enums) {
          await scratch
            .unsafe("create schema if not exists " + quote(e.schema))
            .signal(signal);
          await scratch
            .unsafe(
              `create type ${relation({ schema: e.schema, table: e.name })} as enum (${e.labels.map((label) => "'" + label.replaceAll("'", "''") + "'").join(",")})`,
            )
            .signal(signal);
        }
        await scratch
          .unsafe(`create table ${name} (${defs.join(",")})`)
          .signal(signal);
        const projection = columns
          .map((c) =>
            // json_populate_recordset reproduces a JSON value exactly for a
            // json or jsonb column, so those cells must stay JSON, not strings.
            ["json", "jsonb"].includes(c.type)
              ? quote(c.name)
              : quote(c.name) + "::pg_catalog.text as " + quote(c.name),
          )
          .join(",");
        let read = `select pg_catalog.row_to_json(snapshot.*)::text as encoded from (select ${projection} from ${name}) snapshot`;
        let copy = `insert into ${name} overriding system value select * from pg_catalog.json_populate_recordset(null::${name},$1::pg_catalog.text::pg_catalog.json)`;
        if (prepare?.captureTupleVersions) {
          // RETURNING pairs each source revision with the actual inserted tuple.
          // No ordering assumption or extra user-table column is required.
          await scratch`create temp table ws_edit_tuple_versions(tid text primary key, revision text not null)`.signal(
            signal,
          );
          await scratch`grant select on pg_temp.ws_edit_tuple_versions to ws_sql_reader`.signal(
            signal,
          );
          read = `select json_build_object('cells',row_to_json(snapshot.*),
            'revision',concat_ws('/',pg_relation_filenode(r.tableoid),r.xmin,r.ctid))::text as encoded
            from ${name} r cross join lateral (select ${projection}) snapshot`;
          const fields = names.map(quote);
          copy = `with copied as (
            merge into ${name} t using (select json_populate_record(null::${name},item->'cells') as cells,
              item->>'revision' as revision from json_array_elements($1::text::json) item) b on false
            when not matched then insert (${fields.join(",")}) overriding system value
            values (${fields.map((f) => `(b.cells).${f}`).join(",")})
            returning t.ctid::text as tid, b.revision)
            insert into pg_temp.ws_edit_tuple_versions select tid,revision from copied`;
        }
        for await (const rows of conn
          .unsafe<{ encoded: string }[]>(read)
          .signal(signal)
          .cursor(256)) {
          await scratch
            .unsafe(copy, [
              "[" + rows.map((row) => row.encoded).join(",") + "]",
            ])
            .signal(signal);
        }
        await addPreviewReferences(
          conn,
          scratch,
          oid,
          target,
          values,
          replay,
          prepare?.referenceLiterals,
          prepare?.columnNames,
        );
        await addUserReferences(
          conn,
          scratch,
          target,
          references,
          values,
          replay,
          prepare?.referenceLiterals,
          prepare?.columnNames,
          prepare?.outgoingBranchRows,
        );
        for (const s of identities) {
          const state = await sequencePosition(conn, s);
          await scratch`select pg_catalog.setval(pg_catalog.pg_get_serial_sequence(${name},${s.column}),${state.value}::bigint,${state.called})`.signal(
            signal,
          );
        }
        const dropped = prepare?.droppedColumns;
        const renameCol = (n: string) => prepare?.columnNames?.get(n) ?? n;
        const replayedKeys = keys
          .filter((k) => !k.columns.some((n) => dropped?.has(n)))
          .map((k) => ({ ...k, columns: k.columns.map(renameCol) }));
        const replayedIncoming = incoming
          .filter((fk) => !fk.keyColumns.some((n) => dropped?.has(n)))
          .map((fk) => ({
            ...fk,
            keyColumns: fk.keyColumns.map(renameCol),
          }));
        if (prepare?.timeline) {
          let currentColumns = prepare.reshapeColumns
            ? await prepare.reshapeColumns(scratch, columns)
            : [...columns];
          const currentIdentities = identities
            .filter((s) => !dropped?.has(s.column))
            .map((s) => ({ ...s, column: renameCol(s.column) }));
          const addedLater = new Set<string>();
          const replayState = createReplayState();
          for (const segment of prepare.timeline) {
            if (segment.kind === "extend") {
              const extra = await segment.run(scratch);
              currentColumns = currentColumns.concat(extra);
              for (const c of extra) addedLater.add(c.name);
              await appendAddedIdentities(
                scratch,
                target,
                extra,
                currentIdentities,
                signal,
              );
            } else {
              await runReplaySteps(
                scratch,
                target,
                currentColumns,
                currentIdentities,
                segment.steps,
                replayState,
                signal,
                applied,
                Number(oid),
                addedLater,
              );
            }
          }
          const finalColumns = prepare.postTimelineReshape
            ? await prepare.postTimelineReshape(scratch, currentColumns)
            : currentColumns;
          if (
            !finalColumns.length ||
            Object.keys(values).some(
              (k) => !finalColumns.some((c) => c.name === k),
            )
          )
            throw new UnsupportedRowPreview();
          const finalProjection = finalColumns
            .map((c) => quote(c.name) + "::pg_catalog.text as " + quote(c.name))
            .join(",");
          return consume({
            scratch,
            columns: finalColumns,
            keys: replayedKeys,
            oid,
            observed,
            incoming: replayedIncoming,
            referencesTo,
            projection: finalProjection,
            blocked: replayState.blocked,
            constraintFailures: replayState.constraintFailures,
            replayConflicts: replayState.replayConflicts,
          });
        }
        const addedColumns = prepare?.extendColumns
          ? await prepare.extendColumns(scratch)
          : [];
        const stagedColumns = columns.concat(addedColumns);
        await appendAddedIdentities(
          scratch,
          target,
          addedColumns,
          identities,
          signal,
        );
        const replayedColumns = prepare?.reshapeColumns
          ? await prepare.reshapeColumns(scratch, stagedColumns)
          : stagedColumns;
        if (
          !replayedColumns.length ||
          Object.keys(values).some(
            (k) => !replayedColumns.some((c) => c.name === k),
          )
        )
          throw new UnsupportedRowPreview();
        const replayedIdentities = identities
          .filter((s) => !dropped?.has(s.column))
          .map((s) => ({ ...s, column: renameCol(s.column) }));
        await appendAddedIdentities(
          scratch,
          target,
          replayedColumns,
          replayedIdentities,
          signal,
        );
        const addedLater = new Set([
          ...stagedColumns
            .slice(columns.length)
            .filter((c) => !dropped?.has(c.name))
            .map((c) => renameCol(c.name)),
          ...(prepare?.addedColumns ?? []),
        ]);
        return replayOnScratch(
          scratch,
          target,
          {
            oid,
            observed,
            columns: replayedColumns,
            keys: replayedKeys,
            incoming: replayedIncoming,
            referencesTo,
          },
          replayedIdentities,
          replay,
          consume,
          signal,
          applied,
          Number(oid),
          addedLater,
        );
      });
    },
  );
}

// A callback that copies an existing original table (an external RDB table)
// returns copiedOriginal, so the copy is checked with the original-table rules,
// which allow catalog-only CHECKs, defaults and enum types.
export type CreateScratchTable = (
  source: postgres.ISql,
  scratch: postgres.ISql,
  values: Readonly<Record<string, Cell>>,
  replay: readonly ReplayRow[],
) => Promise<undefined | { copiedOriginal: true }>;

export function withCreatedRowReplay<T>(
  source: postgres.ISql,
  overlay: Overlay,
  target: Target,
  values: Readonly<Record<string, Cell>>,
  replay: readonly ReplayRow[],
  create: CreateScratchTable,
  consume: (snapshot: ReplaySnapshot) => Promise<T>,
  applied?: Applied,
) {
  const signal = readSignals.get(source);
  return withCheckedOrdinaryDdlRead(source, "select 1", async (conn) => {
    await conn`set local search_path=pg_catalog,pg_temp`.signal(signal);
    const signature = await databaseSemantics(conn, signal);
    return overlay.preview(async (scratch) => {
      await scratch`set local search_path=pg_catalog,pg_temp`.signal(signal);
      if (
        !signature ||
        signature !== (await databaseSemantics(scratch, signal))
      )
        throw new UnsupportedRowPreview();
      const created = await create(conn, scratch, values, replay);
      return replayCreatedRowsOnScratch(
        scratch,
        target,
        values,
        replay,
        consume,
        signal,
        applied,
        created?.copiedOriginal,
      );
    });
  });
}

export async function replayCreatedRowsOnScratch<T>(
  scratch: postgres.ISql,
  target: Target,
  values: Readonly<Record<string, Cell>>,
  replay: readonly ReplayRow[],
  consume: (snapshot: ReplaySnapshot) => Promise<T>,
  signal?: AbortSignal,
  applied?: Applied,
  copiedOriginal = false,
) {
  const [fresh] =
    await scratch`select c.oid::text as oid from pg_catalog.pg_class c join pg_catalog.pg_namespace n on n.oid=c.relnamespace where n.nspname=${target.schema} and c.relname=${target.table}`.signal(
      signal,
    );
  if (!fresh?.oid) throw new UnsupportedRowPreview();
  const metadata = copiedOriginal
    ? await columnsFor(scratch, target)
    : await columnsFor(scratch, target, fresh.oid, true);
  if (metadata.oid !== fresh.oid) throw new UnsupportedRowPreview();
  if (
    Object.keys(values).some(
      (key) => !metadata.columns.some((col) => col.name === key),
    )
  )
    throw new UnsupportedRowPreview();
  const identities = await Promise.all(
    metadata.columns
      .filter((col) => col.identity)
      .map(async ({ name }) => ({
        ...(await identityFor(scratch, metadata.oid, name)),
        column: name,
      })),
  );
  return replayOnScratch(
    scratch,
    target,
    metadata,
    identities,
    replay,
    consume,
    signal,
    applied,
  );
}

async function appendAddedIdentities(
  scratch: postgres.ISql,
  target: Target,
  addedColumns: readonly Column[],
  identities: (Sequence & { column: string })[],
  signal?: AbortSignal,
) {
  const newIdentities = addedColumns.filter((c) => c.identity);
  if (!newIdentities.length) return;
  const [scratchTable] =
    await scratch`select c.oid::text as oid from pg_catalog.pg_class c join pg_catalog.pg_namespace n on n.oid=c.relnamespace where n.nspname=${target.schema} and c.relname=${target.table}`.signal(
      signal,
    );
  if (!scratchTable?.oid) return;
  for (const col of newIdentities) {
    if (identities.some((s) => s.column === col.name)) continue;
    const seq = await identityFor(scratch, scratchTable.oid, col.name);
    identities.push({ column: col.name, ...seq });
  }
}

function createReplayState() {
  return {
    constraintFailures: new Map<
      string,
      { code: string; constraint: string | undefined }
    >(),
    replayConflicts: [] as string[],
    blocked: new Set<string>(),
  };
}

async function runReplaySteps(
  scratch: postgres.ISql,
  target: Target,
  columns: readonly Column[],
  identities: readonly (Sequence & { column: string })[],
  replay: readonly ReplayRow[],
  state: ReturnType<typeof createReplayState>,
  signal?: AbortSignal,
  applied?: Applied,
  sourceOid?: number,
  addedLater: ReadonlySet<string> = new Set(),
) {
  const name = relation(target);
  const names = columns.map((c) => c.name);
  const { constraintFailures, replayConflicts, blocked } = state;
  for (const step of replay) {
    if (blocked.has(step.lifetime)) {
      replayConflicts.push(step.id);
      continue;
    }
    await scratch`savepoint ws_replay_row`.signal(signal);
    try {
      const entries = Object.entries(step.values),
        match = Object.entries(step.match);
      if (
        step.oid !== sourceOid ||
        [...entries, ...match].some(
          ([n, v]) => !columns.some((c) => c.name === n && c.type === v.type),
        )
      )
        throw new UnsupportedRowPreview();
      const verifyOnly =
        step.op === "update" &&
        isUnchangedIdentityUpdate(columns, step.values, step.match);
      const assignments = verifyOnly ? [] : entries;
      const args = assignments.map(([, v]) => v.text);
      const where = match
        .map(([n, v]) => {
          args.push(v.text);
          return (
            quote(n) +
            " is not distinct from " +
            placeholder(v.type, args.length)
          );
        })
        .join(" and ");
      const set = assignments
        .map(([n, v], i) => quote(n) + "=" + placeholder(v.type, i + 1))
        .join(",");
      let stmt: string | undefined;
      if (
        step.op === "insert" &&
        names.every((n) => Object.hasOwn(step.values, n) || addedLater.has(n))
      )
        stmt = `insert into ${name} (${entries.map(([n]) => quote(n)).join(",")}) overriding system value values (${entries.map(([, v], i) => placeholder(v.type, i + 1)).join(",")})`;
      if (verifyOnly && where)
        stmt = `select ctid::text as tid from ${name} where ${where}`;
      if (step.op === "update" && where && set)
        stmt = `update ${name} set ${set} where ${where}`;
      if (step.op === "delete" && where && !set)
        stmt = `delete from ${name} where ${where}`;
      if (!stmt) throw new UnsupportedRowPreview();
      const result = await scratch
        .unsafe<{ tid: string }[]>(
          applied && !verifyOnly ? stmt + " returning ctid::text as tid" : stmt,
          args,
        )
        .signal(signal);
      if (result.count !== 1) throw new UnsupportedRowPreview();
      if (
        !verifyOnly &&
        identities.some((s) => Object.hasOwn(step.values, s.column))
      ) {
        // Only the scratch sequence advances. Mirror the approved writer's DEFAULT calculation.
        const { advanceOriginalIdentity } = await import(
          "./apply-original-inserts.ts"
        );
        const [scratchTable] =
          await scratch`select c.oid::text as oid from pg_catalog.pg_class c join pg_catalog.pg_namespace n on n.oid=c.relnamespace where n.nspname=${target.schema} and c.relname=${target.table}`.signal(
            signal,
          );
        for (const s of identities) {
          const value = step.values[s.column];
          if (value)
            await advanceOriginalIdentity(
              scratch,
              target,
              String(scratchTable?.oid),
              { name: s.column, type: value.type },
              value.text,
            );
        }
      }
      if (step.trial)
        await scratch`rollback to savepoint ws_replay_row`.signal(signal);
      await scratch`release savepoint ws_replay_row`.signal(signal);
      if (!step.trial && result[0]) applied?.(step, result[0].tid);
    } catch (e) {
      if (
        !(
          e instanceof UnsupportedRowPreview ||
          (e instanceof Error &&
            "code" in e &&
            (e.code === "conflict" ||
              e.code === "428C9" ||
              /^(22|23)/.test(String(e.code))))
        )
      )
        throw e;
      await scratch`rollback to savepoint ws_replay_row`.signal(signal);
      await scratch`release savepoint ws_replay_row`.signal(signal);
      if (e instanceof Error && "code" in e && /^23/.test(String(e.code))) {
        constraintFailures.set(step.id, {
          code: String(e.code),
          constraint:
            "constraint_name" in e ? String(e.constraint_name) : undefined,
        });
      }
      if (!step.trial) blocked.add(step.lifetime);
      replayConflicts.push(step.id);
    }
  }
}

export async function replayOnScratch<T>(
  scratch: postgres.ISql,
  target: Target,
  {
    oid,
    observed,
    columns,
    keys,
    incoming,
    referencesTo,
  }: Pick<
    ReplaySnapshot,
    "oid" | "observed" | "columns" | "keys" | "incoming"
  > &
    Partial<Pick<ReplaySnapshot, "referencesTo">>,
  identities: readonly (Sequence & { column: string })[],
  replay: readonly ReplayRow[],
  consume: (snapshot: ReplaySnapshot) => Promise<T>,
  signal?: AbortSignal,
  applied?: Applied,
  sourceOid?: number,
  // Columns added after the copy. A row inserted before they were added
  // takes their defaults, as it does when the original applies the change.
  addedLater: ReadonlySet<string> = new Set(),
) {
  const projection = columns
    .map((c) => quote(c.name) + "::pg_catalog.text as " + quote(c.name))
    .join(",");
  const state = createReplayState();
  await runReplaySteps(
    scratch,
    target,
    columns,
    identities,
    replay,
    state,
    signal,
    applied,
    sourceOid,
    addedLater,
  );
  return consume({
    scratch,
    columns,
    keys,
    oid,
    observed,
    incoming,
    // A table created in this branch has no referring rows in the original.
    referencesTo: referencesTo ?? (async () => []),
    projection,
    blocked: state.blocked,
    constraintFailures: state.constraintFailures,
    replayConflicts: state.replayConflicts,
  });
}
