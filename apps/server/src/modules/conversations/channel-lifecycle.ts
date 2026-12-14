import { channels } from "@work-system/db/schema/conversations";
import { conversationCommands as c } from "@work-system/protocol/conversations";
import { eq } from "drizzle-orm";
import {
  type CommandContext,
  CommandError,
  type Registry,
} from "../../registry.ts";
import { requireProject } from "../projects/access.ts";
import {
  type Channel,
  channelView,
  denied,
  missing,
  requireChannel,
} from "./access.ts";
import { requireChannelManager } from "./channel-manager.ts";
import {
  folderMain,
  lockProjectChannels,
  storeFolderMain,
} from "./folder-main.ts";

// Locks a channel for a change that may touch its folder's main channel
// (01 C-26). A project channel's project lock comes before the row lock, the
// order every folder change uses: storeFolderMain updates other channels' rows
// in the folder, so a row lock taken first would wait on another command
// holding the project while that one waits on the row (40P01). The row is read
// again under the lock, so a channel moved meanwhile is seen in its new folder.
// "no key update" is enough for these changes and leaves the row free for
// foreign-key checks: posting in the channel, or recording a sub-channel event
// to it (01 C-23) after that transaction's first event, doesn't wait on a
// command that holds the row and waits for the workspace's event row.
async function lockedChannel(ctx: CommandContext, channelId: string) {
  const seen = await requireChannel(ctx, channelId);
  if (seen.type !== "workspace" && seen.type !== "project")
    throw new CommandError("invalid_input", "Choose a channel.");
  const folder = projectFolder(seen);
  if (folder) await lockProjectChannels(ctx, folder.projectId);
  const [row] = await ctx.db
    .select()
    .from(channels)
    .where(eq(channels.id, seen.id))
    .for("no key update");
  return row ?? missing();
}

function projectFolder(channel: Channel) {
  return channel.type === "project" && channel.projectId
    ? { projectId: channel.projectId, folderPath: channel.folderPath }
    : undefined;
}

// After the folder's main channel was archived or moved out, the earliest
// created channel left becomes main (01 C-26). Returns it, if the folder has one.
async function succeed(
  ctx: CommandContext,
  folder: { projectId: string; folderPath: string },
) {
  const next = await folderMain(ctx, folder.projectId, folder.folderPath);
  if (next)
    await storeFolderMain(ctx, folder.projectId, folder.folderPath, next.id);
  return next?.id;
}

async function emitUpdated(ctx: CommandContext, channelIds: string[]) {
  for (const channelId of channelIds)
    await ctx.emit(
      "channel.updated",
      { channelId },
      { type: "channel", id: channelId },
    );
}

async function updatedView(ctx: CommandContext, channelId: string) {
  const [row] = await ctx.db
    .select()
    .from(channels)
    .where(eq(channels.id, channelId));
  return channelView(ctx, row ?? missing());
}

export function registerChannelLifecycle(registry: Registry) {
  // Channel managers archive a channel (01 C-10, D-34). It keeps its
  // participants and read positions. A main channel hands the folder to the
  // earliest created channel left (C-26).
  registry.register(c.archiveChannel, async ({ channelId }, ctx) => {
    const channel = await lockedChannel(ctx, channelId);
    await requireChannelManager(ctx, channel);
    if (channel.archived) return channelView(ctx, channel);
    const folder = projectFolder(channel);
    const changed = [channel.id];
    if (folder) {
      const main = await folderMain(ctx, folder.projectId, folder.folderPath);
      await ctx.db
        .update(channels)
        .set({ archived: true, isMain: false })
        .where(eq(channels.id, channel.id));
      if (main?.id === channel.id) {
        const next = await succeed(ctx, folder);
        if (next) changed.push(next);
      }
    } else
      await ctx.db
        .update(channels)
        .set({ archived: true })
        .where(eq(channels.id, channel.id));
    await emitUpdated(ctx, changed);
    return updatedView(ctx, channel.id);
  });

  // Restoring brings the channel back as it was. It becomes main only in a
  // folder that has none (C-26, D-40).
  registry.register(c.unarchiveChannel, async ({ channelId }, ctx) => {
    const channel = await lockedChannel(ctx, channelId);
    await requireChannelManager(ctx, channel);
    if (!channel.archived) return channelView(ctx, channel);
    const folder = projectFolder(channel);
    if (folder) {
      const main = await folderMain(ctx, folder.projectId, folder.folderPath);
      await ctx.db
        .update(channels)
        .set({ archived: false, isMain: false })
        .where(eq(channels.id, channel.id));
      await storeFolderMain(
        ctx,
        folder.projectId,
        folder.folderPath,
        main?.id ?? channel.id,
      );
    } else
      await ctx.db
        .update(channels)
        .set({ archived: false })
        .where(eq(channels.id, channel.id));
    await emitUpdated(ctx, [channel.id]);
    return updatedView(ctx, channel.id);
  });

  // Channel managers move a project channel to another folder of the same
  // project (C-27). It becomes main where the folder has none; a main channel
  // moving out hands its folder on (C-26). The folder needn't exist in the
  // repository.
  registry.register(c.moveChannel, async ({ channelId, folderPath }, ctx) => {
    const channel = await lockedChannel(ctx, channelId);
    const from = projectFolder(channel);
    if (!from)
      throw new CommandError("invalid_input", "Choose a project channel.");
    await requireChannelManager(ctx, channel);
    if (channel.archived) denied("This channel is archived.");
    if (channel.folderPath === folderPath) return channelView(ctx, channel);
    const to = { projectId: from.projectId, folderPath };
    const leaving = await folderMain(ctx, from.projectId, from.folderPath);
    const staying = await folderMain(ctx, to.projectId, to.folderPath);
    await ctx.db
      .update(channels)
      .set({ folderPath, isMain: false })
      .where(eq(channels.id, channel.id));
    const changed = [channel.id];
    if (leaving?.id === channel.id) {
      const next = await succeed(ctx, from);
      if (next) changed.push(next);
    }
    await storeFolderMain(
      ctx,
      to.projectId,
      to.folderPath,
      staying?.id ?? channel.id,
    );
    await emitUpdated(ctx, changed);
    return updatedView(ctx, channel.id);
  });

  // The project's owners and admins choose the folder's main channel (C-26,
  // D-22). The workspace role gives nothing here (02 P-04).
  registry.register(c.setMainChannel, async ({ channelId }, ctx) => {
    const channel = await lockedChannel(ctx, channelId);
    const folder = projectFolder(channel);
    if (!folder)
      throw new CommandError("invalid_input", "Choose a project channel.");
    const project = await requireProject(ctx, folder.projectId, true);
    if (project.role !== "owner" && project.role !== "admin")
      denied("Only project owners and admins can change the main channel.");
    if (channel.archived) denied("This channel is archived.");
    const main = await folderMain(ctx, folder.projectId, folder.folderPath);
    await storeFolderMain(ctx, folder.projectId, folder.folderPath, channel.id);
    if (main?.id === channel.id) return updatedView(ctx, channel.id);
    await emitUpdated(ctx, main ? [channel.id, main.id] : [channel.id]);
    return updatedView(ctx, channel.id);
  });
}
