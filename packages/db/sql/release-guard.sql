-- Run in one transaction on the product database with DBA privileges.
SET LOCAL search_path = pg_catalog, pg_temp;
-- Serialize replacement with guarded reads already in progress.
SELECT pg_catalog.pg_advisory_xact_lock(128006, 12);
CREATE SCHEMA IF NOT EXISTS work_system_internal;
DO $move$
BEGIN
  IF EXISTS (SELECT FROM pg_event_trigger WHERE evtname='ws_require_release'
    AND evtfoid=to_regprocedure('public.ws_require_release()'))
    AND to_regprocedure('work_system_internal.ws_require_release()') IS NULL THEN
    ALTER FUNCTION public.ws_require_release() SET SCHEMA work_system_internal;
  END IF;
END
$move$;
CREATE OR REPLACE FUNCTION work_system_internal.ws_require_release()
RETURNS event_trigger LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $guard$
BEGIN
  IF coalesce(current_setting('work_system.release', true), '') = '' THEN
    RAISE EXCEPTION USING errcode = 'insufficient_privilege',
      message = 'Schema changes on this database run only from its installed release.';
  END IF;
  -- DQ-12 v1: independent ordinary DDL participates until transaction end.
  PERFORM pg_catalog.pg_advisory_xact_lock(128006, 12);
END
$guard$;
DO $install$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_event_trigger WHERE evtname='ws_require_release') THEN
    CREATE EVENT TRIGGER ws_require_release ON ddl_command_start
      EXECUTE FUNCTION work_system_internal.ws_require_release();
  END IF;
END
$install$;
ALTER EVENT TRIGGER ws_require_release ENABLE ALWAYS;
