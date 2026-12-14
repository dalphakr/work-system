import { createHash, randomBytes } from "node:crypto";
import {
  auth,
  type OAuthClientProvider,
} from "@modelcontextprotocol/sdk/client/auth.js";
import {
  OAuthClientInformationSchema,
  OAuthMetadataSchema,
  OAuthProtectedResourceMetadataSchema,
  OAuthTokensSchema,
  OpenIdProviderDiscoveryMetadataSchema,
} from "@modelcontextprotocol/sdk/shared/auth.js";
import { session } from "@work-system/db/schema/account";
import {
  pluginConnections as connections,
  pluginViews,
} from "@work-system/db/schema/plugins";
import type { pluginCommands } from "@work-system/protocol/plugins";
import { and, eq, gt, inArray, sql } from "drizzle-orm";
import { z } from "zod";
import { externalLinkOrigin } from "../../public-origin.ts";
import { type CommandContext, CommandError } from "../../registry.ts";
import { currentRequest } from "../account/request.ts";
import {
  forbidden,
  installation,
  missing,
  seal,
  unsealFields,
} from "./releases.ts";
import { challenge, connectionRequired } from "./remote-client.ts";
import { checkedRemoteUrl, remoteFetch } from "./remote-fetch.ts";

type Target = z.output<typeof pluginCommands.connect.input>;
type Link = { key: string; endpoint: string; pluginId: string | null };
const draft = (url: string): Link => ({
  key: `url:${digest(url)}`,
  endpoint: url,
  pluginId: null,
});
export async function linkFor(
  ctx: CommandContext,
  input: Target,
): Promise<Link> {
  if ("url" in input) return draft(checkedRemoteUrl(input.url).href);
  const p = await installation(ctx, input.pluginId);
  if (p.sourceType !== "remote" || !p.enabled) throw forbidden();
  return { key: p.id, endpoint: p.path, pluginId: p.id };
}
const fields = z.object({
  redirect: z.string(),
  client: OAuthClientInformationSchema.optional(),
  tokens: OAuthTokensSchema.optional(),
  expires: z.number().optional(),
  verifier: z.string().optional(),
  discovery: z
    .object({
      authorizationServerUrl: z.string(),
      authorizationServerMetadata: z
        .union([OpenIdProviderDiscoveryMetadataSchema, OAuthMetadataSchema])
        .optional(),
      resourceMetadata: OAuthProtectedResourceMetadataSchema.optional(),
      resourceMetadataUrl: z.string().optional(),
    })
    .optional(),
});
type Fields = z.output<typeof fields>;
const digest = (s: string) => createHash("sha256").update(s).digest("hex");
const identity = (ctx: CommandContext, link: Link) =>
  JSON.stringify([
    "remote-mcp",
    ctx.actor.workspaceId,
    ctx.actor.memberId,
    link.key,
    link.endpoint,
  ]);
const where = (ctx: CommandContext, link: Link) =>
  and(
    eq(connections.workspaceId, ctx.actor.workspaceId),
    eq(connections.memberId, ctx.actor.memberId),
    eq(connections.target, link.key),
  );
