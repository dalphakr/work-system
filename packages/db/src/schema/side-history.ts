import {
  integer,
  jsonb,
  primaryKey,
  text,
  timestamp,
  uuid,
} from "drizzle-orm/pg-core";
import { agentRuns } from "./agent-runs.ts";
import { threads } from "./conversations.ts";
import { internalSchema } from "./namespace.ts";
export const sideBranches = internalSchema.table("ws_side_branch", {
  childId: text("child_id")
    .primaryKey()
    .references(() => threads.id, { onDelete: "cascade" }),
  parentAiThreadId: text("parent_ai_thread_id")
    .notNull()
    .references(() => threads.id, { onDelete: "cascade" }),
  baseRunId: uuid("base_run_id").references(() => agentRuns.id, {
    onDelete: "set null",
  }),
  beforePromptId: text("before_prompt_id").references(() => threads.id, {
    onDelete: "set null",
  }),
  manifestHash: text("manifest_hash").notNull(),
});
export const sidePassages = internalSchema.table(
  "ws_side_passage",
  {
    childId: text("child_id")
      .notNull()
      .references(() => sideBranches.childId, { onDelete: "cascade" }),
    position: integer().notNull(),
    postId: text("post_id")
      .notNull()
      .references(() => threads.id, { onDelete: "cascade" }),
    passage: jsonb().notNull(),
  },
  (t) => [primaryKey({ columns: [t.childId, t.position] })],
);
// An old body can be authenticated without retaining the text of every edit.
export const sidePostVersions = internalSchema.table(
  "ws_side_post_version",
  {
    postId: text("post_id")
      .notNull()
      .references(() => threads.id, { onDelete: "cascade" }),
    hash: text().notNull(),
    revision: integer().notNull(),
    editedAt: timestamp("edited_at", { withTimezone: true, mode: "string" }),
  },
  (t) => [primaryKey({ columns: [t.postId, t.hash, t.revision] })],
);
export const sideItemVersions = internalSchema.table(
  "ws_side_item_version",
  {
    runId: uuid("run_id")
      .notNull()
      .references(() => agentRuns.id, { onDelete: "cascade" }),
    seq: integer().notNull(),
    revision: integer().notNull(),
    entry: jsonb().notNull(),
  },
  (t) => [primaryKey({ columns: [t.runId, t.seq, t.revision] })],
);
