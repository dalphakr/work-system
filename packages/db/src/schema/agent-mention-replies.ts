import {
  boolean,
  index,
  text,
  timestamp,
  unique,
  uuid,
} from "drizzle-orm/pg-core";
import { members, workspaces } from "./account.ts";
import { threads } from "./conversations.ts";
import { internalSchema } from "./namespace.ts";

// Completion survives reply deletion, including later reuse of the deleted UUID.
export const agentMentionReplies = internalSchema.table(
  "agent_mention_replies",
  {
    requestId: uuid("request_id").primaryKey(),
    deliveryId: uuid("delivery_id").defaultRandom().notNull().unique(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    threadId: text("thread_id")
      .notNull()
      .references(() => threads.id, { onDelete: "cascade" }),
    memberId: text("member_id")
      .notNull()
      .references(() => members.id, { onDelete: "cascade" }),
    agentId: text("agent_id").notNull(),
    followUp: boolean("follow_up").default(false).notNull(),
    completed: boolean().default(false).notNull(),
    replyId: text("reply_id").references(() => threads.id, {
      onDelete: "set null",
    }),
    // Set when the post is deleted or the Agent can no longer read it.
    cancelledAt: timestamp("cancelled_at", {
      withTimezone: true,
      mode: "string",
      precision: 3,
    }),
    createdAt: timestamp("created_at", {
      withTimezone: true,
      mode: "string",
      precision: 3,
    })
      .defaultNow()
      .notNull(),
  },
  (t) => [
    index("agent_mention_replies_thread").on(t.threadId),
    // One request per post and Agent, so an edit only adds new mentions (01 I-09).
    unique("agent_mention_replies_thread_agent").on(t.threadId, t.agentId),
  ],
);
