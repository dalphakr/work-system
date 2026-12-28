import { z } from "zod";
import { defineCommand } from "./command.ts";
import { contextComposition, contextCursor } from "./context.ts";
import { agentPostName, conversationCommands } from "./conversations.ts";
import { applyDeletionNames } from "./data-apply.ts";
import { pluginRun, toolCatalogProof } from "./plugins.ts";

const id = z.string().min(1).max(256);
const subagentPrefix = "subagent:";
export function subagentItemId(agentThreadId: string) {
  return subagentPrefix + agentThreadId;
}
export function isSubagentItemId(itemId?: string | null) {
  return itemId?.startsWith(subagentPrefix) === true;
}
const childId = z
  .string()
  .startsWith(subagentPrefix)
  .min(subagentPrefix.length + 1)
  .max(subagentPrefix.length + 256);
const delegation = z.strictObject({
  agentId: id,
  tools: pluginRun.shape.tools,
  catalog: pluginRun.shape.catalog,
});
const seq = z.int().positive().max(2147483647);
const cursor = z.int().min(0).max(2147483647);
export const agentModelUsage = z.strictObject({
  aiModelId: z.uuid(),
  modelId: z.string().trim().min(1).max(256),
  inputTokens: cursor.nullish(),
  outputTokens: cursor.nullish(),
});
const at = z.iso.datetime({ offset: true });
export const harness = z.enum(["codex", "claude", "work-system"]);
export const runState = z.enum([
  "queued",
  "running",
  "waiting_approval",
  "waiting_input",
  "completed",
  "interrupted",
  "failed",
]);
const owned = z.strictObject({
  runId: z.uuid(),
  deviceKey: z.string().regex(/^[a-f0-9]{64}$/),
});
const text = z.string().max(100_000);
const json = z
  .json()
  .refine(
    (v) => new TextEncoder().encode(JSON.stringify(v)).length <= 256 * 1024,
    "Record exceeds 256 KiB.",
  );
export const runRequest = z.strictObject({
  id,
  kind: z.enum([
    "command",
    "file_change",
    "permissions",
    "question",
    "mcp_input",
    "tool",
    "unknown",
  ]),
  reason: text.nullable(),
  permissions: json.nullable(),
  scopes: z.array(id),
  choices: z.array(
    z.strictObject({
      id,
      label: text,
      description: text.optional(),
      value: json.optional(),
    }),
  ),
  params: json,
  secret: z.boolean().default(false),
  blocking: z.boolean().default(true),
});
const omitted = z
  .strictObject({
    field: id,
    unit: z.enum(["characters", "lines", "entries"]),
    original: cursor,
    omitted: cursor,
  })
  .refine((v) => v.omitted <= v.original);
const itemFields = {
  seq,
  revision: seq.default(1),
  truncation: z.array(omitted).optional(),
  itemId: id.nullable(),
  parentItemId: z.union([id, childId]).nullish(),
  status: id.optional(),
  finishedAt: at.nullish(),
  method: id,
  at,
  nativeThreadId: id.nullish(),
  nativeTurnId: id.nullish(),
  nativeRequestId: z.union([id, z.int()]).nullish(),
};
const searchPage = z.strictObject({
  url: text,
  title: text.optional(),
});
const thumbnailBytes = 256 * 1024;
const thumbnail = z
  .strictObject({
    mimeType: z.enum(["image/png", "image/jpeg", "image/webp"]),
    data: z
      .string()
      .min(1)
      .max(4 * Math.ceil(thumbnailBytes / 3))
      .pipe(z.base64()),
  })
  .refine(({ data, mimeType }) => {
    const padding = data.endsWith("==") ? 2 : data.endsWith("=") ? 1 : 0;
    if ((data.length * 3) / 4 - padding > thumbnailBytes) return false;
    // Check the header without decoding the entire image into a second buffer.
    try {
      const header = atob(data.slice(0, 16));
      if (mimeType === "image/png")
        return header.startsWith("\x89PNG\r\n\x1a\n");
      if (mimeType === "image/jpeg") return header.startsWith("\xff\xd8\xff");
      return header.startsWith("RIFF") && header.slice(8, 12) === "WEBP";
    } catch {
      return false;
    }
  }, "Expected a raster thumbnail of at most 256 KiB.");
