import { sql } from "drizzle-orm";
import {
  check,
  index,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { members, workspaces } from "./account.ts";
import { internalSchema } from "./namespace.ts";

// Cloud Agents such as a personal ChatGPT Dot (04 9-17, P-249). The connection
// code and credential are stored only as hashes.
export const cloudAgents = internalSchema.table(
  "cloud_agents",
  {
    id: uuid().primaryKey().defaultRandom(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    // The member who connected the Agent and manages it.
    memberId: text("member_id")
      .notNull()
      .references(() => members.id, { onDelete: "cascade" }),
    service: text().$type<"chatgpt_dot">().notNull(),
    alias: text().notNull(),
    permission: text().$type<"user" | "admin">().notNull().default("user"),
    status: text()
      .$type<"pending" | "connected" | "disconnected">()
      .notNull()
      .default("pending"),
    connectCodeHash: text("connect_code_hash").unique(),
    connectCodeExpiresAt: timestamp("connect_code_expires_at", {
      withTimezone: true,
      mode: "string",
    }),
    credentialHash: text("credential_hash").unique(),
    lastActiveAt: timestamp("last_active_at", {
      withTimezone: true,
      mode: "string",
    }),
    connectedAt: timestamp("connected_at", {
      withTimezone: true,
      mode: "string",
    }),
    disconnectedAt: timestamp("disconnected_at", {
      withTimezone: true,
      mode: "string",
    }),
    createdAt: timestamp("created_at", { withTimezone: true, mode: "string" })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    check("cloud_agents_service", sql`${t.service} IN ('chatgpt_dot')`),
    check("cloud_agents_permission", sql`${t.permission} IN ('user', 'admin')`),
    check(
      "cloud_agents_status",
      sql`${t.status} IN ('pending', 'connected', 'disconnected')`,
    ),
    check(
      "cloud_agents_code_pair",
      sql`(${t.connectCodeHash} IS NULL) = (${t.connectCodeExpiresAt} IS NULL)`,
    ),
    check(
      "cloud_agents_disconnected_secrets",
      sql`${t.status} <> 'disconnected' OR (${t.connectCodeHash} IS NULL AND ${t.credentialHash} IS NULL)`,
    ),
    // Disconnected Agents free their alias (P-249).
    uniqueIndex("cloud_agents_alias")
      .on(t.workspaceId, sql`lower(${t.alias})`)
      .where(sql`${t.status} <> 'disconnected'`),
    index("cloud_agents_member").on(t.memberId),
  ],
);
