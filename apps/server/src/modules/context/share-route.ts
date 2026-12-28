import { members } from "@work-system/db/schema/account";
import { channels, threads } from "@work-system/db/schema/conversations";
import { and, eq, isNull, sql } from "drizzle-orm";
import type { CommandContext } from "../../registry.ts";
import { unavailableAnswerIds } from "../agent-runs/context-access.ts";
import {
  directMembership,
  requested,
  requiresResourceCheck,
} from "../agent-runs/context-sources.ts";
import {
  missing,
  sharedBranch,
  visibleChannel,
  visiblePost,
} from "../conversations/access.ts";
import { sharedThreadPolicy } from "./data.ts";
import { maxDeliveredIds } from "./limits.ts";

// Spend the same source budget on the destination and on every ancestor
// examined at a forwarding step. Content packing is a separate constraint.
export const shareCapacity = maxDeliveredIds;
export const branchCost = (row: { path: string[] }) => 1 + row.path.length;

// Discover routing IDs only. UNION deduplicates a cycle. A post can only
// forward through a card on its own parent path, never a sibling's card.
// No body or address is read from this list until the path is authorized.
async function candidates(
  ctx: CommandContext,
  from: string,
  to: string,
  excludePrivateThreads?: boolean,
) {
  if (from === to) return [from];
  const shared = and(
    sharedBranch(excludePrivateThreads),
    sharedBranch(excludePrivateThreads, sql`leaf.is_private`, sql`leaf.path`),
  );
  const rows = await ctx.db.execute<{ id: string }>(sql`
    with recursive route(id) as (
      select ${from}::text
      union
      select ${threads.sourceThreadId} from route
      join ${threads} leaf on leaf.id=route.id
      join ${threads} on ${threads.id}=any(array_append(leaf.path,leaf.id))
        and ${threads.channelId}=leaf.channel_id
      join ${channels} on ${channels.id}=${threads.channelId}
      where ${channels.workspaceId}=${ctx.actor.workspaceId}
        and leaf.id<>${to} and leaf.deleted_at is null
        and ${threads.sourceThreadId} is not null and ${threads.deletedAt} is null
        and ${directMembership(ctx.actor.memberId)}
        and ${visiblePost(ctx.actor.memberId)}
        ${shared ? sql`and ${shared}` : sql``}
        ${ctx.pluginPosts ? sql`and ${ctx.pluginPosts}` : sql``}
    )
    select id from route limit ${shareCapacity}
  `);
  return rows.map((r) => r.id);
}

export async function excerptRoute(
  ctx: CommandContext,
  threadId: string,
  sourceId: string,
  excludePrivateThreads?: boolean,
) {
  const shared = threadId !== sourceId;
  const targets = await candidates(
    ctx,
    threadId,
    sourceId,
    excludePrivateThreads,
  );
  const visible = and(
    isNull(threads.deletedAt),
    sharedBranch(excludePrivateThreads),
    visiblePost(ctx.actor.memberId),
    ctx.pluginPosts,
  );
  const nodes = await ctx.db
    .select({
      id: threads.id,
      channelId: threads.channelId,
      resourceCheck: requiresResourceCheck,
      path: threads.path,
      rootId: threads.rootId,
      sourceThreadId: threads.sourceThreadId,
    })
    .from(threads)
    .innerJoin(channels, eq(channels.id, threads.channelId))
    .innerJoin(
      members,
      and(
        eq(members.workspaceId, ctx.actor.workspaceId),
        eq(members.id, ctx.actor.memberId),
        eq(members.active, true),
        eq(members.role, ctx.actor.role),
      ),
    )
    .where(
      and(
        eq(channels.workspaceId, ctx.actor.workspaceId),
        directMembership(ctx.actor.memberId),
        requested([...new Set([...targets, sourceId])]),
        visible,
      ),
    );
  const byId = new Map(nodes.map((r) => [r.id, r]));
  const source = byId.get(sourceId);
  if (!source) missing();
  const channel = await visibleChannel(ctx.db, ctx.actor, source.channelId);
  if (!channel) missing();
  const ancestors = new Set<string>();
  if (shared) {
    for (const node of nodes) {
      if (node.path.length > shareCapacity) missing();
      for (const parent of node.path)
        if (!byId.has(parent)) ancestors.add(parent);
      if (ancestors.size > shareCapacity + source.path.length) missing();
    }
  }
  const parents = ancestors.size
    ? await ctx.db
        .select({
          id: threads.id,
          channelId: threads.channelId,
          sourceThreadId: threads.sourceThreadId,
        })
        .from(threads)
        .where(and(requested([...ancestors]), visible))
    : [];
  const routes = new Map([...nodes, ...parents].map((r) => [r.id, r]));
  const denied = await unavailableAnswerIds(
    ctx,
    [...routes.keys()],
    sharedThreadPolicy(ctx, excludePrivateThreads),
  );
  const channelsRead = new Map([[channel.id, true]]);
  const allowed = async (node: typeof source) => {
    if (denied.has(node.id)) return false;
    if (node.resourceCheck) {
      if (!channelsRead.has(node.channelId))
        channelsRead.set(
          node.channelId,
          !!(await visibleChannel(ctx.db, ctx.actor, node.channelId)),
        );
      if (!channelsRead.get(node.channelId)) return false;
    }
    return (
      !shared ||
      node.path.every(
        (id) => routes.get(id)?.channelId === node.channelId && !denied.has(id),
      )
    );
  };
  if (!(await allowed(source))) missing();
  const ids = new Set([sourceId]);
  const path = [source];
  if (!shared) return { channel, path, ids };
  // Verify each edge again from live metadata. A stale discovery result
  // cannot introduce an unrelated source or confer access to a new route.
  const first = byId.get(threadId);
  if (!first) missing();
  type Step = { leaf: typeof first; previous?: Step; card?: string };
  const queue: Step[] = [{ leaf: first }];
  const seen = new Set([threadId]);
  let remaining = shareCapacity;
  for (const step of queue) {
    const leaf = step.leaf;
    if (!(await allowed(leaf))) continue;
    remaining -= branchCost(leaf);
    if (remaining < 0) missing();
    // A quoted passage may be a sibling, ancestor or reply in the root
    // actually reached through a share. Never jump within the initial root.
    if (
      step.previous &&
      leaf.channelId === channel.id &&
      leaf.rootId === source.rootId
    ) {
      for (let s: Step | undefined = step; s; s = s.previous) {
        if (s.leaf.id !== sourceId) path.push(s.leaf);
        ids.add(s.leaf.id);
        if (s.card) ids.add(s.card);
      }
      return { channel, path, ids };
    }
    for (const card of [...leaf.path, leaf.id]) {
      const next = routes.get(card)?.sourceThreadId;
      if (!next || seen.has(next)) continue;
      const target = byId.get(next);
      if (!target) continue;
      seen.add(next);
      queue.push({ leaf: target, previous: step, card });
    }
  }
  missing();
}
