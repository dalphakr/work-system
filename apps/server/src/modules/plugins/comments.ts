import { user } from "@work-system/db/schema/account";
import { threads } from "@work-system/db/schema/conversations";
import { fileCommentAnchors } from "@work-system/db/schema/file-comments";
import { pluginThreadOrigins } from "@work-system/db/schema/plugins";
import { firstLine } from "@work-system/markdown/first-line";
import { conversationCommands as c } from "@work-system/protocol/conversations";
import {
  fileAnchor,
  fileCommentCommands,
} from "@work-system/protocol/file-comments";
import type { pluginCommands } from "@work-system/protocol/plugins";
import { and, asc, count, eq, inArray, isNull, sql } from "drizzle-orm";
import type { z } from "zod";
import {
  type CommandContext,
  CommandError,
  type Registry,
} from "../../registry.ts";
import { visiblePost } from "../conversations/access.ts";
import { cloudAgentAuthors } from "../conversations/cloud-agent-access.ts";
import { verifiedView } from "./bridge.ts";
import { registered } from "./files.ts";
import { forbidden } from "./releases.ts";
import { threadPluginOrigins } from "./thread-origins.ts";

type RecordView = {
  id: string;
  body: string;
  authorId: string | null;
  githubAuthor?: typeof threads.$inferSelect.githubAuthor;
  createdAt: string;
  isPrivate: boolean;
};
async function response(ctx: CommandContext, rows: RecordView[]) {
  const ids = rows.map((r) => r.id);
  if (!ids.length) return [];
  const anchors = await ctx.db
    .select()
    .from(fileCommentAnchors)
    .where(inArray(fileCommentAnchors.threadId, ids));
  const sources = await threadPluginOrigins(ctx, ids);
  const authorRows = await ctx.db
    .select({
      id: threads.id,
      userName: user.name,
      authorAgent: threads.authorAgent,
      authorCloudAgentId: threads.authorCloudAgentId,
      githubAuthor: threads.githubAuthor,
    })
    .from(threads)
    .leftJoin(user, eq(user.id, threads.authorId))
    .where(inArray(threads.id, ids));
  const authors = new Map(authorRows.map((row) => [row.id, row]));
  const cloudAgentAuthor = await cloudAgentAuthors(
    ctx,
    authorRows.map((row) => row.authorCloudAgentId),
  );
  const replies = await ctx.db
    .select({ parent: threads.parentThreadId, n: count() })
    .from(threads)
    .where(
      and(
        inArray(threads.parentThreadId, ids),
        visiblePost(ctx.actor.memberId),
        isNull(threads.deletedAt),
      ),
    )
    .groupBy(threads.parentThreadId);
  return rows.map((r) => {
    const anchor = anchors.find((a) => a.threadId === r.id);
    const author = authors.get(r.id);
    const agentName = cloudAgentAuthor(
      author?.authorCloudAgentId,
      author?.authorAgent ?? null,
    ).authorAgent;
    const github = r.authorId ? null : (r.githubAuthor ?? author?.githubAuthor);
    const authorName =
      agentName?.trim() ||
      author?.userName?.trim() ||
      github?.login?.trim() ||
      null;
    return {
      id: r.id,
      authorId: r.authorId,
      authorName,
      githubAuthor: r.authorId ? null : r.githubAuthor,
      body: r.body,
      createdAt: new Date(r.createdAt).toISOString(),
      isPrivate: r.isPrivate,
      firstLine: firstLine(r.body),
      replyCount: replies.find((p) => p.parent === r.id)?.n ?? 0,
      anchor: anchor ? fileAnchor.parse(anchor.anchor) : null,
      viaPlugin: sources.get(r.id)?.displayName ?? null,
    };
  });
}
export async function listComments(
  registry: Registry,
  ctx: CommandContext,
  {
    viewId,
    workingCopyCommentPath,
  }: z.output<typeof pluginCommands.commentsList.input>,
) {
  const { input, t } = await verifiedView(registry, ctx, viewId);
  let channelId = t.channelId;
  if (workingCopyCommentPath !== undefined) {
    if (
      !t.file ||
      input.entrypoint !== "file" ||
      input.fileSource !== "local" ||
      input.ref ||
      input.parentViewId
    )
      throw forbidden();
    const result = fileCommentCommands.get.output.parse(
      await registered(
        registry,
        fileCommentCommands.get.name,
        {
          projectId: t.file.projectId,
          path: workingCopyCommentPath,
        },
        ctx,
      ),
    );
    channelId = result.channelId ?? undefined;
    await verifiedView(registry, ctx, viewId);
  }
  if (t.attachment) return { comments: [] };
  if (!t.file) throw forbidden();
  if (!channelId) return { comments: [] };
  const rows = await ctx.db
    .select({
      id: threads.id,
      authorId: threads.authorId,
      githubAuthor: threads.githubAuthor,
      body: threads.body,
      createdAt: sql<string>`coalesce(${threads.publishedAt},${threads.createdAt})`,
      isPrivate: threads.isPrivate,
    })
    .from(threads)
    .where(
      and(
        eq(threads.channelId, channelId),
        isNull(threads.parentThreadId),
        isNull(threads.deletedAt),
        visiblePost(ctx.actor.memberId),
      ),
    )
    .orderBy(
      asc(sql`coalesce(${threads.publishedAt},${threads.createdAt})`),
      asc(threads.id),
    );
  return { comments: await response(ctx, rows) };
}
export async function createComment(
  registry: Registry,
  ctx: CommandContext,
  input: z.output<typeof pluginCommands.commentsCreate.input>,
) {
  const view = await verifiedView(registry, ctx, input.viewId);
  const file = view.t.file;
  if (!file?.canComment) throw forbidden();
  const address = { projectId: file.projectId, path: file.path };
  // Comment writes use project membership for both local and remote file views.
  const { channelId } = fileCommentCommands.ensure.output.parse(
    await registered(registry, fileCommentCommands.ensure.name, address, ctx),
  );
  if (input.requestId) {
    await ctx.db.execute(
      sql`select pg_advisory_xact_lock(hashtextextended(${`plugin-comment:${input.requestId}`},0))`,
    );
    const [prior] = await ctx.db
      .select({ source: pluginThreadOrigins.pluginName })
      .from(threads)
      .leftJoin(
        pluginThreadOrigins,
        eq(pluginThreadOrigins.threadId, threads.id),
      )
      .where(eq(threads.id, input.requestId));
    if (prior && prior.source !== view.name)
      throw new CommandError("conflict", "Comment ID is already in use.", 409);
  }
  const anchor =
    input.anchor && "plugin" in input.anchor
      ? { ...input.anchor, plugin: view.name }
      : input.anchor;
  const result = c.createThread.output.parse(
    await registered(
      registry,
      c.createThread.name,
      {
        channelId,
        file: address,
        body: input.body,
        file_mentions: input.file_mentions,
        id: input.requestId,
        fileAnchor: anchor,
        visibility: input.isPrivate ? "private" : "public",
      },
      ctx,
    ),
  );
  await ctx.db
    .insert(pluginThreadOrigins)
    .values({
      threadId: result.id,
      pluginName: view.name,
      displayName: view.displayName,
    })
    .onConflictDoNothing();
  const [comment] = await response(ctx, [result]);
  if (!comment) throw new Error("Comment was not created");
  return comment;
}
