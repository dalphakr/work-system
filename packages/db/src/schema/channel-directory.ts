import { sql } from "drizzle-orm";
import { text, timestamp, uuid } from "drizzle-orm/pg-core";
import { channels } from "./conversations.ts";
import { productData } from "./member-directory.ts";
import { internalSchema } from "./namespace.ts";

export const channelArchiveTimes = internalSchema.table(
  "channel_archive_times",
  {
    channelId: text("channel_id")
      .primaryKey()
      .references(() => channels.id, { onDelete: "cascade" }),
    archivedAt: timestamp("archived_at", { withTimezone: true }).notNull(),
  },
);

export const authenticatedChannelViewer = internalSchema
  .view("verified_channel_viewer", {
    workspaceId: uuid("workspace_id"),
    memberId: text("member_id"),
    pluginKind: text("plugin_kind"),
    channelId: text("channel_id"),
  })
  .with({ securityBarrier: true })
  .as(sql`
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
SELECT workspace_id, member_id, kind, channel_id FROM work_system_internal.verified_plugin_sql_viewer
`);

export const channelDirectory = productData
  .view("channels", {
    id: text(),
    type: text(),
    name: text(),
    projectId: text("project_id"),
    folderPath: text("folder_path"),
    createdAt: timestamp("created_at", { withTimezone: true }),
    archivedAt: timestamp("archived_at", { withTimezone: true }),
  })
  .with({ securityBarrier: true })
  .as(sql`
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
WHERE c.type IN ('workspace','project','dm','group_dm','self','file','rdb','schema','table','metric_view')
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
        WHERE anc.id=ANY(t.path) AND anc.is_private AND anc.author_id<>v.member_id)))
  AND (c.type NOT IN ('rdb','schema','table','metric_view') OR CASE
    WHEN coalesce(c.rdb_id::text,c.workspace_id)=c.workspace_id THEN
      EXISTS (SELECT FROM work_system_internal.ws_member viewer
        WHERE viewer.id=v.member_id AND viewer.role='owner')
      OR NOT EXISTS (SELECT FROM work_system_internal.builtin_rdb_settings s
        WHERE s.workspace_id=v.workspace_id AND s.private)
      OR EXISTS (SELECT FROM work_system_internal.builtin_rdb_members bm
        WHERE bm.member_id=v.member_id)
    ELSE v.plugin_kind IS NULL AND EXISTS (
      SELECT FROM work_system_internal.external_rdb r
      WHERE r.id=c.rdb_id AND r.workspace_id=v.workspace_id AND r.archived_at IS NULL
        AND (NOT r.private OR r.owner_id=v.member_id OR EXISTS (
          SELECT FROM work_system_internal.external_rdb_member em
          WHERE em.rdb_id=r.id AND em.member_id=v.member_id))
        AND (c.type<>'schema' OR r.included_schemas ? c.name)
        AND (c.type<>'table' OR EXISTS (
          SELECT FROM work_system_internal.external_table_channels x
          WHERE x.channel_id=c.id AND x.rdb_id=r.id AND r.included_schemas ? x.schema_name)))
  END)
`);
