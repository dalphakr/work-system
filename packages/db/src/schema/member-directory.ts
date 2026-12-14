import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  pgSchema,
  text,
  timestamp,
  uuid,
} from "drizzle-orm/pg-core";
import { internalSchema } from "./namespace.ts";

export const viewerKey = internalSchema.table(
  "sql_viewer_key",
  {
    singleton: boolean().primaryKey(),
    keyHex: text("key_hex").notNull(),
    innerPad: text("inner_pad").notNull(),
    outerPad: text("outer_pad").notNull(),
  },
  (t) => [check("sql_viewer_key_singleton_check", sql`${t.singleton}`)],
);

export const authenticatedDirectoryViewer = internalSchema
  .view("verified_directory_viewer", {
    workspaceId: uuid("workspace_id"),
    memberId: text("member_id"),
  })
  .with({ securityBarrier: true })
  .as(sql`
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
SELECT workspace_id, member_id FROM work_system_internal.verified_plugin_sql_viewer
`);

export const productData = pgSchema("work_system");
export const memberDirectory = productData
  .view("members", {
    id: text(),
    name: text(),
    email: text(),
    avatarUrl: text("avatar_url"),
    role: text(),
    status: text(),
    createdAt: timestamp("created_at", { withTimezone: true }),
  })
  .with({ securityBarrier: true })
  .as(sql`
SELECT m.id, u.name, u.email, u.image AS avatar_url, m.role,
       CASE WHEN m.active THEN 'active' ELSE 'deactivated' END AS status, u.created_at
FROM work_system_internal.ws_member m
JOIN work_system_internal.ws_user u ON u.id = m.id
WHERE m.workspace_id = (
  SELECT workspace_id FROM work_system_internal.verified_directory_viewer
)
`);
