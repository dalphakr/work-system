import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  foreignKey,
  index,
  integer,
  jsonb,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { members, workspaces } from "./account.ts";
import { cloudAgents } from "./cloud-agents.ts";
import { threads } from "./conversations.ts";
import { internalSchema } from "./namespace.ts";
import { projectIssues } from "./projects.ts";

export const dataOnlyPulls = internalSchema.table(
  "data_only_pull",
  {
    threadId: text("thread_id")
      .primaryKey()
      .references(() => threads.id, { onDelete: "cascade" }),
    issueId: text("issue_id")
      .notNull()
      .references(() => projectIssues.threadId),
    title: text("title").notNull(),
    state: text("state", {
      enum: ["draft", "open", "merged", "closed"],
    }).notNull(),
    stateChangedAt: timestamp("state_changed_at", {
      withTimezone: true,
      mode: "string",
    }),
    resumeDraft: boolean("resume_draft").notNull().default(false),
    version: integer("version").notNull(),
    changes: jsonb("changes").notNull(),
    requestHash: text("request_hash").notNull(),
  },
  (t) => [
    check(
      "data_only_pull_state_check",
      sql`${t.state} in ('draft','open','merged','closed')`,
    ),
    check("data_only_pull_version_check", sql`${t.version} > 0`),
    uniqueIndex("data_only_pull_open_issue")
      .on(t.issueId)
      .where(sql`${t.state} in ('draft','open')`),
  ],
);

export const dataPullStateActivity = internalSchema.table(
  "data_pull_state_activity",
  {
    id: uuid("id").primaryKey(),
    pullId: text("pull_id")
      .notNull()
      .references(() => dataOnlyPulls.threadId, { onDelete: "cascade" }),
    kind: text("kind", {
      enum: [
        "opened",
        "draft_opened",
        "draft",
        "ready",
        "closed",
        "reopened",
        "merged",
      ],
    }).notNull(),
    actorId: text("actor_id").notNull(),
    byIssueStatus: boolean("by_issue_status").notNull().default(false),
    createdAt: timestamp("created_at", { withTimezone: true, mode: "string" })
      .notNull()
      .defaultNow(),
  },
  (t) => [index("data_pull_state_activity_pull").on(t.pullId, t.createdAt)],
);

// Completed requests retain their activity. Only one outstanding request
// for a member on a pull is allowed (03 RV-13/14).
export const dataPullReviewRequests = internalSchema.table(
  "data_pull_review_request",
  {
    id: uuid("id").primaryKey(),
    pullId: text("pull_id")
      .notNull()
      .references(() => dataOnlyPulls.threadId, { onDelete: "cascade" }),
    memberId: text("member_id").notNull(),
    requestedBy: text("requested_by").notNull(),
    requestedAt: timestamp("requested_at", {
      withTimezone: true,
      mode: "string",
    })
      .notNull()
      .defaultNow(),
    endedAt: timestamp("ended_at", { withTimezone: true, mode: "string" }),
    removedBy: text("removed_by"),
  },
  (t) => [
    index("data_pull_review_request_pull").on(t.pullId),
    uniqueIndex("data_pull_review_request_outstanding")
      .on(t.pullId, t.memberId)
      .where(sql`${t.endedAt} is null`),
  ],
);

export const dataPullReviews = internalSchema.table(
  "data_pull_review",
  {
    threadId: text("thread_id")
      .primaryKey()
      .references(() => threads.id, { onDelete: "cascade" }),
    pullId: text("pull_id")
      .notNull()
      .references(() => dataOnlyPulls.threadId, { onDelete: "cascade" }),
    version: integer("version").notNull(),
    headSha: text("head_sha"),
    dataComments: jsonb("data_comments"),
    externalMemberships: jsonb("external_memberships").$type<string[]>(),
    rdbMemberAtSubmission: boolean("rdb_member_at_submission")
      .notNull()
      .default(false),
    verdict: text("verdict", {
      enum: ["approve", "comment", "request_changes"],
    }).notNull(),
  },
  (t) => [
    check(
      "data_pull_review_verdict_check",
      sql`${t.verdict} in ('approve','comment','request_changes')`,
    ),
    index("data_pull_review_pull").on(t.pullId),
  ],
);

