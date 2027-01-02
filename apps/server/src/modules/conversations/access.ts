import type { Transaction } from "@work-system/db";
import { channelArchiveTimes } from "@work-system/db/schema/channel-directory";
import {
  channelAgents,
  channelMembers,
  channelReads,
  channels,
  notifications,
  threads,
} from "@work-system/db/schema/conversations";
import { dataChannelDisplay } from "@work-system/db/schema/table-comments";
import { isDataChannel } from "@work-system/protocol/data-channels";
import {
  and,
  count,
  eq,
  isNotNull,
  isNull,
  ne,
  or,
  type SQL,
  type SQLWrapper,
  sql,
} from "drizzle-orm";
import { delegatedRead, generatedPost } from "../../delegated-posts.ts";
import {
  type Actor,
  CloudAgentActor,
  type CommandContext,
  CommandError,
} from "../../registry.ts";
import { indexThreadBody } from "../../thread-body-parts.ts";
import { recordFileActivity } from "../file-comments/record-activity.ts";
import {
  type ProjectWrite,
  readProject,
  requireProject,
} from "../projects/access.ts";
import { readableChannelRdb } from "../structured-data/data-channel-access.ts";
import { recordChannelEvent } from "./channel-events.ts";
import { emitDmLatest } from "./dm-latest.ts";
import { projectFolderMains } from "./folder-main.ts";
import {
  activeChannelMemberCount,
  channelParticipants,
  participants,
} from "./people.ts";
import {
  type ChannelReadCursor,
  isUnreadAfterCursor,
  usesSeparateChannelReads,
} from "./read-cursor.ts";

export type Channel = typeof channels.$inferSelect;
export type Thread = typeof threads.$inferSelect;
export function missing(): never {
  throw new CommandError(
    "not_found",
    "This page doesn't exist or you don't have access.",
    404,
  );
}
export function denied(message = "Join the channel first."): never {
  throw new CommandError("forbidden", message, 403);
}
export function shareDestination(channel: Channel) {
  return ["workspace", "project", "dm", "group_dm", "self"].includes(
    channel.type,
  );
}
export const direct = (channel: Channel) =>
  ["dm", "group_dm", "self"].includes(channel.type);

export async function membership(
  db: Transaction,
  userId: string,
  channelId: string,
) {
  const [member] = await db
    .select()
    .from(channelMembers)
    .where(
      and(
        eq(channelMembers.channelId, channelId),
        eq(channelMembers.userId, userId),
      ),
    );
  return member;
}

export async function channelRead(
  db: Transaction,
  userId: string,
  channelId: string,
) {
  const [row] = await db
    .select()
    .from(channelReads)
    .where(
      and(
        eq(channelReads.channelId, channelId),
        eq(channelReads.userId, userId),
      ),
    );
  return row;
}

export async function readableChannel(
  db: Transaction,
  actor: Actor,
  channelId: string,
  pendingFile = false,
) {
  const [channel] = await db
    .select()
    .from(channels)
    .where(
      and(
        eq(channels.id, channelId),
        eq(channels.workspaceId, actor.workspaceId),
      ),
    );
  if (!channel) return null;
  if (actor instanceof CloudAgentActor) {
    // A project invitation covers its conversation channels only. A direct
    // chat, a file or a data channel never inherits the connector's access.
    if (channel.archived) return null;
    if (channel.type === "project") {
      if (!channel.projectId) return null;
    } else if (
      channel.projectId ||
      (channel.type !== "workspace" &&
        !(channel.type === "self" && channel.creatorId === actor.memberId))
    )
      return null;
  }
  if (channel.projectId) {
    const project = await readProject(db, actor, channel.projectId);
    if (!project || (actor instanceof CloudAgentActor && project.archived))
      return null;
  }
  if (
    isDataChannel(channel.type) &&
    !(await readableChannelRdb({ db, actor }, channel))
  )
    return null;
  if (direct(channel) && !(await membership(db, actor.memberId, channel.id)))
    return null;
  if (channel.type === "file" && !pendingFile) {
    const [visible] = await db
      .select({ id: threads.id })
      .from(threads)
      .where(
        and(
          eq(threads.channelId, channel.id),
          visiblePost(actor.memberId),
          isNull(threads.deletedAt),
        ),
      )
      .limit(1);
    if (!visible) return null;
  }
  return channel;
}

