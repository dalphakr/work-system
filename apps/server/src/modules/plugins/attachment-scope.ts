import { conversationCommands } from "@work-system/protocol/conversations";
import type { CommandContext, Registry } from "../../registry.ts";
import { listReadableAttachmentPosts } from "../conversations/attachments.ts";
import type { verifiedView } from "./bridge.ts";
import { registered } from "./files.ts";
import { missing } from "./releases.ts";

async function readyMetadata(
  registry: Registry,
  ctx: CommandContext,
  id: string,
) {
  const file = conversationCommands.attachment.output.parse(
    await registered(
      registry,
      conversationCommands.attachment.name,
      { id },
      ctx,
    ),
  );
  if (!file.ready) throw missing();
  return file;
}
function target(file: Awaited<ReturnType<typeof readyMetadata>>) {
  return {
    attachmentId: file.id,
    name: file.name,
    size: file.size,
    resourceUri: `attachment://${file.id}`,
    writable: false as const,
    canComment: false as const,
    attachment: true as const,
  };
}
export async function postedAttachmentMetadata(
  registry: Registry,
  ctx: CommandContext,
  id: string,
  scope?: { channelId: string; threadId?: string },
) {
  const posts = await listReadableAttachmentPosts(ctx, id);
  if (
    !posts.some(
      (post) =>
        !scope ||
        (post.channelId === scope.channelId &&
          (!scope.threadId ||
            post.id === scope.threadId ||
            post.path.includes(scope.threadId))),
    )
  )
    throw missing();
  return readyMetadata(registry, ctx, id);
}
export async function attachmentTarget(
  ...args: Parameters<typeof postedAttachmentMetadata>
) {
  return target(await postedAttachmentMetadata(...args));
}
export async function readableAttachment(
  registry: Registry,
  ctx: CommandContext,
  t: Awaited<ReturnType<typeof verifiedView>>["t"],
  uri: string,
) {
  if (t.attachment?.resourceUri === uri) return t.attachment;
  if (!uri.startsWith("attachment://")) throw missing();
  const id = uri.slice("attachment://".length);
  if (!conversationCommands.attachment.input.safeParse({ id }).success)
    throw missing();
  // 07 PB-08: a file sent with window.openai.uploadFile stays unposted. The
  // attachment rules let only its uploader read it.
  if (!(await listReadableAttachmentPosts(ctx, id)).length)
    return target(await readyMetadata(registry, ctx, id));
  if (!t.channelId) throw missing();
  return attachmentTarget(registry, ctx, id, {
    channelId: t.channelId,
    threadId: t.threadId,
  });
}
