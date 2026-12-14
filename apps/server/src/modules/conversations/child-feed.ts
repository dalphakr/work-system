import { members } from "@work-system/db/schema/account";
import {
  channelMembers,
  channels,
  threads,
} from "@work-system/db/schema/conversations";
import { externalRdbs } from "@work-system/db/schema/external-rdb";
import {
  projectMembers,
  projects,
  repositoryGrants,
} from "@work-system/db/schema/projects";
import {
  externalTableChannels,
  tableChannels,
} from "@work-system/db/schema/table-comments";
import { and, eq, inArray, isNotNull, isNull, ne, or, sql } from "drizzle-orm";
import type { CommandContext } from "../../registry.ts";
import { projectVisibility } from "../projects/access.ts";
import { activeParticipant } from "../structured-data/builtin-access.ts";
import {
  channelRdbId,
  externalRdbParticipant,
} from "../structured-data/data-channel-access.ts";
import type { Channel } from "./access.ts";
import { projectFolderMains } from "./folder-main.ts";

// C-22/C-24 use today's folder main, even for posts made before it became main.
// FC-06 also puts files in the main's own folder beneath it.
export function childFeedChannels(ctx: CommandContext, parent: Channel) {
  if (parent.type === "rdb" || parent.type === "schema") {
    // requireChannel already checked this RDB's reader at the entry point.
    const rdbId = channelRdbId(parent);
    const isBuiltin = rdbId === parent.workspaceId;
    const canPost = ctx.db
      .select({ id: members.id })
      .from(members)
      .where(
        and(
          eq(members.workspaceId, ctx.actor.workspaceId),
          eq(members.id, ctx.actor.memberId),
          isBuiltin ? activeParticipant(ctx) : externalRdbParticipant(rdbId),
        ),
      );
    const sameRdb = isBuiltin
      ? sql`coalesce(${channels.rdbId}, ${channels.workspaceId}::uuid) = ${rdbId}::uuid`
      : eq(channels.rdbId, rdbId);
    const visibleExternalChild = sql`(
      ${channels.type} = 'metric_view'
      or (
        ${channels.type} = 'schema'
        and exists (
          select 1
          from ${externalRdbs} er
          where er.id = ${rdbId}::uuid
            and er.archived_at is null
            and er.included_schemas @> jsonb_build_array(${channels.name}::text)
        )
      )
      or (
        ${channels.type} = 'table'
        and exists (
          select 1
          from ${externalTableChannels} etc
          join ${externalRdbs} er on er.id = etc.rdb_id
          where etc.channel_id = ${channels.id}
            and er.id = ${rdbId}::uuid
            and er.archived_at is null
            and er.included_schemas @> jsonb_build_array(etc.schema_name::text)
        )
      )
    )`;
    return ctx.db
      .select({
        id: channels.id,
        name: channels.name,
        type: channels.type,
        canPost: sql<boolean>`exists (${canPost})`.as("can_post"),
      })
      .from(channels)
      .where(
        and(
          eq(channels.workspaceId, parent.workspaceId),
          sameRdb,
          parent.type === "rdb"
            ? and(
                inArray(channels.type, ["schema", "table", "metric_view"]),
                isBuiltin ? undefined : visibleExternalChild,
              )
            : isBuiltin
              ? inArray(
                  channels.id,
                  ctx.db
                    .select({ id: tableChannels.channelId })
                    .from(tableChannels)
                    .where(
                      and(
                        eq(tableChannels.workspaceId, parent.workspaceId),
                        eq(tableChannels.schemaName, parent.name),
                      ),
                    ),
                )
              : inArray(
                  channels.id,
                  ctx.db
                    .select({ id: externalTableChannels.channelId })
                    .from(externalTableChannels)
                    .where(
                      and(
                        eq(
                          externalTableChannels.workspaceId,
                          parent.workspaceId,
                        ),
                        eq(externalTableChannels.rdbId, rdbId),
                        eq(externalTableChannels.schemaName, parent.name),
                      ),
                    ),
                ),
        ),
      )
      .as("feed_child");
  }
  if (parent.type !== "project" || !parent.projectId || parent.archived) return;
  const main = projectFolderMains(ctx, parent.projectId, [
    parent.folderPath,
  ]).as("feed_folder_main");
  const below = parent.folderPath
    ? sql`starts_with(${channels.folderPath}, ${parent.folderPath + "/"})`
    : ne(channels.folderPath, "");
  return ctx.db
    .select({
      id: channels.id,
      name: channels.name,
      type: channels.type,
      canPost:
        sql<boolean>`coalesce(${isNotNull(projectMembers.userId)} and ${repositoryGrants.state} = 'granted'
        and not ${projects.archived} and not ${channels.archived}
        and (${channels.type} = 'file' or ${isNotNull(channelMembers.userId)}), false)`.as(
          "can_post",
        ),
    })
    .from(channels)
    .innerJoin(main, eq(main.id, parent.id))
    .innerJoin(projects, eq(projects.id, channels.projectId))
    .leftJoin(
      projectMembers,
      and(
        eq(projectMembers.projectId, projects.id),
        eq(projectMembers.userId, ctx.actor.memberId),
      ),
    )
    .leftJoin(
      repositoryGrants,
      and(
        eq(repositoryGrants.projectId, projects.id),
        eq(repositoryGrants.memberId, ctx.actor.memberId),
      ),
    )
    .leftJoin(
      channelMembers,
      and(
        eq(channelMembers.channelId, channels.id),
        eq(channelMembers.userId, ctx.actor.memberId),
      ),
    )
    .where(
      and(
        eq(channels.workspaceId, ctx.actor.workspaceId),
        eq(channels.projectId, parent.projectId),
        projectVisibility(ctx.actor),
        inArray(channels.type, ["project", "file"]),
        or(
          below,
          and(
            eq(channels.type, "file"),
            eq(channels.folderPath, parent.folderPath),
          ),
        ),
      ),
    )
    .as("feed_child");
}

export const publicChildRoot = and(
  isNull(threads.parentThreadId),
  eq(threads.isPrivate, false),
  isNotNull(threads.publishedAt),
  isNull(threads.deletedAt),
  ne(threads.type, "activity"),
);
