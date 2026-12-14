import {
  bigint,
  index,
  integer,
  jsonb,
  primaryKey,
  text,
  unique,
} from "drizzle-orm/pg-core";
import { channels, threads } from "./conversations.ts";
import { internalSchema } from "./namespace.ts";
import { projects } from "./projects.ts";

export const fileChannels = internalSchema.table(
  "file_channels",
  {
    channelId: text("channel_id")
      .primaryKey()
      .references(() => channels.id, { onDelete: "cascade" }),
    projectId: text("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    path: text("path").notNull(),
  },
  (t) => [unique().on(t.projectId, t.path)],
);
export const fileCommentAnchors = internalSchema.table("file_comment_anchors", {
  threadId: text("thread_id")
    .primaryKey()
    .references(() => threads.id, { onDelete: "cascade" }),
  anchor: jsonb("anchor").notNull(),
});

export const threadFileMentions = internalSchema.table(
  "thread_file_mentions",
  {
    threadId: text("thread_id")
      .notNull()
      .references(() => threads.id, { onDelete: "cascade" }),
    ordinal: integer("ordinal").notNull(),
    token: text("token").notNull(),
    bodyHash: text("body_hash").notNull(),
    projectId: text("project_id").references(() => projects.id, {
      onDelete: "set null",
    }),
    path: text("path"),
    line: bigint("line", { mode: "number" }),
  },
  (t) => [
    primaryKey({ columns: [t.threadId, t.ordinal] }),
    index("thread_file_mentions_project").on(t.projectId),
    index("thread_file_mentions_path").using("hash", t.path),
  ],
);
