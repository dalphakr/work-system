import { randomUUID } from "node:crypto";
import { type aiModel, modelCatalogItem } from "@work-system/protocol/ai-model";
import {
  connectionTestTokens,
  reasoningConnectionCheck,
  transcriptionCompletionOptions,
} from "@work-system/protocol/transcription-provider";
import { z } from "zod";
import { Codex } from "../codex.ts";
import { reportedWindow, windowFields } from "../context-budget.ts";
import { HarnessExecutables } from "../harness-executable.ts";
import { LocalError } from "../http.ts";
import type { PiConnection } from "../pi-turn.ts";
import { hash } from "../projects.ts";
import { keychain } from "./keychain.ts";

export const deviceModelCredential = z
  .object({
    method: z.enum(["api_key", "local_llm"]),
    provider: z.enum([
      "openai",
      "anthropic",
      "compatible",
      "ollama",
      "lmstudio",
    ]),
    baseUrl: z.string().max(2048).optional(),
    apiKey: z.string().max(8192).optional(),
  })
  .strict();
export type Credential = z.infer<typeof deviceModelCredential>;
type StoredCredential = Credential & { baseUrl: string };
const connection = z.object({ connectionId: z.uuid() });
const model = z.object({ modelId: z.string().min(1).max(200) });
export function endpoint(c: Credential) {
  if (
    (c.method === "api_key") !==
    ["openai", "anthropic", "compatible"].includes(c.provider)
  )
    throw new LocalError(
      "invalid_input",
      "Choose a provider for this connection method.",
    );
  if (c.method === "api_key" && !c.apiKey?.trim())
    throw new LocalError("invalid_input", "Enter the provider API key.");
  const fixed: { [key: string]: string } = {
    openai: "https://api.openai.com/v1",
    anthropic: "https://api.anthropic.com/v1",
  };
  const base =
    fixed[c.provider] ??
    c.baseUrl ??
    (c.provider === "ollama"
      ? "http://localhost:11434/v1"
      : c.provider === "lmstudio"
        ? "http://localhost:1234/v1"
        : "");
  const address = z.url({ protocol: /^https?$/ }).parse(base);
  const url = new URL(address);
  if (url.username || url.password || url.hash || url.search)
    throw new LocalError("invalid_input", "Invalid provider address.");
  return address.replace(/\/+$/, "");
}
async function catalog(
  c: Credential,
  scope: AbortSignal,
  imageModels?: Set<string>,
  windows?: Map<string, number>,
) {
  const base = endpoint(c),
    models = new Map<string, z.infer<typeof modelCatalogItem>>(),
    seen = new Set<string>();
  let cursor: string | undefined;
  do {
    const url = new URL(`${base}/models`);
    if (c.provider === "anthropic") {
      url.searchParams.set("limit", "100");
      if (cursor) url.searchParams.set("after_id", cursor);
    }
    const headers: Record<string, string> = { Accept: "application/json" };
    if (c.apiKey) {
      if (c.provider === "anthropic") {
        headers["anthropic-version"] = "2023-06-01";
        headers["x-api-key"] = c.apiKey;
      } else headers.Authorization = `Bearer ${c.apiKey}`;
    }
    const r = await fetch(url, {
      headers,
      redirect: "error",
      signal: AbortSignal.any([scope, AbortSignal.timeout(12000)]),
    }).catch(() => {
      throw new LocalError(
        "provider_unavailable",
        "Could not reach the model provider.",
        502,
      );
    });
    if (!r.ok)
      throw new LocalError(
        "provider_error",
        `The provider rejected the catalog request (HTTP ${r.status}).`,
        502,
      );
    const page = z
      .object({
        data: z.array(
          z.object({
            id: z.string().min(1).max(256),
            display_name: z.string().max(256).optional(),
            input_modalities: z.array(z.string()).optional(),
            ...windowFields,
            efforts: modelCatalogItem.shape.efforts,
          }),
        ),
        has_more: z.boolean().optional(),
        last_id: z.string().nullish(),
      })
      .parse(await r.json());
    for (const m of page.data) {
      if (
        c.apiKey &&
        (m.id.includes(c.apiKey) || m.display_name?.includes(c.apiKey))
      )
        continue;
      models.set(m.id, {
        id: m.id,
        displayName: m.display_name || m.id,
        efforts: m.efforts?.filter(
          (effort) => !c.apiKey || !effort.includes(c.apiKey),
        ),
      });
      const size = reportedWindow(m);
      if (size) windows?.set(m.id, size);
      else windows?.delete(m.id);
      if (m.input_modalities?.includes("image")) imageModels?.add(m.id);
      else imageModels?.delete(m.id);
      if (models.size >= 500) break;
    }
    cursor =
      c.provider === "anthropic" && page.has_more
        ? (page.last_id ?? undefined)
        : undefined;
    if (cursor && seen.has(cursor))
      throw new LocalError(
        "invalid_catalog",
        "Provider repeated a catalog page.",
      );
    if (cursor) seen.add(cursor);
  } while (cursor && models.size < 500);
  if (!models.size)
    throw new LocalError(
      "empty_catalog",
      "The provider returned no available models.",
    );
  return [...models.values()];
}

