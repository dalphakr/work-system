// A deterministic app-server turn. Answers come only from the real run MCP response.

import { postId } from "../../src/post-id.ts";
import { runMcpClient } from "./data-agent-mcp.mjs";

export async function customerChannelTurn(params, notify) {
  const text = params.input.map((item) => item.text ?? "").join("\n");
  const location = text.match(/<location [^>]*channel_type="table"[^>]*>/)?.[0];
  const rdb = location?.match(/rdb_id="([^"]+)"/)?.[1];
  if (
    !rdb ||
    !location.includes('schema="public"') ||
    !location.includes('table="customers"')
  )
    throw Error("Missing customers table context in the product turn.");
  const write = text.includes("Correct the name of customer 2");
  const name = write ? "data_execute" : "data_query";
  const args = write
    ? { rdb, sql: "update public.customers set name='Corrected' where id=2" }
    : {
        rdb,
        query_id: postId(),
        sql: "select count(*) as active_count from public.customers where status='active'",
      };
  const rpc = runMcpClient();
  const listed = await rpc(1, "tools/list", {});
  if (!listed.tools.some((t) => t.name === name))
    throw Error("Missing run tool: " + name);
  const item = {
    type: "mcpToolCall",
    id: "customer-tool",
    tool: name,
    server: "work_system",
    arguments: args,
  };
  notify("item/started", { turnId: "turn", item });
  const result = await rpc(2, "tools/call", { name, arguments: args });
  notify("item/completed", {
    turnId: "turn",
    item: { ...item, status: result.isError ? "failed" : "completed", result },
  });
  const value = JSON.parse(result.content[0].text);
  return result.isError
    ? value.error.code + ": " + value.error.message
    : String(value.rows[0][0]) + " active customers.";
}
