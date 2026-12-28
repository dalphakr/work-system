import {
  conversationCommands,
  conversationThread,
} from "@work-system/protocol/conversations";
import { issueCommands } from "@work-system/protocol/projects";
import { z } from "zod";
import type { callCommand } from "../../api";
import type { Session } from "../../feature";
import { createUuid } from "../../uuid.ts";

const localPost = z.object({
  id: z.uuid(),
  channelId: z.string(),
  parentThreadId: z.string().optional(),
  body: z.string(),
  file_mentions: conversationThread.shape.file_mentions,
  teamMentions: conversationThread.shape.teamMentions,
  visibility: z.enum(["private", "public"]),
  sendToChannel: z.boolean(),
  issue: issueCommands.create.input
    .pick({ priority: true, status: true, dueDate: true })
    .optional(),
  createdAt: z.string(),
  state: z.enum(["pending", "synced", "failed"]),
  error: z.string().optional(),
});
export type LocalPost = z.output<typeof localPost>;
export const accountKey = (session: Session) =>
  JSON.stringify([session.workspace.id, session.member.id]);
const stores = new Map<string, Promise<IDBDatabase>>();
export const postChanged = "work-system:local-post-changed";

function open(session: Session) {
  const key = accountKey(session);
  const existing = stores.get(key);
  if (existing) return existing;
  const result = new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(`work-system:conversations:${key}`, 1);
    request.onupgradeneeded = () =>
      request.result.createObjectStore("posts", { keyPath: "id" });
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => {
      stores.delete(key);
      reject(request.error);
    };
  });
  stores.set(key, result);
  return result;
}
async function write(
  session: Session,
  change: (store: IDBObjectStore) => void,
) {
  const db = await open(session);
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction("posts", "readwrite");
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error ?? new Error("Local save failed."));
    change(tx.objectStore("posts"));
  });
  window.dispatchEvent(
    new CustomEvent(postChanged, { detail: accountKey(session) }),
  );
}
export async function localPosts(session: Session) {
  const db = await open(session);
  const request = db.transaction("posts").objectStore("posts").getAll();
  const raw = await new Promise<unknown>((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  return z
    .array(localPost)
    .parse(raw)
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
}
export async function enqueuePost(
  session: Session,
  input: Pick<
    LocalPost,
    | "body"
    | "file_mentions"
    | "teamMentions"
    | "channelId"
    | "parentThreadId"
    | "visibility"
    | "sendToChannel"
    | "issue"
  >,
) {
  const post: LocalPost = {
    ...input,
    id: createUuid(),
    createdAt: new Date().toISOString(),
    state: "pending",
  };
  await write(session, (store) => store.add(post));
  return post;
}
export async function dropLocal(session: Session, id: string) {
  await write(session, (store) => store.delete(id));
}
function setSyncResult(
  session: Session,
  id: string,
  state: LocalPost["state"],
  error?: string,
) {
  return write(session, (store) => {
    const request = store.get(id);
    request.onsuccess = () => {
      const current = localPost.safeParse(request.result);
      if (current.success && current.data.state !== "synced")
        store.put({ ...current.data, state, error });
    };
  });
}
type RecoveryReader = { session: Session; command: typeof callCommand };
type PostSender =
  | typeof callCommand
  | { current: () => RecoveryReader | undefined };

// Only this pre-dispatch cancellation is safe for another waiting reader to retry.
class RecoveryStopped extends Error {
  readonly post: LocalPost;
  constructor(post: LocalPost) {
    super("The conversation closed before sending.");
    this.post = post;
  }
}

type PostSync = { accepted: Promise<void>; reconciled: Promise<void> };
const activeSends = new Map<string, PostSync>();

function sendKey(session: Session, id: string) {
  return JSON.stringify([accountKey(session), id]);
}

export function discardFailedPost(session: Session, id: string) {
  if (activeSends.has(sendKey(session, id))) return;
  return write(session, (store) => {
    const request = store.get(id);
    request.onsuccess = () => {
      const current = localPost.safeParse(request.result);
      if (current.success && current.data.state === "failed") store.delete(id);
    };
  });
}

export function syncPost(
  session: Session,
  sender: PostSender,
  post: LocalPost,
  onSaved: () => Promise<void>,
  waitFor: keyof PostSync = "reconciled",
): Promise<void> {
  const key = sendKey(session, post.id);
  const sending = activeSends.get(key);
  if (sending) {
    return sending[waitFor].catch((error: unknown) => {
      if (!(error instanceof RecoveryStopped)) throw error;
      if (typeof sender !== "function" && !sender.current()) throw error;
      return syncPost(session, sender, error.post, onSaved, waitFor);
    });
  }
  const accepted = sendPost(session, sender, post);
  const reconciled = accepted.then(async () => {
    // Keep the same local row until active lists have read back the saved ID.
    await onSaved().catch(() => {});
    if (post.visibility === "private")
      await setSyncResult(session, post.id, "synced");
    else await dropLocal(session, post.id);
  });
  const result = { accepted, reconciled };
  activeSends.set(key, result);
  const clear = () => activeSends.delete(key);
  void reconciled.then(clear, clear);
  return result[waitFor];
}

async function sendPost(session: Session, sender: PostSender, post: LocalPost) {
  if (post.state === "failed") await setSyncResult(session, post.id, "pending");
  // Recovery may outlive a reader while IndexedDB commits the retry.
  const command =
    typeof sender === "function" ? sender : sender.current()?.command;
  if (!command) {
    if (post.state === "failed")
      await setSyncResult(session, post.id, "failed", post.error);
    throw new RecoveryStopped(post);
  }
  try {
    const access = {
      expectedMemberId: session.member.id,
      expectedWorkspaceId: session.workspace.id,
      visibility: post.visibility,
    } satisfies Pick<
      z.input<typeof issueCommands.create.input>,
      "expectedMemberId" | "expectedWorkspaceId" | "visibility"
    >;
    const input = {
      id: post.id,
      channelId: post.channelId,
      parentThreadId: post.parentThreadId,
      body: post.body,
      ...access,
    };
    if (post.issue)
      await command(issueCommands.create, { ...input, ...post.issue });
    else
      await command(conversationCommands.createThread, {
        ...input,
        file_mentions: post.file_mentions,
        sendToChannel: post.sendToChannel,
      });
  } catch (error) {
    await setSyncResult(
      session,
      post.id,
      "failed",
      error instanceof Error ? error.message : "Couldn't send.",
    );
    throw error;
  }
}

export async function recoverLocalPosts(
  current: () => RecoveryReader | undefined,
  onSaved: () => Promise<void>,
) {
  const session = current()?.session;
  if (!session) return;
  for (const post of await localPosts(session)) {
    if (post.state === "synced") continue;
    const reader = current();
    if (!reader) return;
    await syncPost(reader.session, { current }, post, onSaved).catch(() => {});
  }
}
