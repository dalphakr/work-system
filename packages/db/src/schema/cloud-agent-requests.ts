import { sql } from "drizzle-orm";
import {
  check,
  index,
  jsonb,
  text,
  timestamp,
  uuid,
} from "drizzle-orm/pg-core";
import { members, workspaces } from "./account.ts";
import { agentMentionReplies } from "./agent-mention-replies.ts";
import { cloudAgents } from "./cloud-agents.ts";
import { threads } from "./conversations.ts";
import { internalSchema } from "./namespace.ts";

// Actions a cloud Agent asks a member to allow in the thread (P-134, 04 9-17).
// The Agent's post (threadId) carries the card.
export const cloudAgentRequests = internalSchema.table(
  "cloud_agent_requests",
  {
    // Chosen by the Agent, so a retried request posts one card.
    id: uuid().primaryKey(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    cloudAgentId: uuid("cloud_agent_id")
      .notNull()
      .references(() => cloudAgents.id, { onDelete: "cascade" }),
    mentionRequestId: uuid("mention_request_id")
      .notNull()
      .references(() => agentMentionReplies.requestId, { onDelete: "cascade" }),
    threadId: text("thread_id")
      .notNull()
      .unique()
      .references(() => threads.id, { onDelete: "cascade" }),
    // The member whose mention led to the request.
    requestedBy: text("requested_by").references(() => members.id, {
      onDelete: "set null",
    }),
    kind: text()
      .$type<
        | "pull.merge"
        | "thread.delete"
        | "channel.archive"
        | "project.archive"
        | "member.setRole"
        | "invitation.create"
        | "project.delete"
      >()
      .notNull(),
    // What the member saw when the card was posted, and what runs on Allow.
    input: jsonb().$type<Record<string, unknown>>().notNull(),
    reason: text().notNull(),
    status: text()
      .$type<"pending" | "allowed" | "denied" | "canceled">()
      .notNull()
      .default("pending"),
    respondedBy: text("responded_by").references(() => members.id, {
      onDelete: "set null",
    }),
    respondedAt: timestamp("responded_at", {
      withTimezone: true,
      mode: "string",
    }),
    // Why an allowed action didn't complete.
    failure: text(),
    createdAt: timestamp("created_at", { withTimezone: true, mode: "string" })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    check(
      "cloud_agent_requests_kind",
      sql`${t.kind} IN ('pull.merge', 'thread.delete', 'channel.archive', 'project.archive', 'member.setRole', 'invitation.create', 'project.delete')`,
    ),
    check(
      "cloud_agent_requests_status",
      sql`${t.status} IN ('pending', 'allowed', 'denied', 'canceled')`,
    ),
    index("cloud_agent_requests_agent")
      .on(t.cloudAgentId)
      .where(sql`${t.status} = 'pending'`),
  ],
);
