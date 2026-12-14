import { z } from "zod";
import { agentKey, agentProfile } from "./agent-registrations.ts";
import { workspaceProject } from "./harness-projects.ts";
import { LocalError, toolInput } from "./http.ts";
import { harnessName } from "./private-store.ts";

export interface DeviceSettings {
  command(name: string, input: Record<string, unknown>): Promise<unknown>;
  connection(harness: z.infer<typeof harnessName>): string;
}

const none = z.strictObject({});
const byHarness = z.strictObject({ harness: harnessName });
const byProject = z.strictObject({
  projectId: z.union([z.uuid(), z.literal(workspaceProject)]),
  harness: harnessName.optional(),
});
const byThread = z.strictObject({ threadId: z.uuid() });
const identity = agentKey
  .omit({ connectionId: true })
  .extend({ harness: harnessName })
  .strict();
const editableProfile = agentProfile
  .omit({
    connectionId: true,
    permissionMode: true,
    actionApprovals: true,
    addedAt: true,
  })
  .strict();
const models = z.object({
  models: z.array(
    z.object({
      model: z.string(),
      displayName: z.string(),
      defaultReasoningEffort: z.string().nullish(),
      supportedReasoningEfforts: z.array(
        z.object({ reasoningEffort: z.string() }),
      ),
    }),
  ),
});
const memberOnlyInputs = new Set([
  "permissionMode",
  "permission_mode",
  "actionApprovals",
  "action_approvals",
  "approvalPolicy",
  "apiKey",
  "api_key",
  "token",
  "login_id",
  "password",
]);

