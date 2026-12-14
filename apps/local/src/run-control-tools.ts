import { createHash, randomUUID } from "node:crypto";
import { actionEffect } from "@work-system/protocol/agent-runs";
import { z } from "zod";
import { LocalError, toolInput } from "./http.ts";
import { harnessName } from "./private-store.ts";
import { permissionMode, reasoningEffort } from "./prompt-settings.ts";
import type { DeviceSettings } from "./run-device-settings.ts";

type PermissionMode = z.infer<typeof permissionMode>;
type Proposal = { inputHash: string; effect: z.infer<typeof actionEffect> };

// What a run control tool needs from the run that calls it (04 9-7, 9-8).
export interface RunControl {
  device: DeviceSettings;
  // The calling run's permission mode. A tool can't start or change a run
  // with a wider one.
  permissionMode: PermissionMode;
  // The permission mode saved on this device's run with that ID or prompt.
  savedMode(
    threadId: string,
    match: { runId: string } | { promptId: string },
  ): PermissionMode | undefined;
  // A delegated credential for the run this tool starts, so it keeps the
  // Work System tools a run started on screen gets.
  delegate(connectionId: string): Promise<string | undefined>;
  // The second call of a two-step tool (04 9-15). The token is spent only when
  // the action succeeds.
  confirmOnce<T>(
    command: string,
    proposal: Proposal,
    token: unknown,
    reason: unknown,
    action: () => Promise<T>,
  ): Promise<T>;
}

const text = z.string().trim().min(1).max(80000);
const choice = {
  model: z.string().min(1).max(150).nullish(),
  aiModelId: z.uuid().optional(),
  effort: reasoningEffort.nullish(),
  permissionMode: permissionMode.optional(),
  planMode: z.boolean().optional(),
};
const byThread = z.strictObject({ threadId: z.uuid() });
const queued = byThread.extend({
  runId: z.uuid(),
  revision: z.int().positive(),
});
const answer = byThread.extend({
  runId: z.uuid(),
  answerId: z.uuid(),
  path: z.string().min(1).max(4096).optional(),
});
const restore = answer.extend({
  confirm_token: z.string().optional(),
  reason: z.string().optional(),
});
const sendPrompt = byThread.extend({ prompt: text, ...choice });
const queueRow = z.object({
  runId: z.uuid(),
  revision: z.int().positive(),
  prompt: z.string(),
  aiModelId: z.uuid().optional(),
  settings: z.object({
    harness: harnessName,
    model: z.string().nullable(),
    effort: reasoningEffort.nullable(),
    permissionMode,
    planMode: z.boolean(),
  }),
});
const threadSettings = z.object({
  connectionId: z.string(),
  harness: harnessName,
});
const actionList = z.object({
  actions: z.array(
    z.object({
      id: z.string(),
      name: z.string(),
      available: z.boolean(),
      unavailableReason: z.string().optional(),
    }),
  ),
});
const restorePreview = z
  .object({
    status: z.string(),
    reason: z.string().optional(),
    message: z.string().optional(),
  })
  .passthrough();
// 04 9-8: approval settings and credentials are a member's to give.
const memberOnlyInputs = new Set([
  "actionApprovals",
  "action_approvals",
  "approvalPolicy",
  "apiKey",
  "api_key",
  "token",
  "mcpToken",
  "login_id",
  "password",
]);

const widerMode = () =>
  new LocalError(
    "forbidden",
    "An Agent can't give a run a wider permission mode than its own.",
    403,
  );
// The requested mode, or the saved one narrowed to the calling run's mode.
function runMode(
  run: RunControl,
  requested: PermissionMode | undefined,
  saved: PermissionMode | undefined,
) {
  const wider = (mode: PermissionMode | undefined) =>
    mode === "full-access" && run.permissionMode !== "full-access";
  if (requested) {
    if (wider(requested)) throw widerMode();
    return requested;
  }
  if (run.permissionMode === "full-access") return saved;
  return wider(saved) ? "ask" : (saved ?? "ask");
}
function withMode(mode: PermissionMode | undefined) {
  return mode ? { permissionMode: mode } : {};
}

