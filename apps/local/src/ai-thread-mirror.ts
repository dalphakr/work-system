import { readFile } from "node:fs/promises";
import { type CachePostLine, cachePostLine } from "@work-system/protocol/cache";
import { conversationCommands as c } from "@work-system/protocol/conversations";
import { conversationLines } from "./cache-conversation.ts";
import type { CacheMessage, ConversationCache } from "./conversation-cache.ts";
import { LocalError } from "./http.ts";
import type {
  PrivateStore,
  PrivateThread,
  RemotePost,
  Run,
} from "./private-store.ts";

type Remote = (name: string, input: unknown) => Promise<unknown>;

async function remotePosts(file: string, id: string, channelId: string) {
  const raw = await readFile(file, "utf8").catch(() => "");
  const lines: CachePostLine[] = [];
  for (const text of raw.split("\n")) {
    if (!text.trim()) continue;
    try {
      const found = cachePostLine.safeParse(JSON.parse(text));
      if (found.success) lines.push(found.data);
    } catch {}
  }
  const posts = new Map<string, RemotePost>();
  for (const line of conversationLines(lines, id, channelId)) {
    posts.set(line.id, {
      body: line.body,
      deleted: line.deleted,
      parentId: line.parent_id,
      author: line.author,
      agent: line.agent,
      visibility: line.visibility,
      postedAt: line.posted_at,
      ...(line.edited_at && { editedAt: line.edited_at }),
    });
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
    const posts = file
      ? await remotePosts(file, thread.id, thread.channelId)
      : new Map<string, RemotePost>();
    if (!store.hasThread(thread.id)) continue;
    // Older versions mirrored the entire outer file. Remove incorrectly
    // attributed copies before inserting the same ID under its real owner.
    if (posts.size) {
      const discard = store.db.prepare(
        "DELETE FROM remote_replies WHERE id IN (SELECT value FROM json_each(?)) AND thread_id<>?",
      );
      discard.run(JSON.stringify([...posts.keys()]), thread.id);
    }
    const root = posts.get(thread.id);
    if (!root || root.deleted) {
      // Missing permissions are not evidence of deletion. Remove only the
      // downloaded replies, never a local run or an unacknowledged change.
      store.mirrorRemote(thread.id, new Map());
      if (!root) {
        if (file || !(await cache.channelDirPath(thread.channelId))) continue;
        const missing = await remote(c.getThread.name, {
          threadId: thread.id,
        }).then(
          () => false,
          (error: unknown) =>
            error instanceof LocalError && error.status === 404,
        );
        if (!missing) continue;
        // A 404 also hides revoked channels. Verify that the channel is
        // still readable before accepting a hard deletion of the root.
        if (cache.workspace) {
          const channel = await remote(c.getChannel.name, {
            channelId: thread.channelId,
          }).catch(() => null);
          if (
            !channel ||
            typeof channel !== "object" ||
            !("id" in channel) ||
            channel.id !== thread.channelId
          )
            continue;
        }
      }
      if (
        store.hasThread(thread.id) &&
        !store.db
          .prepare(
            "SELECT 1 FROM outbox WHERE synced=0 AND ? IN (id,json_extract(data,'$.aiThreadId'),json_extract(data,'$.parentThreadId')) LIMIT 1",
          )
          .get(thread.id)
      )
        store.deleteThread(thread.id);
      continue;
    }
    store.mirrorRemote(thread.id, posts);
  }
}

// Work from the authenticated export obtained for this action, not the
// background mirror. A missing/foreign row cannot authorize its old local
// contents, and a pending local edit must not be overwritten by an older echo.
export function reconcileAuthenticated(
  store: PrivateStore,
  thread: PrivateThread,
  messages: readonly CacheMessage[],
  owner: string,
  current?: Run,
) {
  const byId = new Map(messages.map((m) => [m.metadata.thread_id, m]));
  const posts = new Map<
    string,
    Pick<RemotePost, "body" | "deleted" | "editedAt">
  >();
  for (const run of store.harnessHistory(thread.id).runs) {
    const retry =
      run.id === current?.id &&
      !!store.db
        .prepare("SELECT 1 FROM run_retries WHERE new_id=?")
        .get(run.id);
    if (!run.endedAt && !retry) continue;
    for (const id of [run.promptId, run.answerId]) {
      if (store.parentSyncState(id) !== "synced") continue;
      const m = byId.get(id),
        prompt = id === run.promptId;
      const parent =
        id === thread.id
          ? thread.parentThreadId
          : (run.parentThreadId ?? thread.id);
      if (
        !m ||
        m.metadata.author !== owner ||
        m.role !== (prompt ? "user" : "assistant") ||
        m.metadata.parent_id !== parent ||
        m.metadata.shared_from
      )
        continue;
      const body = m.content.map((c) => c.text).join("\n");
      if (prompt && !body.trim()) continue;
      posts.set(id, { body, deleted: false, editedAt: m.metadata.edited_at });
    }
    if (
      retry &&
      store.parentSyncState(run.promptId) === "synced" &&
      posts.get(run.promptId)?.body !== run.prompt
    )
      throw new LocalError(
        "prompt_unavailable",
        "The original prompt changed. Send a new request.",
        409,
      );
  }
  const changed = store.transaction(() =>
    store.reconcilePosts(thread.id, posts, true),
  );
  if (changed) {
    thread.sessionId = null;
    store.onChange?.();
  }
  return changed;
}