// A single user message, with no agent instructions, tools or conversation history.
export function requestPersonalText(
  c: Credential,
  model: string,
  prompt: string,
  budget: number | "transcription",
  signal: AbortSignal,
) {
  const anthropic = c.provider === "anthropic";
  const base = endpoint(c);
  const url = base + (anthropic ? "/messages" : "/chat/completions");
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    ...(anthropic
      ? { "anthropic-version": "2023-06-01", "x-api-key": c.apiKey ?? "" }
      : c.apiKey
        ? { Authorization: `Bearer ${c.apiKey}` }
        : {}),
  };
  return fetch(url, {
    method: "POST",
    headers,
    redirect: "error",
    body: JSON.stringify({
      model,
      messages: [{ role: "user", content: prompt }],
      ...(budget === "transcription"
        ? transcriptionCompletionOptions(c.provider, model, base)
        : c.provider === "openai"
          ? { max_completion_tokens: budget }
          : { max_tokens: budget }),
    }),
    signal,
  });
}

async function verifyKey(
  c: Credential,
  models: readonly { id: string }[],
  scope: AbortSignal,
) {
  const anthropic = c.provider === "anthropic";
  const selected =
    models.find(
      ({ id }) =>
        /^(gpt-|claude-|o[1-9])/.test(id) &&
        !/(audio|image|realtime|transcrib|tts)/i.test(id),
    ) ?? models[0];
  if (!selected) return;
  const response = await requestPersonalText(
    c,
    selected.id,
    "Reply with OK.",
    connectionTestTokens,
    AbortSignal.any([scope, AbortSignal.timeout(12000)]),
  ).catch(() => {
    scope.throwIfAborted();
    throw new LocalError(
      "provider_unavailable",
      "Couldn't reach the model provider.",
      502,
    );
  });
  const payload: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    const detail = z
      .object({
        error: z.object({ message: z.string() }),
      })
      .safeParse(payload)
      .data?.error.message.trim();
    const message = c.apiKey
      ? detail?.replaceAll(c.apiKey, "[redacted]")
      : detail;
    throw new LocalError(
      "provider_error",
      message?.slice(0, 400) ||
        `The provider rejected the test request (HTTP ${response.status}).`,
      502,
    );
  }
  const nonempty = z.string().trim().min(1);
  const text = anthropic
    ? z
        .object({ content: z.array(z.object({ text: nonempty.optional() })) })
        .safeParse(payload)
        .data?.content.some(({ text }) => !!text)
    : z
        .object({
          choices: z.array(
            z.object({ message: z.object({ content: nonempty.nullish() }) }),
          ),
        })
        .safeParse(payload)
        .data?.choices.some(({ message }) => !!message.content);
  if (!text && !reasoningConnectionCheck(c.provider, selected.id, payload))
    throw new LocalError(
      "provider_error",
      "The provider did not return a text response.",
      502,
    );
}
type Login = {
  id: string;
  rpc: Codex;
  display: { loginId: string; verificationUrl: string; userCode: string };
  state: "pending" | "completed" | "failed" | "cancelled";
  timer: ReturnType<typeof setTimeout>;
};
type Pending = { value?: Credential; savedTo?: string; expires: number };
type ModelRow = z.output<typeof aiModel>;

