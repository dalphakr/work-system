import {
  type ConversationActivity,
  channelMembers,
  channels,
  notifications,
  savedThreads,
  threadFollows,
  threadReads,
  threads,
} from "@work-system/db/schema/conversations";
import { conversationCommands as c } from "@work-system/protocol/conversations";
import { and, desc, eq, inArray } from "drizzle-orm";
import type { z } from "zod";
import {
  type CommandContext,
  CommandError,
  type Registry,
} from "../../registry.ts";
import { actingAgentName } from "../agent-runs/acting-agent.ts";
import {
  type Channel,
  channelView,
  emitThread,
  membership,
  requireChannel,
} from "./access.ts";
import { participants, workspacePeople } from "./people.ts";

const listFormat = new Intl.ListFormat("en", {
  style: "long",
  type: "conjunction",
});

function invalid(message: string): never {
  throw new CommandError("invalid_input", message);
}

function unavailable(): never {
  throw new CommandError(
    "member_unavailable",
    "Some people can't join this conversation.",
    409,
  );
}

// Only a participant changes a group DM. 1:1 DMs and the self chat have no name,
// added people or leaving (05 DM-15~DM-18).
async function requireGroup(ctx: CommandContext, channelId: string) {
  const channel = await requireChannel(ctx, channelId, true);
  if (channel.type !== "group_dm")
    invalid("Only group conversations can be changed this way.");
  return channel;
}

// The one-line record of a participant change in the feed. It makes no
// notification or unread count (05 DM-19).
async function recordActivity(
  ctx: CommandContext,
  channelId: string,
  activity: ConversationActivity,
  body: string,
  at: string,
) {
  const id = crypto.randomUUID();
  const [row] = await ctx.db
    .insert(threads)
    .values({
      id,
      channelId,
      rootId: id,
      path: [],
      authorId: ctx.actor.memberId,
      authorAgent: await actingAgentName(ctx),
      body,
      type: "activity",
      activity,
      isPrivate: false,
      createdAt: at,
      publishedAt: at,
    })
    .returning();
  if (!row) throw new Error("Conversation activity could not be recorded.");
  await emitThread(ctx, row, "thread.created");
}

/** The caller's group DMs whose participants are exactly the caller and these people. */
export async function groupsWithParticipants(
  ctx: CommandContext,
  memberIds: string[],
) {
  const wanted = JSON.stringify(
    [...new Set([ctx.actor.memberId, ...memberIds])].sort(),
  );
  const mine = await ctx.db
    .select({ channel: channels })
    .from(channelMembers)
    .innerJoin(channels, eq(channels.id, channelMembers.channelId))
    .where(
      and(
        eq(channels.workspaceId, ctx.actor.workspaceId),
        eq(channels.type, "group_dm"),
        eq(channelMembers.userId, ctx.actor.memberId),
      ),
    )
    .orderBy(desc(channels.createdAt), channels.id);
  const result = [];
  for (const { channel } of mine) {
    const ids = await ctx.db
      .select({ id: channelMembers.userId })
      .from(channelMembers)
      .where(eq(channelMembers.channelId, channel.id));
    if (JSON.stringify(ids.map((row) => row.id).sort()) === wanted)
      result.push(await channelView(ctx, channel));
  }
  return result;
}

/** Leaving clears the leaver's read time, notifications, follows and Later items for it (05 DM-17). */
export async function leaveGroup(ctx: CommandContext, channel: Channel) {
  const me = ctx.actor.memberId;
  const people = await participants(ctx, channel.id);
  const name = people.find((person) => person.id === me)?.name ?? "Someone";
  await recordActivity(
    ctx,
    channel.id,
    { type: "left" },
    `${name} left`,
    new Date().toISOString(),
  );
  const posts = ctx.db
    .select({ id: threads.id })
    .from(threads)
    .where(eq(threads.channelId, channel.id));
  await ctx.db
    .delete(notifications)
    .where(
      and(eq(notifications.userId, me), inArray(notifications.threadId, posts)),
    );
  await ctx.db
    .delete(threadFollows)
    .where(
      and(eq(threadFollows.userId, me), inArray(threadFollows.threadId, posts)),
    );
  await ctx.db
    .delete(savedThreads)
    .where(
      and(eq(savedThreads.userId, me), inArray(savedThreads.threadId, posts)),
    );
  await ctx.db
    .delete(threadReads)
    .where(
      and(eq(threadReads.userId, me), inArray(threadReads.threadId, posts)),
    );
  await ctx.db
    .delete(channelMembers)
    .where(
      and(
        eq(channelMembers.channelId, channel.id),
        eq(channelMembers.userId, me),
      ),
    );
  const event = { channelId: channel.id };
  await ctx.emit("channel.memberLeft", event, {
    type: "channel",
    id: channel.id,
  });
  // The leaver no longer passes the channel's visibility check.
  await ctx.emit("channel.memberLeft", event, { type: "member", id: me });
  await ctx.emit("notification.updated", {}, { type: "member", id: me });
  await ctx.emit("later.updated", {}, { type: "member", id: me });
}

