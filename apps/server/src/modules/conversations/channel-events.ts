import { user, workspaces } from "@work-system/db/schema/account";
import {
  channelEventReplies,
  channelEvents,
} from "@work-system/db/schema/channel-events";
import { channels, threads } from "@work-system/db/schema/conversations";
import { externalRdbs } from "@work-system/db/schema/external-rdb";
import { externalTableChannels } from "@work-system/db/schema/table-comments";
import { firstLine } from "@work-system/markdown/first-line";
import type { ChannelEventItem } from "@work-system/protocol/conversations";
import {
  and,
  asc,
  count,
  desc,
  eq,
  inArray,
  isNull,
  ne,
  sql,
} from "drizzle-orm";
import { rewriteConversationLinksForPreview } from "../../agent-private-links.ts";
import { delegatedRead } from "../../delegated-posts.ts";
import type { CommandContext } from "../../registry.ts";
import { dataEventParents } from "../structured-data/channel-hierarchy.ts";
import { type Thread, visiblePost } from "./access.ts";
import { cloudAgentAuthors } from "./cloud-agent-access.ts";
import { projectParentChannels } from "./folder-main.ts";
import type { TimelineSide } from "./timeline-window.ts";
import { notTranscriptReply } from "./transcript-views.ts";

// 01 C-23: a top-level thread gathers this many public replies before its
// parents hear about it again.
const activeReplies = 10;

type Channel = typeof channels.$inferSelect;
export type FeedKey = { time: string; created: string; id: string };

// The channel's parents right now: the main channel of every folder above its
// own, nearest first (01 C-22, D-20). Channels in the same folder aren't parents.
async function parentChannels(ctx: CommandContext, channel: Channel) {
  if (
    channel.type === "schema" ||
    channel.type === "table" ||
    channel.type === "metric_view"
  )
    return dataEventParents(ctx, channel);
  if (channel.type !== "project" || !channel.projectId || !channel.folderPath)
    return [];
  return projectParentChannels(ctx, channel.projectId, channel.folderPath);
}

async function emitEvents(
  ctx: CommandContext,
  type: "channelEvent.created" | "channelEvent.deleted",
  rows: { id: string; channelId: string; threadId: string }[],
) {
  for (const { id, channelId, threadId } of rows)
    await ctx.emit(
      type,
      { channelId, eventId: id, threadId },
      { type: "channel", id: channelId },
    );
}

async function recordPosted(
  ctx: CommandContext,
  thread: Thread,
  parents: { id: string }[],
  createdAt: string,
) {
  const rows = await ctx.db
    .insert(channelEvents)
    .values(
      parents.map((parent) => ({
        id: crypto.randomUUID(),
        channelId: parent.id,
        sourceChannelId: thread.channelId,
        threadId: thread.id,
        type: "thread_posted" as const,
        actorMemberId: thread.authorId,
        actorAgent: thread.authorAgent,
        createdAt,
      })),
    )
    .onConflictDoNothing()
    .returning();
  await emitEvents(ctx, "channelEvent.created", rows);
}

// A reply counts from the moment it is published (V-08). Replies published
// together with it, by one publication of a private thread, join the count at
// once, so one event carries them all.
async function recordReply(
  ctx: CommandContext,
  reply: Thread,
  parents: { id: string }[],
  publishedAt: string,
  action: string,
) {
  const [root] = await ctx.db
    .select()
    .from(threads)
    .where(eq(threads.id, reply.rootId));
  if (!root || root.isPrivate || root.deletedAt || root.type === "activity")
    return;
  // Replies published together with their top-level thread are part of the
  // new thread, which already has its thread_posted event.
  if (action === "thread.published" && root.publishedAt === publishedAt) return;
  const published = await ctx.db
    .select({ id: threads.id })
    .from(threads)
    .where(
      and(
        eq(threads.rootId, root.id),
        ne(threads.id, root.id),
        eq(threads.isPrivate, false),
        isNull(threads.deletedAt),
        ne(threads.type, "activity"),
        notTranscriptReply,
        eq(threads.publishedAt, publishedAt),
      ),
    );
  const replyIds = new Set([reply.id, ...published.map((row) => row.id)]);
  await ctx.db
    .insert(channelEventReplies)
    .values([...replyIds].map((replyId) => ({ replyId, threadId: root.id })))
    .onConflictDoNothing();
  const pending = and(
    eq(channelEventReplies.threadId, root.id),
    eq(channelEventReplies.counted, false),
  );
  const [gathered] = await ctx.db
    .select({ total: count() })
    .from(channelEventReplies)
    .where(pending);
  const replyCount = gathered?.total ?? 0;
  if (replyCount < activeReplies) return;
  await ctx.db
    .update(channelEventReplies)
    .set({ counted: true })
    .where(pending);
  const rows = await ctx.db
    .insert(channelEvents)
    .values(
      parents.map((parent) => ({
        id: crypto.randomUUID(),
        channelId: parent.id,
        sourceChannelId: root.channelId,
        threadId: root.id,
        type: "thread_active" as const,
        replyCount,
        createdAt: publishedAt,
      })),
    )
    .returning();
  await emitEvents(ctx, "channelEvent.created", rows);
}

