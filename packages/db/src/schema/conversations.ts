import { sql } from "drizzle-orm";
import {
  type AnyPgColumn,
  boolean,
  check,
  foreignKey,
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
import { cloudAgents } from "./cloud-agents.ts";
import { internalSchema } from "./namespace.ts";

const instant = (name: string) =>
  timestamp(name, { withTimezone: true, mode: "string", precision: 3 });

type GitHubAuthor = { id: string; login: string; avatarUrl: string | null };
/** A group DM's participant change recorded in its feed (05 DM-19). The actor is the author. */
export type ConversationActivity =
  | {
      type: "added";
      addedIds: string[];
      history: "conversation-so-far" | "new-messages-only";
      sharedByDefault?: true;
    }
  | { type: "left" };

export const channels = internalSchema.table(
  "channels",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id").notNull(),
    type: text("type", {
      enum: [
        "workspace",
        "project",
        "dm",
        "group_dm",
        "self",
        "file",
        "table",
        "schema",
        "rdb",
        "metric_view",
      ],
    }).notNull(),
    name: text("name").notNull(),
    description: text("description").notNull().default(""),
    projectId: text("project_id"),
    rdbId: uuid("rdb_id"),
    metricViewId: uuid("metric_view_id"),
    folderPath: text("folder_path").notNull().default(""),
    creatorId: text("creator_id").notNull(),
    isDefault: boolean("is_default").default(false).notNull(),
    isMain: boolean("is_main").default(false).notNull(),
    archived: boolean("archived").default(false).notNull(),
    directKey: text("direct_key"),
    createdAt: instant("created_at").defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex("channels_room_name")
      .on(
        t.workspaceId,
        sql`coalesce(${t.projectId}, '')`,
        sql`lower(${t.name})`,
      )
      .where(sql`${t.type} in ('workspace','project')`),
    uniqueIndex("channels_default")
      .on(t.workspaceId, sql`coalesce(${t.projectId}, '')`)
      .where(sql`${t.isDefault}`),
    uniqueIndex("channels_folder_main")
      .on(t.workspaceId, t.projectId, t.folderPath)
      .where(sql`${t.type} = 'project' and ${t.isMain} and not ${t.archived}`),
    uniqueIndex("channels_direct_key").on(t.workspaceId, t.directKey),
    index("channels_workspace_rdb_type").on(t.workspaceId, t.rdbId, t.type),
  ],
);

export const channelMembers = internalSchema.table(
  "channel_members",
  {
    channelId: text("channel_id")
      .notNull()
      .references(() => channels.id, { onDelete: "cascade" }),
    userId: text("user_id").notNull(),
    lastReadAt: instant("last_read_at").defaultNow().notNull(),
    lastReadCreatedAt: instant("last_read_created_at"),
    lastReadId: text("last_read_id"),
    lastReadExclusive: boolean("last_read_exclusive").notNull().default(false),
    subChannelDisplay: text("sub_channel_display", {
      enum: ["events", "threads", "hidden"],
    })
      .notNull()
      .default("events"),
    notificationLevel: text("notification_level", {
      enum: ["all", "mentions", "muted"],
    })
      .notNull()
      .default("mentions"),
    isOpen: boolean("is_open").notNull().default(true),
    // Group DM only: threads posted before this stay hidden from the participant (05 DM-16).
    historyVisibleFrom: instant("history_visible_from"),
  },
  (t) => [primaryKey({ columns: [t.channelId, t.userId] })],
);

// 01 C-02, 05 UR-11, UR-12: read positions for membership-free comment channels
// (file comments and data channels), stored separately from channel_members.
export const channelReads = internalSchema.table(
  "channel_reads",
  {
    channelId: text("channel_id")
      .notNull()
      .references(() => channels.id, { onDelete: "cascade" }),
    userId: text("user_id").notNull(),
    lastReadAt: instant("last_read_at").defaultNow().notNull(),
    lastReadCreatedAt: instant("last_read_created_at"),
    lastReadId: text("last_read_id"),
    lastReadExclusive: boolean("last_read_exclusive").notNull().default(false),
  },
  (t) => [primaryKey({ columns: [t.channelId, t.userId] })],
);

// A cloud Agent joins a public channel when it is first mentioned there.
// It is listed apart from the people, who alone count as channel members.
export const channelAgents = internalSchema.table(
  "channel_agents",
  {
    channelId: text("channel_id")
      .notNull()
      .references(() => channels.id, { onDelete: "cascade" }),
    cloudAgentId: uuid("cloud_agent_id")
      .notNull()
      .references(() => cloudAgents.id, { onDelete: "cascade" }),
    joinedAt: instant("joined_at").defaultNow().notNull(),
  },
  (t) => [primaryKey({ columns: [t.channelId, t.cloudAgentId] })],
);

