import { hasLocalRuntime, localCommand } from "./client.ts";

export function syncLocalSqliteExcludes(workspaceId: string, memberId: string) {
  if (!hasLocalRuntime()) return;
  void localCommand("local.plugin.syncExcludes", {
    expectedWorkspaceId: workspaceId,
    expectedMemberId: memberId,
  }).catch(() => {});
}
