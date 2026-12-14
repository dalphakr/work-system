import { createHash } from "node:crypto";
import { isDeepStrictEqual as equal } from "node:util";
import { sql } from "drizzle-orm";
import type postgres from "postgres";
import { advanceOriginalIdentity } from "./apply-original-inserts.ts";
import type { Transaction } from "./index.ts";
import { installProductRowTriggers } from "./install-row-triggers.ts";
import { OrdinaryDdlGuardError } from "./ordinary-ddl-read.ts";
import { trackedRelation } from "./original-row-tracker.ts";
import {
  OriginalInsertError,
  type OriginalWriteScope,
} from "./original-writer.ts";
import { columnsFor, identityFor, quote, relation } from "./row-preview.ts";
import { dataOnlyPulls, dataPullHistory } from "./schema/data-pulls.ts";
import { checkSchema, SqlPolicyError } from "./sql-policy.ts";
import { inspectTarget } from "./table-column-add.ts";
import {
  type ApprovedDrop,
  exclusive,
  scan,
  versionSql,
  writeRetained,
} from "./table-column-drop.ts";
import {
  createTableApplier,
  defaultExpression,
} from "./table-create-preview.ts";
import {
  createOrdinaryIndex,
  type IndexDefinition,
  ordinaryIndexes,
} from "./table-index.ts";

type Target = { schema: string; table: string };
type Sequence = {
  name: string;
  value: string;
  called: boolean;
  start: string;
  increment: string;
  min: string;
  max: string;
  cycle: boolean;
  acl: string;
};
type Column = {
  name: string;
  type: string;
  nullable: boolean;
  notNullName: string | null;
  defaultValue: string | null;
  description: string | null;
  identity: "" | "a" | "d";
  sequence: Sequence | null;
};
type Definition = {
  description: string | null;
  acl: string;
  columns: Column[];
  indexes?: IndexDefinition[];
  keys: { name: string; primary: boolean; columns: string[] }[];
};
export type TableDeletion = {
  before: {
    relationOid: number;
    definitionHash: string;
    definition: Definition;
    dataHash: string;
  };
  after: null;
  keptValues: ApprovedDrop["keptValues"];
};
const unsupported = () =>
  new SqlPolicyError("The complete table definition cannot be retained.");