function tool<Input extends z.ZodType>(
  name: string,
  description: string,
  input: Input,
  annotations: { readOnlyHint: boolean; destructiveHint?: boolean },
  execute: (run: RunControl, input: z.output<Input>) => Promise<unknown>,
) {
  return {
    offer: {
      name,
      description,
      inputSchema: z.toJSONSchema(input, { io: "input" }),
      annotations,
    },
    invoke(run: RunControl, raw: unknown) {
      if (
        raw &&
        typeof raw === "object" &&
        Object.keys(raw).some((key) => memberOnlyInputs.has(key))
      )
        throw new LocalError(
          "forbidden",
          "Only a member can change approval settings or supply credentials.",
          403,
        );
      return execute(run, toolInput(input, raw));
    },
  };
}

async function send(run: RunControl, input: z.output<typeof sendPrompt>) {
  const { threadId, permissionMode: requested, ...rest } = input;
  const current = threadSettings
    .extend({ permissionMode })
    .parse(
      await run.device.command("local.agent.promptSettings", { threadId }),
    );
  const prompt = {
    ...rest,
    threadId,
    ...withMode(runMode(run, requested, current.permissionMode)),
    mcpToken: await run.delegate(current.connectionId),
  };
  try {
    return await run.device.command("local.agent.reply", prompt);
  } catch (error) {
    // 04 4-8: a prompt sent while a turn runs waits in the queue.
    if (!(error instanceof LocalError) || error.code !== "turn_running")
      throw error;
    return run.device.command("local.agent.queue", {
      ...prompt,
      requestId: randomUUID(),
    });
  }
}

