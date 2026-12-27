import { channelArchiveTimes } from "@work-system/db/schema/channel-directory";
import { cloudAgents } from "@work-system/db/schema/cloud-agents";
import {
  channelAgents,
  channelMembers,
  channels,
  notifications,
  threads,
} from "@work-system/db/schema/conversations";
import {
  projectMembers,
  repositoryGrants,
} from "@work-system/db/schema/projects";
import { dataChannelDisplay } from "@work-system/db/schema/table-comments";
import { conversationCommands as c } from "@work-system/protocol/conversations";
import { isDataChannel } from "@work-system/protocol/data-channels";
import {
  and,
  count,
  eq,
  exists,
  inArray,
  isNull,
  ne,
  or,
  sql,
} from "drizzle-orm";
import {
  type CommandContext,
  CommandError,
  type Registry,
} from "../../registry.ts";
import { listProjects, requireProject } from "../projects/access.ts";
import {
  dataChannelTarget,
  tableChannelTarget,
} from "../structured-data/table-comments.ts";
import {
  type Channel,
  channelProjection,
  channelView,
  denied,
  direct,
  memberChannelReads,
  readableChannel,
  requireChannel,
  unreadChannelNotification,
  visibleChannel,
  visiblePost,
} from "./access.ts";
import { managesChannel, requireChannelManager } from "./channel-manager.ts";
import { childFeedChannels } from "./child-feed.ts";
import {
  isFirstProjectFolderChannel,
  projectFolderMains,
  projectParentChannels,
} from "./folder-main.ts";
import { addGroupMembers, leaveGroup, updateGroup } from "./group-direct.ts";
import { participants, workspacePeople } from "./people.ts";

async function projectFamily(ctx: CommandContext, channel: Channel) {
  if (channel.type !== "project" || !channel.projectId) return undefined;
  const parents = await projectParentChannels(
    ctx,
    channel.projectId,
    channel.folderPath,
  );
  const child = childFeedChannels(ctx, channel);
  const children = child
    ? await ctx.db
        .select({ id: child.id, name: child.name })
        .from(child)
        .where(
          or(
            ne(child.type, "file"),
            exists(
              ctx.db
                .select({ id: threads.id })
                .from(threads)
                .where(
                  and(
                    eq(threads.channelId, child.id),
                    visiblePost(ctx.actor.memberId),
                    isNull(threads.deletedAt),
                  ),
                ),
            ),
          ),
        )
        .orderBy(child.name, child.id)
    : [];
  return { parents: parents.map(({ id, name }) => ({ id, name })), children };
}

function nameTaken(): never {
  throw new CommandError(
    "name_taken",
    "A channel with this name already exists.",
    409,
  );
}

// Channel names don't repeat among workspace channels or within one project,
// ignoring case and including archived channels (01 C-05).
async function nameInUse(ctx: CommandContext, channel: Channel, name: string) {
  const [other] = await ctx.db
    .select({ id: channels.id })
    .from(channels)
    .where(
      and(
        eq(channels.workspaceId, channel.workspaceId),
        or(eq(channels.type, "workspace"), eq(channels.type, "project")),
        channel.projectId
          ? eq(channels.projectId, channel.projectId)
          : isNull(channels.projectId),
        sql`lower(${channels.name}) = lower(${name})`,
        ne(channels.id, channel.id),
      ),
    )
    .limit(1);
  return !!other;
}

function uniqueViolation(err: unknown) {
  return (
    err instanceof Error &&
    !!err.cause &&
    typeof err.cause === "object" &&
    "code" in err.cause &&
    err.cause.code === "23505"
  );
}

/**
 * People who may be in a channel (01 C-02, C-08): active members, and for a
 * project channel the project members whose repository access is granted.
 * No one joins while their access is pending (02 P-06).
 */
async function eligiblePeople(ctx: CommandContext, channel: Channel) {
  const people = new Set((await workspacePeople(ctx)).map((p) => p.id));
  if (!channel.projectId) return people;
  const inProject = await ctx.db
    .select({ id: projectMembers.userId })
    .from(projectMembers)
    .innerJoin(
      repositoryGrants,
      and(
        eq(repositoryGrants.projectId, projectMembers.projectId),
        eq(repositoryGrants.memberId, projectMembers.userId),
        eq(repositoryGrants.state, "granted"),
      ),
    )
    .where(eq(projectMembers.projectId, channel.projectId));
  return new Set(inProject.map((row) => row.id).filter((id) => people.has(id)));
}