export const threads = internalSchema.table(
  "threads",
  {
    id: text("id").primaryKey(),
    channelId: text("channel_id")
      .notNull()
      .references(() => channels.id),
    parentThreadId: text("parent_thread_id").references(
      (): AnyPgColumn => threads.id,
    ),
    rootId: text("root_id").notNull(),
    path: text("path").array().notNull(),
    authorId: text("author_id"),
    githubAuthor: jsonb("github_author").$type<GitHubAuthor>(),
    type: text("type", { enum: ["thread", "pr", "activity"] })
      .default("thread")
      .notNull(),
    activity: jsonb("activity").$type<ConversationActivity>(),
    authorAgent: text("author_agent"),
    // Set when a cloud Agent wrote the post; authorAgent keeps its alias then.
    authorCloudAgentId: uuid("author_cloud_agent_id").references(
      () => cloudAgents.id,
      { onDelete: "set null" },
    ),
    agentPostKind: text("agent_post_kind", {
      enum: ["thread", "prompt", "answer"],
    }),
    syncRevision: integer("sync_revision").notNull().default(0),
    body: text("body").notNull(),
    isPrivate: boolean("is_private").notNull(),
    sendToChannel: boolean("send_to_channel").notNull().default(false),
    sourceThreadId: text("source_thread_id").references(
      (): AnyPgColumn => threads.id,
    ),
    dataReviewRdbId: uuid("data_review_rdb_id"),
    createdAt: instant("created_at").notNull().defaultNow(),
    publishedAt: instant("published_at"),
    editedAt: instant("edited_at"),
    // 04 13-8: the last member edit of the body, kept for private posts too
    // so a later local upload of an AI thread post can't replace it.
    bodyEditedAt: instant("body_edited_at"),
    deletedAt: instant("deleted_at"),
  },
  (t) => [
    check(
      "threads_author_attribution",
      sql`${t.authorId} is not null or (${t.githubAuthor} is not null and not ${t.isPrivate})`,
    ),
    index("threads_channel_time").on(t.channelId, t.createdAt, t.id),
    index("threads_parent").on(t.parentThreadId),
    index("threads_root").on(t.rootId),
    index("threads_source").on(t.sourceThreadId),
  ],
);

export const threadReactions = internalSchema.table(
  "thread_reactions",
  {
    threadId: text("thread_id")
      .notNull()
      .references(() => threads.id, { onDelete: "cascade" }),
    userId: text("user_id").notNull(),
    emoji: text("emoji").notNull(),
    createdAt: instant("created_at").defaultNow().notNull(),
  },
  (t) => [primaryKey({ columns: [t.threadId, t.userId, t.emoji] })],
);

export const threadMentions = internalSchema.table(
  "thread_mentions",
  {
    threadId: text("thread_id")
      .notNull()
      .references(() => threads.id, { onDelete: "cascade" }),
    userId: text("user_id").notNull(),
  },
  (t) => [primaryKey({ columns: [t.threadId, t.userId] })],
);

/** GitHub team mentions (`@org/team`) found in a post when it was saved. */
export const threadTeamMentions = internalSchema.table(
  "thread_team_mentions",
  {
    threadId: text("thread_id")
      .notNull()
      .references(() => threads.id, { onDelete: "cascade" }),
    organization: text("organization").notNull(),
    slug: text("slug").notNull(),
  },
  (t) => [primaryKey({ columns: [t.threadId, t.organization, t.slug] })],
);

export const conversationPreferences = internalSchema.table(
  "conversation_preferences",
  {
    userId: text("user_id").primaryKey(),
    sendKey: text("send_key", { enum: ["enter", "mod_enter"] })
      .notNull()
      .default("enter"),
    banner: text("banner", { enum: ["all", "mentions_replies_dms", "off"] })
      .notNull()
      .default("all"),
  },
);

