import { threads, transcriptTurns } from "@work-system/db/schema/conversations";
import { firstLine } from "@work-system/markdown/first-line";
import { and, eq, inArray } from "drizzle-orm";
import { rewriteConversationLinksForPreview } from "../../agent-private-links.ts";
import { delegatedRead } from "../../delegated-posts.ts";
import type { CommandContext } from "../../registry.ts";
import { hasVisibleContent, type Thread, visiblePost } from "./access.ts";

// Callers have already checked channel access for each reply on this page.
export async function replyParents(ctx: CommandContext, replies: Thread[]) {
  const result = new Map<
    string,
    {
      parentFirstLine: string;
      parentLocationKind: "thread" | "pull-request";
      parentBodyPending?: true;
    }
  >();
  const parentIds = new Set(
    replies.flatMap((r) => (r.parentThreadId ? [r.parentThreadId] : [])),
  );
  if (!parentIds.size) return result;
  const parents = await ctx.db
    .select({
      id: threads.id,
      channelId: threads.channelId,
      body: threads.body,
      speaker: transcriptTurns.speakerName,
      deletedAt: threads.deletedAt,
      type: threads.type,
      agentPostKind: threads.agentPostKind,
    })
    .from(threads)
    .leftJoin(transcriptTurns, eq(transcriptTurns.threadId, threads.id))
    .where(
      and(
        inArray(threads.channelId, [
          ...new Set(replies.map((r) => r.channelId)),
        ]),
        inArray(threads.id, [...parentIds]),
        delegatedRead(ctx)?.condition(),
        ctx.pluginPosts,
        visiblePost(ctx.actor.memberId),
        hasVisibleContent(ctx.actor.memberId),
      ),
    );
  const byId = new Map(parents.map((parent) => [parent.id, parent]));
  // 01 D-45: rewrite conversation links before the first line becomes plain text.
  const previews = await rewriteConversationLinksForPreview(
    ctx,
    parents.filter((parent) => !parent.deletedAt).map((parent) => parent.body),
  );
  for (const reply of replies) {
    const parent = reply.parentThreadId && byId.get(reply.parentThreadId);
    if (parent && parent.channelId === reply.channelId) {
      if (!parent.deletedAt) delegatedRead(ctx)?.record(parent.id, parent.body);
      const body = previews.get(parent.body) ?? parent.body;
      result.set(reply.id, {
        parentFirstLine: parent.deletedAt
          ? "This thread was deleted."
          : (parent.speaker ? `${parent.speaker} · ` : "") +
            firstLine(body, undefined, Number.POSITIVE_INFINITY),
        ...(!parent.deletedAt &&
          parent.agentPostKind === "thread" &&
          !parent.body.trim() && { parentBodyPending: true }),
        parentLocationKind:
          parent.type === "pr" && !parent.deletedAt ? "pull-request" : "thread",
      });
    }
  }
  return result;
}
