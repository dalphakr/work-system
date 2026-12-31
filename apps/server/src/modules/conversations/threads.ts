import { createHash } from "node:crypto";
import {
  channelMembers,
  channelReads,
  notifications,
  threadReactions,
  threads,
  transcriptPosts,
  transcriptTopics,
} from "@work-system/db/schema/conversations";
import { dataOnlyPulls } from "@work-system/db/schema/data-pulls";
import {
  inlineComments,
  projectIssues,
  projectPulls,
} from "@work-system/db/schema/projects";
import {
  type ChannelEventItem,
  conversationCommands as c,
  type SelectedFileMention,
} from "@work-system/protocol/conversations";
import type { RowAnchor } from "@work-system/protocol/data-channels";
import type {
  FileAddress,
  FileAnchor,
} from "@work-system/protocol/file-comments";
import {
  and,
  asc,
  count,
  desc,
  eq,
  gt,
  inArray,
  isNotNull,
  isNull,
  ne,
  or,
  sql,
} from "drizzle-orm";
import type { z } from "zod";
import { delegatedRead } from "../../delegated-posts.ts";
import { postedAt } from "../../post-times.ts";
import {
  type CommandContext,
  CommandError,
  type Registry,
} from "../../registry.ts";
import { indexThreadBody } from "../../thread-body-parts.ts";
import { actingAgentName } from "../agent-runs/acting-agent.ts";
import { confirmedReplyPairs } from "../agent-runs/reply-pairs.ts";
import { bindPluginWidgetResults } from "../plugins/widget-results.ts";
import { removeDeletedIssueThread } from "../projects/issues.ts";
import {
  postTableComment,
  resolveAnchorFilter,
} from "../structured-data/table-comments.ts";
import {
  denied,
  emitThread,
  findThread,
  hasVisibleContent,
  missing,
  readThread,
  requireChannel,
  requireJoinedChannel,
  requireThread,
  shareDestination,
  sharedBranch,
  type Thread,
  visibleChannel,
  visiblePost,
} from "./access.ts";
import { notify, onPost, reactionNotice } from "./activity.ts";
import { bindAttachments } from "./attachments.ts";
import {
  channelEventKey,
  channelEventPage,
  compareFeedKeys,
  type FeedKey,
} from "./channel-events.ts";
import { childFeedChannels, publicChildRoot } from "./child-feed.ts";
import {
  actingCloudAgent,
  authenticatedCloudAgent,
  requireCloudAgentChannel,
  requireCloudAgentRead,
} from "./cloud-agent-access.ts";
import { openDirect, reopenDirect } from "./direct.ts";
import { saveFileMentions } from "./file-mention-records.ts";
import { replyParents } from "./parent-lines.ts";
import { notifyReview } from "./pull-notifications.ts";
import { threadReactionGroups } from "./reactions.ts";
import { usesSeparateChannelReads } from "./read-cursor.ts";
import { detailNoticeKeys } from "./reply-reads.ts";
import { deleteThreadContent } from "./thread-deletion.ts";
import {
  type TimelinePosition,
  type TimelineSide,
  timelineWindow,
} from "./timeline-window.ts";
import { isTranscriptPost } from "./transcript-views.ts";
import { firstUnreadReplyId } from "./unread.ts";
import { threadView, threadViews } from "./views.ts";

export function invalid(message: string): never {
  throw new CommandError("invalid_input", message);
}

async function requireNotActiveRunPost(ctx: CommandContext, post: Thread) {
  if (!post.isPrivate) return;
  // 04 4-11, 01 T-23: prompt and Agent replies of an active or queued run
  // cannot be edited or deleted until the run finishes.
  if (post.agentPostKind !== "answer" && post.agentPostKind !== "prompt")
    return;
  const { agentRuns, queuedPrompts } = await import(
    "@work-system/db/schema/agent-runs"
  );
  const activeStates = [
    "queued",
    "running",
    "waiting_approval",
    "waiting_input",
  ] as const;
  if (post.agentPostKind === "answer") {
    const [active] = await ctx.db
      .select({ id: agentRuns.id })
      .from(agentRuns)
      .where(
        and(
          eq(agentRuns.answerId, post.id),
          eq(agentRuns.retired, false),
          inArray(agentRuns.state, activeStates),
        ),
      )
      .limit(1);
    if (active)
      throw new CommandError("conflict", "Wait for the agent to finish.", 409);
  } else {
    const [queued] = await ctx.db
      .select({ id: agentRuns.id })
      .from(queuedPrompts)
      .innerJoin(agentRuns, eq(agentRuns.id, queuedPrompts.runId))
      .where(
        and(
          eq(queuedPrompts.promptId, post.id),
          eq(agentRuns.retired, false),
          inArray(agentRuns.state, activeStates),
        ),
      )
      .limit(1);
    if (queued)
      throw new CommandError("conflict", "Wait for the agent to finish.", 409);
    if (post.parentThreadId) {
      const [paired] = await ctx.db
        .select({ id: agentRuns.id })
        .from(threads)
        .innerJoin(agentRuns, eq(agentRuns.answerId, threads.id))
        .where(
          and(
            eq(threads.parentThreadId, post.parentThreadId),
            eq(threads.agentPostKind, "answer"),
            eq(threads.createdAt, post.createdAt),
            post.authorId ? eq(threads.authorId, post.authorId) : undefined,
            isNull(threads.deletedAt),
            eq(agentRuns.retired, false),
            inArray(agentRuns.state, activeStates),
          ),
        )
        .limit(1);
      if (paired)
        throw new CommandError(
          "conflict",
          "Wait for the agent to finish.",
          409,
        );
    }
  }
}

export async function requireEditablePost(ctx: CommandContext, post: Thread) {
  if (!post.isPrivate) return;
  const { assertPrivateReviewEditableViaThread } = await import(
    "../projects/private-reviews.ts"
  );
  await assertPrivateReviewEditableViaThread(ctx, post.id);
}

export { postedAt };
export type PublishReviewReply = (
  ctx: CommandContext,
  reply: { id: string; parentThreadId: string; body: string },
) => Promise<string | undefined>;