export const dataApplyRequests = internalSchema.table("data_apply_request", {
  requestId: uuid("request_id").primaryKey(),
  rdbId: uuid("rdb_id").notNull(),
  memberId: text("member_id").notNull(),
  requestHash: text("request_hash").notNull(),
  result: jsonb("result").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true, mode: "string" })
    .notNull()
    .defaultNow(),
});

export const dataPullHistory = internalSchema.table(
  "data_pull_history",
  {
    id: uuid("id").primaryKey(),
    pullId: text("pull_id").references(() => dataOnlyPulls.threadId),
    applyRequestId: uuid("apply_request_id").unique(),
    insertWitnesses: jsonb("insert_witnesses"),
    rdbId: uuid("rdb_id").notNull(),
    memberId: text("member_id").notNull(),
    version: integer("version").notNull(),
    changes: jsonb("changes").notNull(),
    // The cloud Agent whose merge request the member allowed (P-269).
    cloudAgentId: uuid("cloud_agent_id").references(() => cloudAgents.id, {
      onDelete: "set null",
    }),
    agentAlias: text("agent_alias"),
    createdAt: timestamp("created_at", { withTimezone: true, mode: "string" })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    uniqueIndex("data_history_pull_rdb").on(t.pullId, t.rdbId),
    foreignKey({
      name: "data_history_apply_request_fk",
      columns: [t.applyRequestId],
      foreignColumns: [dataApplyRequests.requestId],
    }),
    check(
      "data_history_one_source",
      sql`num_nonnulls(${t.pullId}, ${t.applyRequestId}) = 1`,
    ),
  ],
);

// The receipt survives subsequent edits, approval and merge of this pull.
export const dataPullUploads = internalSchema.table("data_pull_upload", {
  requestId: uuid("request_id").primaryKey(),
  pullId: text("pull_id")
    .notNull()
    .references(() => dataOnlyPulls.threadId, { onDelete: "cascade" }),
  memberId: text("member_id").notNull(),
  hash: text("hash").notNull(),
  version: integer("version").notNull(),
  accepted: jsonb("accepted").notNull(),
  targets: jsonb("targets").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true, mode: "string" })
    .notNull()
    .defaultNow(),
});

// Each successful choice creates exactly one pull version and activity.
export const dataPullResolutions = internalSchema.table(
  "data_pull_resolution",
  {
    pullId: text("pull_id")
      .notNull()
      .references(() => dataOnlyPulls.threadId, { onDelete: "cascade" }),
    version: integer("version").notNull(),
    actorId: text("actor_id").notNull(),
    rdbId: uuid("rdb_id").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true, mode: "string" })
      .notNull()
      .defaultNow(),
    schemaName: text("schema_name").notNull(),
    tableName: text("table_name").notNull(),
  },
  (t) => [uniqueIndex("data_pull_resolution_version").on(t.pullId, t.version)],
);

export const dataPullRdbApply = internalSchema.table(
  "data_pull_rdb_apply",
  {
    id: uuid("apply_id").primaryKey(),
    pullId: text("pull_id")
      .notNull()
      .references(() => dataOnlyPulls.threadId, { onDelete: "cascade" }),
    rdbId: uuid("rdb_id").notNull(),
    version: integer().notNull(),
    hash: text().notNull(),
    state: text({ enum: ["applying", "applied", "failed"] }).notNull(),
    witness: jsonb(),
  },
  (t) => [
    uniqueIndex("pull_rdb_apply_target").on(t.pullId, t.rdbId),
    check(
      "data_pull_rdb_apply_state_check",
      sql`${t.state} in ('applying','applied','failed')`,
    ),
  ],
);

// The name a member's Agent used in the run that last attested its recording
// (08 DA-06). Diffs and History show it in place of the Agent's connection ID.
export const dataRecordingAgents = internalSchema.table(
  "data_recording_agent",
  {
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    memberId: text("member_id")
      .notNull()
      .references(() => members.id, { onDelete: "cascade" }),
    agentId: text("agent_id").notNull(),
    agentName: text("agent_name").notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true, mode: "string" })
      .notNull()
      .defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.workspaceId, t.memberId, t.agentId] })],
);
