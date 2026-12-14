-- compat: breaking

CREATE VIEW work_system_internal.verified_plugin_sql_viewer WITH (security_barrier=true) AS
WITH live_frames AS (
SELECT m.workspace_id, m.id AS member_id, claim, frame_no,
       jsonb_array_length(r.raw::jsonb) AS frame_count, count(*) OVER () AS live_count
FROM work_system_internal.ws_session s
JOIN work_system_internal.ws_member m ON m.id=s.user_id
CROSS JOIN work_system_internal.sql_viewer_key k
CROSS JOIN LATERAL (SELECT nullif(current_setting('work_system.plugin_claim',true),'') AS raw) r
CROSS JOIN LATERAL jsonb_array_elements(r.raw::jsonb) WITH ORDINALITY AS frames(claim,frame_no)
JOIN work_system_internal.ws_plugin_view v ON v.id=claim->>'instanceId'
JOIN work_system_internal.ws_plugin p ON p.id=v.installed_plugin_id AND p.enabled
JOIN work_system_internal.ws_plugin_release rel ON rel.plugin_id=p.id AND rel.id::text=claim->>'releaseId'
LEFT JOIN work_system_internal.threads root ON root.id=claim->>'threadId'
LEFT JOIN work_system_internal.channels room ON room.id=root.channel_id
LEFT JOIN work_system_internal.projects project ON project.id=coalesce(claim->>'projectId',room.project_id)
WHERE v.session_id=s.id AND s.id=current_setting('work_system.viewer_session',true)
  AND v.parent_instance_id IS NOT DISTINCT FROM
      CASE WHEN frame_no>1 THEN r.raw::jsonb->(frame_no::integer-2)->>'instanceId' END
  AND (frame_no=1 OR claim->>'entrypoint'='preview')
  AND m.active AND s.expires_at>statement_timestamp() AND NOT v.saving_only
  AND v.workspace_id=m.workspace_id AND p.workspace_id=m.workspace_id AND p.id::text=claim->>'pluginId'
  AND (m.role='owner' OR NOT EXISTS (
         SELECT FROM work_system_internal.builtin_rdb_settings b WHERE b.workspace_id=m.workspace_id AND b.private)
       OR EXISTS (SELECT FROM work_system_internal.builtin_rdb_members b WHERE b.member_id=m.id))
  AND (coalesce(claim->>'projectId',room.project_id) IS NULL
       OR (project.workspace_id=m.workspace_id::text AND ((project.visibility='public' AND NOT project.archived)
         OR EXISTS (SELECT FROM work_system_internal.project_members pm WHERE pm.project_id=project.id AND pm.user_id=m.id))))
  AND (claim->>'entrypoint'<>'thread' OR
       (root.channel_id=claim->>'channelId' AND room.workspace_id=m.workspace_id::text
        AND (room.type NOT IN ('dm','group_dm','self') OR EXISTS (
          SELECT FROM work_system_internal.channel_members cm WHERE cm.channel_id=room.id AND cm.user_id=m.id))
        AND (NOT root.is_private OR root.author_id=m.id)
        AND NOT EXISTS (SELECT FROM work_system_internal.threads a WHERE a.id=ANY(root.path) AND a.is_private AND a.author_id<>m.id)
        AND (root.deleted_at IS NULL OR EXISTS (SELECT FROM work_system_internal.threads d
          WHERE root.id=ANY(d.path) AND d.deleted_at IS NULL AND (NOT d.is_private OR d.author_id=m.id)
            AND NOT EXISTS (SELECT FROM work_system_internal.threads a WHERE a.id=ANY(d.path) AND a.is_private AND a.author_id<>m.id)))))
  AND (p.execution_location<>'device' OR p.active_release_id=rel.id)
  AND (claim->>'entrypoint'<>'file' OR claim->>'channelId' IS NULL OR EXISTS (
       SELECT FROM work_system_internal.file_channels f WHERE f.channel_id=claim->>'channelId'
         AND f.project_id=claim->>'projectId' AND f.path=claim->>'filePath'))
  AND current_setting('work_system.plugin_proof',true) COLLATE pg_catalog."C" = encode(sha256(
    decode(k.outer_pad,'hex') || sha256(decode(k.inner_pad,'hex') || convert_to(
    'plugin-sql-v1/' || extract(epoch from pg_postmaster_start_time())::text || '/' ||
    pg_current_xact_id_if_assigned()::text || '/' || m.workspace_id::text || '/' ||
    encode(convert_to(m.id,'UTF8'),'hex') || '/' || encode(convert_to(s.id,'UTF8'),'hex') || '/' || r.raw,
    'UTF8'))),'hex')
)
SELECT workspace_id, member_id, claim->>'entrypoint' AS kind,
       claim->>'threadId' AS thread_id, claim->>'channelId' AS channel_id
