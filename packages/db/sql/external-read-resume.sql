-- Run with psql -X -v ON_ERROR_STOP=1 as the owner of the release guard.
-- A generation belongs to this primary, database and postmaster lifetime.
BEGIN;
SET LOCAL search_path = pg_catalog, pg_temp;
SET LOCAL work_system.release = 'dba-maintenance';
SELECT pg_advisory_xact_lock(128006, 14);
SELECT pg_advisory_xact_lock(128006, 15);
DO $resume$
DECLARE
  stamp text;
BEGIN
  IF pg_is_in_recovery() OR NOT EXISTS (
    SELECT FROM pg_event_trigger e JOIN pg_roles r ON r.oid=e.evtowner
    WHERE e.evtname='ws_require_release' AND e.evtenabled='A'
      AND r.rolname=current_user
      AND r.rolname NOT IN ('ws_sql_sandbox','ws_sql_reader','ws_sql_writer')
  ) THEN
    RAISE EXCEPTION 'Resume requires the active primary and its enabled release guard owner.';
  END IF;
  IF to_regnamespace('work_system_external_read_control') IS NULL THEN
    CREATE SCHEMA work_system_external_read_control;
  END IF;
  IF NOT EXISTS (SELECT FROM pg_namespace n, pg_database d
      WHERE n.nspname='work_system_external_read_control' AND d.datname=current_database()
        AND n.nspowner IN (current_user::regrole, d.datdba, 'pg_database_owner'::regrole)) THEN
    RAISE EXCEPTION 'Unexpected external read control owner.';
  END IF;
  SELECT concat_ws('/', 'ws-read-v1', oid,
    extract(epoch FROM pg_postmaster_start_time()), left(pg_walfile_name(pg_current_wal_lsn()),8),
    gen_random_uuid()) INTO STRICT stamp FROM pg_database WHERE datname=current_database();
  EXECUTE format('COMMENT ON SCHEMA work_system_external_read_control IS %L', stamp);
END
$resume$;
COMMIT;
