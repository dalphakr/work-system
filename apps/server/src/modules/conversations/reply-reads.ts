import { agentRuns } from "@work-system/db/schema/agent-runs";
import {
  notifications,
  threadReads,
  threads,
} from "@work-system/db/schema/conversations";
import { and, desc, eq, inArray, isNull, ne, or, sql } from "drizzle-orm";
import { delegatedRead } from "../../delegated-posts.ts";
import { postedAt } from "../../post-times.ts";
import type { CommandContext } from "../../registry.ts";
import {
  missing,
  readThread,
  sharedBranch,
  type Thread,
  visibleNotification,
  visiblePost,
} from "./access.ts";
import type { InboxFilter } from "./scope.ts";
import { notTranscriptReply } from "./transcript-views.ts";

// Old mentions have no origin. If the post was edited, read them in its detail.
const editMention = sql`(${notifications.type} = 'mention' and coalesce(
  ${notifications.eventData}->>'mentionOrigin' = 'edit', ${threads.editedAt} is not null))`;
const detailNotice = or(
  inArray(notifications.type, [
    "review_requested",
    "pr_activity",
    "issue_assigned",
    "issue_status_changed",
    "agent_run",
    "reaction",
    "share",
  ]),
  editMention,
);
// Aggregated reactions and run notices may change in place. A receipt identifies the observed row version.
const noticeKey = sql<string>`md5(${notifications.id} || ':' || ${notifications}.xmin::text)`;
function detailTargets(
  ctx: CommandContext,
  threadId: string,
  filter?: InboxFilter,
) {
  const answers = ctx.db
    .select({ id: agentRuns.answerId })
    .from(agentRuns)
    .where(
      and(
        eq(agentRuns.threadId, threadId),
        eq(agentRuns.ownerId, ctx.actor.memberId),
      ),
    );
  return and(
    eq(notifications.userId, ctx.actor.memberId),
    eq(notifications.read, false),
    sharedBranch(filter?.excludePrivateThreads),
    filter?.excludeRunEvents ? ne(notifications.type, "agent_run") : undefined,
    or(
      eq(notifications.threadId, threadId),
      and(
        eq(notifications.type, "agent_run"),
        inArray(notifications.threadId, answers),
      ),
    ),
    delegatedRead(ctx)?.condition(),
    visiblePost(ctx.actor.memberId),
    visibleNotification(
      ctx.actor.memberId,
      ctx.actor.workspaceId,
      notifications.eventData,
    ),
    isNull(threads.deletedAt),
    detailNotice,
  );
}
export async function detailNoticeKeys(
  ctx: CommandContext,
  threadId: string,
  filter?: InboxFilter,
) {
  const rows = await ctx.db
    .select({ key: noticeKey })
    .from(notifications)
    .innerJoin(threads, eq(threads.id, notifications.threadId))
    .where(detailTargets(ctx, threadId, filter))
    .orderBy(notifications.id);
  return rows.map((r) => r.key);
}

async function savePosition(ctx: CommandContext, root: Thread, reply?: Thread) {
  const position = reply ?? root;
  const data = {
    threadId: root.id,
    userId: ctx.actor.memberId,
    readAt: position.publishedAt ?? position.createdAt,
    replyCreatedAt: position.createdAt,
    replyId: reply?.id ?? null,
  };
  const insert = ctx.db.insert(threadReads).values(data);
  // A root-only visit initializes an empty reply cursor. Historical time-only rows include all ties.
  const result = reply
    ? insert.onConflictDoUpdate({
        target: [threadReads.userId, threadReads.threadId],
        set: {
          readAt: data.readAt,
          replyCreatedAt: data.replyCreatedAt,
          replyId: data.replyId,
        },
        setWhere: sql`(${threadReads.replyId} is null and ${threadReads.replyCreatedAt} is not null)
      or (excluded.read_at, excluded.reply_created_at, excluded.reply_id) >
      (${threadReads.readAt}, coalesce(${threadReads.replyCreatedAt}, 'infinity'::timestamptz), coalesce(${threadReads.replyId}, ''))`,
      })
    : insert.onConflictDoNothing();
  return (await result.returning({ id: threadReads.threadId })).length;
}

