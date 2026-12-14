import { index, primaryKey, text, timestamp } from "drizzle-orm/pg-core";
import { channels, threads } from "./conversations.ts";
import { internalSchema } from "./namespace.ts";

export const fileThreadActivity = internalSchema.table(
  "file_thread_activity",
  {
    threadId: text("thread_id")
      .notNull()
      .references(() => threads.id, { onDelete: "cascade" }),
    channelId: text("channel_id")
      .notNull()
      .references(() => channels.id, { onDelete: "cascade" }),
    postedAt: timestamp("posted_at", {
      withTimezone: true,
      precision: 3,
    }).notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.threadId, t.channelId] }),
    index().on(t.channelId, t.postedAt, t.threadId),
  ],
);