const conflict = () => new OriginalInsertError("conflict");
function checkedDefault(value: string | null) {
  if (value === null) return "";
  return defaultExpression(
    value.replace(
      /::(?:text|character varying|smallint|integer|bigint|numeric|boolean)$/u,
      "",
    ),
  );
}
async function describe(
  c: postgres.ISql,
  t: Target,
  oid: number,
  lockSequences: boolean,
  includeIndexes: boolean,
): Promise<Definition> {
  const { keys, tracker } = await columnsFor(c, t, String(oid));
  const [table] = await c<{ description: string | null; acl: string }[]>`
 select obj_description(r.oid,'pg_class') as description,coalesce(r.relacl::text,'') as acl from pg_class r
 where r.oid=${oid}::oid and r.relpersistence='p' and r.reloptions is null and r.reltablespace=0 and r.relreplident='d'
 and coalesce(r.relacl,acldefault('r',r.relowner)) = coalesce((select defaclacl from pg_default_acl
    where defaclrole=r.relowner and defaclnamespace=0 and defaclobjtype='r'),acldefault('r',r.relowner))
 and not exists(select from pg_default_acl where defaclrole=r.relowner and defaclnamespace=r.relnamespace and defaclobjtype='r')
 and (${!!tracker} or not exists(select from pg_trigger where tgrelid=r.oid))
 and has_schema_privilege('ws_sql_writer',r.relnamespace,'CREATE')
 and not exists(select from pg_depend d join pg_class owned on owned.oid=d.objid and owned.relkind='S'
   where d.refclassid='pg_class'::regclass and d.refobjid=r.oid and d.classid='pg_class'::regclass and d.deptype='a')
 and not exists(select from pg_publication_rel where prrelid=r.oid)
 and not exists(select from pg_seclabel where classoid='pg_class'::regclass and objoid=r.oid)
 and not exists(select from pg_depend where classid='pg_class'::regclass and objid=r.oid and deptype='e')
 and not exists(select from pg_statistic_ext where stxrelid=r.oid)
 and not exists(select from pg_constraint k where (k.confrelid=r.oid or k.conrelid=r.oid) and k.contype not in ('n','p','u'))
 and not exists(select from pg_index i join pg_class idx on idx.oid=i.indexrelid where i.indrelid=r.oid and
 ((not ${includeIndexes} and not exists(select from pg_constraint k where k.conrelid=r.oid and k.conindid=i.indexrelid))
 or i.indnkeyatts<>i.indnatts or i.indnullsnotdistinct or i.indisclustered or idx.reloptions is not null or idx.reltablespace<>0
 or exists(select from unnest(i.indoption) o where o<>0) or obj_description(idx.oid,'pg_class') is not null))
 and not exists(select from pg_constraint k where k.conrelid=r.oid and
 (k.condeferrable or k.connoinherit and k.contype='n' or obj_description(k.oid,'pg_constraint') is not null))
 and not exists(select from pg_attribute a join pg_type ty on ty.oid=a.atttypid
 where a.attrelid=r.oid and a.attnum>0 and not a.attisdropped and (a.attacl is not null or ty.typnamespace<>'pg_catalog'::regnamespace
 or exists(select from unnest(a.attoptions) opt where opt !~ '^pg_attver=[0-9]+$') or a.attstorage<>ty.typstorage or a.attstattarget is not null or a.attcompression<>''))
 and not exists(select from aclexplode(r.relacl) a where a.grantee<>r.relowner and
 (a.grantee<>(select oid from pg_roles where rolname='ws_sql_reader') or a.privilege_type<>'SELECT' or a.is_grantable))
 `;
  if (!table) throw unsupported();
  const metadata = await c<Omit<Column, "sequence">[]>`
 select a.attname::text as name, format_type(a.atttypid,a.atttypmod) as type, not a.attnotnull as nullable,
 (select k.conname::text from pg_constraint k where k.conrelid=a.attrelid and k.contype='n' and k.conkey=array[a.attnum]) as "notNullName",
 pg_get_expr(d.adbin,d.adrelid) as "defaultValue",col_description(a.attrelid,a.attnum) as description,a.attidentity::text as identity
 from pg_attribute a left join pg_attrdef d on d.adrelid=a.attrelid and d.adnum=a.attnum
 where a.attrelid=${oid}::oid and a.attnum>0 and not a.attisdropped order by a.attnum`;
  if (!metadata.length) throw unsupported();
  const columns: Column[] = [];
  for (const col of metadata) {
    if (
      !/^(?:smallint|integer|bigint|text|uuid|boolean|date|bytea|real|double precision|numeric(?:\(\d+,\d+\))?|character varying(?:\(\d+\))?|timestamp (?:with|without) time zone)$/.test(
        col.type,
      )
    )
      throw unsupported();
    checkedDefault(col.defaultValue);
    let sequence: Sequence | null = null;
    if (col.identity) {
      const s = await identityFor(c, String(oid), col.name);
      if (!s.writerOwns || s.cycle || s.schema !== t.schema)
        throw unsupported();
      const seq = relation({ schema: s.schema, table: s.name });
      const [props] =
        await c`select coalesce(relacl::text,'') as acl from pg_class where oid=to_regclass(${seq}) and relacl is null and obj_description(oid,'pg_class') is null`;
      if (!props) throw unsupported();
      if (lockSequences) await c.unsafe("alter sequence " + seq + " cache 1");
      const [role] = await c`select current_role::text as name`;
      if (role?.name === "ws_sql_reader") await c`set local role ws_sql_writer`;
      const [pos] = await c.unsafe<{ value: string; called: boolean }[]>(
        "select last_value::text as value,is_called as called from " + seq,
      );
      if (role?.name === "ws_sql_reader") await c`set local role ws_sql_reader`;
      if (!pos) throw unsupported();
      sequence = {
        name: s.name,
        start: s.start,
        increment: s.increment,
        min: s.min,
        max: s.max,
        cycle: s.cycle,
        acl: props.acl,
        ...pos,
      };
    }
    columns.push({ ...col, sequence });
  }
  const indexes = includeIndexes
    ? (await ordinaryIndexes(c, oid)).map(({ name, columns }) => ({
        name,
        columns,
      }))
    : [];
  return {
    ...table,
    ...(indexes.length && { indexes }),
    columns,
    keys: Array.from(keys, (k) => ({
      name: k.name,
      primary: k.primary,
      columns: k.columns,
    })),
  };
}