FROM live_frames WHERE frame_no=1 AND live_count=frame_count;

REVOKE ALL ON work_system_internal.verified_plugin_sql_viewer FROM PUBLIC;

CREATE VIEW work_system_internal.plugin_sql_posts WITH (security_barrier=true) AS
SELECT t.id
FROM work_system_internal.threads t
JOIN work_system_internal.channels c ON c.id=t.channel_id
JOIN work_system_internal.verified_plugin_sql_viewer v ON c.workspace_id=v.workspace_id::text
WHERE (NOT t.is_private OR t.author_id=v.member_id)
  AND NOT EXISTS (SELECT FROM work_system_internal.threads a WHERE a.id=ANY(t.path) AND a.is_private AND a.author_id<>v.member_id)
  AND ((NOT t.is_private AND c.type NOT IN ('dm','group_dm','self')
        AND NOT EXISTS (SELECT FROM work_system_internal.threads a WHERE a.id=ANY(t.path) AND a.is_private))
       OR (t.channel_id=v.channel_id AND (v.kind='file'
           OR (v.kind='thread' AND (t.id=v.thread_id OR v.thread_id=ANY(t.path))))));

REVOKE ALL ON work_system_internal.plugin_sql_posts FROM PUBLIC;

CREATE OR REPLACE VIEW work_system_internal.verified_directory_viewer WITH (security_barrier=true) AS
SELECT viewer.workspace_id, viewer.id AS member_id
FROM work_system_internal.ws_session s
JOIN work_system_internal.ws_member viewer ON viewer.id = s.user_id
CROSS JOIN work_system_internal.sql_viewer_key k
WHERE s.id = current_setting('work_system.viewer_session', true)
  AND viewer.active AND s.expires_at > statement_timestamp()
  AND current_setting('work_system.viewer', true) COLLATE pg_catalog."C" = encode(sha256(
    decode(k.outer_pad, 'hex') || sha256(decode(k.inner_pad, 'hex') || convert_to(
      'members-v1/' || extract(epoch from pg_postmaster_start_time())::text || '/' ||
      pg_current_xact_id_if_assigned()::text || '/' ||
      viewer.workspace_id::text || '/' || encode(convert_to(viewer.id, 'UTF8'), 'hex') ||
      '/' || encode(convert_to(s.id, 'UTF8'), 'hex'), 'UTF8'))), 'hex')
UNION ALL
SELECT workspace_id, member_id FROM work_system_internal.verified_plugin_sql_viewer;

CREATE OR REPLACE VIEW work_system_internal.verified_project_viewer WITH (security_barrier=true) AS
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
      '/' || encode(convert_to(s.id, 'UTF8'), 'hex'), 'UTF8'))), 'hex')
UNION ALL
SELECT workspace_id, member_id FROM work_system_internal.verified_plugin_sql_viewer;

CREATE OR REPLACE VIEW work_system_internal.verified_issue_pull_viewer WITH (security_barrier=true) AS
SELECT viewer.workspace_id, viewer.id AS member_id
FROM work_system_internal.ws_session s
JOIN work_system_internal.ws_member viewer ON viewer.id = s.user_id
CROSS JOIN work_system_internal.sql_viewer_key k
WHERE s.id = current_setting('work_system.viewer_session', true)
  AND viewer.active AND s.expires_at > statement_timestamp()
  AND current_setting('work_system.issue_pull_viewer', true) COLLATE pg_catalog."C" = encode(sha256(
    decode(k.outer_pad, 'hex') || sha256(decode(k.inner_pad, 'hex') || convert_to(
      'issue-pulls-v1/' || extract(epoch from pg_postmaster_start_time())::text || '/' ||
      pg_current_xact_id_if_assigned()::text || '/' ||
      viewer.workspace_id::text || '/' || encode(convert_to(viewer.id, 'UTF8'), 'hex') ||
      '/' || encode(convert_to(s.id, 'UTF8'), 'hex'), 'UTF8'))), 'hex')
