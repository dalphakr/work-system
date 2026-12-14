import { sql } from "drizzle-orm";
import { text, timestamp, uuid } from "drizzle-orm/pg-core";
import { productData } from "./member-directory.ts";
import { internalSchema } from "./namespace.ts";
import { projects } from "./projects.ts";

export const projectLifecycle = internalSchema.table("project_lifecycle", {
  projectId: text("project_id")
    .primaryKey()
    .references(() => projects.id, { onDelete: "cascade" }),
  createdAt: timestamp("created_at", { withTimezone: true }),
  archivedAt: timestamp("archived_at", { withTimezone: true }),
});

export const authenticatedProjectViewer = internalSchema
  .view("verified_project_viewer", {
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
  AND current_setting('work_system.project_viewer', true) COLLATE pg_catalog."C" = encode(sha256(
    decode(k.outer_pad, 'hex') || sha256(decode(k.inner_pad, 'hex') || convert_to(
      'projects-v1/' || extract(epoch from pg_postmaster_start_time())::text || '/' ||
      pg_current_xact_id_if_assigned()::text || '/' ||
      viewer.workspace_id::text || '/' || encode(convert_to(viewer.id, 'UTF8'), 'hex') ||
      '/' || encode(convert_to(s.id, 'UTF8'), 'hex'), 'UTF8'))), 'hex')
UNION ALL
SELECT workspace_id, member_id FROM work_system_internal.verified_plugin_sql_viewer
`);

export const projectDirectory = productData
  .view("projects", {
    id: text(),
    identifier: text(),
    name: text(),
    visibility: text(),
    repository: text(),
    createdAt: timestamp("created_at", { withTimezone: true }),
    archivedAt: timestamp("archived_at", { withTimezone: true }),
  })
  .with({ securityBarrier: true })
  .as(sql`
SELECT p.id, p.identifier, p.name, p.visibility, p.repository, times.created_at, times.archived_at
FROM work_system_internal.projects p
JOIN work_system_internal.verified_project_viewer v ON p.workspace_id = v.workspace_id::text
LEFT JOIN work_system_internal.project_lifecycle times ON times.project_id = p.id
WHERE (p.visibility = 'public' AND NOT p.archived)
   OR EXISTS (SELECT FROM work_system_internal.project_members pm
              WHERE pm.project_id = p.id AND pm.user_id = v.member_id)
`);

export const projectRoster = productData
  .view("project_members", {
    projectId: text("project_id"),
    memberId: text("member_id"),
    role: text(),
    joinedAt: timestamp("joined_at", { withTimezone: true }),
  })
  .with({ securityBarrier: true })
  .as(sql`
SELECT pm.project_id, pm.user_id AS member_id, pm.role, pm.joined_at
FROM work_system_internal.project_members pm
JOIN work_system.projects p ON p.id = pm.project_id
`);
