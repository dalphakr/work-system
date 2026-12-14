import { sql } from "drizzle-orm";
import { integer, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { productData } from "./member-directory.ts";
import { internalSchema } from "./namespace.ts";

export const authenticatedIssuePullViewer = internalSchema
  .view("verified_issue_pull_viewer", {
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
  AND current_setting('work_system.issue_pull_viewer', true) COLLATE pg_catalog."C" = encode(sha256(
    decode(k.outer_pad, 'hex') || sha256(decode(k.inner_pad, 'hex') || convert_to(
      'issue-pulls-v1/' || extract(epoch from pg_postmaster_start_time())::text || '/' ||
      pg_current_xact_id_if_assigned()::text || '/' ||
      viewer.workspace_id::text || '/' || encode(convert_to(viewer.id, 'UTF8'), 'hex') ||
      '/' || encode(convert_to(s.id, 'UTF8'), 'hex'), 'UTF8'))), 'hex')
UNION ALL
SELECT workspace_id, member_id FROM work_system_internal.verified_plugin_sql_viewer
`);

export const threadIssueDirectory = productData
  .view("issues", {
    id: text("id"),
    threadId: text("thread_id"),
    projectId: text("project_id"),
    key: text("key"),
    title: text("title"),
    status: text("status"),
    priority: text("priority"),
    dueDate: text("due_date"),
    assigneeId: text("assignee_id"),
    createdAt: timestamp("created_at", { withTimezone: true }),
    completedAt: timestamp("completed_at", { withTimezone: true }),
  })
  .with({ securityBarrier: true })
  .as(sql`
SELECT i.thread_id AS id, i.thread_id, i.project_id,
       p.identifier || '-' || lpad(i.number::text, greatest(3, length(i.number::text)), '0') AS key,
       i.title, i.status, i.priority, i.due_date, i.assignee_id, i.created_at,
       CASE WHEN i.status = 'completed' THEN i.ended_at END AS completed_at
FROM work_system_internal.project_issues i
JOIN work_system.threads t ON t.id = i.thread_id
JOIN work_system.channels c ON c.id = t.channel_id AND c.project_id = i.project_id
JOIN work_system.projects p ON p.id = i.project_id
CROSS JOIN work_system_internal.verified_issue_pull_viewer v
`);

export const threadPullDirectory = productData
  .view("pull_requests", {
    id: text("id"),
    threadId: text("thread_id"),
    issueId: text("issue_id"),
    githubNumber: integer("github_number"),
    state: text("state"),
    authorMemberId: text("author_member_id"),
    createdAt: timestamp("created_at", { withTimezone: true }),
    mergedAt: timestamp("merged_at", { withTimezone: true }),
  })
  .with({ securityBarrier: true })
  .as(sql`
SELECT t.id, t.id AS thread_id, i.id AS issue_id, g.number AS github_number, g.state,
       g.author_id AS author_member_id,
       coalesce((SELECT min(a.created_at) FROM work_system_internal.project_pull_activities a
                 WHERE a.pull_id = g.thread_id AND a.kind IN ('opened','draft_opened')), t.posted_at) AS created_at,
       CASE WHEN g.state = 'merged' THEN g.github_merged_at END AS merged_at
FROM work_system_internal.project_pull_requests g
JOIN work_system.threads t ON t.id = g.thread_id AND t.parent_id = g.issue_id
JOIN work_system.issues i ON i.id = g.issue_id AND i.project_id = g.project_id
UNION ALL
SELECT t.id, t.id, i.id, NULL::integer, CASE WHEN d.draft THEN 'draft' ELSE 'open' END,
       t.author_member_id, t.posted_at, NULL::timestamptz
FROM work_system_internal.project_private_pull_drafts d
JOIN work_system.threads t ON t.id = d.thread_id AND t.visibility = 'private' AND t.parent_id = d.issue_id
JOIN work_system_internal.threads raw ON raw.id = t.id AND raw.type = 'pr'
JOIN work_system.issues i ON i.id = d.issue_id
WHERE NOT EXISTS (SELECT FROM work_system_internal.project_pull_requests g WHERE g.thread_id = d.thread_id)
UNION ALL
SELECT t.id, t.id, i.id, NULL::integer, d.state, t.author_member_id, t.posted_at,
       CASE WHEN d.state = 'merged' THEN h.created_at END
FROM work_system_internal.data_only_pull d
JOIN work_system.threads t ON t.id = d.thread_id AND t.parent_id = d.issue_id
JOIN work_system_internal.threads raw ON raw.id = t.id AND raw.type = 'pr'
JOIN work_system.issues i ON i.id = d.issue_id
LEFT JOIN work_system_internal.data_pull_history h ON h.pull_id = d.thread_id AND h.version = d.version
  AND h.rdb_id = (SELECT workspace_id FROM work_system_internal.verified_issue_pull_viewer)
`);
