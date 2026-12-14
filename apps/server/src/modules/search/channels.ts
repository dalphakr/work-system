import { channelMembers, channels } from "@work-system/db/schema/conversations";
import { projectMembers, projects } from "@work-system/db/schema/projects";
import { isDataChannel } from "@work-system/protocol/data-channels";
import type { searchCommands } from "@work-system/protocol/search";
import { searchTerms } from "@work-system/protocol/search";
import { and, asc, eq, inArray, type SQL, sql } from "drizzle-orm";
import type { z } from "zod";
import type { CommandContext } from "../../registry.ts";
import {
  type Channel,
  direct,
  visibleChannel,
} from "../conversations/access.ts";
import { channelLocationLabel } from "../conversations/location.ts";
import { participants, workspacePeople } from "../conversations/people.ts";
import { matchFields } from "./text.ts";

export async function visibleSearchChannels(ctx: CommandContext, scope?: SQL) {
  const candidates = await ctx.db
    .select()
    .from(channels)
    .where(and(eq(channels.workspaceId, ctx.actor.workspaceId), scope));
  const visible = [];
  for (const room of candidates) {
    if (!isDataChannel(room.type) && !room.projectId && !direct(room))
      visible.push(room);
    else {
      const allowed = await visibleChannel(ctx.db, ctx.actor, room.id);
      if (allowed) visible.push(allowed);
    }
  }
  return visible;
}

function directName(
  room: Channel,
  people: Awaited<ReturnType<typeof participants>>,
  viewer: string,
) {
  if (room.type === "self") return `${people[0]?.name ?? "Me"} (you)`;
  const others = people
    .filter((person) => person.id !== viewer)
    .map((person) => person.name + (person.active ? "" : " (deactivated)"))
    .join(", ");
  // 05 DM-15·DM-18: a group DM's name, else its other people, else Only you.
  // Same rule as channelView.
  return room.type === "group_dm" ? room.name || others || "Only you" : others;
}

export async function searchLocation(
  ctx: CommandContext,
  room: Channel,
  project: string | null,
) {
  if (direct(room))
    return directName(
      room,
      await participants(ctx, room.id),
      ctx.actor.memberId,
    );
  return channelLocationLabel(ctx, room, room.name, project);
}

export function cappedCount(total: number) {
  return { count: Math.min(total, 100), countCapped: total > 100 };
}

export async function findChannels(
  { query }: z.output<typeof searchCommands.channels.input>,
  ctx: CommandContext,
): Promise<z.output<typeof searchCommands.channels.output>> {
  const visible = await visibleSearchChannels(
    ctx,
    and(
      inArray(channels.type, ["workspace", "project"]),
      eq(channels.archived, false),
      matchFields(query, [channels.name, channels.description]),
    ),
  );
  if (!visible.length) return { results: [], ...cappedCount(0) };

  const joined = sql<boolean>`(${channelMembers.userId} is not null)`;
  const rows = await ctx.db
    .select({
      id: channels.id,
      name: channels.name,
      description: channels.description,
      type: channels.type,
      folderPath: channels.folderPath,
      isDefault: channels.isDefault,
      joined,
      memberCount:
        sql<number>`(select count(*) from ${channelMembers} cm where cm.channel_id = ${channels.id})`.mapWith(
          Number,
        ),
      projectId: projects.id,
      projectName: projects.name,
      projectJoined: sql<boolean>`(${projectMembers.userId} is not null)`,
    })
    .from(channels)
    .leftJoin(
      channelMembers,
      and(
        eq(channelMembers.channelId, channels.id),
        eq(channelMembers.userId, ctx.actor.memberId),
      ),
    )
    .leftJoin(projects, eq(projects.id, channels.projectId))
    .leftJoin(
      projectMembers,
      and(
        eq(projectMembers.projectId, projects.id),
        eq(projectMembers.userId, ctx.actor.memberId),
      ),
    )
    .where(
      inArray(
        channels.id,
        visible.map((room) => room.id),
      ),
    )
    .orderBy(
      sql`${joined} desc`,
      asc(sql`lower(${channels.name})`),
      asc(channels.id),
    )
    .limit(101);
  return {
    ...cappedCount(rows.length),
    results: rows
      .slice(0, 100)
      .map(({ projectId, projectName, projectJoined, ...row }) => ({
        ...row,
        project:
          projectId !== null && projectName !== null
            ? { id: projectId, name: projectName, joined: projectJoined }
            : null,
      })),
  };
}

export async function findMembers(
  { query }: z.output<typeof searchCommands.members.input>,
  ctx: CommandContext,
): Promise<z.output<typeof searchCommands.members.output>> {
  const people = workspacePeople(ctx).as("search_workspace_people");
  const matched = await ctx.db
    .select({ id: people.id, name: people.name, email: people.email })
    .from(people)
    .where(matchFields(query, [people.name, people.email]))
    .orderBy(asc(sql`lower(${people.name})`), asc(people.id))
    .limit(101);
  const groups = [];
  const terms = searchTerms(query).map((word) => word.toLowerCase());
  const rooms = await visibleSearchChannels(ctx, eq(channels.type, "group_dm"));
  for (const room of rooms) {
    const group = await participants(ctx, room.id);
    // 05 SR-09·SR-04: each word appears in the group's name or one of its people.
    const fields = [room.name, ...group.map((person) => person.name)].map(
      (text) => text.toLowerCase(),
    );
    if (terms.every((word) => fields.some((text) => text.includes(word))))
      groups.push({
        id: room.id,
        name: directName(room, group, ctx.actor.memberId),
      });
  }
  groups.sort(
    (a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id),
  );
  return {
    ...cappedCount(matched.length + groups.length),
    members: matched.slice(0, 100),
    groups: groups.slice(0, Math.max(0, 100 - matched.length)),
  };
}
