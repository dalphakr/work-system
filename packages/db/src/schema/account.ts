import { sql } from "drizzle-orm";
import {
  boolean,
  integer,
  jsonb,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { internalSchema } from "./namespace.ts";

const date = (key: string) => timestamp(key, { withTimezone: true });
const stamps = () => ({
  createdAt: date("created_at").defaultNow().notNull(),
  updatedAt: date("updated_at").defaultNow().notNull(),
});

export const user = internalSchema.table("ws_user", {
  id: text().primaryKey(),
  name: text().notNull(),
  email: text().notNull().unique(),
  emailVerified: boolean("email_verified").default(false).notNull(),
  image: text(),
  ...stamps(),
});
export const session = internalSchema.table("ws_session", {
  id: text().primaryKey(),
  token: text().notNull().unique(),
  userId: text("user_id")
    .references(() => user.id, { onDelete: "cascade" })
    .notNull(),
  expiresAt: date("expires_at").notNull(),
  ipAddress: text("ip_address"),
  userAgent: text("user_agent"),
  deviceName: text("device_name"),
  client: text({ enum: ["web", "desktop"] })
    .notNull()
    .default("web"),
  lastUsedAt: date("last_used_at").defaultNow().notNull(),
  ...stamps(),
});
export const account = internalSchema.table("ws_credential", {
  id: text().primaryKey(),
  userId: text("user_id")
    .references(() => user.id, { onDelete: "cascade" })
    .notNull(),
  accountId: text("account_id").notNull(),
  providerId: text("provider_id").notNull(),
  password: text(),
  accessToken: text("access_token"),
  refreshToken: text("refresh_token"),
  idToken: text("id_token"),
  scope: text(),
  accessTokenExpiresAt: date("access_token_expires_at"),
  refreshTokenExpiresAt: date("refresh_token_expires_at"),
  ...stamps(),
});
export const verification = internalSchema.table("ws_verification", {
  id: text().primaryKey(),
  identifier: text().notNull(),
  value: text().notNull(),
  expiresAt: date("expires_at").notNull(),
  ...stamps(),
});
export const workspaces = internalSchema.table("ws_workspace", {
  id: uuid().defaultRandom().primaryKey(),
  singleton: boolean().default(true).notNull().unique(),
  name: text().notNull(),
  sequence: integer().default(0).notNull(),
  // Rule 12-23: workspace models tried in order when the default can't be called.
  modelFallbackOrder: jsonb("model_fallback_order")
    .$type<Array<{ aiModelId: string; modelId: string }>>()
    .default([])
    .notNull(),
});
export const members = internalSchema.table(
  "ws_member",
  {
    id: text()
      .primaryKey()
      .references(() => user.id),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id),
    role: text({ enum: ["owner", "admin", "member"] }).notNull(),
    active: boolean().notNull().default(true),
    pinnedPlugins: uuid("pinned_plugins").array().notNull().default([]),
    sidebarOpenMode: text("sidebar_open_mode", {
      enum: ["preview", "current_tab", "tab_per_item"],
    })
      .notNull()
      .default("preview"),
    diffView: text("diff_view", { enum: ["unified", "split"] })
      .notNull()
      .default("unified"),
    preferences: jsonb().$type<Record<string, string>>().notNull().default({}),
  },
  (t) => [
    uniqueIndex("ws_single_owner")
      .on(t.workspaceId)
      .where(sql`${t.role} = 'owner'`),
  ],
);
export const invitations = internalSchema.table(
  "ws_invitation",
  {
    id: uuid().primaryKey().defaultRandom(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id),
    requestId: uuid("request_id"),
    requestOrigin: text("request_origin"),
    emailDelivery: text("email_delivery", {
      enum: ["pending", "sending", "sent", "failed", "disabled"],
    }),
    emailAttemptedAt: date("email_attempted_at"),
    creatorId: text("creator_id")
      .references(() => user.id)
      .notNull(),
    email: text().notNull(),
    role: text({ enum: ["admin", "member"] }).notNull(),
    status: text({ enum: ["pending", "revoked", "accepted"] })
      .default("pending")
      .notNull(),
    expiresAt: date("expires_at").notNull(),
    updatedAt: date("updated_at").defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex("ws_invite_creator_request").on(t.creatorId, t.requestId),
    uniqueIndex("ws_pending_invite_email")
      .on(t.email)
      .where(sql`${t.status} = 'pending'`),
  ],
);
export type StoredAudience =
  | { type: "workspace" | "admins" }
  | {
      type:
        | "member"
        | "channel"
        | "rdb"
        | "rdbTable"
        | "project"
        | "agentRun"
        | "aiThreadOwner"
        | "thread"
        | "adminSession";
      id: string;
    };