const textLogItem = z.strictObject({
  ...itemFields,
  kind: z.enum(["message", "reasoning", "notice"]),
  detail: z.strictObject({ text }),
});
export const runLogItem = z.discriminatedUnion("kind", [
  textLogItem,
  z.strictObject({
    ...itemFields,
    kind: z.literal("command"),
    detail: z.strictObject({
      command: text,
      cwd: text.optional(),
      output: text.optional(),
      status: id.optional(),
      exitCode: z.int().nullable().optional(),
      durationMs: cursor.optional(),
    }),
  }),
  z.strictObject({
    ...itemFields,
    kind: z.literal("file_change"),
    detail: z.strictObject({
      files: z.array(
        z.strictObject({
          path: text,
          patch: text.optional(),
          added: cursor.optional(),
          removed: cursor.optional(),
          kind: id.optional(),
        }),
      ),
    }),
  }),
  z.strictObject({
    ...itemFields,
    kind: z.literal("tool_call"),
    detail: z.strictObject({
      name: id,
      status: id,
      resultSummary: text.optional(),
      progress: z.array(text).optional(),
      argumentsSummary: text.optional(),
      target: text.optional(),
    }),
  }),
  z.strictObject({
    ...itemFields,
    kind: z.literal("context"),
    detail: z.strictObject({
      characters: cursor,
      eventCount: cursor,
      coveredAt: at.nullable().optional(),
      threadIds: z.array(id),
      omitted: z.array(text),
      offline: z.boolean().optional(),
    }),
  }),
  z.strictObject({
    ...itemFields,
    kind: z.literal("image"),
    detail: z
      .strictObject({
        kind: z.enum(["view", "generation"]),
        attachmentId: z.uuid().optional(),
        thumbnail: thumbnail.optional(),
      })
      .refine(
        (d) => !d.thumbnail || !!d.attachmentId,
        "A shared thumbnail requires its attachment.",
      ),
  }),
  z.strictObject({
    ...itemFields,
    kind: z.literal("web_search"),
    detail: z.strictObject({
      query: text.optional(),
      openedPages: z.array(searchPage).optional(),
      sources: z.array(searchPage).optional(),
    }),
  }),
  z
    .strictObject({
      ...itemFields,
      kind: z.literal("subagent"),
      itemId: childId,
      detail: z.strictObject({
        agentThreadId: id,
        name: id.optional(),
        status: id.optional(),
        prompt: text.optional(),
        result: text.optional(),
        progress: z.array(text).optional(),
      }),
    })
    .refine(
      (row) =>
        row.itemId === subagentItemId(row.detail.agentThreadId) &&
        row.itemId !== row.parentItemId,
      {
        path: ["itemId"],
        message: "Expected the child thread's own subagent item ID.",
      },
    ),
  z.strictObject({ ...itemFields, kind: z.literal("unknown"), detail: json }),
  z.strictObject({
    ...itemFields,
    kind: z.literal("request"),
    detail: z.strictObject({}),
    request: runRequest,
  }),
]);
export type RunLogItem = z.output<typeof runLogItem>;
export const runResolution = z.discriminatedUnion("status", [
  z.strictObject({ status: z.literal("pending") }),
  z.strictObject({ status: z.literal("expired"), at: at.optional() }),
  z.strictObject({
    status: z.literal("resolved"),
    at: at.optional(),
    feedback: text.optional(),
    truncation: z.array(omitted).optional(),
    outcome: z.enum(["allowed", "denied", "answered", "canceled"]).optional(),
    granted: json.optional(),
    scope: id.optional(),
    responseId: z.uuid(),
    choiceId: id.optional(),
    answer: json.optional(),
  }),
]);
export type RunResolution = z.output<typeof runResolution>;
export const runLogRecord = z.object({
  entry: runLogItem,
  cursor,
  resolution: runResolution.nullable(),
  // Only the device that ran the Agent returns the Context it handed over (04 3-6, 8-11).
  contextText: z.string().optional(),
});
const stateFields = {
  runId: z.uuid(),
  threadId: id,
  parentThreadId: id.optional(),
  answerId: z.uuid(),
  harness,
  deviceName: id,
  state: runState,
  startedAt: at,
  finishedAt: at.nullable(),
  durationMs: cursor,
  error: text.nullable(),
  updateSeq: cursor,
  lastSeq: cursor,
  cursor,
};
// Work System actions: the approval setting groups of visible changes (04 9-7).
export const actionGroup = z.enum([
  "posts",
  "issues_prs",
  "channels",
  "projects",
  "local_git",
  "workspace",
  "data",
  "plugin_tools",
]);
export type ActionGroup = z.infer<typeof actionGroup>;
// UI names of the groups in the Agent's Work System actions (04 9-7).
export const actionGroupLabels: Record<ActionGroup, string> = {
  posts: "Posts",
  issues_prs: "Issues and pull requests",
  channels: "Channels and conversations",
  projects: "Projects",
  local_git: "Local folder and Git",
  workspace: "Workspace admin",
  data: "Structured Data",
  plugin_tools: "Plugin tools",
};
// An Agent's approval setting per group. A missing group is "ask" (04 9-13).
export const actionApprovals = z.partialRecord(
  actionGroup,
  z.enum(["ask", "always_allow", "never"]),
);
export const promptSettings = z.strictObject({
  harness,
  provider: z
    .string()
    .regex(/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,149}$/)
    .optional(),
  model: z.string().min(1).max(150).nullable(),
  effort: z
    .enum(["minimal", "low", "medium", "high", "xhigh", "max"])
    .nullable(),
  permissionMode: z.enum(["ask", "full-access"]),
  planMode: z.boolean(),
  skills: z.array(id).optional(),
  // Fixed from this device's Agent when the run starts (04 9-13).
  actionApprovals: actionApprovals.optional(),
});
const snapshot = z.object({
  ...stateFields,
  settings: promptSettings.nullable().optional(),
  queue: z
    .strictObject({
      promptId: z.uuid(),
      revision: seq,
      settings: promptSettings,
    })
    .optional(),
  body: z.string(),
  usage: z
    .object({ inputTokens: cursor, outputTokens: cursor })
    .nullable()
    .optional(),
  logsVisible: z.boolean(),
  pendingApprovals: cursor,
  pendingInputs: cursor,
});
const ack = z.object({
  runId: z.uuid(),
  updateSeq: cursor,
  lastSeq: cursor,
  cursor,
  state: runState,
});
export const pendingResult = z.strictObject({
  id: z.uuidv7(),
  pluginId: z.uuid(),
  toolName: id,
  payloadHash: z.hash("sha256"),
});
export const resultBodyUpdate = z.strictObject({
  runId: z.uuid(),
  updateSeq: seq,
  body: text,
});
const resultSyncAck = ack.extend({
  resultSyncToken: z.string().optional(),
  resultSyncExpiresAt: at.optional(),
  currentAnswer: z.strictObject({ id: z.uuid(), body: text }).optional(),
});
export const runChanged = z.strictObject({
  state: runState,
  updateSeq: cursor,
  runId: z.uuid(),
  answerId: z.uuid(),
  cursor,
});
const queuedPrompt = z
  .string()
  .max(100000)
  .refine((text) => text.trim().length > 0);
