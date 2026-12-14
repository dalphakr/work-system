import { randomUUID } from "node:crypto";
import type { AgentTool } from "@earendil-works/pi-agent-core";
import {
  type ImageContent,
  type TextContent,
  Type,
} from "@earendil-works/pi-ai";
import { z } from "zod";
import type { Mcp } from "./codex.ts";
import type { PiToolContext } from "./pi/context.ts";

const content = z.array(z.looseObject({ type: z.string() }));
const listed = z.looseObject({
  tools: z.array(
    z.looseObject({
      name: z.string(),
      description: z.string().optional(),
      title: z.string().optional(),
      annotations: z
        .looseObject({ readOnlyHint: z.unknown().optional() })
        .optional(),
      inputSchema: z.record(z.string(), z.unknown()),
    }),
  ),
  nextCursor: z.string().optional(),
});
const called = z.looseObject({
  content: content.default([]),
  structuredContent: z.unknown().optional(),
  isError: z.boolean().optional(),
});
const reply = z.looseObject({
  result: z.unknown().optional(),
  error: z.looseObject({ message: z.string() }).optional(),
});
// Model providers accept function names of letters, digits, _ and -.
const toolName = /^[\w-]{1,64}$/;
// The JSON Schema keywords model providers accept in a tool's parameters,
// as Codex sends MCP tools. OpenAI rejects a schema with an empty prefixItems
// (Zod's z.tuple([])) or a pattern its regex engine does not read, such as
// \p{Extended_Pictographic}, and one such tool fails every turn. The server
// still checks each call's full input.
const valueKeywords = new Set([
  "type",
  "description",
  "required",
  "enum",
  "const",
  "default",
  "nullable",
  "minimum",
  "maximum",
  "exclusiveMinimum",
  "exclusiveMaximum",
  "minLength",
  "maxLength",
  "minItems",
  "maxItems",
  "$ref",
]);
const schemaKeywords = new Set(["items", "additionalProperties"]);
const schemaListKeywords = new Set(["anyOf", "oneOf", "allOf"]);
const schemaMapKeywords = new Set(["properties", "$defs", "definitions"]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** The tool's input schema with only the keywords model providers accept. */
export function providerSchema(
  schema: Record<string, unknown>,
): Record<string, unknown> {
  const inner = (value: unknown) =>
    isRecord(value) ? providerSchema(value) : value;
  const kept: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(schema)) {
    if (valueKeywords.has(key)) {
      if (!(key === "enum" && Array.isArray(value) && !value.length))
        kept[key] = value;
    } else if (schemaKeywords.has(key)) {
      // items: false comes with maxItems: 0, which keeps its meaning.
      if (!(key === "items" && typeof value === "boolean"))
        kept[key] = inner(value);
    } else if (schemaListKeywords.has(key)) {
      if (Array.isArray(value) && value.length) kept[key] = value.map(inner);
    } else if (schemaMapKeywords.has(key) && isRecord(value)) {
      kept[key] = Object.fromEntries(
        Object.entries(value).map(([name, property]) => [
          name,
          inner(property),
        ]),
      );
    }
  }
  return kept;
}

/**
 * Calls the run's Work System MCP bridge (run-mcp.ts) the way Codex and Claude
 * Code do, so the same approvals, run credential and offline answers apply.
 */
