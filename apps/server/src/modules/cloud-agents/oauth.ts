import { createHash } from "node:crypto";
import type { Database, Transaction } from "@work-system/db";
import { workspaces } from "@work-system/db/schema/account";
import {
  cloudAgentOAuthGrants as grants,
  cloudAgentOAuthRequests as pending,
} from "@work-system/db/schema/cloud-agent-oauth";
import { cloudAgents } from "@work-system/db/schema/cloud-agents";
import { cloudAgentAuthorizationCommands as c } from "@work-system/protocol/cloud-agent-oauth";
import { and, asc, eq, gt, isNull, lt, or } from "drizzle-orm";
import { Hono } from "hono";
import { z } from "zod";
import {
  type CommandContext,
  CommandError,
  type Registry,
} from "../../registry.ts";
import { hash } from "../account/auth.ts";
import { mcpPath } from "./cli.ts";
import { cloudAgentOrigin, secret } from "./index.ts";
import { publicHttpsRequest } from "./public-https.ts";
import { authenticateCloudAgent } from "./runtime.ts";

// Work System is the OAuth 2.1 authorization server for the read-only MCP a
// cloud Agent's service connects to (04 9-17, P-271). A token reads for one
// cloud Agent and stops working when that Agent is disconnected or its member
// loses access. Clients register with an OAuth Client ID Metadata Document;
// only ChatGPT's documents are accepted because ChatGPT Dot is the only
// cloud Agent service.
export const oauthScope = "mentions:read";
export const accessTokenPrefix = "wsoa_";
const refreshTokenPrefix = "wsor_";
const codePrefix = "wsoc_";
const consentLifetimeMs = 10 * 60_000;
const codeLifetimeMs = 5 * 60_000;
const accessLifetimeMs = 60 * 60_000;
const refreshLifetimeMs = 30 * 86_400_000;
// A client that lost the response to its refresh may retry with the previous
// token. Inside this window that fails without revoking the grant.
const refreshRetryMs = 60_000;
const clientHosts = new Set(["chatgpt.com"]);

export const resourceMetadataPath =
  "/.well-known/oauth-protected-resource" + mcpPath;

const clientDocument = z.object({
  client_id: z.string(),
  client_name: z.string().max(200).optional(),
  redirect_uris: z.array(z.string()).min(1),
});
const clientCache = new Map<
  string,
  { name: string; redirectUris: string[]; until: number }
>();

// The client's metadata document, read from its client_id (RFC CIMD draft,
// MCP authorization 2025-11-25). It must name itself with the same URL.
async function clientMetadata(clientId: string) {
  const cached = clientCache.get(clientId);
  if (cached && cached.until > Date.now()) return cached;
  const url = new URL(clientId);
  if (
    url.protocol !== "https:" ||
    !clientHosts.has(url.hostname) ||
    url.pathname === "/" ||
    url.search ||
    url.hash
  )
    return null;
  const response = await publicHttpsRequest(url.href, {
    method: "GET",
    headers: { accept: "application/json" },
    timeoutMs: 5000,
    maxBytes: 16_384,
  });
  if (response.status !== 200) return null;
  const parsed = clientDocument.safeParse(JSON.parse(response.body));
  if (!parsed.success || parsed.data.client_id !== clientId) return null;
  const client = {
    name: parsed.data.client_name ?? url.hostname,
    redirectUris: parsed.data.redirect_uris,
    until: Date.now() + 5 * 60_000,
  };
  clientCache.set(clientId, client);
  return client;
}

const pkce = (verifier: string) =>
  createHash("sha256").update(verifier).digest("base64url");
const later = (ms: number) => new Date(Date.now() + ms).toISOString();

function withParams(target: string, params: Record<string, string | null>) {
  const url = new URL(target);
  for (const [key, value] of Object.entries(params))
    if (value !== null) url.searchParams.set(key, value);
  return url.href;
}

const noStore = {
  "cache-control": "no-store",
  pragma: "no-cache",
};

function tokenError(error: string, description: string, status = 400) {
  return Response.json(
    { error, error_description: description },
    { status, headers: noStore },
  );
}

