import { members } from "@work-system/db/schema/account";
import {
  channelMembers,
  channels,
  threads,
} from "@work-system/db/schema/conversations";
import { projectMembers, projects } from "@work-system/db/schema/projects";
import { conversationCommands as c } from "@work-system/protocol/conversations";
import { isDataChannel } from "@work-system/protocol/data-channels";
import {
  and,
  eq,
  exists,
  inArray,
  isNull,
  ne,
  notExists,
  sql,
} from "drizzle-orm";
import { delegatedRead } from "../../delegated-posts.ts";
import {
  type CommandContext,
  CommandError,
  type Registry,
} from "../../registry.ts";
import { projectVisibility } from "../projects/access.ts";
import { storedTableChannelAddress } from "../structured-data/channel-hierarchy.ts";
import {
  channelRdbId,
  memberCanReadDataRdb,
  readableDataRdbs,
} from "../structured-data/data-channel-access.ts";
import {
  channelView,
  direct,
  findThread,
  missing,
  requireChannel,
  requireThread,
  shareDestination,
  type Thread,
  visibleChannel,
  visiblePost,
} from "./access.ts";
import { mentionableCloudAgents } from "./cloud-agent-access.ts";
import { restrictedDataShareTargets } from "./data-share-audience.ts";
import { latestPostRow, latestPostView } from "./dm-latest.ts";
import { groupsWithParticipants } from "./group-direct.ts";
import { mentionable, workspacePeople } from "./people.ts";

export async function openDirect(ctx: CommandContext, others: string[]) {
  const ids = [...new Set([ctx.actor.memberId, ...others])].sort();
  const key = JSON.stringify(ids);
  let [channel] = await ctx.db
    .select()
    .from(channels)
    .where(
      and(
        eq(channels.workspaceId, ctx.actor.workspaceId),
        eq(channels.directKey, key),
      ),
    );
  if (ctx.actor.agentId) {
    if (channel) return requireChannel(ctx, channel.id);
    if (ids.length > 1 && ctx.approvedAction?.command !== c.openDirect.name)
      throw new CommandError(
        "approval_required",
        "Approve creating this direct message first.",
        409,
      );
  }
  if (!channel) {
    const people = await workspacePeople(ctx);
    const absent = ids.filter(
      (id) => !people.some((person) => person.id === id),
    );
    if (absent.length) {
      // 05 DM-03: starting a new DM with a deactivated member returns invalid_input.
      const [deactivated] = await ctx.db
        .select({ id: members.id })
        .from(members)
        .where(
          and(
            eq(members.workspaceId, ctx.actor.workspaceId),
            inArray(members.id, absent),
            eq(members.active, false),
          ),
        )
        .limit(1);
      if (deactivated)
        throw new CommandError(
          "invalid_input",
          "This member has been deactivated.",
        );
      missing();
    }
    [channel] = await ctx.db
      .insert(channels)
      .values({
        workspaceId: ctx.actor.workspaceId,
        id: crypto.randomUUID(),
        directKey: key,
        type: ids.length === 1 ? "self" : ids.length === 2 ? "dm" : "group_dm",
        creatorId: ctx.actor.memberId,
        name: "",
      })
      .onConflictDoUpdate({
        target: [channels.workspaceId, channels.directKey],
        set: { directKey: key },
      })
      .returning();
    if (!channel) throw new Error("Direct conversation could not be created.");
    const channelId = channel.id;
    const notificationLevel =
      channel.type === "dm" || channel.type === "group_dm"
        ? ("all" as const)
        : ("mentions" as const);
    await ctx.db
      .insert(channelMembers)
      .values(
        ids.map((userId) => ({
          channelId,
          userId,
          isOpen: userId === ctx.actor.memberId,
          notificationLevel,
        })),
      )
      .onConflictDoNothing();
  }
  if (!ctx.actor.agentId) await openForMe(ctx, channel.id);
  return channel;
}
// 05 DM-07: a person opening a DM shows it in their own list.
async function openForMe(ctx: CommandContext, channelId: string) {
  const changed = await ctx.db
    .update(channelMembers)
    .set({ isOpen: true })
    .where(
      and(
        eq(channelMembers.channelId, channelId),
        eq(channelMembers.userId, ctx.actor.memberId),
        eq(channelMembers.isOpen, false),
      ),
    )
    .returning();
  if (changed.length)
    await ctx.emit("dm.opened", {}, { type: "member", id: ctx.actor.memberId });
}
export async function reopenDirect(ctx: CommandContext, post: Thread) {
  const [channel] = await ctx.db
    .select({ type: channels.type })
    .from(channels)
    .where(eq(channels.id, post.channelId));
  if (channel?.type !== "dm" && channel?.type !== "group_dm") return;
  const reopened = await ctx.db
    .update(channelMembers)
    .set({ isOpen: true })
    .where(
      and(
        eq(channelMembers.channelId, post.channelId),
        eq(channelMembers.isOpen, false),
      ),
    )
    .returning({ userId: channelMembers.userId });
  for (const { userId } of reopened)
    await ctx.emit("dm.opened", {}, { type: "member", id: userId });
}
async function shareRdbTargets(
  ctx: CommandContext,
  source: Thread,
  channel: typeof channels.$inferSelect,
) {
  const rdbs = [...(await readableDataRdbs(ctx)).values()]
    .map((entry) => entry.summary)
    .filter((summary) => summary.my_role !== null);
  if (!rdbs.length) return [];
  const sourceRdbId = isDataChannel(channel.type)
    ? channelRdbId(channel)
    : undefined;
  const sourceSchema =
    sourceRdbId && sourceRdbId !== ctx.actor.workspaceId
      ? channel.type === "schema"
        ? channel.name
        : channel.type === "table"
          ? (await storedTableChannelAddress(ctx, channel.id))?.schema
          : undefined
      : undefined;
  // A readable, live source also satisfies a file channel's visible-post check.
  const readableSource = ctx.db
    .select({ id: threads.id })
    .from(threads)
    .where(
      and(
        eq(threads.id, source.id),
        isNull(threads.deletedAt),
        visiblePost(sql`${members.id}`),
        sourceRdbId
          ? memberCanReadDataRdb(
              ctx.actor.workspaceId,
              sourceRdbId,
              sql`${members.id}`,
              sql`${members.role}`,
              sourceSchema,
            )
          : undefined,
        direct(channel)
          ? exists(
              ctx.db
                .select({ id: channelMembers.userId })
                .from(channelMembers)
                .where(
                  and(
                    eq(channelMembers.channelId, channel.id),
                    eq(channelMembers.userId, members.id),
                  ),
                ),
            )
          : undefined,
        channel.projectId
          ? exists(
              ctx.db
                .select({ id: projects.id })
                .from(projects)
                .leftJoin(
                  projectMembers,
                  and(
                    eq(projectMembers.projectId, projects.id),
                    eq(projectMembers.userId, members.id),
                  ),
                )
                .where(
                  and(
                    eq(projects.id, channel.projectId),
                    projectVisibility(ctx.actor),
                  ),
                ),
            )
          : undefined,
      ),
    );
  const targets = [];
  for (const rdb of rdbs) {
    const [restricted] = await ctx.db
      .select({ id: members.id })
      .from(members)
      .where(
        and(
          eq(members.workspaceId, ctx.actor.workspaceId),
          eq(members.active, true),
          ne(members.id, ctx.actor.memberId),
          memberCanReadDataRdb(
            ctx.actor.workspaceId,
            rdb.id,
            sql`${members.id}`,
            sql`${members.role}`,
          ),
          notExists(readableSource),
        ),
      )
      .limit(1);
    targets.push({
      id: rdb.id,
      display_name: rdb.display_name,
      has_viewers_without_access: !!restricted,
    });
  }
  return targets;
}

