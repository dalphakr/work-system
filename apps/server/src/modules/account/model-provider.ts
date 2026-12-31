import { lookup } from "node:dns";
import { isIP } from "node:net";
import { modelCatalogItem } from "@work-system/protocol/ai-model";
import { Agent } from "undici";
import { z } from "zod";
import { metadataAddress, metadataDenied } from "../../metadata-address.ts";
import { CommandError } from "../../registry.js";
import { decrypt, encrypt as seal } from "../../sealed-value.ts";

import { ProviderFailure, providerReset } from "./model-health.ts";
import { readModelStream } from "./model-stream.ts";

export function encrypt(value: string, secret: string) {
  return seal(value, secret, "model-credentials");
}

// Check resolved names inside the connector, so a name cannot point there.
const dispatcher = new Agent({
  connect: {
    lookup(host, options, done) {
      lookup(host, { ...options, all: true }, (error, answers) => {
        if (error || answers.some((row) => metadataAddress(row.address)))
          return done(error ?? metadataDenied(), "", 0);
        if (options.all) return done(null, answers);
        const first = answers[0];
        if (!first) return done(metadataDenied(), "", 0);
        done(null, first.address, first.family);
      });
    },
  },
});
export const storedCredential = z.object({
  baseUrl: z.string(),
  apiKey: z.string().default(""),
});
export type Credentials = z.infer<typeof storedCredential>;
export function readCredentials(
  row: { baseUrl: string; secret: string },
  secret: string,
): Credentials {
  const clear = decrypt(row.secret, secret, "model-credentials");
  return row.baseUrl
    ? { baseUrl: row.baseUrl, apiKey: clear }
    : storedCredential.parse(JSON.parse(clear));
}
export function endpoint(provider: string, method: string, custom?: string) {
  if (
    method === "subscription" ||
    provider === "chatgpt" ||
    provider === "claude"
  )
    throw new CommandError(
      "workspace_subscription_pending",
      "Workspace subscription connections are pending.",
      409,
    );
  if (provider === "anthropic") return "https://api.anthropic.com/v1";
  if (provider === "openai" || provider === "chatgpt")
    return "https://api.openai.com/v1";
  const value =
    custom ??
    (provider === "ollama"
      ? "http://localhost:11434/v1"
      : provider === "lmstudio"
        ? "http://localhost:1234/v1"
        : null);
  if (!value)
    throw new CommandError("invalid_input", "Enter the provider base URL.");
  return value.replace(/\/+$/, "");
}
function headers(provider: string, credential: Credentials) {
  const key = credential.apiKey;
  return {
    "content-type": "application/json",
    ...(provider === "anthropic"
      ? { "x-api-key": key, "anthropic-version": "2023-06-01" }
      : key
        ? { authorization: `Bearer ${key}` }
        : {}),
  };
}
async function request(
  url: string,
  init: RequestInit,
  connectTest?: Credentials,
  timeoutMs = 30_000,
) {
  const host = new URL(url).hostname.replace(/^\[|\]$/g, "");
  if (isIP(host) && metadataAddress(host)) throw metadataDenied();
  let response: Response;
  const options = {
    ...init,
    dispatcher,
    signal: init.signal
      ? AbortSignal.any([init.signal, AbortSignal.timeout(timeoutMs)])
      : AbortSignal.timeout(timeoutMs),
    redirect: "error" as const,
  };
  try {
    response = await fetch(url, options);
  } catch (error) {
    init.signal?.throwIfAborted();
    if (error instanceof Error && error.cause instanceof CommandError)
      throw error.cause;
    throw new ProviderFailure(
      "unreachable",
      "The model provider could not be reached.",
    );
  }
  if (!response.ok) {
    const payload: unknown = connectTest
      ? await response.json().catch(() => null)
      : null;
    if (!connectTest) await response.body?.cancel();
    const detail = z
      .object({ error: z.object({ message: z.string() }) })
      .safeParse(payload)
      .data?.error.message.trim();
    const secret = connectTest?.apiKey;
    const message =
      (secret ? detail?.replaceAll(secret, "[redacted]") : detail)?.slice(
        0,
        400,
      ) || `The model provider returned HTTP ${response.status}.`;
    if (response.status === 401 || response.status === 403)
      throw new ProviderFailure("credentials_rejected", message);
    if (response.status === 429)
      throw new ProviderFailure(
        "usage_limit",
        message,
        providerReset(response.headers),
      );
    if (response.status >= 500)
      throw new ProviderFailure("unreachable", message);
    throw new CommandError("model_unavailable", message, 502);
  }
  return response;
}
export async function providerCatalog(provider: string, c: Credentials) {
  const catalog = new Map<string, z.output<typeof modelCatalogItem>>(),
    cursors = new Set<string>();
  let after: string | undefined;
  do {
    const url = new URL(`${c.baseUrl}/models`);
    if (after) url.searchParams.set("after_id", after);
    const response = await request(url.href, { headers: headers(provider, c) });
    const result = z
      .object({
        data: z.array(
          z.object({
            id: z.string().min(1),
            display_name: z.string().optional(),
            efforts: modelCatalogItem.shape.efforts,
          }),
        ),
        has_more: z.boolean().optional(),
        last_id: z.string().nullish(),
      })
      .safeParse(await response.json().catch(() => null));
    if (!result.success)
      throw new CommandError(
        "model_unavailable",
        "The provider returned an invalid model catalog.",
        502,
      );
    for (const model of result.data.data)
      catalog.set(model.id, {
        id: model.id,
        displayName: model.display_name || model.id,
        efforts: model.efforts,
      });
    after =
      provider === "anthropic" && result.data.has_more
        ? (result.data.last_id ?? undefined)
        : undefined;
    if (after && cursors.has(after))
      throw new CommandError(
        "model_unavailable",
        "The provider returned a repeated catalog cursor.",
        502,
      );
    if (after) cursors.add(after);
  } while (after);
  return [...catalog.values()];
}
export async function discover(provider: string, c: Credentials) {
  return new Set((await providerCatalog(provider, c)).map((m) => m.id));
}
const textBlocks = z.object({
  stop_reason: z.enum(["end_turn", "stop_sequence"]).nullish(),
  content: z.array(z.object({ type: z.literal("text"), text: z.string() })),
});
const textChoice = z.object({
  choices: z.tuple([
    z.object({
      finish_reason: z.literal("stop").nullish(),
      message: z.object({
        role: z.literal("assistant").optional(),
        content: z.string(),
        refusal: z.null().optional(),
        tool_calls: z.array(z.never()).length(0).nullish(),
        function_call: z.null().optional(),
      }),
    }),
  ]),
});