export interface PostInput {
  file?: FileAddress;
  fileAnchor?: FileAnchor;
  file_mentions?: SelectedFileMention[];
  id?: string;
  channelId?: string;
  parentThreadId?: string;
  expectedMemberId?: string;
  expectedWorkspaceId?: string;
  body: string;
  isPrivate?: boolean;
  sendToChannel?: boolean;
  sourceThreadId?: string;
  dataReviewRdbId?: string;
  dedupEventThreads?: string[];
  requireNew?: true;
  onCreated?: (post: Thread) => Promise<void>;
  type?: Thread["type"];
  authorAgent?: string;
  agentPostKind?: Thread["agentPostKind"];
  syncRevision?: number;
  createdAt?: string;
  publishReviewReply?: PublishReviewReply;
}

export async function postThread(
  ctx: CommandContext,
  input: PostInput,
  projectWrite: true | "data-only" = true,
) {
  if (
    (input.expectedMemberId && input.expectedMemberId !== ctx.actor.memberId) ||
    (input.expectedWorkspaceId &&
      input.expectedWorkspaceId !== ctx.actor.workspaceId)
  )
    denied("Sign in with the account that wrote this message.");
  if (input.parentThreadId && !input.isPrivate && input.publishReviewReply) {
    const { lockInlineReviewPull } = await import(
      "../projects/inline-reply.ts"
    );
    await lockInlineReviewPull(ctx, input.parentThreadId, input.channelId);
  }
  const parent = input.parentThreadId
    ? await requireThread(
        ctx,
        input.parentThreadId,
        projectWrite === "data-only" ? "data-only" : "write",
      )
    : null;
  const channelId =
    input.channelId ?? parent?.channelId ?? invalid("Choose a channel.");
  if (parent && parent.channelId !== channelId) missing();
  const channel = await requireChannel(ctx, channelId, projectWrite);
  if (parent?.isPrivate && !input.isPrivate)
    invalid("Make the parent thread public first.");
  if (input.sendToChannel && (!parent || input.isPrivate))
    invalid("Only public replies can be sent to the channel.");
  if (input.sendToChannel && parent?.dataReviewRdbId)
    invalid("Data review replies stay in the discussion.");
  const id = input.id ?? crypto.randomUUID();
  const now = new Date().toISOString();
  // A post an Agent writes with its run's credential keeps the run's Agent
  // name (04 1-6, thread.create in 04's command table). Prompts and answers
  // name their author themselves.
  const authorAgent =
    input.authorAgent ??
    (ctx.actor.runId && !input.agentPostKind
      ? await actingAgentName(ctx)
      : null) ??
    undefined;
  const authorCloudAgentId = await authenticatedCloudAgent(ctx);
  const [row] = await ctx.db
    .insert(threads)
    .values({
      id,
      channelId,
      parentThreadId: parent?.id,
      rootId: parent?.rootId ?? id,
      path: parent ? [...parent.path, parent.id] : [],
      authorId: ctx.actor.memberId,
      body: input.body,
      type: input.type,
      authorAgent,
      authorCloudAgentId,
      agentPostKind: input.agentPostKind,
      syncRevision: input.syncRevision,
      isPrivate: input.isPrivate ?? false,
      sendToChannel: input.sendToChannel ?? false,
      sourceThreadId: input.sourceThreadId,
      dataReviewRdbId: input.dataReviewRdbId,
      createdAt: input.createdAt ?? now,
      publishedAt: input.isPrivate ? null : now,
    })
    .onConflictDoNothing()
    .returning();
  if (!row) {
    if (input.requireNew)
      throw new CommandError("conflict", "Message ID is unavailable.", 409);
    const previous = await findThread(ctx, id);
    if (
      !previous ||
      previous.authorId !== ctx.actor.memberId ||
      previous.authorCloudAgentId !== (authorCloudAgentId ?? null) ||
      previous.channelId !== channelId ||
      previous.parentThreadId !== (parent?.id ?? null) ||
      previous.agentPostKind !== (input.agentPostKind ?? null) ||
      previous.body !== input.body ||
      previous.sourceThreadId !== (input.sourceThreadId ?? null) ||
      previous.dataReviewRdbId !==
        (input.dataReviewRdbId ?? parent?.dataReviewRdbId ?? null) ||
      previous.deletedAt ||
      (await isTranscriptPost(ctx, id)) ||
      previous.isPrivate !== !!input.isPrivate ||
      !!input.sendToChannel !== previous.sendToChannel
    ) {
      throw new CommandError("conflict", "Message ID is unavailable.", 409);
    }
    await saveFileMentions(
      ctx,
      id,
      channel.projectId,
      input.body,
      input.file_mentions,
      undefined,
      true,
    );
    return previous;
  }
  await saveFileMentions(
    ctx,
    id,
    channel.projectId,
    row.body,
    input.file_mentions,
  );
  if (!row.isPrivate) await reopenDirect(ctx, row);
  await bindAttachments(ctx, row);
  await bindPluginWidgetResults(ctx, row);
  // The uncommitted insert reserves this UUID and stays invisible during delivery.
  if (
    channel.projectId &&
    row.parentThreadId &&
    !row.isPrivate &&
    !row.dataReviewRdbId
  )
    await input.publishReviewReply?.(ctx, {
      id: row.id,
      parentThreadId: row.parentThreadId,
      body: row.body,
    });
  await onPost(ctx, row, "created", undefined, input.dedupEventThreads);
  await emitThread(ctx, row, "thread.created");
  await input.onCreated?.(row);
  return row;
}

function swappedReplyIds(ctx: CommandContext, parentId: string) {
  const pairs = confirmedReplyPairs(ctx, parentId);
  // Exchange the two occupied positions. Unrelated replies retain their original keys.
  return ctx.db.$with("swapped_reply_ids").as(
    ctx.db
      .select({
        postId: sql<string>`slot.post_id`.as("post_id"),
        orderId: sql<string>`slot.order_id`.as("order_id"),
      })
      .from(pairs)
      .crossJoin(
        sql`lateral (values
          (${pairs.promptId}, ${pairs.answerId}),
          (${pairs.answerId}, ${pairs.promptId})
        ) as slot(post_id, order_id)`,
      )
      .where(gt(pairs.promptId, pairs.answerId)),
  );
}