export function registerDirect(registry: Registry) {
  registry.onMemberJoined(async (ctx) => {
    await openDirect(ctx, []);
  });
  // 04 9-7: opening an existing DM is automatic; creating a new DM requires
  // approval in the channels group.
  registry.onAgentAction(c.openDirect.name, async (raw, ctx) => {
    const { memberId, channelId } = c.openDirect.input.parse(raw);
    if (channelId !== undefined) {
      const channel = await requireChannel(ctx, channelId);
      if (!direct(channel))
        throw new CommandError(
          "invalid_input",
          "This conversation cannot be opened here.",
        );
      return {
        requiresApproval: false,
        effect: { channelId: channel.id, existing: true },
      };
    }
    const ids = [
      ...new Set([ctx.actor.memberId, memberId ?? missing()]),
    ].sort();
    const key = JSON.stringify(ids);
    const [existing] = await ctx.db
      .select()
      .from(channels)
      .where(
        and(
          eq(channels.workspaceId, ctx.actor.workspaceId),
          eq(channels.directKey, key),
        ),
      );
    if (existing) {
      await requireChannel(ctx, existing.id);
      return {
        requiresApproval: false,
        effect: { channelId: existing.id, memberId, existing: true },
      };
    }
    const people = await workspacePeople(ctx);
    const target = people.find((person) => person.id === memberId);
    if (!target) missing();
    if (ids.length === 1)
      return {
        requiresApproval: false,
        effect: { memberId, existing: false },
      };
    return {
      requiresApproval: true,
      group: "channels",
      effect: {
        memberId,
        memberName: target.name,
        existing: false,
      },
    };
  });
  registry.register(c.openDirect, async ({ memberId, channelId }, ctx) => {
    if (memberId !== undefined)
      return channelView(ctx, await openDirect(ctx, [memberId]));
    const channel = await requireChannel(ctx, channelId ?? missing());
    if (!direct(channel))
      throw new CommandError(
        "invalid_input",
        "This conversation cannot be opened here.",
      );
    // A local Agent reads the conversation without changing the sidebar.
    if (!ctx.actor.agentId) await openForMe(ctx, channel.id);
    return channelView(ctx, channel);
  });
  registry.register(c.listDirect, async ({ memberIds }, ctx) => {
    // New message's Existing conversations (05 DM 화면).
    if (memberIds) return groupsWithParticipants(ctx, memberIds);
    if (!ctx.actor.agentId) await openDirect(ctx, []);
    const joined = await ctx.db
      .select({ channel: channels })
      .from(channelMembers)
      .innerJoin(channels, eq(channels.id, channelMembers.channelId))
      .where(
        and(
          eq(channels.workspaceId, ctx.actor.workspaceId),
          eq(channelMembers.userId, ctx.actor.memberId),
          eq(channelMembers.isOpen, true),
          inArray(channels.type, ["self", "group_dm", "dm"]),
        ),
      );
    const allowed = await delegatedRead(ctx)?.filter(
      inArray(
        threads.channelId,
        joined.map(({ channel }) => channel.id),
      ),
    );
    const rows = [];
    for (const { channel } of joined) {
      // 05 DM-09 sorts by the same latest post the row shows (DM-24).
      const latest = await latestPostRow(ctx, channel.id, allowed);
      rows.push({
        view: {
          ...(await channelView(ctx, channel)),
          latestPost: await latestPostView(ctx, latest),
        },
        time: Date.parse(
          latest ? (latest.publishedAt ?? latest.createdAt) : channel.createdAt,
        ),
        created: Date.parse(latest?.createdAt ?? channel.createdAt),
        latestId: latest?.id ?? "",
      });
    }
    return rows
      .sort(
        (a, b) =>
          Number(b.view.type === "self") - Number(a.view.type === "self") ||
          b.time - a.time ||
          b.created - a.created ||
          b.latestId.localeCompare(a.latestId) ||
          a.view.id.localeCompare(b.view.id),
      )
      .map((r) => r.view);
  });
  registry.register(c.closeDirect, async ({ channelId }, ctx) => {
    const channel = await requireChannel(ctx, channelId);
    if (!direct(channel) || channel.type === "self")
      throw new CommandError(
        "invalid_input",
        "This conversation cannot be closed.",
      );
    await ctx.db
      .update(channelMembers)
      .set({ isOpen: false })
      .where(
        and(
          eq(channelMembers.channelId, channelId),
          eq(channelMembers.userId, ctx.actor.memberId),
        ),
      );
    await ctx.emit("dm.closed", {}, { type: "member", id: ctx.actor.memberId });
    return { ok: true as const };
  });
  registry.register(c.mentionable, async ({ channelId, threadId }, ctx) => {
    const channel = await requireChannel(ctx, channelId);
    const people = await mentionable(ctx, channel);
    if (!threadId || channel.type !== "group_dm") return people;
    const thread = await requireThread(ctx, threadId);
    if (thread.channelId !== channel.id) missing();
    // Private threads still limit which participants can read a mention.
    const readers = [];
    for (const person of people)
      if (
        await findThread(
          {
            ...ctx,
            actor: {
              memberId: person.id,
              workspaceId: ctx.actor.workspaceId,
              role: person.role,
            },
          },
          threadId,
        )
      )
        readers.push(person);
    return readers;
  });
  registry.register(
    c.mentionableAgents,
    async ({ channelId, threadId, withBlocked }, ctx) => {
      const channel = await requireChannel(ctx, channelId);
      const thread = threadId ? await requireThread(ctx, threadId) : null;
      if (thread && thread.channelId !== channel.id) missing();
      return mentionableCloudAgents(ctx, channel, thread, !!withBlocked);
    },
  );
  registry.register(c.shareTargets, async ({ threadId }, ctx) => {
    const source = await requireThread(ctx, threadId);
    if (
      source.isPrivate ||
      source.type === "activity" ||
      source.deletedAt ||
      source.dataReviewRdbId
    )
      return { channels: [], people: [], rdbs: [] };
    await openDirect(ctx, []);
    const joined = await ctx.db
      .select({ channel: channels })
      .from(channelMembers)
      .innerJoin(channels, eq(channels.id, channelMembers.channelId))
      .where(
        and(
          eq(channels.workspaceId, ctx.actor.workspaceId),
          eq(channelMembers.userId, ctx.actor.memberId),
        ),
      );
    const targets = [];
    for (const { channel } of joined) {
      if (!shareDestination(channel)) continue;
      if (!(await visibleChannel(ctx.db, ctx.actor, channel.id))) continue;
      const view = await channelView(ctx, channel);
      if (view.canPost) targets.push(view);
    }
    const sourceChannel = await requireChannel(ctx, source.channelId);
    const projectTargets = targets.filter((c) => c.type === "project");
    const restricted =
      isDataChannel(sourceChannel.type) && projectTargets.length
        ? await restrictedDataShareTargets(
            ctx,
            source.id,
            projectTargets.map((c) => c.id),
          )
        : undefined;
    const people = await workspacePeople(ctx);
    return {
      rdbs: await shareRdbTargets(ctx, source, sourceChannel),
      channels: targets.map((channel) =>
        restricted && channel.type === "project"
          ? {
              ...channel,
              has_viewers_without_access: restricted.has(channel.id),
            }
          : channel,
      ),
      people: people.filter((p) => p.id !== ctx.actor.memberId),
    };
  });
}