/**
 * Writes a project channel's public activity to its parents at this moment
 * (01 C-23). A deleted top-level thread takes its events along; a reply
 * deleted before it was counted leaves the count.
 */
export async function recordChannelEvent(
  ctx: CommandContext,
  thread: Thread,
  action: string,
) {
  if (
    action !== "thread.deleted" &&
    action !== "thread.created" &&
    action !== "thread.published"
  )
    return;
  // Replies counting toward an event and replies deleted before they count
  // take turns on the workspace row, which every event locks (context.ts).
  // Taking it before the first channel_event_replies row keeps one order for
  // all of them: workspace, then these rows. Without it a deleted reply and
  // the tenth reply wait on each other (40P01), or the event counts a reply
  // the deletion already removed.
  await ctx.db
    .select({ id: workspaces.id })
    .from(workspaces)
    .where(eq(workspaces.id, ctx.actor.workspaceId))
    .for("no key update");
  if (action === "thread.deleted") {
    if (thread.parentThreadId) {
      await ctx.db
        .delete(channelEventReplies)
        .where(
          and(
            eq(channelEventReplies.replyId, thread.id),
            eq(channelEventReplies.counted, false),
          ),
        );
      return;
    }
    await ctx.db
      .delete(channelEventReplies)
      .where(eq(channelEventReplies.threadId, thread.id));
    const removed = await ctx.db
      .delete(channelEvents)
      .where(eq(channelEvents.threadId, thread.id))
      .returning();
    await emitEvents(ctx, "channelEvent.deleted", removed);
    return;
  }
  if (
    thread.isPrivate ||
    !thread.publishedAt ||
    thread.deletedAt ||
    thread.type === "activity"
  )
    return;
  const [channel] = await ctx.db
    .select()
    .from(channels)
    .where(eq(channels.id, thread.channelId));
  if (!channel) return;
  const parents = await parentChannels(ctx, channel);
  if (!parents.length) return;
  if (thread.parentThreadId)
    await recordReply(ctx, thread, parents, thread.publishedAt, action);
  else await recordPosted(ctx, thread, parents, thread.publishedAt);
}

