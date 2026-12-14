import { randomBytes } from "node:crypto";
import { cloudAgentEventSubscriptions } from "@work-system/db/schema/cloud-agent-events";
import { cloudAgents } from "@work-system/db/schema/cloud-agents";
import {
  cloudAgentCommands as c,
  type cloudAgent,
} from "@work-system/protocol/cloud-agents";
import { and, asc, eq, gt, ne } from "drizzle-orm";
import ipaddr from "ipaddr.js";
import type { z } from "zod";
import { configuredHttpsOrigin } from "../../public-origin.ts";
import {
  type Actor,
  type CommandContext,
  CommandError,
  type Registry,
} from "../../registry.ts";
import { hash } from "../account/auth.ts";
import { cancelAgentMentions } from "../conversations/cloud-agent-access.ts";
import { connectionInstructions, mcpPath } from "./cli.ts";
import { endCloudAgentSubscriptions } from "./events.ts";
import { revokeCloudAgentGrants } from "./oauth.ts";
import { cancelCloudAgentRequests } from "./requests.ts";

type Row = typeof cloudAgents.$inferSelect;
const codeLifetimeMs = 10 * 60_000;
export const credentialPrefix = "wsca_";
const codePrefix = "wscc_";

export const secret = (prefix: string) =>
  prefix + randomBytes(32).toString("base64url");

// "admin" acts as an Admin while the connecting member is an Owner or Admin,
// so it never takes Owner-only actions and drops to Member with its member
// (P-249). Only an Owner or Admin may choose it.
export function cloudAgentRole(
  memberRole: Actor["role"],
  permission: Row["permission"],
): Actor["role"] {
  return permission === "admin" && memberRole !== "member" ? "admin" : "member";
}

// The Agent runs on its service's cloud computer, so it can only use an HTTPS
// address on the public internet. Loopback, private and link-local hosts are
// not offered as connection targets.
export function cloudAgentOrigin() {
  const origin = configuredHttpsOrigin();
  if (!origin) return null;
  const host = new URL(origin).hostname.replace(/^\[|\]$/g, "");
  if (host === "localhost" || host.endsWith(".local")) return null;
  if (ipaddr.isValid(host) && ipaddr.process(host).range() !== "unicast")
    return null;
  return origin;
}

export function view(
  row: Row,
  wakesOnMention = false,
): z.infer<typeof cloudAgent> {
  return {
    id: row.id,
    service: row.service,
    alias: row.alias,
    permission: row.permission,
    status: row.status,
    memberId: row.memberId,
    lastActiveAt: row.lastActiveAt
      ? new Date(row.lastActiveAt).toISOString()
      : null,
    connectedAt: row.connectedAt
      ? new Date(row.connectedAt).toISOString()
      : null,
    wakesOnMention,
    createdAt: new Date(row.createdAt).toISOString(),
  };
}

function aliasTaken(error: unknown): never {
  const cause = (error as { cause?: { constraint_name?: string } }).cause;
  if (cause?.constraint_name === "cloud_agents_alias")
    throw new CommandError(
      "conflict",
      "This name is already used in this workspace.",
      409,
    );
  throw error;
}

async function requireAdminChoice(
  ctx: CommandContext,
  permission: Row["permission"] | undefined,
) {
  if (permission !== "admin") return;
  if (ctx.actor.role === "member")
    throw new CommandError(
      "forbidden",
      "Only Owners and Admins can give an agent admin permission.",
      403,
    );
}

// Only the member who connected the Agent manages it. Others get not_found
// for writes, the same as for an Agent in another workspace.
async function ownAgent(ctx: CommandContext, id: string) {
  const [row] = await ctx.db
    .select()
    .from(cloudAgents)
    .where(
      and(
        eq(cloudAgents.id, id),
        eq(cloudAgents.workspaceId, ctx.actor.workspaceId),
        eq(cloudAgents.memberId, ctx.actor.memberId),
      ),
    )
    .for("no key update");
  if (!row) throw new CommandError("not_found", "Agent not found.", 404);
  return row;
}

// A disconnected Agent leaves the list and frees its alias. Only its posts
// keep pointing at it, so it can't be renamed or connected again.
async function activeAgent(ctx: CommandContext, id: string) {
  const row = await ownAgent(ctx, id);
  if (row.status === "disconnected")
    throw new CommandError("not_found", "Agent not found.", 404);
  return row;
}

