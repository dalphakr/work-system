-- Run once as a database administrator after the initial Work System migrations
-- on an external PostgreSQL database where the product role is not a superuser.
-- Enables P-279 row lifetime tracking for existing original rows (UPDATE, DELETE, Revert).
BEGIN;
SET LOCAL search_path = pg_catalog, pg_temp;
SET LOCAL work_system.release = 'dba-install';
SELECT pg_advisory_xact_lock(128006, 12);
DO $tracking$
BEGIN
  IF to_regprocedure('work_system_internal.invalidate_original_rows()') IS NULL THEN
    RAISE EXCEPTION 'Run the initial Work System migrations before installing row tracking.';
  END IF;
  IF NOT EXISTS (SELECT FROM pg_event_trigger WHERE evtname = 'ws_original_row_ddl') THEN
    CREATE EVENT TRIGGER ws_original_row_ddl ON ddl_command_end
      EXECUTE FUNCTION work_system_internal.invalidate_original_rows();
  END IF;
END
$tracking$;
ALTER EVENT TRIGGER ws_original_row_ddl ENABLE ALWAYS;
COMMIT;