export function visibleChannel(db: Transaction, actor: Actor, id: string) {
  return readableChannel(db, actor, id, false);
}

export async function requireChannel(
  ctx: CommandContext,
  channelId: string,
  write: ProjectWrite = false,
) {
  const channel =
    (await readableChannel(
      ctx.db,
      ctx.actor,
      channelId,
      write &&
        channelId.startsWith("fc-") &&
        (
          await import("../file-comments/index.ts")
        ).isPostingFileChannel(ctx, channelId),
    )) ??
    (write && ctx.actor instanceof CloudAgentActor ? denied() : missing());
  if (
    write &&
    channel.type === "dm" &&
    (await participants(ctx, channel.id)).some((p) => !p.active)
  )
    denied("This member has been deactivated.");
  if (
    write &&
    isDataChannel(channel.type) &&
    !(await readableChannelRdb(ctx, channel))?.summary.my_role
  )
    denied("Join the database first.");
  const project =
    write && channel.projectId
      ? await requireProject(
          ctx,
          channel.projectId,
          write === true && channel.type === "project" ? "conversation" : write,
        )
      : undefined;
  if (
    write &&
    (channel.archived ||
      (channel.type !== "file" &&
        !isDataChannel(channel.type) &&
        (project?.agentRole ||
          !(await membership(ctx.db, ctx.actor.memberId, channel.id))) &&
        !(await cloudAgentJoined(ctx, channel.id))))
  )
    denied();
  return channel;
}

// An invited Agent writes through its own channel membership, including
// channels it joined on mention. Its connector may have joined other rooms.
async function cloudAgentJoined(ctx: CommandContext, channelId: string) {
  const { agentId, runId, workspaceId, memberId } = ctx.actor;
  const verified = ctx.authenticatedMentionAgent;
  if (
    !(ctx.actor instanceof CloudAgentActor) ||
    !agentId ||
    runId !== undefined ||
    verified?.agentId !== agentId ||
    verified.memberId !== memberId ||
    verified.workspaceId !== workspaceId
  )
    return false;
  const [joined] = await ctx.db
    .select({ channelId: channelAgents.channelId })
    .from(channelAgents)
    .where(
      and(
        eq(channelAgents.channelId, channelId),
        eq(channelAgents.cloudAgentId, agentId),
      ),
    );
  return Boolean(joined);
}

// Account-only actions, the read position and the notification level, stay
// open in an archived channel or project (01 C-10, D-37). A file comment pane
// has no participants: anyone who can read it keeps a read position (C-02).
export async function requireJoinedChannel(
  ctx: CommandContext,
  channelId: string,
) {
  const channel = await requireChannel(ctx, channelId);
  if (channel.type === "file" || isDataChannel(channel.type)) return channel;
  if (!(await membership(ctx.db, ctx.actor.memberId, channel.id))) denied();
  return channel;
}

// The RDB marker is inherited when any writer inserts a reply.
export function visibleDataReview(rdb: SQL, memberId: string | SQL) {
  return sql`(${rdb} is null or exists (
    select from work_system_internal.data_review_readers reader
    where reader.workspace_id = ${rdb} and reader.member_id = ${memberId}
  ))`;
}

