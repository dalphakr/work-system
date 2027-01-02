import { members, user } from "@work-system/db/schema/account";
import { channelMembers } from "@work-system/db/schema/conversations";
import { isDataChannel } from "@work-system/protocol/data-channels";
import { and, asc, eq, type SQL, type SQLWrapper } from "drizzle-orm";
import type { CommandContext } from "../../registry.ts";
import { readProject } from "../projects/access.ts";
import { activeParticipant } from "../structured-data/builtin-access.ts";
import {
  externalRdbParticipant,
  readableChannelRdb,
} from "../structured-data/data-channel-access.ts";
import { type Channel, direct } from "./access.ts";

// Deactivation keeps the participation row and its read cursor. Only direct
// conversations need former participants for history, labels and write access.
export function channelRoster(ctx: CommandContext, scope: "active" | "all") {
  return ctx.db
    .select({
      channelId: channelMembers.channelId,
      id: members.id,
      active: members.active,
      role: members.role,
    })
    .from(channelMembers)
    .innerJoin(members, eq(members.id, channelMembers.userId))
    .where(
      and(
        eq(members.workspaceId, ctx.actor.workspaceId),
        scope === "active" ? eq(members.active, true) : undefined,
      ),
    )
    .as("channel_roster");
}

export function activeChannelMemberCount(
  ctx: CommandContext,
  channelId: string | SQLWrapper,
) {
  const roster = channelRoster(ctx, "active");
  return ctx.db.$count(roster, eq(roster.channelId, channelId));
}

export function participants(
  ctx: CommandContext,
  channelId: string,
  scope: "active" | "all" = "all",
) {
  const roster = channelRoster(ctx, scope);
  return ctx.db
    .select({
      id: roster.id,
      name: user.name,
      active: roster.active,
      avatar: user.image,
      email: user.email,
      role: roster.role,
    })
    .from(roster)
    .innerJoin(user, eq(user.id, roster.id))
    .where(eq(roster.channelId, channelId))
    .orderBy(asc(user.name), asc(user.id));
}

export function channelParticipants(ctx: CommandContext, channel: Channel) {
  return participants(ctx, channel.id, direct(channel) ? "all" : "active");
}

export function workspacePeople(ctx: CommandContext, condition?: SQL) {
  return ctx.db
    .select({
      id: members.id,
      name: user.name,
      active: members.active,
      avatar: user.image,
      email: user.email,
      role: members.role,
    })
    .from(members)
    .innerJoin(user, eq(user.id, members.id))
    .where(
      and(
        eq(members.workspaceId, ctx.actor.workspaceId),
        eq(members.active, true),
        condition,
      ),
    )
    .orderBy(asc(user.name), asc(user.id));
}
export async function mentionable(ctx: CommandContext, channel: Channel) {
  if (direct(channel)) return participants(ctx, channel.id, "active");
  if (isDataChannel(channel.type)) {
    const target = await readableChannelRdb(ctx, channel);
    if (!target) return [];
    return workspacePeople(
      ctx,
      target.summary.visibility === "private"
        ? target.kind === "builtin"
          ? activeParticipant(ctx)
          : externalRdbParticipant(target.summary.id)
        : undefined,
    );
  }
  const people = await workspacePeople(ctx);
  if (!channel.projectId) return people;
  const result = [];
  for (const person of people)
    if (
      await readProject(
        ctx.db,
        { ...ctx.actor, memberId: person.id, role: person.role },
        channel.projectId,
      )
    )
      result.push(person);
  return result;
}