export async function observeTableDrop(
  c: postgres.ISql,
  t: Target,
  budget: number,
  options: {
    lockSequences?: boolean;
    includeIndexes?: boolean;
    recordedSchema?: string;
  } = {},
) {
  const meta = await inspectTarget(c, t);
  const definition = await describe(
    c,
    t,
    meta.relationOid,
    !!options.lockSequences,
    !!options.includeIndexes,
  );
  const names = definition.columns.map((col) => col.name);
  const array =
    "array_to_json(array[" +
    names.map((name) => quote(name) + "::text").join(",") +
    "]::text[])";
  const hash = createHash("sha256");
  const pk = definition.keys.find((k) => k.primary);
  let rowCount = 0;
  const rows: Extract<TableDeletion["keptValues"], { kind: "rows" }>["rows"] =
    [];
  for await (const page of scan<{ v: (string | null)[]; x: string }>(
    c,
    "select " +
      array +
      " as v," +
      versionSql +
      " as x from only " +
      relation(t) +
      " order by (" +
      array +
      ')::text collate "C", xmin::text collate "C"',
  )) {
    for (const { v, x } of page) {
      if (!x) throw unsupported();
      hash.update(JSON.stringify([v, x]) + "\n");
      if (++rowCount <= budget) {
        const values = Object.fromEntries(names.map((name, i) => [name, v[i]]));
        rows.push({
          schemaName: options.recordedSchema ?? t.schema,
          tableName: t.table,
          values,
          primaryKey: pk
            ? Object.fromEntries(pk.columns.map((n) => [n, values[n]]))
            : null,
        });
      } else if (rowCount === budget + 1) rows.length = 0;
    }
  }
  return {
    structureReadAt: meta.at,
    before: {
      relationOid: meta.relationOid,
      definitionHash: meta.definitionHash,
      definition,
      dataHash: hash.digest("hex"),
    },
    after: null,
    keptValues:
      rowCount > budget
        ? { kind: "not_kept", rowCount }
        : { kind: "rows", rows },
  } satisfies TableDeletion & { structureReadAt: string };
}

export async function applyTableDrop(
  tx: Transaction,
  scope: OriginalWriteScope,
  t: Target,
  approved: TableDeletion,
  budget: number,
) {
  return writeRetained(tx, scope, [approved.before.relationOid], async (c) => {
    await exclusive(c, t);
    const actual = await observeTableDrop(c, t, budget, {
      lockSequences: true,
      includeIndexes: !!approved.before.definition.indexes,
    });
    if (
      !equal(actual.before, approved.before) ||
      !equal(approved.keptValues, actual.keptValues)
    )
      throw conflict();
    // Only the merge writer can attest to the installed trigger pair. The
    // approved definition hash covers their catalog rows under this lock.
    const tracked = !!(await trackedRelation(
      c,
      String(actual.before.relationOid),
    ));
    await c.unsafe("drop table " + relation(t) + " restrict");
    return tracked;
  });
}

