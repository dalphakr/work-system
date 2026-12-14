// DC-11. Channel participation limits who can post, not who can read an Issue.
import { members } from "@work-system/db/schema/account";
import { channels, threads } from "@work-system/db/schema/conversations";
import { projectMembers, projects } from "@work-system/db/schema/projects";
import {
  and,
  eq,
  exists,
  inArray,
  isNull,
  notExists,
  or,
  sql,
} from "drizzle-orm";
import type { CommandContext } from "../../registry.ts";
import { projectVisibility } from "../projects/access.ts";
import { storedTableChannelAddress } from "../structured-data/channel-hierarchy.ts";
import {
  channelRdbId,
  memberCanReadDataRdb,
} from "../structured-data/data-channel-access.ts";
import { visiblePost } from "./access.ts";

export async function restrictedDataShareTargets(
  ctx: CommandContext,
  sourceId: string,
  channelIds: string[],
) {
  if (!channelIds.length) return new Set<string>();
  const [source] = await ctx.db
    .select({
      channelId: channels.id,
      workspaceId: channels.workspaceId,
      rdbId: channels.rdbId,
      type: channels.type,
      name: channels.name,
    })
    .from(threads)
    .innerJoin(channels, eq(channels.id, threads.channelId))
    .where(eq(threads.id, sourceId));
  if (!source) return new Set(channelIds);
  const sourceRdbId = channelRdbId(source);
  const sourceSchema =
    sourceRdbId !== ctx.actor.workspaceId
      ? source.type === "schema"
        ? source.name
        : source.type === "table"
          ? (await storedTableChannelAddress(ctx, source.channelId))?.schema
          : undefined
      : undefined;
  const readablePost = ctx.db
    .select({ one: sql`1` })
    .from(threads)
    .where(
      and(
        eq(threads.id, sourceId),
        isNull(threads.deletedAt),
        visiblePost(sql`${members.id}`),
      ),
    );
  const restrictedViewer = ctx.db
    .select({ one: sql`1` })
    .from(members)
    .leftJoin(
      projectMembers,
      and(
        eq(projectMembers.projectId, projects.id),
        eq(projectMembers.userId, members.id),
      ),
    )
    .where(
      and(
        eq(members.workspaceId, ctx.actor.workspaceId),
        eq(members.active, true),
        projectVisibility(ctx.actor),
        or(
          sql`not (${memberCanReadDataRdb(
            ctx.actor.workspaceId,
            sourceRdbId,
            sql`${members.id}`,
            sql`${members.role}`,
            sourceSchema,
          )})`,
          notExists(readablePost),
        ),
      ),
    );
  const restricted = await ctx.db
    .select({ id: channels.id })
    .from(channels)
    .innerJoin(projects, eq(projects.id, channels.projectId))
    .where(
      and(
        inArray(channels.id, channelIds),
        eq(channels.workspaceId, ctx.actor.workspaceId),
        exists(restrictedViewer),
      ),
    );
  return new Set(restricted.map((c) => c.id));
}
