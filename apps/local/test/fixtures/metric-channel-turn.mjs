import { postId } from "../../src/post-id.ts";
import { runMcpClient } from "./data-agent-mcp.mjs";

export async function metricChannelTurn(params, notify) {
  const rpc = runMcpClient();
  const { tools } = await rpc(1, "tools/list", {});
  for (const name of ["metric_list", "metric_query"])
    if (
      tools.filter((t) => t.name === name && t.annotations?.readOnlyHint)
        .length !== 1
    )
      throw Error("Missing read-only run tool: " + name);
  async function call(id, tool, args) {
    const item = {
      type: "mcpToolCall",
      id: String(id),
      tool,
      server: "work_system",
      arguments: args,
    };
    notify("item/started", { turnId: "turn", item });
    const result = await rpc(id, "tools/call", { name: tool, arguments: args });
    notify("item/completed", {
      turnId: "turn",
      item: {
        ...item,
        status: result.isError ? "failed" : "completed",
        result,
      },
    });
    return JSON.parse(result.content[0].text);
  }
  const list = await call(2, "metric_list", {});
  const metric = list.metrics.find(
    (m) => m.viewName === "sales" && m.name === "revenue",
  );
  if (!metric) return "sales.revenue is not visible.";
  const text = params.input.map((item) => item.text ?? "").join("\n");
  const request = text
    .split("\n<request>\n")
    .at(-1)
    .replace(/\n<\/request>\s*$/, "")
    .trim();
  const branch = request.match(
    /explicit branch: (original|[a-f0-9-]{36})/i,
  )?.[1];
  // 04 9-12: the general data reads see this device's changes on the run's
  // branch, and the Agent passes no changes.
  if (request.startsWith("How many sales rows are there?")) {
    for (const name of ["data_query", "table_rows"]) {
      const tool = tools.find((t) => t.name === name);
      if (!tool?.annotations?.readOnlyHint)
        throw Error("Missing read-only run tool: " + name);
      if (tool.inputSchema.properties.local_changes)
        throw Error("The Agent is asked for local_changes: " + name);
    }
    const scope = { rdb: metric.rdbId, ...(branch && { branch }) };
    const counted = await call(4, "data_query", {
      ...scope,
      query_id: postId(),
      sql: "select count(*) from public.sales",
    });
    if (counted.error) return counted.error.code;
    const page = await call(5, "table_rows", {
      ...scope,
      schema: "public",
      table: "sales",
    });
    if (page.error) return page.error.code;
    return `${counted.rows[0][0]} sales rows, ${page.rows.length} listed.`;
  }
  if (!request.startsWith("What was last month's revenue?"))
    throw Error("Missing the current revenue request.");
  const metricQuery = {
    rdb: metric.rdbId,
    query_id: postId(),
    metrics: [metric.name],
    period: { from: "2026-11-01", to: "2026-12-01" },
  };
  const args = {
    ...metricQuery,
    ...(branch && { branch }),
    ...(request.includes("legacy input") && { local_changes: [] }),
    ...(request.includes("invented data") && {
      local_changes: [{ op: "insert" }],
    }),
  };
  const value = await call(3, "metric_query", args);
  if (value.error) return value.error.code;
  return "Last month's revenue: " + value.rows[0][0];
}
