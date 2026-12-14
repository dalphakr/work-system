import type { aiModelCommands } from "@work-system/protocol/ai-model";
import type { Session } from "./feature";
import type { ServerInfo } from "./release";

export function modelListKey(workspaceId: string, memberId: string) {
  return ["account", workspaceId, memberId, "models"] as const;
}

export function modelRecoveryQuery(
  { workspace, member }: Session,
  setup: ServerInfo["setup_state"] | undefined,
) {
  const enabled =
    setup === "ready" && member.active && member.role !== "member";
  return {
    queryKey: modelListKey(workspace.id, member.id),
    enabled,
    retry: false,
    select: ({
      models,
    }: ReturnType<typeof aiModelCommands.list.output.parse>) =>
      enabled &&
      models.some(
        (m) => m.scope === "workspace" && m.status === "needs_attention",
      ),
  };
}