const tokenCount = z.int().nonnegative().max(2_147_483_647).nullish();
const measured = z.object({
  usage: z
    .object({
      input_tokens: tokenCount,
      output_tokens: tokenCount,
      prompt_tokens: tokenCount,
      completion_tokens: tokenCount,
    })
    .nullish(),
});

async function readTranscriptReply(response: Response, anthropic: boolean) {
  const reader = response.body?.getReader();
  try {
    if (!reader) throw new Error();
    const decoder = new TextDecoder("utf-8", { fatal: true });
    let size = 0;
    let data = "";
    for (;;) {
      const part = await reader.read();
      if (part.done) break;
      size += part.value.byteLength;
      if (size > 256 * 1024) throw new Error();
      data += decoder.decode(part.value, { stream: true });
    }
    const json: unknown = JSON.parse(data + decoder.decode());
    const { usage } = measured.parse(json);
    // A truncated or tool-bearing response can still have measured usage.
    // Account for it without returning that content to the recording device.
    const text = anthropic
      ? textBlocks
          .safeParse(json)
          .data?.content.map((part) => part.text)
          .join("")
      : textChoice.safeParse(json).data?.choices[0].message.content;
    return {
      text: text ?? "",
      inputTokens:
        (anthropic ? usage?.input_tokens : usage?.prompt_tokens) ?? null,
      outputTokens:
        (anthropic ? usage?.output_tokens : usage?.completion_tokens) ?? null,
    };
  } catch {
    throw new CommandError(
      "model_unavailable",
      "The model did not return a usable reply.",
      502,
    );
  } finally {
    await reader?.cancel().catch(() => {});
  }
}
const count = z.number().int().nonnegative().optional();
export async function complete(
  provider: string,
  c: Credentials,
  model: string,
  prompt: string,
  signal?: AbortSignal,
  onText?: (text: string) => Promise<void>,
  connectTest = false,
  task?: "transcription",
) {
  const anthropic = provider === "anthropic";
  const budget = connectTest
    ? 64
    : anthropic || task === "transcription"
      ? 2048
      : undefined;
  const response = await request(
    c.baseUrl + (anthropic ? "/messages" : "/chat/completions"),
    {
      method: "POST",
      signal,
      headers: headers(provider, c),
      body: JSON.stringify({
        model,
        messages: [{ role: "user", content: prompt }],
        ...(budget &&
          (provider === "openai"
            ? { max_completion_tokens: budget }
            : { max_tokens: budget })),
        ...(onText ? { stream: true } : {}),
        ...(onText && provider === "openai"
          ? { stream_options: { include_usage: true } }
          : {}),
      }),
    },
    connectTest ? c : undefined,
    task === "transcription" ? 90_000 : undefined,
  );
  if (onText) return readModelStream(response, anthropic, onText);
  if (task === "transcription") return readTranscriptReply(response, anthropic);
  const json: unknown = await response.json();
  let text: string | undefined,
    inputTokens: number | undefined,
    outputTokens: number | undefined;
  if (anthropic) {
    const result = z
      .object({
        content: z.array(
          z.object({ type: z.string(), text: z.string().optional() }),
        ),
        usage: z
          .object({ input_tokens: count, output_tokens: count })
          .optional(),
      })
      .parse(json);
    text = result.content
      .filter((b) => b.type === "text")
      .map((b) => b.text)
      .join("");
    inputTokens = result.usage?.input_tokens;
    outputTokens = result.usage?.output_tokens;
  } else {
    const result = z
      .object({
        choices: z.array(
          z.object({ message: z.object({ content: z.string() }) }),
        ),
        usage: z
          .object({ prompt_tokens: count, completion_tokens: count })
          .optional(),
      })
      .parse(json);
    text = result.choices[0]?.message.content;
    inputTokens = result.usage?.prompt_tokens;
    outputTokens = result.usage?.completion_tokens;
  }
  if (!text)
    throw new CommandError(
      "model_unavailable",
      "The model returned no text.",
      502,
    );
  return {
    text,
    inputTokens: inputTokens ?? null,
    outputTokens: outputTokens ?? null,
  };
}
