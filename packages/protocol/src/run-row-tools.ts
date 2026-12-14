import type { RunLogItem } from "./agent-runs.ts";

// Old journal rows used the bare Codex tool name. Other named MCP servers
// retain their identity in new row-tool projections.
const rowTools = new Set([
  "row_insert",
  "row_update",
  "row_delete",
  "data_execute",
  "dataHistory_revert",
  "table_alter",
]);
export function isRowToolName(name: unknown): name is string {
  return typeof name === "string" && rowTools.has(name);
}
export function isWorkspaceRowTool(name: unknown): name is string {
  return (
    typeof name === "string" &&
    name.startsWith("mcp__work_system__") &&
    isRowToolName(name.slice("mcp__work_system__".length))
  );
}

// A legacy bare name establishes neither the recording device nor the data branch.
export function publicRunRowItem(entry: RunLogItem): RunLogItem {
  if (
    entry.kind === "tool_call" &&
    (isRowToolName(entry.detail.name) || isWorkspaceRowTool(entry.detail.name))
  ) {
    const { truncation, ...envelope } = entry;
    return {
      ...envelope,
      detail: { name: entry.detail.name, status: entry.detail.status },
    };
  }
  if (entry.kind === "request" && entry.method === "claude/canUseTool") {
    const params = entry.request.params;
    if (
      params &&
      typeof params === "object" &&
      !Array.isArray(params) &&
      isWorkspaceRowTool(params.tool)
    ) {
      const { truncation, ...envelope } = entry;
      return {
        ...envelope,
        request: {
          ...entry.request,
          reason: null,
          params: { tool: params.tool, serverName: "Claude Code" },
        },
      };
    }
  }
  return entry;
}