function tool<Input extends z.ZodType>(
  name: string,
  description: string,
  input: Input,
  readOnly: boolean,
  execute: (device: DeviceSettings, input: z.output<Input>) => Promise<unknown>,
) {
  return {
    offer: {
      name,
      description,
      inputSchema: z.toJSONSchema(input, { io: "input" }),
      annotations: { readOnlyHint: readOnly },
    },
    invoke(device: DeviceSettings, raw: unknown) {
      if (
        raw &&
        typeof raw === "object" &&
        Object.keys(raw).some((key) => memberOnlyInputs.has(key))
      )
        throw new LocalError(
          "forbidden",
          "Only a member can change permissions or supply credentials.",
          403,
        );
      return execute(device, toolInput(input, raw));
    },
  };
}
const scanResult = z.object({
  harness: harnessName,
  path: z.string(),
  connectionId: z.string(),
  state: z.string(),
  version: z.string().optional(),
});
const history = z.array(
  z.object({
    role: z.enum(["user", "assistant"]),
    content: z.array(z.object({ type: z.string(), text: z.string() })),
  }),
);
const conversation = z.object({
  thread: z.object({ id: z.uuid(), body: z.string(), createdAt: z.string() }),
  history,
  runs: z.array(
    z.object({
      id: z.uuid(),
      promptId: z.uuid(),
      answerId: z.uuid(),
      prompt: z.string(),
      answer: z.string(),
      state: z.string(),
      createdAt: z.string(),
    }),
  ),
});
const projectRow = z.object({
  projectId: z.string(),
  name: z.string(),
  localFolder: z.string().optional(),
  codex: z
    .object({ state: z.string(), reason: z.string().optional() })
    .nullable(),
  claude: z.string().nullable(),
});
async function projectStatus(
  device: DeviceSettings,
  input: z.output<typeof byProject>,
) {
  const rows = projectRow
    .array()
    .parse(await device.command("local.agent.projectStatus", {}));
  const row = rows.find((project) => project.projectId === input.projectId);
  if (!row) throw new LocalError("not_found", "Project folder not found.", 404);
  if (!input.harness) return row;
  return {
    projectId: row.projectId,
    harness: input.harness,
    // The Work System harness reads the linked folder directly and keeps no
    // per-project harness registration (integration line only).
    status: input.harness === "work-system" ? null : row[input.harness],
  };
}
const tools = [
  tool(
    "harness_scan",
    "Inspect this device's configured harness connections.",
    byHarness.partial(),
    true,
    async (device, input) => {
      const connections = [];
      for (const harness of input.harness
        ? [input.harness]
        : harnessName.options) {
        try {
          connections.push(
            scanResult.parse(
              await device.command("local.agent.inspect", { harness }),
            ),
          );
        } catch (error) {
          if (!(error instanceof LocalError) || error.code !== "not_found")
            throw error;
          connections.push({
            harness,
            connectionId: device.connection(harness),
            state: "not_found",
          });
        }
      }
      return { connections };
    },
  ),
  tool(
    "harness_list_models",
    "List models and reasoning efforts on this device.",
    byHarness,
    true,
    async (device, input) =>
      models.parse(await device.command("local.agent.inspect", input)),
  ),
  tool(
    "harness_list_actions",
    "List installed harness actions for a project or conversation.",
    byHarness.extend({
      projectId: z.uuid().nullish(),
      threadId: z.uuid().optional(),
    }),
    true,
    (device, input) =>
      device.command("local.agent.listActions", {
        ...input,
        connectionId: device.connection(input.harness),
      }),
  ),
  tool(
    "agent_list",
    "List this member's Agent registrations on this device.",
    none,
    true,
    (device) => device.command("local.agent.registrations.get", {}),
  ),
  ...(["add", "update"] as const).map((operation) =>
    tool(
      `agent_${operation}`,
      operation === "add"
        ? "Register a model as an Agent on this device."
        : "Update an existing Agent on this device.",
      editableProfile,
      false,
      (device, input) =>
        device.command(`local.agent.registrations.${operation}`, {
          agent: { ...input, connectionId: device.connection(input.harness) },
        }),
    ),
  ),
  tool(
    "agent_remove",
    "Remove a model's Agent registration on this device.",
    identity,
    false,
    (device, input) =>
      device.command("local.agent.registrations.remove", {
        ...input,
        connectionId: device.connection(input.harness),
      }),
  ),
  tool(
    "project_sync_status",
    "Read this project's harness synchronization status.",
    byProject,
    true,
    projectStatus,
  ),
  tool(
    "project_sync_run",
    "Synchronize a linked project with the harness on this device.",
    byProject,
    false,
    async (device, input) => {
      const current = await projectStatus(device, input);
      // 04 14-3: Claude Code creates the project when the first session opens.
      // The Work System harness has no harness project to synchronize.
      if (input.harness === "claude" || input.harness === "work-system")
        return current;
      await device.command("local.agent.projectSync", {
        projectId: input.projectId,
      });
      return projectStatus(device, input);
    },
  ),
  tool(
    "workspace_folder_get",
    "Read this device's workspace folder.",
    none,
    true,
    (device) => device.command("local.agent.workspaceFolder.get", {}),
  ),
  tool(
    "workspace_folder_set",
    "Set this device's workspace folder using a folder grant from the desktop picker.",
    z.strictObject({ grantId: z.uuid() }),
    false,
    (device, input) => device.command("local.agent.workspaceFolder.set", input),
  ),
  tool(
    "conversation_get",
    "Read the conversation and runs on this registration.",
    byThread,
    true,
    async (device, input) =>
      conversation.parse(await device.command("local.agent.read", input)),
  ),
  tool(
    "conversation_sync_status",
    "Read the synchronization state of a conversation on this registration.",
    byThread,
    true,
    async (device, input) =>
      z
        .object({
          rootSynced: z.boolean(),
          pendingReplyIds: z.array(z.uuid()),
          sync: z.object({ state: z.string(), reason: z.string().optional() }),
        })
        .parse(await device.command("local.agent.read", input)),
  ),
];
export const runDeviceSettings = new Map(
  tools.map((entry) => [entry.offer.name, entry]),
);
