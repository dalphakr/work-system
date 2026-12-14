import type { CommandContext } from "../../registry.ts";
import { readProject, requireProject } from "../projects/access.ts";
import { type Channel, denied } from "./access.ts";

/**
 * Channel managers (01 C-09, D-22). A workspace channel's creator and the
 * workspace Owner and Admins manage it. A project channel's creator manages it
 * while still a project member, along with the project's owner and admins; the
 * workspace role gives nothing there. An archived project's channels only read
 * (C-10). The channel's own archived state is left to each command, since
 * managers unarchive it. Any participant names a group DM (05 DM-15).
 */
export async function managesChannel(ctx: CommandContext, channel: Channel) {
  if (channel.type === "group_dm") return true;
  if (channel.type !== "workspace" && channel.type !== "project") return false;
  const creator = channel.creatorId === ctx.actor.memberId;
  if (!channel.projectId) return creator || ctx.actor.role !== "member";
  const project = await readProject(ctx.db, ctx.actor, channel.projectId);
  if (!project?.role || project.archived || project.access !== "granted")
    return false;
  return creator || project.role === "owner" || project.role === "admin";
}

export async function requireChannelManager(
  ctx: CommandContext,
  channel: Channel,
) {
  // The project's own refusals (not a member, archived, access pending) first.
  if (channel.projectId) await requireProject(ctx, channel.projectId, true);
  if (!(await managesChannel(ctx, channel)))
    denied("Only channel managers can change this channel.");
}
