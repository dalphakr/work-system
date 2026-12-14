import { lockTarget } from "@work-system/db";
import { members } from "@work-system/db/schema/account";
import { channels, threads } from "@work-system/db/schema/conversations";
import { conversationGitHubAuthor } from "@work-system/protocol/conversations";
import { and, eq, isNotNull, isNull, sql } from "drizzle-orm";
import { z } from "zod";
import { type CommandContext, CommandError } from "../../registry.ts";
import { indexThreadBody } from "../../thread-body-parts.ts";
import { emitThread, missing } from "./access.ts";
import { onPost } from "./activity.ts";
import { bindAttachments } from "./attachments.ts";
import { deleteThreadContent } from "./thread-deletion.ts";

const inputSchema = z.object({
  id: z.string().min(1),
  parentThreadId: z.string().min(1),
  type: z.enum(["thread", "pr"]),
  sendToChannel: z.boolean().default(false),
  body: z.string(),
  createdAt: z.iso.datetime({ offset: true }),
  author: z.object({
    memberId: z.string().min(1).nullable(),
    github: conversationGitHubAuthor,
  }),
});

async function publicParent(
  ctx: CommandContext,
  parentThreadId: string,
  allowDeleted: boolean,
) {
  const [target] = await ctx.db
    .select({ parent: threads, channel: channels })
    .from(threads)
    .innerJoin(channels, eq(threads.channelId, channels.id))
    .where(
      and(
        eq(threads.id, parentThreadId),
        eq(channels.workspaceId, ctx.actor.workspaceId),
        eq(channels.type, "project"),
        eq(channels.archived, false),
        eq(threads.isPrivate, false),
        isNotNull(threads.publishedAt),
        allowDeleted ? undefined : isNull(threads.deletedAt),
        sql`not exists (
          select 1 from ${threads} ancestor
          where ancestor.id = any(${threads.path}) and ancestor.is_private
        )`,
      ),
    )
    .for("update", { of: lockTarget(threads) });
  if (!target?.channel.projectId || target.parent.type === "activity")
    missing();
  return target;
}

/** Persist a verified GitHub import in the caller's project transaction. */
export async function postGitHubReply(
  ctx: CommandContext,
  input: z.input<typeof inputSchema>,
): Promise<{ id: string; channelId: string }> {
  const post = inputSchema.parse(input);
  const { parent, channel } = await publicParent(
    ctx,
    post.parentThreadId,
    false,
  );
  if (post.author.memberId) {
    const [member] = await ctx.db
      .select({ id: members.id })
      .from(members)
      .where(
        and(
          eq(members.id, post.author.memberId),
          eq(members.workspaceId, ctx.actor.workspaceId),
        ),
      );
    if (!member) missing();
  }

  const [row] = await ctx.db
    .insert(threads)
    .values({
      id: post.id,
      channelId: channel.id,
      parentThreadId: parent.id,
      rootId: parent.rootId,
      path: [...parent.path, parent.id],
      type: post.type,
      sendToChannel: post.sendToChannel,
      authorId: post.author.memberId,
      githubAuthor: post.author.github,
      body: post.body,
      isPrivate: false,
      createdAt: post.createdAt,
      publishedAt: post.createdAt,
    })
    .onConflictDoNothing()
    .returning();
  if (!row) {
    const [existing] = await ctx.db
      .select()
      .from(threads)
      .where(eq(threads.id, post.id));
    if (
      !existing ||
      existing.isPrivate ||
      !existing.publishedAt ||
      existing.type !== post.type ||
      existing.channelId !== channel.id ||
      existing.parentThreadId !== parent.id ||
      existing.githubAuthor?.id !== post.author.github.id
    )
      throw new CommandError("conflict", "Message ID is unavailable.", 409);
    return { id: existing.id, channelId: existing.channelId };
  }

  await onPost(ctx, row, "created", channel);
  await emitThread(ctx, row, "thread.created");
  return { id: row.id, channelId: row.channelId };
}

const changeSchema = z.object({
  threadId: z.string().min(1),
  parentThreadId: z.string().min(1),
  author: z.object({
    githubId: z.string().min(1),
    memberId: z.string().min(1).nullable(),
  }),
  change: z.discriminatedUnion("kind", [
    z.object({
      kind: z.literal("edit"),
      body: z.string(),
      updatedAt: z.iso.datetime({ offset: true }),
    }),
    z.object({
      kind: z.literal("delete"),
      deletedAt: z.iso.datetime({ offset: true }),
    }),
  ]),
});

/** Apply a revision after the project has checked its remote binding and order in this transaction. */
export async function applyGitHubReplyChange(
  ctx: CommandContext,
  input: z.input<typeof changeSchema>,
): Promise<{ id: string; channelId: string; changed: boolean }> {
  const { threadId, parentThreadId, author, change } =
    changeSchema.parse(input);
  // Existing replies can change while their deleted parent remains a public placeholder.
  const { channel } = await publicParent(ctx, parentThreadId, true);
  const [post] = await ctx.db
    .select()
    .from(threads)
    .where(
      and(
        eq(threads.id, threadId),
        eq(threads.parentThreadId, parentThreadId),
        eq(threads.channelId, channel.id),
        eq(threads.type, "thread"),
        eq(threads.isPrivate, false),
        isNotNull(threads.publishedAt),
      ),
    )
    .for("update");
  if (
    !post ||
    (post.githubAuthor
      ? post.githubAuthor.id !== author.githubId
      : !author.memberId || post.authorId !== author.memberId)
  )
    missing();

  const result = { id: post.id, channelId: post.channelId };
  if (post.deletedAt) return { ...result, changed: false };
  if (change.kind === "delete") {
    const changed = await deleteThreadContent(ctx, post, change.deletedAt);
    return { ...result, changed };
  }
  if (post.body === change.body) return { ...result, changed: false };

  const editedAt = new Date(
    Math.max(
      Date.parse(change.updatedAt),
      Date.parse(post.publishedAt ?? post.createdAt) + 1,
    ),
  ).toISOString();
  const [updated] = await ctx.db
    .update(threads)
    .set({ body: change.body, editedAt })
    .where(eq(threads.id, post.id))
    .returning();
  if (!updated) missing();
  await indexThreadBody(ctx.db, updated.id, updated.body);
  await bindAttachments(ctx, updated, "retain");
  await onPost(ctx, updated, "edited", channel);
  await emitThread(ctx, updated, "thread.updated");
  return { ...result, changed: true };
}