const action = owned.extend({ expectedRevision: seq, requestId: z.uuid() });
const queueResult = z.strictObject({
  runId: z.uuid(),
  revision: seq,
  state: runState,
  outcome: z.enum([
    "queued",
    "edited",
    "canceled",
    "claimed",
    "waiting",
    "conflict",
  ]),
});
export const delegatedIssueAction = z.enum([
  "projects.issue.createFromThread",
  "projects.issue.update",
  "projects.issue.regenerateTitle",
]);
// Tools the desktop runtime answers for a project's local folder and Git (04
// 9-7, 03 local.repo.*). Reads run without a ruling. Changes take the server's
// ruling with agentRun.previewAction first (04 9-14), then the device runs
// them. The server never runs them.
const repoPath = z.string().min(1).max(4096);
const localCommitId = z.string().regex(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/);
const localMergeTarget = z.strictObject({
  projectId: z.uuid(),
  pullId: z.uuid(),
  expectedMemberId: z.uuid(),
  branch: z.string().min(1).max(255),
  expectedHeadSha: localCommitId,
  expectedBaseSha: localCommitId,
});
const localMergeHandle = localMergeTarget.extend({ mergeId: z.uuid() });
export const localRepoInputs = {
  "local.repo.getStatus": z.strictObject({ projectId: z.uuid() }),
  "local.repo.getFileDiff": z.strictObject({
    projectId: z.uuid(),
    path: repoPath,
  }),
  "local.repo.clearCurrentIssue": z.strictObject({
    projectId: z.uuid(),
    // What happens to local changes when the branch switches (03 BR-06).
    changes: z.enum(["bring", "leave"]).optional(),
  }),
  // 03 lists only bring and leave for local changes, so switching never
  // discards them and never takes two steps.
  "local.repo.setCurrentIssue": z.strictObject({
    projectId: z.uuid(),
    issueKey: z.string().regex(/^[a-z][a-z0-9]*-\d+$/i),
    // The branch projects.issue.ensureBranch assigned to the Issue.
    branch: z.string().min(1).max(255),
    changes: z.enum(["bring", "leave"]).optional(),
  }),
  "local.repo.unlink": z.strictObject({ projectId: z.uuid() }),
  "local.repo.commitAndPush": z.strictObject({
    projectId: z.uuid(),
    // The current Issue branch the commit goes on.
    branch: z.string().min(1).max(255),
    paths: z.array(repoPath).max(5000),
    message: z.string().trim().min(1).max(500),
  }),
  "local.repo.getDiff": z.strictObject({
    projectId: z.uuid(),
    paths: z.array(repoPath).max(5000),
  }),
  "local.repo.link": z.strictObject({
    projectId: z.uuid(),
    grantId: z.uuid(),
    method: z.enum(["existing", "clone"]),
  }),
  "local.repo.startBaseMerge": localMergeTarget,
  "local.repo.writeResolution": localMergeHandle.extend({
    path: repoPath,
    revision: z.hex().length(64),
    content: z.string().max(65536),
  }),
  "local.repo.completeBaseMerge": localMergeHandle,
  "local.repo.abortBaseMerge": localMergeHandle,
  "local.repo.cleanupMerged": z.strictObject({ pullId: z.uuid() }),
};
export type LocalRepoTool = keyof typeof localRepoInputs;
export function isLocalRepoTool(name: string): name is LocalRepoTool {
  return Object.hasOwn(localRepoInputs, name);
}
// attachment_upload of a file outside the run's work folder and the attachment
// folder asks the owner first (04 9-11). The device reads the file, so the
// server only rules on it. The digest binds the approval to the bytes read.
export const localAttachmentUploadName = "local.attachment.upload";
export const localAttachmentUpload = z.strictObject({
  name: conversationCommands.upload.input.shape.name,
  size: conversationCommands.upload.input.shape.size,
  path: repoPath,
  sha256: z.hex().length(64),
});
export const localRepoAction = z.enum([
  "local.repo.clearCurrentIssue",
  "local.repo.setCurrentIssue",
  "local.repo.unlink",
  "local.repo.commitAndPush",
  "local.repo.link",
  "local.repo.startBaseMerge",
  "local.repo.writeResolution",
  "local.repo.completeBaseMerge",
  "local.repo.abortBaseMerge",
  "local.repo.cleanupMerged",
]);
// Commands whose delegated calls the server previews and may hold for the
// originating member's approval (04 9-7).
export const delegatedActionName = z.enum([
  ...delegatedIssueAction.options,
  ...localRepoAction.options,
  "projects.issue.create",
  localAttachmentUploadName,
  "projects.pull.change",
  "projects.pull.summary",
  "thread.update",
  "plugin.callRunTool",
  "thread.create",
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
  "dm.open",
  "dm.createGroup",
  "me.updateProfile",
  "workspace.update",
  "server.setPublicAddress",
  "server.setLanAccess",
  "member.setRole",
  "member.reactivate",
  "member.deactivate",
  "invitation.create",
  "invitation.revoke",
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
  "projects.issue.remove",
  "projects.issue.ensureBranch",
  "projects.pull.create",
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
  "plugin.add",
  "plugin.checkForUpdates",
  "plugin.setActiveRelease",
  "plugin.setEnabled",
  "plugin.setRunOn",
  "plugin.restart",
  "plugin.setDefaultForExtension",
  "plugin.remove",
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
]);
type DelegatedActionName = z.infer<typeof delegatedActionName>;
// An outside file's upload belongs to no group: its card is always asked and
// no group setting lets it through (04 9-7, 9-11).
const commandGroups: Record<
  Exclude<DelegatedActionName, typeof localAttachmentUploadName>,
  ActionGroup
