import { readFile } from "node:fs/promises";
import { cachePostLine } from "@work-system/protocol/cache";
import { conversationCommands as c } from "@work-system/protocol/conversations";
import type { ConversationCache } from "./conversation-cache.ts";
import { LocalError } from "./http.ts";
import type { PrivateStore, RemotePost } from "./private-store.ts";

type Remote = (name: string, input: unknown) => Promise<unknown>;

async function remotePosts(file: string) {
  const raw = await readFile(file, "utf8").catch(() => "");
  const posts = new Map<string, RemotePost>();
  for (const text of raw.split("\n")) {
    if (!text.trim()) continue;
    try {
      const found = cachePostLine.safeParse(JSON.parse(text));
      if (found.success)
        posts.set(found.data.id, {
          body: found.data.body,
          deleted: found.data.deleted,
          parentId: found.data.parent_id,
          author: found.data.author,
          agent: found.data.agent,
          visibility: found.data.visibility,
          postedAt: found.data.posted_at,
        });
    } catch {}
  }
  return posts;
}

/**
 * 04 13-8: after the session cache is corrected, edits, deletions and
 * publications made on another device and other members' replies reach this
 * device's local conversation store. Posts with a local change that was not
 * uploaded yet keep the local text. The server keeps whichever text was
 * written later when that upload arrives.
 */
export async function mirrorAiThreads(
  store: PrivateStore,
  cache: ConversationCache,
  remote: Remote,
) {
  for (const thread of store.list()) {
    if (!store.rootSynced(thread)) continue;
    const file = await cache.threadFilePath(thread.id);
    if (file) {
      store.mirrorRemote(thread.id, await remotePosts(file));
      continue;
    }
    // A deleted root leaves the cache. A channel that is not cached says nothing.
    if (!(await cache.channelDirPath(thread.channelId))) continue;
    const deleted = await remote(c.getThread.name, {
      threadId: thread.id,
    }).then(
      () => false,
      (error: unknown) => error instanceof LocalError && error.status === 404,
    );
    if (deleted) store.deleteThread(thread.id);
  }
}