function errorPage(message: string) {
  return new Response(message, {
    status: 400,
    headers: {
      ...noStore,
      "content-type": "text/plain; charset=utf-8",
      "referrer-policy": "no-referrer",
      "x-content-type-options": "nosniff",
    },
  });
}

function serverMetadata(origin: string) {
  return {
    issuer: origin,
    authorization_endpoint: origin + "/oauth/authorize",
    token_endpoint: origin + "/oauth/token",
    revocation_endpoint: origin + "/oauth/revoke",
    response_types_supported: ["code"],
    grant_types_supported: ["authorization_code", "refresh_token"],
    code_challenge_methods_supported: ["S256"],
    token_endpoint_auth_methods_supported: ["none"],
    revocation_endpoint_auth_methods_supported: ["none"],
    scopes_supported: [oauthScope],
    client_id_metadata_document_supported: true,
    authorization_response_iss_parameter_supported: true,
  };
}

export function resourceMetadata(origin: string) {
  return {
    resource: origin + mcpPath,
    authorization_servers: [origin],
    scopes_supported: [oauthScope],
    bearer_methods_supported: ["header"],
    resource_name: "Work System",
  };
}

// Tokens issued for a grant. The access token's hash identifies the grant in
// MCP requests, the refresh token's hash in the next refresh.
function issue() {
  const access = secret(accessTokenPrefix);
  const refresh = secret(refreshTokenPrefix);
  return {
    access,
    refresh,
    columns: {
      accessTokenHash: hash(access),
      accessExpiresAt: later(accessLifetimeMs),
      refreshTokenHash: hash(refresh),
      refreshExpiresAt: later(refreshLifetimeMs),
    },
  };
}

function tokenResponse(tokens: ReturnType<typeof issue>) {
  return Response.json(
    {
      access_token: tokens.access,
      token_type: "Bearer",
      expires_in: accessLifetimeMs / 1000,
      refresh_token: tokens.refresh,
      scope: oauthScope,
    },
    { headers: noStore },
  );
}

async function agentUsable(db: Transaction, agentId: string) {
  try {
    await authenticateCloudAgent(db, agentId);
    return true;
  } catch (error) {
    if (error instanceof CommandError) return false;
    throw error;
  }
}

async function exchangeCode(db: Transaction, form: URLSearchParams) {
  const code = form.get("code") ?? "";
  const verifier = form.get("code_verifier") ?? "";
  const [row] = await db
    .delete(pending)
    .where(eq(pending.codeHash, hash(code)))
    .returning();
  if (
    !row?.cloudAgentId ||
    Date.parse(row.expiresAt) <= Date.now() ||
    row.clientId !== form.get("client_id") ||
    row.redirectUri !== form.get("redirect_uri") ||
    !/^[A-Za-z0-9._~-]{43,128}$/.test(verifier) ||
    pkce(verifier) !== row.codeChallenge ||
    (form.has("resource") && form.get("resource") !== row.resource)
  )
    return tokenError("invalid_grant", "The authorization code is invalid.");
  if (!(await agentUsable(db, row.cloudAgentId)))
    return tokenError("invalid_grant", "This agent was disconnected.");
  const tokens = issue();
  await db.insert(grants).values({
    cloudAgentId: row.cloudAgentId,
    clientId: row.clientId,
    scope: row.scope,
    resource: row.resource,
    ...tokens.columns,
  });
  return tokenResponse(tokens);
}

async function refresh(db: Transaction, form: URLSearchParams) {
  const presented = hash(form.get("refresh_token") ?? "");
  const [row] = await db
    .select()
    .from(grants)
    .where(
      or(
        eq(grants.refreshTokenHash, presented),
        eq(grants.previousRefreshHash, presented),
      ),
    )
    .for("update");
  const invalid = () =>
    tokenError("invalid_grant", "The refresh token is invalid.");
  if (!row) return invalid();
  // A rotated refresh token used again after the retry window means it
  // leaked, so the whole grant ends (OAuth 2.1 section 4.3.1).
  if (row.refreshTokenHash !== presented) {
    if (
      !row.refreshedAt ||
      Date.now() - Date.parse(row.refreshedAt) > refreshRetryMs
    )
      await db.delete(grants).where(eq(grants.id, row.id));
    return invalid();
  }
  if (
    row.clientId !== form.get("client_id") ||
    Date.parse(row.refreshExpiresAt) <= Date.now() ||
    !(await agentUsable(db, row.cloudAgentId))
  )
    return invalid();
  const tokens = issue();
  await db
    .update(grants)
    .set({
      ...tokens.columns,
      previousRefreshHash: presented,
      refreshedAt: new Date().toISOString(),
    })
    .where(eq(grants.id, row.id));
  return tokenResponse(tokens);
}

