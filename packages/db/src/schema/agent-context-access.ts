import { sql } from "drizzle-orm";
import { index, jsonb, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { workspaces } from "./account.ts";
import { agentMentionReplies } from "./agent-mention-replies.ts";
import { agentRuns } from "./agent-runs.ts";
import { threads } from "./conversations.ts";
import { internalSchema } from "./namespace.ts";

export type SourceVersion = [string, string];
export type StoredVersions =
  | SourceVersion[]
  | { blocks: string[]; count: number };

// A large receipt points to immutable, principal-specific groups. These
// rows contain no grants. No caller can supply a group identifier.
export const contextVersionBlocks = internalSchema.table(
  "ws_context_version_block",
  {
    key: text().primaryKey(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    versions: jsonb().$type<SourceVersion[]>().notNull(),
    checkedAt: timestamp("checked_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (t) => [index("ws_context_block_checked").on(t.checkedAt)],
);

// Private evidence of a delivery. Neither an authorization nor a copy of a
// conversation. A changed or missing source invalidates the entire answer.
export const contextAccess = internalSchema.table(
  "ws_context_access",
  {
    id: uuid().primaryKey().defaultRandom(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    memberId: text("member_id").notNull(),
    role: text().notNull(),
    agentId: text("agent_id"),
    channelId: text("channel_id").notNull(),
    threadId: text("thread_id"),
    versions: jsonb().$type<StoredVersions>().notNull(),
    fingerprint: text().notNull().unique(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  },
  (t) => [
    index("ws_context_access_expiry").on(t.expiresAt),
    index("ws_context_access_blocks")
      .using("gin", t.versions)
      .where(sql`jsonb_typeof(${t.versions})='object'`),
  ],
);

// Keep the private dependency link when a mention is removed independently
// of a sibling reply. A device retry has a new run even if it reuses a post.
export const contextBindings = internalSchema.table(
  "ws_context_binding",
  {
    id: uuid().primaryKey().defaultRandom(),
    accessId: uuid("access_id")
      .notNull()
      .references(() => contextAccess.id),
    // Run-scoped MCP reads can extend, never weaken, the initial manifest.
    toolVersions: jsonb("tool_versions").$type<StoredVersions>(),
    runId: uuid("run_id")
      .unique()
      .references(() => agentRuns.id, { onDelete: "cascade" }),
    requestId: uuid("request_id")
      .unique()
      .references(() => agentMentionReplies.requestId, {
        onDelete: "set null",
      }),
    answerId: text("answer_id").references(() => threads.id, {
      onDelete: "cascade",
    }),
  },
  (t) => [
    index("ws_context_binding_answer").on(t.answerId),
    index("ws_context_binding_access").on(t.accessId),
    index("ws_context_tool_blocks")
      .using("gin", t.toolVersions)
      .where(sql`jsonb_typeof(${t.toolVersions})='object'`),
  ],
);
