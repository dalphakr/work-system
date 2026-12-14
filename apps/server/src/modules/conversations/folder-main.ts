import { channels } from "@work-system/db/schema/conversations";
import { and, asc, desc, eq, inArray, ne, sql } from "drizzle-orm";
import type { CommandContext } from "../../registry.ts";

export function projectFolderMains(
  ctx: CommandContext,
  projectId: string,
  folderPaths: string[],
) {
  return ctx.db
    .selectDistinctOn([channels.folderPath], {
      id: channels.id,
      name: channels.name,
      folderPath: channels.folderPath,
    })
    .from(channels)
    .where(
      and(
        eq(channels.workspaceId, ctx.actor.workspaceId),
        eq(channels.projectId, projectId),
        eq(channels.type, "project"),
        eq(channels.archived, false),
        inArray(channels.folderPath, folderPaths),
      ),
    )
    .orderBy(
      channels.folderPath,
      desc(channels.isMain),
      // Older rows have no explicit main. Preserve the root default and use creation order elsewhere.
      desc(channels.isDefault),
      asc(channels.createdAt),
      asc(channels.id),
    );
}

export async function projectParentChannels(
  ctx: CommandContext,
  projectId: string,
  folderPath: string,
) {
  if (!folderPath) return [];
  const parts = folderPath.split("/");
  const paths = parts.map((_, depth) => parts.slice(0, depth).join("/"));
  const mains = await projectFolderMains(ctx, projectId, paths);
  return paths
    .reverse()
    .flatMap((path) => mains.find((main) => main.folderPath === path) ?? []);
}

// Serializes changes to a project's channel folders and their main channels
// (01 C-26, C-27). One lock covers the whole project: a channel only moves
// between folders of its own project, so a command that holds it never sees
// the channel's folder change and never needs a second folder lock.
export async function lockProjectChannels(
  ctx: CommandContext,
  projectId: string,
) {
  const key = JSON.stringify([ctx.actor.workspaceId, projectId]);
  await ctx.db.execute(
    sql`select pg_advisory_xact_lock(hashtextextended(${key}, 1047))`,
  );
}

export async function isFirstProjectFolderChannel(
  ctx: CommandContext,
  projectId: string,
  folderPath: string,
) {
  await lockProjectChannels(ctx, projectId);
  const [current] = await projectFolderMains(ctx, projectId, [folderPath]);
  return !current;
}

export async function folderMain(
  ctx: CommandContext,
  projectId: string,
  folderPath: string,
) {
  const [current] = await projectFolderMains(ctx, projectId, [folderPath]);
  return current;
}

/**
 * Stores `channelId` as the folder's one main channel. Older folders may have
 * none stored and take the first channel, so a successor or the kept main is
 * written down; a channel restored or moved in later doesn't take its place
 * by being older (C-26). Call it with the folder locked.
 */
export async function storeFolderMain(
  ctx: CommandContext,
  projectId: string,
  folderPath: string,
  channelId: string,
) {
  await ctx.db
    .update(channels)
    .set({ isMain: false })
    .where(
      and(
        eq(channels.workspaceId, ctx.actor.workspaceId),
        eq(channels.projectId, projectId),
        eq(channels.folderPath, folderPath),
        eq(channels.isMain, true),
        ne(channels.id, channelId),
      ),
    );
  await ctx.db
    .update(channels)
    .set({ isMain: true })
    .where(eq(channels.id, channelId));
}
