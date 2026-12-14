-- Completion authorizes the DBA to begin maintenance on this database.
BEGIN;
SET LOCAL search_path = pg_catalog, pg_temp;
SET LOCAL work_system.release = 'dba-maintenance';
SELECT pg_advisory_xact_lock(128006, 14);
-- Once admission closes, interrupt this database's active sandbox leases.
-- The exclusive lease below also waits for idle transactions and product signers.
SELECT pg_cancel_backend(a.pid) FROM pg_locks l JOIN pg_stat_activity a USING (pid)
WHERE l.locktype='advisory' AND l.granted AND l.classid=128006 AND l.objid=15 AND l.objsubid=2
  AND l.database=a.datid AND a.datname=current_database() AND a.usename='ws_sql_sandbox';
SELECT pg_advisory_xact_lock(128006, 15);
COMMENT ON SCHEMA work_system_external_read_control IS NULL;
COMMIT;
