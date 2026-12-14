import { z } from "zod";
import type { ScreenProps } from "../../feature";
import { localCommand } from "../local/client";
import type { LocalAgentDetail } from "./agent-run-data";

export interface PreviousPrompt {
  threadId: string;
  promptId: string;
  body: string;
  harness: LocalAgentDetail["thread"]["harness"];
  connectionId: string;
}

// The owner's finished prompt in a main AI thread or a side chat, including
// the side chat's root prompt (04 4-13, P-157).
export function previousPrompt(detail: LocalAgentDetail, postId: string) {
  const { thread } = detail;
  const run = detail.runs.find((item) => item.promptId === postId);
  if (!run?.endedAt || !run.settings) return;
  return {
    threadId: thread.id,
    promptId: postId,
    body: run.prompt,
    connectionId: thread.connectionId,
    harness: thread.harness,
  } satisfies PreviousPrompt;
}

export async function resendPrompt(
  session: ScreenProps["session"],
  source: PreviousPrompt,
  requestId: string,
  prompt: string,
) {
  const result = await localCommand("local.agent.editAndResend", {
    expectedMemberId: session.member.id,
    expectedWorkspaceId: session.workspace.id,
    threadId: source.threadId,
    promptId: source.promptId,
    requestId,
    prompt,
  });
  return z
    .object({ threadId: z.uuid(), requestId: z.literal(requestId) })
    .parse(result);
}
