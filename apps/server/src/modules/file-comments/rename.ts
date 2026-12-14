import { channels } from "@work-system/db/schema/conversations";
import { fileChannels } from "@work-system/db/schema/file-comments";
import { and, eq, inArray, sql } from "drizzle-orm";
import type { CommandContext } from "../../registry.ts";

export async function lockFilePaths(
  ctx: CommandContext,
  projectId: string,
  paths: string[],
) {
  // Lock absent destinations as well. First posts take this same path lock.
  for (const path of [...new Set(paths)].sort()) {
    const key = JSON.stringify(["file-channel", projectId, path]);
    await ctx.db.execute(
      sql`select pg_advisory_xact_lock(hashtextextended(${key},0))`,
    );
  }
}

export async function moveFileChannelsForRenames(
  ctx: CommandContext,
  {
    projectId,
    renames,
  }: {
    projectId: string;
    renames: readonly { oldPath: string; newPath: string }[];
  },
) {
  if (!renames.length) return;
  const paths = renames.flatMap(({ oldPath, newPath }) => [oldPath, newPath]);
  await lockFilePaths(ctx, projectId, paths);
  const rows = await ctx.db
    .select()
    .from(fileChannels)
    .where(
      and(
        eq(fileChannels.projectId, projectId),
        inArray(fileChannels.path, paths),
      ),
    );
  const sources = new Map(rows.map((row) => [row.path, row.channelId]));
  const occupied = new Set(sources.keys());
  for (const { oldPath, newPath } of renames) {
    const channelId = sources.get(oldPath);
    if (!channelId || occupied.has(newPath)) continue;
    await ctx.db
      .update(fileChannels)
      .set({ path: newPath })
      .where(eq(fileChannels.channelId, channelId));
    await ctx.db
      .update(channels)
      .set({
        name: newPath,
        folderPath: newPath.split("/").slice(0, -1).join("/"),
      })
      .where(eq(channels.id, channelId));
    sources.delete(oldPath);
    occupied.add(newPath);
    // Channel delivery rechecks project access and visiblePost for this reader.
    await ctx.emit(
      "fileChannel.pathChanged",
      { projectId, channelId, oldPath, newPath },
      { type: "channel", id: channelId },
    );
  }
}
