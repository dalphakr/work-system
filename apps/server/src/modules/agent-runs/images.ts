import {
  attachmentRefs,
  attachments,
} from "@work-system/db/schema/conversations";
import type { RunLogItem } from "@work-system/protocol/agent-runs";
import { and, eq, inArray, isNotNull, or } from "drizzle-orm";
import type { CommandContext } from "../../registry.ts";

// Both callers have authorized this exact run answer. Additional references
// follow the same rules as attachment.read, without granting uploader access.
export async function boundImageIds(
  ctx: CommandContext,
  answerId: string,
  entries: RunLogItem[],
) {
  const ids = new Set(
    entries.flatMap((e) =>
      e.kind === "image" && e.detail.attachmentId
        ? [e.detail.attachmentId]
        : [],
    ),
  );
  if (!ids.size) return ids;
  const secondary = ctx.db
    .select({ id: attachmentRefs.attachmentId })
    .from(attachmentRefs)
    .where(eq(attachmentRefs.postId, answerId));
  const files = await ctx.db
    .select({ id: attachments.id })
    .from(attachments)
    .where(
      and(
        eq(attachments.workspaceId, ctx.actor.workspaceId),
        eq(attachments.ready, true),
        isNotNull(attachments.preview),
        inArray(attachments.id, [...ids]),
        or(
          eq(attachments.threadId, answerId),
          and(
            isNotNull(attachments.threadId),
            isNotNull(attachments.agentThreadId),
            inArray(attachments.id, secondary),
          ),
        ),
      ),
    );
  return new Set(files.map((f) => f.id));
}
