import {
  createHash,
  createHmac,
  randomBytes,
  randomUUID,
  timingSafeEqual,
} from "node:crypto";
import { basename, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { isDeepStrictEqual } from "node:util";
import { inputWaitMs } from "@work-system/plugin-runtime";
import {
  actionGroupLabels,
  actionInput,
  agentRunCommands,
  agentToolName,
  approvalScope,
  confirmReason,
  type delegatedActionName,
  isLocalRepoTool,
  type LocalRepoTool,
  localAttachmentUploadName,
  localRepoAction,
  localRepoInputs,
  mayTakeTwoSteps,
  takesTwoSteps,
} from "@work-system/protocol/agent-runs";
import { localSetChosenChannelsInput } from "@work-system/protocol/cache";
import {
  applyDeletionNames,
  applyDeletionsConfirmed,
  dataApplyDeletions,
} from "@work-system/protocol/data-apply";
import { dataChange } from "@work-system/protocol/data-pulls";
import type { offeredTool } from "@work-system/protocol/plugins";
import {
  pluginCommands,
  pluginSource,
  runToolArgs,
} from "@work-system/protocol/plugins";
import { z } from "zod";
import { attachmentName } from "./agent-attachments.ts";
import { alwaysAllowActionGroup } from "./agent-registrations.ts";
import type { RpcId } from "./codex.ts";
import { requestCard } from "./codex-requests.ts";
import { prepareRunDataApply } from "./device-data-apply.ts";
import {
  deviceChangeDigest,
  deviceDataChanges,
  recordingProofsForChanges,
} from "./device-data-changes.ts";
import { LocalError, toolInput } from "./http.ts";
import { expired, type responseInput } from "./native-requests.ts";
import type { DevWidgets } from "./plugins/dev-widgets.ts";
import { disconnected } from "./plugins/device-cache.ts";
import type { AskInput, DeviceTools } from "./plugins/device-tools.ts";
import { postId } from "./post-id.ts";
import type { PrivateStore, PrivateThread, Run } from "./private-store.ts";
import { assignedBranch, relativePath } from "./projects.ts";
import {
  attachmentMarkdown,
  attachmentUploadInput,
  attachmentUploadName,
  attachmentUploadTool,
} from "./run-attachment-upload.ts";
import { type RunControl, runControlTools } from "./run-control-tools.ts";
import {
  branchReadTools,
  isBranchRead,
  readRunBranch,
} from "./run-data-branch-read.ts";
import {
  discardChangesTool,
  discardInput,
  selectedVersions,
} from "./run-data-discard.ts";
import { metricQueryTool, queryRunMetric } from "./run-data-metric.ts";
import {
  type DataReadMode,
  listChangesTool,
  type listRunChanges,
} from "./run-data-read.ts";
import {
  recordingBranchInput,
  recordingTools,
  recordRunChange,
} from "./run-data-record.ts";
import {
  type DeviceSettings,
  runDeviceSettings,
} from "./run-device-settings.ts";
import { modelToolName } from "./run-widgets.ts";

const pluginCall = pluginCommands.callRunTool.name;
// Tools a plugin doesn't mark read-only need approval, so the model reads
// their approval group after the description (04 9-16).
const pluginToolsGroup = `Work System actions group: ${actionGroupLabels.plugin_tools}.`;
// The local folder and Git tools this runtime answers with its existing local
// commands (04 9-7, 03 local.repo.*).
const localRepoCommands: Record<LocalRepoTool, string> = {
  "local.repo.getStatus": "local.getStatus",
  "local.repo.getFileDiff": "local.getFileDiff",
  "local.repo.clearCurrentIssue": "local.clearCurrentIssue",
  "local.repo.setCurrentIssue": "local.setCurrentIssue",
  "local.repo.unlink": "local.disconnectFolder",
  "local.repo.commitAndPush": "local.commitAndPush",
  "local.repo.getDiff": "local.getDiff",
  "local.repo.link": "local.connectFolder",
  "local.repo.startBaseMerge": "local.startBaseMerge",
  "local.repo.writeResolution": "local.writeResolution",
  "local.repo.completeBaseMerge": "local.completeBaseMerge",
  "local.repo.abortBaseMerge": "local.abortBaseMerge",
  "local.repo.cleanupMerged": "local.cleanupMerged",
};
// 04 9-16: the first sentence says who sees the result and whether it can be
// undone. Changes then name their approval group.
const localRepoNotes: Record<LocalRepoTool, string> = {
  "local.repo.getDiff":
    "Reads the selected file patches and preceding commit messages from the linked project folder on this device.",
  "local.repo.link":
    "Links an existing repository or clones it into a folder chosen on this device. Use the folder grant from the desktop picker.",
  "local.repo.startBaseMerge":
    "Starts merging the approved base revision into the local PR branch.",
  "local.repo.writeResolution":
    "Saves the selected resolution for a conflicted file on this device.",
  "local.repo.completeBaseMerge":
    "Commits and pushes the completed resolution to the PR branch. People with repository access can see the commit.",
  "local.repo.abortBaseMerge":
    "Aborts this tool’s merge in the linked folder and discards its pending resolutions.",
  "local.repo.cleanupMerged":
    "Cleans up the merged Issue branch on this device after verifying the merged head.",
  "local.repo.getStatus":
    "Reads the branch and local changes of a project's folder on this device. Nothing changes, and only you see the result.",
  "local.repo.getFileDiff":
    "Reads the local changes of one file in a project's folder on this device. Nothing changes, and only you see the result. Pass the file's path in the project.",
  "local.repo.clearCurrentIssue":
    "Switches a project's folder on this device back to the default branch. Only this device changes, and the owner can set the Issue again. If the folder has local changes, pass changes: bring to take them along or leave to keep them on the Issue branch.",
  "local.repo.setCurrentIssue":
    "Switches a project's folder on this device to an Issue's branch. Only this device changes, and the owner can switch back. Pass the branch from projects_issue_ensureBranch. If the folder has local changes, pass changes: bring to take them along or leave to keep them on the current branch.",
  "local.repo.unlink":
    "Unlinks a project's folder from this device. Only this device changes. The folder and its files stay on disk, and the owner can link it again.",
  "local.repo.commitAndPush":
    "Commits the given paths on the current Issue branch of a project's folder on this device and pushes them. Everyone with access to the repository sees the pushed commit, and it can't be taken back.",
};
const devPluginCommands = {
  local_plugin_loadDev: {
    command: "local.plugin.loadDev",
    input: pluginSource.pick({ projectId: true, path: true }).strict(),
    description:
      "Loads a development plugin from a linked project folder for this registration on this device. Unload it to remove it.",
  },
  local_plugin_unloadDev: {
    command: "local.plugin.unloadDev",
    input: z.strictObject({ pluginId: z.uuid() }),
    description:
      "Unloads a development plugin from this registration on this device. Load its folder again to restore it.",
  },
};
function isDevPluginCommand(
  name: string,
): name is keyof typeof devPluginCommands {
  return Object.hasOwn(devPluginCommands, name);
}
const localRepoGroup = `Work System actions group: ${actionGroupLabels.local_git}.`;
// 04 7-8 and the command table: context.getLocation is a local read the
// runtime answers for its run (9-7, 9-10).
const locationTool = {
  name: "context_get_location",
  description:
    "Reads where this run works: the workspace, project, channel, AI thread, work folder, checked-out branch and current Issue, the local folders of the projects linked on this device, and the session cache folder. Nothing changes, and only you see the result. Read files in the linked folders with these paths.",
  inputSchema: { type: "object", properties: {} },
  annotations: { readOnlyHint: true },
};
// 04 9-7: session cache tools are local device settings / reads (automatic).
const localCacheTools = [
  {
    name: "cache_status",
    description:
      "Reads the local session cache size, last update time, and cached/chosen channels on this device. Nothing changes, and only you see the result.",
    inputSchema: { type: "object", properties: {} },
    annotations: { readOnlyHint: true },
  },
  {
    name: "cache_clear",
    description:
      "Clears the local session cache on this device and re-downloads it from the server. Only this device changes.",
    inputSchema: { type: "object", properties: {} },
    annotations: { readOnlyHint: false, idempotentHint: true },
  },
  {
    name: "cache_set_chosen_channels",
    description:
      "Sets the additional channels cached on this device outside automatically cached channels. Only this device changes.",
    inputSchema: z.toJSONSchema(localSetChosenChannelsInput, { io: "input" }),
    annotations: { readOnlyHint: false, idempotentHint: true },
  },
] as const;
const localCacheToolNames = new Set<string>(localCacheTools.map((t) => t.name));
// Switching branches and unlinking end in the same state when repeated.
const idempotentRepoTools = new Set<string>([
  "local.repo.clearCurrentIssue",
  "local.repo.setCurrentIssue",
  "local.repo.unlink",
]);
const localRepoNames = new Map(
  Object.keys(localRepoInputs)
    .filter(isLocalRepoTool)
    .map((command) => [agentToolName(command), command]),
);
// The local commands check paths and branches more strictly than the inputs
// the server shares, so bad input fails before a ruling or a card (04 9-5).
const localRepoChecks: Partial<Record<LocalRepoTool, z.ZodType>> = {
  "local.repo.getDiff": z.object({ paths: z.array(relativePath) }),
  "local.repo.getFileDiff": z.object({ path: relativePath }),
  "local.repo.setCurrentIssue": z.object({ branch: assignedBranch }),
  "local.repo.commitAndPush": z.object({
    branch: assignedBranch,
    paths: z.array(relativePath),
  }),
};
function repoInput(command: LocalRepoTool, raw: unknown) {
  const input = localRepoInputs[command].safeParse(raw);
  if (!input.success)
    throw new LocalError("invalid_input", z.prettifyError(input.error));
  const checked = localRepoChecks[command]?.safeParse(input.data);
  if (checked && !checked.success)
    throw new LocalError("invalid_input", z.prettifyError(checked.error));
  return input.data;
}
// A two-step local tool's token and reason stay on this device (04 9-15).
function repoFields(
  command: LocalRepoTool,
  input: z.infer<typeof actionInput>,
) {
  if (!mayTakeTwoSteps(command))
    return { fields: input, token: undefined, reason: undefined };
  const { confirm_token: token, reason, ...fields } = input;
  return { fields, token, reason };
}
export function workspaceUnreachable() {
  return new LocalError(
    "unavailable",
    "Work System can't be reached, so this tool can't run now.",
    503,
  );
}
export type Command = z.infer<typeof delegatedActionName>;
type Tool = z.output<typeof offeredTool>;
export interface ActionAccess {
  settings?: DeviceSettings;
  listChanges?(
    thread: PrivateThread,
    input: unknown,
    signal: AbortSignal,
    mode?: DataReadMode,
  ): ReturnType<typeof listRunChanges>;
  dataRegistration?: { memberId: string; workspaceId: string };
  deviceTools?: Pick<DeviceTools, "preview" | "invoke">;
  // Runs this device's local commands for the local folder and Git tools.
  repo?(
    name: string,
    input: unknown,
    options?: { excludeRunId?: string },
  ): Promise<unknown>;
  // Reads where a run works on this device (04 7-8).
  location?(thread: PrivateThread): Promise<unknown>;
  // Local session cache reads and device settings (04 9-7, 13-11, 13-12).
  cache?: {
    status(): Promise<unknown>;
    clear(): Promise<unknown>;
    setChosenChannels(input: unknown): Promise<unknown>;
  };
  delegate(
    run: Run,
    thread: PrivateThread,
    signal: AbortSignal,
  ): Promise<string>;
  call(
    token: string,
    name: string,
    input: unknown,
    signal: AbortSignal,
  ): Promise<unknown>;
  human(name: string, input: unknown, signal: AbortSignal): Promise<unknown>;
}
const method = "workSystem/action/requestApproval";
// Why a second call of a two-step action ran without a card. The work log
// shows it on that call (04 9-15, completion 45).
const approvalBasisMethod = "workSystem/action/approvalBasis";
const decisions = z.strictObject({
  decision: z.enum(["allow", "deny"]),
  // A plugin tool's card also offers allowing the tool for the rest of the
  // thread, which stays on this device (04 15-2).
  scope: z.union([approvalScope, z.literal("thread")]).optional(),
  deletionNames: applyDeletionNames.optional(),
});
type Decision = z.infer<typeof decisions>["decision"];
type Answer = z.infer<typeof decisions>;
type Proposal = z.infer<typeof agentRunCommands.previewAction.output>;
type Response = z.infer<typeof responseInput>;
type Call = {
  callId: string;
  device?: Tool;
  dev?: boolean;
  attempted?: boolean;
  result?: { value: unknown };
  ordinal: number;
  command: Command;
  input: z.infer<typeof actionInput>;
  controller: AbortController;
  proposal?: Proposal;
  pending: boolean;
  selected?: Answer;
  resume?: () => void;
  decision?: Decision;
  responseId?: string;
  approving?: Promise<void>;
  flight?: Promise<unknown>;
};
const conflict = () =>
  new LocalError("conflict", "The original tool call changed.", 409);
// A plugin tool's request for the member's input while it runs, shown as an
// MCP input card in the Agent's reply (07 PB-09, 04 5-8).
type PluginInput = {
  call: Call;
  params: Record<string, unknown>;
  reply: (result: Record<string, unknown>) => void;
  timer: NodeJS.Timeout;
  responseId?: string;
  answer?: string;
};
const inputMethod = "workSystem/plugin/elicitation";
const inputChoices = ["accept", "decline", "cancel"];
const elicitation = z.object({
  mode: z.literal("form").optional(),
  message: z.string(),
  requestedSchema: z.record(z.string(), z.unknown()),
});
const inputReply = z.object({
  action: z.enum(["accept", "decline", "cancel"]),
  content: z.record(z.string(), z.json()).nullable().optional(),
});
// A server that names the action group records approval scopes (04 9-5).
// Plugin tools, wherever they run, can be allowed for the rest of the thread
// (04 15-2). Older servers take a plain allow or deny.
function choicesFor(c: Call) {
  if (c.proposal && dataApplyDeletions(c.command, c.proposal.effect))
    return ["call", "deny"];
  if (c.device || c.command === pluginCall) return ["allow", "thread", "deny"];
  return c.proposal?.group
    ? ["call", "run", "always", "deny"]
    : ["allow", "deny"];
}
// The plugin tool a call runs, for the thread's allowed tools (04 15-2).
function pluginToolOf(c: Call) {
  return c.device ?? runToolArgs.safeParse(c.input).data;
}

export class IssueActions {
  private calls = new Map<RpcId, Call>();
  private inputs = new Map<string, PluginInput>();
  private canceled = new Set<RpcId>();
  private responses = new Map<string, Call>();
  private callbacks = new Map<string, Call>();
  private closed = false;
  private credential: { current?: Promise<string> } = {};
  private serverCredential: { current?: Promise<string>; seeded?: boolean } =
    {};
  private readonly lifetime = new AbortController();
  private store: PrivateStore;
  private run: Run;
  private thread: PrivateThread;
  private access: ActionAccess;
  private changed: () => void;
  private readonly dev?: { widgets: DevWidgets; tools: Map<string, Tool> };
  private readonly detachDev?: () => void;
  private nextOrdinal = 0;
  private readonly retiredDev = new Set<string>();
  private readonly hiddenItems = new Set<string>();
  // The confirm tokens of local tools stay on this device and end with the
  // run (04 9-15).
  private readonly confirmKey = randomBytes(32);
  private readonly usedTokens = new Set<string>();
  constructor(
    store: PrivateStore,
    thread: PrivateThread,
    run: Run,
    access: ActionAccess,
    changed: () => void,
    dev?: { widgets: DevWidgets; tools: Map<string, Tool> },
  ) {
    this.store = store;
    this.thread = thread;
    this.run = run;
    this.access = access;
    this.changed = changed;
    this.dev = dev;
    if (dev?.tools.size)
      this.detachDev = dev.widgets.onRetire((pluginId) => {
        this.retiredDev.add(pluginId);
        for (const [id, c] of this.calls)
          if (c.dev && c.device?.pluginId === pluginId) {
            this.cancel(id);
            this.calls.delete(id);
            this.callbacks.delete(c.callId);
            if (c.responseId) this.responses.delete(c.responseId);
          }
      });
  }
  pluginTools(deviceOnly = false) {
    const installed =
      this.store.delivery.widgets.offer(this.run.id)?.tools ?? [];
    return [
      ...installed.filter((t) => !this.dev?.tools.has(modelToolName(t))),
      ...Array.from(this.dev?.tools.values() ?? []).filter(
        (t) => !this.retiredDev.has(t.pluginId),
      ),
    ]
      .filter((t) => !deviceOnly || t.runOn === "device")
      .map((t) => ({
        name: modelToolName(t),
        description:
          t.annotations?.readOnlyHint === true
            ? t.description
            : [t.description, pluginToolsGroup].filter(Boolean).join(" "),
        inputSchema: t.inputSchema,
        ...(t.annotations && { annotations: t.annotations }),
      }));
  }
  isDevName(name: unknown) {
    return (
      typeof name === "string" &&
      this.dev?.tools.has(name.replace(/^mcp__work_system__/, ""))
    );
  }
  dataTools(offline = false) {
    return [
      ...(this.access.listChanges ? [listChangesTool, discardChangesTool] : []),
      ...(!offline && this.access.dataRegistration ? recordingTools : []),
    ];
  }
  // Data branch reads the runtime answers with this registration's changes
  // (04 9-12, 08 DA-05).
  branchReadTools() {
    return this.access.listChanges && this.access.dataRegistration
      ? [metricQueryTool, ...branchReadTools]
      : [];
  }
  // 04 8-16: the device saves the attachment the Agent opened with
  // attachment_get. The download reads as the member, so the server checks
  // the post's access again (01 T-63).
  openAttachment(id: RpcId, meta: unknown) {
    if (this.closed || this.canceled.has(id)) throw expired();
    const signal = this.lifetime.signal;
    return this.store.attachments.opened(
      this.run.id,
      meta,
      (name, input) => this.access.human(name, input, signal),
      () => !this.closed && !this.canceled.has(id),
    );
  }
  private dataCalls = new Map<RpcId, AbortController>();
  async callData(id: RpcId, name: string, input: unknown) {
    const registration = this.access.dataRegistration;
    if (
      !registration ||
      this.closed ||
      this.canceled.has(id) ||
      this.dataCalls.has(id)
    )
      throw expired();
    const controller = new AbortController();
    const signal = AbortSignal.any([this.lifetime.signal, controller.signal]);
    this.dataCalls.set(id, controller);
    try {
      const listChanges = this.access.listChanges;
      if (listChanges && name === metricQueryTool.name) {
        return await queryRunMetric(
          input,
          (scope) => listChanges(this.thread, scope, signal, "visible-online"),
          (command, args) => this.access.human(command, args, signal),
          signal,
        );
      }
      if (listChanges && isBranchRead(name)) {
        return await readRunBranch(
          name,
          input,
          (scope) => listChanges(this.thread, scope, signal, "visible-online"),
          (command, args) => this.access.human(command, args, signal),
          signal,
        );
      }
      if (this.access.listChanges && name === listChangesTool.name) {
        const { changes, hash } = await this.access.listChanges(
          this.thread,
          input,
          signal,
        );
        return { changes, hash };
      }
      if (this.access.listChanges && name === discardChangesTool.name) {
        const { confirm_token, reason, ...args } = discardInput(input);
        const { branch, changes, hash } = await this.access.listChanges(
          this.thread,
          { rdb: args.rdb, branch: args.branch },
          signal,
        );
        signal.throwIfAborted();
        const selection = selectedVersions(changes, args.scope);
        const proposal = {
          inputHash: deviceChangeDigest({
            registration,
            args,
            branch,
            hash,
            selection,
          }),
          effect: {
            rdb: registration.workspaceId,
            branch,
            scope: args.scope,
            selectedCount: selection.length,
          },
        };
        const tokenId = this.confirmation(
          name,
          proposal,
          confirm_token,
          reason,
        );
        // Reserve before any await so concurrent confirmations cannot both succeed.
        this.usedTokens.add(tokenId);
        try {
          return await deviceDataChanges(
            this.store,
            registration.memberId,
            registration.workspaceId,
            "local.data.discard",
            {
              expectedMemberId: registration.memberId,
              expectedWorkspaceId: registration.workspaceId,
              rdb: registration.workspaceId,
              branch,
              requestId: postId(),
              baseHash: hash,
              changes: selection,
            },
          );
        } catch (error) {
          this.usedTokens.delete(tokenId);
          throw error;
        }
      }
      const args = toolInput(recordingBranchInput.passthrough(), input);
      if (!args.branch) {
        if (!this.access.listChanges)
          throw new LocalError(
            "unavailable",
            "Cannot resolve this device's data branch.",
            503,
          );
        const { branch } = await this.access.listChanges(
          this.thread,
          { rdb: args.rdb },
          signal,
        );
        input = { ...args, branch };
      }
      return await recordRunChange(
        this.store,
        registration,
        { agentId: this.thread.connectionId, runId: this.run.id },
        name,
        input,
        this.access.human,
        (name, body, signal) =>
          this.withRunToken((token) =>
            this.access.call(token, name, body, signal),
          ),
        signal,
      );
    } finally {
      this.dataCalls.delete(id);
    }
  }
  isLocalCommandTool(name: string) {
    return (
      name === attachmentUploadName ||
      (!!this.access.repo &&
        (localRepoNames.has(name) || isDevPluginCommand(name))) ||
      (!!this.access.settings &&
        (runDeviceSettings.has(name) || runControlTools.has(name)))
    );
  }
  locationTools() {
    return this.access.location ? [locationTool] : [];
  }
  isLocationTool(name: string) {
    return !!this.access.location && name === locationTool.name;
  }
  callLocation(id: RpcId) {
    const location = this.access.location;
    if (!location)
      throw new LocalError("not_found", "This tool is unavailable.", 404);
    if (this.closed || this.canceled.has(id)) throw expired();
    return location(this.thread);
  }
  cacheTools() {
    return this.access.cache ? [...localCacheTools] : [];
  }
  isCacheTool(name: string) {
    return !!this.access.cache && localCacheToolNames.has(name);
  }
  callCache(id: RpcId, name: string, raw: unknown) {
    const cache = this.access.cache;
    if (!cache)
      throw new LocalError("not_found", "This tool is unavailable.", 404);
    if (this.closed || this.canceled.has(id)) throw expired();
    if (name === "cache_status") return cache.status();
    if (name === "cache_clear") return cache.clear();
    if (name === "cache_set_chosen_channels") {
      const parsed = localSetChosenChannelsInput.safeParse(raw);
      if (!parsed.success)
        throw new LocalError("invalid_input", z.prettifyError(parsed.error));
      return cache.setChosenChannels(parsed.data);
    }
    throw new LocalError("not_found", "This tool is unavailable.", 404);
  }
  localCommandTools() {
    const settings = [
      attachmentUploadTool,
      ...(this.access.settings
        ? [
            ...Array.from(runDeviceSettings.values(), (t) => t.offer),
            ...Array.from(runControlTools.values(), (t) => t.offer),
          ]
        : []),
    ];
    if (!this.access.repo) return settings;
    const gitTools = Array.from(localRepoNames, ([name, command]) => {
      const schema = z.toJSONSchema(localRepoInputs[command], { io: "input" });
      if (!localRepoAction.safeParse(command).success)
        return {
          name,
          description: localRepoNotes[command],
          inputSchema: schema,
          annotations: { readOnlyHint: true },
        };
      const twoSteps = mayTakeTwoSteps(command);
      return {
        name,
        description: `${localRepoNotes[command]} ${localRepoGroup}`,
        inputSchema: twoSteps
          ? {
              ...schema,
              // 04 9-15: the second call repeats the input with the token from
              // the first call and the owner's request it follows.
              properties: {
                ...schema.properties,
                confirm_token: {
                  type: "string",
                  description:
                    "The confirm_token from the first call's confirmation_required error.",
                },
                reason: {
                  ...z.toJSONSchema(confirmReason),
                  description:
                    "Which of the owner's requests this action follows.",
                },
              },
            }
          : schema,
        annotations: {
          readOnlyHint: false,
          destructiveHint: twoSteps,
          idempotentHint: idempotentRepoTools.has(command),
        },
      };
    });
    return [
      ...gitTools,
      ...settings,
      ...Object.entries(devPluginCommands).map(([name, tool]) => ({
        name,
        description: tool.description,
        inputSchema: z.toJSONSchema(tool.input, { io: "input" }),
        annotations: { readOnlyHint: false },
      })),
    ];
  }
  // Reads run on this device without a ruling. Changes take the server's
  // ruling first (04 9-14).
  async callLocalCommand(id: RpcId, name: string, raw: unknown) {
    if (name === attachmentUploadName) return this.uploadAttachment(id, raw);
    const settings = this.access.settings && runDeviceSettings.get(name);
    if (this.access.settings && settings) {
      if (this.closed || this.canceled.has(id)) throw expired();
      const value = await settings.invoke(this.access.settings, raw);
      if (this.closed || this.canceled.has(id)) throw expired();
      return value;
    }
    const control = this.access.settings && runControlTools.get(name);
    if (this.access.settings && control) {
      if (this.closed || this.canceled.has(id)) throw expired();
      return control.invoke(this.runControl(this.access.settings), raw);
    }
    if (isDevPluginCommand(name)) {
      if (!this.access.repo || this.closed || this.canceled.has(id))
        throw expired();
      const tool = devPluginCommands[name];
      const parsed = tool.input.safeParse(raw);
      if (!parsed.success)
        throw new LocalError("invalid_input", z.prettifyError(parsed.error));
      return this.access.repo(tool.command, parsed.data);
    }
    const command = localRepoNames.get(name);
    const repo = this.access.repo;
    if (!command || !repo)
      throw new LocalError("not_found", "This tool is unavailable.", 404);
    const action = localRepoAction.safeParse(command);
    if (action.success) {
      const input = actionInput.safeParse(raw);
      if (input.success)
        repoInput(command, repoFields(command, input.data).fields);
      return this.call(id, action.data, raw);
    }
    if (this.closed || this.canceled.has(id)) throw expired();
    // A read that checks the owner's file access needs the server too.
    return repo(localRepoCommands[command], repoInput(command, raw)).catch(
      (error: unknown) => {
        throw disconnected(error) ? workspaceUnreachable() : error;
      },
    );
  }
  // The calling run's limits for the run control tools (04 9-7, 9-8, 9-15).
  private runControl(device: DeviceSettings): RunControl {
    return {
      device,
      permissionMode: this.run.settings?.permissionMode ?? "ask",
      savedMode: (threadId, match) =>
        this.store
          .runs(threadId)
          .find((r) =>
            "runId" in match
              ? r.id === match.runId
              : r.promptId === match.promptId,
          )?.settings?.permissionMode,
      delegate: async (connectionId) => {
        try {
          return z
            .object({ token: z.string().min(1) })
            .parse(
              await this.access.human(
                "auth.delegate",
                { agentId: connectionId },
                this.lifetime.signal,
              ),
            ).token;
        } catch (error) {
          // Like a run started on screen, it starts without Work System tools
          // while the server can't be reached.
          if (disconnected(error)) return undefined;
          throw error;
        }
      },
      confirmOnce: async (command, proposal, token, reason, action) => {
        const tokenId = this.confirmation(command, proposal, token, reason);
        // Reserve before any await so concurrent confirmations cannot both succeed.
        this.usedTokens.add(tokenId);
        try {
          return await action();
        } catch (error) {
          this.usedTokens.delete(tokenId);
          throw error;
        }
      },
    };
  }
  // 04 9-11: attachment_upload keeps the file on this device under a new
  // attachment ID and uploads it under that ID. A file outside the work folder
  // and the attachment folders waits for the owner's card. Offline, the
  // address comes back now and the file uploads with the post that names it
  // (13-17).
  private async uploadAttachment(id: RpcId, raw: unknown) {
    if (this.closed || this.canceled.has(id)) throw expired();
    const input = attachmentUploadInput.safeParse(raw);
    if (!input.success)
      throw new LocalError("invalid_input", z.prettifyError(input.error));
    const attachments = this.store.attachments;
    const read = attachments.readForUpload(
      resolve(this.thread.cwd, input.data.path),
      this.thread.cwd,
    );
    const name = attachmentName.safeParse(
      input.data.name ?? basename(read.file),
    );
    if (!name.success)
      throw new LocalError("invalid_input", "Give the file a name.");
    // The card names the file and the digest ties the approval to these bytes.
    if (!read.inside)
      await this.call(id, localAttachmentUploadName, {
        name: name.data,
        size: read.bytes.length,
        path: read.file,
        sha256: createHash("sha256").update(read.bytes).digest("hex"),
      });
    if (this.closed || this.canceled.has(id)) throw expired();
    const file = attachments.storeFile(
      JSON.stringify(["upload", this.run.id, randomUUID()]),
      name.data,
      read.bytes,
    );
    const signal = this.lifetime.signal;
    let uploaded = true;
    try {
      await attachments.send(
        file.id,
        (command, body) => this.access.human(command, body, signal),
        this.access.dataRegistration?.memberId,
        undefined,
        () => this.closed,
      );
    } catch (error) {
      if (!disconnected(error)) throw error;
      uploaded = false;
    }
    return {
      id: file.id,
      uri: `attachment://${file.id}`,
      markdown: attachmentMarkdown(file),
      uploaded,
    };
  }
  // 04 9-11: a post naming a file attachment_upload kept offline uploads it
  // first under the same ID.
  async uploadNamedAttachments(body: string) {
    await this.store.attachments.uploadKept(
      body,
      (command, input) =>
        this.access.human(command, input, this.lifetime.signal),
      this.access.dataRegistration?.memberId,
      () => this.closed,
    );
  }
  private confirmationMac(command: string, inputHash: string, tokenId: string) {
    return createHmac("sha256", this.confirmKey)
      .update(
        JSON.stringify([
          "agent-confirm",
          this.run.id,
          command,
          inputHash,
          tokenId,
        ]),
      )
      .digest("base64url");
  }
  private confirmationRequired(
    command: string,
    proposal: Pick<Proposal, "effect" | "inputHash">,
  ) {
    const tokenId = randomBytes(16).toString("base64url");
    return new LocalError(
      "confirmation_required",
      "This action can't be undone. Check the effect, then call again with the confirm_token and a reason that names the owner's request.",
      409,
      undefined,
      {
        confirm_token: `${tokenId}.${this.confirmationMac(command, proposal.inputHash, tokenId)}`,
        effect: proposal.effect,
      },
    );
  }
  // Checks the second call of a two-step local tool (04 9-15). The token is
  // bound to this run, the tool, and the input without the token and reason.
  private confirmation(
    command: string,
    proposal: Pick<Proposal, "effect" | "inputHash">,
    token: unknown,
    reason: unknown,
  ) {
    if (token === undefined || token === null || token === "")
      throw this.confirmationRequired(command, proposal);
    if (!confirmReason.safeParse(reason).success)
      throw new LocalError(
        "invalid_input",
        "Give a reason that names the owner's request.",
      );
    const [tokenId, mac, ...rest] =
      typeof token === "string" ? token.split(".") : [];
    const expected =
      tokenId &&
      Buffer.from(this.confirmationMac(command, proposal.inputHash, tokenId));
    const valid =
      expected &&
      mac &&
      !rest.length &&
      !this.usedTokens.has(tokenId) &&
      Buffer.byteLength(mac) === expected.length &&
      timingSafeEqual(Buffer.from(mac), expected);
    if (!valid) throw this.confirmationRequired(command, proposal);
    return tokenId;
  }
  private async runRepo(
    c: Call,
    command: LocalRepoTool,
    fields: z.infer<typeof actionInput>,
    tokenId: string | undefined,
  ) {
    if (c.result) return c.result.value;
    const repo = this.access.repo;
    if (!repo)
      throw new LocalError("not_found", "This tool is unavailable.", 404);
    c.controller.signal.throwIfAborted();
    if (tokenId) {
      if (this.usedTokens.has(tokenId) || !c.proposal)
        throw c.proposal
          ? this.confirmationRequired(command, c.proposal)
          : expired();
      this.usedTokens.add(tokenId);
    }
    try {
      const value = await repo(
        localRepoCommands[command],
        command === "local.repo.cleanupMerged" || command === "local.repo.link"
          ? actionInput.parse(c.proposal?.effect.input)
          : localRepoInputs[command].parse(fields),
        // 04 9-7 & D-47: a delegated local Git tool excludes its own run.
        { excludeRunId: this.run.id },
      );
      c.result = { value };
      return value;
    } catch (error) {
      // A failed action leaves the token usable, as the server's does.
      if (tokenId) this.usedTokens.delete(tokenId);
      throw error;
    }
  }
  hidesNotification(params: Record<string, unknown>) {
    if (!this.dev?.tools.size) return false;
    const item = z.record(z.string(), z.unknown()).safeParse(params.item).data;
    if (
      item?.type === "mcpToolCall" &&
      item.server === "work_system" &&
      this.isDevName(item.tool)
    ) {
      if (typeof item.id === "string") this.hiddenItems.add(item.id);
      return true;
    }
    return (
      typeof params.itemId === "string" && this.hiddenItems.has(params.itemId)
    );
  }
  async callPlugin(id: RpcId, name: string, raw: unknown) {
    const widgets = this.store.delivery.widgets;
    const dev = this.dev?.tools.get(name);
    const tool =
      dev ??
      widgets.offer(this.run.id)?.tools.find((t) => modelToolName(t) === name);
    if (
      !tool ||
      (dev && this.retiredDev.has(dev.pluginId)) ||
      (tool.runOn === "device" && !dev && !this.access.deviceTools)
    )
      throw new LocalError("not_found", "This tool is unavailable.", 404);
    const input = toolInput(actionInput, raw);
    const result = pluginCommands.createResult.input.shape.result.parse(
      await this.call(
        id,
        pluginCall,
        {
          pluginId: tool.pluginId,
          toolName: tool.toolName,
          input,
        },
        tool.runOn === "device" ? tool : undefined,
        !!dev,
      ),
    );
    const call = this.calls.get(id);
    if (!call || this.closed) throw expired();
    call.controller.signal.throwIfAborted();
    if (dev)
      this.dev?.widgets.record(this.run, dev, call.ordinal, input, result);
    const record =
      !dev &&
      widgets.record(
        this.run.id,
        call.callId,
        call.ordinal,
        name,
        input,
        result,
      );
    if (record) {
      try {
        await widgets.send(
          record,
          (name, body) =>
            this.withRunToken((token) =>
              this.access.call(token, name, body, call.controller.signal),
            ),
          () => this.closed || call.controller.signal.aborted,
        );
      } catch {
        // The durable receipt is retried with the final answer after a lost acknowledgment.
      }
    }
    if (this.closed) throw expired();
    call.controller.signal.throwIfAborted();
    const { _meta: _privateMetadata, ...visible } = result;
    return visible;
  }
  private params(c: Call) {
    // The reason a two-step call gives for following the owner's request
    // shows on its card (04 9-15).
    const reason = mayTakeTwoSteps(c.command)
      ? confirmReason.safeParse(c.input.reason).data
      : undefined;
    // The work log ties the card to its tool call by this token (9-15).
    const confirmToken =
      reason && typeof c.input.confirm_token === "string"
        ? c.input.confirm_token
        : undefined;
    return {
      runId: this.run.id,
      callId: c.callId,
      command: c.command,
      inputHash: c.proposal?.inputHash,
      effect: c.proposal?.effect,
      group: c.proposal?.group,
      ...(reason && { reason }),
      ...(confirmToken && { confirmToken }),
    };
  }
  private event(
    c: Call,
    kind: "request" | "response" | "expired",
    data: Record<string, unknown>,
  ) {
    this.store.events.append(
      this.run,
      kind,
      method,
      { key: c.callId, ...data },
      {
        threadId: this.thread.sessionId,
        requestId: c.callId,
        itemId: c.callId,
      },
    );
    this.changed();
  }
  cards() {
    return [
      ...[...this.callbacks.values()]
        .filter((c) => c.pending)
        .map((c) => ({
          requestId: c.callId,
          method,
          kind: "tool",
          params: this.params(c),
          choices: choicesFor(c),
          blocking: true,
        })),
      ...[...this.inputs]
        .filter(([, input]) => !input.responseId)
        .map(([key, input]) => ({
          requestId: key,
          method: inputMethod,
          kind: "elicitation",
          params: input.params,
          choices: inputChoices,
          blocking: true,
        })),
    ];
  }
  owns(requestId: RpcId) {
    return (
      typeof requestId === "string" &&
      (this.callbacks.has(requestId) || this.inputs.has(requestId))
    );
  }
  private openInput(
    c: Call,
    plugin: { pluginId: string; displayName: string },
    request: z.output<typeof elicitation>,
    reply: PluginInput["reply"],
  ) {
    const key = randomUUID();
    const params = {
      serverName: plugin.displayName,
      pluginId: plugin.pluginId,
      mode: "form",
      message: request.message,
      requestedSchema: request.requestedSchema,
    };
    // 10 minutes without an answer returns cancel (07 PB-09).
    const timer = setTimeout(() => this.closeInput(key), inputWaitMs);
    timer.unref();
    this.inputs.set(key, { call: c, params, reply, timer });
    this.inputEvent(key, c, "request", {
      params,
      kind: "elicitation",
      choices: inputChoices,
      blocking: true,
    });
    return key;
  }
  private inputEvent(
    key: string,
    c: Call,
    kind: "request" | "response" | "expired",
    data: Record<string, unknown>,
  ) {
    this.store.events.append(
      this.run,
      kind,
      inputMethod,
      { key, ...data },
      { threadId: this.thread.sessionId, requestId: key, itemId: c.callId },
    );
    this.changed();
  }
  /** A request nobody answered ends with cancel, as does one whose call or run ended. */
  private closeInput(key: string) {
    const input = this.inputs.get(key);
    if (!input) return;
    this.inputs.delete(key);
    clearTimeout(input.timer);
    if (input.responseId) return;
    this.inputEvent(key, input.call, "expired", {});
    input.reply({ action: "cancel" });
  }
  private closeInputs(c: Call) {
    for (const [key, input] of this.inputs)
      if (input.call === c) this.closeInput(key);
  }
  /** A device plugin asks through its process while the call runs. */
  private askInput(c: Call): AskInput {
    return (plugin) => (name, params) => {
      if (name !== "elicitation/create") return undefined;
      const request = elicitation.safeParse(params);
      if (!request.success || c.controller.signal.aborted)
        return Promise.resolve({ action: "cancel" });
      return new Promise((resolve) => {
        this.openInput(c, plugin, request.data, resolve);
      });
    };
  }
  /**
   * The server holds a server plugin's request until the member answers it
   * here, so the card shows while the call runs (07 PB-09).
   */
  private async relayInputs(c: Call, signal: AbortSignal) {
    const list = pluginCommands.inputRequests;
    const answer = pluginCommands.answerInput.name;
    const shown = new Map<string, string>();
    while (!signal.aborted) {
      const { requests } = list.output.parse(
        await this.access.human(list.name, { callId: c.callId }, signal),
      );
      for (const request of requests) {
        if (shown.has(request.requestId)) continue;
        const key = this.openInput(c, request, request, (result) => {
          this.access
            .human(
              answer,
              { requestId: request.requestId, ...result },
              this.lifetime.signal,
            )
            .catch(() => {});
        });
        shown.set(request.requestId, key);
      }
      // A request the server ended, such as after 10 minutes, closes its card.
      for (const [requestId, key] of shown)
        if (!requests.some((request) => request.requestId === requestId)) {
          shown.delete(requestId);
          this.closeInput(key);
        }
      await sleep(1000, undefined, { signal });
    }
  }
  async call(
    id: RpcId,
    command: Command,
    raw: unknown,
    device?: Tool,
    dev = false,
  ) {
    if (this.closed || this.canceled.has(id)) throw expired();
    const input = toolInput(actionInput, raw);
    if (Object.hasOwn(input, "callId"))
      throw new LocalError("invalid_input", "The runtime assigns the call ID.");
    let c = this.calls.get(id);
    if (c && (c.command !== command || !isDeepStrictEqual(c.input, input)))
      throw conflict();
    if (!c) {
      c = {
        callId: randomUUID(),
        device,
        dev,
        ordinal: this.nextOrdinal++,
        command,
        input,
        controller: new AbortController(),
        pending: false,
      };
      this.calls.set(id, c);
      this.callbacks.set(c.callId, c);
    }
    if (c.flight) return c.flight;
    const flight = this.execute(c);
    c.flight = flight;
    try {
      return await flight;
    } catch (error) {
      if (
        error instanceof LocalError &&
        error.code !== "approval_denied" &&
        [401, 403, 404, 409, 422].includes(error.status)
      )
        this.withdraw(c, error);
      throw error;
    } finally {
      c.flight = undefined;
    }
  }
  // A delegation lasts an hour, so a refused credential is replaced once.
  // The server refuses it before running the command.
  private async withToken<T>(
    slot: { current?: Promise<string> },
    issue: () => Promise<string>,
    send: (token: string) => Promise<T>,
  ) {
    const read = () => {
      if (!slot.current) {
        const next = issue().catch((error) => {
          if (slot.current === next) slot.current = undefined;
          throw error;
        });
        slot.current = next;
      }
      return slot.current;
    };
    const credential = read();
    const token = await credential;
    try {
      return await send(token);
    } catch (error) {
      if (!(error instanceof LocalError) || error.status !== 401) throw error;
      if (slot.current === credential) slot.current = undefined;
      const replacement = read();
      try {
        return await send(await replacement);
      } catch (refused) {
        // A refused replacement isn't kept for the next call.
        if (
          refused instanceof LocalError &&
          refused.status === 401 &&
          slot.current === replacement
        )
          slot.current = undefined;
        throw refused;
      }
    }
  }
  // Sends with the run's credential, so the server records the run's Agent
  // name (04 1-6).
  withRunToken<T>(send: (token: string) => Promise<T>) {
    return this.withToken(
      this.credential,
      () => this.access.delegate(this.run, this.thread, this.lifetime.signal),
      send,
    );
  }
  // Sends with the connection's server credential for MCP handshake, tool list,
  // ping and read-only calls, replacing an expired delegation once.
  withServerToken<T>(initial: string, send: (token: string) => Promise<T>) {
    if (!this.serverCredential.seeded) {
      this.serverCredential.seeded = true;
      this.serverCredential.current = Promise.resolve(initial);
    }
    return this.withToken(
      this.serverCredential,
      async () => {
        this.lifetime.signal.throwIfAborted();
        return z
          .object({ token: z.string().min(1) })
          .parse(
            await this.access.human(
              "auth.delegate",
              { agentId: this.thread.connectionId },
              this.lifetime.signal,
            ),
          ).token;
      },
      send,
    );
  }
  private async execute(c: Call) {
    const signal = c.controller.signal;
    signal.throwIfAborted();
    const device = c.dev ? this.dev?.widgets : this.access.deviceTools;
    const args = c.device ? actionInput.parse(c.input.input) : {};
    const local = isLocalRepoTool(c.command) ? c.command : undefined;
    const outsideUpload = c.command === localAttachmentUploadName;
    // A replayed local call returns what it already did.
    if (local && c.result) return c.result.value;
    const repoCall = local && repoFields(local, c.input);

    const apply =
      c.command === "data.apply" && this.access.dataRegistration
        ? prepareRunDataApply(this.store, this.access.dataRegistration, c.input)
        : undefined;
    let callInput = c.input;
    if (
      c.command === "pullRequest.addDataChanges" &&
      this.access.dataRegistration &&
      c.input.recordingProofs === undefined
    ) {
      const parsed = z.array(dataChange).safeParse(c.input.dataChanges);
      if (parsed.success) {
        const proofs = recordingProofsForChanges(this.store.db, parsed.data);
        if (proofs) callInput = { ...c.input, recordingProofs: proofs };
      }
    }
    if (!c.proposal) {
      const cmd = agentRunCommands.previewAction;
      const preview = {
        runId: this.run.id,
        callId: c.callId,
        command: c.command,
        input: apply ? apply.preview() : repoCall ? repoCall.fields : callInput,
      };
      const ask = () =>
        this.withRunToken((credential) =>
          this.access
            .call(
              credential,
              cmd.name,
              { ...preview, includeApproval: true },
              signal,
            )
            .catch((error: unknown) => {
              // A server from before the recorded ruling rejects the flag,
              // so ask it the way it has always been asked.
              if (error instanceof LocalError && error.code === "invalid_input")
                return this.access.call(credential, cmd.name, preview, signal);
              throw error;
            }),
        );
      try {
        if (c.device && device) {
          const previewed = await device.preview(c.device, args);
          // 04 15-2, 9-13, 9-14: non-read-only device plugin tools follow the
          // plugin_tools action group setting and the run's permission mode.
          if (previewed.requiresApproval) {
            const setting =
              this.run.settings?.actionApprovals?.plugin_tools ?? "ask";
            if (setting === "never")
              throw new LocalError(
                "forbidden",
                "This action group is turned off for this agent.",
                403,
                "agent_action_off",
              );
            if (
              this.run.settings?.permissionMode === "full-access" ||
              setting === "always_allow"
            )
              c.proposal = {
                ...previewed,
                requiresApproval: false,
                approval:
                  this.run.settings?.permissionMode === "full-access"
                    ? "not-needed"
                    : "always-allowed",
              };
            else if (
              this.store.pluginToolAllowedInThread(this.thread.id, c.device)
            )
              c.proposal = { ...previewed, requiresApproval: false };
            else c.proposal = previewed;
          } else c.proposal = previewed;
        } else {
          c.proposal = cmd.output.parse(await ask());
          // A server plugin tool allowed for the rest of the thread still
          // needs the server's record of the allow before it runs (04 15-2).
          const tool = c.command === pluginCall ? pluginToolOf(c) : undefined;
          if (
            c.proposal.requiresApproval &&
            tool &&
            this.store.pluginToolAllowedInThread(this.thread.id, tool)
          ) {
            await this.approveOnServer(c, { decision: "allow" });
            c.decision = "allow";
          }
        }
      } catch (error) {
        // A local folder and Git tool doesn't run without the server's
        // ruling (04 9-14), and neither does an outside file's upload (9-11).
        if ((local || outsideUpload) && disconnected(error))
          throw workspaceUnreachable();
        throw error;
      }
      signal.throwIfAborted();
      const basis = c.proposal.approval;
      const confirmToken = c.input.confirm_token;
      if (
        basis &&
        !c.device &&
        !c.proposal.requiresApproval &&
        typeof confirmToken === "string" &&
        mayTakeTwoSteps(c.command)
      ) {
        this.store.events.append(
          this.run,
          "notification",
          approvalBasisMethod,
          {
            callId: c.callId,
            command: c.command,
            confirmToken,
            ...(c.proposal.group && { group: c.proposal.group }),
            approval: basis,
          },
          { threadId: this.thread.sessionId, itemId: c.callId },
        );
        this.changed();
      }
    }
    const tokenId =
      local && repoCall && takesTwoSteps(local, repoCall.fields)
        ? this.confirmation(local, c.proposal, repoCall.token, repoCall.reason)
        : undefined;
    if (c.proposal.requiresApproval && !c.decision) {
      const answered = new Promise<void>((resolve) => {
        c.resume = resolve;
      });
      c.pending = true;
      this.event(c, "request", {
        params: c.dev
          ? {
              runId: this.run.id,
              callId: c.callId,
              command: c.command,
              effect: {
                toolName: c.device?.toolName,
                ...(c.proposal.effect.destructive === true && {
                  destructive: true,
                }),
              },
            }
          : this.params(c),
        kind: "tool",
        choices: choicesFor(c),
        blocking: true,
      });
      await answered;
      signal.throwIfAborted();
    }
    if (c.decision === "deny")
      throw new LocalError(
        "approval_denied",
        "The member denied this action.",
        403,
      );
    if (local && repoCall)
      return this.runRepo(c, local, repoCall.fields, tokenId);
    // The caller uploads the file the owner allowed.
    if (outsideUpload) return { allowed: true };
    if (c.device && device) {
      try {
        return await device.invoke(
          c.device,
          args,
          c.proposal.inputHash,
          // The caller's Agent is named as its answer is (04 1-6, 15-6).
          this.run.agentName ?? this.thread.connectionId,
          { projectId: this.thread.projectId, cwd: this.thread.cwd },
          signal,
          async (call) => {
            if (c.result) return c.result.value;
            if (c.attempted)
              throw new LocalError(
                "call_outcome_unknown",
                "The result of this tool call is unknown.",
                409,
              );
            c.attempted = true;
            try {
              const value = await call();
              c.result = { value };
              return value;
            } catch {
              throw new LocalError(
                "call_outcome_unknown",
                "The result of this tool call is unknown.",
                409,
              );
            }
          },
          this.askInput(c),
        );
      } finally {
        this.closeInputs(c);
      }
    }
    if (apply)
      return apply.execute(
        (name, body) =>
          this.withRunToken((token) =>
            this.access.call(
              token,
              name,
              { ...actionInput.parse(body), callId: c.callId },
              signal,
            ),
          ),
        () => !this.closed && !signal.aborted,
      );
    // Replays still go to the delegated command: it rechecks access and returns the stored result.
    const relay = new AbortController();
    if (c.command === pluginCall)
      void this.relayInputs(c, AbortSignal.any([signal, relay.signal])).catch(
        () => {},
      );
    let result: unknown;
    try {
      result = await this.withRunToken((token) =>
        this.access.call(
          token,
          c.command,
          { ...callInput, callId: c.callId },
          signal,
        ),
      );
    } finally {
      relay.abort();
      this.closeInputs(c);
    }
    if (
      c.command === "pullRequest.update" &&
      c.input.data_targets !== undefined
    ) {
      const post = z
        .object({
          private: z.literal(true),
          threadId: z.uuid(),
          issueId: z.uuid(),
          data_targets: z.array(z.uuidv7()),
        })
        .safeParse(result);
      if (
        post.success &&
        this.store.hasPrivatePullTargets(
          post.data.issueId,
          post.data.data_targets,
        )
      ) {
        this.store.rememberPrivatePull(post.data.threadId, post.data.issueId);
      }
    }
    if (
      c.command === "thread.update" &&
      c.input.threadId === this.thread.id &&
      !signal.aborted
    ) {
      const post = z
        .object({ id: z.uuid(), body: z.string() })
        .safeParse(result);
      if (post.success && post.data.id === this.thread.id) {
        this.thread.body = post.data.body;
        this.store.keepRootBody(this.thread.id, post.data.body);
      }
    }
    return result;
  }
  /** The form answer, checked like an MCP server's request, goes to the plugin (04 5-8). */
  private answerInput(key: string, input: PluginInput, r: Response) {
    if (this.closed || r.runId !== this.run.id) throw expired();
    const reply = requestCard("mcpServer/elicitation/request", {
      mode: "form",
      requestedSchema: input.params.requestedSchema,
    }).respond(z.record(z.string(), z.unknown()).parse(r.result));
    if (!("result" in reply))
      throw new LocalError(
        "invalid_response",
        "This response is not offered by the plugin.",
      );
    const given = JSON.stringify(reply.result);
    if (input.responseId) {
      if (input.responseId === r.responseId && input.answer === given)
        return { ok: true };
      throw expired();
    }
    input.responseId = r.responseId;
    input.answer = given;
    clearTimeout(input.timer);
    this.inputEvent(key, input.call, "response", {
      responseId: r.responseId,
      result: reply.log,
    });
    const { action, content } = inputReply.parse(reply.result);
    input.reply({
      action,
      ...(action === "accept" && content && { content }),
    });
    return { ok: true };
  }
  async respond(r: Response) {
    const input =
      typeof r.requestId === "string"
        ? this.inputs.get(r.requestId)
        : undefined;
    if (typeof r.requestId === "string" && input)
      return this.answerInput(r.requestId, input, r);
    const c =
      typeof r.requestId === "string" && this.callbacks.get(r.requestId);
    if (
      !c ||
      this.closed ||
      c.controller.signal.aborted ||
      !c.proposal ||
      r.runId !== this.run.id
    )
      throw expired();
    const answer = decisions.parse(r.result);
    if (
      answer.scope &&
      (answer.decision !== "allow" || !choicesFor(c).includes(answer.scope))
    )
      throw new LocalError("invalid_input", "This scope is not offered.");
    const deletions = dataApplyDeletions(c.command, c.proposal.effect);
    if (
      !applyDeletionsConfirmed(
        answer.decision === "allow" ? (deletions ?? []) : [],
        answer.deletionNames,
      )
    )
      throw new LocalError(
        "invalid_input",
        "Type each name to confirm its deletion.",
      );
    const prior = this.responses.get(r.responseId);
    if (prior && prior !== c) throw conflict();
    if (
      c.responseId &&
      (c.responseId !== r.responseId || !isDeepStrictEqual(c.selected, answer))
    )
      throw conflict();
    if (c.decision) return { ok: true };
    if (!c.pending) throw expired();
    if (c.approving) {
      await c.approving;
      return { ok: true };
    }
    this.responses.set(r.responseId, c);
    c.responseId = r.responseId;
    c.selected = answer;
    c.approving = this.recordDecision(c, answer, r);
    try {
      await c.approving;
      return { ok: true };
    } finally {
      c.approving = undefined;
    }
  }
  private async recordDecision(c: Call, answer: Answer, r: Response) {
    const { decision } = answer;
    const signal = c.controller.signal;
    try {
      if (!c.device) {
        await this.approveOnServer(c, answer);
        const group = c.proposal?.group;
        if (answer.scope === "always" && group)
          this.store.transaction(() =>
            alwaysAllowActionGroup(
              this.store.db,
              {
                harness: this.thread.harness,
                connectionId: this.thread.connectionId,
                model: this.run.settings?.model ?? this.thread.model,
                aiModelId: this.run.aiModelId,
              },
              group,
            ),
          );
      } else if (decision === "allow") {
        const device = c.dev ? this.dev?.widgets : this.access.deviceTools;
        const current = await device?.preview(
          c.device,
          actionInput.parse(c.input.input),
        );
        signal.throwIfAborted();
        if (current?.inputHash !== c.proposal?.inputHash) throw conflict();
      }
      const tool = pluginToolOf(c);
      if (decision === "allow" && answer.scope === "thread" && tool)
        this.store.allowPluginToolInThread(this.thread.id, tool);
      c.decision = decision;
      c.pending = false;
      this.event(c, "response", {
        responseId: r.responseId,
        result: { decision, ...(answer.scope && { scope: answer.scope }) },
        ...(r.feedback ? { feedback: r.feedback } : {}),
      });
      c.resume?.();
    } catch (error) {
      if (
        error instanceof LocalError &&
        [400, 401, 403, 404, 409, 422].includes(error.status)
      )
        this.withdraw(c, error);
      throw error;
    }
  }
  // The server records the member's ruling on a call it rules on (04 9-5).
  // The thread scope stays on this device, so the server allows the call.
  private async approveOnServer(c: Call, answer: Answer) {
    const cmd = agentRunCommands.approveAction;
    const signal = c.controller.signal;
    const scope = answer.scope === "thread" ? undefined : answer.scope;
    const ack = cmd.output.parse(
      await this.access.human(
        cmd.name,
        {
          runId: this.run.id,
          deviceKey: this.store.delivery.deviceKey(this.run.id),
          callId: c.callId,
          command: c.command,
          inputHash: c.proposal?.inputHash,
          decision: answer.decision,
          ...(scope && { scope }),
          ...(answer.deletionNames && {
            deletionNames: answer.deletionNames,
          }),
        },
        signal,
      ),
    );
    signal.throwIfAborted();
    if (ack.decision !== answer.decision) throw conflict();
  }
  private withdraw(c: Call, error: Error) {
    if (c.controller.signal.aborted) return;
    c.controller.abort(error);
    this.closeInputs(c);
    if (c.pending) {
      c.pending = false;
      this.event(c, "expired", {});
    }
    c.resume?.();
  }
  cancel(id: RpcId) {
    this.canceled.add(id);
    this.dataCalls.get(id)?.abort(expired());
    const c = this.calls.get(id);
    if (c) this.withdraw(c, expired());
  }
  close() {
    this.closed = true;
    this.detachDev?.();
    this.lifetime.abort(expired());
    for (const c of this.calls.values()) this.withdraw(c, expired());
    for (const key of [...this.inputs.keys()]) this.closeInput(key);
    this.calls.clear();
    this.callbacks.clear();
    this.responses.clear();
    this.canceled.clear();
    this.credential.current = undefined;
    this.serverCredential.current = undefined;
    this.serverCredential.seeded = true;
  }
}