export const events = internalSchema.table(
  "ws_event",
  {
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id),
    sequence: integer().notNull(),
    type: text().notNull(),
    payload: jsonb().$type<Record<string, unknown>>().notNull(),
    audience: jsonb().$type<StoredAudience>().notNull(),
  },
  (t) => [uniqueIndex("ws_event_sequence").on(t.workspaceId, t.sequence)],
);
export const models = internalSchema.table("ws_model", {
  id: uuid().defaultRandom().primaryKey(),
  workspaceId: uuid("workspace_id")
    .notNull()
    .references(() => workspaces.id),
  creatorId: text("creator_id")
    .references(() => user.id)
    .notNull(),
  modelId: text("model_id").notNull(),
  alias: text().notNull(),
  baseUrl: text("base_url").notNull(),
  secret: text().notNull(),
  keyLast4: text("key_last_4").notNull(),
  provider: text({
    enum: [
      "openai",
      "anthropic",
      "compatible",
      "ollama",
      "lmstudio",
      "chatgpt",
      "claude",
    ],
  })
    .notNull()
    .default("compatible"),
  method: text({ enum: ["api_key", "local_llm", "subscription"] })
    .notNull()
    .default("api_key"),
  scope: text({ enum: ["workspace", "personal"] })
    .notNull()
    .default("workspace"),
  choices: jsonb()
    .$type<Array<{ modelId: string; alias: string; enabled: boolean }>>()
    .default([])
    .notNull(),
  attentionReason: text("attention_reason", {
    enum: [
      "credentials_rejected",
      "signed_out",
      "usage_limit",
      "monthly_limit",
      "unreachable",
    ],
  }),
  resumesAt: date("resumes_at"),
  healthObservedAt: timestamp("health_observed_at", {
    withTimezone: true,
    mode: "string",
  }),
  monthlyLimit: integer("monthly_limit"),
  personalAccountKey: text("personal_account_key").unique(),
  registrationLoginId: uuid("registration_login_id"),
  codexHome: text("codex_home").unique(),
  subscriptionGeneration: integer("subscription_generation")
    .default(0)
    .notNull(),
  accountWindows: jsonb("account_windows")
    .$type<unknown[]>()
    .default([])
    .notNull(),
  subscriptionPlan: text("subscription_plan"),
  subscriptionEmail: text("subscription_email"),
  subscriptionBound: boolean("subscription_bound").notNull().default(false),
  serverCodex: boolean("server_codex").notNull().default(false),
  workspaceDefault: boolean("workspace_default").notNull().default(false),
  createdAt: date("created_at").defaultNow().notNull(),
});
export const serverLogins = internalSchema.table(
  "ws_server_login",
  {
    id: uuid().defaultRandom().primaryKey(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    memberId: text("member_id")
      .notNull()
      .references(() => members.id, { onDelete: "cascade" }),
    sessionId: text("session_id").notNull(),
    targetId: uuid("target_id").references(() => models.id, {
      onDelete: "cascade",
    }),
    succeeded: boolean().notNull().default(false),
    previousEmail: text("previous_email"),
    accountEmail: text("account_email"),
    plan: text(),
    choices: jsonb()
      .$type<{ id: string; displayName: string }[]>()
      .notNull()
      .default([]),
    expiresAt: date("expires_at"),
  },
  (t) => [
    uniqueIndex("ws_server_login_target")
      .on(t.targetId)
      .where(sql`not ${t.succeeded}`),
    uniqueIndex("ws_server_login_new")
      .on(t.workspaceId, t.memberId)
      .where(sql`${t.targetId} is null`),
  ],
);
export const delegatedSessions = internalSchema.table("ws_agent_session", {
  tokenHash: text("token_hash").primaryKey(),
  sessionId: text("session_id")
    .notNull()
    .references(() => session.id, { onDelete: "cascade" }),
  agentId: text("agent_id").notNull(),
  expiresAt: date("expires_at").notNull(),
});
export const passwordResets = internalSchema.table("ws_password_reset", {
  hash: text().primaryKey(),
  memberId: text("member_id")
    .notNull()
    .references(() => user.id),
  expiresAt: date("expires_at").notNull(),
});

// Keep the pre-migration table available to the legacy snapshot reader.
export const modelUsageColumns = () => ({
  runId: uuid("run_id").unique(),
  id: uuid().defaultRandom().primaryKey(),
  aiModelId: uuid("ai_model_id")
    .notNull()
    .references(() => models.id, { onDelete: "cascade" }),
  modelId: text("model_id").notNull(),
  purpose: text({
    enum: [
      "agent_run",
      "channel_context",
      "thread_context",
      "issue_title",
      "pr_description",
      "pr_summary",
      "conflict_resolution",
      "transcription",
    ],
  }).notNull(),
  memberId: text("member_id").references(() => user.id),
  targetId: text("target_id"),
  inputTokens: integer("input_tokens"),
  outputTokens: integer("output_tokens"),
  createdAt: date("created_at").defaultNow().notNull(),
});

export const modelUsage = internalSchema.table("ws_model_usage", {
  ...modelUsageColumns(),
  // Null is workspace usage. A personal owner is immutable even when the
  // provider registration later changes its scope or its owner.
  personalOwnerId: text("personal_owner_id"),
});

export const avatars = internalSchema.table("ws_avatar", {
  memberId: text("member_id")
    .primaryKey()
    .references(() => user.id, { onDelete: "cascade" }),
  data: text().notNull(),
});