type FeedRow =
  | { id: string; key: FeedKey; thread: Thread; event?: undefined }
  | { id: string; key: FeedKey; event: ChannelEventItem; thread?: undefined };

const threadKey = (thread: Thread): FeedKey => ({
  time: thread.publishedAt ?? thread.createdAt,
  created: thread.createdAt,
  id: thread.id,
});

async function listPage(
  ctx: CommandContext,
  channelId: string,
  parentId: string | null,
  position: TimelinePosition<
    string,
    { threadId: string } | { eventId: string } | { at: string }
  > & { excludePrivateThreads?: boolean },
  limit: number,
  // 01 C-23: mixes the channel's sub-channel events into the page.
  withEvents = false,
  children?: ReturnType<typeof childFeedChannels>,
  anchor?: RowAnchor,
) {
  const around = position.around;
  const cursorId =
    position.before ??
    position.after ??
    (around && "threadId" in around ? around.threadId : undefined);
  const at = around && "at" in around ? around.at : null;
  // A thread anchor is never an event; before/after cursors may be either.
  const eventId =
    around && "eventId" in around
      ? around.eventId
      : (position.before ?? position.after);
  const eventAnchor =
    withEvents && eventId
      ? await channelEventKey(ctx, channelId, eventId)
      : undefined;
  if (around && "eventId" in around && !eventAnchor) missing();
  const cursor =
    cursorId && !eventAnchor
      ? await readThread(ctx, cursorId, position.excludePrivateThreads)
      : null;
  if (cursor && cursor.channelId !== channelId) {
    if (!children) missing();
    const [included] = await ctx.db
      .select({ id: threads.id })
      .from(threads)
      .innerJoin(children, eq(children.id, threads.channelId))
      .where(
        and(
          eq(threads.id, cursor.id),
          publicChildRoot,
          visiblePost(ctx.actor.memberId),
        ),
      );
    if (!included) missing();
  } else if (
    cursor &&
    (parentId
      ? cursor.parentThreadId !== parentId
      : cursor.parentThreadId && !cursor.sendToChannel)
  )
    missing();
  const anchorPredicate = anchor
    ? await resolveAnchorFilter(ctx, channelId, anchor)
    : undefined;
  if (
    cursor &&
    anchorPredicate &&
    !(
      await ctx.db
        .select({ id: threads.id })
        .from(threads)
        .where(and(eq(threads.id, cursor.id), anchorPredicate))
    ).length
  )
    missing();
  const readAccess = delegatedRead(ctx);
  if (cursor) await readAccess?.require(cursor.id);
  const permitted = await readAccess?.filter(
    or(
      and(
        eq(threads.channelId, channelId),
        parentId
          ? eq(threads.parentThreadId, parentId)
          : or(isNull(threads.parentThreadId), eq(threads.sendToChannel, true)),
      ),
      children &&
        and(
          inArray(
            threads.channelId,
            ctx.db.select({ id: children.id }).from(children),
          ),
          publicChildRoot,
        ),
    ),
  );
  const swaps = parentId ? swappedReplyIds(ctx, parentId) : undefined;
  const orderId = swaps
    ? sql`coalesce(${swaps.orderId}, ${threads.id})`
    : threads.id;
  const cursorOrderId =
    swaps && cursor
      ? sql`coalesce((select ${swaps.orderId} from ${swaps} where ${swaps.postId} = ${cursor.id}), ${cursor.id})`
      : cursor?.id;
  // Only recording roots can have human replies before their topics appear.
  // The uncorrelated parent check runs once per query. Ordinary windows skip
  // the topic lookup, and the cursor uses exactly the same key as the rows.
  const afterTopics = (id: typeof threads.id | string) => sql<boolean>`case
    when exists (select from ${transcriptPosts} where ${transcriptPosts.rootId} = ${parentId})
    then not exists (select from ${transcriptTopics} where ${transcriptTopics.threadId} = ${id})
    else true end`;
  const replyOrder = parentId ? afterTopics(threads.id) : undefined;
  const replyPrefix = replyOrder ? sql`${replyOrder},` : sql``;
  const rowKey = sql`(${replyPrefix} ${postedAt}, ${threads.createdAt}, ${orderId})`;
  const bound = (side: TimelineSide) => {
    if (!side) return undefined;
    if (at)
      return side === "before"
        ? sql`${postedAt} < ${at}::timestamptz`
        : sql`${postedAt} >= ${at}::timestamptz`;
    if (eventAnchor) {
      const anchor = sql`(${eventAnchor.time}::timestamptz, ${eventAnchor.created}::timestamptz, ${eventAnchor.id})`;
      if (side === "before") return sql`${rowKey} < ${anchor}`;
      return side === "after"
        ? sql`${rowKey} > ${anchor}`
        : sql`${rowKey} >= ${anchor}`;
    }
    if (!cursor) return undefined;
    const prefix = replyOrder ? sql`${afterTopics(cursor.id)},` : sql``;
    const anchor = sql`(${prefix} ${cursor.publishedAt ?? cursor.createdAt}::timestamptz, ${cursor.createdAt}::timestamptz, ${cursorOrderId})`;
    if (side === "before") return sql`${rowKey} < ${anchor}`;
    return side === "after"
      ? sql`${rowKey} > ${anchor}`
      : sql`${rowKey} >= ${anchor}`;
  };
  const readThreads = async (side: TimelineSide, count: number) => {
    const query = ctx.db
      .with(...(swaps ? [swaps] : []))
      .select({
        thread: threads,
        ...(children && {
          subChannel: {
            name: children.name,
            type: children.type,
            canPost: children.canPost,
          },
        }),
      })
      .from(threads)
      .$dynamic();
    if (children) query.leftJoin(children, eq(children.id, threads.channelId));
    if (swaps) query.leftJoin(swaps, eq(swaps.postId, threads.id));
    const direction = side === "after" || side === "from" ? asc : desc;
    const order = [
      ...(replyOrder ? [direction(replyOrder)] : []),
      direction(postedAt),
      direction(threads.createdAt),
      direction(orderId),
    ];
    const rows = await query
      .where(
        and(
          or(
            and(
              eq(threads.channelId, channelId),
              parentId
                ? eq(threads.parentThreadId, parentId)
                : or(
                    isNull(threads.parentThreadId),
                    eq(threads.sendToChannel, true),
                  ),
            ),
            children && and(isNotNull(children.id), publicChildRoot),
          ),
          visiblePost(ctx.actor.memberId),
          sharedBranch(position.excludePrivateThreads),
          hasVisibleContent(ctx.actor.memberId, position.excludePrivateThreads),
          anchorPredicate,
          permitted,
          bound(side),
        ),
      )
      .orderBy(...order)
      .limit(count);
    return rows.map(({ thread, subChannel }) => ({
      ...thread,
      ...(thread.channelId !== channelId && subChannel && { subChannel }),
    }));
  };
  const read = async (side: TimelineSide, count: number) => {
    const rows: FeedRow[] = (await readThreads(side, count)).map((thread) => ({
      id: thread.id,
      key: threadKey(thread),
      thread,
    }));
    if (!withEvents) return rows;
    const events = await channelEventPage(
      ctx,
      channelId,
      side,
      { key: eventAnchor ?? (cursor ? threadKey(cursor) : undefined), at },
      count,
    );
    for (const { key, ...event } of events)
      rows.push({ id: event.id, key, event });
    const ascending = side === "after" || side === "from";
    return rows
      .sort((a, b) =>
        ascending
          ? compareFeedKeys(a.key, b.key)
          : compareFeedKeys(b.key, a.key),
      )
      .slice(0, count);
  };
  const { items: rows, ...cursors } = await timelineWindow(
    position,
    limit,
    read,
    (row) => row.id,
  );
  for (const row of rows) if (row.event) readAccess?.record(row.event.threadId);
  const items = rows.flatMap((row) => row.thread ?? []);
  const views = await threadViews(ctx, items, position);
  const broadcastReplies = parentId
    ? []
    : items.filter((t) => t.sendToChannel && t.parentThreadId);
  const parents = await replyParents(ctx, broadcastReplies);
  return {
    threads: views.map((view) =>
      !parentId && view.sendToChannel && view.parentThreadId
        ? { ...view, ...(parents.get(view.id) ?? { parentFirstLine: null }) }
        : view,
    ),
    ...(withEvents && { events: rows.flatMap((row) => row.event ?? []) }),
    ...cursors,
  };
}

