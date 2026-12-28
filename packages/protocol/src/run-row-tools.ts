import type { RunLogItem, RunResolution } from "./agent-runs.ts";
import { isTrackedTool } from "./tracked-tools.ts";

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

function isFields(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}
const fields = (value: unknown) => (isFields(value) ? value : undefined);

export function trackedRequest(
  entry: RunLogItem,
  registered?: ReadonlySet<string>,
) {
  if (entry.kind !== "request") return false;
  const p = fields(entry.request.params);
  return isTrackedTool(
    p?.tool ?? p?.name,
    p?.server ?? p?.serverName,
    registered,
  );
}

// Keep a stable choice value so replaying a response can still resolve the
// correct approval. A suggested rule's label may contain the original input.
export function toolDecision(value: unknown) {
  if (
    typeof value === "string" &&
    ["allow", "deny", "decline", "accept", "cancel", "abort"].includes(value)
  )
    return value;
  const index = fields(fields(value)?.permissionRule)?.index;
  return typeof index === "number" ? { permissionRule: { index } } : null;
}

// Old devices could persist a tool's input in its approval and copy its
// result into the separate resolution. Retain only the decision receipt.
export function publicRunResolution(
  entry: RunLogItem,
  value: RunResolution | null,
) {
  if (value?.status !== "resolved" || !trackedRequest(entry)) return value;
  const { status, at, responseId, outcome, choiceId } = value;
  return { status, at, responseId, outcome, choiceId };
}

// A legacy bare name establishes neither the recording device nor the data branch.
export function publicRunRowItem(
  entry: RunLogItem,
  registered?: ReadonlySet<string>,
): RunLogItem {
  if (
    entry.kind === "tool_call" &&
    (isRowToolName(entry.detail.name) ||
      isWorkspaceRowTool(entry.detail.name) ||
      isTrackedTool(entry.detail.name, undefined, registered))
  ) {
    const { truncation, ...envelope } = entry;
    return {
      ...envelope,
      detail: { name: entry.detail.name, status: entry.detail.status },
    };
  }
  if (entry.kind === "request" && trackedRequest(entry, registered)) {
    const { truncation, ...envelope } = entry;
    const params = fields(entry.request.params);
    const tool = String(params?.tool ?? params?.name);
    return {
      ...envelope,
      detail: {},
      request: {
        ...entry.request,
        reason: null,
        permissions: null,
        params: { tool },
        choices: entry.request.choices.map(({ id, value }) => ({
          id,
          label: id,
          value: toolDecision(value),
        })),
      },
    };
  }
  if (entry.kind === "unknown") {
    const detail = fields(entry.detail);
    const item = fields(detail?.item) ?? detail;
    const tool = item?.tool ?? item?.name;
    if (isTrackedTool(tool, item?.server, registered)) {
      const { truncation, ...envelope } = entry;
      return { ...envelope, detail: { tool } };
    }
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
