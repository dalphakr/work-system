import {
  actionGroupLabels,
  delegatedActionGroup,
  delegatedActionName,
  mayTakeTwoSteps,
} from "@work-system/protocol/agent-runs";
import { agentCommands } from "./agent-commands.ts";

// 04 9-16: each Work System tool says who sees its result and whether it can
// be undone in the first sentence of its description, and carries MCP
// annotations. Reads share one sentence. Every other Agent command needs its
// own note, so a new command can't be offered without one.
const readNote =
  "Reads Work System data. Nothing changes, and only you see the result.";
const reads = new Set([
  "rdb.refreshStructure",
  "schema.list",
  "table.list",
  "table.describe",
  "table.rows",
  "dataHistory.list",
  "dataBranch.list",
  "dataHistory.get",
  "entity.list",
  "entity.get",
  "metric.list",
  "metric.query",
  "metricView.get",
  "dataChannel.get",
  "rdb.listMembers",
  "rdb.list",
  "rdb.get",
  "data.query",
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
  "server.getInfo",
  "me.get",
  "workspace.get",
  "server.getNetworkSettings",
  "member.list",
  "member.get",
  "invitation.list",
  "session.list",
  "preference.getConversation",
  "preference.getSendKey",
  "projects.github.status",
  "projects.github.repositoryOwner",
  "projects.github.repositories",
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
  "projects.review.listPrivate",
  "projects.review.getPrivate",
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
  "projects.files.listTree",
  "projects.files.read",
  "fileChannel.get",
  "thread.listFiles",
  "file.listMentions",
  "plugin.list",
  "plugin.get",
  "plugin.listCandidates",
  "plugin.inspect",
  "customFile.list",
  "pluginToolResult.get",
  "context.getChannel",
  "context.getThread",
  "context.assemble",
  "agentRun.list",
  "aiModel.list",
  "aiModel.listUsage",
]);
const ownSettings =
  "Changes your own settings. Nobody else sees them, and you can change them back.";
const ownNotifications =
  "Changes your own notification state. Nobody else sees it, and you can change it back.";
const ownLater =
  "Changes your own Later list. Nobody else sees it, and you can change it back.";