/** Orders timeline rows of either kind the way the database orders them. */
export function compareFeedKeys(a: FeedKey, b: FeedKey) {
  return (
    Date.parse(a.time) - Date.parse(b.time) ||
    Date.parse(a.created) - Date.parse(b.created) ||
    (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
  );
}

// Hide sub-channel events originating from an excluded external schema (DX-03).
const visibleEventSource = sql`not exists (
  select 1
  from ${channels} sc
  where sc.id = ${channelEvents.sourceChannelId}
    and sc.rdb_id is not null
    and sc.rdb_id::text <> sc.workspace_id
    and sc.type in ('schema', 'table')
    and not exists (
      select 1
      from ${externalRdbs} er
      where er.id = sc.rdb_id
        and er.archived_at is null
        and (
          (sc.type = 'schema' and er.included_schemas @> jsonb_build_array(sc.name::text))
          or (
            sc.type = 'table'
            and exists (
              select 1
              from ${externalTableChannels} etc
              where etc.channel_id = sc.id
                and er.included_schemas @> jsonb_build_array(etc.schema_name::text)
            )
          )
        )
    )
)`;

/**
 * The channel's events that the reader can open on one side of the anchor,
 * in the order timelineWindow reads: newest first for "before" and null,
 * oldest first for "after" and "from". The thread they point at must still be
 * public and readable (01 C-23).
 */
export async function channelEventPage(
  ctx: CommandContext,
  channelId: string,
  side: TimelineSide,
  anchor: { key?: FeedKey; at?: string | null },
  limit: number,
) {
  const rowKey = sql`(${channelEvents.createdAt}, ${channelEvents.createdAt}, ${channelEvents.id})`;
  const key = anchor.key
    ? sql`(${anchor.key.time}::timestamptz, ${anchor.key.created}::timestamptz, ${anchor.key.id})`
    : undefined;
  const bound = !side
    ? undefined
    : anchor.at
      ? side === "before"
        ? sql`${channelEvents.createdAt} < ${anchor.at}::timestamptz`
        : sql`${channelEvents.createdAt} >= ${anchor.at}::timestamptz`
      : !key
        ? undefined
        : side === "before"
          ? sql`${rowKey} < ${key}`
          : side === "after"
            ? sql`${rowKey} > ${key}`
            : sql`${rowKey} >= ${key}`;
  const order =
    side === "after" || side === "from"
      ? [asc(channelEvents.createdAt), asc(channelEvents.id)]
      : [desc(channelEvents.createdAt), desc(channelEvents.id)];
  const permitted = await delegatedRead(ctx)?.filter(
    inArray(
      threads.id,
      ctx.db
        .select({ id: channelEvents.threadId })
        .from(channelEvents)
        .where(eq(channelEvents.channelId, channelId)),
    ),
  );
  const source = sql`source_channel`;
  const rows = await ctx.db
    .select({
      id: channelEvents.id,
      kind: channelEvents.type,
      threadId: channelEvents.threadId,
      sourceChannelId: channelEvents.sourceChannelId,
      sourceChannelName: sql<string>`(select name from ${channels} ${source} where ${source}.id = ${channelEvents.sourceChannelId})`,
      authorId: channelEvents.actorMemberId,
      authorName: sql<
        string | null
      >`coalesce(${user.name}, ${threads.githubAuthor}->>'login')`,
      authorAgent: channelEvents.actorAgent,
      authorCloudAgentId: threads.authorCloudAgentId,
      replyCount: channelEvents.replyCount,
      body: threads.body,
      createdAt: channelEvents.createdAt,
    })
    .from(channelEvents)
    .innerJoin(threads, eq(threads.id, channelEvents.threadId))
    .leftJoin(user, eq(user.id, channelEvents.actorMemberId))
    .where(
      and(
        eq(channelEvents.channelId, channelId),
        eq(threads.isPrivate, false),
        isNull(threads.deletedAt),
        visiblePost(ctx.actor.memberId),
        visibleEventSource,
        permitted,
        bound,
      ),
    )
    .orderBy(...order)
    .limit(limit);
  // 01 D-45: rewrite conversation links before the first line becomes plain text.
  const previews = await rewriteConversationLinksForPreview(
    ctx,
    rows.map(({ body }) => body),
  );
  // A posted event names a cloud Agent author like its post (01 T-07).
  const cloudAgentAuthor = await cloudAgentAuthors(
    ctx,
    rows.map((row) =>
      row.kind === "thread_posted" ? row.authorCloudAgentId : null,
    ),
  );
  const items: (ChannelEventItem & { key: FeedKey })[] = [];
  for (const { body, createdAt, authorCloudAgentId, ...row } of rows) {
    items.push({
      ...row,
      ...cloudAgentAuthor(
        row.kind === "thread_posted" ? authorCloudAgentId : null,
        row.authorAgent,
      ),
      sourceChannelName: row.sourceChannelName ?? "",
      firstLine: firstLine(previews.get(body) ?? body),
      postedAt: new Date(createdAt).toISOString(),
      key: { time: createdAt, created: createdAt, id: row.id },
    });
  }
  return items;
}

/**
 * An event of this channel named as a page cursor, only while the reader could
 * see it on the page (the same filter as channelEventPage).
 */
export async function channelEventKey(
  ctx: CommandContext,
  channelId: string,
  eventId: string,
): Promise<FeedKey | undefined> {
  const [row] = await ctx.db
    .select({
      id: channelEvents.id,
      createdAt: channelEvents.createdAt,
      threadId: channelEvents.threadId,
    })
    .from(channelEvents)
    .innerJoin(threads, eq(threads.id, channelEvents.threadId))
    .where(
      and(
        eq(channelEvents.id, eventId),
        eq(channelEvents.channelId, channelId),
        eq(threads.isPrivate, false),
        isNull(threads.deletedAt),
        visiblePost(ctx.actor.memberId),
        visibleEventSource,
      ),
    );
  if (row) await delegatedRead(ctx)?.require(row.threadId);
  return row && { time: row.createdAt, created: row.createdAt, id: row.id };
}
