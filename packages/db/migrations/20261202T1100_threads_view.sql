-- compat: additive

CREATE TABLE work_system_internal.thread_body_parts (
  thread_id text PRIMARY KEY CONSTRAINT thread_body_parts_thread_id_threads_id_fk REFERENCES work_system_internal.threads(id) ON DELETE CASCADE,
  body_hash text NOT NULL,
  parts jsonb NOT NULL
);
REVOKE ALL ON work_system_internal.thread_body_parts FROM PUBLIC;

-- Invalidate in the body transaction even for older writers and blanked/deleted posts.
CREATE FUNCTION work_system_internal.invalidate_thread_body_parts() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $body$
BEGIN
  DELETE FROM work_system_internal.thread_body_parts WHERE thread_id=OLD.id;
  RETURN NULL;
END
$body$;
CREATE TRIGGER ws_invalidate_thread_body_parts AFTER UPDATE OF body ON work_system_internal.threads
FOR EACH ROW WHEN (OLD.body IS DISTINCT FROM NEW.body AND strpos(OLD.body,'[')>0)
EXECUTE FUNCTION work_system_internal.invalidate_thread_body_parts();

CREATE VIEW work_system_internal.verified_thread_viewer WITH (security_barrier=true) AS
SELECT viewer.workspace_id, viewer.id AS member_id
FROM work_system_internal.ws_session s
JOIN work_system_internal.ws_member viewer ON viewer.id = s.user_id
CROSS JOIN work_system_internal.sql_viewer_key k
WHERE s.id = current_setting('work_system.viewer_session', true)
  AND viewer.active AND s.expires_at > statement_timestamp()
  AND current_setting('work_system.thread_viewer', true) COLLATE pg_catalog."C" = encode(sha256(
    decode(k.outer_pad, 'hex') || sha256(decode(k.inner_pad, 'hex') || convert_to(
      'threads-v1/' || extract(epoch from pg_postmaster_start_time())::text || '/' ||
      pg_current_xact_id_if_assigned()::text || '/' ||
      viewer.workspace_id::text || '/' || encode(convert_to(viewer.id, 'UTF8'), 'hex') ||
      '/' || encode(convert_to(s.id, 'UTF8'), 'hex'), 'UTF8'))), 'hex');
REVOKE ALL ON work_system_internal.verified_thread_viewer FROM PUBLIC;

CREATE VIEW work_system_internal.readable_threads WITH (security_barrier=true) AS
SELECT t.id, t.channel_id, t.parent_thread_id AS parent_id, t.author_id AS author_member_id,
       t.author_agent, t.body, CASE WHEN t.is_private THEN 'private' ELSE 'public' END AS visibility,
       coalesce(t.published_at,t.created_at)::timestamptz AS posted_at,
       CASE WHEN t.edited_at > t.published_at THEN t.edited_at::timestamptz END AS updated_at,
       t.deleted_at IS NOT NULL AS deleted
FROM work_system_internal.threads t
JOIN work_system.channels c ON c.id=t.channel_id
CROSS JOIN work_system_internal.verified_thread_viewer v
WHERE (NOT t.is_private OR t.author_id=v.member_id)
  AND NOT EXISTS (SELECT FROM work_system_internal.threads a
    WHERE a.id=ANY(t.path) AND a.is_private AND a.author_id<>v.member_id)
  AND (t.deleted_at IS NULL OR EXISTS (
    SELECT FROM work_system_internal.threads d WHERE t.id=ANY(d.path) AND d.deleted_at IS NULL
      AND (NOT d.is_private OR d.author_id=v.member_id)
      AND NOT EXISTS (SELECT FROM work_system_internal.threads a
        WHERE a.id=ANY(d.path) AND a.is_private AND a.author_id<>v.member_id)));
REVOKE ALL ON work_system_internal.readable_threads FROM PUBLIC;

CREATE VIEW work_system.threads WITH (security_barrier=true) AS
SELECT t.id, t.channel_id, t.parent_id, t.author_member_id, t.author_agent,
       CASE WHEN strpos(t.body,'[')=0 THEN t.body
            WHEN p.thread_id IS NULL THEN 'Private conversation'
            WHEN p.parts='[]'::jsonb THEN t.body
            ELSE (SELECT string_agg(
              CASE WHEN part->>'kind' IS NULL OR
                        (part->>'kind'='thread' AND EXISTS (SELECT FROM work_system_internal.readable_threads dest WHERE dest.id=part->>'id')) OR
                        (part->>'kind'='channel' AND EXISTS (SELECT FROM work_system.channels dest WHERE dest.id=part->>'id'))
                   THEN substr(t.body,(part->>'start')::int+1,(part->>'length')::int)
                   ELSE part->>'hidden' END, '' ORDER BY n)
              FROM jsonb_array_elements(p.parts) WITH ORDINALITY AS chunks(part,n))
       END AS body, t.visibility, t.posted_at, t.updated_at
FROM work_system_internal.readable_threads t
LEFT JOIN work_system_internal.thread_body_parts p ON p.thread_id=t.id
  AND p.body_hash=encode(sha256(convert_to(t.body,'UTF8')),'hex')
WHERE NOT t.deleted;
REVOKE ALL ON work_system.threads FROM PUBLIC;

DO $grant$
DECLARE r text;
BEGIN
  FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('ws_sql_reader','ws_sql_writer') LOOP
    EXECUTE format('GRANT SELECT ON work_system.threads TO %I', r);
  END LOOP;
END
$grant$;