// 05 NT-05, 08 DR-21, D-25: a data-activity notice stays visible only while
// the member can read at least one RDB target recorded on that notice.
export function visibleNotification(
  memberId: string | SQL,
  workspaceId: string | SQL,
  eventData: SQL | SQLWrapper = notifications.eventData,
) {
  return sql`(
    jsonb_typeof(${eventData}->'dataTargets') is distinct from 'array'
    or exists (
      select 1
      from jsonb_array_elements(${eventData}->'dataTargets') as target
      where coalesce(target->>'rdbId', '') ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'
        and (
          (
            (target->>'rdbId')::uuid = ${workspaceId}::uuid
            and exists (
              select 1 from work_system_internal.data_review_readers reader
              where reader.workspace_id = ${workspaceId}::uuid
                and reader.member_id = ${memberId}
            )
          ) or exists (
            select 1
            from work_system_internal.external_rdb er
            join work_system_internal.ws_member m
              on m.workspace_id = er.workspace_id
             and m.id = ${memberId}
             and m.active
            where er.workspace_id = ${workspaceId}::uuid
              and er.id = (target->>'rdbId')::uuid
              and er.archived_at is null
              and (
                not er.private
                or er.owner_id = ${memberId}
                or exists (
                  select 1 from work_system_internal.external_rdb_member em
                  where em.rdb_id = er.id and em.member_id = ${memberId}
                )
              )
              and (
                target->>'schemaName' is null
                or er.included_schemas @> jsonb_build_array(target->>'schemaName')
              )
          )
        )
    )
  )`;
}

// The ancestor check also protects reads of rows written by other thread-producing modules.
export function visiblePost(userId: string | SQL) {
  return and(
    sql`(not ${threads.isPrivate} or ${threads.authorId} = ${userId})`,
    sql`not exists (
    select 1 from ${threads} a where a.id = any(${threads.path}) and a.is_private and a.author_id <> ${userId})`,
    visibleDataReview(sql`${threads.dataReviewRdbId}`, userId),
  );
}

/** A display filter in addition to visiblePost. It never grants read access. */
export function sharedBranch(
  excludePrivateThreads?: boolean,
  isPrivate: SQLWrapper = threads.isPrivate,
  path: SQLWrapper = threads.path,
) {
  if (!excludePrivateThreads) return;
  return sql`(not ${isPrivate} and not exists (
    select 1 from ${threads} hidden where hidden.id = any(${path}) and hidden.is_private
  ))`;
}

export function hasVisibleContent(
  memberId: string,
  excludePrivateThreads?: boolean,
) {
  const visibleDescendant =
    sharedBranch(excludePrivateThreads, sql`d.is_private`, sql`d.path`) ??
    sql`
    (not d.is_private or d.author_id = ${memberId})
    and not exists (select 1 from ${threads} a where a.id = any(d.path) and a.is_private and a.author_id <> ${memberId})`;
  return sql`(${threads.deletedAt} is null or exists (
    select 1 from ${threads} d where ${threads.id} = any(d.path) and d.deleted_at is null
    and ${visibleDataReview(sql`d.data_review_rdb_id`, memberId)}
    and ${visibleDescendant}))`;
}

export async function findThread(
  ctx: CommandContext,
  threadId: string,
  excludePrivateThreads?: boolean,
) {
  const cloud = ctx.actor instanceof CloudAgentActor;
  const sharedOnly = cloud || excludePrivateThreads;
  const [t] = await ctx.db
    .select()
    .from(threads)
    .where(
      and(
        eq(threads.id, threadId),
        visiblePost(ctx.actor.memberId),
        sharedBranch(sharedOnly),
        cloud
          ? sql`(${threads.dataReviewRdbId} is null and not exists (
              select 1 from ${threads} a where a.id = any(${threads.path})
              and a.data_review_rdb_id is not null))`
          : undefined,
        hasVisibleContent(ctx.actor.memberId, sharedOnly),
      ),
    );
  if (!t || !(await visibleChannel(ctx.db, ctx.actor, t.channelId)))
    return null;
  return t;
}

export async function readThread(
  ctx: CommandContext,
  threadId: string,
  excludePrivateThreads?: boolean,
) {
  return (await findThread(ctx, threadId, excludePrivateThreads)) ?? missing();
}