// The cloud Agent an MCP request's access token reads for, or null when the
// token is unknown, expired, issued for another address, or its Agent can't
// be used. Locks the Agent row like the CLI credential does.
export async function oauthAgent(db: Transaction, token: string) {
  const origin = cloudAgentOrigin();
  if (!origin || !token.startsWith(accessTokenPrefix)) return null;
  const [grant] = await db
    .select()
    .from(grants)
    .where(
      and(
        eq(grants.accessTokenHash, hash(token)),
        gt(grants.accessExpiresAt, new Date().toISOString()),
        eq(grants.resource, origin + mcpPath),
      ),
    );
  if (!grant) return null;
  try {
    return await authenticateCloudAgent(db, grant.cloudAgentId);
  } catch (error) {
    if (error instanceof CommandError) return null;
    throw error;
  }
}

// Ends every grant of a disconnected Agent and its unanswered requests.
export async function revokeCloudAgentGrants(db: Transaction, agentId: string) {
  await db.delete(grants).where(eq(grants.cloudAgentId, agentId));
  await db.delete(pending).where(eq(pending.cloudAgentId, agentId));
}

// Servers without a public HTTPS address offer no cloud Agent connection, so
// these endpoints read as missing there.
const missing = () =>
  Response.json(
    { error: { code: "not_found", message: "Endpoint not found." } },
    { status: 404 },
  );

export function oauthRoutes(db: Database) {
  const app = new Hono();
  const resource = () => {
    const origin = cloudAgentOrigin();
    if (!origin) return missing();
    return Response.json(resourceMetadata(origin), {
      headers: { "cache-control": "max-age=300" },
    });
  };
  app.get("/.well-known/oauth-protected-resource", resource);
  app.get(resourceMetadataPath, resource);
  app.get("/.well-known/oauth-authorization-server", () => {
    const origin = cloudAgentOrigin();
    if (!origin) return missing();
    return Response.json(serverMetadata(origin), {
      headers: { "cache-control": "max-age=300" },
    });
  });

  app.get("/oauth/authorize", async (c) => {
    const origin = cloudAgentOrigin();
    if (!origin) return missing();
    const query = new URL(c.req.url).searchParams;
    const clientId = query.get("client_id") ?? "";
    const redirectUri = query.get("redirect_uri") ?? "";
    const client = await clientMetadata(clientId).catch(() => null);
    // Until the redirect URI is known to be the client's, errors stay on
    // this page (RFC 6749 section 4.1.2.1).
    if (!client || !client.redirectUris.includes(redirectUri))
      return errorPage(
        "This connection link isn't valid. Start connecting again from ChatGPT.",
      );
    const state = query.get("state");
    const fail = (error: string, description: string) =>
      c.redirect(
        withParams(redirectUri, {
          error,
          error_description: description,
          state,
          iss: origin,
        }),
      );
    if (query.get("response_type") !== "code")
      return fail("unsupported_response_type", "Use response_type=code.");
    const challenge = query.get("code_challenge") ?? "";
    if (
      query.get("code_challenge_method") !== "S256" ||
      !/^[A-Za-z0-9_-]{43}$/.test(challenge)
    )
      return fail("invalid_request", "PKCE with S256 is required.");
    const resources = query.getAll("resource");
    if (resources.some((value) => value !== origin + mcpPath))
      return fail("invalid_target", "Unknown resource.");
    const handle = secret("");
    await db.transaction(async (tx) => {
      await tx
        .delete(pending)
        .where(lt(pending.expiresAt, new Date().toISOString()));
      await tx.insert(pending).values({
        id: hash(handle),
        clientId,
        clientName: client.name,
        redirectUri,
        codeChallenge: challenge,
        state,
        scope: oauthScope,
        resource: origin + mcpPath,
        expiresAt: later(consentLifetimeMs),
      });
    });
    // The handle stays in the fragment, out of server logs and referrers.
    return c.redirect("/oauth/consent#" + handle);
  });

  app.post("/oauth/token", async (c) => {
    if (!cloudAgentOrigin()) return missing();
    const form = new URLSearchParams(await c.req.text());
    // ChatGPT may also send a private_key_jwt assertion. This server
    // registers it as a public client, so the assertion adds nothing and
    // the code is bound by PKCE instead.
    const grantType = form.get("grant_type");
    if (grantType === "authorization_code")
      return db.transaction((tx) => exchangeCode(tx, form));
    if (grantType === "refresh_token")
      return db.transaction((tx) => refresh(tx, form));
    return tokenError(
      "unsupported_grant_type",
      "Use authorization_code or refresh_token.",
    );
  });

  // RFC 7009: the answer is the same whether or not the token existed.
  app.post("/oauth/revoke", async (c) => {
    if (!cloudAgentOrigin()) return missing();
    const form = new URLSearchParams(await c.req.text());
    const presented = hash(form.get("token") ?? "");
    await db
      .delete(grants)
      .where(
        or(
          eq(grants.accessTokenHash, presented),
          eq(grants.refreshTokenHash, presented),
        ),
      );
    return new Response(null, { status: 200, headers: noStore });
  });
  return app;
}

