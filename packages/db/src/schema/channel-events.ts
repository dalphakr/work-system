import { sql } from "drizzle-orm";
import {
  boolean,
  index,
  integer,
  text,
  timestamp,
  uniqueIndex,
} from "drizzle-orm/pg-core";
import { channels, threads } from "./conversations.ts";
import { internalSchema } from "./namespace.ts";

const instant = (name: string) =>
  timestamp(name, { withTimezone: true, mode: "string", precision: 3 });

/**
 * A sub-channel's activity written to a parent channel (01 C-23). Every
 * parent at the moment of the activity gets its own row, so a later change of
 * folder or main channel leaves the rows where they are (C-26).
 */
export const channelEvents = internalSchema.table(
  "channel_events",
  {
    id: text("id").primaryKey(),
    channelId: text("channel_id")
      .notNull()
      .references(() => channels.id, { onDelete: "cascade" }),
    sourceChannelId: text("source_channel_id")
      .notNull()
      .references(() => channels.id, { onDelete: "cascade" }),
    // The top-level thread the activity happened under. No foreign key: the
    // check would lock that thread after the event's workspace row, while edits
    // and reactions lock the thread first (40P01). The thread's deletion
    // removes these rows (recordChannelEvent), and a removed project takes
    // them along with its channels.
    threadId: text("thread_id").notNull(),
    type: text("type", { enum: ["thread_posted", "thread_active"] }).notNull(),
    // The new thread's author. A thread_active row has none.
    actorMemberId: text("actor_member_id"),
    actorAgent: text("actor_agent"),
    // The public replies gathered since the thread's last event.
    replyCount: integer("reply_count"),
    createdAt: instant("created_at").notNull(),
  },
  (t) => [
    index("channel_events_feed").on(t.channelId, t.createdAt, t.id),
    index("channel_events_thread").on(t.threadId),
    uniqueIndex("channel_events_posted")
      .on(t.channelId, t.threadId)
      .where(sql`${t.type} = 'thread_posted'`),
  ],
);

/**
 * Public replies under a top-level thread in a sub-channel, from the moment
 * each was published (01 C-23, V-08). The ones not yet counted make the next
 * thread_active event; a deleted reply leaves before it is counted.
 */
export const channelEventReplies = internalSchema.table(
  "channel_event_replies",
  {
    replyId: text("reply_id")
      .primaryKey()
      .references(() => threads.id, { onDelete: "cascade" }),
    // The top-level thread, without a foreign key for the reason above.
    threadId: text("thread_id").notNull(),
    counted: boolean("counted").notNull().default(false),
  },
  (t) => [
    index("channel_event_replies_pending")
      .on(t.threadId)
      .where(sql`not ${t.counted}`),
  ],
);
