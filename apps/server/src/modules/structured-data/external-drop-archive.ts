import type { ExternalSession } from "@work-system/db/external-rdb";
import { quote } from "@work-system/db/row-preview";
import type { tableArchive } from "@work-system/protocol/table-drop";
import type { z } from "zod";
import { CommandError } from "../../registry.ts";
import type { ExternalTableDefinition } from "./external-structure.ts";

type Tx = ExternalSession["tx"];
type Column = z.output<typeof tableArchive>["columns"][number];

function unsupported(detail: string) {
  return new CommandError(
    "invalid_input",
    `This table cannot be deleted because its ${detail} cannot be restored.`,
  );
}

// Limit this check to table deletion. Column and row edits do not recreate the table.
export async function inspectExternalDrop(
  tx: Tx,
  table: ExternalTableDefinition,
  includeIndexes: boolean,
  includedSchemas: readonly string[],
) {
  const [state] = await tx<
    {
      owner: string;
      ownerOid: number;
      creatable: boolean;
      access: boolean;
      policies: boolean;
      referencesUsable: boolean;
      references: string;
      triggers: boolean;
      unsupported: string | null;
    }[]
  >`
    select pg_get_userbyid(c.relowner) as owner,c.relowner::int8::float8 as "ownerOid",
      has_schema_privilege(c.relnamespace,'CREATE') as creatable,
      (pg_get_userbyid(c.relowner) <> current_user or c.relacl is not null
       or exists(select from pg_attribute a where a.attrelid=c.oid and a.attacl is not null)
       or exists(select from pg_default_acl d where d.defaclrole=c.relowner
           and d.defaclnamespace in (0,c.relnamespace) and d.defaclobjtype='r')) as access,
      (select coalesce(json_agg(s.schema order by s.schema collate "C"),'[]')::text from
        (select distinct ns.nspname::text as schema from pg_constraint f join pg_class parent on parent.oid=f.confrelid
         join pg_namespace ns on ns.oid=parent.relnamespace where f.conrelid=c.oid and f.contype='f') s) as references,
      not exists(select from pg_constraint f join pg_class parent on parent.oid=f.confrelid
        cross join unnest(f.confkey) key(num) where f.conrelid=c.oid and f.contype='f'
        and (not has_schema_privilege(parent.relnamespace,'USAGE') or not has_column_privilege(parent.oid,key.num,'REFERENCES'))) as "referencesUsable",
      (c.relrowsecurity or c.relforcerowsecurity or exists(select from pg_policy where polrelid=c.oid)) as policies,
      exists(select from pg_trigger where tgrelid=c.oid and (not tgisinternal or tgenabled<>'O')) as triggers,
      case when c.relpersistence<>'p' or c.reloptions is not null or c.reltablespace<>0 or c.relreplident<>'d'
       or c.reloftype<>0 or exists(select from pg_type t where t.oid=c.reltype and
         (t.typacl is not null or obj_description(t.oid,'pg_type') is not null))
       or current_setting('default_tablespace')<>''
       or c.relam<>(select oid from pg_am where amname=current_setting('default_table_access_method'))
       or exists(select from pg_inherits where inhrelid=c.oid or inhparent=c.oid)
       or exists(select from pg_rewrite where ev_class=c.oid)
       or exists(select from pg_publication_rel where prrelid=c.oid)
       or exists(select from pg_statistic_ext where stxrelid=c.oid)
       or exists(select from pg_seclabel where classoid='pg_class'::regclass and objoid=c.oid)
       or exists(select from pg_depend where classid='pg_class'::regclass and objid=c.oid and deptype in ('e','x'))
       then 'table settings'
       when exists(select from pg_attribute a join pg_type t on t.oid=a.atttypid where a.attrelid=c.oid
          and a.attnum>0 and not a.attisdropped and (not has_type_privilege(t.oid,'USAGE') or a.attcollation<>t.typcollation or a.attstorage<>t.typstorage
          or coalesce(to_jsonb(a)->>'attcompression','')<>'' or coalesce(a.attstattarget,-1)<>-1 or exists(select from unnest(a.attoptions) opt where opt !~ '^pg_attver=[0-9]+$')))
       then 'column settings'
       when exists(select from pg_constraint k where k.conrelid=c.oid and
          (k.contype not in ('n','p','u','c','f','x') or obj_description(k.oid,'pg_constraint') is not null
           or (k.contype in ('p','u','n') and (k.condeferrable or not k.convalidated
             or coalesce((to_jsonb(k)->>'conperiod')::boolean,false)
             or not coalesce((to_jsonb(k)->>'conenforced')::boolean,true)))
           or (k.contype='n' and (k.connoinherit or k.conname<>c.relname||'_'||
               (select attname from pg_attribute where attrelid=c.oid and attnum=k.conkey[1])||'_not_null'))))
       then 'constraint settings'
       when exists(select from pg_index i join pg_class idx on idx.oid=i.indexrelid
          left join pg_constraint k on k.conrelid=c.oid and k.conindid=idx.oid and k.contype in ('p','u','x')
          where i.indrelid=c.oid and
          (not i.indisvalid or i.indisclustered or idx.reltablespace<>0 or idx.reloptions is not null or exists(select from pg_seclabel where classoid='pg_class'::regclass and objoid=idx.oid)
           or obj_description(idx.oid,'pg_class') is not null
           or (k.oid is null and (i.indisunique or not ${includeIndexes}))
           or (coalesce(k.contype::text,'')<>'x' and
              (i.indexprs is not null or i.indpred is not null or i.indnkeyatts<>i.indnatts
               or coalesce((to_jsonb(i)->>'indnullsnotdistinct')::boolean,false)
               or idx.relam<>(select oid from pg_am where amname='btree')
               or exists(select from unnest(i.indoption) opt where opt<>0)
               or exists(select from unnest(i.indclass) oc join pg_opclass o on o.oid=oc where not o.opcdefault)
               or exists(select from unnest(i.indkey,i.indcollation) k(attnum,coll)
                  join pg_attribute a on a.attrelid=c.oid and a.attnum=k.attnum where a.attcollation<>k.coll)))))
       then 'index settings' end as unsupported
    from pg_class c where c.oid=${table.oid}::oid`;
  if (!state) throw unsupported("definition");
  if (state.access) throw unsupported("owner or access privileges");
  if (!state.creatable)
    throw new CommandError(
      "forbidden",
      "This database connection can't recreate the table in its schema.",
      403,
    );
  const referencedSchemas: string[] = JSON.parse(state.references);
  if (
    !state.referencesUsable ||
    referencedSchemas.some((schema) => !includedSchemas.includes(schema))
  )
    throw unsupported("foreign key references");
  if (state.policies) throw unsupported("row security policies");
  if (state.triggers) throw unsupported("trigger settings");
  if (state.unsupported) throw unsupported(state.unsupported);

  const sequences = new Map<string, NonNullable<Column["sequence"]>>();
  const owned = await tx<
    {
      column: string;
      name: string;
      schema: string;
      supported: boolean;
      start: string;
      increment: string;
      min: string;
      max: string;
      cycle: boolean;
    }[]
  >`
    select a.attname as column, s.relname as name,n.nspname as schema,
      q.seqstart::text as start,q.seqincrement::text as increment,q.seqmin::text as min,
      q.seqmax::text as max,q.seqcycle as cycle,
      (s.relacl is null and s.relowner=c.relowner and s.relnamespace=c.relnamespace
       and s.relpersistence='p' and q.seqtypid=a.atttypid and q.seqcache=1
       and obj_description(s.oid,'pg_class') is null
       and not exists(select from pg_seclabel where classoid='pg_class'::regclass and objoid=s.oid)
       and not exists(select from pg_default_acl where defaclrole=c.relowner
          and defaclnamespace in (0,c.relnamespace) and defaclobjtype='S')
       and (a.attidentity<>'' or pg_get_expr(ad.adbin,ad.adrelid)=format('nextval(%L::regclass)',s.oid::regclass::text))) as supported
    from pg_depend d join pg_class c on c.oid=d.refobjid
    join pg_class s on s.oid=d.objid and s.relkind='S' join pg_namespace n on n.oid=s.relnamespace
    join pg_sequence q on q.seqrelid=s.oid join pg_attribute a on a.attrelid=c.oid and a.attnum=d.refobjsubid
    left join pg_attrdef ad on ad.adrelid=c.oid and ad.adnum=a.attnum
    where c.oid=${table.oid}::oid and d.classid='pg_class'::regclass and d.refclassid='pg_class'::regclass and d.deptype in ('a','i')`;
  for (const seq of owned) {
    if (!seq.supported || sequences.has(seq.column))
      throw unsupported("sequence settings");
    const relation = `${quote(seq.schema)}.${quote(seq.name)}`;
    // The table owns this sequence. Reaffirm its owner to lock it without overwriting sequence options.
    await tx.unsafe(`alter sequence ${relation} owner to current_user`);
    const [position] = await tx.unsafe<{ value: string; called: boolean }[]>(
      `select last_value::text as value,is_called as called from ${relation}`,
    );
    if (!position) throw unsupported("sequence position");
    sequences.set(seq.column, {
      name: seq.name,
      start: seq.start,
      increment: seq.increment,
      min: seq.min,
      max: seq.max,
      cycle: seq.cycle,
      acl: "",
      ...position,
    });
  }
  return {
    externalRestore: {
      version: 1 as const,
      owner: state.owner,
      ownerOid: state.ownerOid,
      access: "owner-default" as const,
      rowSecurity: false as const,
      userTriggers: 0 as const,
      referencedSchemas,
    },
    sequences,
  };
}
