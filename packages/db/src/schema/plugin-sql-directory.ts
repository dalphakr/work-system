import { sql } from "drizzle-orm";
import { text, uuid } from "drizzle-orm/pg-core";
import { internalSchema } from "./namespace.ts";
export const activePluginSqlViewer = internalSchema
  .view("verified_plugin_sql_viewer", {
    workspaceId: uuid("workspace_id"),
    memberId: text("member_id"),
    kind: text(),
    threadId: text("thread_id"),
    channelId: text("channel_id"),
  })
  .with({ securityBarrier: true })
  .as(sql`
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
FROM live_frames WHERE frame_no=1 AND live_count=frame_count
`);
export const allowedPluginPosts = internalSchema
  .view("plugin_sql_posts", { id: text() })
  .with({ securityBarrier: true })
  .as(sql`
SELECT t.id
FROM work_system_internal.threads t
JOIN work_system_internal.channels c ON c.id=t.channel_id
JOIN work_system_internal.verified_plugin_sql_viewer v ON c.workspace_id=v.workspace_id::text
WHERE (NOT t.is_private OR t.author_id=v.member_id)
  AND NOT EXISTS (SELECT FROM work_system_internal.threads a WHERE a.id=ANY(t.path) AND a.is_private AND a.author_id<>v.member_id)
  AND ((NOT t.is_private AND c.type NOT IN ('dm','group_dm','self')
        AND NOT EXISTS (SELECT FROM work_system_internal.threads a WHERE a.id=ANY(t.path) AND a.is_private))
       OR (t.channel_id=v.channel_id AND (v.kind='file'
           OR (v.kind='thread' AND (t.id=v.thread_id OR v.thread_id=ANY(t.path))))))
`);