type PublicationPosition = Pick<Thread, "id" | "path" | "createdAt">;
function publicationOrder(a: PublicationPosition, b: PublicationPosition) {
  return (
    a.path.length - b.path.length ||
    a.createdAt.localeCompare(b.createdAt) ||
    a.id.localeCompare(b.id)
  );
}

const candidateFields = {
  id: threads.id,
  parentThreadId: threads.parentThreadId,
  body: threads.body,
  path: threads.path,
  createdAt: threads.createdAt,
  agentPostKind: threads.agentPostKind,
  dataReviewRdbId: threads.dataReviewRdbId,
  type: threads.type,
  bodyEditedAt: threads.bodyEditedAt,
  syncRevision: threads.syncRevision,
};
type Candidate = Pick<Thread, keyof typeof candidateFields>;

// A private edit does not change the public editedAt field. Compare the
// locked posts themselves, including replacements with the same reply count.
// The fingerprint never grants access or substitutes for authorization.
async function publicationRevisions(
  ctx: CommandContext,
  root: Thread,
  rows: Candidate[],
  locked: boolean,
) {
  const input = ctx.db
    .select({
      id: projectIssues.threadId,
      title: projectIssues.title,
      assignee: projectIssues.assigneeId,
    })
    .from(projectIssues)
    .where(
      inArray(projectIssues.threadId, [
        root.id,
        ...root.path,
        ...rows.map((r) => r.id),
      ]),
    )
    .orderBy(asc(projectIssues.threadId));
  const issues = locked ? await input.for("share") : await input;
  const byId = new Map(issues.map((issue) => [issue.id, issue]));
  const stamp = (list: Candidate[]) => {
    const hash = createHash("sha256");
    hash.update(
      JSON.stringify([
        root.id,
        root.channelId,
        root.authorId,
        root.path.map((id) => byId.get(id)),
      ]),
    );
    for (const row of list)
      hash.update(
        JSON.stringify([
          row.id,
          row.parentThreadId,
          row.body,
          row.path,
          row.createdAt,
          row.agentPostKind,
          row.dataReviewRdbId,
          row.type,
          row.bodyEditedAt,
          row.syncRevision,
          byId.get(row.id),
        ]),
      );
    return hash.digest("hex");
  };
  return { thread_only: stamp([root]), with_replies: stamp(rows) };
}

async function previewPublication(ctx: CommandContext, thread: Thread) {
  const rows = await ctx.db
    .select(candidateFields)
    .from(threads)
    .where(
      and(
        eq(threads.channelId, thread.channelId),
        eq(threads.authorId, ctx.actor.memberId),
        eq(threads.isPrivate, true),
        isNull(threads.deletedAt),
        or(eq(threads.id, thread.id), sql`${thread.id} = any(${threads.path})`),
      ),
    )
    .orderBy(sql`cardinality(${threads.path})`, asc(threads.id));
  return publicationRevisions(ctx, thread, rows, false);
}

