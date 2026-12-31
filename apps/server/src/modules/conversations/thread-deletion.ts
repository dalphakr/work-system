import {
  contextSegments,
  threadContexts,
} from "@work-system/db/schema/context";
import {
  notifications,
  savedThreads,
  threadMentions,
  threadReactions,
  threads,
  transcriptPosts,
  transcriptTopics,
  transcriptTurns,
} from "@work-system/db/schema/conversations";
import { deletedAttachments } from "@work-system/db/schema/deleted-attachments";
import { threadBodyParts } from "@work-system/db/schema/thread-directory";
import { and, eq, inArray, isNull, or } from "drizzle-orm";
import type { CommandContext } from "../../registry.ts";
import { removePluginWidgetResults } from "../plugins/widget-results.ts";
import { denied, emitThread, type Thread } from "./access.ts";
import { bindAttachments } from "./attachments.ts";
import { cancelAgentMentions } from "./cloud-agent-access.ts";
import { isTranscriptPost, personalSession } from "./transcript-views.ts";

async function withdrawTranscript(
  ctx: CommandContext,
  rootId: string,
  deletedAt: string,
) {
  const ids = ctx.db
    .select({ id: transcriptTurns.threadId })
    .from(transcriptTurns)
    .where(eq(transcriptTurns.rootId, rootId))
    .unionAll(
      ctx.db
        .select({ id: transcriptTopics.threadId })
        .from(transcriptTopics)
        .where(eq(transcriptTopics.rootId, rootId)),
    );
  // Keep the native path intact for later human replies. Only the generated
  // rows are tombstoned. The original and correction history cascade together.
  await ctx.db
    .update(threads)
    .set({ body: "", deletedAt })
    .where(and(eq(threads.rootId, rootId), inArray(threads.id, ids)));
  await ctx.db
    .delete(threadReactions)
    .where(inArray(threadReactions.threadId, ids));
  await ctx.db
    .delete(notifications)
    .where(inArray(notifications.threadId, ids));
  await ctx.db.delete(savedThreads).where(inArray(savedThreads.threadId, ids));
  await ctx.db
    .delete(threadBodyParts)
    .where(
      or(
        eq(threadBodyParts.threadId, rootId),
        inArray(threadBodyParts.threadId, ids),
      ),
    );
  await ctx.db
    .delete(threadContexts)
    .where(
      or(
        eq(threadContexts.threadId, rootId),
        inArray(threadContexts.threadId, ids),
      ),
    );
  await ctx.db
    .delete(contextSegments)
    .where(eq(contextSegments.rootId, rootId));
  await ctx.db
    .delete(transcriptPosts)
    .where(eq(transcriptPosts.rootId, rootId));
}

export async function deleteThreadContent(
  ctx: CommandContext,
  thread: Thread,
  deletedAt: string,
) {
  const generated = await isTranscriptPost(ctx, thread.id);
  if (
    generated &&
    (thread.parentThreadId ||
      thread.authorId !== ctx.actor.memberId ||
      !personalSession(ctx))
  )
    denied("Only the recorder can delete the whole transcription.");
  const [deleted] = await ctx.db
    .update(threads)
    .set({ body: "", deletedAt })
    .where(and(eq(threads.id, thread.id), isNull(threads.deletedAt)))
    .returning();
  if (!deleted) return false;
  if (generated) await withdrawTranscript(ctx, deleted.id, deletedAt);

  await ctx.db
    .delete(threadReactions)
    .where(eq(threadReactions.threadId, deleted.id));
  await ctx.db
    .delete(threadMentions)
    .where(eq(threadMentions.threadId, deleted.id));
  await bindAttachments(ctx, deleted);
  // A soft-deleted thread no longer supplies an authority for prior removals.
  await ctx.db
    .update(deletedAttachments)
    .set({ threadId: null })
    .where(eq(deletedAttachments.threadId, deleted.id));
  await removePluginWidgetResults(ctx, deleted.id);
  await ctx.db
    .delete(notifications)
    .where(eq(notifications.threadId, deleted.id));
  await ctx.db
    .delete(savedThreads)
    .where(eq(savedThreads.threadId, deleted.id));
  await cancelAgentMentions(ctx, { threadId: deleted.id });
  await emitThread(ctx, deleted, "thread.deleted");
  return true;
}
