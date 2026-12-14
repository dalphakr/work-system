import { sql } from "drizzle-orm";
import { check, index, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { cloudAgents } from "./cloud-agents.ts";
import { internalSchema } from "./namespace.ts";

const time = (name: string) =>
  timestamp(name, { withTimezone: true, mode: "string" });

// An authorization request from the Agent's service (P-271). The row is keyed
// by the hash of the handle the consent page holds. When the member allows it
// for one of their cloud Agents, the same row carries the one-time code.
export const cloudAgentOAuthRequests = internalSchema.table(
  "cloud_agent_oauth_requests",
  {
    id: text().primaryKey(),
    clientId: text("client_id").notNull(),
    clientName: text("client_name").notNull(),
    redirectUri: text("redirect_uri").notNull(),
    codeChallenge: text("code_challenge").notNull(),
    state: text(),
    scope: text().notNull(),
    resource: text().notNull(),
    // The consent page and, after it is allowed, the code expire at this time.
    expiresAt: time("expires_at").notNull(),
    cloudAgentId: uuid("cloud_agent_id").references(() => cloudAgents.id, {
      onDelete: "cascade",
    }),
    codeHash: text("code_hash").unique(),
    createdAt: time("created_at").defaultNow().notNull(),
  },
  (t) => [
    check(
      "cloud_agent_oauth_requests_code_agent",
      sql`(${t.codeHash} IS NULL) = (${t.cloudAgentId} IS NULL)`,
    ),
    index("cloud_agent_oauth_requests_expires").on(t.expiresAt),
  ],
);

// One grant per allowed request. A refresh replaces both tokens and keeps the
// previous refresh token's hash to detect its reuse. Revoking deletes the row.
export const cloudAgentOAuthGrants = internalSchema.table(
  "cloud_agent_oauth_grants",
  {
    id: uuid().primaryKey().defaultRandom(),
    cloudAgentId: uuid("cloud_agent_id")
      .notNull()
      .references(() => cloudAgents.id, { onDelete: "cascade" }),
    clientId: text("client_id").notNull(),
    scope: text().notNull(),
    resource: text().notNull(),
    accessTokenHash: text("access_token_hash").notNull().unique(),
    accessExpiresAt: time("access_expires_at").notNull(),
    refreshTokenHash: text("refresh_token_hash").notNull().unique(),
    refreshExpiresAt: time("refresh_expires_at").notNull(),
    previousRefreshHash: text("previous_refresh_hash").unique(),
    refreshedAt: time("refreshed_at"),
    createdAt: time("created_at").defaultNow().notNull(),
  },
  (t) => [index("cloud_agent_oauth_grants_agent").on(t.cloudAgentId)],
);