async function publish(
  ctx: CommandContext,
  input: z.output<typeof c.publishThread.input>,
  publishReviewReply?: PublishReviewReply,
) {
  const target = await requireThread(ctx, input.threadId);
  if (await isTranscriptPost(ctx, target.id))
    denied(
      "A transcript cannot be published with the ordinary thread controls.",
    );
  const dataOnly =
    target.type === "pr" && !!input.data_changes && !input.expectedHeadSha;
  if (
    target.type !== "pr" &&
    (input.data_changes || input.request_id || input.recordingProofs)
  )
    invalid("Choose a private pull request.");
  // Publishing a private PR also locks its parent Issue (below and in
  // publishPrivatePull). Lock the parent first so this matches parent->child
  // lock orders such as thread.syncPrivate and aiThread.sendPrompt.
  if (
    target.type === "pr" &&
    (target.isPrivate || input.data_changes) &&
    target.parentThreadId
  )
    await requireThread(
      ctx,
      target.parentThreadId,
      dataOnly ? "data-only" : "write",
    );
  if (target.isPrivate) {
    const { lockPrivateReviewPull } = await import(
      "../projects/private-reviews.ts"
    );
    await lockPrivateReviewPull(ctx, target.id);
    if (publishReviewReply && target.parentThreadId) {
      const { lockInlineReviewPull } = await import(
        "../projects/inline-reply.ts"
      );
      if (await lockInlineReviewPull(ctx, target.parentThreadId))
        await requireThread(ctx, target.parentThreadId, "write");
    }
  }
  const { privateReviewOfDataPull } = await import(
    "../projects/private-reviews.ts"
  );
  const root = await requireThread(
    ctx,
    input.threadId,
    dataOnly || (await privateReviewOfDataPull(ctx, input.threadId))
      ? "data-author"
      : "author",
  );
  if (!root.isPrivate) {
    if (!input.data_changes) return threadView(ctx, root);
    const { publishPrivatePull } = await import("../projects/pulls.ts");
    const { dataUpload } = await publishPrivatePull(ctx, input, true);
    return { ...(await threadView(ctx, root)), dataUpload };
  }
  if (root.agentPostKind === "thread" && !root.body.trim())
    throw new CommandError(
      "conflict",
      "Wait for this AI thread to have a body before making it public.",
      409,
    );
  const parent = root.parentThreadId
    ? await requireThread(ctx, root.parentThreadId)
    : null;
  if (parent?.isPrivate && root.type !== "pr")
    invalid("Make the parent thread public first.");
  if (input.scope === "with_replies") {
    const [unpublishedPull] = await ctx.db
      .select({ id: threads.id })
      .from(threads)
      .where(
        and(
          eq(threads.channelId, root.channelId),
          eq(threads.authorId, ctx.actor.memberId),
          eq(threads.type, "pr"),
          eq(threads.isPrivate, true),
          isNull(threads.deletedAt),
          sql`${root.id} = any(${threads.path})`,
        ),
      )
      .limit(1);
    if (unpublishedPull)
      invalid(
        "A private pull request needs to be published with its changes first.",
      );
  }
  const ids =
    root.type === "pr" && parent?.isPrivate ? [parent.id, root.id] : [root.id];
  const { preparePrivateReviewPublication } = await import(
    "../projects/private-reviews.ts"
  );
  const review = await preparePrivateReviewPublication(ctx, {
    threadId: root.id,
    scope: input.scope,
  });
  const reviewPosts = new Set(
    review ? [root.id, ...review.inlineThreadIds] : [],
  );
  if (review) ids.push(...review.inlineThreadIds);
  const candidates = await ctx.db
    .select(candidateFields)
    .from(threads)
    .where(
      and(
        eq(threads.channelId, root.channelId),
        eq(threads.authorId, ctx.actor.memberId),
        eq(threads.isPrivate, true),
        isNull(threads.deletedAt),
        or(
          inArray(threads.id, ids),
          input.scope === "with_replies"
            ? sql`${root.id} = any(${threads.path})`
            : undefined,
        ),
      ),
    )
    .orderBy(sql`cardinality(${threads.path})`, asc(threads.id))
    .for("update");
  if (
    review &&
    candidates.filter(({ id }) => reviewPosts.has(id)).length !==
      reviewPosts.size
  )
    throw new CommandError("conflict", "The private review changed.", 409);
  if (input.expectedPublicationRevision) {
    const now = await publicationRevisions(ctx, root, candidates, true);
    if (
      review ||
      root.type === "pr" ||
      input.expectedPublicationRevision !== now[input.scope]
    ) {
      throw new CommandError(
        "conflict",
        "This thread changed. Review it again before making it public.",
        409,
      );
    }
  }
  const answerIds = candidates
    .filter((row) => row.agentPostKind === "answer")
    .map((row) => row.id);
  if (answerIds.length) {
    const { publishRunLogs } = await import("../agent-runs/index.ts");
    await publishRunLogs(ctx, answerIds, input.includeWorkLogs);
  }
  await review?.submit();
  if (
    publishReviewReply &&
    candidates.some((row) => row.parentThreadId) &&
    (await requireChannel(ctx, root.channelId)).projectId
  ) {
    for (const { id, parentThreadId, body, dataReviewRdbId } of candidates.sort(
      publicationOrder,
    )) {
      if (parentThreadId && !dataReviewRdbId && !reviewPosts.has(id))
        await publishReviewReply(ctx, { id, parentThreadId, body });
    }
  }
  const issueWasPublic = !(root.type === "pr" && parent?.isPrivate);
  const publishedPull =
    root.type === "pr"
      ? await (await import("../projects/pulls.ts")).publishPrivatePull(
          ctx,
          input,
        )
      : undefined;
  const publishedAt = new Date().toISOString();
  const updated = await ctx.db
    .update(threads)
    .set({ isPrivate: false, publishedAt, editedAt: null })
    .where(
      inArray(
        threads.id,
        candidates.map(({ id }) => id),
      ),
    )
    .returning();
  await reopenDirect(ctx, root);
  const { onIssuePublished } = await import("../projects/issues.ts");
  for (const row of updated.sort(publicationOrder)) {
    await onPost(ctx, row, "published");
    if (review && row.id === root.id)
      await notifyReview(ctx, row.id, review.verdict);
    if (row.id === root.id)
      await publishedPull?.notifyAfterPublish?.(issueWasPublic);
    await onIssuePublished(ctx, row);
    await emitThread(ctx, row, "thread.published");
  }
  return {
    ...(await threadView(ctx, await requireThread(ctx, root.id))),
    ...(publishedPull?.dataUpload && { dataUpload: publishedPull.dataUpload }),
  };
}

