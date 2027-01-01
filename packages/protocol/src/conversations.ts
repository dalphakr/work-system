import { z } from "zod";
import { cloudAgentAuthor } from "./cloud-agent-author.ts";
import { defineCommand } from "./command.ts";
import { dataChannelAddress, rowAnchor } from "./data-channels.ts";
import {
  dataOnlyPullInput,
  dataOnlyReviewInput,
  dataUploadReceipt,
} from "./data-pulls.ts";
import { fileAddress, fileAnchor } from "./file-comments.ts";
import { githubAuthor } from "./github-author.ts";
import {
  issue,
  issueFields,
  relativeFilePath,
  selectedFileMention,
} from "./projects.ts";
import { sessionRequestRef } from "./session-requests.ts";
import { sideManifest } from "./side-history.ts";
import { transcriptionPost, transcriptionSpeaker } from "./transcriptions.ts";

export {
  type CloudAgentAuthor,
  cloudAgentAuthor,
} from "./cloud-agent-author.ts";
export { type SelectedFileMention, selectedFileMention } from "./projects.ts";

const id = z.string().min(1).max(200);
const fileMentions = z.array(selectedFileMention).optional();
const body = z
  .string()
  .max(100_000)
  .refine((value) => value.trim().length > 0, "Write a message first.");
const name = z
  .string()
  .trim()
  .min(1)
  .max(80)
  .regex(/^[^#\r\n]+$/);
// A group DM's set name. Empty clears it and shows the participants instead (05 DM-15).
const groupName = z
  .string()
  .trim()
  .max(80)
  .regex(/^[^#\r\n]*$/);
const description = z.string().trim().max(250);
const folderPath = z
  .string()
  .max(2048)
  .refine(
    (value) =>
      !value.startsWith("/") &&
      !value.includes("\\") &&
      !value.split("/").some((part) => part === ".." || part === "."),
    "Use a repository-relative folder path.",
  );
const channelId = z.object({ channelId: id });
// The Agent name a post keeps, "{Prefix} {model alias}" (v0.1 04, rule 1-6).
// A prefix and an alias take up to 160 and 150 characters.
export const agentPostName = z.string().trim().min(1).max(320);
export const subChannelDisplay = z.enum(["events", "threads", "hidden"]);
const threadId = z.object({ threadId: id });
const ok = z.object({ ok: z.literal(true) });
/**
 * The latest public post a viewer can see in a DM (05 DM-23~DM-26). The
 * preview is plain text made for that viewer; the screen adds `You: ` when
 * `mine` is true.
 */
export const dmLatestPost = z.object({
  id,
  authorId: id.nullable(),
  authorName: z.string(),
  authorAgent: z.string().nullable(),
  authorCloudAgent: cloudAgentAuthor.nullish(),
  /** The viewer wrote it. Posts by the viewer's local Agent are not mine. */
  mine: z.boolean(),
  /** Posting time, the publish time for a published Private post (01 V-07). */
  postedAt: z.string(),
  preview: z.string(),
});
export type DmLatestPost = z.infer<typeof dmLatestPost>;
// A cloud Agent where people can call or see it (01 I-08, C-08).
export const channelCloudAgent = z.object({
  id,
  alias: z.string(),
  service: z.enum(["chatgpt_dot"]),
  status: z.enum(["pending", "connected", "disconnected"]),
});
export type ChannelCloudAgent = z.infer<typeof channelCloudAgent>;
export const conversationChannel = z.object({
  id,
  name: z.string(),
  /** The set name of a group DM, empty when the participants name it (05 DM-05). */
  groupName: z.string().optional(),
  description: z.string(),
  memberCount: z.number(),
  participants: z.array(
    z.object({
      id,
      name: z.string(),
      avatar: z.string().nullable(),
      active: z.boolean(),
    }),
  ),
  unreadNotifications: z.number().int(),
  canPost: z.boolean(),
  subChannelDisplay: subChannelDisplay.optional(),
  notificationLevel: z.enum(["all", "mentions", "muted"]),
  unreadCount: z.number(),
  type: z.enum([
    "workspace",
    "project",
    "file",
    "dm",
    "group_dm",
    "self",
    "table",
    "schema",
    "rdb",
    "metric_view",
  ]),
  projectId: id.nullable(),
  folderPath: z.string(),
  isDefault: z.boolean(),
  isMain: z.boolean().optional(),
  joined: z.boolean(),
  archived: z.boolean(),
  /** Recorded archive time, if known. Omitted for active channels. */
  archivedAt: z.iso.datetime().optional(),
  unread: z.boolean(),
  lastReadAt: z.string().nullable(),
  lastReadCreatedAt: z.string().nullable().optional(),
  lastReadId: id.nullable().optional(),
  lastReadExclusive: z.boolean().optional(),
  /** Only `dm.list` fills this; null when the viewer sees no public post. */
  latestPost: dmLatestPost.nullable().optional(),
});
export { githubAuthor as conversationGitHubAuthor };
export const threadLinkCounts = z.object({
  issues: z.number().int().nonnegative(),
  draftPullRequests: z.number().int().nonnegative(),
  openPullRequests: z.number().int().nonnegative(),
  mergedPullRequests: z.number().int().nonnegative(),
});
export type ThreadLinkCounts = z.infer<typeof threadLinkCounts>;
/** A GitHub team mention, `@{organization}/{slug}` (01 M-06). */
export const teamMention = z.object({
  organization: z.string(),
  slug: z.string(),
});
export type TeamMention = z.infer<typeof teamMention>;

/** A group DM's participant change. The actor is the row's `authorId` (05 DM-19). */
export const conversationActivity = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("added"),
    addedIds: z.array(id),
    history: z.enum(["conversation-so-far", "new-messages-only"]),
    // P-216: new activity uses the short sentence. Earlier clients still read history.
    sharedByDefault: z.literal(true).optional(),
  }),
  z.object({ type: z.literal("left") }),
]);
export type ConversationActivity = z.infer<typeof conversationActivity>;

