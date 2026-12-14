import { workspaces } from "@work-system/db/schema/account";
import { threads } from "@work-system/db/schema/conversations";
import { fileThreadActivity } from "@work-system/db/schema/file-activity";
import { fileChannels } from "@work-system/db/schema/file-comments";
import { and, eq, isNull, ne } from "drizzle-orm";
import type { CommandContext } from "../../registry.ts";
import { fileParents } from "./parents.ts";

export async function recordFileActivity(
  ctx: CommandContext,
  thread: typeof threads.$inferSelect,
  action: string,
) {
  if (
    thread.parentThreadId ||
    thread.isPrivate ||
    !thread.publishedAt ||
    thread.type === "activity" ||
    !thread.channelId.startsWith("fc-")
  )
    return;
  const target = { channelId: fileThreadActivity.channelId };
  const where = eq(fileThreadActivity.threadId, thread.id);
  let parents: { channelId: string }[];
  switch (action) {
    case "thread.created":
    case "thread.published": {
      // Hold the same row used to sequence committed events before checking for
      // another visible root. Two simultaneous publications must wake the path once.
      await ctx.db
        .select({ id: workspaces.id })
        .from(workspaces)
        .where(eq(workspaces.id, ctx.actor.workspaceId))
        .for("no key update");

      const [file] = await ctx.db
        .select()
        .from(fileChannels)
        .where(eq(fileChannels.channelId, thread.channelId));
      if (!file || thread.deletedAt) return;
      const [another] = await ctx.db
        .select({ id: threads.id })
        .from(threads)
        .where(
          and(
            eq(threads.channelId, file.channelId),
            ne(threads.id, thread.id),
            isNull(threads.parentThreadId),
            isNull(threads.deletedAt),
            eq(threads.isPrivate, false),
          ),
        )
        .limit(1);
      if (!another)
        await ctx.emit(
          "fileChannel.created",
          {
            projectId: file.projectId,
            path: file.path,
            channelId: file.channelId,
          },
          { type: "project", id: file.projectId },
        );

      const destinations = await fileParents(ctx, file);
      if (!destinations.length) return;
      const postedAt = new Date(thread.publishedAt);
      parents = await ctx.db
        .insert(fileThreadActivity)
        .values(
          destinations.map(({ id }) => ({
            channelId: id,
            threadId: thread.id,
            postedAt,
          })),
        )
        .onConflictDoNothing()
        .returning(target);
      break;
    }
    case "thread.updated":
      parents = await ctx.db
        .select(target)
        .from(fileThreadActivity)
        .where(where);
      break;
    case "thread.deleted":
      parents = await ctx.db
        .delete(fileThreadActivity)
        .where(where)
        .returning(target);
      break;
    default:
      return;
  }
  for (const { channelId } of parents)
    await ctx.emit(
      "fileChannel.activityChanged",
      { channelId },
      { type: "channel", id: channelId },
    );
}
