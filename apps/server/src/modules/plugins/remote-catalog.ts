import { createHash, randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { afterTransaction } from "@work-system/db";
import { members } from "@work-system/db/schema/account";
import { pluginReleases, plugins } from "@work-system/db/schema/plugins";
import type { Catalog } from "@work-system/plugin-runtime";
import { and, eq } from "drizzle-orm";
import { context } from "../../context.ts";
import { type CommandContext, CommandError } from "../../registry.ts";
import {
  type Installation,
  installation,
  pruneReleaseHistory,
  releaseInfo,
} from "./releases.ts";
import { inspect } from "./remote-client.ts";
import { memberToken } from "./remote-oauth.ts";

export function remoteCatalogHash(data: Catalog) {
  // Releases created before globalStatus was added use the same digest.
  const { globalStatus: _status, ...metadata } = data.metadata;
  return createHash("sha256")
    .update(JSON.stringify({ ...data, metadata }))
    .digest("hex");
}

export function sameRemoteTools(a: Catalog["tools"], b: Catalog["tools"]) {
  const named = (tools: Catalog["tools"]) =>
    tools.toSorted((left, right) => left.name.localeCompare(right.name));
  return isDeepStrictEqual(named(a), named(b));
}

export async function refreshRemote(ctx: CommandContext, p: Installation) {
  if (!p.enabled || p.sourceType !== "remote" || ctx.actor.agentId) return p;
  const active = await releaseInfo(ctx, p);
  const requiresOAuth = active.catalog.metadata.requiresOAuth;
  // The installing member established the shared catalog. Other members' OAuth
  // scopes may expose different tools and must never publish them to the workspace.
  if (requiresOAuth && p.addedBy !== ctx.actor.memberId) return p;
  let data: Catalog;
  try {
    const token = requiresOAuth
      ? await memberToken(ctx, { key: p.id, pluginId: p.id, endpoint: p.path })
      : undefined;
    if (requiresOAuth && !token) return p;
    data = await inspect(
      {
        url: p.path,
        name: p.name,
        displayName: active.catalog.metadata.displayName,
      },
      token,
    );
  } catch (error) {
    // A temporarily unavailable service or an invalid list cannot replace the
    // last validated release or prevent opening its settings to reconnect.
    if (error instanceof CommandError) return installation(ctx, p.id);
    throw error;
  }
  // A concurrent refresh, disable or removal takes precedence over this read.
  const current = await installation(ctx, p.id, { lock: true });
  if (
    !current.enabled ||
    current.activeReleaseId !== active.id ||
    sameRemoteTools(active.catalog.tools, data.tools)
  )
    return current;
  if (requiresOAuth) data.metadata.requiresOAuth = true;
  const digest = remoteCatalogHash(data);
  const [prior] = await ctx.db
    .select({ id: pluginReleases.id })
    .from(pluginReleases)
    .where(
      and(
        eq(pluginReleases.pluginId, p.id),
        eq(pluginReleases.treeSha, digest),
      ),
    );
  const releaseId = prior?.id ?? randomUUID();
  if (!prior) {
    await ctx.db.insert(pluginReleases).values({
      id: releaseId,
      pluginId: p.id,
      wasActive: true,
      treeSha: digest,
      commitSha: digest,
      createdBy: ctx.actor.memberId,
      files: {},
      catalog: data,
    });
  }
  const [updated] = await ctx.db
    .update(plugins)
    .set({ activeReleaseId: releaseId, latestReleaseId: releaseId })
    .where(eq(plugins.id, p.id))
    .returning();
  if (!updated) throw new Error("Missing remote plugin installation.");
  await pruneReleaseHistory(ctx, updated, releaseId);
  await ctx.emit(
    "plugin.changed",
    { pluginId: p.id, releaseId },
    { type: "workspace" },
  );
  return updated;
}

export function observeRemoteChange(ctx: CommandContext, pluginId: string) {
  // The observing tool call can fail or hold locks. Publish the authoritative
  // list in its own transaction before the command response leaves the server.
  afterTransaction(async (db) => {
    await db
      .transaction(async (tx) => {
        const [reader] = await tx
          .select({ role: members.role })
          .from(members)
          .where(
            and(
              eq(members.id, ctx.actor.memberId),
              eq(members.workspaceId, ctx.actor.workspaceId),
              eq(members.active, true),
            ),
          );
        if (!reader) return;
        const member = context(tx, {
          workspaceId: ctx.actor.workspaceId,
          memberId: ctx.actor.memberId,
          role: reader.role,
        });
        const p = await installation(member, pluginId);
        await refreshRemote(member, p);
      })
      .catch((error: unknown) => {
        // A disable/removal can win the race. The next details request also
        // reconciles changes missed while no Streamable HTTP session was open.
        if (!(error instanceof CommandError && error.code === "not_found"))
          console.error("Could not refresh the remote plugin tool catalog.");
      });
  });
}
