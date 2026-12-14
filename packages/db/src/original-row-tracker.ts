// Catalog-only checks also run under ws_sql_reader. Neither SQL role receives
// USAGE on the internal schema or EXECUTE on a ledger function.
import { randomUUID } from "node:crypto";
import type postgres from "postgres";
import { readSignals } from "./read-signal.ts";

const followHash =
  "f70e05a58216f1ac70d2630ee84538fea31f7a308e643049430019b2c95aa165";
const timestampFollowHash =
  "8b8724accce54294a4a6e890e2d02202a1d23d36f6da4ddb172e33c55a0e873d";
const widerFollowHash =
  "6e2a694ae8206c46d4a71bf9b3867cbfee09886984510b0ed5417d5ef7ca7e66";
const invalidateHash =
  "7f244f8e2c24625ae0f8f982b66e3a8d07460e225aa76f1f27a833a7964ef754";

export async function trackingFunctions(conn: postgres.ISql) {
  const rows = await conn<{ name: string; oid: string; generation: string }[]>`
    select p.proname as name,p.oid::text as oid,concat(p.oid,'/',p.xmin,'/',p.ctid) as generation from pg_proc p
    join pg_namespace n on n.oid=p.pronamespace join pg_language l on l.oid=p.prolang
    join pg_class ledger on ledger.relnamespace=n.oid and ledger.relname='original_row_witness'
    where n.nspname='work_system_internal' and p.proowner=ledger.relowner and p.proowner=n.nspowner
    and not pg_has_role('ws_sql_writer',p.proowner,'SET') and not pg_has_role('ws_sql_reader',p.proowner,'SET')
    and not has_function_privilege('ws_sql_writer',p.oid,'EXECUTE') and not has_function_privilege('ws_sql_reader',p.oid,'EXECUTE')
    and not exists(select from (values ('ws_sql_reader'::name),('ws_sql_writer'::name)) roles(role)
      where has_table_privilege(role,ledger.oid,'INSERT,UPDATE,DELETE,TRUNCATE,TRIGGER')
      or has_any_column_privilege(role,ledger.oid,'INSERT,UPDATE'))
    and p.prosecdef and p.pronargs=0 and p.proconfig=array['search_path=pg_catalog, pg_temp'] and l.lanname='plpgsql'
    and ((p.proname='follow_original_row' and p.prorettype='trigger'::regtype and encode(sha256(convert_to(p.prosrc,'UTF8')),'hex')=${followHash})
    or (p.proname='follow_original_row_v2' and p.prorettype='trigger'::regtype and encode(sha256(convert_to(p.prosrc,'UTF8')),'hex')=${timestampFollowHash})
    or (p.proname='follow_original_row_v3' and p.prorettype='trigger'::regtype and encode(sha256(convert_to(p.prosrc,'UTF8')),'hex')=${widerFollowHash})
    or (p.proname='invalidate_original_rows' and p.prorettype='event_trigger'::regtype and encode(sha256(convert_to(p.prosrc,'UTF8')),'hex')=${invalidateHash}))`.signal(
    readSignals.get(conn),
  );
  const follow = rows.find((r) => r.name === "follow_original_row")?.oid;
  const invalidate = rows.find(
    (r) => r.name === "invalidate_original_rows",
  )?.oid;
  const timestamp = rows.find((r) => r.name === "follow_original_row_v2");
  const wider = rows.find((r) => r.name === "follow_original_row_v3");
  return follow && invalidate
    ? { follow, timestamp, wider, invalidate }
    : undefined;
}

export async function trackingFence(conn: postgres.ISql, invalidate: string) {
  const [fence] = await conn<
    { version: string }[]
  >`select concat(e.oid, '/',e.xmin,'/',e.ctid) as version from pg_event_trigger e
 where evtname='ws_original_row_ddl' and evtevent='ddl_command_end' and evtenabled='A' and evttags is null
 and evtfoid=${invalidate}::oid and current_setting('event_triggers')='on'`.signal(
    readSignals.get(conn),
  );
  return fence;
}

