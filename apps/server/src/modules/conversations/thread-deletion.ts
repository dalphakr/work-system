import {
  notifications,
  savedThreads,
  threadMentions,
  threadReactions,
  threads,
} from "@work-system/db/schema/conversations";
import { deletedAttachments } from "@work-system/db/schema/deleted-attachments";
import { and, eq, isNull } from "drizzle-orm";
import type { CommandContext } from "../../registry.ts";
import { removePluginWidgetResults } from "../plugins/widget-results.ts";
import { emitThread, type Thread } from "./access.ts";
import { bindAttachments } from "./attachments.ts";
import { cancelAgentMentions } from "./cloud-agent-access.ts";

export async function deleteThreadContent(
  ctx: CommandContext,
  thread: Thread,
  deletedAt: string,
) {
  const [deleted] = await ctx.db
    .update(threads)
    .set({ body: "", deletedAt })
    .where(and(eq(threads.id, thread.id), isNull(threads.deletedAt)))
    .returning();
  if (!deleted) return false;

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
