import { sql } from "drizzle-orm";
import {
  boolean,
  index,
  integer,
  jsonb,
  primaryKey,
  serial,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { members, workspaces } from "./account.ts";
import { threads } from "./conversations.ts";
import { internalSchema } from "./namespace.ts";
import { projects } from "./projects.ts";

const clock = (name: string) =>
  timestamp(name, { withTimezone: true, mode: "string" });
export const agentRuns = internalSchema.table(
  "ws_agent_run",
  {
    id: uuid().primaryKey(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    ownerId: text("owner_id")
      .notNull()
      .references(() => members.id),
    threadId: text("thread_id")
      .notNull()
      .references(() => threads.id, { onDelete: "cascade" }),
    projectId: text("project_id").references(() => projects.id, {
      onDelete: "set null",
    }),
    parentThreadId: text("parent_thread_id"),
    retired: boolean().default(false).notNull(),
    retryOf: uuid("retry_of").unique(),
    retryDigest: text("retry_digest"),
    answerId: text("answer_id")
      .notNull()
      .references(() => threads.id, { onDelete: "cascade" }),
    deviceHash: text("device_hash").notNull(),
    deviceName: text("device_name").notNull(),
    promptSettings: jsonb("prompt_settings"),
    settingsRevision: integer("settings_revision"),
    harness: text({ enum: ["codex", "claude", "work-system"] }).notNull(),
    state: text({
      enum: [
        "queued",
        "running",
        "waiting_approval",
        "waiting_input",
        "completed",
        "interrupted",
        "failed",
      ],
    })
      .notNull()
      .default("running"),
    startedAt: clock("started_at").notNull(),
    finishedAt: clock("finished_at"),
    lastSeenAt: clock("last_seen_at").defaultNow().notNull(),
    updateSeq: integer("update_seq").notNull().default(0),
    lastSeq: integer("last_seq").notNull().default(0),
    cursor: integer().notNull().default(0),
    usage: jsonb().$type<{ inputTokens: number; outputTokens: number }>(),
    durationMs: integer("duration_ms").notNull().default(0),
    error: text(),
    logsPublic: boolean("logs_public").notNull().default(false),
  },
  (t) => [
    index("ws_agent_run_project")
      .on(t.projectId)
      .where(sql`${t.projectId} is not null`),
    uniqueIndex("ws_current_agent_answer")
      .on(t.answerId)
      .where(sql`not ${t.retired}`),
  ],
);
export const agentActionCalls = internalSchema.table(
  "ws_agent_action_call",
  {
    runId: uuid("run_id")
      .notNull()
      .references(() => agentRuns.id, { onDelete: "cascade" }),
    callId: text("call_id").notNull(),
    agentId: text("agent_id").notNull(),
    command: text().notNull(),
    inputHash: text("input_hash").notNull(),
    input: jsonb().notNull(),
    effect: jsonb().notNull(),
    requiresApproval: boolean("requires_approval").notNull(),
    decision: text({ enum: ["allow", "deny"] }),
    // The reach of an allow decision (04 9-5). Null for decisions recorded before scopes.
    scope: text({ enum: ["call", "run", "always"] }),
    // Why the call went without a card when it was first proposed (04 9-15).
    // A resent proposal answers with it (V-12). Null when a card decides and
    // for calls recorded before it.
    approvalBasis: text("approval_basis", {
      enum: ["not-needed", "allowed-for-run", "always-allowed"],
    }),
    decidedBy: text("decided_by").references(() => members.id),
    decidedAt: clock("decided_at"),
    dispatchId: uuid("dispatch_id"),
    appliedAt: clock("applied_at"),
    result: jsonb(),
  },
  (t) => [primaryKey({ columns: [t.runId, t.callId] })],
);
// A used confirm_token of a two-step Agent action (04 9-15). The server issues
// the token without storing it and records it here when the second call runs,
// so each token runs one action.
export const agentActionConfirmations = internalSchema.table(
  "ws_agent_action_confirmation",
  {
    runId: uuid("run_id")
      .notNull()
      .references(() => agentRuns.id, { onDelete: "cascade" }),
    tokenId: text("token_id").notNull(),
    callId: text("call_id"),
    command: text().notNull(),
    inputHash: text("input_hash").notNull(),
    effect: jsonb().notNull(),
    reason: text().notNull(),
    issuedAt: clock("issued_at").notNull(),
    usedAt: clock("used_at").notNull(),
  },
  (t) => [primaryKey({ columns: [t.runId, t.tokenId] })],
);
export const agentRunItems = internalSchema.table(
  "ws_agent_run_item",
  {
    runId: uuid("run_id")
      .notNull()
      .references(() => agentRuns.id, { onDelete: "cascade" }),
    seq: integer().notNull(),
    cursor: integer().notNull(),
    patchChars: integer("patch_chars").notNull().default(0),
    requestId: text("request_id"),
    entry: jsonb().notNull(),
    resolution: jsonb(),
  },
  (t) => [
    primaryKey({ columns: [t.runId, t.seq] }),
    unique().on(t.runId, t.requestId),
    index().on(t.runId, t.cursor),
  ],
);

export const queuedPrompts = internalSchema.table(
  "ws_queued_prompt",
  {
    runId: uuid("run_id")
      .primaryKey()
      .references(() => agentRuns.id, { onDelete: "cascade" }),
    threadId: text("thread_id").notNull(),
    promptId: text("prompt_id")
      .notNull()
      .unique()
      .references(() => threads.id, { onDelete: "cascade" }),
    position: serial().notNull(),
    revision: integer().notNull().default(1),
    settings: jsonb().notNull(),
  },
  (t) => [index().on(t.threadId, t.position)],
);
export const queueReceipts = internalSchema.table(
  "ws_queue_receipt",
  {
    runId: uuid("run_id")
      .notNull()
      .references(() => queuedPrompts.runId, { onDelete: "cascade" }),
    requestId: uuid("request_id").notNull(),
    digest: text().notNull(),
    result: jsonb().notNull(),
  },
  (t) => [primaryKey({ columns: [t.runId, t.requestId] })],
);

export const threadPromptChoices = internalSchema.table(
  "ws_thread_prompt_choice",
  {
    threadId: text("thread_id")
      .primaryKey()
      .references(() => threads.id, { onDelete: "cascade" }),
    runId: uuid("run_id").references(() => agentRuns.id, {
      onDelete: "set null",
    }),
    revision: integer().notNull(),
    settings: jsonb().notNull(),
  },
);
