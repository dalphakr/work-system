import { useQuery } from "@tanstack/react-query";
import { agentRunCommands } from "@work-system/protocol/agent-runs";
import type { AgentRunStatus } from "@work-system/ui/patterns/thread/agent-reply";
import type { PendingRequestCounts } from "@work-system/ui/patterns/thread/agent-run-badge";
import type { ScreenProps } from "../../feature";
import { key } from "./data";

export interface ThreadRunStatus {
  runStatus: AgentRunStatus;
  pendingRequests?: PendingRequestCounts;
}

type RunList = ReturnType<typeof agentRunCommands.list.output.parse>;

/**
 * The latest run of each of the viewer's AI threads for the list badges
 * (04 3-13). An unfinished run wins over finished ones, and the newest
 * finished run decides Failed. Every workspace event, agentRun.updated
 * included, invalidates the conversation queries these live under.
 */
export function useThreadRunStatuses(p: ScreenProps, enabled: boolean) {
  const active = useQuery({
    queryKey: [...key(p), "thread-run-status", "active"],
    queryFn: ({ signal }) =>
      p.command(agentRunCommands.list, { state: "active" }, signal),
    enabled,
    retry: false,
    // Pending request counts also change without a run update.
    refetchInterval: (query) =>
      (query.state.data?.runs.length ?? 0) > 0 ? 5000 : false,
  });
  const recent = useQuery({
    queryKey: [...key(p), "thread-run-status", "recent"],
    queryFn: ({ signal }) =>
      p.command(agentRunCommands.list, { state: "recent" }, signal),
    enabled,
    retry: false,
  });
  return latestRunByThread(active.data, recent.data);
}

function latestRunByThread(
  active: RunList | undefined,
  recent: RunList | undefined,
) {
  const statuses = new Map<string, ThreadRunStatus>();
  // Both lists are newest first, so the first run of a thread is its latest.
  for (const run of [...(active?.runs ?? []), ...(recent?.runs ?? [])]) {
    if (statuses.has(run.threadId)) continue;
    statuses.set(run.threadId, {
      runStatus: run.state,
      pendingRequests:
        run.pendingApprovals > 0 || run.pendingInputs > 0
          ? { approvals: run.pendingApprovals, questions: run.pendingInputs }
          : undefined,
    });
  }
  return statuses;
}
