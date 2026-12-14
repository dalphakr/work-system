-- compat: additive

-- Older project rows only record an archive flag. Keep unknown dates NULL.
CREATE TABLE work_system_internal.project_lifecycle (
  project_id text PRIMARY KEY,
  created_at timestamptz,
  archived_at timestamptz,
  CONSTRAINT project_lifecycle_project_id_projects_id_fk FOREIGN KEY (project_id)
    REFERENCES work_system_internal.projects(id) ON DELETE CASCADE
);
REVOKE ALL ON work_system_internal.project_lifecycle FROM PUBLIC;
CREATE FUNCTION work_system_internal.record_project_lifecycle() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $body$
BEGIN
  IF TG_OP = 'INSERT' THEN
    INSERT INTO work_system_internal.project_lifecycle(project_id, created_at, archived_at)
    VALUES (NEW.id, statement_timestamp(), CASE WHEN NEW.archived THEN statement_timestamp() END);
  ELSIF NEW.archived IS DISTINCT FROM OLD.archived THEN
    INSERT INTO work_system_internal.project_lifecycle(project_id, archived_at)
    VALUES (NEW.id, CASE WHEN NEW.archived THEN statement_timestamp() END)
    ON CONFLICT (project_id) DO UPDATE SET archived_at = EXCLUDED.archived_at;
  END IF;
  RETURN NULL;
END
$body$;
CREATE TRIGGER ws_project_lifecycle AFTER INSERT OR UPDATE OF archived
ON work_system_internal.projects FOR EACH ROW
EXECUTE FUNCTION work_system_internal.record_project_lifecycle();

CREATE VIEW work_system_internal.verified_project_viewer WITH (security_barrier=true) AS
SELECT viewer.workspace_id, viewer.id AS member_id
FROM work_system_internal.ws_session s
JOIN work_system_internal.ws_member viewer ON viewer.id = s.user_id
CROSS JOIN work_system_internal.sql_viewer_key k
WHERE s.id = current_setting('work_system.viewer_session', true)
  AND viewer.active AND s.expires_at > statement_timestamp()
  AND current_setting('work_system.project_viewer', true) COLLATE pg_catalog."C" = encode(sha256(
    decode(k.outer_pad, 'hex') || sha256(decode(k.inner_pad, 'hex') || convert_to(
      'projects-v1/' || extract(epoch from pg_postmaster_start_time())::text || '/' ||
      pg_current_xact_id_if_assigned()::text || '/' ||
      viewer.workspace_id::text || '/' || encode(convert_to(viewer.id, 'UTF8'), 'hex') ||
      '/' || encode(convert_to(s.id, 'UTF8'), 'hex'), 'UTF8'))), 'hex');
REVOKE ALL ON work_system_internal.verified_project_viewer FROM PUBLIC;

CREATE VIEW work_system.projects WITH (security_barrier=true) AS
SELECT p.id, p.identifier, p.name, p.visibility, p.repository, times.created_at, times.archived_at
FROM work_system_internal.projects p
JOIN work_system_internal.verified_project_viewer v ON p.workspace_id = v.workspace_id::text
LEFT JOIN work_system_internal.project_lifecycle times ON times.project_id = p.id
WHERE (p.visibility = 'public' AND NOT p.archived)
   OR EXISTS (SELECT FROM work_system_internal.project_members pm
              WHERE pm.project_id = p.id AND pm.user_id = v.member_id);
REVOKE ALL ON work_system.projects FROM PUBLIC;

CREATE VIEW work_system.project_members WITH (security_barrier=true) AS
SELECT pm.project_id, pm.user_id AS member_id, pm.role, pm.joined_at
FROM work_system_internal.project_members pm
JOIN work_system.projects p ON p.id = pm.project_id;
REVOKE ALL ON work_system.project_members FROM PUBLIC;

DO $grant$
DECLARE r text;
BEGIN
  FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('ws_sql_reader','ws_sql_writer') LOOP
    EXECUTE format('GRANT SELECT ON work_system.projects, work_system.project_members TO %I', r);
  END LOOP;
END
$grant$;