/**
 * One person's reaction (01 T-31, T-32). A cloud Agent's reaction carries its
 * alias in agent and memberId names the member who connected it (P-249).
 */
export const threadReactor = z.object({
  memberId: id,
  agent: z.string().nullable(),
  cloudAgent: cloudAgentAuthor.nullable(),
  reactedAt: z.string(),
});
/**
 * Reactions grouped by emoji in the order the emoji first appeared (T-31).
 * people is most recent first; earlier servers omit it.
 */
export const threadReaction = z.object({
  emoji: z.string(),
  count: z.number().int(),
  mine: z.boolean(),
  people: z.array(threadReactor).optional(),
});
export type ThreadReaction = z.infer<typeof threadReaction>;
const attachmentStates = z
  .array(
    z.object({
      id,
      status: z.enum(["ready", "deleted", "unavailable"]),
    }),
  )
  .optional();

export const conversationThread = z.object({
  transcription: transcriptionPost.optional(),
  dataReviewDiscussion: z.literal(true).optional(),
  row_anchor: rowAnchor.optional(),
  row_deleted: z.boolean().optional(),
  // C-24: only on a public root shown in a parent's Show threads feed.
  // channelId is still the source. File names here are project-relative paths.
  subChannel: z
    .object({
      name: z.string(),
      type: z.enum(["project", "file", "schema", "table", "metric_view"]),
      canPost: z.boolean(),
    })
    .optional(),
  linkCounts: threadLinkCounts.optional(),
  file_mentions: fileMentions,
  teamMentions: z.array(teamMention).optional(),
  id,
  channelId: id,
  parentThreadId: id.nullable(),
  parentFirstLine: z.string().nullish(),
  parentLocationKind: z.enum(["thread", "pull-request"]).optional(),
  rootId: id,
  authorId: id.nullable(),
  githubAuthor: githubAuthor.nullish(),
  viaPlugin: z.string().nullish(),
  body: z.string(),
  attachmentStates,
  authorAgent: z.string().nullable(),
  authorCloudAgent: cloudAgentAuthor.nullish(),
  isFollowing: z.boolean(),
  isIssue: z.boolean().optional(),
  canCreateIssue: z.boolean().optional(),
  savedState: z.enum(["saved", "completed"]).nullable(),
  agentPostKind: z.enum(["thread", "prompt", "answer"]).nullable(),
  type: z.enum(["thread", "pr", "activity"]),
  activity: conversationActivity.nullish(),
  isPrivate: z.boolean(),
  sendToChannel: z.boolean(),
  createdAt: z.string(),
  publishedAt: z.string().nullable(),
  editedAt: z.string().nullable(),
  deletedAt: z.string().nullable(),
  source: z
    .object({
      transcription: transcriptionPost.optional(),
      id,
      channelId: id,
      body: z.string(),
      attachmentStates,
      authorId: id.nullable(),
      githubAuthor: githubAuthor.nullish(),
      location: z.string(),
      postedAt: z.string(),
      authorAgent: z.string().nullable(),
      authorCloudAgent: cloudAgentAuthor.nullish(),
    })
    .nullable(),
  shared: z.boolean(),
  sourceDeleted: z.boolean(),
  replyCount: z.number().int(),
  /** The latest distinct members, including owners of agent replies, for older clients. */
  replyAuthorIds: z.array(id).optional(),
  replyAuthors: z
    .array(
      z.object({
        speaker: transcriptionSpeaker.optional(),
        authorId: id.nullable(),
        githubAuthor: githubAuthor.nullable(),
        /** Only explicit local answers. Older servers can return a name for a member's tool post. */
        agentPostKind: z.literal("answer").optional(),
        authorAgent: z.string().nullable(),
        authorCloudAgent: cloudAgentAuthor.nullable(),
      }),
    )
    .optional(),
  shareCount: z.number().int(),
  reactions: z.array(threadReaction),
});
/** 05 SR-07, 8.14, 8.17: structured target for opening file/data comment locations directly. */
export const threadLocationTarget = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("file"), projectId: id, path: z.string() }),
  z.object({ kind: z.literal("rdb"), rdb: id, databaseSlug: z.string() }),
  z.object({
    kind: z.literal("schema"),
    rdb: id,
    databaseSlug: z.string(),
    schema: z.string(),
  }),
  z.object({
    kind: z.literal("table"),
    rdb: id,
    databaseSlug: z.string(),
    schema: z.string(),
    table: z.string(),
    exists: z.boolean().optional(),
  }),
  z.object({
    kind: z.literal("metric_view"),
    rdb: id,
    databaseSlug: z.string(),
    metricView: z.string(),
  }),
]);
export type ThreadLocationTarget = z.output<typeof threadLocationTarget>;

