import { conversationCommands as c } from "@work-system/protocol/conversations";
import type { Registry } from "../../registry.ts";
import { threadIsPublic } from "./public-actions.ts";

// An Agent edits only the owner's posts. Editing a public post shows the new
// body to other members at once, so the owner approves it first (04 9-5).
export function registerThreadEditAction(registry: Registry) {
  registry.onAgentAction(c.editThread.name, async (raw, ctx, mode) => {
    const { threadId, body } = c.editThread.input.parse(raw);
    const { thread, isPublic } = await threadIsPublic(ctx, threadId, "author");
    const target = { threadId, channelId: thread.channelId };
    if (mode === "replay")
      return { requiresApproval: isPublic, effect: target };
    return {
      requiresApproval: isPublic,
      effect: { ...target, before: thread.body, after: body },
    };
  });
}
