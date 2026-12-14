import { randomUUID } from "node:crypto";
import type postgres from "postgres";
import { readSignals } from "./read-signal.ts";
import { databaseSemantics, quote, relation } from "./row-preview.ts";
import { SqlPolicyError } from "./sql-policy.ts";
import { scan } from "./table-column-drop.ts";

// Used with pg_index i and pg_class idx. Rebuilding an index must never
// execute an operator, function, collation or access method supplied by a user.
export function retainedIndexSupported(c: postgres.ISql) {
  return c`idx.relkind='i' and idx.relam=(select oid from pg_am where amname='btree')
    and exists(select from pg_class r where r.oid=i.indrelid and r.relowner=idx.relowner and r.relnamespace=idx.relnamespace)
    and i.indisvalid and i.indisready and i.indislive and not i.indisprimary and not i.indisexclusion
    and not exists(select from pg_constraint k where k.conindid=i.indexrelid
      and not (k.contype='u' and k.conrelid=i.indrelid and k.convalidated and not k.condeferrable))
    and not exists(select from unnest(i.indclass) op join pg_opclass oc on oc.oid=op
      where oc.oid>=16384 or oc.opcnamespace<>'pg_catalog'::regnamespace or not oc.opcdefault)
    and not exists(select from unnest(i.indcollation) col where col not in (0,'default'::regcollation))
    and not exists(select from pg_depend d where d.classid='pg_class'::regclass and d.objid=i.indexrelid
      and not ((d.refclassid='pg_class'::regclass and d.refobjid=i.indrelid)
        or (d.refclassid='pg_constraint'::regclass and exists(select from pg_constraint k
          where k.oid=d.refobjid and k.contype='u' and k.conindid=i.indexrelid))
        or (d.refclassid in ('pg_proc'::regclass,'pg_type'::regclass,'pg_operator'::regclass,
          'pg_collation'::regclass,'pg_opclass'::regclass) and d.refobjid<16384)))`;
}

type Target = { schema: string; table: string };
type Index = {
  name: string;
  unique: boolean;
  nullsEqual: boolean;
  keys: string[];
  predicate: string | null;
  attributes: number[];
};

// Replay the catalog's index expressions only on the isolated writer, with
// the same projected column types and PostgreSQL's native uniqueness rules.
export async function previewRetainedIndexes(
  source: postgres.ISql,
  scratch: postgres.ISql,
  target: Target,
  oid: number,
  column: number,
  types: ReadonlyMap<string, string>,
  dropped: readonly number[],
) {
  const signal = readSignals.get(source);
  const indexes = await source<Index[]>`
    select idx.relname::text as name,i.indisunique as unique,i.indnullsnotdistinct as "nullsEqual",
      array(select pg_get_indexdef(i.indexrelid,pos,false) from generate_series(1,i.indnkeyatts) pos order by pos) as keys,
      pg_get_expr(i.indpred,i.indrelid) as predicate, refs.nums as attributes
    from pg_index i join pg_class idx on idx.oid=i.indexrelid
    cross join lateral (select array(select n::int from unnest(i.indkey) n where n>0 union
      select d.refobjsubid from pg_depend d where d.classid='pg_class'::regclass and d.objid=i.indexrelid
        and d.refclassid='pg_class'::regclass and d.refobjid=i.indrelid and d.refobjsubid>0) as nums) refs
    where i.indrelid=${oid}::oid and ${column}=any(refs.nums) and not (i.indexrelid=any(${dropped}::oid[]))
      and (i.indisunique or i.indexprs is not null or i.indpred is not null)
      and ${retainedIndexSupported(source)}`.signal(signal);
  if (!indexes.length) return;
  const signature = await databaseSemantics(source, signal);
  if (!signature || signature !== (await databaseSemantics(scratch, signal)))
    throw new SqlPolicyError(
      "The isolated writer has different database settings.",
    );
  const [format] = await source<
    { zone: string; dates: string; intervals: string; digits: string }[]
  >`
    select current_setting('TimeZone') as zone,current_setting('DateStyle') as dates,
      current_setting('IntervalStyle') as intervals,current_setting('extra_float_digits') as digits`.signal(
    signal,
  );
  if (!format)
    throw new SqlPolicyError("Could not read the database settings.");
  await scratch`select set_config('TimeZone',${format.zone},true),set_config('DateStyle',${format.dates},true),
    set_config('IntervalStyle',${format.intervals},true),set_config('extra_float_digits',${format.digits},true)`.signal(
    signal,
  );
  const columns = await source<
    { name: string; type: string; builtin: boolean }[]
  >`
    select a.attname::text as name,format_type(a.atttypid,a.atttypmod) as type, (t.typnamespace='pg_catalog'::regnamespace and t.oid<16384) as builtin
    from pg_attribute a join pg_type t on t.oid=a.atttypid where a.attrelid=${oid}::oid
      and a.attnum=any(${[...new Set(indexes.flatMap((i) => i.attributes))]}::int[])
      and a.attnum>0 and not a.attisdropped order by a.attnum`.signal(signal);
  // Do not transmit custom type output, enum definitions or values to a
  // different database without reconstructing their type identity there.
  if (
    columns.some(
      (c) =>
        !c.builtin ||
        !/^(?:smallint|integer|bigint|boolean|text|uuid|jsonb?|date|real|double precision|numeric(?:\(\d+,-?\d+\))?|character(?: varying)?(?:\(\d+\))?|(?:time|timestamp)(?:\(\d+\))? (?:with|without) time zone|interval)$/u.test(
          c.type,
        ),
    )
  )
    throw new SqlPolicyError(
      "The indexed column types cannot be checked on the isolated writer.",
    );
  const table = quote(`retained_${randomUUID().replaceAll("-", "")}`);
  const projected = columns.map((c) => ({
    name: quote(c.name),
    type: types.get(c.name) ?? c.type,
  }));
  const definitions = projected.map((c) => `${c.name} ${c.type}`).join(",");
  const inputs = projected.map((c) => `${c.name}::text`).join(",");
  const casts = projected.map((c, i) => `(r->>${i})::${c.type}`).join(",");
  await scratch
    .unsafe(`create temp table ${table} (${definitions})`)
    .signal(signal);
  const rows = `select array_to_json(array[${inputs}]) as cells from only ${relation(target)}`;
  for await (const page of scan<{ cells: (string | null)[] }>(source, rows)) {
    await scratch
      .unsafe(
        `insert into ${table} select ${casts} from json_array_elements($1::text::json) r`,
        [JSON.stringify(page.map((r) => r.cells))],
      )
      .signal(signal);
  }
  for (const index of indexes) {
    try {
      const keys = index.keys.map((key) => `(${key})`).join(",");
      const kind = index.unique ? "unique index" : "index";
      const nulls = index.nullsEqual ? " nulls not distinct" : "";
      const predicate = index.predicate ? ` where ${index.predicate}` : "";
      await scratch
        .unsafe(`create ${kind} on ${table} (${keys})${nulls}${predicate}`)
        .signal(signal);
    } catch (error) {
      if (error instanceof Error && "code" in error && error.code === "23505")
        throw new SqlPolicyError(
          `Narrowing this column would create duplicate values for "${index.name}".`,
        );
      if (
        error instanceof Error &&
        "code" in error &&
        typeof error.code === "string" &&
        /^(22|42)/.test(error.code)
      )
        throw new SqlPolicyError(
          `Index "${index.name}" cannot be rebuilt with the narrowed column values.`,
        );
      throw error;
    }
  }
}
