import { members, user } from "@work-system/db/schema/account";
import {
  channelMembers,
  channelReads,
  channels,
  conversationPreferences,
  notifications,
  savedThreads,
  threadFollows,
  threads,
} from "@work-system/db/schema/conversations";
import { projects } from "@work-system/db/schema/projects";
import { conversationCommands as c } from "@work-system/protocol/conversations";
import { isDataChannel } from "@work-system/protocol/data-channels";
import { and, count, desc, eq, inArray, isNull, ne, sql } from "drizzle-orm";
import { delegatedRead } from "../../delegated-posts.ts";
import {
  type CommandContext,
  CommandError,
  type Registry,
} from "../../registry.ts";
import {
  channelDisplayName,
  direct,
  memberChannelReads,
  missing,
  requireJoinedChannel,
  requireThread,
  sharedBranch,
  visibleNotification,
  visiblePost,
} from "./access.ts";
import { setFollow } from "./activity.ts";
import { feedViews } from "./feed-views.ts";
import { channelLocationLabel } from "./location.ts";
import { notificationViews } from "./notification-views.ts";
import { markThreadRead } from "./reply-reads.ts";
import { accessibleChannels, type InboxFilter, scope } from "./scope.ts";
import { postedAt } from "./threads.ts";
import { notTranscriptReply } from "./transcript-views.ts";
import { countsForUnread, unreadThreads } from "./unread.ts";

const ok = { ok: true } as const;
const changed = (ctx: CommandContext, type: string) =>
  ctx.emit(type, {}, { type: "member", id: ctx.actor.memberId });

// Both feeds need a visible descendant. Only the unread feed also needs a
// counted notice, which can be on the followed post itself or any descendant.
async function followedBranches(
  ctx: CommandContext,
  filter: "all" | "unread",
  view: InboxFilter,
  page?: { offset: number; limit: number },
) {
  const { memberId, workspaceId } = ctx.actor;
  const visible = await scope(ctx, view);
  const allowed = await delegatedRead(ctx)?.followed(visible);
  // Test membership against visible posts below. Keeping this set independent
  // of each follow avoids rescanning notifications when statistics are stale.
  const unread =
    filter === "unread"
      ? sql`and bool_or(p.id in (
          select n.thread_id from ${notifications} n
          join ${threads} t on t.id = n.thread_id
          where n.user_id = ${memberId} and not n.read
            ${view.excludeRunEvents ? sql`and n.type <> 'agent_run'` : sql``}
            and t.channel_id in (select distinct channel_id from followed)
            and ${countsForUnread(memberId, sql`n.type`, sql`t.channel_id`)}
            and ${visibleNotification(memberId, workspaceId, sql`n.event_data`)}
        ))`
      : sql``;

  // Each post's path plus its own ID is indexed by depth, starting at one.
  // Project only depths that have a candidate in this root. Materialize that
  // narrow projection so a bad follow estimate cannot repeat the expansion
  // and full-path visibility checks for each branch on a page.
  return sql`(
    with active as (
      select thread_id from ${threadFollows} where user_id = ${memberId} and following
    ), followed as (
      select ${threads.id}, ${threads.channelId}, ${threads.rootId},
        cardinality(${threads.path}) + 1 as depth
      from ${threads}
      where ${threads.id} = any(array(select thread_id from active))
        and ${and(visible, allowed)}
        and (
          select bool_or(parent.id in (select thread_id from active))
          from unnest(${threads.path}) parent(id)
        ) is not true
    ), roots as (
      select root_id, array_agg(distinct depth) as depths
      from followed group by root_id
    ), posts as materialized (
      select id, channel_id, root_id, ${postedAt} as posted_at,
        (array_append(path, id))[unnest(roots.depths)] as branch_id
      from ${threads} join roots using (root_id)
      where ${threads.deletedAt} is null and ${and(visiblePost(memberId), sharedBranch(view.excludePrivateThreads), allowed)}
    )
    select f.id, max(p.posted_at) as latest
    from followed f join posts p
      on p.branch_id = f.id and p.root_id = f.root_id and p.channel_id = f.channel_id
    group by f.id
    having bool_or(p.id <> f.id) ${unread}
    ${page ? sql`order by latest desc, f.id limit ${page.limit} offset ${page.offset}` : sql``}
  ) branches`;
}

