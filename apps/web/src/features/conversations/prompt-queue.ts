import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex } from "@noble/hashes/utils.js";
import { useQuery } from "@tanstack/react-query";
import {
  agentRunCommands,
  promptSettings,
} from "@work-system/protocol/agent-runs";
import { z } from "zod";
import { serverUnreachable } from "../../api.ts";
import type { ScreenProps, Session } from "../../feature";
import { readStorage, removeStorage, writeStorage } from "../../storage.ts";
import { createUuid } from "../../uuid";
import {
  hasLocalRuntime,
  LocalCommandError,
  localCommand,
} from "../local/client";
import { harnessNames } from "../local/harness";
import type { LocalAgentDetail } from "./agent-run-data";
import { agentActive } from "./agent-run-data";
import { key } from "./data";

export type PromptSettings = z.output<typeof promptSettings>;
const queueRow = z.object({
  runId: z.uuid(),
  parentThreadId: z.uuid().optional(),
  prompt: z.string(),
  settings: promptSettings,
  revision: z.int().positive(),
});
const deviceRow = queueRow.extend({
  aiModelId: z.uuid().optional(),
  state: z.string(),
});
const deviceRows = z.object({
  rows: z.array(deviceRow),
  // Send now instructions the harness never confirmed (04 3-9). Older runtimes omit them.
  notDelivered: z
    .array(z.object({ promptId: z.uuid(), prompt: z.string() }))
    .default([]),
});
export type NotDeliveredPrompt = z.output<
  typeof deviceRows
>["notDelivered"][number];

// A queued prompt names the Agent it runs with, {Prefix} and model alias (v0.1
// 04, rules 1-6, 2-1). Without a registered Agent on this device it falls back
// to the harness and model ID.
export function queuedSettingsLabel(
  settings: PromptSettings,
  agent?: { prefix: string; alias: string },
) {
  return [
    agent?.prefix ?? harnessNames[settings.harness],
    agent?.alias ?? settings.model,
    settings.effort,
    settings.permissionMode === "ask" ? "Ask when needed" : "Full access",
    settings.planMode ? "Plan" : undefined,
  ]
    .filter(Boolean)
    .join(" · ");
}
export type QueuedPrompt = z.output<typeof queueRow> & {
  canManage: boolean;
  aiModelId?: string;
};

export function mergePromptQueue(
  ordered: readonly z.output<typeof queueRow>[] | undefined,
  device: readonly z.output<typeof deviceRow>[],
): QueuedPrompt[] {
  const local = new Map(device.map((row) => [row.runId, row]));
  const known = new Set(ordered?.map((row) => row.runId));
  const confirmed: QueuedPrompt[] =
    ordered?.map((row) => {
      const origin = local.get(row.runId);
      return {
        ...row,
        aiModelId: origin?.aiModelId,
        canManage:
          origin?.state === "queued" && origin.revision === row.revision,
      };
    }) ?? [];
  for (const row of device) {
    if (
      !known.has(row.runId) &&
      (row.state === "registering" || (!ordered && row.state === "queued"))
    ) {
      confirmed.push({ ...row, canManage: row.state === "queued" });
    }
  }
  return confirmed;
}

function scope(session: Session) {
  return {
    expectedMemberId: session.member.id,
    expectedWorkspaceId: session.workspace.id,
  };
}