async function lock(ctx: CommandContext, link: Link) {
  await ctx.db.execute(
    sql`select pg_advisory_xact_lock(hashtextextended(${identity(ctx, link)},112))`,
  );
}
async function encrypted(ctx: CommandContext, link: Link, data: Fields) {
  return seal({ oauth: JSON.stringify(data) }, identity(ctx, link));
}
async function decoded(ctx: CommandContext, link: Link, cipher: string) {
  const f = await unsealFields(cipher, identity(ctx, link));
  return fields.parse(JSON.parse(f.oauth ?? "null"));
}
async function row(ctx: CommandContext, link: Link) {
  const [r] = await ctx.db.select().from(connections).where(where(ctx, link));
  return r && (!r.expiresAt || r.expiresAt.getTime() > Date.now())
    ? r
    : undefined;
}
export async function connectionStatus(ctx: CommandContext, link: Link) {
  const r = await row(ctx, link);
  return { connected: !!r?.connectedAt, accountLabel: r?.accountLabel ?? null };
}
function provider(data: Fields, state?: string) {
  let url: URL | undefined;
  const adapter: OAuthClientProvider = {
    redirectUrl: data.redirect,
    clientMetadata: {
      client_name: "Work System",
      redirect_uris: [data.redirect],
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      token_endpoint_auth_method: "none",
    },
    state: () => state ?? randomBytes(32).toString("base64url"),
    clientInformation: () => data.client,
    saveClientInformation: (value) => {
      data.client = value;
    },
    tokens: () => data.tokens,
    saveTokens: (value) => {
      if (value.token_type.toLowerCase() !== "bearer")
        throw connectionRequired();
      data.tokens = {
        ...value,
        refresh_token: value.refresh_token ?? data.tokens?.refresh_token,
      };
      data.expires =
        value.expires_in === undefined
          ? undefined
          : Date.now() + value.expires_in * 1000;
    },
    saveCodeVerifier: (value) => {
      data.verifier = value;
    },
    codeVerifier: () => {
      if (!data.verifier) throw connectionRequired();
      return data.verifier;
    },
    redirectToAuthorization: (value) => {
      url = checkedRemoteUrl(value);
    },
    discoveryState: () => data.discovery,
    saveDiscoveryState: (value) => {
      const issuer = checkedRemoteUrl(value.authorizationServerUrl);
      if (
        value.authorizationServerMetadata &&
        new URL(value.authorizationServerMetadata.issuer).href !== issuer.href
      )
        throw connectionRequired();
      data.discovery = value;
    },
  };
  return { adapter, url: () => url?.href };
}
async function flow(
  data: Fields,
  link: Link,
  opts: {
    state?: string;
    code?: string;
    resourceMetadataUrl?: URL;
    scope?: string;
  } = {},
) {
  const { adapter, url } = provider(data, opts.state);
  try {
    const result = await auth(adapter, {
      serverUrl: link.endpoint,
      authorizationCode: opts.code,
      resourceMetadataUrl: opts.resourceMetadataUrl,
      scope: opts.scope,
      fetchFn: remoteFetch,
    });
    return { result, url: url() };
  } catch {
    throw new CommandError(
      "connection_required",
      "MCP authorization failed. Connect again.",
      403,
    );
  }
}
async function changed(ctx: CommandContext, link: Link) {
  await ctx.emit(
    "pluginConnection.changed",
    link.pluginId ? { pluginId: link.pluginId } : { draft: true },
    { type: "member", id: ctx.actor.memberId },
  );
}
export async function connect(ctx: CommandContext, input: Target) {
  const link = await linkFor(ctx, input);
  await lock(ctx, link);
  const metadata = await challenge(link.endpoint);
  const req = currentRequest();
  const data: Fields = {
    redirect: new URL("/plugins/oauth/callback", externalLinkOrigin(req.origin))
      .href,
  };
  const state = randomBytes(32).toString("base64url");
  const result = await flow(data, link, { state, ...metadata });
  if (result.result !== "REDIRECT" || !result.url || !data.verifier)
    throw connectionRequired();

  const values = {
    endpoint: link.endpoint,
    pluginId: link.pluginId,
    stateHash: digest(state),
    sealed: await encrypted(ctx, link, data),
    sessionId: req.sessionId,
    expiresAt: new Date(Date.now() + 10 * 60_000),
    connectedAt: null,
    accountLabel: null,
  };
  await ctx.db
    .insert(connections)
    .values({
      workspaceId: ctx.actor.workspaceId,
      memberId: ctx.actor.memberId,
      target: link.key,
      ...values,
    })
    .onConflictDoUpdate({
      target: [
        connections.workspaceId,
        connections.memberId,
        connections.target,
      ],
      set: values,
    });
  await changed(ctx, link);
  return { authorizationUrl: result.url };
}
export async function disconnect(ctx: CommandContext, input: Target) {
  const link = await linkFor(ctx, input);
  await lock(ctx, link);
  await ctx.db.delete(connections).where(where(ctx, link));
  if (link.pluginId)
    await ctx.db
      .delete(pluginViews)
      .where(
        and(
          eq(pluginViews.installedPluginId, link.pluginId),
          inArray(
            pluginViews.sessionId,
            ctx.db
              .select({ id: session.id })
              .from(session)
              .where(eq(session.userId, ctx.actor.memberId)),
          ),
        ),
      );
  await changed(ctx, link);
  return { ok: true as const };
}
export async function complete(
  ctx: CommandContext,
  input: z.output<typeof pluginCommands.completeConnection.input>,
) {
  const state = and(
    eq(connections.stateHash, digest(input.state)),
    eq(connections.memberId, ctx.actor.memberId),
    eq(connections.workspaceId, ctx.actor.workspaceId),
  );
  const [pending] = await ctx.db.select().from(connections).where(state);
  if (!pending) throw missing();
  const link = await linkFor(
    ctx,
    pending.pluginId
      ? { pluginId: pending.pluginId }
      : { url: pending.endpoint },
  );
  await lock(ctx, link);
  const r = await row(ctx, link);
  if (
    !r ||
    r.stateHash !== digest(input.state) ||
    r.connectedAt ||
    !r.sessionId
  )
    throw missing();
  const [initiator] = await ctx.db
    .select({ id: session.id })
    .from(session)
    .where(
      and(
        eq(session.id, r.sessionId),
        eq(session.userId, ctx.actor.memberId),
        gt(session.expiresAt, new Date()),
      ),
    );
  if (!initiator) throw missing();
  if (input.error) {
    await ctx.db.delete(connections).where(state);
    await changed(ctx, link);
    return { connected: false, accountLabel: null };
  }
  const data = await decoded(ctx, link, r.sealed);
  if (
    !input.code ||
    (input.iss && input.iss !== data.discovery?.authorizationServerUrl)
  )
    throw connectionRequired();
  const result = await flow(data, link, { code: input.code });
  if (result.result !== "AUTHORIZED" || !data.tokens)
    throw connectionRequired();
  delete data.verifier;
  const label = await accountLabel(data);
  await ctx.db
    .update(connections)
    .set({
      sealed: await encrypted(ctx, link, data),
      connectedAt: new Date(),
      accountLabel: label,
      stateHash: null,
      sessionId: null,
      expiresAt: link.pluginId ? null : new Date(Date.now() + 60 * 60_000),
    })
    .where(state);
  await changed(ctx, link);
  return { connected: true, accountLabel: label };
}
async function accountLabel(data: Fields) {
  const endpoint = data.discovery?.authorizationServerMetadata;
  if (
    !endpoint ||
    !data.tokens ||
    !("userinfo_endpoint" in endpoint) ||
    typeof endpoint.userinfo_endpoint !== "string"
  )
    return null;
  try {
    const url = checkedRemoteUrl(endpoint.userinfo_endpoint);
    if (url.origin !== new URL(endpoint.issuer).origin) return null;
    const response = await remoteFetch(url, {
      headers: { authorization: `Bearer ${data.tokens.access_token}` },
    });
    if (!response.ok) {
      await response.body?.cancel();
      return null;
    }
    const user = z
      .object({
        preferred_username: z.string().max(180).optional(),
        email: z.string().max(320).optional(),
        name: z.string().max(180).optional(),
      })
      .parse(await response.json());
    return user.preferred_username ?? user.email ?? user.name ?? null;
  } catch {
    return null;
  }
}
export async function memberToken(ctx: CommandContext, link: Link) {
  // Hold the same lock as disconnect through the authenticated MCP request.
  await lock(ctx, link);
  const r = await row(ctx, link);
  if (!r?.connectedAt) return undefined;
  const data = await decoded(ctx, link, r.sealed);
  if (!data.tokens) throw connectionRequired();
  if (data.expires !== undefined && data.expires <= Date.now() + 5000) {
    if (
      !data.tokens.refresh_token ||
      (await flow(data, link)).result !== "AUTHORIZED"
    )
      throw connectionRequired();
    await ctx.db
      .update(connections)
      .set({ sealed: await encrypted(ctx, link, data) })
      .where(where(ctx, link));
  }
  return data.tokens.access_token;
}
export async function adoptConnection(
  ctx: CommandContext,
  endpoint: string,
  pluginId: string,
) {
  const from = draft(endpoint),
    to = { endpoint, pluginId, key: pluginId };
  await lock(ctx, from);
  const r = await row(ctx, from);
  if (!r?.connectedAt) throw connectionRequired();
  const data = await decoded(ctx, from, r.sealed);
  await ctx.db
    .update(connections)
    .set({
      target: pluginId,
      pluginId,
      expiresAt: null,
      sealed: await encrypted(ctx, to, data),
    })
    .where(where(ctx, from));
  await changed(ctx, to);
}
