import { runState } from "@work-system/protocol/agent-runs";
import { z } from "zod";

export const agentActivityKey = (workspaceId: string, memberId: string) =>
  ["agent-activity", workspaceId, memberId] as const;

const runUpdate = z.object({ state: runState });

export function isFinishedRunUpdate(payload: unknown) {
  const state = runUpdate.safeParse(payload).data?.state;
  return state === "completed" || state === "failed" || state === "interrupted";
}