export const threadFollows = internalSchema.table(
  "thread_follows",
  {
    threadId: text("thread_id")
      .notNull()
      .references(() => threads.id, { onDelete: "cascade" }),
    userId: text("user_id").notNull(),
    following: boolean("following").notNull(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.threadId] })],
);
export const savedThreads = internalSchema.table(
  "saved_threads",
  {
    threadId: text("thread_id")
      .notNull()
      .references(() => threads.id, { onDelete: "cascade" }),
    userId: text("user_id").notNull(),
    completed: boolean("completed").notNull().default(false),
    savedAt: instant("saved_at").notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.threadId] })],
);
export const threadReads = internalSchema.table(
  "thread_reads",
  {
    threadId: text("thread_id")
      .notNull()
      .references(() => threads.id, { onDelete: "cascade" }),
    userId: text("user_id").notNull(),
    readAt: instant("read_at").notNull().defaultNow(),
    replyCreatedAt: instant("reply_created_at"),
    replyId: text("reply_id"),
  },
  (t) => [primaryKey({ columns: [t.userId, t.threadId] })],
);
export const notifications = internalSchema.table(
  "conversation_notifications",
  {
    id: text("id").primaryKey(),
    userId: text("user_id").notNull(),
    actorId: text("actor_id"),
    threadId: text("thread_id")
      .notNull()
      .references(() => threads.id, { onDelete: "cascade" }),
    type: text("type", {
      enum: [
        "mention",
        "reply",
        "dm",
        "thread_activity",
        "channel_thread",
        "reaction",
        "share",
        "agent_run",
        "pr_reviewed",
        "review_requested",
        "issue_assigned",
        "pr_activity",
        "issue_status_changed",
      ],
    }).notNull(),
    actorAgent: text("actor_agent"),
    // The cloud Agent that acted with its own credential (01 T-07). A reaction
    // notice names the reacted post, so the actor can't come from its author.
    actorCloudAgentId: uuid("actor_cloud_agent_id").references(
      () => cloudAgents.id,
      { onDelete: "set null" },
    ),
    eventData: jsonb("event_data").$type<Record<string, unknown>>(),
    detail: text("detail").notNull().default(""),
    createdAt: instant("created_at").notNull().defaultNow(),
    read: boolean("read").notNull().default(false),
  },
  (t) => [
    index("conversation_notifications_user_at").on(t.userId, t.createdAt),
  ],
);

export const attachments = internalSchema.table(
  "thread_attachments",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id").notNull(),
    uploaderId: text("uploader_id").notNull(),
    threadId: text("thread_id").references(() => threads.id, {
      onDelete: "cascade",
    }),
    agentThreadId: text("agent_thread_id").references(() => threads.id, {
      onDelete: "cascade",
    }),
    name: text("name").notNull(),
    size: integer("size").notNull(),
    received: integer("received").notNull().default(0),
    preview: text("preview", {
      enum: ["image/png", "image/jpeg", "image/webp", "image/gif"],
    }),
    ready: boolean("ready").notNull().default(false),
    agentOnly: boolean("agent_only").notNull().default(false),
    createdAt: instant("created_at").notNull().defaultNow(),
  },
  (t) => [
    index("thread_attachments_post").on(t.threadId),
    index("thread_attachments_expires")
      .on(t.createdAt)
      .where(sql`${t.threadId} is null`),
  ],
);
export const attachmentParts = internalSchema.table(
  "thread_attachment_parts",
  {
    attachmentId: text("attachment_id")
      .notNull()
      .references(() => attachments.id, { onDelete: "cascade" }),
    offset: integer("byte_offset").notNull(),
    data: text("data").notNull(),
  },
  (t) => [primaryKey({ columns: [t.attachmentId, t.offset] })],
);

export const attachmentRefs = internalSchema.table(
  "thread_attachment_refs",
  {
    attachmentId: text("attachment_id")
      .notNull()
      .references(() => attachments.id, { onDelete: "cascade" }),
    postId: text("post_id")
      .notNull()
      .references(() => threads.id, { onDelete: "cascade" }),
  },
  (t) => [
    primaryKey({ columns: [t.attachmentId, t.postId] }),
    index("thread_attachment_refs_post").on(t.postId),
  ],
);

// The audience is fixed at capture time, independent of generic thread publication.
export const transcriptPosts = internalSchema.table(
  "transcript_posts",
  {
    rootId: text("root_id")
      .primaryKey()
      .references(() => threads.id, { onDelete: "cascade" }),
    isPrivate: boolean("is_private").notNull(),
    source: text("source", { enum: ["room", "call", "mac", "file"] }).notNull(),
    status: text("status", {
      enum: [
        "selecting",
        "receiving",
        "separating",
        "organizing",
        "ready",
        "failed",
      ],
    }).notNull(),
    durationMs: integer("duration_ms").notNull(),
    recordedAt: instant("recorded_at"),
    completionHash: text("completion_hash"),
    modelScope: text("model_scope", {
      enum: ["workspace", "personal"],
    }),
    aiModelId: uuid("ai_model_id"),
    modelId: text("model_id"),
    allowPrivate: boolean("allow_private").notNull().default(false),
    stopPermitHash: text("stop_permit_hash"),
    selectionKey: text("selection_key"),
    confirmedCost: boolean("confirmed_cost").notNull().default(false),
    personalPending: text("personal_pending"),
    personalCalls: integer("personal_calls").notNull().default(0),
    attempt: integer("attempt").notNull().default(0),
    speakerCount: integer("speaker_count").notNull().default(0),
    revision: integer("revision").notNull().default(0),
    incomplete: boolean("incomplete").notNull().default(false),
    error: text("error"),
    modelFailed: boolean("model_failed").notNull().default(false),
    progressAt: instant("progress_at").notNull().defaultNow(),
  },
  (t) => [
    check(
      "transcript_model_binding",
      sql`(
        (${t.status} in ('selecting', 'failed')
          and ${t.modelScope} is null and ${t.aiModelId} is null and ${t.modelId} is null
          and ${t.selectionKey} is null and not ${t.confirmedCost} and not ${t.allowPrivate}
          and ${t.personalPending} is null and ${t.personalCalls} = 0)
        or (${t.status} <> 'selecting'
          and ${t.modelScope} is not null and ${t.aiModelId} is not null and ${t.modelId} is not null)
      )`,
    ),
  ],
);