export function registerThreads(
  registry: Registry,
  publishReviewReply?: PublishReviewReply,
) {
  registry.register(
    c.listThreads,
    async (
      {
        channelId,
        before,
        after,
        around,
        limit,
        subChannels,
        row_anchor,
        excludePrivateThreads,
      },
      ctx,
    ) => {
      const channel = await requireChannel(ctx, channelId);
      if (row_anchor && channel.type !== "table")
        invalid("Choose a table channel.");
      return listPage(
        ctx,
        channelId,
        null,
        { before, after, around, excludePrivateThreads },
        limit,
        !row_anchor && subChannels === "events",
        subChannels === "threads" ? childFeedChannels(ctx, channel) : undefined,
        row_anchor,
      );
    },
  );
  registry.register(
    c.listReplies,
    async ({ threadId, limit, ...position }, ctx) => {
      const t = await readThread(ctx, threadId, position.excludePrivateThreads);
      await delegatedRead(ctx)?.require(t.id);
      return listPage(ctx, t.channelId, t.id, position, limit);
    },
  );
  registry.register(c.getThread, async (input, ctx) => {
    const { threadId, excludePrivateThreads } = input;
    const t = await readThread(ctx, threadId, excludePrivateThreads);
    const access = delegatedRead(ctx);
    await access?.require(t.id);
    const allowed = await access?.filter(
      t.isPrivate
        ? and(
            eq(threads.channelId, t.channelId),
            sql`${t.id}=any(${threads.path})`,
          )
        : eq(threads.parentThreadId, t.id),
    );
    const observed = await detailNoticeKeys(ctx, threadId, input);
    const ancestors = t.path.length
      ? await ctx.db
          .select()
          .from(threads)
          .where(
            and(inArray(threads.id, t.path), visiblePost(ctx.actor.memberId)),
          )
          .orderBy(sql`cardinality(${threads.path})`)
      : [];
    // The publish dialog counts live descendants. The disclosure in a public
    // thread counts the current reader's direct rows, just like listReplies.
    const [privateReplies] = excludePrivateThreads
      ? []
      : await ctx.db
          .select({ total: count() })
          .from(threads)
          .where(
            and(
              eq(threads.channelId, t.channelId),
              eq(threads.authorId, ctx.actor.memberId),
              eq(threads.isPrivate, true),
              allowed,
              visiblePost(ctx.actor.memberId),
              t.isPrivate
                ? and(
                    isNull(threads.deletedAt),
                    sql`${t.id} = any(${threads.path})`,
                  )
                : and(
                    eq(threads.parentThreadId, t.id),
                    hasVisibleContent(ctx.actor.memberId),
                  ),
            ),
          );
    const [inlineReview] = ancestors.some((row) => row.type === "pr")
      ? await ctx.db
          .select({ threadId: inlineComments.threadId })
          .from(inlineComments)
          .where(
            inArray(inlineComments.threadId, [
              t.id,
              ...ancestors.map((r) => r.id),
            ]),
          )
          .limit(1)
      : [];
    const [standalone] =
      t.type === "pr" && !t.isPrivate && !t.deletedAt
        ? await ctx.db
            .select({ id: dataOnlyPulls.threadId })
            .from(dataOnlyPulls)
            .leftJoin(
              projectPulls,
              eq(projectPulls.threadId, dataOnlyPulls.threadId),
            )
            .where(
              and(
                eq(dataOnlyPulls.threadId, t.id),
                isNull(projectPulls.threadId),
              ),
            )
        : [];
    const [thread, ...ancestorViews] = await threadViews(
      ctx,
      [t, ...ancestors],
      { excludePrivateThreads },
    );
    if (!thread) throw new Error("Missing thread view.");
    return {
      ...(standalone && { standaloneDataPull: true as const }),
      detailNoticeKeys: observed,
      firstUnreadReplyId: await firstUnreadReplyId(ctx, t),
      thread,
      ancestors: ancestorViews,
      privateReplyCount: t.isPrivate ? (privateReplies?.total ?? 0) : 0,
      ...(input.includePublicationRevision &&
        t.isPrivate &&
        !t.deletedAt &&
        !access &&
        !thread.transcription &&
        t.authorId === ctx.actor.memberId && {
          publicationRevision: await previewPublication(ctx, t),
        }),
      ...(!t.isPrivate && {
        visiblePrivateDirectReplies: privateReplies?.total ?? 0,
      }),
      inlineReviewDiscussion: !!inlineReview || !!t.dataReviewRdbId,
    };
  });
  registry.register(
    c.editThread,
    async ({ threadId, body, file_mentions, expectedPost }, ctx) => {
      const t = await requireThread(ctx, threadId, "author");
      if (await isTranscriptPost(ctx, t.id))
        denied("Use the transcript to correct a speaker.");
      if (
        expectedPost &&
        (t.isPrivate !== expectedPost.isPrivate || t.body !== expectedPost.body)
      ) {
        throw new CommandError(
          "conflict",
          "This message changed. Copy your changes and reopen the latest version.",
          409,
        );
      }
      await requireNotActiveRunPost(ctx, t);
      await requireEditablePost(ctx, t);
      if (t.body === body && !file_mentions?.length) return threadView(ctx, t);
      const channel = await requireChannel(ctx, t.channelId);
      const mentionsChanged = await saveFileMentions(
        ctx,
        t.id,
        channel.projectId,
        body,
        file_mentions,
        t.body,
      );
      if (t.body === body && !mentionsChanged) return threadView(ctx, t);
      if (t.body !== body) {
        const { syncEditedThreadToGitHub } = await import(
          "../projects/github-writeback.ts"
        );
        await syncEditedThreadToGitHub(ctx, t, body);
      }
      const editedAt = t.isPrivate
        ? null
        : new Date(
            Math.max(Date.now(), Date.parse(t.publishedAt ?? t.createdAt) + 1),
          ).toISOString();
      const [updated] = await ctx.db
        .update(threads)
        .set({
          body,
          editedAt,
          ...(t.body !== body && { bodyEditedAt: new Date().toISOString() }),
        })
        .where(and(eq(threads.id, t.id), isNull(threads.deletedAt)))
        .returning();
      if (!updated) missing();
      await indexThreadBody(ctx.db, updated.id, updated.body);
      await bindAttachments(ctx, updated);
      await onPost(ctx, updated, "edited");
      await emitThread(ctx, updated, "thread.updated");
      return threadView(ctx, updated);
    },
  );
  registry.register(c.deleteThread, async ({ threadId }, ctx) => {
    const t = await requireThread(ctx, threadId, "author");
    await requireNotActiveRunPost(ctx, t);
    await requireEditablePost(ctx, t);
    // 03 PR-14: Private PR threads may be deleted by their author; published PR threads may not.
    if (t.type !== "thread" && !(t.type === "pr" && t.isPrivate))
      invalid("This thread cannot be deleted.");
    if (t.type === "pr") {
      const { requireDeletablePrivatePull } = await import(
        "../projects/private-pull.ts"
      );
      await requireDeletablePrivatePull(ctx, t.id);
    }
    const { syncDeletedThreadToGitHub } = await import(
      "../projects/github-writeback.ts"
    );
    await syncDeletedThreadToGitHub(ctx, t);
    await removeDeletedIssueThread(ctx, t);
    await deleteThreadContent(ctx, t, new Date().toISOString());
    return { ok: true as const };
  });
  registry.register(c.publishThread, (input, ctx) =>
    publish(ctx, input, publishReviewReply),
  );
  for (const [definition, add] of [
    [c.addReaction, true],
    [c.removeReaction, false],
  ] as const) {
    registry.register(definition, async ({ threadId, emoji }, ctx) => {
      const t = await requireThread(ctx, threadId, "write");
      // A cloud Agent's reaction is its own, apart from its connector's (P-249).
      const agent = await actingCloudAgent(ctx);
      if (agent) await requireCloudAgentRead(ctx, agent, t);
      const reactor = agent?.id ?? ctx.actor.memberId;
      const change = add
        ? await ctx.db
            .insert(threadReactions)
            .values({ threadId, emoji, userId: reactor })
            .onConflictDoNothing()
            .returning()
        : await ctx.db
            .delete(threadReactions)
            .where(
              and(
                eq(threadReactions.threadId, threadId),
                eq(threadReactions.userId, reactor),
                eq(threadReactions.emoji, emoji),
              ),
            )
            .returning();
      if (change.length) {
        await reactionNotice(ctx, t);
        await emitThread(ctx, t, "reaction.changed");
      }
      return threadView(ctx, t);
    });
  }
  registry.register(c.listReactions, async ({ threadId }, ctx) => {
    const t = await requireThread(ctx, threadId);
    await delegatedRead(ctx)?.require(threadId);
    const agent = await actingCloudAgent(ctx);
    if (agent) await requireCloudAgentRead(ctx, agent, t);
    return (await threadReactionGroups(ctx, [t.id]))(t.id).map(
      ({ emoji, count, people }) => ({ emoji, count, people }),
    );
  });
  registry.register(
    c.shareThread,
    async (
      {
        threadId,
        shareId,
        channelId,
        memberId,
        file,
        data_channel,
        body,
        issue,
      },
      ctx,
    ) => {
      const source = await requireThread(ctx, threadId);
      // A cloud Agent shares only what it may read, into a channel where it
      // can be called. DMs, files, tables and Issues stay with members (P-249).
      const agent = await actingCloudAgent(ctx);
      if (agent) {
        await requireCloudAgentRead(ctx, agent, source);
        if (!channelId || issue)
          denied("Cloud agents can share only into a channel.");
        await requireCloudAgentChannel(
          ctx,
          agent,
          await requireChannel(ctx, channelId, true),
        );
      }
      if (issue && source.isPrivate)
        denied("Make this thread public to share it.");
      if (
        source.isPrivate ||
        source.deletedAt ||
        source.type === "activity" ||
        source.dataReviewRdbId
      )
        invalid("This thread cannot be shared.");
      const post = {
        id: shareId,
        body,
        sourceThreadId: source.id,
        async onCreated(share: Thread) {
          if (source.authorId)
            await notify(ctx, share, source.authorId, "share");
          await emitThread(ctx, source, "thread.updated", false);
        },
      };
      if (issue) {
        if (!channelId) invalid("Choose a project channel.");
        const { shareDataIssue } = await import("../projects/issues.ts");
        const result = await shareDataIssue(
          ctx,
          source,
          channelId,
          post,
          issue,
        );
        return {
          ...(await threadView(ctx, result.share)),
          issue: result.issue,
        };
      }
      let share: Thread;
      if (data_channel) {
        share = await postTableComment(ctx, { ...post, data_channel });
      } else if (file) {
        const { postWithFileComment } = await import(
          "../file-comments/index.ts"
        );
        share = await postWithFileComment(ctx, { ...post, file });
      } else {
        const destination =
          channelId ??
          (memberId
            ? (await openDirect(ctx, [memberId])).id
            : invalid("Choose a destination."));
        const target = await requireChannel(ctx, destination, true);
        if (!shareDestination(target))
          invalid("Choose a conversation channel or direct message.");
        share = await postThread(ctx, { ...post, channelId: target.id });
      }
      return threadView(ctx, share);
    },
  );
  registry.register(c.listShares, async (input, ctx) => {
    const { threadId, excludePrivateThreads } = input;
    await readThread(ctx, threadId, excludePrivateThreads);
    await delegatedRead(ctx)?.require(threadId);
    const shares = await ctx.db
      .select()
      .from(threads)
      .where(
        and(
          eq(threads.sourceThreadId, threadId),
          isNull(threads.deletedAt),
          visiblePost(ctx.actor.memberId),
          sharedBranch(excludePrivateThreads),
        ),
      )
      .orderBy(desc(threads.createdAt));
    const visible = new Set<string>();
    for (const id of new Set(shares.map((row) => row.channelId)))
      if (await visibleChannel(ctx.db, ctx.actor, id)) visible.add(id);
    return threadViews(
      ctx,
      shares.filter((row) => visible.has(row.channelId)),
      { excludePrivateThreads },
    );
  });
  registry.register(
    c.markRead,
    async ({ channelId, threadId, unread }, ctx) => {
      const channel = await requireJoinedChannel(ctx, channelId);
      // 05 UR-11, UR-12: file and data comment channels track read positions in
      // channel_reads so reading never creates a channel_members participation row.
      const separateReads = usesSeparateChannelReads(channel.type);
      const readTable = separateReads ? channelReads : channelMembers;
      if (separateReads)
        await ctx.db
          .insert(channelReads)
          .values({
            channelId,
            userId: ctx.actor.memberId,
            lastReadAt: new Date(0).toISOString(),
          })
          .onConflictDoNothing();
      const t = threadId ? await requireThread(ctx, threadId) : null;
      if (
        t &&
        (t.channelId !== channelId ||
          (!t.sendToChannel && t.parentThreadId) ||
          !t.publishedAt)
      )
        invalid("Choose a channel timeline post.");
      // 05 UR-01, UR-04: track channel read position with the full
      // (published_at, created_at, id) timeline ordering key and an exclusive
      // flag for Mark as unread boundaries.
      const timelineMatch = and(
        eq(threads.channelId, channelId),
        visiblePost(ctx.actor.memberId),
        isNotNull(threads.publishedAt),
        isNull(threads.deletedAt),
        ne(threads.type, "activity"),
        sql`(${threads.parentThreadId} is null or ${threads.sendToChannel})`,
      );
      let target = t;
      if (!target && !unread) {
        const [latest] = await ctx.db
          .select()
          .from(threads)
          .where(timelineMatch)
          .orderBy(
            desc(threads.publishedAt),
            desc(threads.createdAt),
            desc(threads.id),
          )
          .limit(1);
        target = latest ?? null;
      }
      const fallbackAt = new Date().toISOString();
      const targetAt = target?.publishedAt ?? fallbackAt;
      const targetCreatedAt = target ? target.createdAt : null;
      const targetId = target ? target.id : null;
      const targetExclusive = Boolean(unread && target);
      const updated = target
        ? await ctx.db
            .update(readTable)
            .set({
              lastReadAt: targetAt,
              lastReadCreatedAt: targetCreatedAt,
              lastReadId: targetId,
              lastReadExclusive: targetExclusive,
            })
            .where(
              and(
                eq(readTable.userId, ctx.actor.memberId),
                eq(readTable.channelId, channelId),
                unread
                  ? sql`(${readTable.lastReadAt}, ${readTable.lastReadCreatedAt}, ${readTable.lastReadId}, ${readTable.lastReadExclusive}) is distinct from (${targetAt}::timestamptz, ${targetCreatedAt}::timestamptz, ${targetId}::text, true)`
                  : sql`(${targetAt}::timestamptz, ${targetCreatedAt}::timestamptz, ${targetId}::text, true) > (${readTable.lastReadAt}, coalesce(${readTable.lastReadCreatedAt}, 'infinity'::timestamptz), coalesce(${readTable.lastReadId}, ''), not ${readTable.lastReadExclusive})`,
              ),
            )
            .returning()
        : await ctx.db
            .update(readTable)
            .set({
              lastReadAt: unread
                ? sql`${fallbackAt}::timestamptz - interval '1 millisecond'`
                : fallbackAt,
              lastReadCreatedAt: null,
              lastReadId: null,
              lastReadExclusive: false,
            })
            .where(
              and(
                eq(readTable.userId, ctx.actor.memberId),
                eq(readTable.channelId, channelId),
                unread
                  ? sql`true`
                  : sql`${fallbackAt}::timestamptz > ${readTable.lastReadAt}`,
              ),
            )
            .returning();
      const feed = ctx.db
        .select({ id: threads.id })
        .from(threads)
        .where(
          and(
            eq(threads.channelId, channelId),
            visiblePost(ctx.actor.memberId),
            isNotNull(threads.publishedAt),
            sql`(${threads.parentThreadId} is null or ${threads.sendToChannel})`,
            target
              ? unread
                ? sql`(${threads.publishedAt}, ${threads.createdAt}, ${threads.id}) >= (${targetAt}::timestamptz, ${targetCreatedAt}::timestamptz, ${targetId})`
                : sql`(${threads.publishedAt}, ${threads.createdAt}, ${threads.id}) <= (${targetAt}::timestamptz, ${targetCreatedAt}::timestamptz, ${targetId})`
              : sql`${threads.publishedAt} ${unread ? sql`>=` : sql`<=`} ${fallbackAt}::timestamptz`,
          ),
        );
      const updatedNotes = await ctx.db
        .update(notifications)
        .set({ read: !unread })
        .where(
          and(
            eq(notifications.userId, ctx.actor.memberId),
            eq(notifications.read, unread),
            inArray(notifications.threadId, feed),
            inArray(notifications.type, [
              "dm",
              "mention",
              "channel_thread",
              "reply",
              "thread_activity",
            ]),
            // 05 UR-03, 4.13: mentions added by editing a post stay unread until
            // the recipient opens the edited post's detail.
            !unread
              ? sql`not (${notifications.type} = 'mention' and coalesce(${notifications.eventData}->>'mentionOrigin' = 'edit', exists (select 1 from ${threads} t where t.id = ${notifications.threadId} and t.edited_at is not null)))`
              : undefined,
          ),
        )
        .returning({ id: notifications.id });
      if (updated.length || updatedNotes.length)
        await ctx.emit(
          "read.updated",
          {},
          { type: "member", id: ctx.actor.memberId },
        );
      return { ok: true as const };
    },
  );
}