// The consent page reads and answers a request only with a member's own
// browser session, never with an Agent's credential.
async function openRequest(ctx: CommandContext, handle: string) {
  if (ctx.actor.agentId || ctx.actor.runId)
    throw new CommandError("forbidden", "Permission denied.", 403);
  const [row] = await ctx.db
    .select()
    .from(pending)
    .where(
      and(
        eq(pending.id, hash(handle)),
        isNull(pending.codeHash),
        gt(pending.expiresAt, new Date().toISOString()),
      ),
    )
    .for("update");
  if (!row)
    throw new CommandError(
      "not_found",
      "This request expired. Start connecting again from ChatGPT.",
      404,
    );
  return row;
}

function ownConnectedAgents(ctx: CommandContext) {
  return ctx.db
    .select({
      id: cloudAgents.id,
      alias: cloudAgents.alias,
      service: cloudAgents.service,
    })
    .from(cloudAgents)
    .where(
      and(
        eq(cloudAgents.workspaceId, ctx.actor.workspaceId),
        eq(cloudAgents.memberId, ctx.actor.memberId),
        eq(cloudAgents.status, "connected"),
      ),
    )
    .orderBy(asc(cloudAgents.createdAt), asc(cloudAgents.id));
}

export function registerCloudAgentAuthorization(registry: Registry) {
  registry.register(c.get, async ({ request }, ctx) => {
    const row = await openRequest(ctx, request);
    const [workspace] = await ctx.db
      .select({ name: workspaces.name })
      .from(workspaces)
      .where(eq(workspaces.id, ctx.actor.workspaceId));
    return {
      client: {
        name: row.clientName,
        host: new URL(row.clientId).hostname,
      },
      workspaceName: workspace?.name ?? "Work System",
      expiresAt: new Date(row.expiresAt).toISOString(),
      agents: await ownConnectedAgents(ctx),
    };
  });

  registry.register(c.allow, async ({ request, agentId }, ctx) => {
    const row = await openRequest(ctx, request);
    const agents = await ownConnectedAgents(ctx);
    if (!agents.some((agent) => agent.id === agentId))
      throw new CommandError("not_found", "Agent not found.", 404);
    const code = secret(codePrefix);
    await ctx.db
      .update(pending)
      .set({
        cloudAgentId: agentId,
        codeHash: hash(code),
        expiresAt: later(codeLifetimeMs),
      })
      .where(eq(pending.id, row.id));
    return {
      redirectTo: withParams(row.redirectUri, {
        code,
        state: row.state,
        iss: cloudAgentOrigin(),
      }),
    };
  });

  registry.register(c.deny, async ({ request }, ctx) => {
    const row = await openRequest(ctx, request);
    await ctx.db.delete(pending).where(eq(pending.id, row.id));
    return {
      redirectTo: withParams(row.redirectUri, {
        error: "access_denied",
        state: row.state,
        iss: cloudAgentOrigin(),
      }),
    };
  });
}