export async function ensureDefaultChannel(
  ctx: CommandContext,
  projectId: string | null = null,
  memberIds = [ctx.actor.memberId],
) {
  const [created] = await ctx.db
    .insert(channels)
    .values({
      id: crypto.randomUUID(),
      workspaceId: ctx.actor.workspaceId,
      type: projectId ? "project" : "workspace",
      name: "general",
      creatorId: ctx.actor.memberId,
      projectId,
      isDefault: true,
    })
    .onConflictDoNothing()
    .returning({ id: channels.id });
  const [channel] = await ctx.db
    .select()
    .from(channels)
    .where(
      and(
        eq(channels.workspaceId, ctx.actor.workspaceId),
        eq(channels.isDefault, true),
        projectId
          ? eq(channels.projectId, projectId)
          : isNull(channels.projectId),
      ),
    );
  if (!channel) throw new Error("Default channel could not be initialized.");
  if (memberIds.length && (projectId !== null || created))
    await ctx.db
      .insert(channelMembers)
      .values(memberIds.map((userId) => ({ channelId: channel.id, userId })))
      .onConflictDoNothing();
  return channel;
}

export function registerChannels(registry: Registry) {
  registry.onVisibility(
    "channel",
    async (db, actor, id) => !!(await visibleChannel(db, actor, id)),
  );
  // A thread event reaches whoever can read that thread now (05 DM-06·DM-16).
  // A file channel stays readable here after its last comment is deleted, so
  // that deletion still reaches open files and Drawers (07 CC-05).
  registry.onVisibility("thread", async (db, actor, id) => {
    const [post] = await db
      .select({ channelId: threads.channelId })
      .from(threads)
      .where(and(eq(threads.id, id), visiblePost(actor.memberId)));
    return !!post && !!(await readableChannel(db, actor, post.channelId, true));
  });
  registry.onMemberJoined(async (ctx) => {
    await ensureDefaultChannel(ctx);
  });

  registry.register(
    c.createChannel,
    async ({ name, description, projectId, folderPath }, ctx) => {
      if (projectId) {
        await requireProject(ctx, projectId, true);
      } else if (folderPath)
        throw new CommandError(
          "invalid_input",
          "Choose a project for this folder.",
        );
      const isMain = projectId
        ? await isFirstProjectFolderChannel(ctx, projectId, folderPath)
        : false;
      const [channel] = await ctx.db
        .insert(channels)
        .values({
          id: crypto.randomUUID(),
          workspaceId: ctx.actor.workspaceId,
          type: projectId ? "project" : "workspace",
          projectId,
          name,
          description,
          folderPath,
          isMain,
          creatorId: ctx.actor.memberId,
        })
        .onConflictDoNothing()
        .returning();
      if (!channel)
        throw new CommandError(
          "name_taken",
          "A channel with this name already exists.",
          409,
        );
      await ctx.db
        .insert(channelMembers)
        .values({ channelId: channel.id, userId: ctx.actor.memberId });
      await ctx.emit(
        "channel.created",
        { channelId: channel.id },
        { type: "channel", id: channel.id },
      );
      return channelView(ctx, channel);
    },
  );

  registry.register(c.listChannels, async ({ joinedOnly, archived }, ctx) => {
    // Only ordinary rooms belong in this directory. listProjects uses the
    // same visibility, membership and repository grants as readProject.
    const candidates = await ctx.db
      .select()
      .from(channels)
      .where(
        and(
          eq(channels.workspaceId, ctx.actor.workspaceId),
          inArray(channels.type, ["workspace", "project"]),
          archived ? undefined : eq(channels.archived, false),
        ),
      )
      .orderBy(channels.folderPath, channels.createdAt, channels.id);
    const projects = new Map(
      (candidates.some((c) => c.projectId)
        ? [
            ...(await listProjects(ctx, false, false)),
            ...(await listProjects(ctx, true, false)),
          ]
        : []
      ).map((project) => [project.id, project]),
    );
    const visible = candidates.filter(
      (c) => !c.projectId || projects.has(c.projectId),
    );
    const reads = await memberChannelReads(ctx, visible);
    const rooms = joinedOnly ? visible.filter((c) => reads.has(c.id)) : visible;
    if (!rooms.length) return [];

    // Use one array parameter, even for very large directories.
    const roomIds = rooms.map((c) => c.id);
    const archivedIds = rooms
      .filter((room) => room.archived)
      .map((room) => room.id);
    const archiveTimes = new Map<string, string>();
    if (archivedIds.length) {
      const dates = await ctx.db
        .select()
        .from(channelArchiveTimes)
        .where(
          sql`${channelArchiveTimes.channelId} = any(${sql.param(archivedIds)}::text[])`,
        );
      for (const row of dates)
        archiveTimes.set(row.channelId, row.archivedAt.toISOString());
    }
    const members = await ctx.db
      .select({ id: channelMembers.channelId, total: count() })
      .from(channelMembers)
      .where(
        sql`${channelMembers.channelId} = any(${sql.param(roomIds)}::text[])`,
      )
      .groupBy(channelMembers.channelId);
    const memberCounts = new Map(members.map((row) => [row.id, row.total]));
    const mentions = await ctx.db
      .select({ id: threads.channelId, total: count() })
      .from(notifications)
      .innerJoin(threads, eq(threads.id, notifications.threadId))
      .where(
        and(
          sql`${threads.channelId} = any(${sql.param([...reads.keys()])}::text[])`,
          unreadChannelNotification(ctx.actor.memberId, true),
        ),
      )
      .groupBy(threads.channelId);
    const mentionCounts = new Map(mentions.map((row) => [row.id, row.total]));

    // Resolve each folder against the full project, including unjoined rooms.
    const folders = new Map<string, Set<string>>();
    for (const room of rooms) {
      if (room.type !== "project" || !room.projectId || room.archived) continue;
      const paths = folders.get(room.projectId) ?? new Set<string>();
      paths.add(room.folderPath);
      folders.set(room.projectId, paths);
    }
    const mains = new Set<string>();
    for (const [id, paths] of folders) {
      for (const main of await projectFolderMains(ctx, id, [...paths]))
        mains.add(main.id);
    }
    return rooms.map((channel) => {
      const read = reads.get(channel.id);
      const projected = channelProjection(ctx, channel, {
        member: read?.member,
        project: channel.projectId ? projects.get(channel.projectId) : null,
        isMain: mains.has(channel.id),
        memberCount: memberCounts.get(channel.id) ?? 0,
        unreadCount: read?.unreadCount ?? 0,
        unreadNotifications: mentionCounts.get(channel.id) ?? 0,
      });
      const archivedAt = archiveTimes.get(channel.id);
      return archivedAt ? { ...projected, archivedAt } : projected;
    });
  });
  registry.register(
    c.setSubChannelDisplay,
    async ({ channelId, mode }, ctx) => {
      const channel = await requireChannel(ctx, channelId);
      if (channel.type === "schema" || channel.type === "rdb") {
        await requireChannel(ctx, channelId, true);
        await ctx.db
          .insert(dataChannelDisplay)
          .values({ channelId, memberId: ctx.actor.memberId, mode })
          .onConflictDoUpdate({
            target: [dataChannelDisplay.channelId, dataChannelDisplay.memberId],
            set: { mode },
          });
        await ctx.emit(
          "channel.memberUpdated",
          { channelId },
          { type: "member", id: ctx.actor.memberId },
        );
        return { mode };
      }
      if (
        direct(channel) ||
        channel.type === "file" ||
        isDataChannel(channel.type)
      )
        throw new CommandError("invalid_input", "Choose a parent channel.");
      const [row] = await ctx.db
        .update(channelMembers)
        .set({ subChannelDisplay: mode })
        .where(
          and(
            eq(channelMembers.channelId, channelId),
            eq(channelMembers.userId, ctx.actor.memberId),
          ),
        )
        .returning({ mode: channelMembers.subChannelDisplay });
      if (!row) denied("Join this channel first.");
      await ctx.emit(
        "channel.memberUpdated",
        { channelId },
        { type: "member", id: ctx.actor.memberId },
      );
      return row;
    },
  );
  registry.register(c.getChannel, async ({ channelId }, ctx) => {
    const channel = await requireChannel(ctx, channelId);
    return {
      ...(await channelView(ctx, channel, true)),
      canManage: await managesChannel(ctx, channel),
      projectFamily: await projectFamily(ctx, channel),
      ...(channel.type === "table" && {
        tableTarget: await tableChannelTarget(ctx, channel.id),
      }),
      ...(isDataChannel(channel.type) && {
        dataTarget: await dataChannelTarget(ctx, channel),
      }),
    };
  });
  registry.register(c.joinChannel, async ({ channelId }, ctx) => {
    const channel = await requireChannel(ctx, channelId);
    if (
      channel.archived ||
      channel.type === "file" ||
      isDataChannel(channel.type) ||
      direct(channel)
    )
      denied("This channel cannot be joined.");
    if (channel.projectId) {
      await requireProject(ctx, channel.projectId, true);
    }
    await ctx.db
      .insert(channelMembers)
      .values({ channelId, userId: ctx.actor.memberId })
      .onConflictDoNothing();
    await ctx.emit(
      "channel.memberJoined",
      { channelId },
      { type: "channel", id: channelId },
    );
    return channelView(ctx, channel);
  });
  registry.register(c.leaveChannel, async ({ channelId }, ctx) => {
    const channel = await requireChannel(ctx, channelId);
    if (channel.type === "group_dm") {
      await leaveGroup(ctx, channel);
      return { ok: true as const };
    }
    if (direct(channel))
      throw new CommandError(
        "invalid_input",
        "You can't leave this conversation.",
      );
    if (channel.type === "file" || isDataChannel(channel.type))
      denied("You cannot leave this channel.");
    await ctx.db
      .delete(channelMembers)
      .where(
        and(
          eq(channelMembers.channelId, channelId),
          eq(channelMembers.userId, ctx.actor.memberId),
        ),
      );
    await ctx.emit(
      "channel.memberLeft",
      { channelId },
      { type: "channel", id: channelId },
    );
    return { ok: true as const };
  });

  // Channel managers rename a channel and change its description (01 C-05,
  // C-09). An archived channel only reads (C-10). Group DMs keep 05 DM-15.
  registry.register(c.updateChannel, async (input, ctx) => {
    const channel = await requireChannel(ctx, input.channelId);
    if (direct(channel)) return updateGroup(ctx, input);
    if (channel.type === "file" || isDataChannel(channel.type))
      throw new CommandError("invalid_input", "Choose a channel.");
    await requireChannelManager(ctx, channel);
    if (channel.archived) denied("This channel is archived.");
    if (input.name === "")
      throw new CommandError("invalid_input", "Enter a channel name.");
    if (input.name && (await nameInUse(ctx, channel, input.name))) nameTaken();
    let updated: Channel | undefined;
    try {
      [updated] = await ctx.db
        .update(channels)
        .set({
          name: input.name ?? channel.name,
          description: input.description ?? channel.description,
        })
        .where(eq(channels.id, channel.id))
        .returning();
    } catch (err) {
      // Another rename took the name after the check above.
      if (uniqueViolation(err)) nameTaken();
      throw err;
    }
    await ctx.emit(
      "channel.updated",
      { channelId: channel.id },
      { type: "channel", id: channel.id },
    );
    return channelView(ctx, updated ?? channel);
  });

  // A participant adds people who may be in the channel and aren't yet. One
  // person who may not join turns the whole request away and is returned in
  // `details.memberIds` (01 C-08). Group DMs keep 05 DM-16.
  registry.register(c.addMembers, async (input, ctx) => {
    const channel = await requireChannel(ctx, input.channelId);
    if (direct(channel)) return addGroupMembers(ctx, input);
    if (channel.type === "file" || isDataChannel(channel.type))
      throw new CommandError("invalid_input", "Choose a channel.");
    await requireChannel(ctx, channel.id, true);
    if (input.share_history !== undefined)
      throw new CommandError(
        "invalid_input",
        "Only group conversations share the conversation so far.",
      );
    if (new Set(input.memberIds).size !== input.memberIds.length)
      throw new CommandError("invalid_input", "Choose each person once.");
    const eligible = await eligiblePeople(ctx, channel);
    const refused = input.memberIds.filter((id) => !eligible.has(id));
    if (refused.length)
      throw new CommandError(
        "member_unavailable",
        "Some people can't join this channel.",
        409,
        { memberIds: refused },
      );
    // The time they were added is where they start reading (C-08). Someone
    // already in the channel stays as they are.
    const at = new Date().toISOString();
    const added = await ctx.db
      .insert(channelMembers)
      .values(
        input.memberIds.map((userId) => ({
          channelId: channel.id,
          userId,
          lastReadAt: at,
        })),
      )
      .onConflictDoNothing()
      .returning({ userId: channelMembers.userId });
    if (added.length)
      await ctx.emit(
        "channel.memberJoined",
        { channelId: channel.id },
        { type: "channel", id: channel.id },
      );
    return channelView(ctx, channel);
  });

  registry.register(c.listMembers, async ({ channelId }, ctx) => {
    const channel = await requireChannel(ctx, channelId);
    return (await participants(ctx, channel.id)).map(
      ({ id, name, email, avatar, active }) => ({
        id,
        name,
        email,
        avatar,
        active,
      }),
    );
  });
  registry.register(c.listAgents, async ({ channelId }, ctx) => {
    const channel = await requireChannel(ctx, channelId);
    // A disconnected Agent leaves the participants; its posts keep showing it
    // as their author (P-249).
    return ctx.db
      .select({
        id: cloudAgents.id,
        alias: cloudAgents.alias,
        service: cloudAgents.service,
        status: cloudAgents.status,
      })
      .from(channelAgents)
      .innerJoin(cloudAgents, eq(cloudAgents.id, channelAgents.cloudAgentId))
      .where(
        and(
          eq(channelAgents.channelId, channel.id),
          eq(cloudAgents.workspaceId, ctx.actor.workspaceId),
          ne(cloudAgents.status, "disconnected"),
        ),
      )
      .orderBy(sql`lower(${cloudAgents.alias})`, cloudAgents.id);
  });
}
