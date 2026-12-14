import type postgres from "postgres";

// Only a verified release's external product pool calls this bootstrap. The
// presence of the namespace, including a cleared or stale comment, is final.
// Neither an app restart nor Refresh can re-enroll an existing primary.
export async function initializeExternalReadControl(product: postgres.Sql) {
  await product.begin(async (tx) => {
    await tx`set local search_path = pg_catalog, pg_temp`;
    const [state] = await tx`select not pg_is_in_recovery()
      and to_regnamespace('work_system_external_read_control') is null
      and pg_has_role(current_user,datdba,'USAGE') and has_database_privilege(current_user,oid,'CREATE')
      and exists (select from pg_event_trigger where evtname='ws_require_release' and evtenabled='A')
      as initialize from pg_database where datname=current_database()`;
    if (!state?.initialize) return;
    await tx`select pg_advisory_xact_lock(128006,14)`;
    const [existing] =
      await tx`select to_regnamespace('work_system_external_read_control') is not null as present`;
    if (existing?.present) return;
    await tx`create schema work_system_external_read_control authorization pg_database_owner`;
    await tx`do $enroll$
      declare stamp text;
      begin
        select concat_ws('/','ws-read-v1',oid,extract(epoch from pg_postmaster_start_time()),
          left(pg_walfile_name(pg_current_wal_lsn()),8),gen_random_uuid()) into strict stamp
          from pg_database where datname=current_database();
        execute format('comment on schema work_system_external_read_control is %L',stamp);
      end $enroll$`;
  });
}