export async function observeTableRestore(
  c: postgres.ISql,
  t: Target,
  drop: TableDeletion,
  historyId: string,
  changeId: string,
  options?: { expectedSchemaOid?: number },
) {
  checkSchema(t.schema, false);
  const { relationOid, definitionHash, definition } = drop.before;
  const names = [
    t.table,
    ...(definition.indexes ?? []).map((i) => i.name),
    ...definition.keys.map((k) => k.name),
    ...definition.columns.flatMap((col) =>
      col.sequence ? [col.sequence.name] : [],
    ),
  ];
  const [free] =
    await c`select statement_timestamp() as at from pg_namespace n where n.nspname::text=${t.schema}
    and (${options?.expectedSchemaOid ?? null}::oid is null or n.oid=${options?.expectedSchemaOid ?? null}::oid)
    and has_schema_privilege('ws_sql_writer',n.oid,'USAGE') and has_schema_privilege('ws_sql_writer',n.oid,'CREATE')
    and not exists(select from pg_class r where r.relnamespace=n.oid and r.relname::text in (select jsonb_array_elements_text(${JSON.stringify(names)}::text::jsonb)))
    and not exists(select from pg_type ty where ty.typnamespace=n.oid and ty.typname::text=${t.table})`;
  if (!free || drop.keptValues.kind !== "rows") throw conflict();
  return {
    structureReadAt: new Date(free.at).toISOString(),
    before: { relationOid, definitionHash, historyId, changeId },
    after: definition,
  };
}

