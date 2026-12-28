import { createHash } from "node:crypto";
import { agentRuns } from "@work-system/db/schema/agent-runs";
import { threads } from "@work-system/db/schema/conversations";
import type { CacheExportEntry } from "@work-system/protocol/cache";
import type { SidePassage } from "@work-system/protocol/side-history";
import { and, eq, isNull, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { type CommandContext, isAgentActor } from "../../registry.ts";
import { type Thread, visiblePost } from "../conversations/access.ts";
import { confirmedReplyPairs } from "./reply-pairs.ts";

const promptFields = {
  id: threads.id,
  channelId: threads.channelId,
  rootId: threads.rootId,
  parentThreadId: threads.parentThreadId,
  createdAt: threads.createdAt,
  editedAt: threads.editedAt,
  bodyEditedAt: threads.bodyEditedAt,
  syncRevision: threads.syncRevision,
};

// Both callers supply only answers that passed their live dependency checks.
// Require the same owner, posting scope and current completed attempt, even
// when a retry retained the original reservation and post IDs.
async function replayPairs(ctx: CommandContext, answerIds: string[]) {
  // Match the admission bound on context.assemble replayAnswerIds.
  if (
    !answerIds.length ||
    answerIds.length > 4096 ||
    isAgentActor(ctx.actor) ||
    ctx.pluginPosts
  )
    return [];
  const pairs = confirmedReplyPairs(ctx, { answerIds });
  const root = alias(threads, "replay_root");
  const answer = alias(threads, "replay_answer");
  const parent = alias(threads, "replay_parent");
  return ctx.db
    .select({
      prompt: promptFields,
      threadId: root.id,
      answerId: answer.id,
      runId: agentRuns.id,
      answerRevision: answer.syncRevision,
      answerEdited: answer.editedAt,
    })
    .from(pairs)
    .innerJoin(threads, eq(threads.id, pairs.promptId))
    .innerJoin(answer, eq(answer.id, pairs.answerId))
    .innerJoin(root, eq(root.id, pairs.threadId))
    .innerJoin(parent, eq(parent.id, threads.parentThreadId))
    .innerJoin(
      agentRuns,
      and(
        eq(agentRuns.answerId, answer.id),
        eq(agentRuns.workspaceId, ctx.actor.workspaceId),
        eq(agentRuns.ownerId, ctx.actor.memberId),
        eq(agentRuns.threadId, root.id),
        eq(agentRuns.retired, false),
        eq(agentRuns.state, "completed"),
      ),
    )
    .where(
      and(
        visiblePost(ctx.actor.memberId),
        eq(root.authorId, ctx.actor.memberId),
        eq(root.agentPostKind, "thread"),
        isNull(root.deletedAt),
        isNull(parent.deletedAt),
        eq(parent.channelId, threads.channelId),
        eq(root.channelId, threads.channelId),
        eq(root.rootId, threads.rootId),
        eq(answer.rootId, threads.rootId),
        sql`${root.id} = any(${threads.path}) and ${threads.path} = ${answer.path}`,
        sql`coalesce(${agentRuns.parentThreadId},${agentRuns.threadId}) = ${threads.parentThreadId}`,
      ),
    );
}

// Every eligible prompt has its own opaque version, independent of whether
// it has an answer. A different page can match it without revealing any
// off-page post ID, answer status or text.
function promptKey(
  ctx: CommandContext,
  threadId: string,
  p: Pick<Thread, keyof typeof promptFields>,
) {
  return createHash("sha256")
    .update(
      JSON.stringify([
        ctx.actor.workspaceId,
        ctx.actor.memberId,
        threadId,
        p.channelId,
        p.rootId,
        p.parentThreadId,
        p.id,
        p.createdAt,
        p.editedAt,
        p.bodyEditedAt,
        p.syncRevision,
      ]),
    )
    .digest("hex");
}

export async function annotateReplay(
  ctx: CommandContext,
  threadId: string,
  rows: readonly Thread[],
  entries: CacheExportEntry[],
) {
  if (isAgentActor(ctx.actor) || ctx.pluginPosts) return;
  const answers = new Map<string, { entry: CacheExportEntry; row: Thread }>();
  for (const [i, entry] of entries.entries()) {
    const row = rows[i];
    if (
      !row ||
      row.id !== entry.post.id ||
      row.deletedAt ||
      !row.isPrivate ||
      row.authorId !== ctx.actor.memberId ||
      !entry.post.parent_id ||
      entry.post.ai_thread_id !== threadId
    )
      continue;
    // A side's own first prompt is its root. Private edits can reset
    // editedAt to null, so only attest an untouched first revision.
    if (
      row.agentPostKind === "thread" &&
      row.id === threadId &&
      row.syncRevision === 1 &&
      !row.bodyEditedAt &&
      !row.sourceThreadId
    )
      entry.replayPromptKey = promptKey(ctx, threadId, row);
    if (row.agentPostKind === "prompt") {
      entry.replayPromptKey = promptKey(ctx, threadId, row);
      // Only the owner of this visible prompt needs the edit fact. Neither
      // a sync counter nor an answer timestamp proves a change to its body.
      if (row.bodyEditedAt && !row.sourceThreadId)
        entry.replayPromptEdited = true;
    }
    if (row.agentPostKind === "answer") answers.set(row.id, { entry, row });
  }
  for (const pair of await replayPairs(ctx, [...answers.keys()])) {
    const candidate = answers.get(pair.answerId);
    if (!candidate) continue;
    const { entry, row } = candidate;
    if (
      row.syncRevision === pair.answerRevision &&
      row.editedAt === pair.answerEdited &&
      pair.threadId === threadId &&
      entry.post.parent_id === pair.prompt.parentThreadId &&
      entry.post.channel_id === pair.prompt.channelId &&
      entry.rootId === pair.prompt.rootId
    )
      entry.replayPromptKey = promptKey(ctx, threadId, pair.prompt);
  }
}

// A pre-fix manifest can already have the two posts reversed. Return
// evidence only for its surviving frozen posts, never an item, a different
// revision, or another branch. Leave the manifest and its order untouched.
export async function frozenReplyPairs(
  ctx: CommandContext,
  history: SidePassage[],
) {
  const posts = new Map(
    history.flatMap((p) =>
      p.kind === "post" && p.authorId === ctx.actor.memberId
        ? [[p.postId, p] as const]
        : [],
    ),
  );
  const ids = [...posts.values()]
    .filter((p) => p.role === "assistant")
    .map((p) => p.postId);
  const result = [];
  const iso = (date: string | null) => date && new Date(date).toISOString();
  for (const pair of await replayPairs(ctx, ids)) {
    const prompt = posts.get(pair.prompt.id),
      answer = posts.get(pair.answerId);
    if (
      prompt?.role === "user" &&
      answer?.role === "assistant" &&
      prompt.sourceThreadId === pair.threadId &&
      answer.sourceThreadId === pair.threadId &&
      answer.runId === pair.runId &&
      prompt.createdAt === iso(pair.prompt.createdAt) &&
      answer.createdAt === prompt.createdAt &&
      prompt.revision === pair.prompt.syncRevision &&
      answer.revision === pair.answerRevision &&
      prompt.editedAt === iso(pair.prompt.editedAt) &&
      answer.editedAt === iso(pair.answerEdited)
    )
      result.push({ promptId: prompt.postId, answerId: answer.postId });
  }
  return result;
}
