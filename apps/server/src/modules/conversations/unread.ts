import {
  channelMembers,
  notifications,
  threadReads,
  threads,
} from "@work-system/db/schema/conversations";
import { and, asc, eq, isNull, type SQLWrapper, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { delegatedRead, generatedPost } from "../../delegated-posts.ts";
import { postedAt } from "../../post-times.ts";
import type { CommandContext } from "../../registry.ts";
import { type Thread, visibleNotification, visiblePost } from "./access.ts";
import { scope } from "./scope.ts";

// Quiet notifications stay in the inbox. Only mentions count in muted channels.
export function countsForUnread(
  memberId: string,
  type: SQLWrapper,
  channelId: SQLWrapper,
) {
  return sql<boolean>`(${type} not in ('reaction', 'share') and (
    ${type} = 'mention' or not exists (
      select 1 from ${channelMembers}
      where ${channelMembers.userId} = ${memberId}
        and ${channelMembers.channelId} = ${channelId}
        and ${channelMembers.notificationLevel} = 'muted'
    )
  ))`;
}

const parent = alias(threads, "parent_post");
const parentOfReply = and(
  eq(parent.id, threads.parentThreadId),
  eq(parent.channelId, threads.channelId),
);
function readerPosition(memberId: string) {
  return and(
    eq(threadReads.threadId, parent.id),
    eq(threadReads.userId, memberId),
  );
}
function unreadDirect(memberId: string, opening = false) {
  // Opening an untouched detail starts before its first reply. An untouched row has no
  // unread-reply marker elsewhere unless the member authored the parent (R-06/07).
  return and(
    eq(threads.isPrivate, false),
    sql`${threads.authorId} is distinct from ${memberId}`,
    sql`case
      when ${threadReads.readAt} is null then ${opening} or (${parent.authorId}=${memberId} and ${postedAt} >= coalesce(${parent.publishedAt}, ${parent.createdAt}))
      when ${threadReads.replyCreatedAt} is null then ${postedAt} > ${threadReads.readAt}
      when ${threadReads.replyId} is null then true
      else (${postedAt},${threads.createdAt},${threads.id}) >
           (${threadReads.readAt},${threadReads.replyCreatedAt},${threadReads.replyId}) end`,
  );
}
export async function firstUnreadReplyId(ctx: CommandContext, root: Thread) {
  const memberId = ctx.actor.memberId;
  const [row] = await ctx.db
    .select({ id: threads.id })
    .from(threads)
    .innerJoin(parent, parentOfReply)
    .leftJoin(threadReads, readerPosition(memberId))
    .where(
      and(
        eq(parent.id, root.id),
        delegatedRead(ctx)?.condition(),
        visiblePost(memberId),
        isNull(threads.deletedAt),
        unreadDirect(memberId, true),
      ),
    )
    .orderBy(asc(postedAt), asc(threads.createdAt), asc(threads.id))
    .limit(1);
  return row?.id ?? null;
}

export async function unreadThreads(ctx: CommandContext) {
  const access = delegatedRead(ctx);
  const notes = await ctx.db
    .select({
      threadId: threads.id,
      path: threads.path,
      channelId: threads.channelId,
      counted: countsForUnread(
        ctx.actor.memberId,
        notifications.type,
        threads.channelId,
      ),
    })
    .from(notifications)
    .innerJoin(threads, eq(threads.id, notifications.threadId))
    .where(
      and(
        await scope(ctx),
        visibleNotification(
          ctx.actor.memberId,
          ctx.actor.workspaceId,
          notifications.eventData,
        ),
        eq(notifications.userId, ctx.actor.memberId),
        eq(notifications.read, false),
      ),
    );
  const newerReplies = await ctx.db
    .selectDistinct({
      id: parent.id,
      // Ordinary unread replies still collapse to a single parent row.
      ...(access && {
        answer: sql<
          string | null
        >`case when ${generatedPost} then ${threads.id} end`,
      }),
    })
    .from(threads)
    .innerJoin(parent, parentOfReply)
    .leftJoin(threadReads, readerPosition(ctx.actor.memberId))
    .where(and(await scope(ctx), unreadDirect(ctx.actor.memberId)));
  // A visible child can have a denied generated parent. Check both paths
  // into the unread set without removing an independently readable child.
  if (access) {
    const ids = new Set<string>();
    for (const note of notes) {
      ids.add(note.threadId);
      if (note.counted) for (const id of note.path) ids.add(id);
    }
    for (const row of newerReplies) {
      ids.add(row.id);
      if (row.answer) ids.add(row.answer);
    }
    await access.check([...ids]);
  }
  const unseen = access
    ? notes.filter((n) => !access.hidden(n.threadId))
    : notes;
  const unreadThreadIds = new Set<string>();
  for (const row of newerReplies)
    if (!access?.hidden(row.id) && !access?.hidden(row.answer))
      unreadThreadIds.add(row.id);
  for (const note of unseen)
    if (note.counted) {
      unreadThreadIds.add(note.threadId);
      for (const id of note.path)
        if (!access?.hidden(id)) unreadThreadIds.add(id);
    }
  return { unseen, unreadThreadIds };
}
