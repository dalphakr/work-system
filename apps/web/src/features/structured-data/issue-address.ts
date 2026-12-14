import {
  type ConversationThread,
  conversationCommands,
} from "@work-system/protocol/conversations";
import { searchCommands } from "@work-system/protocol/search";
import { CommandError } from "../../api.ts";
import type { ScreenProps } from "../../feature.ts";
export async function issueAtAddress(
  key: string,
  read: (input: {
    query: string;
    type: "issue";
    offset: number;
  }) => Promise<unknown>,
) {
  if (!/^[A-Z][A-Z0-9]{1,9}-\d+$/.test(key)) return;
  let offset = 0;
  for (;;) {
    const page = searchCommands.threads.output.parse(
      await read({ query: key, type: "issue", offset }),
    );
    const match = page.results.find((t) => t.issue?.identifier === key);
    if (match) return match.id;
    if (page.nextOffset === null || page.nextOffset <= offset) return;
    offset = page.nextOffset;
  }
}

export function isRetainedThread(
  thread: Pick<ConversationThread, "id" | "isIssue" | "deletedAt">,
  threadId: string,
) {
  return (
    thread.id === threadId && !thread.deletedAt && thread.isIssue === false
  );
}

export async function retainedThread(
  command: ScreenProps["command"],
  threadId: string,
  signal: AbortSignal,
) {
  try {
    const { thread } = await command(
      conversationCommands.getThread,
      { threadId },
      signal,
    );
    return isRetainedThread(thread, threadId) ? thread : undefined;
  } catch (error) {
    if (error instanceof CommandError && [403, 404].includes(error.status))
      return;
    throw error;
  }
}
