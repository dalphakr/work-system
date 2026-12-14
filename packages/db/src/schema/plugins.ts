import { sql } from "drizzle-orm";
import {
  type AnyPgColumn,
  boolean,
  index,
  integer,
  jsonb,
  primaryKey,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { delegatedSessions, members, session, workspaces } from "./account.ts";
import { threads } from "./conversations.ts";
import { internalSchema } from "./namespace.ts";
export const plugins = internalSchema.table(
  "ws_plugin",
  {
    id: uuid().defaultRandom().primaryKey(),
    workspaceId: uuid("workspace_id").notNull(),
    name: text().notNull(),
    projectId: text("project_id"),
    path: text().notNull(),
    addedBy: text("added_by"),
    sourceType: text("source_type", {
      enum: ["project", "package", "remote", "bundled", "included"],
    }),
    prepareError: jsonb("prepare_error").$type<{
      commitSha: string;
      treeSha: string;
      code: "invalid_plugin";
      message: string;
    }>(),
    folderRequirements: jsonb("folder_requirements").$type<
      Record<string, string[]>
    >(),
    typeOrder: jsonb("type_order")
      .$type<Record<string, number>>()
      .notNull()
      .default({}),
    activeReleaseId: uuid("active_release_id").notNull(),
    latestReleaseId: uuid("latest_release_id").notNull(),
    enabled: boolean().notNull().default(true),
    executionLocation: text("execution_location", {
      enum: ["server", "device"],
    })
      .notNull()
      .default("server"),
    encryptedEnv: text("encrypted_env").notNull(),
  },
  (t) => [
    unique().on(t.workspaceId, t.name),
    uniqueIndex("ws_plugin_bundled_key")
      .on(t.workspaceId, t.path)
      .where(sql`${t.sourceType}='bundled'`),
  ],
);
export const pluginReleases = internalSchema.table(
  "ws_plugin_release",
  {
    id: uuid().defaultRandom().primaryKey(),
    pluginId: uuid("plugin_id")
      .notNull()
      .references(() => plugins.id, { onDelete: "cascade" }),
    wasActive: boolean("was_active").notNull().default(false),
    commitSha: text("commit_sha").notNull(),
    treeSha: text("tree_sha").notNull(),
    createdBy: text("created_by").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    files: jsonb().$type<Record<string, string>>().notNull(),
    catalog: jsonb().$type<unknown>().notNull(),
  },
  (t) => [unique().on(t.pluginId, t.treeSha)],
);
export const pluginMemberSettings = internalSchema.table(
  "ws_plugin_member_settings",
  {
    pluginId: uuid("plugin_id")
      .notNull()
      .references(() => plugins.id, { onDelete: "cascade" }),
    memberId: text("member_id")
      .notNull()
      .references(() => members.id, { onDelete: "cascade" }),
    sealed: text().notNull(),
  },
  (t) => [primaryKey({ columns: [t.pluginId, t.memberId] })],
);
export const devicePluginCatalogs = internalSchema.table(
  "ws_plugin_device_catalog",
  {
    releaseId: uuid("release_id")
      .notNull()
      .references(() => pluginReleases.id, { onDelete: "cascade" }),
    memberId: text("member_id")
      .notNull()
      .references(() => members.id, { onDelete: "cascade" }),
    deviceId: text("device_id").notNull(),
    tools: jsonb().$type<unknown[]>().notNull(),
  },
  (t) => [primaryKey({ columns: [t.releaseId, t.memberId, t.deviceId] })],
);
export const pluginConnections = internalSchema.table(
  "ws_plugin_connection",
  {
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    memberId: text("member_id")
      .notNull()
      .references(() => members.id, { onDelete: "cascade" }),
    target: text("target").notNull(),
    pluginId: uuid("plugin_id").references(() => plugins.id, {
      onDelete: "cascade",
    }),
    endpoint: text("endpoint").notNull(),
    sealed: text("sealed").notNull(),
    stateHash: text("state_hash").unique(),
    sessionId: text("session_id").references(() => session.id, {
      onDelete: "cascade",
    }),
    expiresAt: timestamp("expires_at", { withTimezone: true }),
    connectedAt: timestamp("connected_at", { withTimezone: true }),
    accountLabel: text("account_label"),
  },
  (t) => [primaryKey({ columns: [t.workspaceId, t.memberId, t.target] })],
);
export const pluginDataRemovals = internalSchema.table(
  "ws_plugin_data_removal",
  {
    pluginId: uuid("plugin_id").primaryKey(),
  },
);

export const pluginExtensionDefaults = internalSchema.table(
  "ws_plugin_extension_default",
  {
    workspaceId: uuid("workspace_id").notNull(),
    extension: text().notNull(),
    kind: text({ enum: ["folder", "file"] }).notNull(),
    pluginId: uuid("plugin_id")
      .references(() => plugins.id, { onDelete: "cascade" })
      .notNull(),
  },
  (t) => [primaryKey({ columns: [t.workspaceId, t.kind, t.extension] })],
);

export const pluginPromptRequests = internalSchema.table(
  "ws_plugin_prompt_request",
  {
    requestId: uuid("request_id").primaryKey(),
    promptId: uuid("prompt_id").notNull().defaultRandom().unique(),
    turnRunId: uuid("turn_run_id").unique(),
    turnAnswerId: text("turn_answer_id").unique(),
    turnBound: boolean("turn_bound").notNull().default(false),
    workspaceId: uuid("workspace_id").notNull(),
    memberId: text("member_id").notNull(),
    threadId: text("thread_id")
      .notNull()
      .references(() => threads.id, { onDelete: "cascade" }),
    parentThreadId: text("parent_thread_id")
      .notNull()
      .references(() => threads.id, { onDelete: "cascade" }),
    viewHash: text("view_hash").notNull(),
    bodyHash: text("body_hash").notNull(),
    pluginId: uuid("plugin_id").notNull(),
    pluginName: text("plugin_name").notNull(),
    displayName: text("display_name").notNull(),
  },
);

export const pluginThreadOrigins = internalSchema.table(
  "ws_plugin_thread_origin",
  {
    pluginId: uuid("via_plugin_id"),
    threadId: text("thread_id")
      .primaryKey()
      .references(() => threads.id, { onDelete: "cascade" }),
    pluginName: text("plugin_name").notNull(),
    displayName: text("display_name").notNull(),
  },
);

// New signed views have an active row. Closed legacy tickets use their digest as a revocation key.
export const pluginViews = internalSchema.table(
  "ws_plugin_view",
  {
    id: text().primaryKey(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    installedPluginId: uuid("installed_plugin_id"),
    parentTicket: text("parent_ticket"),
    localReferenceVersion: jsonb("local_reference_version").$type<{
      deviceId: string;
      sourceKey: string;
      etag: string;
      revision: number;
      generation: number;
      nonce: string | null;
    }>(),
    parentInstanceId: text("parent_instance_id").references(
      (): AnyPgColumn => pluginViews.id,
      { onDelete: "cascade" },
    ),
    dirty: boolean().notNull().default(false),
    pendingDigest: text("pending_digest"),
    pendingRevision: integer("pending_revision"),
    savingOnly: boolean("saving_only").notNull().default(false),
    sessionId: text("session_id").references(() => session.id, {
      onDelete: "cascade",
    }),
  },
  (t) => [
    index().on(t.workspaceId),
    index().on(t.sessionId),
    index().on(t.installedPluginId),
    index().on(t.parentInstanceId),
  ],
);

export const pluginReceivedWrites = internalSchema.table(
  "ws_plugin_received_write",
  {
    instanceId: text("instance_id")
      .notNull()
      .references(() => pluginViews.id, { onDelete: "cascade" }),
    writeId: uuid("write_id").notNull(),
    digest: text().notNull(),
  },
  (t) => [primaryKey({ columns: [t.instanceId, t.writeId] })],
);
export const pluginAssetOperations = internalSchema.table(
  "ws_plugin_asset_operation",
  {
    id: uuid().primaryKey(),
    instanceId: text("instance_id")
      .notNull()
      .references(() => pluginViews.id, { onDelete: "cascade" }),
    revision: integer(),
    binding: text(),
    contentHash: text("content_hash"),
    commitHash: text("commit_hash"),
    canceled: boolean().notNull().default(false),
  },
  (t) => [index().on(t.instanceId)],
);

export const pluginMediaGrants = internalSchema.table(
  "ws_plugin_media_grant",
  {
    id: uuid().defaultRandom().primaryKey(),
    instanceId: text("instance_id")
      .notNull()
      .references(() => pluginViews.id, { onDelete: "cascade" }),
    viewId: text("view_id").notNull(),
    uri: text().notNull(),
    revision: text().notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  },
  (t) => [index().on(t.instanceId), index().on(t.expiresAt)],
);

export const pluginSelectedFiles = internalSchema.table(
  "ws_plugin_selected_file",
  {
    instanceId: text("instance_id")
      .notNull()
      .references(() => pluginViews.id, { onDelete: "cascade" }),
    projectId: text("project_id").notNull(),
    path: text().notNull(),
    source: text({ enum: ["local", "remote"] }).notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.instanceId, t.projectId, t.path, t.source] }),
  ],
);

