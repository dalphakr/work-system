import { members, user } from "@work-system/db/schema/account";
import { channelMembers } from "@work-system/db/schema/conversations";
import { isDataChannel } from "@work-system/protocol/data-channels";
import { and, asc, eq, type SQL } from "drizzle-orm";
import type { CommandContext } from "../../registry.ts";
import { readProject } from "../projects/access.ts";
import { activeParticipant } from "../structured-data/builtin-access.ts";
import {
  externalRdbParticipant,
  readableChannelRdb,
} from "../structured-data/data-channel-access.ts";
import { type Channel, direct } from "./access.ts";

export function participants(ctx: CommandContext, channelId: string) {
  return ctx.db
    .select({
      id: members.id,
      name: user.name,
      active: members.active,
      avatar: user.image,
      email: user.email,
      role: members.role,
    })
    .from(channelMembers)
    .innerJoin(members, eq(members.id, channelMembers.userId))
    .innerJoin(user, eq(user.id, members.id))
    .where(
      and(
        eq(channelMembers.channelId, channelId),
        eq(members.workspaceId, ctx.actor.workspaceId),
      ),
    )
    .orderBy(asc(user.name), asc(user.id));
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
  if (direct(channel))
    return (await participants(ctx, channel.id)).filter(
      (person) => person.active,
    );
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
