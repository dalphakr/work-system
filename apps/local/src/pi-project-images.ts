import { isDeepStrictEqual } from "node:util";
import {
  conversationCommands,
  maxAttachmentBytes,
} from "@work-system/protocol/conversations";
import { z } from "zod";
import { bodyAttachments } from "./agent-attachments.ts";
import type { ConversationCache } from "./conversation-cache.ts";
import { LocalError } from "./http.ts";
import type { PrivateStore, PrivateThread, Run } from "./private-store.ts";

const unavailable = () =>
  new LocalError("not_found", "Attachment unavailable.", 404);
const channel = z.object({ id: z.string(), projectId: z.string().nullable() });
const post = z.object({
  thread: z.object({
    id: z.string(),
    channelId: z.string(),
    body: z.string(),
    editedAt: z.string().nullable(),
    deletedAt: z.string().nullable(),
  }),
});

export type RequestedAttachment = {
  id: string;
  read: (name: string, input: unknown) => Promise<unknown>;
};
export async function projectAttachments(
  store: PrivateStore,
  cache: ConversationCache | undefined,
  thread: PrivateThread,
  run: Run,
  supportsImages: boolean,
  check: () => void,
  request?: RequestedAttachment,
) {
  const ids = request ? [request.id] : bodyAttachments(run.prompt);
  const lines: string[] = [];
  const images = [];
  if (!ids.length) return { lines, images: [] };
  if (!cache) throw unavailable();
  const currentCache = cache;
  const parents = [
    ...new Set(
      [
        thread.parentThreadId,
        run.parentThreadId,
        store.rootSynced(thread) ? thread.id : undefined,
        store.parentSyncState(run.promptId) === "synced"
          ? run.promptId
          : undefined,
      ].filter((id): id is string => !!id),
    ),
  ];
  async function snapshot(current: ConversationCache) {
    check();
    await current.authenticated();
    const location = channel.parse(
      await current.call("channel.get", { channelId: thread.channelId }),
    );
    if (
      location.id !== thread.channelId ||
      location.projectId !== (thread.projectId ?? null)
    )
      throw unavailable();
    const posts = [];
    for (const id of parents) {
      const { thread: parent } = post.parse(
        await current.call("thread.get", { threadId: id }),
      );
      if (
        parent.id !== id ||
        parent.channelId !== location.id ||
        parent.deletedAt
      )
        throw unavailable();
      posts.push(parent);
    }
    check();
    return posts;
  }
  const before = await snapshot(cache);
  if (ids.length > 10)
    throw new LocalError("invalid_attachment", "Too many attachments.");
  let verifyOriginal: (() => Promise<void>) | undefined;
  let remaining = maxAttachmentBytes;
  for (const id of ids) {
    const attachment = await store.attachments.piAttachment(
      id,
      !request,
      request?.read ?? cache.call,
      check,
      supportsImages,
      remaining,
    );
    if (request) {
      const info = attachment.info;
      verifyOriginal = async () => {
        const file = conversationCommands.attachment.output.parse(
          await request.read("attachment.get", { id }),
        );
        if (
          !file.ready ||
          file.id !== id ||
          file.name !== info.name ||
          file.size !== info.size ||
          (file.preview ?? "application/octet-stream") !== info.type
        )
          throw unavailable();
        if (!isDeepStrictEqual(before, await snapshot(currentCache)))
          throw unavailable();
      };
    }
    lines.push(JSON.stringify(attachment.info));
    remaining -= attachment.info.size;
    if (attachment.image) images.push(attachment.image);
  }
  if (!isDeepStrictEqual(before, await snapshot(cache))) {
    throw new LocalError(
      "conflict",
      "The parent post changed. Open it again.",
      409,
    );
  }
  return { lines, images, verifyOriginal };
}