export type DirectAgentModel = {
  credential: StoredCredential;
  modelIds: string[];
};
export async function toolSupport(
  c: StoredCredential,
  ids: string[],
  scope: AbortSignal,
) {
  const base = c.baseUrl.replace(/\/v1$/, "");
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    ...(c.apiKey ? { Authorization: `Bearer ${c.apiKey}` } : {}),
  };
  const signal = AbortSignal.any([scope, AbortSignal.timeout(5000)]);
  const get = async (path: string, body?: object): Promise<unknown> => {
    const r = await fetch(base + path, {
      headers,
      redirect: "error",
      signal,
      ...(body && { method: "POST", body: JSON.stringify(body) }),
    }).catch(() => null);
    return r?.ok ? r.json().catch(() => null) : null;
  };
  if (c.provider === "lmstudio") {
    const result = z
      .object({
        models: z.array(
          z.object({
            key: z.string(),
            capabilities: z
              .object({ trained_for_tool_use: z.boolean().optional() })
              .optional(),
          }),
        ),
      })
      .safeParse(await get("/api/v1/models"));
    return new Set(
      result.data?.models
        .filter((m) => m.capabilities?.trained_for_tool_use)
        .map((m) => m.key),
    );
  }
  const supported = new Set<string>();
  for (let start = 0; start < ids.length && !signal.aborted; start += 5) {
    await Promise.all(
      ids.slice(start, start + 5).map(async (id) => {
        const result = z
          .object({ capabilities: z.array(z.string()) })
          .safeParse(await get("/api/show", { model: id }));
        if (result.data?.capabilities.includes("tools")) supported.add(id);
      }),
    );
  }
  return supported;
}

