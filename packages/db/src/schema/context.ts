import { index, integer, jsonb, text, timestamp } from "drizzle-orm/pg-core";
import { channels, threads } from "./conversations.js";
import { internalSchema } from "./namespace.ts";

const date = (name: string) => timestamp(name, { withTimezone: true });
// Every excerpt is taken from a single versioned post. Versions are positional
// with sourceIds on channels, coveredIds on discussions and ids on ranges.
export type ContextFact = {
  id: string;
  at: string;
  kind:
    | "Goal"
    | "Requirement"
    | "Decision"
    | "Change"
    | "Constraint"
    | "Result"
    | "Progress"
    | "Open"
    | "Proposal"
    | "Reference"
    | "Action"
    | "Unconfirmed"
    | "Discussion";
  quote: string;
};
export type ContextMemory = { versions: string[]; facts: ContextFact[] };
// User text is never regenerated. The projection can change as replies arrive
// or become unavailable, without overwriting the original edit or attribution.
export type ContextEdit = {
  text: string;
  by: string;
  at: string;
  ids: string[];
  versions: string[];
};
export const channelContexts = internalSchema.table("ws_channel_context", {
  channelId: text("channel_id")
    .primaryKey()
    .references(() => channels.id, { onDelete: "cascade" }),
  summary: text().notNull(),
  coveredSequence: integer("covered_sequence").notNull().default(0),
  coveredUntil: date("covered_until"),
  updatedAt: date("updated_at").defaultNow().notNull(),
  editedBy: text("edited_by"),
  memory: jsonb().$type<ContextMemory>(),
  manual: jsonb().$type<ContextEdit>(),
  sourceIds: jsonb("source_ids").$type<string[]>().default([]).notNull(),
  state: text({ enum: ["ready", "failed"] }).notNull(),
});
// 04 8-2: a scheduled channel refresh in progress, so every reader of the
// channel sees it as updating until the job saves its result.
export const channelContextRefreshes = internalSchema.table(
  "ws_channel_context_refresh",
  {
    channelId: text("channel_id")
      .primaryKey()
      .references(() => channels.id, { onDelete: "cascade" }),
    startedAt: date("started_at").defaultNow().notNull(),
  },
);
export const threadContexts = internalSchema.table("ws_thread_context", {
  threadId: text("thread_id")
    .primaryKey()
    .references(() => threads.id, { onDelete: "cascade" }),
  bodyMemory: jsonb("body_memory").$type<ContextMemory>(),
  bodyManual: jsonb("body_manual").$type<ContextEdit>(),
  followingMemory: jsonb("following_memory").$type<ContextMemory>(),
  followingManual: jsonb("following_manual").$type<ContextEdit>(),
  bodyHash: text("body_hash"),
  bodySummary: text("body_summary"),
  bodyEditedBy: text("body_edited_by"),
  bodyUpdatedAt: date("body_updated_at"),
  followingHash: text("following_hash"),
  followingSummary: text("following_summary"),
  followingEditedBy: text("following_edited_by"),
  followingUpdatedAt: date("following_updated_at"),
  coveredIds: jsonb("covered_ids").$type<string[]>().notNull().default([]),
  // 04 8-14: the saved earlier context, its sources, and who last edited it.
  preceding: text(),
  precedingSources: jsonb("preceding_sources")
    .$type<{ key: string; ids: string[]; hash: string }[]>()
    .notNull()
    .default([]),
  precedingBuiltAt: date("preceding_built_at"),
  precedingEditedBy: text("preceding_edited_by"),
  precedingUpdatedAt: date("preceding_updated_at"),
  updatedAt: date("updated_at").defaultNow().notNull(),
});

// One branch may be selected through different ancestors. The identity is the
// ordered range, independent of which viewer asked for it.
export const contextSegments = internalSchema.table(
  "ws_context_segment",
  {
    key: text().primaryKey(),
    rootId: text("root_id")
      .notNull()
      .references(() => threads.id, { onDelete: "cascade" }),
    ids: jsonb().$type<string[]>().notNull(),
    memory: jsonb().$type<ContextMemory>().notNull(),
    createdAt: date("created_at").defaultNow().notNull(),
  },
  (t) => [
    index("ws_context_segment_root_time").on(t.rootId, t.createdAt),
    index("ws_context_segment_expiry").on(t.createdAt),
  ],
);
