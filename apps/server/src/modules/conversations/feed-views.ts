import { projects } from "@work-system/db/schema/projects";
import { and, eq, inArray } from "drizzle-orm";
import type { CommandContext } from "../../registry.ts";
import { channelView, requireChannel, type Thread } from "./access.ts";
import { channelLocationLabel, channelLocationTarget } from "./location.ts";
import { replyParents } from "./parent-lines.ts";
import type { InboxFilter } from "./scope.ts";
import { unreadThreads } from "./unread.ts";
import { threadViews } from "./views.ts";

export async function feedViews(
  ctx: CommandContext,
  rows: Thread[],
  filter?: InboxFilter,
) {
  if (!rows.length) return [];
  const views = await threadViews(ctx, rows, filter),
    { unreadThreadIds, directCounts } = await unreadThreads(ctx, filter);
  const rooms = new Map<string, Awaited<ReturnType<typeof channelView>>>();
  for (const id of new Set(rows.map((t) => t.channelId)))
    rooms.set(id, await channelView(ctx, await requireChannel(ctx, id)));
  const projectRows = await ctx.db
    .select({ id: projects.id, name: projects.name })
    .from(projects)
    .where(
      and(
        eq(projects.workspaceId, ctx.actor.workspaceId),
        inArray(
          projects.id,
          [...rooms.values()].flatMap((r) =>
            r.projectId ? [r.projectId] : [],
          ),
        ),
      ),
    );
  const locations = new Map<string, string>();
  const locationTargets = new Map<
    string,
    Awaited<ReturnType<typeof channelLocationTarget>>
  >();
  for (const room of rooms.values()) {
    const project = projectRows.find((p) => p.id === room.projectId);
    locations.set(
      room.id,
      await channelLocationLabel(ctx, room, room.name, project?.name),
    );
    locationTargets.set(room.id, await channelLocationTarget(ctx, room));
  }
  const parents = await replyParents(ctx, rows);
  return views.flatMap((t) => {
    const room = rooms.get(t.channelId);
    if (!room) return [];
    const parent = parents.get(t.id);
    return [
      {
        ...t,
        location: locations.get(room.id) ?? room.name,
        locationTarget: locationTargets.get(room.id) ?? null,
        projectId: room.projectId,
        parentFirstLine: parent?.parentFirstLine.slice(0, 160) ?? null,
        ...(parent?.parentBodyPending && {
          parentBodyPending: parent.parentBodyPending,
        }),
        unread: unreadThreadIds.has(t.id),
        ...((filter?.excludePrivateThreads || filter?.excludeRunEvents) && {
          unreadReplyCount: Math.min(t.replyCount, directCounts.get(t.id) ?? 0),
        }),
      },
    ];
  });
}
