import { sql } from "drizzle-orm";
import { boolean, jsonb, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { threads } from "./conversations.ts";
import { productData } from "./member-directory.ts";
import { internalSchema } from "./namespace.ts";

export const threadBodyParts = internalSchema.table("thread_body_parts", {
  threadId: text("thread_id")
    .primaryKey()
    .references(() => threads.id, { onDelete: "cascade" }),
  bodyHash: text("body_hash").notNull(),
  parts: jsonb("parts").notNull(),
});

export const authenticatedThreadViewer = internalSchema
  .view("verified_thread_viewer", {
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
  AND current_setting('work_system.thread_viewer', true) COLLATE pg_catalog."C" = encode(sha256(
    decode(k.outer_pad, 'hex') || sha256(decode(k.inner_pad, 'hex') || convert_to(
      'threads-v1/' || extract(epoch from pg_postmaster_start_time())::text || '/' ||
      pg_current_xact_id_if_assigned()::text || '/' ||
      viewer.workspace_id::text || '/' || encode(convert_to(viewer.id, 'UTF8'), 'hex') ||
      '/' || encode(convert_to(s.id, 'UTF8'), 'hex'), 'UTF8'))), 'hex')
UNION ALL
SELECT workspace_id, member_id, kind, channel_id FROM work_system_internal.verified_plugin_sql_viewer
`);

export const dataReviewReaders = internalSchema
  .view("data_review_readers", {
    workspaceId: uuid("workspace_id"),
    memberId: text("member_id"),
  })
  .with({ securityBarrier: true })
  .as(sql`
SELECT m.workspace_id, m.id AS member_id
FROM work_system_internal.ws_member m
LEFT JOIN work_system_internal.builtin_rdb_settings s ON s.workspace_id=m.workspace_id
LEFT JOIN work_system_internal.builtin_rdb_members rm ON rm.member_id=m.id
WHERE m.active
  AND (s.workspace_id IS NULL OR NOT s.private OR m.role='owner' OR rm.member_id IS NOT NULL)
UNION ALL
SELECT r.id AS workspace_id, m.id AS member_id
FROM work_system_internal.external_rdb r
JOIN work_system_internal.ws_member m ON m.workspace_id=r.workspace_id AND m.active
WHERE r.archived_at IS NULL AND
  (NOT r.private OR r.owner_id=m.id OR EXISTS (
    SELECT FROM work_system_internal.external_rdb_member em
    WHERE em.rdb_id=r.id AND em.member_id=m.id))
`);

export const readableThreads = internalSchema
  .view("readable_threads", {
    id: text(),
    channelId: text("channel_id"),
    parentId: text("parent_id"),
    authorMemberId: text("author_member_id"),
    authorAgent: text("author_agent"),
    body: text(),
    visibility: text(),
    postedAt: timestamp("posted_at", { withTimezone: true }),
    updatedAt: timestamp("updated_at", { withTimezone: true }),
    deleted: boolean(),
  })
  .with({ securityBarrier: true })
  .as(sql`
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
  AND (t.data_review_rdb_id IS NULL OR EXISTS (SELECT FROM work_system_internal.data_review_readers r
    WHERE r.workspace_id=t.data_review_rdb_id AND r.member_id=v.member_id))
  AND NOT EXISTS (SELECT FROM work_system_internal.threads a
    WHERE a.id=ANY(t.path) AND a.is_private AND a.author_id<>v.member_id)
  AND (t.deleted_at IS NULL OR EXISTS (
    SELECT FROM work_system_internal.threads d WHERE t.id=ANY(d.path) AND d.deleted_at IS NULL
      AND (v.plugin_kind IS NULL OR EXISTS (SELECT FROM work_system_internal.plugin_sql_posts allowed WHERE allowed.id=d.id))
      AND (NOT d.is_private OR d.author_id=v.member_id)
      AND (d.data_review_rdb_id IS NULL OR EXISTS (SELECT FROM work_system_internal.data_review_readers r
        WHERE r.workspace_id=d.data_review_rdb_id AND r.member_id=v.member_id))
      AND NOT EXISTS (SELECT FROM work_system_internal.threads a
        WHERE a.id=ANY(d.path) AND a.is_private AND a.author_id<>v.member_id)))
`);

export const threadDirectory = productData
  .view("threads", {
    id: text(),
    channelId: text("channel_id"),
    parentId: text("parent_id"),
    authorMemberId: text("author_member_id"),
    authorAgent: text("author_agent"),
    body: text(),
    visibility: text(),
    postedAt: timestamp("posted_at", { withTimezone: true }),
    updatedAt: timestamp("updated_at", { withTimezone: true }),
  })
  .with({ securityBarrier: true })
  .as(sql`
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
WHERE NOT t.deleted
`);
