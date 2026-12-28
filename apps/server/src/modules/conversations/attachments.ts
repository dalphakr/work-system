import { members } from "@work-system/db/schema/account";
import {
  attachmentParts,
  attachmentRefs,
  attachments,
  threads,
} from "@work-system/db/schema/conversations";
import { deletedAttachments } from "@work-system/db/schema/deleted-attachments";
import {
  attachmentChunkBytes,
  type ConversationThread,
  conversationCommands as c,
} from "@work-system/protocol/conversations";
import {
  and,
  eq,
  exists,
  inArray,
  isNotNull,
  isNull,
  or,
  sql,
} from "drizzle-orm";
import { fromMarkdown } from "mdast-util-from-markdown";
import { delegatedRead } from "../../delegated-posts.ts";
import {
  type CommandContext,
  CommandError,
  type Registry,
} from "../../registry.ts";
import { nearestAiRootId } from "../agent-runs/side-history.ts";
import {
  findThread,
  missing,
  type Thread,
  visibleChannel,
  visiblePost,
} from "./access.ts";

type Attachment = typeof attachments.$inferSelect;

const parseError = (message: string) =>
  new CommandError("invalid_input", message);
function previewType(data: Buffer): typeof attachments.$inferSelect.preview {
  if (data.subarray(0, 8).equals(Buffer.from("89504e470d0a1a0a", "hex")))
    return "image/png";
  if (data.subarray(0, 3).equals(Buffer.from("ffd8ff", "hex")))
    return "image/jpeg";
  if (["GIF89a", "GIF87a"].includes(data.toString("ascii", 0, 6)))
    return "image/gif";
  if (
    data.toString("ascii", 0, 4) === "RIFF" &&
    data.toString("ascii", 8, 12) === "WEBP"
  )
    return "image/webp";
  return null;
}
const expired = sql`${attachments.createdAt} < now() - interval '7 days'`;
function activeReader(ctx: CommandContext) {
  return ctx.db
    .select({ id: members.id })
    .from(members)
    .where(
      and(
        eq(members.id, ctx.actor.memberId),
        eq(members.workspaceId, ctx.actor.workspaceId),
        eq(members.active, true),
      ),
    );
}

async function workspaceAttachment(ctx: CommandContext, id: string) {
  const [file] = await ctx.db
    .select()
    .from(attachments)
    .where(
      and(
        eq(attachments.id, id),
        eq(attachments.workspaceId, ctx.actor.workspaceId),
        exists(activeReader(ctx)),
      ),
    );
  return file;
}

async function readablePosts(ctx: CommandContext, file: Attachment) {
  if (!file.threadId) return [];
  const posts = [file.threadId];
  if (file.agentThreadId) {
    const refs = await ctx.db
      .select({ postId: attachmentRefs.postId })
      .from(attachmentRefs)
      .where(eq(attachmentRefs.attachmentId, file.id))
      .orderBy(attachmentRefs.postId);
    posts.push(...refs.map(({ postId }) => postId));
  }
  const access = delegatedRead(ctx);
  await access?.check(posts);
  const visible: Thread[] = [];
  for (const id of posts) {
    if (access?.hidden(id)) continue;
    const post = await findThread(ctx, id);
    if (post && !post.deletedAt) visible.push(post);
  }
  return visible;
}

export async function listReadableAttachmentPosts(
  ctx: CommandContext,
  id: string,
) {
  const file = await workspaceAttachment(ctx, id);
  return file?.ready ? readablePosts(ctx, file) : [];
}