// Only PostgreSQL's two enabled referencing-side checks for a supported DB-06
// key may coexist with the row-lifetime triggers. Incoming and custom FKs
// still have observable effects that the isolated row snapshot cannot copy.
export function productForeignKeys(conn: postgres.ISql) {
  return conn`select k.oid, k.conrelid, k.conname, k.confdeltype, col.attname as column_name,
    anchor.relname as anchor, ins.oid as insert_trigger, upd.oid as update_trigger
    from pg_constraint k
    join pg_class anchor on anchor.oid=k.confrelid
    join pg_namespace ns on ns.oid=anchor.relnamespace
    join pg_attribute pk on pk.attrelid=anchor.oid and k.confkey=array[pk.attnum]
    join pg_attribute col on col.attrelid=k.conrelid and k.conkey=array[col.attnum]
    join pg_trigger ins on ins.tgconstraint=k.oid and ins.tgrelid=k.conrelid and ins.tgconstrrelid=k.confrelid
    join pg_trigger upd on upd.tgconstraint=k.oid and upd.tgrelid=k.conrelid and upd.tgconstrrelid=k.confrelid
    where k.contype='f' and k.convalidated and k.conenforced and not k.condeferrable
    and k.confmatchtype='s' and k.confupdtype='a' and k.confdeltype in ('n','c')
    and ns.nspname='work_system_ref' and anchor.relname in ('members','projects','channels','threads','issues')
    and anchor.relkind='r' and pk.attname='id' and col.atttypid='text'::regtype and pk.atttypid=col.atttypid
    and ins.tgisinternal and upd.tgisinternal and ins.tgenabled='O' and upd.tgenabled='O'
    and ins.tgtype=5 and upd.tgtype=17
    and ins.tgfoid='pg_catalog."RI_FKey_check_ins"()'::regprocedure
    and upd.tgfoid='pg_catalog."RI_FKey_check_upd"()'::regprocedure`;
}
// PostgreSQL's two referencing-side checks of a P-272 ⓑ reference to another
// user table only read that table.
export function userReferenceCheckTrigger(conn: postgres.ISql) {
  return conn`exists(select from pg_constraint k join pg_class p on p.oid=k.confrelid join pg_namespace pn on pn.oid=p.relnamespace
    where k.oid=tg.tgconstraint and k.conrelid=tg.tgrelid and k.confrelid<>tg.tgrelid and k.contype='f'
      and pn.nspname !~ '^(pg_|work_system)' and pn.nspname<>'information_schema'
      and tg.tgisinternal and tg.tgenabled='O' and tg.tgfoid in
        ('pg_catalog."RI_FKey_check_ins"()'::regprocedure,'pg_catalog."RI_FKey_check_upd"()'::regprocedure))`;
}
// ③ The referenced side of such a reference. PostgreSQL's internal triggers
// on the referenced table only check or act on the referencing table, so
// they don't change rows of the table they are attached to.
export function userReferencedKeyTrigger(conn: postgres.ISql) {
  return conn`exists(select from pg_constraint k join pg_class ch on ch.oid=k.conrelid join pg_namespace cn on cn.oid=ch.relnamespace
    where k.oid=tg.tgconstraint and k.confrelid=tg.tgrelid and k.conrelid<>tg.tgrelid and k.contype='f'
      and cn.nspname !~ '^(pg_|work_system)' and cn.nspname<>'information_schema'
      and tg.tgisinternal and tg.tgenabled='O' and tg.tgfoid in
        ('pg_catalog."RI_FKey_noaction_del"()'::regprocedure,'pg_catalog."RI_FKey_noaction_upd"()'::regprocedure,
         'pg_catalog."RI_FKey_restrict_del"()'::regprocedure,'pg_catalog."RI_FKey_restrict_upd"()'::regprocedure,
         'pg_catalog."RI_FKey_cascade_del"()'::regprocedure,'pg_catalog."RI_FKey_cascade_upd"()'::regprocedure,
         'pg_catalog."RI_FKey_setnull_del"()'::regprocedure,'pg_catalog."RI_FKey_setnull_upd"()'::regprocedure,
         'pg_catalog."RI_FKey_setdefault_del"()'::regprocedure,'pg_catalog."RI_FKey_setdefault_upd"()'::regprocedure))`;
}
export function referenceCheckTrigger(conn: postgres.ISql) {
  return conn`(exists(select from (${productForeignKeys(conn)}) fk
    where fk.conrelid=tg.tgrelid and tg.oid in (fk.insert_trigger,fk.update_trigger))
    or ${userReferenceCheckTrigger(conn)} or ${userReferencedKeyTrigger(conn)})`;
}

export async function trackedRelation(conn: postgres.ISql, oid: string) {
  const functions = await trackingFunctions(conn);
  if (!functions) return;
  const fence = await trackingFence(conn, functions.invalidate);
  if (!fence) return;
  const triggers = await conn<
    {
      oid: string;
      name: string;
      type: number;
      stamp: string;
      functionOid: string;
      valid: boolean;
    }[]
  >`
 select oid::text as oid,tgname as name,tgfoid::text as "functionOid",tgtype as type,concat(xmin,'/',ctid) as stamp,
 (tgfoid in (${functions.follow}::oid,${functions.timestamp?.oid ?? null}::oid,${functions.wider?.oid ?? null}::oid) and tgenabled='A' and tgqual is null and tgnargs=0 and tgattr=''::int2vector
 and not tgisinternal and tgconstraint=0 and tgoldtable is null and tgnewtable is null) as valid
 from pg_trigger tg where tgrelid=${oid}::oid and not ${referenceCheckTrigger(conn)}`.signal(
    readSignals.get(conn),
  );
  const watch = triggers.find(
    (t) => t.valid && t.type === 25 && t.name === "ws_original_row_watch",
  );
  const truncate = triggers.find(
    (t) => t.valid && t.type === 32 && t.name === "ws_original_row_truncate",
  );
  if (
    triggers.length === 2 &&
    watch &&
    truncate &&
    watch.functionOid === truncate.functionOid
  ) {
    // v2 and v3 witnesses also bind the follower's pg_proc generation.
    const follower = [functions.timestamp, functions.wider].find(
      (f) => f?.oid === watch.functionOid,
    );
    return {
      watch: watch.oid,
      truncate: truncate.oid,
      fence: [
        fence.version,
        watch.stamp,
        truncate.stamp,
        ...(follower ? [follower.generation] : []),
      ].join(";"),
    };
  }
}

// The caller has verified the built-in constraint and tracker and holds the
// source transaction. Numeric key values come from PostgreSQL, never JS numbers.
export async function storeRowWitness(
  conn: postgres.ISql,
  workspaceId: string,
  relationOid: number,
  constraint: { oid: string; nullsEqual: boolean },
  tracker: { watch: string; truncate: string; fence: string },
  keyJson: string,
) {
  const id = randomUUID();
  await conn`insert into work_system_internal.original_row_witness
 (id,workspace_id,relation_oid,constraint_oid,watch_oid,truncate_oid,fence_version,current_key,nulls_equal)
 values(${id},${workspaceId},${relationOid},${constraint.oid},${tracker.watch},${tracker.truncate},${tracker.fence},${keyJson}::text::jsonb,${constraint.nullsEqual})`;
  return id;
}