export async function requireThread(
  ctx: CommandContext,
  threadId: string,
  access: "read" | "write" | "author" | "data-only" | "data-author" = "read",
) {
  let t = await readThread(ctx, threadId);
  if (access !== "read") {
    await requireChannel(
      ctx,
      t.channelId,
      access === "data-only" || access === "data-author" ? "data-only" : true,
    );
    await ctx.db
      .select({ id: threads.id })
      .from(threads)
      .where(eq(threads.id, t.id))
      .for("update");
    t = await readThread(ctx, threadId);
    if (t.deletedAt || t.type === "activity") missing();
    if (
      (access === "author" || access === "data-author") &&
      t.authorId !== ctx.actor.memberId
    )
      denied("Only the author can do that.");
  }
  return t;
}

async function dataDisplayMode(ctx: CommandContext, channelId: string) {
  const [preference] = await ctx.db
    .select({ mode: dataChannelDisplay.mode })
    .from(dataChannelDisplay)
    .where(
      and(
        eq(dataChannelDisplay.channelId, channelId),
        eq(dataChannelDisplay.memberId, ctx.actor.memberId),
      ),
    );
  return preference?.mode ?? "events";
}

export function channelDisplayName(
  channel: Pick<Channel, "name" | "type">,
  people: readonly { id: string; name: string; active: boolean }[],
  memberId: string,
) {
  const label = (p: { name: string; active: boolean }) =>
    p.name + (p.active ? "" : " (deactivated)");
  const others = people
    .filter((p) => p.id !== memberId)
    .map(label)
    .join(", ");
  return channel.type === "self"
    ? `${people[0]?.name ?? "Me"} (you)`
    : channel.type === "group_dm"
      ? channel.name || others || "Only you"
      : channel.type === "dm"
        ? others
        : channel.name;
}

function unreadChannelPost(
  memberId: string,
  cursor: ChannelReadCursor | typeof channelMembers | undefined,
) {
  return and(
    visiblePost(memberId),
    sql`${threads.authorId} is distinct from ${memberId}`,
    ne(threads.type, "activity"),
    isNotNull(threads.publishedAt),
    isNull(threads.deletedAt),
    cursor ? isUnreadAfterCursor(cursor) : undefined,
    or(isNull(threads.parentThreadId), eq(threads.sendToChannel, true)),
  );
}

// Only delegated badge reads need the generated contributors. Collect their
// IDs under the same cursor and visibility rules as the count, never bodies.
export function channelContributors(ctx: CommandContext) {
  return (
    delegatedRead(ctx)?.channelBadges && {
      answers: sql<
        string[] | null
      >`array_agg(${threads.id}) filter (where ${generatedPost})`,
    }
  );
}

type ChannelTotal = { total: number; answers?: string[] | null };

// Check all rooms together, including repeated notices for one answer.
export async function visibleChannelTotals(
  ctx: CommandContext,
  entries: (ChannelTotal | undefined)[],
) {
  const access = delegatedRead(ctx);
  if (access?.channelBadges)
    await access.check(entries.flatMap((entry) => entry?.answers ?? []));
  return (entry?: ChannelTotal) =>
    (entry?.total ?? 0) -
    (entry?.answers?.filter((id) => access?.hidden(id)).length ?? 0);
}

// The caller supplies visible channels. Keep memberships with zero posts and
// never use channel_members as the read position of a file or data pane.
export async function memberChannelReads(
  ctx: CommandContext,
  visible: Channel[],
) {
  const ids = visible
    .filter((c) => !usesSeparateChannelReads(c.type))
    .map((c) => c.id);
  const rows = await ctx.db
    .select({
      member: channelMembers,
      total: count(threads.id),
      ...channelContributors(ctx),
    })
    .from(channelMembers)
    .innerJoin(channels, eq(channels.id, channelMembers.channelId))
    .leftJoin(
      threads,
      and(
        eq(threads.channelId, channelMembers.channelId),
        ne(channels.type, "self"),
        unreadChannelPost(ctx.actor.memberId, channelMembers),
      ),
    )
    .where(
      and(
        eq(channelMembers.userId, ctx.actor.memberId),
        eq(channels.workspaceId, ctx.actor.workspaceId),
        sql`${channelMembers.channelId} = any(${sql.param(ids)}::text[])`,
      ),
    )
    .groupBy(channelMembers.channelId, channelMembers.userId);
  const visibleCount = await visibleChannelTotals(ctx, rows);
  return new Map(
    rows.map((row) => [
      row.member.channelId,
      { member: row.member, unreadCount: visibleCount(row) },
    ]),
  );
}

