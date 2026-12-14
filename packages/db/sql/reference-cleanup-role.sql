-- Install once in the product database, after the reference anchor migration.
-- The DBA supplies the password separately in the same provisioning session.
CREATE ROLE ws_anchor_cleanup LOGIN NOINHERIT;
GRANT USAGE ON SCHEMA work_system_internal, work_system_ref TO ws_anchor_cleanup;
GRANT EXECUTE ON FUNCTION work_system_internal.cleanup_next_reference_anchor() TO ws_anchor_cleanup;
GRANT SELECT, DELETE, UPDATE (retry_at)
  ON work_system_internal.reference_anchor_removals TO ws_anchor_cleanup;
GRANT SELECT (id), DELETE ON work_system_ref.members, work_system_ref.projects,
  work_system_ref.channels, work_system_ref.threads, work_system_ref.issues TO ws_anchor_cleanup;
