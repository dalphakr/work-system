import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  index,
  integer,
  jsonb,
  primaryKey,
  text,
  timestamp,
  unique,
  uuid,
} from "drizzle-orm/pg-core";
import { cloudAgents } from "./cloud-agents.ts";
import { threads } from "./conversations.ts";
import { internalSchema } from "./namespace.ts";

export const projects = internalSchema.table(
  "projects",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id").notNull(),
    name: text("name").notNull(),
    identifier: text("identifier").notNull(),
    repository: text("repository").notNull(),
    repositoryId: text("repository_id").notNull(),
    // Last observation for repository change events; null means no delivery has been processed.
    repositoryInstalled: boolean("repository_installed"),
    archived: boolean("archived").notNull().default(false),
    defaultBranch: text("default_branch").notNull(),
    filesCommitSha: text("files_commit_sha"),
    filePathsIndexed: boolean("file_paths_indexed").notNull().default(false),
    pullsUpdatedThrough: timestamp("pulls_updated_through", {
      withTimezone: true,
      mode: "string",
    }),
    visibility: text("visibility", { enum: ["public", "private"] }).notNull(),
    lastIssueNumber: integer("last_issue_number").notNull().default(0),
  },
  (table) => [
    unique().on(table.workspaceId, table.identifier),
    unique().on(table.workspaceId, table.repositoryId),
  ],
);

// One leaf for a file, or the number of tracked leaves below a folder.
// A zero row is retained only after a confirmed removal.
export const projectFilePaths = internalSchema.table(
  "project_file_paths",
  {
    projectId: text("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    pathHash: text("path_hash").notNull(),
    leaves: integer("leaves").notNull(),
  },
  (t) => [primaryKey({ columns: [t.projectId, t.pathHash] })],
);

export const projectMembers = internalSchema.table(
  "project_members",
  {
    projectId: text("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    userId: text("user_id").notNull(),
    role: text("role", { enum: ["owner", "admin", "member"] }).notNull(),
    joinedAt: timestamp("joined_at", { withTimezone: true, mode: "string" })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.projectId, table.userId] }),
    index().on(table.userId),
  ],
);

// Invitations belong to the Agent ID, independent of its connector and GitHub.
export const projectCloudAgents = internalSchema.table(
  "project_cloud_agents",
  {
    projectId: text("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    cloudAgentId: uuid("cloud_agent_id")
      .notNull()
      .references(() => cloudAgents.id, { onDelete: "cascade" }),
    role: text("role", { enum: ["admin", "member"] }).notNull(),
    joinedAt: timestamp("joined_at", { withTimezone: true, mode: "string" })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.projectId, t.cloudAgentId] }),
    index().on(t.cloudAgentId),
    check("project_cloud_agents_role", sql`${t.role} IN ('admin', 'member')`),
  ],
);