function connection(code: string, expiresAt: Date, alias: string) {
  const publicUrl = cloudAgentOrigin();
  return {
    code,
    expiresAt: expiresAt.toISOString(),
    publicUrl,
    instructions: publicUrl
      ? connectionInstructions(publicUrl, code, alias)
      : null,
  };
}

function newCode() {
  const code = secret(codePrefix);
  const expiresAt = new Date(Date.now() + codeLifetimeMs);
  return {
    code,
    expiresAt,
    columns: {
      connectCodeHash: hash(code),
      connectCodeExpiresAt: expiresAt.toISOString(),
    },
  };
}

async function changed(ctx: CommandContext, row: Row) {
  await ctx.emit(
    "cloudAgent.changed",
    { agent: view(row) },
    { type: "workspace" },
  );
}

export function registerCloudAgents(registry: Registry) {
  registry.register(c.list, async (_, ctx) => {
    const rows = await ctx.db
      .select()
      .from(cloudAgents)
      .where(
        and(
          eq(cloudAgents.workspaceId, ctx.actor.workspaceId),
          ne(cloudAgents.status, "disconnected"),
        ),
      )
      .orderBy(asc(cloudAgents.createdAt), asc(cloudAgents.id));
    const subscribed = await ctx.db
      .selectDistinct({ agentId: cloudAgentEventSubscriptions.cloudAgentId })
      .from(cloudAgentEventSubscriptions)
      .where(
        and(
          eq(cloudAgentEventSubscriptions.workspaceId, ctx.actor.workspaceId),
          gt(cloudAgentEventSubscriptions.expiresAt, new Date().toISOString()),
        ),
      );
    const waking = new Set(subscribed.map((row) => row.agentId));
    const publicUrl = cloudAgentOrigin();
    return {
      agents: rows.map((row) =>
        view(row, row.status === "connected" && waking.has(row.id)),
      ),
      publicUrl,
      mcpUrl: publicUrl && publicUrl + mcpPath,
    };
  });

  registry.register(c.create, async ({ service, alias, permission }, ctx) => {
    await requireAdminChoice(ctx, permission);
    const issued = newCode();
    const [row] = await ctx.db
      .insert(cloudAgents)
      .values({
        workspaceId: ctx.actor.workspaceId,
        memberId: ctx.actor.memberId,
        service,
        alias,
        permission: permission ?? "user",
        ...issued.columns,
      })
      .returning()
      .catch(aliasTaken);
    if (!row) throw new Error("Agent insert returned no row");
    await changed(ctx, row);
    return {
      agent: view(row),
      connection: connection(issued.code, issued.expiresAt, row.alias),
    };
  });

  registry.register(c.update, async ({ id, alias, permission }, ctx) => {
    await requireAdminChoice(ctx, permission);
    await activeAgent(ctx, id);
    const [row] = await ctx.db
      .update(cloudAgents)
      .set({
        ...(alias === undefined ? {} : { alias }),
        ...(permission === undefined ? {} : { permission }),
      })
      .where(eq(cloudAgents.id, id))
      .returning()
      .catch(aliasTaken);
    if (!row) throw new Error("Agent update returned no row");
    await changed(ctx, row);
    return view(row);
  });

  // The current credential keeps working until the new code is exchanged,
  // so a lost instruction can be replaced without interrupting the Agent.
  registry.register(c.reconnect, async ({ id }, ctx) => {
    await activeAgent(ctx, id);
    const issued = newCode();
    const [row] = await ctx.db
      .update(cloudAgents)
      .set(issued.columns)
      .where(eq(cloudAgents.id, id))
      .returning();
    if (!row) throw new Error("Agent update returned no row");
    await changed(ctx, row);
    return {
      agent: view(row),
      connection: connection(issued.code, issued.expiresAt, row.alias),
    };
  });

  registry.register(c.disconnect, async ({ id }, ctx) => {
    const current = await ownAgent(ctx, id);
    if (current.status === "disconnected") return view(current);
    const [row] = await ctx.db
      .update(cloudAgents)
      .set({
        status: "disconnected",
        connectCodeHash: null,
        connectCodeExpiresAt: null,
        credentialHash: null,
        disconnectedAt: new Date().toISOString(),
      })
      .where(eq(cloudAgents.id, id))
      .returning();
    if (!row) throw new Error("Agent update returned no row");
    await cancelAgentMentions(ctx, { agentId: id });
    await cancelCloudAgentRequests(ctx, id);
    await revokeCloudAgentGrants(ctx.db, id);
    await endCloudAgentSubscriptions(ctx.db, id);
    await changed(ctx, row);
    return view(row);
  });
}
