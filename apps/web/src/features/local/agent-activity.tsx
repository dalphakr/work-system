import {
  useMutation,
  useMutationState,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { agentRunCommands } from "@work-system/protocol/agent-runs";
import { formatRunDuration } from "@work-system/ui/patterns/agent/index";
import {
  AgentActivityScreen,
  type AgentRunRow,
} from "@work-system/ui/screens/ai-models/agent-activity-screen";
import { AgentsAppTabHeader } from "@work-system/ui/screens/ai-models/agents-app-menu";
import { notifyFailure } from "../../action-failure";
import type { ScreenProps } from "../../feature";
import { useFrameToastManager } from "../../frame-toast";
import { isIPad } from "../../ipad/platform.ts";
import { agentActivityKey } from "./agent-activity-query";
import { hasLocalRuntime, localCommand } from "./client";
import { privateThreadList } from "./private-thread-list";

type RunEntry = ReturnType<
  typeof agentRunCommands.list.output.parse
>["runs"][number];

function runLocation(run: RunEntry) {
  const folder = run.folderPath ? `${run.folderPath} > ` : "";
  return `${folder}# ${run.channelName}`;
}

function harnessLabel(harness: RunEntry["harness"]) {
  if (harness === "claude") return "Claude Code";
  if (harness === "codex") return "Codex";
  return "Work System";
}

/** Activity screen of the AI Models & Agents app (04 3-13, 화면). */
export function AgentActivity(p: ScreenProps) {
  const client = useQueryClient();
  const toast = useFrameToastManager();
  const workspaceId = p.session.workspace.id;
  const memberId = p.session.member.id;
  const queryPrefix = agentActivityKey(workspaceId, memberId);
  const active = useQuery({
    queryKey: [...queryPrefix, "active"],
    queryFn: ({ signal }) =>
      p.command(agentRunCommands.list, { state: "active" }, signal),
    refetchInterval: 5000,
    retry: false,
  });
  const recent = useQuery({
    queryKey: [...queryPrefix, "recent"],
    queryFn: ({ signal }) =>
      p.command(agentRunCommands.list, { state: "recent" }, signal),
    retry: false,
  });
  const localThreads = useQuery({
    ...privateThreadList(p.session),
    enabled: !isIPad() && hasLocalRuntime(),
    retry: false,
  });
  const localThreadSet = new Set(
    (localThreads.data ?? []).map((item) => item.id),
  );
  const allRuns = new Map<string, RunEntry>();
  for (const run of active.data?.runs ?? []) allRuns.set(run.runId, run);
  for (const run of recent.data?.runs ?? []) allRuns.set(run.runId, run);

  const stopKey = [...queryPrefix, "stop"];
  const stopping = useMutationState({
    filters: { mutationKey: stopKey, exact: true, status: "pending" },
    select: ({ state }) => state.variables,
  });
  const stop = useMutation({
    mutationKey: stopKey,
    mutationFn: async (runId: string) => {
      const target = allRuns.get(runId);
      if (!target) return;
      await localCommand("local.agent.stop", {
        threadId: target.threadId,
        runId: target.runId,
        expectedMemberId: p.session.member.id,
      });
    },
    onSuccess: () => client.invalidateQueries({ queryKey: queryPrefix }),
    onError: (error) => {
      notifyFailure(toast, "Couldn't stop this run.", error);
    },
  });

  function toRow(run: RunEntry): AgentRunRow {
    const onThisDevice =
      !isIPad() && hasLocalRuntime() && localThreadSet.has(run.threadId);
    const pendingRequests =
      run.pendingApprovals > 0 || run.pendingInputs > 0
        ? {
            approvals: run.pendingApprovals,
            questions: run.pendingInputs,
          }
        : undefined;
    return {
      id: run.runId,
      state: run.state,
      title: run.title,
      promptPreview: run.promptPreview,
      startedAt: run.startedAt,
      location: runLocation(run),
      agentName: harnessLabel(run.harness),
      duration: formatRunDuration(run.durationMs / 1000),
      pendingRequests,
      stopping: stopping.includes(run.runId),
      otherDeviceName: onThisDevice
        ? undefined
        : isIPad()
          ? run.deviceName || "another device"
          : run.deviceName,
    };
  }

  const loading = active.isPending || recent.isPending;
  const errored = active.isError || recent.isError;
  const finished = new Set(recent.data?.runs.map((run) => run.runId));
  const content = loading
    ? ({ state: "loading" } as const)
    : errored
      ? ({
          state: "error",
          onRetry: () => {
            void active.refetch();
            void recent.refetch();
          },
        } as const)
      : ({
          state: "ready",
          unfinished: (active.data?.runs ?? [])
            .filter((run) => !finished.has(run.runId))
            .map(toRow),
          recent: (recent.data?.runs ?? []).map(toRow),
        } as const);

  const layout =
    p.placement === "floating"
      ? "narrow"
      : p.placement === "drawer"
        ? "drawer"
        : "wide";

  return (
    <AgentActivityScreen
      size={
        layout === "narrow"
          ? "floating"
          : layout === "drawer" || p.placement === "split"
            ? "compact"
            : "standard"
      }
      header={<AgentsAppTabHeader screen="activity" layout={layout} />}
      content={content}
      onOpenRun={(runId) => {
        const target = allRuns.get(runId);
        if (!target) return;
        p.navigate({
          kind: "thread",
          id: target.threadId,
          title: target.title || "Thread",
        });
      }}
      onStop={
        isIPad()
          ? undefined
          : (runId) => {
              const alreadyStopping = client.isMutating({
                mutationKey: stopKey,
                exact: true,
                predicate: ({ state }) => state.variables === runId,
              });
              if (!alreadyStopping) stop.mutate(runId);
            }
      }
    />
  );
}