export class PersonalModels {
  private dir: string;
  private scope: AbortSignal;
  private draft = new Map<string, Pending>();
  private readonly revisions = new Map<string, { pending: number }>();
  private login?: Login;
  private loginWork: Promise<unknown> = Promise.resolve();
  private readonly executables: HarnessExecutables;
  constructor(
    dir: string,
    scope: AbortSignal,
    executables = new HarnessExecutables(dir),
  ) {
    this.executables = executables;
    this.dir = dir;
    this.scope = scope;
  }
  private item(id: string) {
    return hash(JSON.stringify([this.dir, id]));
  }
  // Invalidate a credential read overlapping a save or removal, including
  // while a transcription is awaiting its recording-specific grant.
  credentialRevision(id: string) {
    const revision = this.revisions.get(id);
    if (revision?.pending)
      throw new LocalError(
        "model_changed",
        "The model connection is changing.",
        409,
      );
    return revision;
  }
  private async writeCredential(id: string, value?: Credential) {
    const current = this.revisions.get(id);
    const revision = current?.pending ? current : { pending: 0 };
    revision.pending++;
    this.revisions.set(id, revision);
    try {
      if (value) await keychain("save", this.item(id), JSON.stringify(value));
      else await keychain("remove", this.item(id));
    } finally {
      revision.pending--;
    }
  }
  private async piProvider(registrationId: string) {
    const raw = await keychain("read", this.item(registrationId));
    if (!raw)
      throw new LocalError(
        "not_connected",
        "Connect this model on this device.",
        404,
      );
    const c = deviceModelCredential.parse(JSON.parse(raw));
    if (
      c.method !== "local_llm" &&
      c.provider !== "openai" &&
      c.provider !== "compatible"
    )
      throw new LocalError(
        "unsupported_provider",
        "Choose an OpenAI, OpenAI-compatible or local LLM connection.",
        409,
      );
    const imageModels = new Set<string>();
    const windows = new Map<string, number>();
    const models = await catalog(c, this.scope, imageModels, windows);
    this.scope.throwIfAborted();
    if (c.method === "local_llm") {
      const supported = await toolSupport(
        { ...c, baseUrl: endpoint(c) },
        models.map((m) => m.id),
        this.scope,
      );
      this.scope.throwIfAborted();
      return {
        c,
        models: models.filter((m) => supported.has(m.id)),
        imageModels,
        windows,
      };
    }
    return { c, models, imageModels, windows };
  }
  async piCatalog(registrationId: string) {
    return (await this.piProvider(registrationId)).models;
  }
  async piConnection(
    registrationId: string,
    modelId: string,
  ): Promise<PiConnection> {
    const { c, models, imageModels, windows } =
      await this.piProvider(registrationId);
    const selected = models.find((m) => m.id === modelId);
    if (!selected || (!c.apiKey && c.method !== "local_llm"))
      throw new LocalError(
        "model_unavailable",
        "Choose a model available to this connection.",
        409,
      );
    // The provider's models endpoint confirms the ID but supplies no usage prices.
    return {
      // pi-ai requires a nonempty key even for a local server without authentication.
      apiKey: c.apiKey || "local-llm",
      model: {
        id: selected.id,
        name: selected.displayName,
        provider: c.provider,
        api:
          c.provider === "openai" ? "openai-responses" : "openai-completions",
        baseUrl: endpoint(c),
        reasoning: false,
        input: imageModels.has(selected.id) ? ["text", "image"] : ["text"],
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
        contextWindow: windows.get(selected.id) ?? 0,
        maxTokens: 4096,
      },
    };
  }
  async read(row: ModelRow): Promise<StoredCredential | null> {
    const stored = await keychain("read", this.item(row.id));
    this.scope.throwIfAborted();
    if (!stored) return null;
    const parsed = deviceModelCredential.parse(JSON.parse(stored));
    if (row.provider !== parsed.provider || row.method !== parsed.method)
      return null;
    if (
      row.scope === "workspace" &&
      (endpoint(parsed) !== row.baseUrl ||
        (parsed.apiKey ?? "").slice(-4) !== row.keyLast4)
    )
      return null;
    return { ...parsed, baseUrl: endpoint(parsed) };
  }
  async agentOptions(rows: readonly ModelRow[]) {
    const options = [];
    for (const row of rows) {
      const enabled = row.models.filter((model) => model.enabled);
      if (row.method === "subscription" || !enabled.length) continue;
      const credential = await this.read(row).catch(() => null);
      this.scope.throwIfAborted();
      if (!credential) continue;
      const toolModels =
        row.method === "local_llm"
          ? [
              ...(await toolSupport(
                credential,
                enabled.map(({ modelId }) => modelId),
                this.scope,
              )),
            ]
          : undefined;
      options.push({ aiModelId: row.id, toolModels });
    }
    this.scope.throwIfAborted();
    return { options };
  }
  async saveWorkspace(row: ModelRow, input: unknown) {
    this.scope.throwIfAborted();
    const value = deviceModelCredential.parse(input);
    value.baseUrl = endpoint(value);
    if (
      row.scope !== "workspace" ||
      row.provider !== value.provider ||
      row.method !== value.method ||
      row.baseUrl !== value.baseUrl ||
      row.keyLast4 !== (value.apiKey ?? "").slice(-4)
    )
      throw new LocalError(
        "model_changed",
        "Reconnect the current workspace model on this device.",
        409,
      );
    await this.writeCredential(row.id, value);
    return { ok: true };
  }
  async command(name: string, input: unknown) {
    this.scope.throwIfAborted();
    if (name.startsWith("local.codex.")) {
      const op = this.loginWork.then(() => this.loginCommand(name, input));
      this.loginWork = op.catch(() => {});
      return op;
    }
    for (const [id, d] of this.draft)
      if (d.expires < Date.now()) this.draft.delete(id);
    if (name === "local.models.connect") {
      const value = deviceModelCredential.parse(input);
      value.baseUrl = endpoint(value);
      const models = await catalog(value, this.scope);
      this.scope.throwIfAborted();
      if (value.method === "api_key")
        await verifyKey(value, models, this.scope);
      this.scope.throwIfAborted();
      const connectionId = randomUUID();
      this.draft.set(connectionId, { value, expires: Date.now() + 15 * 60000 });
      return { connectionId, models };
    }
    if (name === "local.models.cancel") {
      const { connectionId } = connection.parse(input);
      this.draft.delete(connectionId);
      return { ok: true };
    }
    const { modelId } = model.parse(input);
    if (name === "local.models.save") {
      const { connectionId } = connection.parse(input),
        d = this.draft.get(connectionId);
      if (d?.savedTo === modelId) return { ok: true };
      if (!d?.value)
        throw new LocalError(
          "connection_expired",
          "Reconnect the model provider.",
          409,
        );
      await this.writeCredential(modelId, d.value);
      d.savedTo = modelId;
      d.value = undefined;
      return { ok: true };
    }
    if (name === "local.models.remove") {
      await this.writeCredential(modelId);
      return { ok: true };
    }
    if (name === "local.models.catalog") {
      const stored = await keychain("read", this.item(modelId));
      if (!stored)
        throw new LocalError(
          "not_connected",
          "This model has no credentials on this device.",
          404,
        );
      return {
        models: await catalog(
          deviceModelCredential.parse(JSON.parse(stored)),
          this.scope,
        ),
      };
    }
    throw new LocalError("not_found", "Unknown local model command.", 404);
  }
  private async loginCommand(name: string, input: unknown) {
    this.scope.throwIfAborted();
    if (name === "local.codex.loginStart") {
      if (this.login?.state === "pending") return this.login.display;
      const binary = await this.executables.resolve("codex");
      this.scope.throwIfAborted();
      const rpc = new Codex(binary, this.dir);
      const abort = () => rpc.close();
      this.scope.addEventListener("abort", abort, { once: true });
      try {
        await rpc.initialize();
        const info = await rpc.rpc("account/read", { refreshToken: false });
        if (info.account)
          throw new LocalError(
            "already_signed_in",
            "Codex is already signed in.",
            409,
          );
        const result = z
          .object({
            loginId: z.string(),
            verificationUrl: z.url(),
            userCode: z.string(),
          })
          .parse(
            await rpc.rpc("account/login/start", { type: "chatgptDeviceCode" }),
          );
        const u = new URL(result.verificationUrl);
        if (
          u.protocol !== "https:" ||
          u.username ||
          u.password ||
          !/(^|\.)(openai\.com|chatgpt\.com)$/i.test(u.hostname)
        )
          throw new LocalError(
            "invalid_verification_url",
            "Unexpected login verification address.",
          );
        const finish = (state: Login["state"]) => {
          if (this.login?.rpc !== rpc || this.login.state !== "pending") return;
          this.login.state = state;
          clearTimeout(this.login.timer);
          this.scope.removeEventListener("abort", abort);
          rpc.close();
        };
        const timer = setTimeout(() => finish("failed"), 15 * 60000);
        timer.unref();
        this.login = {
          id: result.loginId,
          rpc,
          display: result,
          state: "pending",
          timer,
        };
        rpc.handle = (method, params) => {
          if (
            method === "account/login/completed" &&
            params.loginId === result.loginId
          )
            finish(params.success === true ? "completed" : "failed");
        };
        rpc.onExit = () => finish("failed");
        return result;
      } catch (e) {
        this.scope.removeEventListener("abort", abort);
        rpc.close();
        throw e;
      }
    }
    const { loginId } = z.object({ loginId: z.string() }).parse(input),
      l = this.login;
    if (!l || l.id !== loginId)
      throw new LocalError("not_found", "Login attempt not found.", 404);
    if (name === "local.codex.loginStatus") return { state: l.state };
    if (name === "local.codex.loginCancel") {
      if (l.state === "pending") {
        try {
          await l.rpc.rpc("account/login/cancel", { loginId });
        } finally {
          l.state = "cancelled";
          clearTimeout(l.timer);
          l.rpc.close();
        }
      }
      return { ok: true };
    }
    throw new LocalError("not_found", "Unknown login command.", 404);
  }
  close() {
    this.draft.clear();
    if (this.login) {
      clearTimeout(this.login.timer);
      this.login.rpc.close();
      this.login = undefined;
    }
  }
}
