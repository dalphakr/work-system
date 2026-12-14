import type { ExternalSession } from "@work-system/db/external-rdb";
import {
  quote,
  type ReplaySnapshot,
  relation,
} from "@work-system/db/row-preview";
import { CommandError } from "../../registry.ts";

type Target = { schema: string; table: string };

// The caller has proved and locked this heap with externalMemberSqlRelations.
// Copy its stored values without installing defaults, generated expressions,
// indexes or other executable objects from the external database.
export async function copyExternalReadTable(
  { tx }: ExternalSession,
  scratch: ReplaySnapshot["scratch"],
  target: Target,
  signal: AbortSignal,
  limit: number,
  createEnum: (schema: string, name: string, labels: string[]) => Promise<void>,
) {
  const name = relation(target);
  const [count] = await tx
    .unsafe<{ over: boolean }[]>(
      `select pg_catalog.count(*) > $1 as over from (select from only ${name} limit $2) rows`,
      [limit, limit + 1],
    )
    .signal(signal);
  if (count?.over)
    throw new CommandError(
      "invalid_input",
      "On an external database, SQL that reads a table this branch changed can read other tables of up to 10,000 rows.",
    );

  await tx`set local search_path=pg_catalog`.signal(signal);
  const columns = await tx<
    {
      name: string;
      sqlType: string;
      defaultCollation: boolean;
      typeSchema: string;
      typeName: string;
      labels: string[] | null;
    }[]
  >`
    select a.attname as name, pg_catalog.format_type(a.atttypid,a.atttypmod) as "sqlType",
           a.attcollation=t.typcollation as "defaultCollation", n.nspname as "typeSchema", t.typname as "typeName",
           case when t.typtype='e' then coalesce((select pg_catalog.json_agg(e.enumlabel order by e.enumsortorder)
             from pg_catalog.pg_enum e where e.enumtypid=t.oid),'[]'::pg_catalog.json) end as labels
      from pg_catalog.pg_attribute a join pg_catalog.pg_type t on t.oid=a.atttypid
      join pg_catalog.pg_namespace n on n.oid=t.typnamespace
     where a.attrelid=${name}::pg_catalog.regclass and a.attnum>0 and not a.attisdropped order by a.attnum`.signal(
    signal,
  );
  if (columns.some((c) => !c.defaultCollation))
    throw new CommandError(
      "invalid_input",
      "This preview cannot reproduce the external column collation.",
    );
  for (const column of columns)
    if (column.labels !== null)
      await createEnum(column.typeSchema, column.typeName, column.labels);
  await scratch
    .unsafe(
      `create table ${name} (${columns.map((c) => `${quote(c.name)} ${c.sqlType}`).join(",")})`,
    )
    .signal(signal);

  // Wire text preserves bigint, numeric and JSON without JS parsing. SQL NULL
  // stays distinct from the characters 'null' in a stored JSON value.
  const casts = columns.map((c, i) => `(row.value->>${i})::${c.sqlType}`);
  const insert = `insert into ${name} select ${casts.join(",")} from pg_catalog.json_array_elements($1::pg_catalog.text::pg_catalog.json) row(value)`;
  for await (const rows of tx
    .unsafe(`select * from only ${name}`)
    .raw()
    .signal(signal)
    .cursor(256)) {
    const values = rows.map((row) =>
      row.map((cell) => cell?.toString("utf8") ?? null),
    );
    await scratch.unsafe(insert, [JSON.stringify(values)]).signal(signal);
  }
}