export const projectIssues = internalSchema.table(
  "project_issues",
  {
    threadId: text("thread_id").primaryKey(),
    projectId: text("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    number: integer("number").notNull(),
    title: text("title").notNull(),
    titleSource: text("title_source", {
      enum: ["manual", "first_line", "generated"],
    })
      .notNull()
      .default("manual"),
    titlePending: boolean("title_pending").notNull().default(false),
    status: text("status", {
      enum: [
        "backlog",
        "todo",
        "in_progress",
        "need_review",
        "completed",
        "closed",
      ],
    })
      .notNull()
      .default("todo"),
    priority: text("priority", { enum: ["none", "low", "medium", "high"] })
      .notNull()
      .default("none"),
    dueDate: text("due_date"),
    createdAt: timestamp("created_at", { withTimezone: true, mode: "string" })
      .notNull()
      .defaultNow(),
    endedAt: timestamp("ended_at", { withTimezone: true, mode: "string" }),
    assigneeId: text("assignee_id"),
    branch: text("branch"),
  },
  (table) => [
    unique().on(table.projectId, table.number),
    index().on(table.assigneeId),
  ],
);

export const issueCompletionReceipts = internalSchema.table(
  "project_issue_completion_receipts",
  {
    requestId: text("request_id").primaryKey(),
    issueId: text("issue_id")
      .notNull()
      .references(() => projectIssues.threadId, { onDelete: "cascade" }),
    memberId: text("member_id").notNull(),
    inputHash: text("input_hash").notNull(),
    result: jsonb("result").notNull(),
  },
);

/**
 * Pull requests that an Issue completion merged on GitHub. Each row is
 * committed on its own right after the merge, so a retry of a completion that
 * rolled back can tell its own merge from one made on GitHub (03 ST-07). It
 * has no foreign keys because the completion holds row locks on the Issue and
 * its pull requests while the row is written from another transaction.
 */
export const issueCompletionMerges = internalSchema.table(
  "project_issue_completion_merges",
  {
    pullId: text("pull_id").primaryKey(),
    issueId: text("issue_id").notNull(),
    memberId: text("member_id").notNull(),
    requestId: text("request_id").notNull(),
    headSha: text("head_sha").notNull(),
  },
);

export type IssueGenerationField = "title" | "status" | "priority" | "dueDate";
export const issueGenerationJobs = internalSchema.table(
  "project_issue_generation_jobs",
  {
    threadId: text("thread_id")
      .primaryKey()
      .references(() => projectIssues.threadId, { onDelete: "cascade" }),
    memberId: text("member_id").notNull(),
    fields: text("fields").array().$type<IssueGenerationField[]>().notNull(),
    prompt: text("prompt").notNull(),
    sourceThreadIds: text("source_thread_ids").array(),
    waitAfterSequence: integer("wait_after_sequence"),
    deadline: timestamp("deadline", { withTimezone: true }),
    nextAttempt: timestamp("next_attempt", { withTimezone: true })
      .notNull()
      .defaultNow(),
    attempt: text("attempt"),
  },
  (table) => [index().on(table.nextAttempt), index().on(table.deadline)],
);

export const pullDescriptionJobs = internalSchema.table(
  "project_pull_description_jobs",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id").notNull(),
    issueId: text("issue_id")
      .notNull()
      .references(() => projectIssues.threadId, { onDelete: "cascade" }),
    memberId: text("member_id").notNull(),
    inputHash: text("input_hash"),
    prompt: text("prompt"),
    dataSource: jsonb("data_source"),
    state: text("state", {
      enum: ["waiting", "ready", "failed", "cancelled"],
    }).notNull(),
    description: text("description"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    nextAttempt: timestamp("next_attempt", { withTimezone: true })
      .defaultNow()
      .notNull(),
    waitAfterSequence: integer("wait_after_sequence"),
    attempt: text("attempt"),
  },
  (t) => [
    index().on(t.workspaceId, t.state, t.createdAt),
    index().on(t.issueId),
  ],
);

export const githubApps = internalSchema.table("project_github_apps", {
  verifiedCallbackKey: text("verified_callback_key"),
  workspaceId: text("workspace_id").primaryKey(),
  appId: text("app_id").notNull(),
  clientId: text("client_id").notNull(),
  clientSecret: text("client_secret").notNull(),
  privateKey: text("private_key").notNull(),
  organization: text("organization").notNull(),
  installationId: text("installation_id").notNull(),
  callback: text("callback").notNull(),
});

/**
 * Every account the workspace App is installed on (03 GH-04). The first
 * installation also stays in githubApps for the webhook state.
 */
export const githubInstallations = internalSchema.table(
  "project_github_installations",
  {
    workspaceId: text("workspace_id").notNull(),
    installationId: text("installation_id").notNull(),
    accountLogin: text("account_login").notNull(),
    accountType: text("account_type", { enum: ["organization", "user"] }),
    repositorySelection: text("repository_selection", {
      enum: ["all", "selected"],
    }),
    suspended: boolean("suspended").notNull().default(false),
    installedAt: timestamp("installed_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.workspaceId, t.installationId] }),
    unique().on(t.workspaceId, t.accountLogin),
  ],
);

export const githubAccounts = internalSchema.table(
  "project_github_accounts",
  {
    workspaceId: text("workspace_id").notNull(),
    memberId: text("member_id").notNull(),
    githubId: text("github_id").notNull(),
    login: text("login").notNull(),
    avatarSrc: text("avatar_src"),
    refreshExpiresAt: timestamp("refresh_expires_at", { withTimezone: true }),
    token: text("token").notNull(),
    refreshToken: text("refresh_token"),
    expiresAt: timestamp("expires_at", { withTimezone: true }),
  },
  (t) => [
    primaryKey({ columns: [t.workspaceId, t.memberId] }),
    unique().on(t.workspaceId, t.githubId),
  ],
);

export const githubChallenges = internalSchema.table(
  "project_github_challenges",
  {
    state: text("state").primaryKey(),
    addressKey: text("address_key"),
    workspaceId: text("workspace_id").notNull(),
    memberId: text("member_id").notNull(),
    callback: text("callback"),
    verifier: text("verifier").notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  },
);

export const repositoryGrants = internalSchema.table(
  "project_repository_grants",
  {
    projectId: text("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    memberId: text("member_id").notNull(),
    login: text("login").notNull(),
    previous: text("previous"),
    verifiedPrior: boolean("verified_prior").notNull().default(false),
    inherited: boolean("inherited"),
    managed: boolean("managed").notNull().default(false),
    invitation: integer("invitation"),
    invitationUrl: text("invitation_url"),
    /**
     * Access left after Work System revoked its grant (03 PJ-10.2). With
     * `previous`, the column previous holds that direct permission.
     */
    remainingAccess: text("remaining_access", {
      enum: ["none", "previous", "organization"],
    }),
    state: text("state", {
      enum: ["pending", "granted", "failed", "revoke", "retained"],
    }).notNull(),
  },
  (t) => [primaryKey({ columns: [t.projectId, t.memberId] })],
);

export const projectPulls = internalSchema.table(
  "project_pull_requests",
  {
    threadId: text("thread_id").primaryKey(),
    issueId: text("issue_id")
      .notNull()
      .references(() => projectIssues.threadId, { onDelete: "cascade" }),
    projectId: text("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    number: integer("number").notNull(),
    authorId: text("author_id"),
    githubAuthor: jsonb("github_author").$type<{
      id: string;
      login: string;
      avatarUrl: string | null;
    }>(),
    nodeId: text("node_id").notNull(),
    title: text("title").notNull(),
    url: text("url").notNull(),
    state: text("state", {
      enum: ["draft", "open", "closed", "merged", "files_merged"],
    }).notNull(),
    githubMergedAt: timestamp("github_merged_at", {
      withTimezone: true,
      mode: "string",
    }),
    headSha: text("head_sha").notNull(),
    /** Merge base of the base branch and head commit (03 PT-07). */
    mergeBaseSha: text("merge_base_sha"),
    /** Base branch commit merge_base_sha was computed from. */
    baseSha: text("base_sha"),
    dataVersion: integer("data_version").notNull().default(0),
    headBranch: text("head_branch").notNull(),
    pendingCommitBaseSha: text("pending_commit_base_sha"),
    baseBranch: text("base_branch").notNull(),
    mergeability: text("mergeability").notNull(),
    checksState: text("checks_state", {
      enum: ["none", "passing", "pending", "failing"],
    }),
    reviewRequired: boolean("review_required"),
    reviewers: text("reviewers").array().notNull().default([]),
    reviewerProfiles: jsonb("reviewer_profiles")
      .$type<
        {
          kind: "user" | "team";
          id: string | null;
          login: string;
          name: string;
          avatarUrl: string | null;
        }[]
      >()
      .notNull()
      .default([]),
    additions: integer("additions").notNull(),
    deletions: integer("deletions").notNull(),
    changedFiles: integer("changed_files").notNull(),
    discussionPending: boolean("discussion_pending").notNull().default(true),
    lastSyncedAt: timestamp("last_synced_at", {
      withTimezone: true,
      mode: "string",
    })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true, mode: "string" })
      .defaultNow()
      .notNull(),
  },
  (t) => [unique().on(t.projectId, t.number), index().on(t.issueId)],
);

// A private ancestor or a publication still in progress can outlive the cursor.
export const deferredGithubPulls = internalSchema.table(
  "project_deferred_github_pulls",
  {
    projectId: text("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    number: integer("number").notNull(),
  },
  (t) => [primaryKey({ columns: [t.projectId, t.number] })],
);

export const privatePullDrafts = internalSchema.table(
  "project_private_pull_drafts",
  {
    threadId: text("thread_id").primaryKey(),
    issueId: text("issue_id")
      .notNull()
      .references(() => projectIssues.threadId, { onDelete: "cascade" }),
    branch: text("branch").notNull(),
    draft: boolean("draft").notNull(),
    title: text("title"),
    paths: text("paths").array().notNull(),
    dataTargets: uuid("data_targets").array().notNull().default([]),
    publicationDeviceId: text("publication_device_id"),
  },
);

// GitHub uses different ID namespaces for reviews, inline comments, and PR comments.
export const githubDiscussionPosts = internalSchema.table(
  "project_github_discussion_posts",
  {
    pullId: text("pull_id")
      .notNull()
      .references(() => projectPulls.threadId, { onDelete: "cascade" }),
    kind: text("kind", {
      enum: ["issue_comment", "review", "review_comment"],
    }).notNull(),
    githubId: text("github_id").notNull(),
    threadId: text("thread_id").notNull().unique(),
    parentThreadId: text("parent_thread_id").notNull(),
    remoteParentId: text("remote_parent_id"),
    githubAuthorId: text("github_author_id").notNull(),
    memberId: text("member_id"),
    remoteDigest: text("remote_digest").notNull(),
    remoteUpdatedAt: timestamp("remote_updated_at", {
      withTimezone: true,
      mode: "string",
    }).notNull(),
    deleted: boolean("deleted").notNull().default(false),
  },
  (t) => [primaryKey({ columns: [t.pullId, t.kind, t.githubId] })],
);

export const privateReviewDrafts = internalSchema.table(
  "project_private_review_drafts",
  {
    id: text("id").primaryKey(),
    // A Git or data-only pull request thread (03 RV, 08 DR).
    pullId: text("pull_id")
      .notNull()
      .references(() => threads.id, { onDelete: "cascade" }),
    authorId: text("author_id").notNull(),
    version: integer("version").notNull(),
    state: text("state", {
      enum: ["private", "published", "deleted"],
    }).notNull(),
    content: jsonb("content"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (t) => [index().on(t.pullId, t.authorId, t.state)],
);

export const projectReviews = internalSchema.table(
  "project_reviews",
  {
    threadId: text("thread_id").primaryKey(),
    pullId: text("pull_id")
      .notNull()
      .references(() => projectPulls.threadId, { onDelete: "cascade" }),
    githubId: text("github_id").notNull(),
    authorId: text("author_id"),
    verdict: text("verdict", {
      enum: ["comment", "approve", "request_changes", "dismissed"],
    }).notNull(),
    headSha: text("head_sha").notNull(),
  },
  (t) => [unique().on(t.pullId, t.githubId)],
);
export const inlineComments = internalSchema.table("project_inline_comments", {
  threadId: text("thread_id").primaryKey(),
  reviewId: text("review_id")
    .notNull()
    .references(() => projectReviews.threadId, { onDelete: "cascade" }),
  path: text("path").notNull(),
  line: integer("line").notNull(),
  side: text("side", { enum: ["LEFT", "RIGHT"] }).notNull(),
  headSha: text("head_sha").notNull(),
  hunk: text("hunk").notNull(),
  githubCommentId: text("github_comment_id"),
  githubNodeId: text("github_node_id"),
});

export const githubSetups = internalSchema.table("project_github_setups", {
  state: text("state").primaryKey(),
  addressKey: text("address_key"),
  workspaceId: text("workspace_id").notNull(),
  memberId: text("member_id").notNull(),
  organization: text("organization").notNull(),
  callback: text("callback").notNull(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  appId: text("app_id"),
  slug: text("slug"),
  clientId: text("client_id"),
  clientSecret: text("client_secret"),
  privateKey: text("private_key"),
});

export const pullSummaries = internalSchema.table("project_pull_summaries", {
  pullId: text("pull_id")
    .primaryKey()
    .references(() => projectPulls.threadId, { onDelete: "cascade" }),
  headSha: text("head_sha").notNull(),
  sections: jsonb("sections").notNull(),
  // The PR data version the sections describe (PR-16.5). 0 without data changes.
  dataVersion: integer("data_version").notNull().default(0),
});
export const pullSummaryJobs = internalSchema.table(
  "project_pull_summary_jobs",
  {
    pullId: text("pull_id")
      .primaryKey()
      .references(() => projectPulls.threadId, { onDelete: "cascade" }),
    workspaceId: text("workspace_id").notNull(),
    memberId: text("member_id").notNull(),
    headSha: text("head_sha").notNull(),
    requireWrite: boolean("require_write").notNull(),
    source: jsonb("source").$type<{
      prompt: string;
      paths: string[];
      dataVersion?: number;
      databases?: { rdbId: string; schemas: string[]; prompt: string }[];
    }>(),
    failed: boolean("failed").default(false).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    nextAttempt: timestamp("next_attempt", { withTimezone: true })
      .defaultNow()
      .notNull(),
    waitAfterSequence: integer("wait_after_sequence"),
    attempt: text("attempt"),
  },
  (t) => [index().on(t.workspaceId, t.nextAttempt)],
);
export const pullActivities = internalSchema.table(
  "project_pull_activities",
  {
    id: text("id").primaryKey(),
    pullId: text("pull_id")
      .notNull()
      .references(() => projectPulls.threadId, { onDelete: "cascade" }),
    kind: text("kind").notNull(),
    actorId: text("actor_id"),
    details: jsonb("details"),
    headSha: text("head_sha").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true, mode: "string" })
      .notNull()
      .defaultNow(),
  },
  (t) => [index().on(t.pullId)],
);

export const projectAccessJobs = internalSchema.table(
  "project_access_jobs",
  {
    projectId: text("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    memberId: text("member_id").notNull(),
    nextAttempt: timestamp("next_attempt", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (t) => [primaryKey({ columns: [t.projectId, t.memberId] })],
);

export const githubRegistrations = internalSchema.table(
  "project_github_registrations",
  {
    verifiedCallbackKey: text("verified_callback_key"),
    workspaceId: text("workspace_id").primaryKey(),
    organization: text("organization").notNull(),
    name: text("name").notNull(),
    slug: text("slug").notNull(),
    appId: text("app_id").notNull(),
    clientId: text("client_id").notNull(),
    clientSecret: text("client_secret").notNull(),
    privateKey: text("private_key").notNull(),
    callback: text("callback").notNull(),
    pendingWebhookKey: text("pending_webhook_key"),
  },
);

export const githubReturns = internalSchema.table("project_github_returns", {
  state: text("state").primaryKey(),
  callbackKey: text("callback_key"),
  workspaceId: text("workspace_id").notNull(),
  memberId: text("member_id").notNull(),
  code: text("code"),
  installationId: text("installation_id"),
  error: text("error"),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
});
