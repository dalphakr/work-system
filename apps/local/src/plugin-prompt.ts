import type { DatabaseSync } from "node:sqlite";
import { pluginCommands } from "@work-system/protocol/plugins";
import { z } from "zod";
import { readAgentPreferences } from "./agent-registrations.ts";
import { LocalError } from "./http.ts";
import type { PrivateStore } from "./private-store.ts";
import { hash } from "./projects.ts";

const reserveCommand = pluginCommands.reserveThreadPrompt;
const origin = reserveCommand.input.pick({ viewId: true, requestId: true });
const target = z.object({
  threadId: z.uuid(),
  parentThreadId: z.uuid().nullish(),
  remoteThreadId: z.uuid().optional(),
  channelId: z.string().min(1),
  projectId: z.string().min(1).nullable(),
  expectedMemberId: z.string().min(1),
  expectedWorkspaceId: z.string().min(1),
  harness: z.enum(["codex", "claude"]),
  model: z.string().min(1),
  connectionId: z.string().min(1),
  aiModelId: z.uuid().optional(),
  prompt: z.string().min(1).max(80000),
});
export function directPluginReply(name: string, input: unknown) {
  if (
    !input ||
    typeof input !== "object" ||
    !("pluginMessage" in input) ||
    input.pluginMessage === undefined
  )
    return;
  const message = origin.parse(input.pluginMessage);
  if (name !== "local.agent.reply")
    throw new LocalError(
      "wrong_location",
      "Open the original private Agent thread.",
      409,
    );
  const p = target.parse(input);
  if (
    (p.parentThreadId != null && p.parentThreadId !== p.threadId) ||
    (p.remoteThreadId && p.remoteThreadId !== p.threadId)
  )
    throw new LocalError(
      "wrong_location",
      "Open the original private Agent thread.",
      409,
    );
  return {
    ...p,
    ...message,
    parentThreadId: p.threadId,
    digest: hash(
      JSON.stringify([
        message.viewId,
        p.threadId,
        p.channelId,
        p.projectId,
        p.expectedWorkspaceId,
        p.expectedMemberId,
        p.prompt,
      ]),
    ),
  };
}
type DirectReply = NonNullable<ReturnType<typeof directPluginReply>>;
export function originalThread(
  store: PrivateStore,
  reply: DirectReply,
  member: string,
  workspace?: string,
) {
  if (
    reply.expectedMemberId !== member ||
    reply.expectedWorkspaceId !== workspace
  )
    throw new LocalError(
      "wrong_account",
      "The desktop registration changed.",
      403,
    );
  const thread = store.thread(reply.threadId);
  if (
    thread.imported ||
    thread.channelId !== reply.channelId ||
    thread.projectId !== reply.projectId ||
    store.parentSyncState(thread.id) === "rejected"
  )
    throw new LocalError(
      "not_found",
      "Private thread not found on this device.",
      404,
    );
  return thread;
}
export function verifyPluginModel(store: PrivateStore, reply: DirectReply) {
  if (
    !readAgentPreferences(store.db)?.agents.some(
      (a) =>
        a.harness === reply.harness &&
        a.connectionId === reply.connectionId &&
        a.model === reply.model &&
        a.aiModelId === reply.aiModelId,
    )
  )
    throw new LocalError("not_registered", "Choose a registered agent.", 409);
}
export type ReservePluginPrompt = (
  input: z.input<typeof reserveCommand.input>,
) => Promise<unknown>;
export async function reserveDirectPrompt(
  reply: DirectReply,
  reserve: ReservePluginPrompt | undefined,
  ready: () => void,
) {
  if (!reserve)
    throw new LocalError(
      "desktop_session_required",
      "Connect this device to the workspace.",
      403,
    );
  const input = {
    viewId: reply.viewId,
    requestId: reply.requestId,
    threadId: reply.threadId,
    parentThreadId: reply.parentThreadId,
    body: reply.prompt,
  };
  ready();
  let ack: unknown;
  try {
    ack = await reserve(input);
  } catch (error) {
    // A dropped response can follow a committed reservation. Replay the same identity once.
    if (
      !(
        error instanceof TypeError ||
        (error instanceof DOMException && error.name === "TimeoutError")
      )
    )
      throw error;
    ready();
    ack = await reserve(input);
  }
  const result = reserveCommand.output.parse(ack);
  if (result.requestId !== reply.requestId)
    throw new LocalError("conflict", "Invalid plugin prompt reservation.", 409);
  return result;
}
export function pluginPromptReceipt(
  db: DatabaseSync,
  reply: DirectReply,
  promptId?: string,
) {
  const row = db
    .prepare(
      "SELECT digest,run_id,prompt_id FROM plugin_prompt_receipts WHERE request_id=?",
    )
    .get(reply.requestId);
  if (!row) return;
  if (row.digest !== reply.digest || (promptId && row.prompt_id !== promptId))
    throw new LocalError(
      "conflict",
      "This plugin message already submitted different input.",
      409,
    );
  return { threadId: reply.threadId, runId: z.uuid().parse(row.run_id) };
}
