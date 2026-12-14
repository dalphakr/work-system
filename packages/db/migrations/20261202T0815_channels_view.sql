-- compat: additive

-- Creation times already exist on channels. Record only observed archive transitions.
CREATE TABLE work_system_internal.channel_archive_times (
  channel_id text PRIMARY KEY,
  archived_at timestamptz NOT NULL,
  CONSTRAINT channel_archive_times_channel_id_channels_id_fk FOREIGN KEY (channel_id)
    REFERENCES work_system_internal.channels(id) ON DELETE CASCADE
);
REVOKE ALL ON work_system_internal.channel_archive_times FROM PUBLIC;

CREATE FUNCTION work_system_internal.record_channel_archive_time() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $body$
BEGIN
  IF TG_OP='UPDATE' AND NEW.archived IS NOT DISTINCT FROM OLD.archived THEN RETURN NULL; END IF;
  IF NEW.archived THEN
    INSERT INTO work_system_internal.channel_archive_times(channel_id,archived_at)
    VALUES (NEW.id,statement_timestamp());
  ELSIF TG_OP='UPDATE' THEN
    DELETE FROM work_system_internal.channel_archive_times WHERE channel_id=NEW.id;
  END IF;
  RETURN NULL;
END
$body$;
CREATE TRIGGER ws_channel_archive_time AFTER INSERT OR UPDATE OF archived
ON work_system_internal.channels FOR EACH ROW
EXECUTE FUNCTION work_system_internal.record_channel_archive_time();

CREATE VIEW work_system_internal.verified_channel_viewer WITH (security_barrier=true) AS
SELECT viewer.workspace_id, viewer.id AS member_id
FROM work_system_internal.ws_session s
JOIN work_system_internal.ws_member viewer ON viewer.id = s.user_id
CROSS JOIN work_system_internal.sql_viewer_key k
WHERE s.id = current_setting('work_system.viewer_session', true)
  AND viewer.active AND s.expires_at > statement_timestamp()
  AND current_setting('work_system.channel_viewer', true) COLLATE pg_catalog."C" = encode(sha256(
    decode(k.outer_pad, 'hex') || sha256(decode(k.inner_pad, 'hex') || convert_to(
      'channels-v1/' || extract(epoch from pg_postmaster_start_time())::text || '/' ||
      pg_current_xact_id_if_assigned()::text || '/' ||
      viewer.workspace_id::text || '/' || encode(convert_to(viewer.id, 'UTF8'), 'hex') ||
      '/' || encode(convert_to(s.id, 'UTF8'), 'hex'), 'UTF8'))), 'hex');
REVOKE ALL ON work_system_internal.verified_channel_viewer FROM PUBLIC;

CREATE VIEW work_system.channels WITH (security_barrier=true) AS
SELECT c.id, c.type,
       CASE c.type
         WHEN 'self' THEN coalesce(people.first_name,'Me') || ' (you)'
         WHEN 'group_dm' THEN coalesce(nullif(c.name,''),nullif(people.others,''),'Only you')
         WHEN 'dm' THEN coalesce(people.others,'')
         ELSE c.name
       END AS name,
       c.project_id, c.folder_path, c.created_at::timestamptz AS created_at, a.archived_at
FROM work_system_internal.channels c
JOIN work_system_internal.verified_channel_viewer v ON c.workspace_id = v.workspace_id::text
LEFT JOIN work_system_internal.channel_archive_times a ON a.channel_id=c.id
LEFT JOIN LATERAL (
  SELECT (array_agg(u.name ORDER BY u.name,m.id))[1] AS first_name,
         string_agg(u.name || CASE WHEN m.active THEN '' ELSE ' (deactivated)' END,
                    ', ' ORDER BY u.name,m.id) FILTER (WHERE m.id<>v.member_id) AS others
  FROM work_system_internal.channel_members cm
  JOIN work_system_internal.ws_member m ON m.id=cm.user_id AND m.workspace_id=v.workspace_id
  JOIN work_system_internal.ws_user u ON u.id=m.id
  WHERE cm.channel_id=c.id AND c.type IN ('dm','group_dm','self')
) people ON true
WHERE c.type IN ('workspace','project','dm','group_dm','self','file')
  AND (c.project_id IS NULL OR EXISTS (
    SELECT FROM work_system_internal.projects p
    WHERE p.id=c.project_id AND p.workspace_id=v.workspace_id::text
      AND ((p.visibility='public' AND NOT p.archived) OR EXISTS (
        SELECT FROM work_system_internal.project_members pm
        WHERE pm.project_id=p.id AND pm.user_id=v.member_id))))
  AND (c.type NOT IN ('dm','group_dm','self') OR EXISTS (
    SELECT FROM work_system_internal.channel_members cm
    WHERE cm.channel_id=c.id AND cm.user_id=v.member_id))
  AND (c.type<>'file' OR EXISTS (
    SELECT FROM work_system_internal.threads t
    WHERE t.channel_id=c.id AND t.deleted_at IS NULL
      AND (NOT t.is_private OR t.author_id=v.member_id)
      AND NOT EXISTS (SELECT FROM work_system_internal.threads anc
        WHERE anc.id=ANY(t.path) AND anc.is_private AND anc.author_id<>v.member_id)));
REVOKE ALL ON work_system.channels FROM PUBLIC;

DO $grant$
DECLARE r text;
BEGIN
  FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('ws_sql_reader','ws_sql_writer') LOOP
    EXECUTE format('GRANT SELECT ON work_system.channels TO %I', r);
  END LOOP;
END
$grant$;