const changeNotes: Record<string, string> = {
  "data.cancel": "Cancels only your query. No stored data changes.",
  // Private work and the owner's own state.
  "attachment.upload":
    "Uploads a file that nobody else sees until you put its address in a post. You can leave it unused.",
  "channel.markRead":
    "Marks the channel read for you. Nobody else sees it, and new posts make it unread again.",
  "thread.markRead":
    "Marks the thread read for you. Nobody else sees it, and new replies make it unread again.",
  "channel.setSubChannelDisplay": ownSettings,
  "me.updatePreferences": ownSettings,
  "preference.setSendKey": ownSettings,
  "preference.setNotificationBanner": ownSettings,
  "channel.setNotificationLevel": ownSettings,
  "auth.signOut":
    "Signs the owner out of this session. Nobody else sees it, and the owner has to sign in again to undo it.",
  "session.end":
    "Ends one of the owner's sign-in sessions. Nobody else sees it, and that device has to sign in again to undo it.",
  "projects.issue.create":
    "Creates an issue. A Private issue is seen only by you, and a public one by everyone who can see the project channel; you can remove it later.",
  "pullRequest.createFromThread":
    "Keeps this private thread and its replies under the Issue. The thread body becomes the PR description, and nothing reaches GitHub until publication.",
  "review.createFromThread":
    "Keeps this private thread and its replies under the pull request. The thread body becomes the review summary, and nothing reaches GitHub until submission.",
  "projects.pull.createPrivate":
    "Creates a Private pull request thread that only you see. Nothing reaches GitHub until it is published, and the thread can't be deleted.",
  "projects.review.savePrivate":
    "Saves a Private review draft that only you see. Nothing reaches GitHub until it is published, and you can save it again.",
  "dm.close":
    "Hides a direct message from your list. Nobody else sees it, and the owner opening the conversation in the app brings it back.",
  "notification.markRead": ownNotifications,
  "notification.markUnread": ownNotifications,
  "notification.markAllRead": ownNotifications,
  "thread.follow":
    "Follows a thread for you. Nobody else sees it, and you can unfollow it.",
  "thread.unfollow":
    "Stops following a thread for you. Nobody else sees it, and you can follow it again.",
  "later.save": ownLater,
  "later.setCompleted": ownLater,
  "later.remove": ownLater,
  "dataChannel.ensure":
    "Creates the requested data comment channel if needed. Readers can see the channel. No post is created.",
  "fileChannel.ensure":
    "Gets a file's comment channel and creates it when it is missing. Nobody sees anything until a post is written there, so there is nothing to undo.",
  "agentRun.previewAction":
    "Records a pending call for the owner to approve. Only the owner sees the approval card, and a denied or unanswered call changes nothing.",
  // Posts
  "thread.create":
    "Creates a post or reply. A Private post is seen only by you, and a public one by everyone who can see the channel; you can edit or delete it later.",
  "thread.update":
    "Edits your post. Everyone who can see a public post sees the change, and you can edit it again.",
  "thread.delete":
    "Deletes your post for everyone who can see it. This can't be undone.",
  "thread.publish":
    "Makes a Private thread public to everyone who can see the channel, and a Private review also goes to GitHub. This can't be undone.",
  "thread.share":
    "Shares a thread into another channel or conversation, whose members see it. You can delete the shared post later.",
  "reaction.add":
    "Adds your reaction, which everyone who can see the post sees. You can remove it later.",
  "reaction.remove":
    "Removes your reaction for everyone who can see the post. You can add it again.",
  "context.editThread":
    "Changes a thread's Context, which later Agent runs in the thread use and its readers can see. You can edit it again.",
  "context.refresh":
    "Rebuilds a channel's or thread's Context for later Agent runs there, which its readers can see. You can edit it again.",
  // Channels and conversations
  "channel.create":
    "Creates a channel that its members and the workspace members it is open to see. It stays until someone archives it in the app.",
  "channel.update":
    "Changes a channel's or group conversation's name or description for everyone who can see it. You can change it back.",
  "channel.join":
    "Joins you to a channel, and its members see that you joined. You can leave later.",
  "channel.leave":
    "Removes you from a channel or group conversation, and its members see that you left. You can join a channel open to you again, but someone has to add you back to a group conversation.",
  "channel.addMembers":
    "Adds people to a channel or group conversation, which they and its members see. The added people stay until they leave.",
  "channel.archive":
    "Archives a channel for all its participants: it leaves their sidebars and only reads until a channel manager restores it.",
  "channel.unarchive":
    "Restores an archived channel with its participants and read positions, which they see. You can archive it again.",
  "channel.move":
    "Moves a project channel to another folder of its project, which changes the channel hierarchy everyone in the project sees. You can move it back.",
  "channel.setMain":
    "Makes a project channel its folder's main channel, which changes the channel hierarchy everyone in the project sees. You can choose the earlier channel again.",
  "dm.open":
    "Opens an existing direct message without changing anything, or creates a new direct message that both participants can see. A created direct message stays, and you can hide it from your list later.",
  "dm.createGroup":
    "Creates a group conversation that its members see. It stays after it is created.",
  "context.editChannel":
    "Changes a channel's Context, which later Agent runs in the channel use and its members can see. You can edit it again.",
  // Workspace admin
  "me.updateProfile":
    "Changes your profile, which everyone in the workspace sees. You can change it back.",
  "server.setPublicAddress":
    "Checks or changes the server address used for new shared links. The owner can change it back.",
  "server.setLanAccess":
    "Allows or blocks teammates on the local network from reaching the host Mac. Turning it off disconnects them. The owner can turn it back on.",
  "workspace.update":
    "Changes the workspace settings for everyone in it. You can change them back.",
  "member.setRole":
    "Changes what a member can do in the workspace, which they see. You can change it back.",
  "member.reactivate":
    "Lets a deactivated member sign in again, which they and admins see. You can deactivate them again.",
  "member.deactivate":
    "Stops a member from signing in, which everyone in the workspace sees. Reactivating them restores sign-in, but their deleted personal models and sessions and the transferred ownership of their projects don't come back.",
  "invitation.create":
    "Creates an invitation to the workspace that admins see. You can revoke it before it is accepted.",
  "invitation.revoke":
    "Revokes an invitation so it can't be accepted. This can't be undone; create a new invitation instead.",
  "plugin.add":
    "Adds a plugin for everyone in the workspace. You can turn it off or remove it later.",
  "plugin.checkForUpdates":
    "Checks a plugin's source for new releases, which admins see. It changes nothing you need to undo.",
  "plugin.setActiveRelease":
    "Switches the plugin release everyone in the workspace uses. You can switch back.",
  "plugin.setEnabled":
    "Turns a plugin on or off for everyone in the workspace. You can change it back.",
  "plugin.setRunOn":
    "Changes whether a plugin runs on the workspace server or on each member's computer for everyone in the workspace. You can change it back.",
  "plugin.restart":
    "Restarts a plugin for everyone using it. It changes nothing you need to undo.",
  "plugin.setDefaultForExtension":
    "Sets which plugin opens a file type for everyone in the workspace. You can change it back.",
  "plugin.remove":
    "Removes a plugin for everyone in the workspace. This can't be undone.",
  "aiModel.create":
    "Adds a model connection, for everyone in the workspace when scope is workspace or only for you when scope is personal. You can edit or remove it later.",
  "aiModel.connect":
    "Checks a workspace model provider endpoint and lists its available models. Nothing is saved to the workspace.",
  "aiModel.update":
    "Changes a model connection's settings, for everyone in the workspace when it is or becomes a workspace model or only for you when it stays personal. You can change them back.",
  "aiModel.refreshModels":
    "Refreshes the model list of a model connection for everyone who uses it. It changes nothing you need to undo.",
  "aiModel.remove":
    "Removes a model connection, for everyone when it is a workspace model. This can't be undone.",
  "aiModel.setWorkspaceDefault":
    "Sets the default model for everyone in the workspace. You can change it back.",
  "aiModel.setWorkspaceFallbackOrder":
    "Sets the order of fallback workspace models for everyone. You can change it back.",
  "data.apply":
    "Applies the selected local row changes to the original database. Its readers see the changes and their history.",
  "rdb.disconnect":
    "Archives this connection for its readers. Its owner can reconnect it.",
  "rdb.reconnect": "Restores this database connection for its readers.",
  "rdb.update":
    "Changes the review requirement for the database. Turning it off allows members to apply original changes without a pull request.",
  "rdb.addMembers": "Adds the selected people to the database.",
  "rdb.removeMember":
    "Removes this person from the database. Private database access ends.",
  "rdb.setMemberRole": "Changes the selected person’s database permissions.",
  "rdb.join":
    "Joins you to a public database. People who can read it see your membership, and you can leave later.",
  "rdb.leave":
    "Removes you from the database members that its readers see. You can rejoin a public database, but a private database requires another invitation.",
  // Projects
  "projects.create":
    "Creates a project that its members and the workspace members it is open to see. You can archive it later, but a GitHub repository it creates stays.",
  "projects.update":
    "Changes a project's settings for everyone who can see it. You can change them back, but other people may already have seen a project made public.",
  "projects.join":
    "Joins you to a project, and its members see that you joined. You can leave later.",
  "projects.addMembers":
    "Adds members to a project, which they and its members see. You can remove them later.",
  "projects.changeMember":
    "Changes or removes a project member's role, which they see. You can change a role back, but a removed member leaves the project's channels and loses repository access until added again.",
  "projects.github.retryAccess":
    "Retries the project's GitHub repository access for its members. It changes nothing you need to undo.",
  "projects.leave":
    "Removes you from a project, and its members see that you left. You may need someone to add you again.",
  "projects.archive":
    "Archives or restores a project for all its members. Call it with archived false to restore an archived project.",
  "projects.delete":
    "Deletes a project for all its members. This can't be undone.",
  // Issues and pull requests
  "projects.issue.createFromThread":
    "Makes a thread an Issue, which everyone who can see a public thread sees. You can remove the Issue later.",
  "projects.issue.update":
    "Changes an Issue's properties, which everyone who can see it sees. You can change them back.",
  "projects.issue.regenerateTitle":
    "Regenerates the title of an Issue from its discussion without changing any other saved properties.",
  "projects.issue.remove":
    "Removes the Issue from a thread for everyone who can see it. You can make the thread an Issue again.",
  "projects.issue.ensureBranch":
    "Creates the Issue's branch on GitHub, which everyone with access to the repository sees. The branch stays until someone deletes it.",
  "projects.pull.create":
    "Opens a pull request on GitHub, which everyone with access to the repository sees. It stays on GitHub.",
  "projects.pull.change":
    "Changes a pull request's state (draft, ready for review, close, or reopen), which everyone who can see the thread and repository sees. Closing takes two calls, and you can reopen a closed pull request.",
  "projects.pull.summary":
    "Reads a pull request summary without changing anything when regenerate is false, or regenerates the shared summary with the workspace model when regenerate is true. Everyone who can see the pull request sees a regenerated summary, and you can regenerate it again.",
  "projects.pull.merge":
    "Merges a pull request on GitHub and applies any included data changes, which everyone with access to the repository and databases sees. This can't be undone.",
  "pullRequest.merge":
    "Merges a data-only pull request and applies its changes to the original databases, which their readers and project members see. This can't be undone.",
  "pullRequest.update":
    "Updates a pull request's title (or a Private pull request draft's fields), which everyone who can see a public pull request sees. You can update it again.",
  "pullRequest.addDataChanges":
    "Uploads device data changes to a pull request, which everyone who can see a public pull request and its databases sees. You can upload newer changes or resolve conflicts later.",
  "pullRequest.checkData":
    "Rechecks a pull request's data changes against the original databases, which updates the conflict summary its readers see. You can run it again.",
  "pullRequest.resolveDataConflict":
    "Resolves a data conflict on a pull request, which everyone who can see a public pull request and its database sees. It advances the pull request's data version.",
  "pullRequest.applyData":
    "Applies the remaining data changes of a pull request whose GitHub files were already merged, which database readers and project members see. This can't be undone.",
  "projects.pull.requestReview":
    "Requests a review or removes a request, which notifies the reviewers. You can remove a request, but the notification can't be taken back.",
  "projects.review.submit":
    "Submits a review on GitHub, which the pull request's author and reviewers see. This can't be undone.",
  "projects.review.publishPrivate":
    "Publishes a Private review to GitHub, where the pull request's author and reviewers see it. This can't be undone.",
};
// A create with the caller's id, or an update that sets the same value, gives
// the same result when it is called again (04 9-9, 9-16).
const idempotent = new Set([
  "dataChannel.ensure",
  "thread.create",
  "thread.update",
  "thread.share",
  "reaction.add",
  "reaction.remove",
  "dm.open",
  "dm.createGroup",
  "dm.close",
  "channel.archive",
  "channel.unarchive",
  "channel.move",
  "channel.setMain",
  "thread.follow",
  "thread.unfollow",
  "later.save",
  "later.remove",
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
  "projects.archive",
  "projects.issue.createFromThread",
  "projects.issue.ensureBranch",
  "projects.issue.create",
  "projects.pull.createPrivate",
  "pullRequest.createFromThread",
  "review.createFromThread",
  "projects.review.savePrivate",
  "projects.pull.create",
  "projects.review.submit",
  "invitation.create",
  "channel.update",
  "channel.setSubChannelDisplay",
  "channel.setNotificationLevel",
  "channel.markRead",
  "thread.markRead",
  "me.updateProfile",
  "me.updatePreferences",
  "preference.setSendKey",
  "preference.setNotificationBanner",
  "workspace.update",
  "server.setPublicAddress",
  "server.setLanAccess",
  "member.setRole",
  "projects.update",
  "projects.changeMember",
  "projects.issue.update",
  "projects.issue.regenerateTitle",
  "projects.pull.change",
  "projects.pull.summary",
  "pullRequest.update",
  "pullRequest.addDataChanges",
  "pullRequest.checkData",
  "pullRequest.applyData",
  "plugin.setActiveRelease",
  "plugin.setEnabled",
  "plugin.setRunOn",
  "plugin.setDefaultForExtension",
  "aiModel.connect",
  "aiModel.update",
  "aiModel.setWorkspaceDefault",
  "aiModel.setWorkspaceFallbackOrder",
  "context.editChannel",
  "context.editThread",
  "notification.markRead",
  "notification.markUnread",
  "notification.markAllRead",
  "later.setCompleted",
]);

