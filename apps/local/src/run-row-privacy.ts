import type { DatabaseSync } from "node:sqlite";
import {
  isRowToolName,
  isWorkspaceRowTool,
  toolDecision,
} from "@work-system/protocol/run-row-tools";
import { isTrackedTool } from "@work-system/protocol/tracked-tools";
import { z } from "zod";
import type { Fields, RpcId } from "./codex.ts";

const fields = z.record(z.string(), z.unknown());
type Envelope = {
  method: string;
  kind?: string;
  seq?: number;
  nativeThreadId: string | null;
  nativeTurnId: string | null;
  nativeRequestId?: RpcId | null;
  itemId: string | null;
  parentItemId?: string;
  payload: Fields;
};

// A response is usually identified only by its RPC id. A persisted flight
// carries the Work System request key instead. Look up only the tool name.
export function trackedResponse(
  db: DatabaseSync,
  run: string,
  registered: ReadonlySet<string>,
  lookup: { key: string } | { event: Envelope },
) {
  const byKey = "key" in lookup;
  const event = byKey ? undefined : lookup.event;
  if (!byKey && event?.nativeRequestId == null) return false;
  const match = byKey
    ? "json_extract(data,'$.payload.key')=?"
    : "json_extract(data,'$.nativeRequestId')=? AND json_extract(data,'$.nativeThreadId') IS ?";
  const args = byKey
    ? [lookup.key]
    : [event?.nativeRequestId ?? null, event?.nativeThreadId ?? null];
  const prior = db
    .prepare(`SELECT coalesce(json_extract(data,'$.payload.params.tool'),json_extract(data,'$.payload.params.name')) AS tool,
    coalesce(json_extract(data,'$.payload.params.server'),json_extract(data,'$.payload.params.serverName')) AS server
    FROM run_events
    WHERE run_id=? AND seq<? AND json_extract(data,'$.kind')='request' AND ${match}
    ORDER BY seq DESC LIMIT 1`)
    .get(run, event?.seq ?? Number.MAX_SAFE_INTEGER, ...args);
  return isTrackedTool(prior?.tool, prior?.server, registered);
}

// Both the raw page API and the server projection use this filter, including
// when a retained page begins with a progress message from an earlier call.
export function rowLogPayload(
  db: DatabaseSync,
  run: string,
  event: Envelope,
  registered: ReadonlySet<string>,
): Fields {
  const p = event.payload;
  const params = fields.safeParse(p.params).data;
  if (
    params &&
    isTrackedTool(
      params.tool ?? params.name,
      params.server ?? params.serverName,
      registered,
    )
  ) {
    return {
      key: p.key,
      kind: p.kind,
      blocking: p.blocking,
      params: { tool: params.tool ?? params.name },
      choices: Array.isArray(p.choices) ? p.choices.map(toolDecision) : [],
    };
  }
  if (
    event.method === "claude/canUseTool" &&
    params &&
    isWorkspaceRowTool(params.tool)
  ) {
    return { ...p, params: { tool: params.tool, serverName: "Claude Code" } };
  }
  if (
    event.kind === "response" &&
    trackedResponse(db, run, registered, { event })
  ) {
    const result = fields.safeParse(p.result).data;
    return {
      key: p.key,
      responseId: p.responseId,
      result: { decision: toolDecision(result?.decision ?? result?.action) },
    };
  }
  const item = fields.safeParse(p.item).data;
  let tool = item?.tool ?? item?.name ?? p.tool;
  let server = item?.server ?? p.server;
  let type = item?.type;
  if (
    event.itemId &&
    (event.method === "item/mcpToolCall/progress" ||
      ((!type ||
        type === "mcpToolCall" ||
        type === "dynamicToolCall" ||
        type === "functionCallOutput") &&
        (event.method === "item/completed" ||
          event.method === "error" ||
          /^item\/(?:mcpToolCall|dynamicToolCall|functionCallOutput)\//.test(
            event.method,
          )) &&
        (!tool || (type !== "dynamicToolCall" && !server))))
  ) {
    // Page reads may start after the identifying event. Match only an earlier
    // start in this native item lifetime, including when IDs recur in later turns.
    const prior = db
      .prepare(`SELECT coalesce(json_extract(data,'$.payload.item.tool'),
        json_extract(data,'$.payload.item.name'),json_extract(data,'$.payload.tool')) AS tool,
        json_extract(data,'$.payload.item.server') AS server,
        json_extract(data,'$.payload.item.type') AS type
      FROM run_events WHERE run_id=? AND json_extract(data,'$.itemId')=?
        AND json_extract(data,'$.nativeThreadId') IS ?
        AND json_extract(data,'$.parentItemId') IS ?
        AND (? IS NULL OR json_extract(data,'$.nativeTurnId') IS ?)
        AND seq<? AND json_extract(data,'$.method')='item/started'
      ORDER BY seq DESC LIMIT 1`)
      .get(
        run,
        event.itemId,
        event.nativeThreadId,
        event.parentItemId ?? null,
        event.nativeTurnId,
        event.nativeTurnId,
        event.seq ?? Number.MAX_SAFE_INTEGER,
      );
    tool ??= prior?.tool;
    server ??= prior?.server;
    type ??= prior?.type;
  }
  if (
    !isTrackedTool(tool, server, registered) &&
    !(type === "dynamicToolCall" && isWorkspaceRowTool(tool)) &&
    !(type === "mcpToolCall" && server === "work_system" && isRowToolName(tool))
  )
    return p;
  const failed =
    item?.error || p.error || fields.safeParse(item?.result).data?.isError;
  return {
    ...(typeof p.threadId === "string" && { threadId: p.threadId }),
    ...(typeof p.turnId === "string" && { turnId: p.turnId }),
    ...(event.itemId && { itemId: event.itemId }),
    item: {
      id: event.itemId,
      type: type ?? "mcpToolCall",
      tool,
      server,
      status: item?.status ?? (failed ? "failed" : undefined),
    },
  };
}