> = {
  "projects.issue.createFromThread": "issues_prs",
  "projects.issue.create": "issues_prs",
  "projects.issue.update": "issues_prs",
  "projects.issue.regenerateTitle": "issues_prs",
  "local.repo.clearCurrentIssue": "local_git",
  "local.repo.setCurrentIssue": "local_git",
  "local.repo.unlink": "local_git",
  "local.repo.commitAndPush": "local_git",
  "local.repo.link": "local_git",
  "local.repo.startBaseMerge": "local_git",
  "local.repo.writeResolution": "local_git",
  "local.repo.completeBaseMerge": "local_git",
  "local.repo.abortBaseMerge": "local_git",
  "local.repo.cleanupMerged": "local_git",
  "projects.pull.change": "issues_prs",
  "projects.pull.summary": "issues_prs",
  "thread.update": "posts",
  "plugin.callRunTool": "plugin_tools",
  "thread.create": "posts",
  "thread.delete": "posts",
  "thread.publish": "posts",
  "thread.share": "posts",
  "reaction.add": "posts",
  "reaction.remove": "posts",
  "channel.create": "channels",
  "channel.join": "channels",
  "channel.leave": "channels",
  "channel.update": "channels",
  "channel.addMembers": "channels",
  "channel.archive": "channels",
  "channel.unarchive": "channels",
  "channel.move": "channels",
  "channel.setMain": "channels",
  "dm.open": "channels",
  "dm.createGroup": "channels",
  "me.updateProfile": "workspace",
  "workspace.update": "workspace",
  "server.setPublicAddress": "workspace",
  "server.setLanAccess": "workspace",
  "member.setRole": "workspace",
  "member.reactivate": "workspace",
  "member.deactivate": "workspace",
  "invitation.create": "workspace",
  "invitation.revoke": "workspace",
  "projects.create": "projects",
  "projects.update": "projects",
  "data.apply": "data",
  "rdb.update": "data",
  "rdb.disconnect": "data",
  "rdb.reconnect": "data",
  "rdb.addMembers": "data",
  "rdb.removeMember": "data",
  "rdb.setMemberRole": "data",
  "rdb.join": "data",
  "rdb.leave": "data",
  "projects.join": "projects",
  "projects.addMembers": "projects",
  "projects.changeMember": "projects",
  "projects.github.retryAccess": "projects",
  "projects.leave": "projects",
  "projects.archive": "projects",
  "projects.delete": "projects",
  "projects.issue.remove": "issues_prs",
  "projects.issue.ensureBranch": "issues_prs",
  "projects.pull.create": "issues_prs",
  "projects.pull.merge": "issues_prs",
  "pullRequest.merge": "issues_prs",
  "pullRequest.update": "issues_prs",
  "pullRequest.addDataChanges": "issues_prs",
  "pullRequest.checkData": "issues_prs",
  "pullRequest.resolveDataConflict": "issues_prs",
  "pullRequest.applyData": "issues_prs",
  "projects.pull.requestReview": "issues_prs",
  "projects.review.submit": "issues_prs",
  "projects.review.publishPrivate": "issues_prs",
  "plugin.add": "workspace",
  "plugin.checkForUpdates": "workspace",
  "plugin.setActiveRelease": "workspace",
  "plugin.setEnabled": "workspace",
  "plugin.setRunOn": "workspace",
  "plugin.restart": "workspace",
  "plugin.setDefaultForExtension": "workspace",
  "plugin.remove": "workspace",
  "context.editChannel": "channels",
  "context.editThread": "posts",
  "context.refresh": "posts",
  "aiModel.create": "workspace",
  "aiModel.connect": "workspace",
  "aiModel.update": "workspace",
  "aiModel.refreshModels": "workspace",
  "aiModel.remove": "workspace",
  "aiModel.setWorkspaceDefault": "workspace",
  "aiModel.setWorkspaceFallbackOrder": "workspace",
};
export function delegatedActionGroup(
  command: DelegatedActionName,
  input: Record<string, unknown>,
): ActionGroup | undefined {
  // Refreshing a channel Context changes the channel, a thread's the post.
  if (command === "context.refresh" && input.threadId === undefined)
    return "channels";
  if (command === "thread.share" && input.issue !== undefined)
    return "issues_prs";
  if (command === "thread.create" && input.issue !== undefined)
    return "issues_prs";
  if (command === localAttachmentUploadName) return undefined;
  return commandGroups[command];
}
// How far an approval reaches: this call, later calls of the same group in the
// run, or the Agent's setting for the group as well (04 9-5).
export const approvalScope = z.enum(["call", "run", "always"]);
// Why a call runs without a card (04 9-5, 9-13, 9-14, 9-16). Full access
// counts as not needed. The member's own approval of the call is known to the
// device that showed the card.
export const approvalBasis = z.enum([
  "not-needed",
  "allowed-for-run",
  "always-allowed",
]);
// Tool _meta keys in the run's tools/list. The command key names the command a
// tool runs. The approval key marks tools whose calls carry a callId and are
// previewed with agentRun.previewAction, then approved when it says so.
export const toolCommandMeta = "work-system/command";
export const toolApprovalMeta = "work-system/approval";
export const delegatedDraftAction = z.enum(["draft", "ready"]);
export const actionCallId = id;
export const actionInput = z.record(z.string(), z.json());
export const actionEffect = z.record(z.string(), z.json());
// Delegated actions that can't be undone run in two calls (04 9-7, 9-15). The
// first returns the effect and a confirm_token. The second repeats the input
// with that token and a reason that names the owner's request. Plugin tools
// never take two steps: Work System can't compute their effect.
const twoStepCommands = new Set<string>([
  "rdb.removeMember",
  "rdb.disconnect",
  "data.apply",
  "thread.delete",
  "thread.publish",
  // Archiving a channel hides it from every participant's sidebar (01 C-10).
  "channel.archive",
  // Publishing or submitting a review posts it on GitHub (9-7, 11-1).
  "projects.review.publishPrivate",
  "projects.review.submit",
  // Merging a PR or applying remaining data changes can't be undone (04 9-7, 08 DR-15).
  "projects.pull.merge",
  "pullRequest.merge",
  "pullRequest.applyData",
  "member.deactivate",
  "projects.leave",
  "projects.delete",
  "plugin.remove",
  "aiModel.remove",
  // The device checks these tokens itself (9-15).
  "local.repo.unlink",
  "local.repo.commitAndPush",
]);
// Commands where only some inputs take two steps: changing a project's
// visibility, removing a project member, and archiving a project (restoring
// it takes one call).
const twoStepInputs: Record<
  string,
  (input: Record<string, unknown>) => boolean
