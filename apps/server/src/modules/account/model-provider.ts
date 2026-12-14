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
) {
  const host = new URL(url).hostname.replace(/^\[|\]$/g, "");
  if (isIP(host) && metadataAddress(host)) throw metadataDenied();
  let response: Response;
  const options = {
    ...init,
    dispatcher,
    signal: init.signal
      ? AbortSignal.any([init.signal, AbortSignal.timeout(30000)])
      : AbortSignal.timeout(30000),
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
const count = z.number().int().nonnegative().optional();
export async function complete(
  provider: string,
  c: Credentials,
  model: string,
  prompt: string,
  signal?: AbortSignal,
  onText?: (text: string) => Promise<void>,
  connectTest = false,
) {
  const anthropic = provider === "anthropic";
  const response = await request(
    c.baseUrl + (anthropic ? "/messages" : "/chat/completions"),
    {
      method: "POST",
      signal,
      headers: headers(provider, c),
      body: JSON.stringify({
        model,
        messages: [{ role: "user", content: prompt }],
        ...(anthropic
          ? { max_tokens: connectTest ? 64 : 2048 }
          : connectTest && provider === "openai"
            ? { max_completion_tokens: 64 }
            : connectTest
              ? { max_tokens: 64 }
              : {}),
        ...(onText ? { stream: true } : {}),
        ...(onText && provider === "openai"
          ? { stream_options: { include_usage: true } }
          : {}),
      }),
    },
    connectTest ? c : undefined,
  );
  if (onText) return readModelStream(response, anthropic, onText);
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
