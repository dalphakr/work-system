import { cloudAgents } from "@work-system/db/schema/cloud-agents";
import { threadReactions } from "@work-system/db/schema/conversations";
import type { ThreadReaction } from "@work-system/protocol/conversations";
import { and, desc, eq, inArray, sql } from "drizzle-orm";
import type { CommandContext } from "../../registry.ts";

/**
 * The reactions on each thread grouped by emoji (01 T-31, T-32): emojis in the
 * order they first appeared, each with the people who left it, most recent
 * first. A cloud Agent's reaction is its own (P-249) and names the member who
 * connected it.
 */
export async function threadReactionGroups(
  ctx: CommandContext,
  threadIds: readonly string[],
) {
  const rows = threadIds.length
    ? await ctx.db
        .select({
          threadId: threadReactions.threadId,
          emoji: threadReactions.emoji,
          userId: threadReactions.userId,
          createdAt: threadReactions.createdAt,
          agent: {
            id: cloudAgents.id,
            memberId: cloudAgents.memberId,
            alias: cloudAgents.alias,
            service: cloudAgents.service,
            status: cloudAgents.status,
          },
        })
        .from(threadReactions)
        .leftJoin(
          cloudAgents,
          and(
            // A member's id isn't a uuid, so compare as text.
            sql`${cloudAgents.id}::text = ${threadReactions.userId}`,
            eq(cloudAgents.workspaceId, ctx.actor.workspaceId),
          ),
        )
        .where(inArray(threadReactions.threadId, [...threadIds]))
        .orderBy(desc(threadReactions.createdAt))
    : [];
  const groups = new Map<string, Map<string, ThreadReaction>>();
  const firstAt = new Map<string, number>();
  for (const row of rows) {
    const emojis = groups.get(row.threadId) ?? new Map();
    groups.set(row.threadId, emojis);
    const group: ThreadReaction = emojis.get(row.emoji) ?? {
      emoji: row.emoji,
      count: 0,
      mine: false,
      people: [],
    };
    emojis.set(row.emoji, group);
    group.count += 1;
    group.mine ||= row.userId === ctx.actor.memberId;
    group.people?.push({
      memberId: row.agent?.memberId ?? row.userId,
      agent: row.agent?.alias ?? null,
      cloudAgent: row.agent
        ? {
            id: row.agent.id,
            service: row.agent.service,
            disconnected: row.agent.status === "disconnected",
          }
        : null,
      reactedAt: new Date(row.createdAt).toISOString(),
    });
    // Rows come newest first, so the last one seen is the first reaction.
    firstAt.set(row.threadId + "\n" + row.emoji, Date.parse(row.createdAt));
  }
  return (threadId: string) =>
    [...(groups.get(threadId)?.values() ?? [])].sort(
      (a, b) =>
        (firstAt.get(threadId + "\n" + a.emoji) ?? 0) -
        (firstAt.get(threadId + "\n" + b.emoji) ?? 0),
    );
}
