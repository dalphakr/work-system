import type { DatabaseSync } from "node:sqlite";
import {
  isRowToolName,
  isWorkspaceRowTool,
} from "@work-system/protocol/run-row-tools";
import { z } from "zod";
import type { Fields } from "./codex.ts";

const fields = z.record(z.string(), z.unknown());
type Envelope = {
  method: string;
  seq?: number;
  nativeThreadId: string | null;
  nativeTurnId: string | null;
  itemId: string | null;
  payload: Fields;
};

// Both the raw page API and the server projection use this filter, including
// when a retained page begins with a progress message from an earlier call.
export function rowLogPayload(
  db: DatabaseSync,
  run: string,
  event: Envelope,
): Fields {
  const p = event.payload;
  const params = fields.safeParse(p.params).data;
  if (
    event.method === "claude/canUseTool" &&
    params &&
    isWorkspaceRowTool(params.tool)
  ) {
    return { ...p, params: { tool: params.tool, serverName: "Claude Code" } };
  }
  const item = fields.safeParse(p.item).data;
  let tool = item?.tool;
  let server = item?.server;
  let type = item?.type;
  if (
    event.itemId &&
    (event.method === "item/mcpToolCall/progress" ||
      (event.method === "item/completed" &&
        (!type || type === "mcpToolCall" || type === "dynamicToolCall") &&
        (!tool || (type !== "dynamicToolCall" && !server))))
  ) {
    // Page reads may start after the identifying event. Match only an earlier
    // start in this native item lifetime, including when IDs recur in later turns.
    const prior = db
      .prepare(`SELECT json_extract(data,'$.payload.item.tool') AS tool,
        json_extract(data,'$.payload.item.server') AS server,
        json_extract(data,'$.payload.item.type') AS type
      FROM run_events WHERE run_id=? AND json_extract(data,'$.itemId')=?
        AND json_extract(data,'$.nativeThreadId') IS ?
        AND (? IS NULL OR json_extract(data,'$.nativeTurnId') IS ?)
        AND seq<? AND json_extract(data,'$.method')='item/started'
      ORDER BY seq DESC LIMIT 1`)
      .get(
        run,
        event.itemId,
        event.nativeThreadId,
        event.nativeTurnId,
        event.nativeTurnId,
        event.seq ?? Number.MAX_SAFE_INTEGER,
      );
    tool ??= prior?.tool;
    server ??= prior?.server;
    type ??= prior?.type;
  }
  if (
    !(type === "dynamicToolCall" && isWorkspaceRowTool(tool)) &&
    !(type === "mcpToolCall" && server === "work_system" && isRowToolName(tool))
  )
    return p;
  return {
    ...(typeof p.threadId === "string" && { threadId: p.threadId }),
    ...(typeof p.turnId === "string" && { turnId: p.turnId }),
    ...(event.itemId && { itemId: event.itemId }),
    ...((item || event.method === "item/completed") && {
      item: {
        id: event.itemId,
        type,
        tool,
        server,
        status: item?.status ?? (item?.error ? "failed" : undefined),
      },
    }),
  };
}
