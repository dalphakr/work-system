import type { AgentMessage, AgentTool } from "@earendil-works/pi-agent-core";
import { type Tool, Type } from "@earendil-works/pi-ai";
import { LocalError } from "../http.ts";
import { rankTools } from "./tool-ranking.ts";

// These budgets apply only to additional schemas, both initially and after
// discovery. Built-ins, including the hosted search, have their own slots.
const maxExtraTools = 8;
const maxExtraBytes = 8 * 1024;

export function providerToolLimit(provider: string): number | undefined {
  return provider === "openai" ? 128 : undefined;
}

// Chat Completions wraps the function in one more object than Responses.
// Count that larger shape, including UTF-8, escaped strings and a separator.
function schemaBytes({ name, description, parameters }: Tool) {
  return (
    Buffer.byteLength(
      JSON.stringify({
        type: "function",
        function: { name, description, parameters, strict: false },
      }),
    ) + 1
  );
}

function isOverflow(error: unknown) {
  return error instanceof LocalError && error.code === "context_too_large";
}

/** Apply the same input budget even when a provider has no known hard cap. */
export function discoverTools(
  extra: readonly AgentTool[],
  provider: string,
  fixed: number,
  checkInline?: () => void,
) {
  const slots = (providerToolLimit(provider) ?? Infinity) - fixed;
  if (!extra.length) return;
  if (
    extra.length <= Math.min(maxExtraTools, slots) &&
    extra.reduce((sum, tool) => sum + schemaBytes(tool), 0) <= maxExtraBytes
  ) {
    try {
      checkInline?.();
      return;
    } catch (error) {
      if (!isOverflow(error)) throw error;
    }
  }
  // Reserve one function slot for P-319 search itself.
  return toolSearch(extra, Math.min(maxExtraTools, slots - 1));
}

const searchInput = Type.Object({
  query: Type.String({
    minLength: 1,
    maxLength: 500,
    description:
      "Exact tool name, keywords (e.g. 'create issue'), or * to browse.",
  }),
  limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 20 })),
  offset: Type.Optional(Type.Integer({ minimum: 0 })),
});

function result(text: string) {
  return { content: [{ type: "text" as const, text }], details: undefined };
}

/** Search only the current run's authorized tools. Pi keeps the original
 * definitions and executors for validation, approval and execution. */
export function toolSearch(deferred: readonly AgentTool[], capacity: number) {
  if (!Number.isSafeInteger(capacity) || capacity < 1)
    throw new RangeError("Tool search needs at least one result slot.");
  const deferredNames = new Set(deferred.map((tool) => tool.name));
  // Refresh recency without moving already visible schemas in the prompt.
  let recent: Tool[] = [];
  let order: string[] = [];
  const tool: AgentTool<typeof searchInput, undefined> = {
    name: "tool_search",
    label: "Tool search",
    description:
      "Find and load Work System workspace and user MCP tools (mcp__server__tool) for the next step. Search again if a needed tool is no longer loaded.",
    parameters: searchInput,
    execute: async (_id, { query, limit = 4, offset = 0 }) => {
      const matches = rankTools(deferred, query.trim());
      const first = matches[offset];
      if (!first)
        return result("No matches. Try another query or browse with *.");
      const more = (next: number) =>
        next < matches.length ? `\nMore matches with offset ${next}.` : "";
      const page: Tool[] = [];
      let bytes = 0;
      for (const { candidate, score } of matches.slice(
        offset,
        offset + Math.min(limit, capacity),
      )) {
        // Leave weak matches (e.g. only the verb) for a subsequent page.
        if (score * 3 <= first.score * 2) break;
        const cost = schemaBytes(candidate);
        if (page.length && bytes + cost > maxExtraBytes) break;
        // Never let a broad query accidentally load a huge schema. An exact
        // request can still use it alone if the model has room for it.
        if (cost > maxExtraBytes && query.trim() !== candidate.name)
          return result(
            `Large schema. Search for ${candidate.name} by exact name to load it alone.` +
              more(offset + 1),
          );
        bytes += cost;
        page.push(candidate);
      }
      // Keep the newest previous discoveries that still fit alongside this page.
      const keep = new Set(page);
      for (const previous of recent) {
        if (keep.has(previous)) continue;
        if (keep.size === capacity) break;
        const cost = schemaBytes(previous);
        if (bytes + cost > maxExtraBytes) break;
        bytes += cost;
        keep.add(previous);
      }
      recent = [...keep];
      const names = new Set(recent.map((item) => item.name));
      order = [
        ...new Set([...order.filter((name) => names.has(name)), ...names]),
      ];
      // The context planner can still reduce this page after steering or
      // parallel tool results arrive. Keep the exact names for a retry.
      return result(
        `Matches: ${page.map((item) => item.name).join(", ")}` +
          more(offset + page.length),
      );
    },
  };
  const offered = (tools: Tool[]) =>
    tools
      .filter(({ name }) => !deferredNames.has(name) || order.includes(name))
      .sort((a, b) => order.indexOf(a.name) - order.indexOf(b.name));
  function evict() {
    const removed = recent.pop();
    if (!removed) return;
    order = order.filter((name) => name !== removed.name);
    return removed.name;
  }

  // Fit the actual continuation, after one-shot images have been removed.
  // Only local, side-effect-free planning can be retried. Neither protected
  // reads nor model calls, approvals or compaction run inside this loop.
  function fit<T>(
    live: AgentMessage[],
    plan: (messages: AgentMessage[], margin: number) => T,
  ): T {
    let batch = live;
    for (;;) {
      try {
        // The fixed allowance is for request and function wrappers.
        // The live planner counts only the messages it actually retains.
        return plan(batch, recent.length ? 512 : 0);
      } catch (error) {
        if (!isOverflow(error) || !evict()) throw error;
        const last = live.findLastIndex((m) => m.role === "assistant");
        batch = live.map((m, index) => {
          if (
            index <= last ||
            m.role !== "toolResult" ||
            m.toolName !== tool.name
          )
            return m;
          const part = m.content[0];
          if (part?.type !== "text" || !part.text.startsWith("Matches: "))
            return m;
          const text =
            part.text +
            (recent.length
              ? "\nSome schemas cannot fit together. Try one exact name."
              : "\nThe matching schemas cannot fit in this context. Try another tool.");
          return { ...m, content: [{ type: "text", text }] };
        });
      }
    }
  }
  return { tool, offered, fit, evict };
}