export const feedThread = conversationThread.extend({
  // A scoped feed can include direct-reply metadata without fetching the replies.
  lastReplyAt: z.string().nullable().optional(),
  unreadReplyCount: z.number().int().nonnegative().optional(),
  location: z.string(),
  locationTarget: threadLocationTarget.nullable().optional(),
  parentFirstLine: z.string().nullable(),
  parentBodyPending: z.literal(true).optional(),
  unread: z.boolean(),
  projectId: z.string().nullable(),
});
export type FeedThread = z.output<typeof feedThread>;
export type ConversationChannel = z.infer<typeof conversationChannel>;
export type ConversationThread = z.infer<typeof conversationThread>;

function command<N extends string, I extends z.ZodType, O extends z.ZodType>(
  suffix: N,
  description: string,
  input: I,
  output: O,
  agentReadable = false,
) {
  return defineCommand({
    name: suffix,
    description,
    input,
    output,
    agentReadable,
  });
}
// Narrow the query before paging. A client that does not display these rows
// needs the same filter on the list, its count and its continuation cursor.
const sharedPosts = {
  excludePrivateThreads: z.boolean().optional(),
};
const inboxFilter = {
  ...sharedPosts,
  excludeRunEvents: z.boolean().optional(),
};
const page = {
  ...sharedPosts,
  before: id.optional(),
  limit: z.number().int().min(1).max(100).default(50),
};
// A sub-channel's activity in a parent channel's feed (01 C-23). The channel
// name and the first line are read when shown.
export const channelEventItem = z.object({
  id,
  kind: z.enum(["thread_posted", "thread_active"]),
  threadId: id,
  sourceChannelId: id,
  sourceChannelName: z.string(),
  // thread_posted: the new thread's author. thread_active has none.
  authorId: id.nullable(),
  authorName: z.string().nullable(),
  authorAgent: z.string().nullable(),
  authorCloudAgent: cloudAgentAuthor.nullish(),
  // thread_active: the public replies gathered since the thread's last event.
  replyCount: z.number().int().positive().nullable(),
  firstLine: z.string(),
  postedAt: z.iso.datetime(),
});
export type ChannelEventItem = z.infer<typeof channelEventItem>;
const timeline = z.object({
  threads: z.array(conversationThread),
  nextBefore: id.nullable(),
  // Only around and after requests include this cursor.
  nextAfter: id.nullable().optional(),
});
const replyPage = threadId
  .extend({
    ...page,
    after: id.optional(),
    around: z.strictObject({ threadId: id }).optional(),
  })
  .refine(
    (value) =>
      [value.before, value.after, value.around].filter(Boolean).length <= 1,
    "Choose one of before, after, or around.",
  );
// 01 R-04, C-14: a channel timeline can open around an item or a time and
// page toward newer items from there. Only one position is allowed.
const channelPage = channelId
  .extend({
    row_anchor: rowAnchor.optional(),
    ...page,
    after: id.optional(),
    around: z
      .union([
        z.strictObject({ threadId: id }),
        // 01 C-23: a sub-channel event in this channel's feed.
        z.strictObject({ eventId: id }),
        z.strictObject({ at: z.iso.datetime({ offset: true }) }),
      ])
      .optional(),
    // Only "events" accepts event cursors. "threads" adds current public
    // child roots. Omitted and "hidden" both read the original channel alone.
    subChannels: subChannelDisplay.optional(),
  })
  .refine(
    (value) =>
      [value.before, value.after, value.around].filter(Boolean).length <= 1,
    "Choose one of before, after, or around.",
  );
const channelTimeline = timeline.extend({
  // Only for subChannels "events", oldest first like threads. nextBefore and
  // nextAfter then name the page's outermost thread or event.
  events: z.array(channelEventItem).optional(),
});
const emoji = z
  .string()
  .max(32)
  .regex(/(?:\p{Extended_Pictographic}|\p{Regional_Indicator}|\u20e3)/u);
