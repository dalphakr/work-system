import {
  queuedPrompts,
  agentRuns as runs,
} from "@work-system/db/schema/agent-runs";
import { threads } from "@work-system/db/schema/conversations";
import {
  pluginThreadOrigins as origins,
  pluginPromptRequests as reservations,
} from "@work-system/db/schema/plugins";
import { and, eq, isNull, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import type { CommandContext } from "../../registry.ts";

// Use this same relation for the timeline order and its cursor. The caller authorizes the parent.
export function confirmedReplyPairs(
  ctx: CommandContext,
  parentThreadId: string,
) {
  const parent = sql<string>`coalesce(${runs.parentThreadId},${runs.threadId})`;
  const scope = and(
    eq(runs.ownerId, ctx.actor.memberId),
    eq(runs.workspaceId, ctx.actor.workspaceId),
    eq(parent, parentThreadId),
  );
  const queue = ctx.db
    .select({
      promptId: sql<string>`${queuedPrompts.promptId}`.as("prompt_id"),
      answerId: runs.answerId,
    })
    .from(queuedPrompts)
    .innerJoin(runs, eq(runs.id, queuedPrompts.runId))
    .where(and(scope, eq(queuedPrompts.threadId, runs.threadId)));
  const direct = ctx.db
    .select({
      promptId: sql<string>`${reservations.promptId}::text`.as("prompt_id"),
      answerId: runs.answerId,
    })
    .from(reservations)
    .innerJoin(
      runs,
      and(
        eq(runs.id, reservations.turnRunId),
        eq(runs.answerId, reservations.turnAnswerId),
      ),
    )
    .innerJoin(
      origins,
      and(
        eq(origins.threadId, sql`${reservations.promptId}::text`),
        eq(origins.pluginId, reservations.pluginId),
      ),
    )
    .where(
      and(
        scope,
        eq(reservations.turnBound, true),
        eq(reservations.parentThreadId, parentThreadId),
        eq(reservations.threadId, runs.threadId),
        eq(reservations.memberId, runs.ownerId),
        eq(reservations.workspaceId, runs.workspaceId),
      ),
    );
  const pairs = queue.unionAll(direct).as("turn_sources");
  const prompt = alias(threads, "turn_prompt"),
    answer = alias(threads, "turn_answer");
  return ctx.db
    .select({
      promptId: sql<string>`${prompt.id}`.as("prompt_id"),
      answerId: sql<string>`${answer.id}`.as("answer_id"),
    })
    .from(pairs)
    .innerJoin(prompt, eq(prompt.id, pairs.promptId))
    .innerJoin(answer, eq(answer.id, pairs.answerId))
    .where(
      and(
        eq(prompt.parentThreadId, parentThreadId),
        eq(answer.parentThreadId, parentThreadId),
        eq(prompt.channelId, answer.channelId),
        eq(prompt.createdAt, answer.createdAt),
        eq(prompt.authorId, ctx.actor.memberId),
        eq(answer.authorId, ctx.actor.memberId),
        eq(prompt.agentPostKind, "prompt"),
        eq(answer.agentPostKind, "answer"),
        isNull(prompt.authorAgent),
        eq(prompt.isPrivate, true),
        eq(answer.isPrivate, true),
        isNull(prompt.deletedAt),
        isNull(answer.deletedAt),
      ),
    )
    .as("confirmed_reply_pairs");
}