/** `channel.update` on a DM. Only a group DM has a name (05 DM-15). */
export async function updateGroup(
  ctx: CommandContext,
  { channelId, name, description }: z.infer<typeof c.updateChannel.input>,
) {
  const channel = await requireGroup(ctx, channelId);
  const [updated] = await ctx.db
    .update(channels)
    .set({
      name: name ?? channel.name,
      description: description ?? channel.description,
    })
    .where(eq(channels.id, channel.id))
    .returning();
  await ctx.emit(
    "channel.updated",
    { channelId },
    { type: "channel", id: channelId },
  );
  return channelView(ctx, updated ?? channel);
}

/** `channel.addMembers` on a DM. Only a group DM takes people (05 DM-16). */
export async function addGroupMembers(
  ctx: CommandContext,
  { channelId, memberIds }: z.infer<typeof c.addMembers.input>,
) {
  const channel = await requireGroup(ctx, channelId);
  if (new Set(memberIds).size !== memberIds.length)
    invalid("Choose each person once.");
  const people = await workspacePeople(ctx);
  const current = new Set(
    (await participants(ctx, channel.id)).map((p) => p.id),
  );
  if (
    memberIds.some((id) => current.has(id) || !people.some((p) => p.id === id))
  )
    unavailable();
  const at = new Date().toISOString();
  const added = await ctx.db
    .insert(channelMembers)
    .values(
      memberIds.map((userId) => ({
        channelId,
        userId,
        lastReadAt: at,
        isOpen: true,
        notificationLevel: "all" as const,
      })),
    )
    .onConflictDoNothing()
    .returning({ userId: channelMembers.userId });
  // Someone else added one of them first. The whole request is turned away.
  if (added.length !== memberIds.length) unavailable();
  const nameOf = (id: string) =>
    people.find((person) => person.id === id)?.name ?? "Someone";
  await recordActivity(
    ctx,
    channel.id,
    {
      type: "added",
      addedIds: memberIds,
      history: "conversation-so-far",
      sharedByDefault: true,
    },
    `${nameOf(ctx.actor.memberId)} added ${listFormat.format(memberIds.map(nameOf))}`,
    at,
  );
  await ctx.emit(
    "channel.memberJoined",
    { channelId },
    { type: "channel", id: channelId },
  );
  for (const userId of memberIds)
    await ctx.emit("dm.opened", {}, { type: "member", id: userId });
  return channelView(ctx, channel);
}

export function registerGroupDirect(registry: Registry) {
  registry.register(
    c.createGroup,
    async ({ channelId, memberIds, name, description }, ctx) => {
      const me = ctx.actor.memberId;
      if (
        memberIds.includes(me) ||
        new Set(memberIds).size !== memberIds.length
      )
        invalid("Choose two or more other people.");
      const active = new Set((await workspacePeople(ctx)).map((p) => p.id));
      if (memberIds.some((id) => !active.has(id)))
        invalid("Choose active members.");
      const id = channelId ?? crypto.randomUUID();
      const [created] = await ctx.db
        .insert(channels)
        .values({
          id,
          workspaceId: ctx.actor.workspaceId,
          type: "group_dm",
          name,
          description,
          creatorId: me,
        })
        .onConflictDoNothing()
        .returning();
      if (!created) {
        // Calling again with the same ID returns the first group DM (01 V-12).
        const [previous] = await ctx.db
          .select()
          .from(channels)
          .where(
            and(
              eq(channels.id, id),
              eq(channels.workspaceId, ctx.actor.workspaceId),
            ),
          );
        if (
          previous?.type !== "group_dm" ||
          previous.creatorId !== me ||
          !(await membership(ctx.db, me, id))
        )
          throw new CommandError(
            "conflict",
            "Conversation ID is unavailable.",
            409,
          );
        return channelView(ctx, previous);
      }
      await ctx.db.insert(channelMembers).values(
        [me, ...memberIds].map((userId) => ({
          channelId: id,
          userId,
          isOpen: userId === me,
          notificationLevel: "all" as const,
        })),
      );
      await ctx.emit("dm.opened", {}, { type: "member", id: me });
      return channelView(ctx, created);
    },
  );
}