const sendKey = z.object({ sendKey: z.enum(["enter", "mod_enter"]) });
const paging = {
  offset: z.number().int().min(0).default(0),
  limit: z.number().int().min(1).max(100).default(20),
};
const cursorTime = z
  .string()
  .max(64)
  .refine(
    (value) => Number.isFinite(Date.parse(value)),
    "Invalid cursor date.",
  );
const sentCursor = z.object({
  postedAt: cursorTime,
  id,
});
export type SentCursor = z.output<typeof sentCursor>;
const readFilter = z.enum(["all", "unread"]).default("all");
const reviewResult = z.enum(["approved", "changes_requested", "commented"]);
const pullActivity = z.enum([
  "opened",
  "draft_opened",
  "ready_for_review",
  "converted_to_draft",
  "pushed",
  "force_pushed",
  "data_updated",
  "review_requested",
  "review_request_removed",
  "files_merged",
  "merged",
  "closed",
  "reopened",
]);
export const notificationEvent = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("mention"),
    location: z.string(),
    team: teamMention.optional(),
    origin: z.literal("edit").optional(),
  }),
  z.object({ type: z.literal("dm"), location: z.string().optional() }),
  z.object({ type: z.literal("review_requested") }),
  z.object({ type: z.literal("pr_reviewed"), result: reviewResult }),
  z.object({ type: z.literal("reply"), pullRequestFor: z.string().optional() }),
  z.object({
    type: z.literal("thread_activity"),
    pullRequestFor: z.string().optional(),
  }),
  z.object({ type: z.literal("issue_assigned"), issueId: z.string() }),
  z.object({
    type: z.literal("issue_status_changed"),
    issueId: z.string(),
    status: z.string(),
  }),
  z.object({
    type: z.literal("pr_activity"),
    activity: pullActivity,
    commits: z.number().int().optional(),
    /** Whose review was requested or removed (05 Notifications 화면). */
    reviewer: z.string().optional(),
  }),
  z.object({ type: z.literal("channel_thread"), location: z.string() }),
  z.object({ type: z.literal("share"), location: z.string() }),
  z.object({
    type: z.literal("reaction"),
    emoji: z.string(),
    others: z.number().int().optional(),
  }),
  z.object({
    type: z.literal("agent_run"),
    state: z.enum(["completed", "waiting_approval", "waiting_input", "failed"]),
    runId: z.uuid().optional(),
    requestId: id.optional(),
    sessionRequest: sessionRequestRef.optional(),
  }),
]);
export type ConversationNotificationEvent = z.output<typeof notificationEvent>;
const note = z.object({
  event: notificationEvent.nullable(),
  /** Activity row ID for pr_activity notifications to scroll to in the PR view (05 알림 열기). */
  activityId: id.nullish(),
  location: z.string(),
  channelType: conversationChannel.shape.type,
  actor: z.object({
    id: id.nullable(),
    name: z.string(),
    avatar: z.string().nullable(),
    agent: z.string().nullable(),
    github: githubAuthor.nullish(),
    // The actor is a cloud Agent writing with its own credential (01 T-07):
    // agent holds its alias and name the member who connected it.
    cloudAgent: cloudAgentAuthor.nullish(),
  }),
  excerpt: z.string(),
  issue: z
    .object({
      id,
      identifier: z.string(),
      title: z.string(),
      status: z.string(),
      // 05 P-191: the stage of the Issue's pull request, if it has one.
      pullRequest: z.enum(["draft", "open", "merged"]).optional(),
    })
    .nullable(),
  // 05 P-207: an Agent run outside an Issue thread names its thread by the
  // plain first line of the original post.
  threadFirstLine: z.string().optional(),
  pull: z.object({ id, title: z.string(), state: z.string() }).nullable(),
  id,
  type: z.string(),
  actorId: id.nullable(),
  detail: z.string(),
  thread: conversationThread,
  createdAt: z.string(),
  read: z.boolean(),
});
export type ConversationNotification = z.output<typeof note>;
const prefs = z.object({
  sendKey: z.enum(["enter", "mod_enter"]),
  banner: z.enum(["all", "mentions_replies_dms", "off"]),
});
export const attachmentChunkBytes = 96 * 1024;
export const maxAttachmentBytes = 100 * 1024 * 1024;
const attachmentId = z.object({ id: z.uuid() });
const metadata = attachmentId.extend({
  name: z.string(),
  size: z.number().int(),
  preview: z
    .enum(["image/png", "image/jpeg", "image/gif", "image/webp"])
    .nullable(),
  ready: z.boolean(),
});
export const conversationCommands = {
  setSubChannelDisplay: command(
    "channel.setSubChannelDisplay",
    "Change your display of child channel activity",
    channelId.extend({ mode: subChannelDisplay }),
    z.object({ mode: subChannelDisplay }),
  ),
  upload: command(
    "attachment.upload",
    "Upload an attachment in ordered chunks",
    attachmentId.extend({
      name: z
        .string()
        .min(1)
        .max(255)
        .refine(
          (n) =>
            !/[/\\]/.test(n) &&
            !Array.from(n).some((ch) => ch.charCodeAt(0) < 32),
        ),
      size: z.number().int().min(0).max(maxAttachmentBytes),
      offset: z.number().int().nonnegative().max(maxAttachmentBytes),
      data: z.string().max(Math.ceil(attachmentChunkBytes / 3) * 4),
      expectedMemberId: id.optional(),
      expectedWorkspaceId: id.optional(),
    }),
    attachmentId.extend({ received: z.number().int(), ready: z.boolean() }),
    true,
  ),
  attachment: command(
    "attachment.get",
    "Read an attachment's metadata",
    attachmentId,
    metadata,
    true,
  ),
  attachmentOrigin: command(
    "attachment.getOrigin",
    "Find a readable post containing this attachment",
    attachmentId.extend({ fromPostId: id.optional() }),
    threadId,
  ),
  download: command(
    "attachment.read",
    "Read an authorized chunk of the original",
    attachmentId.extend({ offset: z.number().int().nonnegative() }),
    z.object({ data: z.string() }),
    true,
  ),
  getSendKey: command(
    "preference.getSendKey",
    "Get your composer send shortcut",
    z.object({}),
    sendKey,
  ),
  setSendKey: command(
    "preference.setSendKey",
    "Set your composer send shortcut",
    sendKey,
    sendKey,
  ),
  listFiles: command(
    "thread.listFiles",
    "List files mentioned in the accessible branch",
    threadId.extend(sharedPosts),
    z.object({
      files: z.array(
        z.object({
          projectId: id,
          project: z.string(),
          path: relativeFilePath,
          mentionCount: z.number().int(),
        }),
      ),
    }),
    true,
  ),
  fileMentions: command(
    "file.listMentions",
    "List visible posts that directly mention a file",
    z.object({ projectId: id, path: relativeFilePath, ...sharedPosts }),
    z.object({ threads: z.array(conversationThread) }),
    true,
  ),
  followed: command(
    "thread.listFollowed",
    "List followed branches",
    z.object({ ...paging, ...inboxFilter, filter: readFilter }),
    z.array(feedThread),
    true,
  ),
  sent: command(
    "thread.listSent",
    "List posts you sent",
    z.object({
      ...paging,
      ...inboxFilter,
      before: sentCursor.optional(),
      privateOnly: z.boolean().optional(),
      channelId: id.optional(),
    }),
    z.array(feedThread),
    true,
  ),
  sentChannels: command(
    "thread.listSentChannels",
    "List readable channels with posts you sent",
    z.object(sharedPosts),
    z.array(z.object({ id, name: z.string() })),
    true,
  ),
  follow: command("thread.follow", "Follow this branch", threadId, ok),
  unfollow: command("thread.unfollow", "Unfollow this branch", threadId, ok),
  later: command(
    "later.list",
    "List saved posts",
    z.object({
      ...paging,
      ...inboxFilter,
      state: z.enum(["saved", "completed"]).default("saved"),
    }),
    z.array(feedThread),
    true,
  ),
  savedCount: command(
    "later.savedCount",
    "Count your accessible saved posts",
    z.object(sharedPosts),
    z.object({ count: z.number().int() }),
    true,
  ),
  save: command("later.save", "Save for later", threadId, ok),
  complete: command(
    "later.setCompleted",
    "Change saved post status",
    threadId.extend({ completed: z.boolean() }),
    ok,
  ),
  unsave: command("later.remove", "Remove from Later", threadId, ok),
  getNotice: command(
    "notification.get",
    "Read one of your accessible notifications",
    z.object({ id, excludeRunEvents: z.boolean().optional() }),
    note,
    true,
  ),
  deliveredUnread: command(
    "notification.deliveredUnread",
    "Check which system notifications remain readable and unread on this device",
    z.strictObject({
      ids: z.array(z.uuid()).min(1).max(100),
      excludeRunEvents: z.boolean().optional(),
    }),
    z.object({ ids: z.array(z.uuid()) }),
  ),
  notifications: command(
    "notification.list",
    "List your notifications",
    z.object({
      ...paging,
      ...inboxFilter,
      limit: z.number().int().min(1).max(100).default(50),
      before: z
        .object({
          at: cursorTime,
          id,
        })
        .optional(),
      filter: readFilter,
    }),
    z.array(note),
    true,
  ),
  readNotes: command(
    "notification.markRead",
    "Mark selected notifications as read",
    z.object({ ids: z.array(id).max(200) }),
    ok,
  ),
  unreadNotes: command(
    "notification.markUnread",
    "Mark selected notifications as unread",
    z.object({ ids: z.array(id).max(200) }),
    ok,
  ),
  readAll: command(
    "notification.markAllRead",
    "Mark all notifications and channels as read",
    z.object({}),
    ok,
  ),
  readThread: command(
    "thread.markRead",
    "Mark a thread read through its last visible direct reply",
    threadId.extend({
      ...inboxFilter,
      lastVisibleReplyId: id.nullable().optional(),
      detailNoticeKeys: z.array(z.string().regex(/^[0-9a-f]{32}$/)).optional(),
    }),
    ok,
  ),
  preferences: command(
    "preference.getConversation",
    "Read your conversation preferences",
    z.object({}),
    prefs,
    true,
  ),
  setBanner: command(
    "preference.setNotificationBanner",
    "Change notification banners",
    prefs.pick({ banner: true }),
    ok,
  ),
  setLevel: command(
    "channel.setNotificationLevel",
    "Change your channel notification level",
    channelId.extend({ level: z.enum(["all", "mentions", "muted"]) }),
    ok,
  ),
  summary: command(
    "unread.getSummary",
    "Get unread counts",
    z.object(inboxFilter),
    z.object({
      channels: z.array(z.object({ channelId: id, count: z.number() })),
      unreadChannelIds: z.array(id),
      unreadThreadIds: z.array(id),
      notifications: z.number(),
      threads: z.number(),
      home: z.number(),
      dm: z.number(),
      dock: z.number(),
    }),
  ),
  createChannel: command(
    "channel.create",
    "Create and join a workspace or project channel",
    z.object({
      name,
      description: z.string().trim().max(250).default(""),
      projectId: id.optional(),
      folderPath: folderPath.default(""),
    }),
    conversationChannel,
  ),
  listChannels: command(
    "channel.list",
    "List accessible channels",
    z.object({
      joinedOnly: z.boolean().default(false),
      archived: z.boolean().default(false),
    }),
    z.array(conversationChannel),
    true,
  ),
  getChannel: command(
    "channel.get",
    "Read a channel",
    channelId,
    conversationChannel.extend({
      projectFamily: z
        .object({
          parents: z.array(z.object({ id, name: z.string() })),
          children: z.array(z.object({ id, name: z.string() })),
        })
        .optional(),
      tableTarget: z
        .object({
          rdb: id,
          schema: z.string(),
          table: z.string(),
          rdbDisplayName: z.string(),
          exists: z.boolean(),
        })
        .optional(),
      dataTarget: z
        .object({
          rdb: id,
          rdbDisplayName: z.string(),
        })
        .optional(),
      creatorId: id,
      createdAt: z.string(),
      /**
       * The viewer is a channel manager (01 C-09), or a group DM participant
       * (05 DM-15). It stays true on an archived channel, which only managers
       * unarchive, and is false in an archived project.
       */
      canManage: z.boolean().optional(),
    }),
    true,
  ),
  joinChannel: command(
    "channel.join",
    "Join a visible channel",
    channelId,
    conversationChannel,
  ),
  leaveChannel: command("channel.leave", "Leave a channel", channelId, ok),
  updateChannel: command(
    "channel.update",
    "Change a channel's or group conversation's name or description",
    channelId.extend({
      name: groupName.optional(),
      description: description.optional(),
    }),
    conversationChannel,
  ),
  addMembers: command(
    "channel.addMembers",
    "Add people to a channel or group conversation",
    channelId.extend({
      memberIds: z.array(id).min(1),
      // Earlier clients send their history choice; all additions now share public history.
      share_history: z.boolean().optional(),
    }),
    conversationChannel,
  ),
  // The people in a channel by name (01 C-08, the members Dialog).
  listMembers: command(
    "channel.listMembers",
    "List a channel's participants by name",
    channelId,
    z.array(
      z.object({
        id,
        name: z.string(),
        email: z.string(),
        avatar: z.string().nullable(),
        active: z.boolean(),
      }),
    ),
    true,
  ),
  // The cloud Agents that joined a public channel when mentioned there. The
  // channel's member count stays the number of people.
  listAgents: command(
    "channel.listAgents",
    "List the cloud Agents in a channel",
    channelId,
    z.array(channelCloudAgent),
  ),
  // Channel managers archive and restore a workspace or project channel
  // (01 C-10, D-34). Archiving an archived channel, or restoring one that isn't,
  // changes nothing.
  archiveChannel: command(
    "channel.archive",
    "Archive a channel",
    channelId,
    conversationChannel,
  ),
  unarchiveChannel: command(
    "channel.unarchive",
    "Restore an archived channel",
    channelId,
    conversationChannel,
  ),
  // Channel managers move a project channel to another folder of its project
  // (01 C-27).
  moveChannel: command(
    "channel.move",
    "Move a project channel to another folder",
    channelId.extend({ folderPath }),
    conversationChannel,
  ),
  // The project's owners and admins make a channel its folder's main channel
  // (01 C-26).
  setMainChannel: command(
    "channel.setMain",
    "Make a project channel its folder's main channel",
    channelId,
    conversationChannel,
  ),
  createThread: command(
    "thread.create",
    "Post a thread or nested reply",
    z
      .object({
        channelId: id.optional(),
        data_channel: dataChannelAddress.optional(),
        row_anchor: rowAnchor.optional(),
        file: fileAddress.optional(),
        fileAnchor: fileAnchor.optional(),
        file_mentions: fileMentions,
        pull_request: dataOnlyPullInput.optional(),
        review: dataOnlyReviewInput.optional(),
        // A post in a project channel that is designated as an Issue as it is
        // created (03, 04 9-4).
        issue: issueFields.partial().strict().optional(),
        parentThreadId: id.optional(),
        body,
        id: z.uuid().optional(),
        expectedMemberId: id.optional(),
        expectedWorkspaceId: id.optional(),
        visibility: z.enum(["public", "private"]).default("public"),
        sendToChannel: z.boolean().default(false),
      })
      .refine(
        (value) =>
          value.channelId || value.parentThreadId || value.data_channel,
        "Choose a channel or a parent thread.",
      ),
    conversationThread.extend({
      dataUpload: dataUploadReceipt.optional(),
      issue: issue.optional(),
    }),
  ),
  listThreads: command(
    "thread.listInChannel",
    "Read a channel timeline",
    channelPage,
    channelTimeline,
    true,
  ),
  replyToAgentMention: command(
    "thread.replyToAgentMention",
    "Reply to the original discussion of an authenticated Agent mention",
    // parentThreadId picks one of the mention's reply targets. It defaults to
    // the mentioning post.
    z.strictObject({
      requestId: z.uuid(),
      body,
      parentThreadId: z.string().optional(),
    }),
    conversationThread,
  ),
  listReplies: command(
    "thread.listReplies",
    "Read direct replies",
    replyPage,
    timeline,
    true,
  ),
  getThread: command(
    "thread.get",
    "Read a thread and its ancestors",
    threadId.extend({
      ...inboxFilter,
      includePublicationRevision: z.literal(true).optional(),
    }),
    z.object({
      thread: conversationThread,
      ancestors: z.array(conversationThread),
      privateReplyCount: z.number().int().nonnegative().default(0),
      publicationRevision: z
        .object({
          thread_only: z.hash("sha256"),
          with_replies: z.hash("sha256"),
        })
        .optional(),
      visiblePrivateDirectReplies: z.int().nonnegative().optional(),
      inlineReviewDiscussion: z.boolean().optional(),
      firstUnreadReplyId: id.nullable().optional(),
      standaloneDataPull: z.literal(true).optional(),
      detailNoticeKeys: z.array(z.string()).optional(),
    }),
    true,
  ),
  editThread: command(
    "thread.update",
    "Edit your message",
    threadId.extend({
      body,
      file_mentions: fileMentions,
      expectedPost: z
        .strictObject({ isPrivate: z.boolean(), body: z.string().max(100_000) })
        .optional(),
    }),
    conversationThread,
  ),
  deleteThread: command("thread.delete", "Delete your message", threadId, ok),
  listAgentRoots: command(
    "thread.listAgentRoots",
    "List your accessible Agent threads for this device",
    z.object({}),
    z.object({
      threads: z.array(
        z.object({
          id,
          channelId: id,
          projectId: id.nullable(),
          body: z.string(),
          createdAt: z.string(),
        }),
      ),
    }),
    true,
  ),
  syncPrivate: command(
    "thread.syncPrivate",
    "Synchronize a local private Agent post",
    z
      .object({
        id: z.uuid(),
        channelId: id,
        aiThreadId: id.optional(),
        parentThreadId: id.optional(),
        body: z.string().max(100_000),
        revision: z.number().int().positive().max(2147483647),
        kind: z.enum(["thread", "prompt", "answer"]),
        fillEmptyBody: z.literal(true).optional(),
        pluginMessageRequestId: z.uuid().optional(),
        pluginMessageTurn: z
          .strictObject({ runId: z.uuid(), answerId: z.uuid() })
          .optional(),
        createdAt: z.iso.datetime({ offset: true }).optional(),
        /** When the device wrote this text, so a later member edit wins (04 13-8). */
        changedAt: z.iso.datetime({ offset: true }).optional(),
        agentName: agentPostName.optional(),
        side: sideManifest.optional(),
        expectedMemberId: id.optional(),
        expectedWorkspaceId: id.optional(),
      })
      .strict(),
    z.object({ id, revision: z.number().int(), body: z.string().optional() }),
  ),
  publishThread: command(
    "thread.publish",
    "Publish a private thread",
    threadId.extend({
      expectedPublicationRevision: z.hash("sha256").optional(),
      expectedHeadSha: z
        .string()
        .regex(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/)
        .optional(),
      draft: z.boolean().optional(),
      expectedPaths: z.array(relativeFilePath).optional(),
      publicationId: z.hash("sha256").optional(),
      request_id: z.uuidv7().optional(),
      issueId: z.uuid().optional(),
      expectedMemberId: id.optional(),
      expectedWorkspaceId: id.optional(),
      data_changes: dataOnlyPullInput.shape.data_changes.optional(),
      recordingProofs: dataOnlyPullInput.shape.recordingProofs,
      // 04 11-1, 11-3: Include work logs defaults to on when omitted.
      includeWorkLogs: z.boolean().default(true),
      scope: z.enum(["thread_only", "with_replies"]).default("thread_only"),
    }),
    conversationThread.extend({ dataUpload: dataUploadReceipt.optional() }),
  ),
  addReaction: command(
    "reaction.add",
    "Add your reaction",
    threadId.extend({ emoji }),
    conversationThread,
  ),
  removeReaction: command(
    "reaction.remove",
    "Remove your reaction",
    threadId.extend({ emoji }),
    conversationThread,
  ),
  listReactions: command(
    "reaction.list",
    "List who reacted to a thread with each emoji",
    threadId,
    z.array(threadReaction.pick({ emoji: true, count: true, people: true })),
  ),
  listDirect: command(
    "dm.list",
    "List your open direct messages, or your group conversations with exactly these other people",
    z.object({ memberIds: z.array(id).min(1).optional() }),
    z.array(conversationChannel),
    true,
  ),
  openDirect: command(
    "dm.open",
    "Open a direct message with a person, or reopen a direct conversation by its ID",
    // 05 DM-07: a closed group DM from Existing conversations reopens by ID.
    z
      .object({ memberId: id.optional(), channelId: id.optional() })
      .refine(
        (input) =>
          (input.memberId === undefined) !== (input.channelId === undefined),
        "Choose a person or a conversation.",
      ),
    conversationChannel,
    true,
  ),
  createGroup: command(
    "dm.createGroup",
    "Open a group conversation",
    z.object({
      channelId: id.optional(),
      memberIds: z.array(id).min(2),
      name: groupName.default(""),
      description: description.default(""),
    }),
    conversationChannel,
  ),
  closeDirect: command(
    "dm.close",
    "Close this conversation in your sidebar",
    channelId,
    ok,
  ),
  shareTargets: command(
    "thread.shareTargets",
    "List permitted sharing destinations",
    threadId,
    z.object({
      rdbs: z
        .array(
          z.object({
            id,
            display_name: z.string(),
            has_viewers_without_access: z.boolean(),
          }),
        )
        .default([]),
      channels: z.array(
        conversationChannel.extend({
          has_viewers_without_access: z.boolean().optional(),
        }),
      ),
      people: z.array(z.object({ id, name: z.string() })),
    }),
    true,
  ),
  mentionable: command(
    "channel.mentionable",
    "Find active people who can read this conversation",
    channelId.extend({ threadId: id.optional() }),
    z.array(z.object({ id, name: z.string(), email: z.email() })),
    true,
  ),
  // Cloud Agents a member can mention here (01 I-08). Empty in DMs, Private
  // threads, private projects and data channels. Pending Agents are listed so
  // the menu can show why they can't be chosen yet. Disconnected Agents are
  // left out (P-249). With withBlocked, a DM, a Private thread or a private
  // project lists the workspace's connected Agents with `blocked` set to the
  // reason, so the menu can tell why none can be chosen.
  // In a member's own chat without an Agent of theirs, "self-others" lists
  // other members' connected ones.
  mentionableAgents: command(
    "channel.mentionableAgents",
    "Find cloud Agents that can be mentioned in this conversation",
    channelId.extend({
      threadId: id.optional(),
      withBlocked: z.boolean().optional(),
    }),
    z.array(
      channelCloudAgent.extend({
        blocked: z
          .enum(["dm", "private-post", "private-project", "self-others"])
          .optional(),
      }),
    ),
  ),
  shareThread: command(
    "thread.share",
    "Share a reference into another channel",
    threadId
      .extend({
        shareId: z.uuid().optional(),
        issue: issueFields.partial().strict().optional(),
        channelId: id.optional(),
        memberId: id.optional(),
        file: fileAddress.optional(),
        data_channel: dataChannelAddress.optional(),
        body: z.string().max(100_000).default(""),
      })
      .refine(
        (v) =>
          [v.channelId, v.memberId, v.file, v.data_channel].filter(Boolean)
            .length === 1,
        "Choose one destination.",
      ),
    conversationThread.extend({ issue: issue.optional() }),
  ),
  listShares: command(
    "thread.listShares",
    "Read accessible shares",
    threadId.extend(sharedPosts),
    z.array(conversationThread),
    true,
  ),
  markRead: command(
    "channel.markRead",
    "Update your channel read position",
    channelId.extend({
      threadId: id.optional(),
      unread: z.boolean().default(false),
    }),
    ok,
  ),
};

// A dedicated upload name prevents older thread.create parsers from posting the
// body as an ordinary reply when they do not recognize the PR input.
export const createDeviceDataPull = command(
  "pullRequest.createData",
  "Create a public data pull from this device",
  conversationCommands.createThread.input.refine(
    (input) => !!input.pull_request && !input.review,
  ),
  conversationCommands.createThread.output,
);
