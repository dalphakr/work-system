import { useQuery } from "@tanstack/react-query";
import { agentRunCommands } from "@work-system/protocol/agent-runs";
import { aiModelCommands } from "@work-system/protocol/ai-model";
import {
  AgentsAppMenu,
  type AgentsAppScreen,
} from "@work-system/ui/screens/ai-models/agents-app-menu";
import type { SidebarProps } from "../../feature";
import { modelListKey } from "../../model-recovery";
import { agentActivityKey } from "./agent-activity-query";

// These three destinations use the member's server state. Device thread
// history and sync are mounted separately by the desktop sidebar.
export function AgentNavigation({
  command,
  session,
  location,
  navigate,
  keepOpen,
}: SidebarProps) {
  const models = useQuery({
    queryKey: modelListKey(session.workspace.id, session.member.id),
    queryFn: ({ signal }) => command(aiModelCommands.list, {}, signal),
    staleTime: 30000,
    retry: false,
  });
  const activeRuns = useQuery({
    queryKey: [
      ...agentActivityKey(session.workspace.id, session.member.id),
      "active",
    ],
    queryFn: ({ signal }) =>
      command(agentRunCommands.list, { state: "active" }, signal),
    refetchInterval: 10000,
    retry: false,
  });
  const needsAttentionCount = (models.data?.models ?? []).filter(
    (m) => m.status === "needs_attention",
  ).length;
  // Count each run waiting for approval or an answer only once.
  const waitingRunCount = (activeRuns.data?.runs ?? []).filter(
    (r) =>
      r.state === "waiting_approval" ||
      r.state === "waiting_input" ||
      r.pendingApprovals > 0 ||
      r.pendingInputs > 0,
  ).length;
  const selected: AgentsAppScreen | undefined =
    location.kind === "agents"
      ? "agents"
      : location.kind === "workspace-models"
        ? "models"
        : location.kind === "agent-activity"
          ? "activity"
          : undefined;
  function destination(screen: AgentsAppScreen) {
    if (screen === "agents") return { kind: "agents", title: "Agents" };
    if (screen === "models")
      return { kind: "workspace-models", title: "Models" };
    return { kind: "agent-activity", title: "Activity" };
  }
  return (
    <AgentsAppMenu
      selected={selected}
      waitingRunCount={waitingRunCount}
      needsAttentionCount={needsAttentionCount}
      onSelect={(screen) => navigate(destination(screen))}
      onKeep={keepOpen && ((screen) => keepOpen(destination(screen)))}
    />
  );
}