> = {
  "projects.update": (input) => input.visibility !== undefined,
  "projects.changeMember": (input) => input.role === null,
  "projects.archive": (input) => input.archived === true,
  "projects.pull.change": (input) => input.action === "close",
};
// Commands whose two-step ruling depends on live server state (e.g. whether an
// Issue has open PRs when changing status to completed/closed, 04 9-7 & 03 ST-10).
const dynamicTwoStepCommands = new Set<string>(["projects.issue.update"]);
// The tool may take two steps for some input.
export function mayTakeTwoSteps(command: string) {
  return (
    twoStepCommands.has(command) ||
    Object.hasOwn(twoStepInputs, command) ||
    dynamicTwoStepCommands.has(command)
  );
}
export function takesTwoSteps(command: string, input: Record<string, unknown>) {
  return (
    twoStepCommands.has(command) || (twoStepInputs[command]?.(input) ?? false)
  );
}
export const confirmReason = z.string().trim().min(1).max(2000);
export { agentToolName } from "./agent-tool-name.ts";

const actionRef = z.strictObject({
  runId: z.uuid(),
  callId: actionCallId,
  command: delegatedActionName,
});
// The journal can refer to older text IDs. Only a verified post revision
// in the run's original delivery makes one eligible for a preview.
const sourceId = id.refine((value) => !value.includes("\0"));
const contextSources = z
  .array(
    z.strictObject({
      threadId: sourceId,
      author: z.string().max(256),
      preview: z.string().max(320),
      private: z.boolean(),
    }),
  )
  .max(4096);

