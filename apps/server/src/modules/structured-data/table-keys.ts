import type { RowAnchor } from "@work-system/protocol/data-channels";
import { sql } from "drizzle-orm";

export type OriginalTableKey = {
  primary: boolean;
  deferrable: boolean;
  nullsEqual: boolean;
  columns: RowAnchor["columns"];
};

// A committed primary key identifies the row for comments even when deferred.
// Editors can only use keys whose uniqueness is checked on every statement.
export function originalTableKeys(oid: number) {
  return sql`coalesce((
    select jsonb_agg(jsonb_build_object(
      'primary', i.indisprimary,
      'deferrable', k.condeferrable,
      'nullsEqual', coalesce((to_jsonb(i)->>'indnullsnotdistinct')::boolean,false),
      'columns', (
        select jsonb_agg(jsonb_build_object('name', a.attname, 'type', t.typname) order by u.pos)
        from unnest(i.indkey) with ordinality u(num,pos)
        join pg_attribute a on a.attrelid=i.indrelid and a.attnum=u.num
        join pg_type t on t.oid=a.atttypid
        where u.pos<=i.indnkeyatts)
    ) order by i.indisprimary desc,k.oid)
    from pg_constraint k join pg_index i on i.indexrelid=k.conindid
    where k.conrelid=${oid}::oid and k.contype in ('p','u')
      and k.convalidated and coalesce((to_jsonb(k)->>'conenforced')::boolean,true) and i.indisvalid and i.indisready and i.indislive
  ), '[]'::jsonb)`;
}