UNION ALL
SELECT workspace_id, member_id FROM work_system_internal.verified_plugin_sql_viewer;

CREATE OR REPLACE VIEW work_system_internal.verified_channel_viewer WITH (security_barrier=true) AS
SELECT viewer.workspace_id, viewer.id AS member_id, NULL::text AS plugin_kind, NULL::text AS channel_id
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
      '/' || encode(convert_to(s.id, 'UTF8'), 'hex'), 'UTF8'))), 'hex')
UNION ALL
SELECT workspace_id, member_id, kind, channel_id FROM work_system_internal.verified_plugin_sql_viewer;

CREATE OR REPLACE VIEW work_system.channels WITH (security_barrier=true) AS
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
  AND (v.plugin_kind IS NULL OR c.type NOT IN ('dm','group_dm','self') OR c.id=v.channel_id)
  AND (c.type<>'file' OR EXISTS (
    SELECT FROM work_system_internal.threads t
    WHERE t.channel_id=c.id AND t.deleted_at IS NULL
      AND (v.plugin_kind IS NULL OR EXISTS (SELECT FROM work_system_internal.plugin_sql_posts allowed WHERE allowed.id=t.id))
      AND (NOT t.is_private OR t.author_id=v.member_id)
      AND NOT EXISTS (SELECT FROM work_system_internal.threads anc
        WHERE anc.id=ANY(t.path) AND anc.is_private AND anc.author_id<>v.member_id)));

CREATE OR REPLACE VIEW work_system_internal.verified_thread_viewer WITH (security_barrier=true) AS
SELECT viewer.workspace_id, viewer.id AS member_id, NULL::text AS plugin_kind, NULL::text AS channel_id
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
      '/' || encode(convert_to(s.id, 'UTF8'), 'hex'), 'UTF8'))), 'hex')
UNION ALL
SELECT workspace_id, member_id, kind, channel_id FROM work_system_internal.verified_plugin_sql_viewer;

CREATE OR REPLACE VIEW work_system_internal.readable_threads WITH (security_barrier=true) AS
SELECT t.id, t.channel_id, CASE WHEN v.plugin_kind IS NULL OR EXISTS (SELECT FROM work_system_internal.plugin_sql_posts parent WHERE parent.id=t.parent_thread_id) THEN t.parent_thread_id END AS parent_id, t.author_id AS author_member_id,
       t.author_agent, t.body, CASE WHEN t.is_private THEN 'private' ELSE 'public' END AS visibility,
       coalesce(t.published_at,t.created_at)::timestamptz AS posted_at,
       CASE WHEN t.edited_at > t.published_at THEN t.edited_at::timestamptz END AS updated_at,
       t.deleted_at IS NOT NULL AS deleted
FROM work_system_internal.threads t
JOIN work_system.channels c ON c.id=t.channel_id
CROSS JOIN work_system_internal.verified_thread_viewer v
WHERE (v.plugin_kind IS NULL OR EXISTS (SELECT FROM work_system_internal.plugin_sql_posts allowed WHERE allowed.id=t.id))
  AND (NOT t.is_private OR t.author_id=v.member_id)
  AND NOT EXISTS (SELECT FROM work_system_internal.threads a
    WHERE a.id=ANY(t.path) AND a.is_private AND a.author_id<>v.member_id)
  AND (t.deleted_at IS NULL OR EXISTS (
    SELECT FROM work_system_internal.threads d WHERE t.id=ANY(d.path) AND d.deleted_at IS NULL
      AND (v.plugin_kind IS NULL OR EXISTS (SELECT FROM work_system_internal.plugin_sql_posts allowed WHERE allowed.id=d.id))
      AND (NOT d.is_private OR d.author_id=v.member_id)
      AND NOT EXISTS (SELECT FROM work_system_internal.threads a
        WHERE a.id=ANY(d.path) AND a.is_private AND a.author_id<>v.member_id)));
