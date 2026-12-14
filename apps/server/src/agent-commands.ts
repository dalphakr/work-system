import { delegatedActionName } from "@work-system/protocol/agent-runs";
import { z } from "zod";
import { checkDataPullAgentInput } from "./data-pull-agent.ts";
import type { Registry } from "./registry.ts";

// Commands an Agent may call with a run delegation (04 9-7, 9-8). Anything
// missing here is refused, so a new state-changing command stays closed until
// it is classified. "auto" runs without approval: reads, personal state, and
// creations or edits of Private targets. "approval" goes through
// agentRun.previewAction, and the registered Agent action decides per call
// whether the change is visible to other members and needs the owner's approval
// (9-5). A run in Full access skips that approval (9-13).
const auto = [
  // 01
  "rdb.refreshStructure",
  "schema.list",
  "table.list",
  "table.describe",
  "table.rows",
  "dataHistory.list",
  "dataHistory.get",
  "dataBranch.list",
  "entity.list",
  "entity.get",
  "metric.list",
  "metric.query",
  "metricView.get",
  "rdb.listMembers",
  "rdb.list",
  "rdb.get",
  "data.query",
  "data.cancel",
  "channel.list",
  "channel.get",
  "channel.listMembers",
  "channel.mentionable",
  "thread.listInChannel",
  "thread.get",
  "thread.listReplies",
  "thread.listShares",
  "reaction.list",
  "thread.shareTargets",
  "thread.listAgentRoots",
  "attachment.get",
  "attachment.read",
  "attachment.upload",
  "channel.markRead",
  "thread.markRead",
  "channel.setSubChannelDisplay",
  // 02
  "server.getInfo",
  "me.get",
  "workspace.get",
  "server.getNetworkSettings",
  "member.list",
  "member.get",
  "invitation.list",
  "session.list",
  "me.updatePreferences",
  "preference.getConversation",
  "preference.getSendKey",
  "preference.setSendKey",
  "auth.signOut",
  "session.end",
  // 03
  "projects.github.status",
  "projects.github.repositories",
  "projects.github.repositoryOwner",
  "projects.github.teams",
  "projects.list",
  "projects.browse",
  "projects.get",
  "projects.identifier",
  "projects.issue.get",
  "projects.issue.list",
  "projects.issue.completion",
  "projects.pull.get",
  "projects.pull.list",
  "projects.pull.files",
  "projects.pull.timeline",
  "projects.pull.refresh",
  "projects.pull.mergeOptions",
  "pullRequest.getDataChanges",
  "dataDiff.get",
  "pullRequest.generateDescription",
  "pullRequest.suggestResolution",
  "projects.pull.createPrivate",
  "pullRequest.createFromThread",
  "review.createFromThread",
  "projects.review.listPrivate",
  "projects.review.getPrivate",
  "projects.review.savePrivate",
  // 05
  "dm.list",
  "notification.list",
  "notification.get",
  "thread.listFollowed",
  "thread.listSent",
  "thread.listSentChannels",
  "later.list",
  "later.savedCount",
  "search.threads",
  "search.channels",
  "search.members",
  "unread.getSummary",
  "dm.close",
  "notification.markRead",
  "notification.markUnread",
  "notification.markAllRead",
  "thread.follow",
  "thread.unfollow",
  "channel.setNotificationLevel",
  "preference.setNotificationBanner",
  "later.save",
  "later.setCompleted",
  "later.remove",
  // 06
  "projects.files.listTree",
  "projects.files.read",
  "dataChannel.get",
  "dataChannel.ensure",
  "fileChannel.get",
  "fileChannel.ensure",
  "thread.listFiles",
  "file.listMentions",
  // 07
  "plugin.list",
  "plugin.get",
  "plugin.listCandidates",
  "plugin.inspect",
  "customFile.list",
  "pluginToolResult.get",
  // 04
  "context.getChannel",
  "context.getThread",
  "context.assemble",
  "agentRun.list",
  "agentRun.previewAction",
  "aiModel.list",
  "aiModel.listUsage",
];
const approval = [
  // 01
  "thread.create",
  "thread.update",
  "thread.delete",
  "thread.publish",
  "thread.share",
  "reaction.add",
  "reaction.remove",
  "channel.create",
  "channel.join",
  "channel.leave",
  "channel.update",
  "channel.addMembers",
  "channel.archive",
  "channel.unarchive",
  "channel.move",
  "channel.setMain",
  // 02
  "me.updateProfile",
  "workspace.update",
  "server.setPublicAddress",
  "server.setLanAccess",
  "member.setRole",
  "member.reactivate",
  "member.deactivate",
  "invitation.create",
  "invitation.revoke",
  // 03
  "projects.create",
  "projects.update",
  "data.apply",
  "rdb.update",
  "rdb.disconnect",
  "rdb.reconnect",
  "rdb.addMembers",
  "rdb.removeMember",
  "rdb.setMemberRole",
  "rdb.join",
  "rdb.leave",
  "projects.join",
  "projects.addMembers",
  "projects.changeMember",
  "projects.github.retryAccess",
  "projects.leave",
  "projects.archive",
  "projects.delete",
  "projects.issue.createFromThread",
  "projects.issue.create",
  "projects.issue.update",
  "projects.issue.regenerateTitle",
  "projects.issue.remove",
  "projects.issue.ensureBranch",
  "projects.pull.create",
  "projects.pull.change",
  "projects.pull.summary",
  "projects.pull.merge",
  "pullRequest.merge",
  "pullRequest.update",
  "pullRequest.addDataChanges",
  "pullRequest.checkData",
  "pullRequest.resolveDataConflict",
  "pullRequest.applyData",
  "projects.pull.requestReview",
  "projects.review.submit",
  "projects.review.publishPrivate",
  // 05
  "dm.open",
  "dm.createGroup",
  // 07
  "plugin.add",
  "plugin.checkForUpdates",
  "plugin.setActiveRelease",
  "plugin.setEnabled",
  "plugin.setRunOn",
  "plugin.restart",
  "plugin.setDefaultForExtension",
  "plugin.remove",
  // 04
  "context.editChannel",
  "context.editThread",
  "context.refresh",
  "aiModel.create",
  "aiModel.connect",
  "aiModel.update",
  "aiModel.refreshModels",
  "aiModel.remove",
  "aiModel.setWorkspaceDefault",
  "aiModel.setWorkspaceFallbackOrder",
];
export const agentCommands = new Map<string, "auto" | "approval">([
  ...auto.map((name) => [name, "auto"] as const),
  ...approval.map((name) => [name, "approval"] as const),
]);

const fields = z.record(z.string(), z.unknown());

// An Agent's post or Issue stays Private unless it passes visibility public,
// which then takes the approval ruling of its group (9-4, 9-14).
export function agentInput(name: string, input: unknown) {
  checkDataPullAgentInput(name, input);
  const object = fields.safeParse(input);
  if (!object.success) return input;
  if (name === "thread.create" || name === "projects.issue.create")
    return { visibility: "private", ...object.data };
  return input;
}

export function checkAgentCommands(registry: Registry) {
  for (const [name, access] of agentCommands) {
    if (!registry.commands.has(name))
      throw new Error(`Unknown Agent command: ${name}`);
    if (
      access === "approval" &&
      (!registry.agentActions.has(name) ||
        !delegatedActionName.safeParse(name).success)
    )
      throw new Error(`Agent command without an approval check: ${name}`);
  }
}