// Keep retired call IDs across retries so a late response can never claim
// a new authorization. The binding is a digest, never a session token.
export const transcriptPersonalGrants = internalSchema.table(
  "transcript_personal_grants",
  {
    callId: uuid("call_id").primaryKey(),
    rootId: text("root_id")
      .notNull()
      .references(() => transcriptPosts.rootId, { onDelete: "cascade" }),
    attempt: integer("attempt").notNull(),
    binding: text("binding").notNull(),
  },
  (t) => [index("transcript_personal_grants_root").on(t.rootId)],
);

// Short-lived model receipts. No prompt, audio or raw provider credentials.
export const transcriptBatches = internalSchema.table(
  "transcript_batches",
  {
    rootId: text("root_id")
      .notNull()
      .references(() => transcriptPosts.rootId, { onDelete: "cascade" }),
    promptHash: text("prompt_hash").notNull(),
    startTurn: integer("start_turn").notNull(),
    confirmed: boolean("confirmed").notNull().default(false),
    expiresAt: instant("expires_at").notNull(),
    sealedReply: text("sealed_reply").notNull(),
  },
  (t) => [
    primaryKey({
      name: "transcript_batches_pk",
      columns: [t.rootId, t.promptHash],
    }),
    index("transcript_batches_expiry").on(t.expiresAt),
    index("transcript_batches_position").on(t.rootId, t.startTurn),
  ],
);

export const transcriptTopics = internalSchema.table(
  "transcript_topics",
  {
    threadId: text("thread_id")
      .primaryKey()
      .references(() => threads.id, { onDelete: "cascade" }),
    rootId: text("root_id")
      .notNull()
      .references(() => transcriptPosts.rootId, { onDelete: "cascade" }),
    topic: integer("topic").notNull(),
  },
  (t) => [unique("transcript_topic_number").on(t.rootId, t.topic)],
);

// The native reply ID is also the immutable original span ID. Speaker IDs
// are local to this recording and never derived from names or account IDs.
export const transcriptTurns = internalSchema.table(
  "transcript_turns",
  {
    threadId: text("thread_id")
      .primaryKey()
      .references(() => threads.id, { onDelete: "cascade" }),
    rootId: text("root_id").notNull(),
    ordinal: integer("ordinal").notNull(),
    startMs: integer("start_ms").notNull(),
    endMs: integer("end_ms").notNull(),
    topic: integer("topic").notNull(),
    topicTitle: text("topic_title"),
    original: text("original").notNull(),
    originalSpeaker: text("original_speaker").notNull(),
    modelSpeaker: text("model_speaker").notNull(),
    uncertain: boolean("uncertain").notNull(),
    speakerId: text("speaker_id").notNull(),
    speakerNumber: integer("speaker_number").notNull(),
    speakerName: text("speaker_name").notNull(),
    memberId: text("member_id"),
  },
  (t) => [
    uniqueIndex("transcript_turn_order").on(t.rootId, t.ordinal),
    foreignKey({
      name: "transcript_turn_topic_fk",
      columns: [t.rootId, t.topic],
      foreignColumns: [transcriptTopics.rootId, transcriptTopics.topic],
    }).onDelete("cascade"),
  ],
);

type TranscriptIdentity = {
  id: string;
  name: string;
  memberId?: string;
  number: number;
};
export const transcriptCorrections = internalSchema.table(
  "transcript_corrections",
  {
    rootId: text("root_id")
      .notNull()
      .references(() => transcriptPosts.rootId, { onDelete: "cascade" }),
    revision: integer("revision").notNull(),
    actorId: text("actor_id").notNull(),
    threadId: text("thread_id").notNull(),
    scope: text("scope", { enum: ["speaker", "turn"] }).notNull(),
    previous: jsonb("previous").$type<TranscriptIdentity>().notNull(),
    replacement: jsonb("replacement").$type<TranscriptIdentity>().notNull(),
    createdAt: instant("created_at").notNull().defaultNow(),
  },
  (t) => [
    primaryKey({
      name: "transcript_corrections_pk",
      columns: [t.rootId, t.revision],
    }),
  ],
);