export async function applyTableRestore(
  tx: Transaction,
  scope: OriginalWriteScope,
  t: Target,
  source: TableDeletion,
  restore: Omit<
    Awaited<ReturnType<typeof observeTableRestore>>,
    "structureReadAt"
  >,
  options?: { sourceSchema?: string; expectedSchemaOid?: number },
) {
  const sourceSchema = options?.sourceSchema ?? t.schema;
  // Read the writer's attestation from the merged PR, never from the
  // submitted restore. No old triggers, SQL text or row witnesses are copied.
  const [proof] = await tx.execute<{ tracked: boolean }>(sql`
    select coalesce(item->'before'->'verifiedRowTracking'='true'::jsonb,false) as tracked
    from ${dataPullHistory} h left join ${dataOnlyPulls} p on p.thread_id=h.pull_id
    cross join lateral jsonb_array_elements(h.changes) item
    where h.id=${restore.before.historyId}::uuid and h.rdb_id=${scope.rdbId}::uuid
      and item->>'id'=${restore.before.changeId} and item->>'op'='structure'
      and item->>'rdbId'=${scope.rdbId} and item->>'schemaName'=${sourceSchema} and item->>'tableName'=${t.table}
      and (${sourceSchema === t.schema} or exists(
        select from jsonb_array_elements(h.changes) ren
        where ren->>'op'='structure' and ren->>'targetKind'='schema'
          and ren->>'rdbId'=${scope.rdbId} and ren->'after'->>'name'=${t.schema}))
      and item->'after'='null'::jsonb and item->'keptValues'->>'kind'='rows'
      and ((item->'before') - 'verifiedRowTracking'::text)=${JSON.stringify(source.before)}::text::jsonb
      and (not (item->'before' ? 'verifiedRowTracking') or
           (item->'before'->'verifiedRowTracking'='true'::jsonb and p.state='merged' and p.version=h.version))`);
  if (!proof) throw conflict();
  return writeRetained(tx, scope, [], async (c) => {
    const [gate] = await c`select pg_try_advisory_xact_lock(128006,12) as ok`;
    if (!gate?.ok) throw new OrdinaryDdlGuardError("busy");
    const trusted = await observeTableRestore(
      c,
      t,
      source,
      restore.before.historyId,
      restore.before.changeId,
      options?.expectedSchemaOid !== undefined
        ? { expectedSchemaOid: options.expectedSchemaOid }
        : undefined,
    );
    if (
      !equal(restore.before, trusted.before) ||
      !equal(restore.after, trusted.after) ||
      source.keptValues.kind !== "rows"
    )
      throw conflict();
    const d = trusted.after;
    const compiler = await createTableApplier(c, c, "original");
    await compiler.applyOne({
      schema: t.schema,
      definition: {
        name: t.table,
        description: d.description ?? "",
        columns: d.columns.map((col) => ({
          name: col.name,
          type: col.type,
          nullable: col.nullable,
          defaultValue: col.identity
            ? "generated by default as identity"
            : checkedDefault(col.defaultValue),
          primaryKey: false,
          unique: false,
        })),
      },
    });
    const table = relation(t);
    const meta = await inspectTarget(c, t);
    for (const k of d.keys)
      await c.unsafe(
        "alter table only " +
          table +
          " add constraint " +
          quote(k.name) +
          (k.primary ? " primary key (" : " unique (") +
          k.columns.map(quote).join(",") +
          ")",
      );
    if (d.description === "")
      await c.unsafe("comment on table " + table + " is ''");
    for (const col of d.columns) {
      if (col.notNullName) {
        const [nn] =
          await c`select k.conname::text as name from pg_constraint k join pg_attribute a on a.attrelid=k.conrelid and k.conkey=array[a.attnum] where k.conrelid=${meta.relationOid}::oid and k.contype='n' and a.attname::text=${col.name}`;
        if (!nn) throw conflict();
        if (nn.name !== col.notNullName)
          await c.unsafe(
            "alter table " +
              table +
              " rename constraint " +
              quote(nn.name) +
              " to " +
              quote(col.notNullName),
          );
      }
      if (col.description !== null) {
        const [stmt] =
          await c`select format('comment on column %I.%I.%I is %L',${t.schema}::text,${t.table}::text,${col.name}::text,${col.description}::text) as sql`;
        if (!stmt) throw conflict();
        await c.unsafe(stmt.sql);
      }
      if (!col.sequence) continue;
      const s = col.sequence;
      const generated = await identityFor(
        c,
        String(meta.relationOid),
        col.name,
      );
      const seq = relation({ schema: t.schema, table: s.name });
      if (s.name !== generated.name)
        await c.unsafe(
          "alter sequence " +
            relation({ schema: t.schema, table: generated.name }) +
            " rename to " +
            quote(s.name),
        );
      if (col.identity === "a")
        await c.unsafe(
          "alter table " +
            table +
            " alter column " +
            quote(col.name) +
            " set generated always",
        );
      if (![s.increment, s.start, s.min, s.max].every((v) => /^-?\d+$/.test(v)))
        throw conflict();
      await c.unsafe(
        "alter sequence " +
          seq +
          " increment by " +
          s.increment +
          " minvalue " +
          s.min +
          " maxvalue " +
          s.max +
          " start with " +
          s.start +
          " restart with " +
          s.start +
          (s.cycle ? " cycle" : " no cycle"),
      );
      // This sequence belongs to a table just created inside this transaction.
      await c`select setval(${seq}::regclass,${s.value}::bigint,${s.called})`;
    }
    for (const index of d.indexes ?? [])
      await createOrdinaryIndex(c, t, meta.relationOid, index);
    if (!equal(d, await describe(c, t, meta.relationOid, false, !!d.indexes)))
      throw conflict();
    // Values originate in the authorized, applied History, including SQL NULL and keyless duplicates.
    const cols = d.columns.map((col) => quote(col.name)).join(",");
    const rows = source.keptValues.rows.map((row) => row.values);
    const result = await c.unsafe(
      "insert into " +
        table +
        " (" +
        cols +
        ") overriding system value select " +
        cols +
        " from json_populate_recordset(null::" +
        table +
        ",$1::json)",
      [JSON.stringify(rows)],
    );
    if (result.count !== rows.length) throw conflict();
    for (const col of d.columns) {
      const seq = col.sequence;
      if (!seq || !rows.length) continue;
      const next =
        BigInt(seq.value) + (seq.called ? BigInt(seq.increment) : 0n);
      if (!rows.some((values) => values[col.name] === String(next))) continue;
      const pgType =
        col.type === "smallint"
          ? "int2"
          : col.type === "integer"
            ? "int4"
            : "int8";
      await advanceOriginalIdentity(
        c,
        t,
        String(meta.relationOid),
        { name: col.name, type: pgType },
        String(next),
      );
    }
    if (proof.tracked) {
      if (meta.relationOid === source.before.relationOid) throw conflict();
      await installProductRowTriggers(c, t, String(meta.relationOid));
    }
    return meta.relationOid;
  });
}