export function useRunningPrompts(
  p: ScreenProps,
  threadId: string | undefined,
  local: LocalAgentDetail | undefined,
) {
  const active = useQuery({
    queryKey: [...key(p), "active-agent-runs"],
    queryFn: ({ signal }) =>
      p.command(agentRunCommands.list, { state: "active" }, signal),
    enabled: !!threadId,
  });
  const ordered = useQuery({
    queryKey: [...key(p), "thread-prompt-queue", threadId],
    queryFn: ({ signal }) =>
      p.command(
        agentRunCommands.listQueued,
        { threadId: threadId ?? "" },
        signal,
      ),
    enabled: !!threadId,
    retry: false,
  });
  const device = useQuery({
    queryKey: [...key(p), "device-prompt-queue", threadId],
    queryFn: async () => {
      try {
        return deviceRows.parse(
          await localCommand("local.agent.queueList", {
            threadId,
            ...scope(p.session),
          }),
        );
      } catch (e) {
        if (e instanceof LocalCommandError && e.code === "not_found")
          return { rows: [], notDelivered: [] };
        throw e;
      }
    },
    enabled: !!threadId && hasLocalRuntime(),
    networkMode: "always",
    retry: false,
    refetchInterval: (q) =>
      q.state.data?.rows.some((r) => r.state === "registering") ? 750 : false,
  });
  const currentLocal = local?.thread.id === threadId ? local : undefined;
  const running = currentLocal?.runs.findLast(
    (r) => r.state !== "queued" && agentActive(r.state),
  );
  const remote = active.data?.runs.find(
    (r) =>
      r.threadId === threadId &&
      r.state !== "queued" &&
      !currentLocal?.runs.some(
        (l) => l.id === r.runId && !agentActive(l.state),
      ),
  );
  const current = running
    ? {
        id: running.id,
        state: running.state,
        harness: currentLocal?.thread.harness,
        canSteer: !!currentLocal?.canSteer,
        deviceName: undefined,
      }
    : remote
      ? {
          id: remote.runId,
          state: remote.state,
          harness: remote.harness,
          canSteer: false,
          deviceName: remote.deviceName,
        }
      : undefined;
  const rows = mergePromptQueue(ordered.data?.items, device.data?.rows ?? []);
  const notDelivered = device.data?.notDelivered ?? [];
  async function hasActiveRun() {
    if (current || rows.length) return true;
    if (!threadId || !navigator.onLine) return false;
    const check = await active.refetch();
    if (check.error && !serverUnreachable(check.error)) throw check.error;
    return !!check.data?.runs.some(
      (r) =>
        r.threadId === threadId &&
        !currentLocal?.runs.some(
          (l) => l.id === r.runId && !agentActive(l.state),
        ),
    );
  }
  async function refetch() {
    await Promise.all([ordered.refetch(), device.refetch()]);
  }
  async function dismissNotDelivered(promptId: string) {
    await localCommand("local.agent.dismissNotDelivered", {
      threadId,
      promptId,
      ...scope(p.session),
    });
  }
  return {
    current,
    rows,
    notDelivered,
    dismissNotDelivered,
    hasActiveRun,
    refetch,
  };
}

const receipt = z.object({
  requestId: z.uuid(),
  runId: z.uuid(),
  receipt: z
    .union([
      agentRunCommands.enqueue.output,
      z.object({ error: z.object({ message: z.string() }) }),
    ])
    .nullable(),
});
type DeliveryAction = "queue" | "cancelQueued" | "editQueued" | "steer";

export async function deliverPrompt(
  session: Session,
  threadId: string,
  action: DeliveryAction,
  input: Record<string, unknown>,
) {
  // Keep the original ID when a bridge or server acknowledgement is lost, including across a reload.
  const key = JSON.stringify([
    "agent-prompt-action",
    session.workspace.id,
    session.member.id,
    threadId,
    action,
    input.pluginContexts
      ? bytesToHex(sha256(new TextEncoder().encode(JSON.stringify(input))))
      : input,
  ]);
  const previous = z.uuid().safeParse(readStorage(key, "session"));
  const id = previous.success ? previous.data : createUuid();
  writeStorage(key, id, "session");
  const identity = { threadId, ...scope(session) };
  const result = await localCommand(`local.agent.${action}`, {
    ...input,
    ...identity,
    ...(action === "queue" ? { workspaceName: session.workspace.name } : {}),
    ...(action === "steer" ? { promptId: id } : { requestId: id }),
  });
  if (action === "steer") {
    z.object({
      promptId: z.literal(id),
      threadId: z.literal(threadId),
      runId: z.literal(z.uuid().parse(input.runId)),
    }).parse(result);
  } else {
    let ack = receipt.parse(result);
    const deadline = Date.now() + 6000;
    while (!ack.receipt && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 250));
      ack = receipt.parse(
        await localCommand("local.agent.queueResult", {
          ...identity,
          requestId: id,
        }),
      );
    }
    if (!ack.receipt) throw Error("Saved on this device. Waiting to sync.");
    if ("error" in ack.receipt) {
      removeStorage(key, "session");
      throw Error(ack.receipt.error.message);
    }
    if (ack.requestId !== id || ack.receipt.runId !== ack.runId)
      throw Error("Unexpected queue acknowledgement.");
    if (ack.receipt.outcome === "conflict") {
      removeStorage(key, "session");
      if (ack.receipt.state !== "queued")
        throw new LocalCommandError(
          "queue_started",
          "This run has already started.",
        );
      throw new LocalCommandError(
        "queue_changed",
        "This queued prompt has changed. Open it again to edit the latest version.",
      );
    }
    const expected = {
      queue: "queued",
      editQueued: "edited",
      cancelQueued: "canceled",
    } as const;
    if (ack.receipt.outcome !== expected[action])
      throw Error("Unexpected queue result.");
  }
  removeStorage(key, "session");
}