export async function markThreadRead(
  ctx: CommandContext,
  threadId: string,
  lastVisibleReplyId?: string | null,
  keys?: string[],
  filter?: InboxFilter,
) {
  const root = await readThread(ctx, threadId, filter?.excludePrivateThreads);
  const children = and(
    eq(threads.parentThreadId, root.id),
    eq(threads.channelId, root.channelId),
    eq(threads.isPrivate, false),
    isNull(threads.deletedAt),
    visiblePost(ctx.actor.memberId),
  );
  let reply: Thread | undefined;
  if (lastVisibleReplyId !== null) {
    // Older clients acknowledge the latest readable direct reply at command time.
    const [visible] = await ctx.db
      .select({ post: threads, manual: notTranscriptReply })
      .from(threads)
      .where(
        and(
          children,
          lastVisibleReplyId === undefined
            ? notTranscriptReply
            : eq(threads.id, lastVisibleReplyId),
        ),
      )
      .orderBy(desc(postedAt), desc(threads.createdAt), desc(threads.id))
      .limit(1);
    if (lastVisibleReplyId !== undefined && !visible) missing();
    // Generated rows precede human replies, even if a human sent one during
    // processing. Seeing that prefix must not mark the human reply read.
    if (visible?.manual) reply = visible.post;
  }
  const advanced = await savePosition(ctx, root, reply);
  const eligiblePost = or(
    lastVisibleReplyId === undefined ? eq(threads.id, root.id) : undefined,
    reply
      ? and(
          children,
          sql`(${postedAt},${threads.createdAt},${threads.id}) <=
      (${reply.publishedAt ?? reply.createdAt}::timestamptz,${reply.createdAt}::timestamptz,${reply.id})`,
        )
      : undefined,
  );
  // Re-check even when an older device sends its cursor after a newer one.
  const posted = eligiblePost
    ? ctx.db
        .select({ id: notifications.id })
        .from(notifications)
        .innerJoin(threads, eq(threads.id, notifications.threadId))
        .where(
          and(
            eligiblePost,
            inArray(notifications.type, [
              "mention",
              "dm",
              "channel_thread",
              "reply",
              "thread_activity",
              "pr_reviewed",
            ]),
            sql`not ${editMention}`,
            eq(notifications.userId, ctx.actor.memberId),
            eq(notifications.read, false),
          ),
        )
    : undefined;
  const observed =
    keys ??
    (lastVisibleReplyId === undefined
      ? await detailNoticeKeys(ctx, root.id, filter)
      : []);
  const detailIds = observed.length
    ? ctx.db
        .select({ id: notifications.id })
        .from(notifications)
        .innerJoin(threads, eq(threads.id, notifications.threadId))
        .where(detailTargets(ctx, root.id, filter))
    : undefined;
  const match = or(
    posted ? inArray(notifications.id, posted) : undefined,
    detailIds
      ? and(
          inArray(notifications.id, detailIds),
          sql`${noticeKey} in (select jsonb_array_elements_text(${JSON.stringify(observed)}::jsonb))`,
        )
      : undefined,
  );
  const marked = match
    ? await ctx.db
        .update(notifications)
        .set({ read: true })
        .where(
          and(
            eq(notifications.userId, ctx.actor.memberId),
            eq(notifications.read, false),
            match,
          ),
        )
        .returning({ id: notifications.id })
    : [];
  const audience = { type: "member" as const, id: ctx.actor.memberId };
  if (marked.length) await ctx.emit("notification.updated", {}, audience);
  if (advanced || marked.length) await ctx.emit("read.updated", {}, audience);
  return { ok: true as const };
}
