import { sql } from "drizzle-orm";
import {
  check,
  index,
  integer,
  primaryKey,
  text,
  timestamp,
  uuid,
} from "drizzle-orm/pg-core";
import { workspaces } from "./account.ts";
import { agentMentionReplies } from "./agent-mention-replies.ts";
import { cloudAgents } from "./cloud-agents.ts";
import { internalSchema } from "./namespace.ts";

const time = (name: string) =>
  timestamp(name, { withTimezone: true, mode: "string" });

// MCP Events a cloud Agent's service subscribes to (P-271). The secret is
// sealed because the server signs each delivery with it.
export const cloudAgentEventSubscriptions = internalSchema.table(
  "cloud_agent_event_subscriptions",
  {
    // Derived from the Agent, event, arguments and callback URL, so a refresh
    // keeps the same subscription.
    id: text().primaryKey(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    cloudAgentId: uuid("cloud_agent_id")
      .notNull()
      .references(() => cloudAgents.id, { onDelete: "cascade" }),
    event: text().$type<"mention.requested">().notNull(),
    url: text().notNull(),
    secret: text().notNull(),
    createdAt: time("created_at").defaultNow().notNull(),
    expiresAt: time("expires_at").notNull(),
  },
  (t) => [
    check(
      "cloud_agent_event_subscriptions_event",
      sql`${t.event} IN ('mention.requested')`,
    ),
    index("cloud_agent_event_subscriptions_agent").on(t.cloudAgentId),
  ],
);

// One row per subscription and mention, kept after it finishes so a mention
// is never sent twice to the same subscription.
export const cloudAgentEventDeliveries = internalSchema.table(
  "cloud_agent_event_deliveries",
  {
    subscriptionId: text("subscription_id")
      .notNull()
      .references(() => cloudAgentEventSubscriptions.id, {
        onDelete: "cascade",
      }),
    requestId: uuid("request_id")
      .notNull()
      .references(() => agentMentionReplies.requestId, { onDelete: "cascade" }),
    attempts: integer().default(0).notNull(),
    nextAttemptAt: time("next_attempt_at").defaultNow().notNull(),
    lastStatus: integer("last_status"),
    // dropped: the mention was answered or canceled, or the Agent lost
    // access, before the event went out.
    outcome: text().$type<"delivered" | "dropped" | "failed">(),
    finishedAt: time("finished_at"),
  },
  (t) => [
    primaryKey({
      name: "cloud_agent_event_deliveries_pk",
      columns: [t.subscriptionId, t.requestId],
    }),
    check(
      "cloud_agent_event_deliveries_outcome",
      sql`${t.outcome} IN ('delivered', 'dropped', 'failed')`,
    ),
    index("cloud_agent_event_deliveries_due")
      .on(t.nextAttemptAt)
      .where(sql`${t.outcome} IS NULL`),
  ],
);