export function unreadChannelNotification(
  memberId: string,
  mentionsOnly: boolean,
) {
  return and(
    visiblePost(memberId),
    isNull(threads.deletedAt),
    eq(notifications.userId, memberId),
    eq(notifications.read, false),
    sql`${notifications.type} not in ('reaction','share')`,
    mentionsOnly ? eq(notifications.type, "mention") : undefined,
  );
}

// Only look up authorized, currently archived rooms. A missing record
// means the archive date is unknown, including for older workspaces.
export async function recordedArchiveTimes(
  ctx: CommandContext,
  rooms: readonly Pick<Channel, "id" | "archived">[],
) {
  const ids = rooms.filter((room) => room.archived).map((room) => room.id);
  const times = new Map<string, string>();
  if (!ids.length) return times;
  const rows = await ctx.db
    .select()
    .from(channelArchiveTimes)
    .where(
      sql`${channelArchiveTimes.channelId} = any(${sql.param(ids)}::text[])`,
    );
  for (const row of rows)
    times.set(row.channelId, row.archivedAt.toISOString());
  return times;
}

export async function channelView(
  ctx: CommandContext,
  channel: Channel,
  includeParticipants = false,
) {
  const separateReads = usesSeparateChannelReads(channel.type);
  const member = separateReads
    ? undefined
    : await membership(ctx.db, ctx.actor.memberId, channel.id);
  const readCursor = separateReads
    ? await channelRead(ctx.db, ctx.actor.memberId, channel.id)
    : member;
  const project = channel.projectId
    ? await readProject(ctx.db, ctx.actor, channel.projectId)
    : null;
  const [folderMain] =
    channel.type === "project" && channel.projectId && !channel.archived
      ? await projectFolderMains(ctx, channel.projectId, [channel.folderPath])
      : [];
  const joined = isDataChannel(channel.type)
    ? !!(await readableChannelRdb(ctx, channel))?.summary.my_role
    : channel.type === "file"
      ? !!project?.role
      : !!member;
  const contributors = channelContributors(ctx);
  const [unread] =
    (readCursor || separateReads) && channel.type !== "self"
      ? await ctx.db
          .select({ total: count(), ...contributors })
          .from(threads)
          .where(
            and(
              eq(threads.channelId, channel.id),
              unreadChannelPost(ctx.actor.memberId, readCursor),
            ),
          )
      : [];
  const people =
    direct(channel) || includeParticipants
      ? await channelParticipants(ctx, channel)
      : undefined;
  const memberCount =
    people?.length ?? (await activeChannelMemberCount(ctx, channel.id));
  const [unseen] = member
    ? await ctx.db
        .select({ total: count(), ...contributors })
        .from(notifications)
        .innerJoin(threads, eq(threads.id, notifications.threadId))
        .where(
          and(
            eq(threads.channelId, channel.id),
            unreadChannelNotification(
              ctx.actor.memberId,
              !direct(channel) || member.notificationLevel === "muted",
            ),
          ),
        )
    : [];
  const visibleCount = await visibleChannelTotals(ctx, [unread, unseen]);
  return channelProjection(ctx, channel, {
    archivedAt: channel.archived
      ? (await recordedArchiveTimes(ctx, [channel])).get(channel.id)
      : undefined,
    member,
    readCursor,
    project,
    isMain: folderMain?.id === channel.id,
    joined,
    people,
    memberCount,
    unreadCount: visibleCount(unread),
    unreadNotifications: visibleCount(unseen),
    subChannelDisplay:
      (channel.type === "schema" || channel.type === "rdb") && joined
        ? await dataDisplayMode(ctx, channel.id)
        : member?.subChannelDisplay,
  });
}

