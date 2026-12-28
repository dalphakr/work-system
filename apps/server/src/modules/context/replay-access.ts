import { agentRuns } from "@work-system/db/schema/agent-runs";
import { threads } from "@work-system/db/schema/conversations";
import {
  sideBranches,
  sidePassages,
} from "@work-system/db/schema/side-history";
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import type { CommandContext } from "../../registry.ts";
import { unavailableAnswerIds } from "../agent-runs/context-access.ts";
import { type Channel, visiblePost } from "../conversations/access.ts";

// A device can attach provenance to material it already holds. Never return
// any identifiers except those explicitly supplied, or fetch the answer body.
export async function replayAccess(
  ctx: CommandContext,
  channel: Channel,
  excluded: string[],
  answers: string[],
  items: string[],
  cloud: boolean,
) {
  const pending = new Set([...answers, ...items]);
  const accepted: string[] = [],
    frozen: string[] = [];
  if (!pending.size || !excluded.length || cloud)
    return { accepted, frozen, denied: [...pending] };
  const owned = and(
    eq(threads.authorId, ctx.actor.memberId),
    eq(threads.channelId, channel.id),
    visiblePost(ctx.actor.memberId),
    isNull(threads.deletedAt),
    ctx.pluginPosts,
  );
  const roots = (
    await ctx.db
      .select({ id: threads.id })
      .from(threads)
      .where(
        and(
          owned,
          eq(threads.agentPostKind, "thread"),
          inArray(threads.id, excluded),
        ),
      )
  ).map((r) => r.id);
  if (!roots.length) return { accepted, frozen, denied: [...pending] };
  const current = and(
    owned,
    eq(threads.agentPostKind, "answer"),
    eq(agentRuns.workspaceId, ctx.actor.workspaceId),
    eq(agentRuns.ownerId, ctx.actor.memberId),
    eq(agentRuns.retired, false),
    inArray(agentRuns.threadId, roots),
    sql`${agentRuns.threadId} = any(${threads.path})`,
  );
  if (answers.length) {
    const rows = await ctx.db
      .select({ id: threads.id })
      .from(threads)
      .innerJoin(agentRuns, eq(agentRuns.answerId, threads.id))
      .where(
        and(
          current,
          inArray(threads.id, answers),
          eq(agentRuns.state, "completed"),
        ),
      );
    const denied = await unavailableAnswerIds(
      ctx,
      rows.map((r) => r.id),
    );
    for (const { id } of rows)
      if (!denied.has(id)) {
        accepted.push(id);
        pending.delete(id);
      }
  }
  if (items.length) {
    // Only an authenticated, already frozen item can authorize an active
    // parent. Never use this permission to admit the streaming answer.
    const rows = await ctx.db
      .selectDistinct({ id: threads.id })
      .from(threads)
      .innerJoin(agentRuns, eq(agentRuns.answerId, threads.id))
      .innerJoin(sidePassages, eq(sidePassages.postId, threads.id))
      .innerJoin(sideBranches, eq(sideBranches.childId, sidePassages.childId))
      .where(
        and(
          current,
          inArray(threads.id, items),
          inArray(sidePassages.childId, roots),
          eq(sideBranches.parentAiThreadId, agentRuns.threadId),
          sql`${sidePassages.passage}->>'kind'='item' and ${sidePassages.passage}->>'runId'=${agentRuns.id}::text`,
        ),
      );
    const denied = await unavailableAnswerIds(
      ctx,
      rows.map((r) => r.id),
      "items",
    );
    const regular = new Set(answers);
    for (const { id } of rows)
      if (!regular.has(id) && !denied.has(id)) {
        frozen.push(id);
        pending.delete(id);
      }
  }
  return { accepted, frozen, denied: [...pending] };
}
