import type { ConversationThread } from "@work-system/protocol/conversations";
import { Skeleton } from "@work-system/ui/components/ui/skeleton";

export function agentRootBodyPending(
  thread: Pick<ConversationThread, "agentPostKind" | "body" | "deletedAt">,
) {
  return (
    thread.agentPostKind === "thread" &&
    !thread.deletedAt &&
    !thread.body.trim()
  );
}

export function AgentRootBodySkeleton({
  compact = false,
}: {
  compact?: boolean;
}) {
  return (
    <div
      aria-label="Writing AI thread"
      role="status"
      data-slot="agent-root-body-skeleton"
      className={
        compact
          ? "flex w-32 max-w-full min-w-0 flex-1 flex-col gap-0.5"
          : "flex max-w-md flex-col gap-2 py-1"
      }
    >
      <Skeleton
        aria-hidden
        className={compact ? "h-1.5 w-full" : "h-4 w-full"}
      />
      <Skeleton aria-hidden className={compact ? "h-1.5 w-3/5" : "h-4 w-3/5"} />
    </div>
  );
}