async function listFollowed(
  ctx: CommandContext,
  filter: "all" | "unread",
  offset: number,
  limit: number,
  view: InboxFilter,
) {
  // Page the narrow result before fetching bodies, then restore the page order.
  const items = await ctx.db
    .select({ row: threads })
    .from(threads)
    .innerJoin(
      await followedBranches(ctx, filter, view, { offset, limit }),
      sql`branches.id = ${threads.id}`,
    )
    .orderBy(sql`branches.latest desc`, threads.id);
  return feedViews(
    ctx,
    items.map((i) => i.row),
    view,
  );
}
async function sentScope(ctx: CommandContext, view: InboxFilter) {
  return and(
    await scope(ctx, view),
    eq(threads.authorId, ctx.actor.memberId),
    isNull(threads.authorAgent),
    notTranscriptReply,
    // A cloud Agent's posts aren't its connector's sent posts (P-249).
    isNull(threads.authorCloudAgentId),
    ne(threads.type, "activity"),
  );
}
export function registerHome(registry: Registry) {
  for (const [definition, following] of [
    [c.follow, true],
    [c.unfollow, false],
  ] as const)
    registry.register(definition, async ({ threadId }, ctx) => {
      await requireThread(ctx, threadId);
      await setFollow(ctx, threadId, ctx.actor.memberId, following);
      await changed(ctx, "follow.updated");
      return ok;
    });
  registry.register(c.followed, (input, ctx) =>
    listFollowed(ctx, input.filter, input.offset, input.limit, input),
  );
  registry.register(c.sentChannels, async (view, ctx) => {
    const rows = await ctx.db
      .selectDistinct({
        id: channels.id,
        name: channels.name,
        type: channels.type,
        rdbId: channels.rdbId,
        project: projects.name,
      })
      .from(threads)
      .innerJoin(channels, eq(channels.id, threads.channelId))
      .leftJoin(
        projects,
        and(
          eq(projects.id, channels.projectId),
          eq(projects.workspaceId, ctx.actor.workspaceId),
        ),
      )
      .where(await sentScope(ctx, view));
    const dmIds = rows
      .filter(
        (room) =>
          room.type === "dm" ||
          room.type === "self" ||
          room.type === "group_dm",
      )
      .map((room) => room.id);
    const people = dmIds.length
      ? await ctx.db
          .select({
            channelId: channelMembers.channelId,
            id: members.id,
            name: user.name,
            active: members.active,
          })
          .from(channelMembers)
          .innerJoin(members, eq(members.id, channelMembers.userId))
          .innerJoin(user, eq(user.id, members.id))
          .where(
            and(
              eq(members.workspaceId, ctx.actor.workspaceId),
              inArray(channelMembers.channelId, dmIds),
            ),
          )
          .orderBy(user.name, user.id)
      : [];
    const byChannel = new Map<string, typeof people>();
    for (const person of people) {
      const group = byChannel.get(person.channelId);
      if (group) group.push(person);
      else byChannel.set(person.channelId, [person]);
    }
    const labeled = await Promise.all(
      rows.map(async (room) => {
        const name = channelDisplayName(
          room,
          byChannel.get(room.id) ?? [],
          ctx.actor.memberId,
        );
        return {
          id: room.id,
          name: await channelLocationLabel(ctx, room, name, room.project),
        };
      }),
    );
    return labeled.sort(
      (a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id),
    );
  });
  registry.register(
    c.sent,
    async ({ before, offset, limit, channelId, privateOnly, ...view }, ctx) => {
      // The original timestamp only breaks ties. Public views no longer expose it.
      const [cursor] = before
        ? await ctx.db
            .select({ createdAt: threads.createdAt })
            .from(threads)
            .innerJoin(channels, eq(threads.channelId, channels.id))
            .where(
              and(
                eq(threads.id, before.id),
                eq(threads.authorId, ctx.actor.memberId),
                eq(channels.workspaceId, ctx.actor.workspaceId),
              ),
            )
        : [];
      if (before && !cursor) missing();
      const rows = await ctx.db
        .select()
        .from(threads)
        .where(
          and(
            await sentScope(ctx, view),
            channelId ? eq(threads.channelId, channelId) : undefined,
            privateOnly ? eq(threads.isPrivate, true) : undefined,
            before && cursor
              ? sql`(${postedAt}, ${threads.createdAt}, ${threads.id}) < (${before.postedAt}::timestamptz, ${cursor.createdAt}::timestamptz, ${before.id})`
              : undefined,
          ),
        )
        .orderBy(desc(postedAt), desc(threads.createdAt), desc(threads.id))
        .offset(before ? 0 : offset)
        .limit(limit);
      return feedViews(ctx, rows, view);
    },
  );
  registry.register(c.savedCount, async (view, ctx) => {
    const [result] = await ctx.db
      .select({ count: count() })
      .from(savedThreads)
      .innerJoin(threads, eq(threads.id, savedThreads.threadId))
      .where(
        and(
          await scope(ctx, view),
          eq(savedThreads.userId, ctx.actor.memberId),
          eq(savedThreads.completed, false),
        ),
      );
    return { count: result?.count ?? 0 };
  });
  registry.register(c.later, async ({ offset, limit, state, ...view }, ctx) => {
    const rows = await ctx.db
      .select({ row: threads })
      .from(savedThreads)
      .innerJoin(threads, eq(threads.id, savedThreads.threadId))
      .where(
        and(
          await scope(ctx, view),
          eq(savedThreads.userId, ctx.actor.memberId),
          eq(savedThreads.completed, state === "completed"),
        ),
      )
      .orderBy(desc(savedThreads.savedAt), threads.id)
      .offset(offset)
      .limit(limit);
    return feedViews(
      ctx,
      rows.map((r) => r.row),
      view,
    );
  });
  registry.register(c.save, async ({ threadId }, ctx) => {
    const t = await requireThread(ctx, threadId);
    if (!t.deletedAt)
      await ctx.db
        .insert(savedThreads)
        .values({ userId: ctx.actor.memberId, threadId })
        .onConflictDoNothing();
    await changed(ctx, "later.updated");
    return ok;
  });
  registry.register(c.unsave, async ({ threadId }, ctx) => {
    await ctx.db
      .delete(savedThreads)
      .where(
        and(
          eq(savedThreads.threadId, threadId),
          eq(savedThreads.userId, ctx.actor.memberId),
        ),
      );
    await changed(ctx, "later.updated");
    return ok;
  });
  registry.register(c.complete, async ({ threadId, completed }, ctx) => {
    await requireThread(ctx, threadId);
    await ctx.db
      .update(savedThreads)
      .set({ completed })
      .where(
        and(
          eq(savedThreads.threadId, threadId),
          eq(savedThreads.userId, ctx.actor.memberId),
        ),
      );
    await changed(ctx, "later.updated");
    return ok;
  });
  registry.register(c.getNotice, async ({ id, excludeRunEvents }, ctx) => {
    const [row] = await ctx.db
      .select({ note: notifications, thread: threads })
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
          eq(notifications.id, id),
          excludeRunEvents ? ne(notifications.type, "agent_run") : undefined,
        ),
      );
    if (!row) missing();
    const [view] = await notificationViews(ctx, [
      { note: row.note, row: row.thread },
    ]);
    return view ?? missing();
  });
  registry.register(
    c.deliveredUnread,
    async ({ ids, excludeRunEvents }, ctx) => {
      const rows = await ctx.db
        .select({ id: notifications.id })
        .from(notifications)
        .innerJoin(threads, eq(threads.id, notifications.threadId))
        .where(
          and(
            await scope(ctx, { excludeRunEvents }),
            visibleNotification(
              ctx.actor.memberId,
              ctx.actor.workspaceId,
              notifications.eventData,
            ),
            eq(notifications.userId, ctx.actor.memberId),
            inArray(notifications.id, ids),
            eq(notifications.read, false),
            excludeRunEvents ? ne(notifications.type, "agent_run") : undefined,
          ),
        );
      return { ids: rows.map((row) => row.id) };
    },
  );
  registry.register(
    c.notifications,
    async ({ offset, limit, filter, before, ...view }, ctx) => {
      const rows = await ctx.db
        .select({ note: notifications, row: threads })
        .from(notifications)
        .innerJoin(threads, eq(threads.id, notifications.threadId))
        .where(
          and(
            await scope(ctx, view),
            view.excludeRunEvents
              ? ne(notifications.type, "agent_run")
              : undefined,
            visibleNotification(
              ctx.actor.memberId,
              ctx.actor.workspaceId,
              notifications.eventData,
            ),
            eq(notifications.userId, ctx.actor.memberId),
            before
              ? sql`(${notifications.createdAt},${notifications.id}) < (${before.at}::timestamptz,${before.id})`
              : undefined,
            filter === "unread" ? eq(notifications.read, false) : undefined,
          ),
        )
        .orderBy(desc(notifications.createdAt), desc(notifications.id))
        .offset(offset)
        .limit(limit);
      return notificationViews(ctx, rows, view);
    },
  );
  for (const [definition, read] of [
    [c.readNotes, true],
    [c.unreadNotes, false],
  ] as const)
    registry.register(definition, async ({ ids }, ctx) => {
      await ctx.db
        .update(notifications)
        .set({ read })
        .where(
          and(
            eq(notifications.userId, ctx.actor.memberId),
            inArray(notifications.id, ids),
          ),
        );
      await changed(ctx, "notification.updated");
      return ok;
    });
  registry.register(
    c.readThread,
    ({ threadId, lastVisibleReplyId, detailNoticeKeys, ...filter }, ctx) =>
      markThreadRead(
        ctx,
        threadId,
        lastVisibleReplyId,
        detailNoticeKeys,
        filter,
      ),
  );
  registry.register(c.readAll, async (_, ctx) => {
    const ids = (await accessibleChannels(ctx)).map((c) => c.id);
    await ctx.db
      .update(channelMembers)
      .set({
        lastReadAt: sql`now()`,
        lastReadCreatedAt: null,
        lastReadId: null,
        lastReadExclusive: false,
      })
      .where(
        and(
          eq(channelMembers.userId, ctx.actor.memberId),
          inArray(channelMembers.channelId, ids),
        ),
      );
    if (ids.length)
      await ctx.db
        .update(channelReads)
        .set({
          lastReadAt: sql`now()`,
          lastReadCreatedAt: null,
          lastReadId: null,
          lastReadExclusive: false,
        })
        .where(
          and(
            eq(channelReads.userId, ctx.actor.memberId),
            inArray(channelReads.channelId, ids),
          ),
        );
    await ctx.db
      .update(notifications)
      .set({ read: true })
      .where(eq(notifications.userId, ctx.actor.memberId));
    await changed(ctx, "read.updated");
    return ok;
  });
  registry.register(c.setLevel, async ({ channelId, level }, ctx) => {
    const channel = await requireJoinedChannel(ctx, channelId);
    // 05 NS-02, UR-11, UR-12: self, file, and data channels have no notification level.
    if (
      channel.type === "self" ||
      channel.type === "file" ||
      isDataChannel(channel.type)
    )
      throw new CommandError(
        "invalid_input",
        "Notification settings are not available for this channel.",
      );
    // 05 NS-02: DM and group DM notification level is 'all' (on) or 'muted'.
    const nextLevel =
      direct(channel) && level === "mentions" ? ("all" as const) : level;
    await ctx.db
      .update(channelMembers)
      .set({ notificationLevel: nextLevel })
      .where(
        and(
          eq(channelMembers.channelId, channelId),
          eq(channelMembers.userId, ctx.actor.memberId),
        ),
      );
    await changed(ctx, "channel.memberUpdated");
    return ok;
  });
  registry.register(c.preferences, async (_, ctx) => {
    const [row] = await ctx.db
      .select()
      .from(conversationPreferences)
      .where(eq(conversationPreferences.userId, ctx.actor.memberId));
    return row ?? { sendKey: "enter" as const, banner: "all" as const };
  });
  registry.register(c.setBanner, async ({ banner }, ctx) => {
    await ctx.db
      .insert(conversationPreferences)
      .values({ userId: ctx.actor.memberId, banner })
      .onConflictDoUpdate({
        target: conversationPreferences.userId,
        set: { banner },
      });
    await changed(ctx, "preference.updated");
    return ok;
  });
  registry.register(c.summary, async (view, ctx) => {
    const { unseen, unreadThreadIds } = await unreadThreads(ctx, view);
    const channels = await accessibleChannels(ctx);
    const reads = await memberChannelReads(ctx, channels);
    const notesByChannel = new Map<string, number>();
    for (const { channelId, counted } of unseen) {
      if (counted)
        notesByChannel.set(channelId, (notesByChannel.get(channelId) ?? 0) + 1);
    }
    const unreadChannelIds: string[] = [];
    const counts = [];
    let home = 0,
      dm = 0;
    for (const channel of channels) {
      const notes = notesByChannel.get(channel.id) ?? 0;
      const isDirect = direct(channel);
      if (isDirect) dm += notes;
      else home += notes;
      // Count notices even for unjoined channels and file/data panes (UR-11, UR-12).
      const read = reads.get(channel.id);
      if (!read) continue;
      const muted = read.member.notificationLevel === "muted";
      const unread =
        muted && !isDirect
          ? notes > 0
          : read.unreadCount > 0 || (isDirect && notes > 0);
      if (unread) unreadChannelIds.push(channel.id);
      counts.push({
        channelId: channel.id,
        count: muted ? notes : read.unreadCount,
      });
    }
    const [followed] = await ctx.db
      .select({ count: count() })
      .from(await followedBranches(ctx, "unread", view));
    return {
      channels: counts,
      unreadThreadIds: [...unreadThreadIds],
      unreadChannelIds,
      notifications: unseen.length,
      threads: followed?.count ?? 0,
      home,
      dm,
      dock: home + dm,
    };
  });
}
