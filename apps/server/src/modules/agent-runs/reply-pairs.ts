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

// The timeline and its cursor select one authorized parent. Replay selects
// only already authorized answer IDs, possibly under many posting parents.
export function confirmedReplyPairs(
  ctx: CommandContext,
  selection: string | { answerIds: readonly string[] },
) {
  const parent = sql<string>`coalesce(${runs.parentThreadId},${runs.threadId})`;
  const scope = and(
    eq(runs.ownerId, ctx.actor.memberId),
    eq(runs.workspaceId, ctx.actor.workspaceId),
    typeof selection === "string"
      ? eq(parent, selection)
      : sql`${runs.answerId} = any(array(select jsonb_array_elements_text(${JSON.stringify(selection.answerIds)}::jsonb)))`,
  );
  const queue = ctx.db
    .select({
      promptId: sql<string>`${queuedPrompts.promptId}`.as("prompt_id"),
      answerId: runs.answerId,
      parentId: parent.as("posting_parent"),
      threadId: runs.threadId,
    })
    .from(queuedPrompts)
    .innerJoin(runs, eq(runs.id, queuedPrompts.runId))
    .where(and(scope, eq(queuedPrompts.threadId, runs.threadId)));
  const direct = ctx.db
    .select({
      promptId: sql<string>`${reservations.promptId}::text`.as("prompt_id"),
      answerId: runs.answerId,
      parentId: parent.as("posting_parent"),
      threadId: runs.threadId,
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
        eq(reservations.parentThreadId, parent),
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
      threadId: pairs.threadId,
    })
    .from(pairs)
    .innerJoin(prompt, eq(prompt.id, pairs.promptId))
    .innerJoin(answer, eq(answer.id, pairs.answerId))
    .where(
      and(
        eq(prompt.parentThreadId, pairs.parentId),
        eq(answer.parentThreadId, pairs.parentId),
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