export const agentRunCommands = {
  previewAction: defineCommand({
    name: "agentRun.previewAction",
    description:
      "Preview a delegated change and bind its input to the run and call",
    agentReadable: true,
    input: actionRef.extend({
      input: actionInput,
      // Sent by clients that read approval. Desktop 0.1.1129 and earlier parse
      // the output strictly, so it carries approval only when asked.
      includeApproval: z.boolean().optional(),
    }),
    output: z.strictObject({
      inputHash: z.hash("sha256"),
      requiresApproval: z.boolean(),
      effect: actionEffect,
      group: actionGroup.optional(),
      // Present when requiresApproval is false and the input asks for it.
      approval: approvalBasis.optional(),
    }),
  }),
  approveAction: defineCommand({
    name: "agentRun.approveAction",
    description:
      "Record the originating member's decision on a proposed change",
    input: actionRef.extend({
      deviceKey: owned.shape.deviceKey,
      inputHash: z.hash("sha256"),
      decision: z.enum(["allow", "deny"]),
      // Omitted by older clients, meaning this call only.
      scope: approvalScope.optional(),
      deletionNames: applyDeletionNames.optional(),
    }),
    output: z.strictObject({ decision: z.enum(["allow", "deny"]) }),
  }),
  getPromptSettings: defineCommand({
    name: "aiThread.getPromptSettings",
    description: "Read your last sent AI thread settings",
    input: z.strictObject({ aiThreadId: id }),
    output: z.strictObject({
      revision: cursor,
      settings: promptSettings.omit({ skills: true }).nullable(),
    }),
  }),
  enqueue: defineCommand({
    name: "aiThread.sendPrompt",
    description: "Enqueue a prompt on its originating device",
    input: owned.extend({
      threadId: id,
      projectId: id.optional(),
      parentThreadId: id.optional(),
      delegation: delegation.optional(),
      answerId: z.uuid(),
      promptId: z.uuid(),
      harness,
      // Omitted by older devices, whose answers keep the harness name.
      agentName: agentPostName.optional(),
      deviceName: id,
      startedAt: at,
      prompt: queuedPrompt,
      settings: promptSettings,
      queueRevision: z.literal(1),
      settingsRevision: cursor.optional(),
      requestId: z.uuid(),
    }),
    output: queueResult,
  }),
  listQueued: defineCommand({
    name: "agentRun.listQueued",
    description: "Read the owner's pending prompts in server receipt order",
    input: z.strictObject({ threadId: id }),
    output: z.object({
      items: z.array(
        z.object({
          runId: z.uuid(),
          threadId: id,
          answerId: z.uuid(),
          promptId: z.uuid(),
          parentThreadId: id.optional(),
          prompt: z.string(),
          revision: seq,
          settings: promptSettings,
        }),
      ),
    }),
  }),
  editQueued: defineCommand({
    name: "agentRun.editQueued",
    description: "Edit a pending prompt and its settings",
    input: action.extend({
      prompt: queuedPrompt,
      settings: promptSettings,
      // The Agent the edited prompt runs with names its answer.
      agentName: agentPostName.optional(),
    }),
    output: queueResult,
  }),
  cancelQueued: defineCommand({
    name: "agentRun.cancelQueued",
    description: "Cancel a pending prompt",
    input: action,
    output: queueResult,
  }),
  claimQueued: defineCommand({
    name: "agentRun.claimQueued",
    description: "Claim the next run on its originating device",
    input: action,
    output: queueResult,
  }),
  list: defineCommand({
    name: "agentRun.list",
    description: "Read your active runs or fifty most recent finished runs",
    input: z.strictObject({ state: z.enum(["active", "recent"]) }),
    output: z.object({
      runs: z.array(
        z.object({
          ...stateFields,
          channelId: id,
          channelName: z.string(),
          projectId: id.nullable(),
          folderPath: z.string(),
          title: z.string(),
          promptPreview: z.string().optional(),
          pendingApprovals: cursor,
          pendingInputs: cursor,
        }),
      ),
    }),
  }),
  retry: defineCommand({
    name: "agentRun.retry",
    description:
      "Retry the last interrupted or failed run on its original device",
    input: owned.extend({
      newRunId: z.uuid(),
      newDeviceKey: owned.shape.deviceKey,
      requestId: z.uuid(),
      startedAt: at,
      delegation: delegation.optional(),
    }),
    output: z.strictObject({
      runId: z.uuid(),
      answerId: z.uuid(),
      delegation: z
        .strictObject({ token: z.string(), expiresAt: at })
        .optional(),
    }),
  }),
  bind: defineCommand({
    name: "agentRun.bind",
    description: "Bind an Agent answer and its run to the originating device",
    input: owned.extend({
      pluginMessageRequestId: z.uuid().optional(),
      threadId: id,
      projectId: id.optional(),
      parentThreadId: id.optional(),
      delegation: delegation.optional(),
      answerId: z.uuid(),
      harness,
      agentName: agentPostName.optional(),
      deviceName: id,
      startedAt: at,
      settings: promptSettings.optional(),
      settingsRevision: cursor.optional(),
    }),
    output: ack.extend({
      settingsApplied: z.boolean().optional(),
      settingsRevision: seq.optional(),
    }),
  }),
  update: defineCommand({
    name: "agentRun.update",
    description: "Synchronize one ordered device update, or heartbeat",
    input: owned.extend({
      contextAccessId: z.uuid().optional(),
      pendingResults: z.array(pendingResult).optional(),
      pendingUpdateSeq: seq.optional(),
      catalog: toolCatalogProof.optional(),
      updateSeq: seq,
      modelUsage: agentModelUsage.optional(),
      body: z.string().max(100000).optional(),
      usage: z
        .strictObject({ inputTokens: cursor, outputTokens: cursor })
        .optional(),
      state: runState.optional(),
      workLog: z.array(runLogItem).max(200).optional(),
      expireRequestIds: z.array(id).max(200).optional(),
      durationMs: cursor.optional(),
      error: text.nullable().optional(),
    }),
    output: resultSyncAck,
  }),
  checkPreparedContext: defineCommand({
    name: "agentRun.checkPreparedContext",
    description: "Recheck a pending delivery immediately before dispatch",
    input: z.strictObject({
      channelId: id,
      threadId: id.optional(),
      cursor: contextCursor,
    }),
    output: z.strictObject({ allowed: z.boolean() }),
  }),
  syncChildLog: defineCommand({
    name: "agentRun.syncChildLog",
    description:
      "Synchronize late work from a child already registered in the finished run",
    input: owned.extend({ workLog: z.array(runLogItem).min(1).max(200) }),
    output: ack,
  }),
  get: defineCommand({
    name: "agentRun.get",
    description: "Read the current Agent answer and changes since a run cursor",
    input: z.strictObject({
      answerId: z.uuid(),
      // An explicit local journal expansion. Never return the journal itself
      // when this owner-only check is requested.
      checkContextAccess: z
        .strictObject({
          runId: z.uuid(),
          accessId: z.uuid(),
          channelId: id,
          threadId: id.optional(),
          sourceThreadIds: z.array(sourceId).max(4096).optional(),
        })
        .optional(),
      after: cursor.default(0),
      limit: z.int().min(1).max(200).default(100),
    }),
    output: z.object({
      run: snapshot.nullable(),
      contextAccessAllowed: z.boolean().optional(),
      contextSources: contextSources.optional(),
      items: z.array(runLogRecord),
      nextCursor: cursor,
      hasMore: z.boolean(),
    }),
  }),
  respond: defineCommand({
    name: "agentRun.respond",
    description:
      "Record the originating member's response to one pending harness request",
    input: owned.extend({
      requestId: id,
      responseId: z.uuid(),
      outcome: z.enum(["allowed", "denied", "answered", "canceled"]).optional(),
      granted: json.optional(),
      scope: id.optional(),
      resolvedAt: at.optional(),
      feedback: text.optional(),
      choiceId: id.optional(),
      answer: json.optional(),
    }),
    output: z.object({ requestId: id, resolution: runResolution, cursor }),
  }),
};
export {
  maskLegacyRunImage,
  projectRunLog,
  RunDisplayLimits,
} from "./agent-run-projection.ts";

// The device keeps original message text in its journal as well as in the answer.
const localJournal = agentRunCommands.get.output.omit({ contextSources: true });
export const localRunJournal = localJournal.extend({
  items: z.array(
    runLogRecord.extend({
      // Only the originating device returns this. Automatic reads receive
      // counts, never references or an access token.
      contextReceipt: contextComposition
        .pick({
          mode: true,
          parts: true,
          sharedOriginals: true,
          summarizedThreadIds: true,
          abridgedThreadIds: true,
          leftOutCount: true,
        })
        .extend({
          state: z.enum(["pending", "available", "included", "unavailable"]),
          sources: contextSources.optional(),
          retryable: z.literal(true).optional(),
          threadCount: cursor,
          summarizedCount: cursor,
          omittedCount: cursor,
        })
        .optional(),
      entry: z.union([
        textLogItem.extend({ detail: z.strictObject({ text: z.string() }) }),
        runLogItem,
      ]),
    }),
  ),
});
