-- Run once as a database administrator in the default RDB, in a transaction.
-- The caller sets the sandbox login password separately.
CREATE ROLE ws_sql_reader NOLOGIN;
CREATE ROLE ws_sql_writer NOLOGIN;
CREATE ROLE ws_sql_sandbox LOGIN NOINHERIT;
GRANT ws_sql_reader, ws_sql_writer TO ws_sql_sandbox WITH INHERIT FALSE, SET TRUE;
GRANT USAGE ON SCHEMA public TO ws_sql_reader;
GRANT USAGE, CREATE ON SCHEMA public TO ws_sql_writer;
DO $setup$
DECLARE
  db_owner name;
BEGIN
  EXECUTE format('GRANT CREATE ON DATABASE %I TO ws_sql_writer', current_database());
  SELECT r.rolname INTO STRICT db_owner
  FROM pg_catalog.pg_database d
  JOIN pg_catalog.pg_roles r ON r.oid = d.datdba
  WHERE d.datname = current_database();
  IF db_owner NOT IN ('ws_sql_reader', 'ws_sql_writer', 'ws_sql_sandbox') THEN
    EXECUTE format('GRANT ws_sql_reader, ws_sql_writer TO %I WITH INHERIT TRUE, SET TRUE', db_owner);
  END IF;
END
$setup$;
ALTER DEFAULT PRIVILEGES FOR ROLE ws_sql_writer GRANT SELECT ON TABLES TO ws_sql_reader;
ALTER DEFAULT PRIVILEGES FOR ROLE ws_sql_writer GRANT USAGE ON SCHEMAS TO ws_sql_reader;
DO $views$
BEGIN
  IF to_regclass('work_system_ref.members') IS NOT NULL THEN
    GRANT USAGE ON SCHEMA work_system_ref TO ws_sql_writer;
    GRANT REFERENCES (id) ON work_system_ref.members, work_system_ref.projects,
      work_system_ref.channels, work_system_ref.threads, work_system_ref.issues TO ws_sql_writer;
  END IF;
  IF to_regclass('work_system.members') IS NOT NULL THEN
    GRANT USAGE ON SCHEMA work_system TO ws_sql_reader, ws_sql_writer;
    GRANT SELECT ON work_system.members TO ws_sql_reader, ws_sql_writer;
  END IF;
  IF to_regclass('work_system.projects') IS NOT NULL THEN
    GRANT SELECT ON work_system.projects, work_system.project_members TO ws_sql_reader, ws_sql_writer;
  END IF;
  IF to_regclass('work_system.threads') IS NOT NULL THEN
    GRANT SELECT ON work_system.threads TO ws_sql_reader, ws_sql_writer;
  END IF;
  IF to_regclass('work_system.channels') IS NOT NULL THEN
    GRANT SELECT ON work_system.channels TO ws_sql_reader, ws_sql_writer;
  END IF;
  IF to_regclass('work_system.issues') IS NOT NULL THEN
    GRANT SELECT ON work_system.issues, work_system.pull_requests TO ws_sql_reader, ws_sql_writer;
  END IF;
END
$views$;
