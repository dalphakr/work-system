-- compat: additive
-- A restricted writer may create an FK without reading or modifying anchor IDs.
DO $grant$
BEGIN
  IF EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname='ws_sql_writer') THEN
    GRANT USAGE ON SCHEMA work_system_ref TO ws_sql_writer;
    GRANT REFERENCES (id) ON work_system_ref.members, work_system_ref.projects,
      work_system_ref.channels, work_system_ref.threads, work_system_ref.issues TO ws_sql_writer;
  END IF;
END
$grant$;