export function checkAgentToolNotes() {
  for (const name of agentCommands.keys())
    if (reads.has(name) === Object.hasOwn(changeNotes, name))
      throw new Error(`Agent command without one tool note: ${name}`);
}

export function agentTool(command: string, description: string) {
  if (reads.has(command))
    return {
      description:
        command === "rdb.refreshStructure"
          ? `Checks the current catalog and SQL readiness. Readers are notified when either changes. ${description}`
          : `${readNote} ${description}`,
      annotations: { readOnlyHint: true },
    };
  const action = delegatedActionName.safeParse(command);
  const label = action.success ? groupLabel(action.data) : undefined;
  const group = label ? `Work System actions group: ${label}.` : undefined;
  return {
    description: [changeNotes[command], group, description]
      .filter(Boolean)
      .join(" "),
    annotations: {
      readOnlyHint: false,
      destructiveHint: mayTakeTwoSteps(command),
      idempotentHint: idempotent.has(command),
    },
  };
}

// context.refresh, thread.create, thread.publish, and thread.share choose
// between two action groups by input/target.
function groupLabel(command: Parameters<typeof delegatedActionGroup>[0]) {
  if (command === "context.refresh")
    return `${actionGroupLabels.posts}, or ${actionGroupLabels.channels} for a channel Context`;
  if (command === "thread.publish")
    return `${actionGroupLabels.posts}, or ${actionGroupLabels.issues_prs} for a pull request or review`;
  if (command === "thread.share" || command === "thread.create")
    return `${actionGroupLabels.posts}, or ${actionGroupLabels.issues_prs} when creating an issue`;
  const group = delegatedActionGroup(command, {});
  return group && actionGroupLabels[group];
}
