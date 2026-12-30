import { createHmac } from "node:crypto";
import { z } from "zod";
import type { PiConnection } from "../pi-turn.ts";
import {
  inputLimit,
  limitReplayOutput,
  serializedInputTokens,
} from "./memory.ts";

type RequestScope = {
  threadId?: string;
  extraCount?: number;
  evictDiscovery?: () => string | undefined;
  webSearch?: "ask" | "full-access";
};

// Both native connections use this fixed endpoint. Never infer support from
// an OpenAI-compatible API shape, a model name or a URL substring.
function cacheKey(
  { model, apiKey, chatGPTPlan }: PiConnection,
  threadId?: string,
) {
  if (
    !threadId ||
    !apiKey ||
    model.provider !== "openai" ||
    model.baseUrl !== "https://api.openai.com/v1"
  )
    return;
  // Credential rotation starts a new scope. No prompt, path, user identity
  // or raw thread ID goes on the wire, and no lookup table survives a turn.
  return createHmac("sha256", apiKey)
    .update(
      JSON.stringify(["work-system/pi/v1", !!chatGPTPlan, model.id, threadId]),
    )
    .digest("base64url");
}

function isObject(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object";
}

function toolName(tool: unknown) {
  if (!isObject(tool)) return "";
  const fn = isObject(tool.function) ? tool.function : tool;
  return typeof fn.name === "string" ? fn.name : "";
}

// Sort only the visible extension tools, after selection. Leave the built-in
// prefix intact and never move a provider's positional cache marker.
function orderedTools(tools: unknown[], count = 0) {
  if (count < 2 || tools.some((t) => isObject(t) && "cache_control" in t))
    return tools;
  const extra = tools.slice(-count).sort((a, b) => {
    const left = toolName(a);
    const right = toolName(b);
    return left < right ? -1 : left > right ? 1 : 0;
  });
  return [...tools.slice(0, -count), ...extra];
}

// Pi sends a new chat prompt as a block array and its replay as a string.
// Only collapse an unannotated single text block. Preserve images and metadata.
function chatMessage(message: unknown) {
  if (!isObject(message) || message.role !== "user") return message;
  const parts = message.content;
  if (!Array.isArray(parts) || parts.length !== 1) return message;
  const part: unknown = parts[0];
  return isObject(part) &&
    part.type === "text" &&
    typeof part.text === "string" &&
    Object.keys(part).length === 2
    ? { ...message, content: part.text }
    : message;
}

const request = z.looseObject({
  model: z.string(),
  tools: z.array(z.unknown()).optional(),
  messages: z.array(z.unknown()).optional(),
  input: z.array(z.unknown()).optional(),
});

export function piPayload(connection: PiConnection, scope: RequestScope) {
  const key = cacheKey(connection, scope.threadId);
  const window = connection.model.contextWindow;
  // Only the final provider shape includes all history and tool wrappers.
  // Reclaim optional schemas before dispatch, without replaying a read,
  // touching the messages, or changing the set of authorized executors.
  function fit(body: z.infer<typeof request>) {
    let tokens: number | undefined;
    if (window && scope.evictDiscovery && body.tools) {
      tokens = serializedInputTokens(body);
      while (tokens > inputLimit(window)) {
        const name = scope.evictDiscovery();
        if (!name) break;
        body.tools = body.tools.filter((tool) => toolName(tool) !== name);
        tokens = serializedInputTokens(body);
      }
    }
    return connection.chatGPTPlan
      ? body
      : limitReplayOutput(body, window, tokens);
  }
  return (raw: unknown) => {
    // Pi 0.74.2 also copies sessionId into request headers. Set only the
    // body key, and never inherit PI_CACHE_RETENTION=long from the host.
    const {
      prompt_cache_key: _key,
      prompt_cache_retention: _retention,
      ...body
    } = request.parse(raw);
    if (key) body.prompt_cache_key = key;
    if (body.messages) body.messages = body.messages.map(chatMessage);
    if (body.tools) body.tools = orderedTools(body.tools, scope.extraCount);
    if (!connection.chatGPTPlan) return fit(body);

    // Sign in with ChatGPT rejects system messages and max_output_tokens.
    // Keep Pi's single instruction at the front. Top-level instructions can
    // follow the dynamic input on newer models and miss the reusable prefix.
    const { max_output_tokens: _limit, ...plan } = body;
    const first = plan.input?.[0];
    if (plan.input && isObject(first) && first.role === "system")
      plan.input[0] = { ...first, role: "developer" };
    if (scope.webSearch)
      plan.tools = [
        {
          type: "web_search",
          external_web_access: scope.webSearch === "full-access",
        },
        ...(plan.tools ?? []),
      ];
    return fit({ ...plan, store: false, stream: true });
  };
}
