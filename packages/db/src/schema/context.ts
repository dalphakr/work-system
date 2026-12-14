import { integer, jsonb, text, timestamp } from "drizzle-orm/pg-core";
import { channels, threads } from "./conversations.js";
import { internalSchema } from "./namespace.ts";

const date = (name: string) => timestamp(name, { withTimezone: true });
export const channelContexts = internalSchema.table("ws_channel_context", {
  channelId: text("channel_id")
    .primaryKey()
    .references(() => channels.id, { onDelete: "cascade" }),
  summary: text().notNull(),
  coveredSequence: integer("covered_sequence").notNull().default(0),
  coveredUntil: date("covered_until"),
  updatedAt: date("updated_at").defaultNow().notNull(),
  editedBy: text("edited_by"),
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