// Both the directory and individual reads expose the same channel fields.
export function channelProjection(
  ctx: CommandContext,
  channel: Channel,
  {
    member,
    readCursor = member,
    archivedAt,
    project,
    isMain,
    joined = !!member,
    people = [],
    memberCount,
    unreadCount,
    unreadNotifications,
    subChannelDisplay = member?.subChannelDisplay,
  }: {
    member: typeof channelMembers.$inferSelect | undefined;
    readCursor?: ChannelReadCursor;
    archivedAt?: string;
    project: Awaited<ReturnType<typeof readProject>> | null;
    isMain: boolean;
    joined?: boolean;
    people?: Awaited<ReturnType<typeof participants>>;
    memberCount: number;
    unreadCount: number;
    unreadNotifications: number;
    subChannelDisplay?: typeof channelMembers.$inferSelect.subChannelDisplay;
  },
) {
  const separateReads = usesSeparateChannelReads(channel.type);
  return {
    ...channel,
    ...(channel.archived && archivedAt && { archivedAt }),
    name: channelDisplayName(channel, people, ctx.actor.memberId),
    ...(channel.type === "group_dm" && { groupName: channel.name }),
    isMain,
    participants: people,
    unreadNotifications,
    // The same conditions as requireChannel(write): a project channel also
    // needs the member's repository access (02 P-06, 03 PJ-20).
    canPost:
      joined &&
      (!channel.projectId ||
        (!!project?.role && project.access === "granted")) &&
      !project?.archived &&
      !channel.archived &&
      !(channel.type === "dm" && people.some((p) => !p.active)),
    subChannelDisplay: subChannelDisplay ?? "events",
    notificationLevel:
      channel.type === "dm" || channel.type === "group_dm"
        ? member?.notificationLevel === "muted"
          ? "muted"
          : "all"
        : (member?.notificationLevel ?? "mentions"),
    memberCount,
    joined,
    // The column reads as Postgres text ("2026-12-02 03:01:02.123+00"). The
    // web sends this value back as thread.listInChannel around.at
    // (z.iso.datetime) and compares it with Date.parse, so it goes out as ISO.
    lastReadAt: readCursor
      ? new Date(readCursor.lastReadAt).toISOString()
      : null,
    lastReadCreatedAt: readCursor?.lastReadCreatedAt
      ? new Date(readCursor.lastReadCreatedAt).toISOString()
      : null,
    lastReadId: readCursor?.lastReadId ?? null,
    lastReadExclusive: readCursor?.lastReadExclusive ?? false,
    unread: unreadCount > 0,
    // C-02, DC-03: comment panes use the unread boundary without a channel count.
    unreadCount: separateReads ? 0 : unreadCount,
  };
}

export async function emitThread(
  ctx: CommandContext,
  thread: Thread,
  action: string,
  // Reactions and share counts don't change what a DM row shows (05 DM-26).
  latestChanged = action !== "reaction.changed",
) {
  if (thread.isPrivate && !thread.authorId) return;
  if (action === "thread.created")
    await indexThreadBody(ctx.db, thread.id, thread.body);
  if (!thread.dataReviewRdbId) {
    await recordFileActivity(ctx, thread, action);
    await recordChannelEvent(ctx, thread, action);
  }
  await ctx.emit(
    action,
    { channelId: thread.channelId, threadId: thread.id },
    thread.isPrivate && thread.authorId
      ? { type: "member", id: thread.authorId }
      : { type: "thread", id: thread.id },
  );
  if (latestChanged) await emitDmLatest(ctx, thread);
}
