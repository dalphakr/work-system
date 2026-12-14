import { execFile } from "node:child_process";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { link, readFile, unlink, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import { createRemoteJWKSet, jwtVerify } from "jose";
import { z } from "zod";
import { LocalError } from "../http.ts";
import type { PiConnection } from "../pi-turn.ts";
import { hash } from "../projects.ts";
import { keychain } from "./keychain.ts";

const issuer = "https://auth.openai.com";
const planScope = "chatgpt.tokens.use.direct";
const endpoints = {
  issuer,
  api: "https://api.openai.com/v1",
  keys: createRemoteJWKSet(new URL(`${issuer}/.well-known/jwks.json`)),
  open: async (url: string) => {
    await promisify(execFile)("/usr/bin/open", [url]);
  },
};
const credential = z.object({
  client: z.string(),
  subject: z.string(),
  email: z.string(),
  access: z.string().min(1),
  refresh: z.string().min(1).optional(),
  refreshAfter: z.number().optional(),
  expires: z.number(),
  scopes: z.string(),
});
type Credential = z.infer<typeof credential>;
const tokens = z.object({
  access_token: z.string().min(1),
  refresh_token: z.string().min(1).optional(),
  token_type: z.string().regex(/^Bearer$/i),
  expires_in: z.number().positive(),
  earliest_refresh_at: z
    .union([z.number(), z.iso.datetime({ offset: true })])
    .optional(),
  id_token: z.string().optional(),
  scope: z.string().optional(),
});
function refreshAfter(value: number | string | undefined) {
  return typeof value === "number"
    ? value * 1000
    : value
      ? Date.parse(value)
      : undefined;
}
const denied = () =>
  new LocalError(
    "authorization_failed",
    "ChatGPT could not verify this connection.",
    403,
  );
const nonce = () => randomBytes(32).toString("base64url");
async function hostId(dir: string) {
  const path = join(dirname(dir), "chatgpt-host-id");
  const existing = () =>
    readFile(path, "utf8").then((v) => `urn:uuid:${z.uuid().parse(v)}`);
  try {
    return await existing();
  } catch (e) {
    if (!(e instanceof Error && "code" in e && e.code === "ENOENT")) throw e;
  }
  const id = randomUUID();
  const temp = `${path}.${id}`;
  await writeFile(temp, id, { flag: "wx", mode: 0o600 });
  try {
    await link(temp, path);
  } catch (e) {
    if (!(e instanceof Error && "code" in e && e.code === "EEXIST")) throw e;
  } finally {
    await unlink(temp);
  }
  return existing();
}

// This store contains only grants issued to Work System in this registration.
export class ChatGPTPlan {
  private item: string;
  private dir: string;
  private scope: AbortSignal;
  private provider: typeof endpoints;
  private pending?: AbortController;
  private login?: Promise<void>;
  private refresh?: Promise<Credential>;
  private failure?: string;
  constructor(dir: string, scope: AbortSignal, provider = endpoints) {
    this.dir = dir;
    this.item = hash(JSON.stringify([dir, "work-system-plan"]));
    this.scope = scope;
    this.provider = provider;
  }
  private async saved() {
    const raw = await keychain(
      "read",
      this.item,
      undefined,
      "Work System ChatGPT plan",
    );
    if (!raw) return undefined;
    try {
      return credential.parse(JSON.parse(raw));
    } catch {
      throw new LocalError(
        "invalid_connection",
        "Could not read the saved ChatGPT connection.",
        409,
      );
    }
  }
  private async save(value: Credential) {
    this.scope.throwIfAborted();
    await keychain(
      "save",
      this.item,
      JSON.stringify(value),
      "Work System ChatGPT plan",
    );
  }
  cancel() {
    this.pending?.abort();
    return this.login;
  }
  private async exchange(fields: Record<string, string>, signal: AbortSignal) {
    const response = await fetch(
      `${this.provider.issuer}/api/accounts/oauth/token`,
      {
        method: "POST",
        body: new URLSearchParams({ ...fields, resource: this.provider.api }),
        redirect: "error",
        signal: AbortSignal.any([signal, AbortSignal.timeout(20000)]),
      },
    );
    if (!response.ok)
      throw new LocalError(
        "authorization_failed",
        `ChatGPT rejected the token request (HTTP ${response.status}).`,
        403,
      );
    const parsed = tokens.safeParse(await response.json().catch(() => null));
    if (!parsed.success) throw denied();
    return parsed.data;
  }
  signIn() {
    this.login ??= this.authorize().finally(() => {
      this.login = undefined;
    });
    return this.login;
  }
  private async authorize() {
    const control = new AbortController();
    this.pending = control;
    this.failure = undefined;
    const signal = AbortSignal.any([
      control.signal,
      this.scope,
      AbortSignal.timeout(300000),
    ]);
    const state = nonce(),
      verifier = nonce(),
      identityNonce = nonce();
    let resolveCallback!: (url: URL) => void;
    let rejectCallback!: (error: Error) => void;
    const received = new Promise<URL>((resolve, reject) => {
      resolveCallback = resolve;
      rejectCallback = reject;
    });
    // Install the rejection handler before any asynchronous browser operation.
    void received.catch(() => {});
    const abort = () => rejectCallback(denied());
    signal.addEventListener("abort", abort, { once: true });
    let consumed = false;
    const server = createServer((req, res) => {
      const url = URL.parse(req.url ?? "/", "http://127.0.0.1");
      if (
        req.method !== "GET" ||
        url?.pathname !== "/auth/callback" ||
        url.searchParams.get("state") !== state ||
        consumed
      ) {
        res.writeHead(400).end();
        return;
      }
      consumed = true;
      res
        .writeHead(200, {
          "Cache-Control": "no-store",
          "Referrer-Policy": "no-referrer",
          "Content-Type": "text/plain",
        })
        .end("Return to Work System.");
      resolveCallback(url);
    });
    try {
      if (this.refresh) await this.refresh;
      const prior = await this.saved();
      const host = await hostId(this.dir);
      signal.throwIfAborted();
      server.listen(0, "127.0.0.1");
      await once(server, "listening", { signal });
      const address = server.address();
      if (!address || typeof address === "string") throw denied();
      const redirect = `http://127.0.0.1:${address.port}/auth/callback`;
      const url = new URL(`${this.provider.issuer}/api/accounts/authorize`);
      url.search = new URLSearchParams({
        client_id: prior?.client ?? "dynamic_agent_client",
        ...(prior
          ? {
              login_hint: prior.email,
              ...(!prior.scopes.split(" ").includes(planScope)
                ? { prompt: "consent" }
                : {}),
            }
          : { agent_name_hint: "Work System" }),
        ext_agent_host_id: host,
        response_type: "code",
        redirect_uri: redirect,
        scope: `openid profile email offline_access resource.invoke ${planScope}`,
        resource: this.provider.api,
        state,
        nonce: identityNonce,
        code_challenge_method: "S256",
        code_challenge: createHash("sha256")
          .update(verifier)
          .digest("base64url"),
      }).toString();
      signal.throwIfAborted();
      await this.provider.open(url.href);
      const callback = (await received).searchParams;
      const client = callback.get("client_id") ?? prior?.client;
      const code = callback.get("code");
      if (
        callback.has("error") ||
        !client ||
        !/^oaiapp_[\w-]+$/.test(client) ||
        !code ||
        (prior && prior.client !== client)
      )
        throw denied();
      const reply = await this.exchange(
        {
          grant_type: "authorization_code",
          client_id: client,
          code,
          code_verifier: verifier,
          redirect_uri: redirect,
        },
        signal,
      );
      if (!reply.id_token) throw denied();
      const { payload } = await jwtVerify(reply.id_token, this.provider.keys, {
        issuer: this.provider.issuer,
        audience: client,
        algorithms: ["RS256"],
        requiredClaims: ["exp", "sub", "nonce", "email"],
      });
      if (
        payload.nonce !== identityNonce ||
        !payload.sub ||
        payload.email_verified === false ||
        !z.email().safeParse(payload.email).success ||
        typeof payload.email !== "string" ||
        (prior && prior.subject !== payload.sub)
      )
        throw denied();
      signal.throwIfAborted();
      await this.save({
        client,
        subject: payload.sub,
        email: payload.email,
        access: reply.access_token,
        refresh: reply.refresh_token,
        refreshAfter: refreshAfter(reply.earliest_refresh_at),
        expires: Date.now() + reply.expires_in * 1000,
        scopes: reply.scope ?? "",
      });
    } catch (e) {
      if (!control.signal.aborted)
        this.failure =
          e instanceof LocalError
            ? e.message
            : "ChatGPT sign-in could not be completed.";
    } finally {
      signal.removeEventListener("abort", abort);
      server.closeAllConnections();
      server.close();
      this.pending = undefined;
    }
  }
  private async active(c: Credential | undefined) {
    if (!c?.scopes.split(" ").includes(planScope) || this.pending)
      return undefined;
    if (c.expires > Date.now() + 60000) return c;
    if (!c.refresh || (c.refreshAfter && c.refreshAfter > Date.now())) {
      if (c.expires > Date.now()) return c;
      throw new LocalError(
        "sign_in_required",
        "Sign in to renew the ChatGPT connection.",
        401,
      );
    }
    const refreshToken = c.refresh;
    this.refresh ??= (async () => {
      const reply = await this.exchange(
        {
          grant_type: "refresh_token",
          client_id: c.client,
          refresh_token: refreshToken,
        },
        this.scope,
      );
      const next = {
        ...c,
        access: reply.access_token,
        refresh: reply.refresh_token ?? refreshToken,
        refreshAfter: refreshAfter(reply.earliest_refresh_at),
        scopes: reply.scope ?? c.scopes,
        expires: Date.now() + reply.expires_in * 1000,
      };
      await this.save(next);
      return next;
    })().finally(() => {
      this.refresh = undefined;
    });
    const current = await this.refresh;
    return current.scopes.split(" ").includes(planScope) ? current : undefined;
  }
  private async catalog(c: Credential) {
    const response = await fetch(`${this.provider.api}/models`, {
      headers: { Authorization: `Bearer ${c.access}` },
      redirect: "error",
      signal: AbortSignal.any([this.scope, AbortSignal.timeout(12000)]),
    });
    if (!response.ok)
      throw new LocalError(
        "provider_error",
        `ChatGPT rejected the model list (HTTP ${response.status}).`,
        502,
      );
    const parsed = z
      .object({
        models: z.array(
          z.object({
            slug: z.string().min(1),
            display_name: z.string(),
            visibility: z.string(),
            input_modalities: z.array(z.string()).optional(),
            context_window: z.number().int().positive().optional(),
          }),
        ),
      })
      .safeParse(await response.json().catch(() => null));
    if (!parsed.success)
      throw new LocalError(
        "invalid_catalog",
        "ChatGPT returned an unreadable model list.",
        502,
      );
    return parsed.data.models
      .filter(
        (m) =>
          m.visibility === "list" &&
          ![c.refresh, c.access].some(
            (secret) =>
              secret &&
              (m.slug.includes(secret) || m.display_name.includes(secret)),
          ),
      )
      .map((m) => ({
        id: m.slug,
        displayName: m.display_name,
        images: m.input_modalities?.includes("image") === true,
        contextWindow: m.context_window ?? 0,
      }));
  }
  async inspect() {
    if (this.pending) return { state: "signing_in", models: [] };
    try {
      const saved = await this.saved();
      const c = await this.active(saved);
      if (!c) {
        return {
          state: "signed_out",
          models: [],
          signInError:
            this.failure ??
            (saved ? "Enable ChatGPT plan usage to continue." : undefined),
        };
      }
      return {
        state: "ready",
        account: { email: c.email },
        models: (await this.catalog(c)).map(({ id, displayName }) => ({
          id,
          displayName,
        })),
      };
    } catch (e) {
      return {
        state: "error",
        models: [],
        error:
          e instanceof LocalError
            ? e.message
            : "Could not read the ChatGPT connection.",
      };
    }
  }
  async connection(
    modelId: string,
    validate: (email: string) => void,
  ): Promise<PiConnection> {
    const c = await this.active(await this.saved());
    if (!c) throw denied();
    validate(c.email);
    const selected = (await this.catalog(c)).find((m) => m.id === modelId);
    if (!selected)
      throw new LocalError(
        "model_unavailable",
        "Choose a listed ChatGPT model.",
        409,
      );
    return {
      chatGPTPlan: true,
      apiKey: c.access,
      model: {
        api: "openai-responses",
        provider: "openai",
        baseUrl: this.provider.api,
        id: selected.id,
        name: selected.displayName,
        reasoning: false,
        input: selected.images ? ["text", "image"] : ["text"],
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
        contextWindow: selected.contextWindow,
        maxTokens: 0,
      },
    };
  }
}