function client(mcp: Mcp) {
  return async (
    method: string,
    params: unknown,
    signal?: AbortSignal,
    id: string = randomUUID(),
  ) => {
    const response = await fetch(mcp.url, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${mcp.token}`,
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id, method, params }),
      signal,
    });
    const text = await response.text();
    // A streamed answer carries the JSON-RPC reply in its last data line.
    const body = response.headers.get("content-type")?.includes("event-stream")
      ? text
          .split("\n")
          .filter((line) => line.startsWith("data:"))
          .at(-1)
          ?.slice(5)
      : text;
    const parsed = reply.parse(JSON.parse(body ?? "null"));
    if (parsed.error) throw new Error(parsed.error.message);
    return parsed.result;
  };
}

/** An MCP tool result's content as the model reads it. */
export function modelContent(items: z.infer<typeof content>) {
  return items.map((item): TextContent | ImageContent => {
    const image = z
      .object({
        type: z.literal("image"),
        data: z.string(),
        mimeType: z.string(),
      })
      .safeParse(item);
    if (image.success) return image.data;
    const text = z
      .object({ type: z.literal("text"), text: z.string() })
      .safeParse(item);
    return {
      type: "text",
      text: text.success ? text.data.text : JSON.stringify(item),
    };
  });
}

/**
 * The Work System MCP tools for a Work System harness run (04 9-7), recorded
 * as Codex mcpToolCall items so the work log shows them alike (04 3-6).
 * Without the tool list the run continues without them, as a Codex run does
 * when its MCP server fails to start.
 */
export async function workSystemTools(
  mcp: Mcp,
  o: {
    /** Names the harness already defines for this run. */
    reserved: string[];
    /** Items the work log leaves out, such as a dev plugin's calls. */
    hidden: (params: Record<string, unknown>) => boolean;
    signal: AbortSignal;
  },
): Promise<(ctx: PiToolContext) => AgentTool[]> {
  const rpc = client(mcp);
  const tools: z.infer<typeof listed>["tools"] = [];
  try {
    let cursor: string | undefined;
    do {
      const page = listed.parse(
        await rpc("tools/list", cursor ? { cursor } : {}, o.signal),
      );
      tools.push(...page.tools);
      cursor = page.nextCursor;
    } while (cursor);
  } catch {
    o.signal.throwIfAborted();
    return () => [];
  }
  const offered = tools.filter(
    (t, i) =>
      toolName.test(t.name) &&
      !o.reserved.includes(t.name) &&
      tools.findIndex((other) => other.name === t.name) === i,
  );
  return (ctx) => {
    const allowed = ctx.planMode
      ? offered.filter((tool) => tool.annotations?.readOnlyHint === true)
      : offered;
    return allowed.map(
      (tool): AgentTool => ({
        name: tool.name,
        label: tool.title ?? tool.name,
        description: tool.description ?? tool.name,
        parameters: Type.Unsafe<Record<string, unknown>>(
          providerSchema(tool.inputSchema),
        ),
        execute: async (callId, args, signal) => {
          const item = {
            id: callId,
            type: "mcpToolCall",
            server: "work_system",
            tool: tool.name,
            arguments: args,
          };
          const record = !o.hidden({ item });
          const started = Date.now();
          if (record)
            ctx.record.started({
              ...item,
              status: "inProgress",
              result: null,
              error: null,
            });
          const stop = AbortSignal.any([
            ctx.signal,
            ...(signal ? [signal] : []),
          ]);
          let answer: z.infer<typeof called>;
          const requestId = randomUUID();
          // A stopped run withdraws a call that waits for approval (04 5-3).
          const cancel = () =>
            void fetch(mcp.url, {
              method: "POST",
              headers: {
                Authorization: `Bearer ${mcp.token}`,
                "Content-Type": "application/json",
              },
              body: JSON.stringify({
                jsonrpc: "2.0",
                method: "notifications/cancelled",
                params: { requestId },
              }),
            }).catch(() => {});
          stop.addEventListener("abort", cancel, { once: true });
          try {
            answer = called.parse(
              await rpc(
                "tools/call",
                { name: tool.name, arguments: args },
                stop,
                requestId,
              ),
            );
          } catch (error) {
            const message =
              error instanceof Error
                ? error.message
                : "This tool is unavailable.";
            if (record)
              ctx.record.completed({
                ...item,
                status: "failed",
                result: null,
                error: { message },
                durationMs: Date.now() - started,
              });
            throw error;
          } finally {
            stop.removeEventListener("abort", cancel);
          }
          const text = answer.content
            .flatMap((c) =>
              c.type === "text" && typeof c.text === "string" ? [c.text] : [],
            )
            .join("\n");
          if (record)
            ctx.record.completed({
              ...item,
              status: answer.isError ? "failed" : "completed",
              result: answer.isError
                ? null
                : {
                    content: answer.content,
                    structuredContent: answer.structuredContent ?? null,
                  },
              error: answer.isError ? { message: text } : null,
              durationMs: Date.now() - started,
            });
          if (answer.isError) throw new Error(text || "The tool call failed.");
          return {
            content: modelContent(answer.content),
            details: undefined,
          };
        },
      }),
    );
  };
}