export const pluginToolCatalogs = internalSchema.table(
  "ws_plugin_tool_catalog",
  {
    id: uuid().defaultRandom().primaryKey(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    memberId: text("member_id")
      .notNull()
      .references(() => members.id, { onDelete: "cascade" }),
    deviceId: text("device_id").notNull(),
    digest: text().notNull(),
    tools: jsonb().notNull(),
  },
  (t) => [unique().on(t.workspaceId, t.memberId, t.deviceId, t.digest)],
);
export const pluginRuns = internalSchema.table(
  "ws_plugin_run",
  {
    id: uuid().primaryKey(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    memberId: text("member_id")
      .notNull()
      .references(() => members.id, { onDelete: "cascade" }),
    agentId: text("agent_id").notNull(),
    threadId: text("thread_id")
      .notNull()
      .references(() => threads.id, { onDelete: "cascade" }),
    parentThreadId: text("parent_thread_id"),
    answerId: text("answer_id").notNull(),
    runDeviceHash: text("run_device_hash"),
    toolCatalogId: uuid("tool_catalog_id").references(
      () => pluginToolCatalogs.id,
    ),
    retired: boolean().notNull().default(false),
    tools: jsonb()
      .$type<
        Array<{
          pluginId: string;
          releaseId: string;
          toolName: string;
          pluginName: string;
          resource: string | null;
        }>
      >()
      .notNull(),
  },
  (t) => [
    uniqueIndex("ws_current_plugin_answer")
      .on(t.answerId)
      .where(sql`not ${t.retired}`),
    index().on(t.threadId),
    index().on(t.memberId),
    index().on(t.workspaceId),
  ],
);
export const pluginRunCredentials = internalSchema.table(
  "ws_plugin_run_credential",
  {
    tokenHash: text("token_hash")
      .primaryKey()
      .references(() => delegatedSessions.tokenHash, { onDelete: "cascade" }),
    runId: uuid("run_id")
      .notNull()
      .references(() => pluginRuns.id, { onDelete: "cascade" }),
  },
  (t) => [index().on(t.runId)],
);
export const runResultSync = internalSchema.table("ws_run_result_sync", {
  runId: uuid("run_id")
    .primaryKey()
    .references(() => pluginRuns.id, { onDelete: "cascade" }),
  recordedIds: uuid("recorded_ids").array().notNull().default([]),
  terminalSeq: integer("terminal_seq").notNull(),
  pendingSeq: integer("pending_seq").notNull(),
  results: jsonb()
    .$type<
      Array<{
        id: string;
        pluginId: string;
        toolName: string;
        payloadHash: string;
      }>
    >()
    .notNull(),
  baseSequence: integer("base_sequence").notNull(),
  baseBodyHash: text("base_body_hash").notNull(),
  sessionId: text("session_id").references(() => session.id, {
    onDelete: "set null",
  }),
  tokenHash: text("token_hash").unique(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
});
// IDs outlive the payload, post and run so a delayed delivery cannot recreate a result.
export const usedWidgetResultIds = internalSchema.table(
  "ws_used_widget_result_id",
  {
    id: uuid().primaryKey(),
  },
);

export const pluginToolResults = internalSchema.table(
  "ws_plugin_tool_result",
  {
    id: uuid().primaryKey(),
    runId: uuid("run_id")
      .notNull()
      .references(() => pluginRuns.id, { onDelete: "cascade" }),
    pluginId: uuid("plugin_id").notNull(),
    releaseId: uuid("release_id").notNull(),
    toolName: text("tool_name").notNull(),
    pluginName: text("plugin_name").notNull(),
    resource: text().notNull(),
    input: jsonb().$type<Record<string, unknown>>().notNull(),
    result: jsonb()
      .$type<{
        content: unknown[];
        structuredContent?: Record<string, unknown>;
        _meta?: Record<string, unknown>;
        isError?: boolean;
      }>()
      .notNull(),
    postId: text("post_id").references(() => threads.id, {
      onDelete: "cascade",
    }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [index().on(t.runId), index().on(t.postId), index().on(t.createdAt)],
);
