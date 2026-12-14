import { conversationCommands } from "@work-system/protocol/conversations";
import { z } from "zod";
import { CommandError, callCommand } from "../../api.ts";
import { removeStorage } from "../../storage.ts";
import { blockWidgetStatePrefix } from "./widget-state.ts";

const sweptOwners = new Set<string>();
// Installed blocks: [origin, workspace, member, answer, block markdown].
// Device blocks: [origin, workspace, member, thread, answer, widget, ...].
const blockInstance = z
  .tuple([z.string(), z.string(), z.string(), z.string(), z.string()])
  .rest(z.unknown());

/**
 * 07 PB-08: forgets the widget state of answer widget blocks whose answer was
 * deleted. Runs once per member and page load.
 */
export async function sweepBlockWidgetStates(owner: {
  workspaceId: string;
  memberId: string;
}) {
  const ownerKey = JSON.stringify([owner.workspaceId, owner.memberId]);
  if (sweptOwners.has(ownerKey)) return;
  sweptOwners.add(ownerKey);
  const keys: string[] = [];
  try {
    for (let index = 0; index < localStorage.length; index++) {
      const key = localStorage.key(index);
      if (key?.startsWith(blockWidgetStatePrefix)) keys.push(key);
    }
  } catch {
    return;
  }
  for (const key of keys) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(key.slice(blockWidgetStatePrefix.length));
    } catch {
      removeStorage(key, "local");
      continue;
    }
    const instance = blockInstance.safeParse(parsed);
    if (!instance.success) {
      removeStorage(key, "local");
      continue;
    }
    const [, workspaceId, memberId, fourth, fifth] = instance.data;
    if (workspaceId !== owner.workspaceId || memberId !== owner.memberId)
      continue;
    const answerId = instance.data.length === 5 ? fourth : fifth;
    try {
      const { thread } = await callCommand(conversationCommands.getThread, {
        threadId: answerId,
      });
      if (thread.deletedAt) removeStorage(key, "local");
    } catch (cause) {
      if (cause instanceof CommandError && cause.code === "not_found")
        removeStorage(key, "local");
    }
  }
}