async function authorized(ctx: CommandContext, id: string) {
  const file = await workspaceAttachment(ctx, id);
  if (!file) missing();
  if (file.threadId) {
    const [post] = await readablePosts(ctx, file);
    if (!post) missing();
    delegatedRead(ctx)?.record(post.id, post.body);
  } else if (
    file.agentThreadId ||
    file.uploaderId !== ctx.actor.memberId ||
    Date.parse(file.createdAt) < Date.now() - 7 * 86400000
  )
    missing();
  return file;
}
function referenced(body: string) {
  const ids = new Set<string>();
  const parsed = fromMarkdown(body);
  function walk(node: typeof parsed | (typeof parsed.children)[number]) {
    if (
      node.type === "link" ||
      node.type === "image" ||
      node.type === "definition"
    ) {
      // A page is a viewer position; all pages reference the same original.
      const page = /#page=([1-9]\d*)$/.exec(node.url);
      const uri =
        page && Number.isSafeInteger(Number(page[1]))
          ? node.url.slice(0, page.index)
          : node.url;
      const match = /^attachment:\/\/([0-9a-f-]{36})$/i.exec(uri);
      if (match?.[1]) ids.add(match[1].toLowerCase());
    }
    if ("children" in node) for (const child of node.children) walk(child);
  }
  walk(parsed);
  return [...ids].sort();
}
// Resolve only references already present in these visible bodies. A pasted
// link never confers the destination post's access on the original.
export async function bodyAttachmentStates(
  ctx: CommandContext,
  posts: Pick<Thread, "id" | "body">[],
) {
  const scope = ctx.pluginPosts;
  const refs = new Map<string, string[]>();
  for (const post of posts) {
    if (refs.has(post.id) || !/attachment:\/\//i.test(post.body)) continue;
    const ids = referenced(post.body);
    if (ids.length) refs.set(post.id, ids);
  }
  type States = NonNullable<ConversationThread["attachmentStates"]>;
  const result = new Map<string, States>();
  // Member views and plugin projections can verify the source. A cloud
  // credential must not inherit disclosure from its connector's account.
  if (!refs.size || ctx.authenticatedMentionAgent) return result;
  const ids = [...new Set([...refs.values()].flat())];
  const readable = new Map<string, "ready" | "deleted">();
  const [member] = await activeReader(ctx);
  if (member) {
    // Use one array parameter even for a feed containing many pasted IDs.
    const live = await ctx.db
      .select({
        id: attachments.id,
        threadId: attachments.threadId,
        extra: attachmentRefs.postId,
        ownDraft: sql<boolean>`${attachments.threadId} is null and ${attachments.agentThreadId} is null and ${attachments.uploaderId}=${member.id} and not (${expired})`,
      })
      .from(attachments)
      .leftJoin(
        attachmentRefs,
        and(
          isNotNull(attachments.agentThreadId),
          eq(attachmentRefs.attachmentId, attachments.id),
        ),
      )
      .where(
        and(
          eq(attachments.workspaceId, ctx.actor.workspaceId),
          eq(attachments.ready, true),
          sql`${attachments.id} = any(${sql.param(ids)}::text[])`,
        ),
      );
    const removed = await ctx.db
      .select({
        id: deletedAttachments.attachmentId,
        threadId: deletedAttachments.threadId,
      })
      .from(deletedAttachments)
      .where(
        sql`${deletedAttachments.attachmentId} = any(${sql.param(ids)}::text[])`,
      );
    const origins = new Set<string>();
    for (const row of live) {
      if (row.threadId) {
        origins.add(row.threadId);
        if (row.extra) origins.add(row.extra);
      } else if (row.ownDraft && !scope) readable.set(row.id, "ready");
    }
    for (const row of removed) if (row.threadId) origins.add(row.threadId);
    const visible = new Set<string>();
    if (origins.size) {
      const candidates = await ctx.db
        .select({ id: threads.id, channelId: threads.channelId })
        .from(threads)
        .where(
          and(
            sql`${threads.id} = any(${sql.param([...origins])}::text[])`,
            isNull(threads.deletedAt),
            visiblePost(member.id),
            scope,
          ),
        );
      const channels = new Map<string, boolean>();
      for (const row of candidates) {
        if (!channels.has(row.channelId))
          channels.set(
            row.channelId,
            !!(await visibleChannel(ctx.db, ctx.actor, row.channelId)),
          );
        if (channels.get(row.channelId)) visible.add(row.id);
      }
    }
    for (const row of live)
      if (
        row.threadId &&
        (visible.has(row.threadId) || (row.extra && visible.has(row.extra)))
      )
        readable.set(row.id, "ready");
    for (const row of removed)
      if (row.threadId && visible.has(row.threadId))
        readable.set(row.id, "deleted");
  }
  for (const [post, ids] of refs)
    result.set(
      post,
      ids.map((id) => ({ id, status: readable.get(id) ?? "unavailable" })),
    );
  return result;
}

export async function bindAttachments(
  ctx: CommandContext,
  post: Thread,
  mode: "bind" | "retain" = "bind",
) {
  const ids = new Set(referenced(post.body));
  const postRefs = ctx.db
    .select({ id: attachmentRefs.attachmentId })
    .from(attachmentRefs)
    .where(eq(attachmentRefs.postId, post.id));
  // Serialize adding and removing references to the same original.
  const rows = await ctx.db
    .select()
    .from(attachments)
    .where(
      and(
        eq(attachments.workspaceId, ctx.actor.workspaceId),
        or(
          eq(attachments.threadId, post.id),
          inArray(attachments.id, postRefs),
          mode === "bind" && ids.size && post.authorId
            ? and(
                eq(attachments.uploaderId, post.authorId),
                inArray(attachments.id, [...ids]),
              )
            : undefined,
        ),
      ),
    )
    .orderBy(attachments.id)
    .for("update");
  if (!rows.length) return;
  const extra = new Set((await postRefs).map(({ id }) => id));
  const rootId =
    post.isPrivate && post.agentPostKind
      ? await nearestAiRootId(ctx, post.id)
      : null;
  const kept: Attachment[] = [];
  for (const file of rows) {
    const attached = file.threadId === post.id || extra.has(file.id);
    if (!ids.has(file.id)) {
      if (attached) await detachAttachment(ctx, post.id, file, rootId);
      continue;
    }
    if (!attached && !(await canAttach(ctx, post, file, rootId))) continue;
    if (
      !file.ready ||
      (!file.threadId && Date.parse(file.createdAt) < Date.now() - 7 * 86400000)
    )
      throw parseError("This upload is incomplete or has expired.");
    if (!file.threadId && file.agentOnly && !post.isPrivate)
      throw parseError(
        "Agent uploads must first be attached to a private post.",
      );
    kept.push(file);
  }
  if (kept.length > 10) throw parseError("You can attach up to 10 files.");
  for (const file of kept) {
    if (file.threadId && file.threadId !== post.id && !extra.has(file.id))
      await ctx.db
        .insert(attachmentRefs)
        .values({ attachmentId: file.id, postId: post.id })
        .onConflictDoNothing();
    if (!file.threadId || (rootId && !file.agentThreadId))
      await ctx.db
        .update(attachments)
        .set({
          threadId: file.threadId ?? post.id,
          agentThreadId: file.agentThreadId ?? rootId,
          agentOnly: file.agentOnly || !!rootId,
        })
        .where(eq(attachments.id, file.id));
  }
}

async function canAttach(
  ctx: CommandContext,
  post: Thread,
  file: Attachment,
  rootId: string | null,
) {
  if (file.uploaderId !== post.authorId) return false;
  if (file.agentThreadId) return file.agentThreadId === rootId;
  if (!file.threadId) return true;
  if (!rootId) return false;
  const primary = await findThread(ctx, file.threadId);
  return (
    primary?.isPrivate &&
    !primary.deletedAt &&
    !!primary.agentPostKind &&
    primary.authorId === post.authorId &&
    primary.channelId === post.channelId &&
    (await nearestAiRootId(ctx, primary.id)) === rootId
  );
}

async function detachAttachment(
  ctx: CommandContext,
  postId: string,
  file: Attachment,
  rootId: string | null,
) {
  if (file.threadId !== postId) {
    await ctx.db
      .delete(attachmentRefs)
      .where(
        and(
          eq(attachmentRefs.attachmentId, file.id),
          eq(attachmentRefs.postId, postId),
        ),
      );
    return;
  }
  const [replacement] = await ctx.db
    .select({ postId: attachmentRefs.postId })
    .from(attachmentRefs)
    .where(eq(attachmentRefs.attachmentId, file.id))
    .orderBy(attachmentRefs.postId)
    .limit(1);
  const agentThreadId = file.agentThreadId ?? rootId;
  if (replacement || agentThreadId) {
    // A mirror may change before its real prompt or answer reaches this server.
    await ctx.db
      .update(attachments)
      .set({
        threadId: replacement?.postId ?? null,
        agentThreadId,
        agentOnly: file.agentOnly || !!agentThreadId,
      })
      .where(eq(attachments.id, file.id));
    if (replacement)
      await ctx.db
        .delete(attachmentRefs)
        .where(
          and(
            eq(attachmentRefs.attachmentId, file.id),
            eq(attachmentRefs.postId, replacement.postId),
          ),
        );
  } else {
    await ctx.db.delete(attachments).where(eq(attachments.id, file.id));
  }
}
export function registerAttachments(registry: Registry) {
  registry.register(c.upload, async (input, ctx) => {
    if (
      (input.expectedMemberId &&
        input.expectedMemberId !== ctx.actor.memberId) ||
      (input.expectedWorkspaceId &&
        input.expectedWorkspaceId !== ctx.actor.workspaceId)
    )
      missing();
    const bytes = Buffer.from(input.data, "base64");
    if (
      bytes.toString("base64") !== input.data ||
      input.offset % attachmentChunkBytes !== 0 ||
      input.offset > input.size ||
      (input.offset === input.size && input.size !== 0) ||
      bytes.length !== Math.min(attachmentChunkBytes, input.size - input.offset)
    )
      throw parseError("Invalid attachment chunk.");
    if (!input.offset) {
      await ctx.db
        .delete(attachments)
        .where(and(isNull(attachments.threadId), expired));
      await ctx.db
        .insert(attachments)
        .values({
          id: input.id,
          workspaceId: ctx.actor.workspaceId,
          uploaderId: ctx.actor.memberId,
          name: input.name,
          size: input.size,
          agentOnly: !!ctx.actor.agentId,
          preview: previewType(bytes),
        })
        .onConflictDoNothing();
    }
    const [file] = await ctx.db
      .select()
      .from(attachments)
      .where(
        and(
          eq(attachments.id, input.id),
          eq(attachments.uploaderId, ctx.actor.memberId),
          eq(attachments.workspaceId, ctx.actor.workspaceId),
        ),
      )
      .for("update");
    if (!file || file.threadId) missing();
    // A concurrent first chunk can wait for the old row's deletion inside
    // INSERT. Recheck in the next snapshot, under the new row lock.
    if (!input.offset) {
      const [retired] = await ctx.db
        .select({ id: deletedAttachments.attachmentId })
        .from(deletedAttachments)
        .where(eq(deletedAttachments.attachmentId, input.id.toLowerCase()));
      if (retired) missing();
    }
    if (
      file.name !== input.name ||
      file.size !== input.size ||
      file.received < input.offset
    )
      throw new CommandError("conflict", "The upload position changed.", 409);
    if (file.received > input.offset || file.ready) {
      const [prior] = await ctx.db
        .select({ data: attachmentParts.data })
        .from(attachmentParts)
        .where(
          and(
            eq(attachmentParts.attachmentId, file.id),
            eq(attachmentParts.offset, input.offset),
          ),
        );
      if (prior?.data !== input.data)
        throw new CommandError(
          "conflict",
          "This chunk differs from the stored original.",
          409,
        );
      return { id: file.id, received: file.received, ready: file.ready };
    }
    await ctx.db.insert(attachmentParts).values({
      attachmentId: file.id,
      offset: input.offset,
      data: input.data,
    });
    const received = input.offset + bytes.length;
    const ready = received === input.size;
    await ctx.db
      .update(attachments)
      .set({ received, ready })
      .where(eq(attachments.id, file.id));
    return { id: file.id, received, ready };
  });
  registry.register(c.attachment, ({ id }, ctx) => authorized(ctx, id));
  registry.register(c.attachmentOrigin, async ({ id, fromPostId }, ctx) => {
    const posts = await listReadableAttachmentPosts(ctx, id);
    const origin = fromPostId
      ? posts.find((post) => post.id === fromPostId)
      : posts[0];
    if (!origin) missing();
    return { threadId: origin.id };
  });
  registry.register(c.download, async ({ id, offset }, ctx) => {
    const file = await authorized(ctx, id);
    if (!file.ready) throw parseError("Upload is incomplete.");
    const [part] = await ctx.db
      .select({ data: attachmentParts.data })
      .from(attachmentParts)
      .where(
        and(
          eq(attachmentParts.attachmentId, file.id),
          eq(attachmentParts.offset, offset),
        ),
      );
    return part ?? missing();
  });
}