const tools = [
  tool(
    "ai_thread_start",
    "Start a Private AI thread with a model on this device.",
    z.strictObject({
      channelId: z.uuid(),
      projectId: z.uuid().nullish(),
      parentThreadId: z.uuid().nullish(),
      prompt: text,
      harness: harnessName,
      ...choice,
    }),
    { readOnlyHint: false },
    async (run, input) => {
      const { permissionMode: requested, ...rest } = input;
      const connectionId = run.device.connection(input.harness);
      return run.device.command("local.agent.start", {
        ...rest,
        connectionId,
        ...withMode(runMode(run, requested, undefined)),
        mcpToken: await run.delegate(connectionId),
      });
    },
  ),
  tool(
    "ai_thread_send_prompt",
    "Send a prompt to an AI thread on this device. It waits in the queue while a turn runs.",
    sendPrompt,
    { readOnlyHint: false },
    send,
  ),
  tool(
    "agent_run_retry",
    "Retry the last failed or interrupted run of an AI thread on this device.",
    byThread.extend({ runId: z.uuid(), answerId: z.uuid() }),
    { readOnlyHint: false },
    async (run, input) => {
      // A retry repeats the run's settings, so it can't run wider than the caller.
      const saved = run.savedMode(input.threadId, { runId: input.runId });
      if (saved === "full-access" && run.permissionMode !== "full-access")
        throw widerMode();
      return run.device.command("local.agent.retry", {
        ...input,
        requestId: randomUUID(),
      });
    },
  ),
  tool(
    "agent_run_edit_queued",
    "Edit a prompt waiting in this device's queue.",
    queued.extend({
      prompt: text,
      model: choice.model,
      effort: choice.effort,
      permissionMode: choice.permissionMode,
      planMode: choice.planMode,
    }),
    { readOnlyHint: false },
    async (run, input) => {
      const { rows } = z.object({ rows: z.array(queueRow) }).parse(
        await run.device.command("local.agent.queueList", {
          threadId: input.threadId,
        }),
      );
      const row = rows.find((r) => r.runId === input.runId);
      if (!row)
        throw new LocalError(
          "not_found",
          "Queued run not found on this device.",
          404,
        );
      const settings = {
        harness: row.settings.harness,
        model: input.model === undefined ? row.settings.model : input.model,
        effort: input.effort === undefined ? row.settings.effort : input.effort,
        permissionMode:
          runMode(run, input.permissionMode, row.settings.permissionMode) ??
          row.settings.permissionMode,
        planMode: input.planMode ?? row.settings.planMode,
      };
      return run.device.command("local.agent.editQueued", {
        threadId: input.threadId,
        runId: input.runId,
        revision: input.revision,
        requestId: randomUUID(),
        prompt: input.prompt,
        settings,
        // The shared model stays bound while the model is unchanged.
        aiModelId:
          settings.model === row.settings.model ? row.aiModelId : undefined,
      });
    },
  ),
  tool(
    "agent_run_cancel_queued",
    "Cancel a prompt waiting in this device's queue.",
    queued,
    { readOnlyHint: false },
    (run, input) =>
      run.device.command("local.agent.cancelQueued", {
        ...input,
        requestId: randomUUID(),
      }),
  ),
  tool(
    "run_interrupt",
    "Stop the running turn of an AI thread on this device.",
    byThread.extend({ runId: z.uuid().optional() }),
    { readOnlyHint: false },
    (run, input) => run.device.command("local.agent.stop", input),
  ),
  tool(
    "run_steer",
    "Add input to the running turn of an AI thread on this device.",
    byThread.extend({ runId: z.uuid(), prompt: text }),
    { readOnlyHint: false },
    (run, input) =>
      run.device.command("local.agent.steer", {
        ...input,
        promptId: randomUUID(),
      }),
  ),
  tool(
    "run_compact",
    "Compact the harness session of an AI thread on this device.",
    byThread,
    { readOnlyHint: false },
    (run, input) =>
      run.device.command("local.agent.compact", {
        ...input,
        requestId: randomUUID(),
      }),
  ),
  tool(
    "run_resend_edited",
    "Send an edited copy of an earlier prompt as a side chat on this device.",
    byThread.extend({
      promptId: z.uuid(),
      prompt: text,
      model: choice.model,
      effort: choice.effort,
      permissionMode: choice.permissionMode,
      planMode: choice.planMode,
    }),
    { readOnlyHint: false },
    (run, input) =>
      run.device.command("local.agent.editAndResend", {
        ...input,
        ...withMode(
          runMode(
            run,
            input.permissionMode,
            run.savedMode(input.threadId, { promptId: input.promptId }),
          ),
        ),
        requestId: randomUUID(),
      }),
  ),
  tool(
    "run_invoke_action",
    'Run a harness action in an AI thread on this device: "compact" or an installed skill from harness_list_actions, with an optional prompt.',
    byThread.extend({
      action: z.string().trim().min(1).max(200),
      prompt: text.optional(),
    }),
    { readOnlyHint: false },
    async (run, input) => {
      if (input.action === "compact" && !input.prompt)
        return run.device.command("local.agent.compact", {
          threadId: input.threadId,
          requestId: randomUUID(),
        });
      const current = threadSettings.parse(
        await run.device.command("local.agent.promptSettings", {
          threadId: input.threadId,
        }),
      );
      const { actions } = actionList.parse(
        await run.device.command("local.agent.listActions", {
          harness: current.harness,
          connectionId: current.connectionId,
          threadId: input.threadId,
        }),
      );
      const action = actions.find(
        (a) => a.name === input.action.replace(/^\//, ""),
      );
      if (!action) throw new LocalError("not_found", "Action not found.", 404);
      if (!action.available)
        throw new LocalError(
          "action_unavailable",
          action.unavailableReason ?? "This action is unavailable.",
          409,
        );
      // 04 4-15: a skill goes with the prompt as a link the harness expands.
      return send(run, {
        threadId: input.threadId,
        prompt: [`[/${action.name}](${action.id})`, input.prompt]
          .filter(Boolean)
          .join(" "),
      });
    },
  ),
  tool(
    "run_preview_restore",
    "Preview restoring the files a finished run changed on this device.",
    answer,
    { readOnlyHint: true },
    (run, input) => run.device.command("local.agent.previewRestore", input),
  ),
  tool(
    "run_restore_files",
    "Restore the files a finished run changed on this device. This can't be undone. The first call returns the effect and a confirm_token; call again with the token and the owner's request as the reason.",
    restore,
    { readOnlyHint: false, destructiveHint: true },
    async (run, input) => {
      const { confirm_token, reason, ...target } = input;
      const preview = restorePreview.parse(
        await run.device.command("local.agent.previewRestore", target),
      );
      if (preview.status === "unavailable")
        throw new LocalError(
          preview.reason ?? "unavailable",
          preview.message ?? "File restore is unavailable for this run.",
          409,
        );
      const proposal = {
        inputHash: createHash("sha256")
          .update(JSON.stringify([target, preview.version]))
          .digest("base64url"),
        effect: actionEffect.parse({ ...target, preview }),
      };
      return run.confirmOnce(
        "run_restore_files",
        proposal,
        confirm_token,
        reason,
        // The device restores only the plan the owner confirmed (04 4-14).
        () =>
          run.device.command("local.agent.restoreFiles", {
            ...target,
            requestId: randomUUID(),
            version: preview.version,
          }),
      );
    },
  ),
];
export const runControlTools = new Map(
  tools.map((entry) => [entry.offer.name, entry]),
);
