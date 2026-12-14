import type { ConversationThread } from "@work-system/protocol/conversations";

export function hasAgentBadge(thread: ConversationThread) {
  // A cloud Agent's post carries its own Agent badge after the alias (P-249).
  return (
    !thread.deletedAt &&
    !thread.authorCloudAgent &&
    (thread.agentPostKind === "thread" ||
      (thread.agentPostKind === null && !!thread.authorAgent))
  );
}

/**
 * Returns the Agent's name for the avatar Tooltip (04 3-1), or `true` when the
 * post has a local Agent badge without a recorded Agent name.
 */
export function agentBadge(
  thread: ConversationThread,
  fallbackAgentName?: string | null,
): boolean | string {
  if (!hasAgentBadge(thread)) return false;
  return thread.authorAgent?.trim() || fallbackAgentName?.trim() || true;
}
