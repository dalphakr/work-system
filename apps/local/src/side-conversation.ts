import { z } from "zod";
import type { CacheMessage, ConversationCache } from "./conversation-cache.ts";
import { LocalError } from "./http.ts";
import type { PrivateStore, PrivateThread, Run } from "./private-store.ts";

const passage = z.object({
  postId: z.string(),
  authorId: z.string().optional(),
  createdAt: z.string().optional(),
  role: z.enum(["user", "assistant"]),
  text: z.string(),
});
type Passage = z.infer<typeof passage>;
const postRef = z.object({
  kind: z.literal("post"),
  postId: z.uuid(),
  text: z.string(),
});
const itemRef = z.object({
  kind: z.literal("item"),
  runId: z.uuid(),
  seq: z.number().int().positive(),
  revision: z.number().int().positive(),
});
export const sideManifest = z.object({
  parentAiThreadId: z.uuid(),
  baseRunId: z.uuid().nullable(),
  beforePromptId: z.uuid().optional(),
  history: z.array(z.discriminatedUnion("kind", [postRef, itemRef])),
});
export const sideBoundary = z.object({
  manifest: sideManifest.optional(),
  parentAiThreadId: z.uuid(),
  runId: z.string().nullable(),
  history: z.array(passage),
  parentHarness: z.enum(["codex", "claude", "work-system"]).nullable(),
  parentSessionId: z.string().nullable(),
  completedTurnId: z.string().nullable(),
  activeRunId: z.string().nullable(),
  eventCursor: z.number(),
  activeHistory: z.array(passage),
});
export type SideBoundary = z.infer<typeof sideBoundary>;

// A device without the native session restores only references authorized by the server now.
export async function remoteConversation(
  cache: ConversationCache,
  id: string,
  channelId: string,
) {
  return cache.serial(async () => {
    await cache.authenticated();
    // 04 13-13: if the file is missing or channel.json is still syncing, fetch
    // from the server into the cache before reading history.
    const root = await cache.cacheThread(id);
    if (
      !root ||
      root.id !== id ||
      root.channelId !== channelId ||
      root.deletedAt ||
      root.authorId !== cache.owner
    )
      throw new LocalError(
        "not_found",
        "This private conversation is unavailable.",
        404,
      );
    let side: SideBoundary | undefined;
    if (root.parentThreadId) {
      const result = z
        .object({
          side: z
            .object({
              parentAiThreadId: z.uuid(),
              baseRunId: z.uuid().nullable(),
              history: z.array(passage),
            })
            .nullable(),
        })
        .parse(
          await cache.call("aiThread.getSideHistory", { aiThreadId: id }),
        ).side;
      if (result)
        side = {
          parentAiThreadId: result.parentAiThreadId,
          runId: result.baseRunId,
          history: result.history,
          parentHarness: null,
          parentSessionId: null,
          completedTurnId: null,
          activeRunId: null,
          eventCursor: 0,
          activeHistory: [],
        };
    }
    return { root, side, messages: await cache.history(id) };
  });
}

export function completedHistory(runs: Run[]): Passage[] {
  return runs.flatMap((r) => [
    { postId: r.promptId, role: "user" as const, text: r.prompt },
    ...(r.state === "completed" && r.answer
      ? [{ postId: r.answerId, role: "assistant" as const, text: r.answer }]
      : []),
  ]);
}

export function cachedHistory(messages: CacheMessage[]): Passage[] {
  return messages.map((m) => ({
    postId: m.metadata.thread_id,
    role: m.role,
    authorId: m.metadata.author,
    createdAt: m.metadata.posted_at,
    text: m.content.map((part) => part.text).join("\n"),
  }));
}

type HistoryPart = {
  at: number;
  history: Passage;
  ref: z.output<typeof postRef> | z.output<typeof itemRef>;
};
function postPart(history: Passage, createdAt: string): HistoryPart {
  return {
    at: Date.parse(createdAt),
    history,
    ref: { kind: "post", postId: history.postId, text: history.text },
  };
}

function runParts(store: PrivateStore, run: Run): HistoryPart[] {
  const parts = [
    postPart(
      { postId: run.promptId, role: "user", text: run.prompt },
      run.postCreatedAt ?? run.createdAt,
    ),
  ];
  const items = store.delivery.completedReferences(run.id);
  const answer = run.state === "completed" && run.answer;
  const lastMessage = items.findLast((item) => item.kind === "message");
  for (const item of items) {
    // The final message also has a durable answer post. An earlier commentary
    // with identical text is still a distinct completed item.
    if (answer && item === lastMessage && item.text === answer) continue;
    parts.push({
      at: Date.parse(item.finishedAt),
      history: { postId: run.answerId, role: "assistant", text: item.text },
      ref: {
        kind: "item",
        runId: run.id,
        seq: item.seq,
        revision: item.revision,
      },
    });
  }
  if (answer)
    parts.push(
      postPart(
        { postId: run.answerId, role: "assistant", text: answer },
        run.endedAt ?? run.createdAt,
      ),
    );
  return parts;
}
// Cache timestamps place other members' posts among the local events. Keep the
// native completion order even if the device clock moved during a turn.
function withCachedPosts(local: HistoryPart[], posts: HistoryPart[]) {
  if (!posts.length) return local;
  const cached = [
    ...new Map(posts.map((part) => [part.history.postId, part])).values(),
  ].sort((a, b) => a.at - b.at);
  const result: HistoryPart[] = [];
  let next = 0;
  for (const entry of local) {
    while (next < cached.length) {
      const post = cached[next];
      if (!post || post.at > entry.at) break;
      result.push(post);
      next++;
    }
    result.push(entry);
  }
  return result.concat(cached.slice(next));
}
export function captureBoundary(
  store: PrivateStore,
  parent: PrivateThread,
  cache: CacheMessage[],
): SideBoundary {
  const { runs, unstarted } = store.harnessHistory(parent.id);
  const latest = runs.at(-1);
  const completed = runs.findLast((r) => r.state === "completed");
  const active = latest && !latest.endedAt ? latest : undefined;
  const inherited = parent.side?.history ?? [];
  const localIds = new Set(runs.flatMap((r) => [r.promptId, r.answerId]));
  const posts = cachedHistory(cache)
    .filter(
      (p) =>
        !localIds.has(p.postId) &&
        !unstarted.has(p.postId) &&
        (p.postId !== parent.id || !!parent.side || !runs.length),
    )
    .map((p) => postPart(p, p.createdAt ?? parent.createdAt));
  const local: HistoryPart[] = [];
  const activeHistory: Passage[] = [];
  const boundaryIndex = completed ? runs.indexOf(completed) : -1;
  for (const [index, run] of runs.entries()) {
    const rows = runParts(store, run);
    for (const row of rows) {
      local.push(row);
      if (index > boundaryIndex) activeHistory.push(row.history);
    }
  }
  const parts = withCachedPosts(local, posts);
  const cursor = active ? store.events.lastSequence(active.id) : 0;
  return {
    manifest: {
      parentAiThreadId: parent.id,
      baseRunId: latest?.id ?? null,
      history: parts.map((p) => p.ref),
    },
    parentAiThreadId: parent.id,
    runId: latest?.id ?? null,
    history: [...inherited, ...parts.map((p) => p.history)],
    parentHarness: parent.harness,
    parentSessionId: parent.sessionId,
    completedTurnId:
      completed?.nativeBoundaryId ??
      (completed && parent.harness === "codex"
        ? store.events.completedTurn(completed.id, parent.sessionId)
        : null),
    activeRunId: active?.id ?? null,
    eventCursor: cursor,
    activeHistory,
  };
}

export function beforePromptBoundary(
  store: PrivateStore,
  parent: PrivateThread,
  cache: CacheMessage[],
  promptId: string,
): SideBoundary {
  const runs = store.runs(parent.id);
  const index = runs.findIndex((run) => run.promptId === promptId);
  const selected = runs[index];
  if (!selected?.endedAt)
    throw new LocalError(
      "prompt_unavailable",
      "Choose a finished prompt in this conversation.",
      409,
    );
  const unstarted = store.queue.unstartedPosts(parent.id);
  const prior = runs.slice(0, index).filter((r) => !unstarted.has(r.promptId)),
    previous = prior.at(-1);
  const localIds = new Set(runs.flatMap((run) => [run.promptId, run.answerId]));
  const cutoff = Date.parse(selected.postCreatedAt ?? selected.createdAt);
  const posts: HistoryPart[] = [];
  for (const p of cachedHistory(cache)) {
    if (
      p.createdAt &&
      p.postId !== parent.id &&
      !unstarted.has(p.postId) &&
      !localIds.has(p.postId) &&
      Date.parse(p.createdAt) < cutoff
    )
      posts.push(postPart(p, p.createdAt));
  }
  const parts = withCachedPosts(
    prior.flatMap((run) => runParts(store, run)),
    posts,
  );
  const turn =
    previous?.state === "completed"
      ? (previous.nativeBoundaryId ??
        (parent.harness === "codex"
          ? store.events.completedTurn(previous.id, parent.sessionId)
          : null))
      : null;
  return {
    manifest: {
      parentAiThreadId: parent.id,
      baseRunId: previous?.id ?? null,
      beforePromptId: promptId,
      history: parts.map((p) => p.ref),
    },
    parentAiThreadId: parent.id,
    runId: previous?.id ?? null,
    // A side chat passes on the history it inherited, as captureBoundary does.
    // From its root prompt that inherited history is all the new chat gets.
    history: [...(parent.side?.history ?? []), ...parts.map((p) => p.history)],
    parentHarness: parent.harness,
    parentSessionId: parent.sessionId,
    completedTurnId: turn ?? null,
    activeRunId: null,
    eventCursor: 0,
    activeHistory: [],
  };
}

function labeled(p: Passage) {
  return p.role === "user" && p.authorId && p.createdAt
    ? `[${p.authorId} · ${p.createdAt} · ${p.postId}]\n${p.text}`
    : p.text;
}
export function referenceItem(p: Passage) {
  return {
    type: "message",
    role: p.role,
    content: [
      {
        type: p.role === "user" ? "input_text" : "output_text",
        text: labeled(p),
      },
    ],
  };
}

export function referenceText(parts: Passage[]) {
  if (!parts.length) return "";
  return (
    "<conversation_history>\n" +
    parts.map((part) => JSON.stringify(part)).join("\n") +
    "\n</conversation_history>"
  );
}

// Keep whole posts so both harnesses refer to the same cache boundary.
function recentSuffix<T>(
  values: readonly T[],
  budget: number,
  size: (v: T) => number,
) {
  let start = values.length;
  while (start > 0) {
    const entry = values[start - 1];
    if (entry === undefined) break;
    const length = size(entry);
    if (length > budget) break;
    budget -= length;
    start--;
  }
  return { kept: values.slice(start), omitted: start, remaining: budget };
}

function historyNotice(
  count: number,
  id: string,
  path: string | null,
  first?: string,
  last?: string,
) {
  const range = first ? `before ${first}` : `through ${last}`;
  return path
    ? `[${count} earlier messages are not included. They are in ${path}, on lines with "ai_thread_id":${JSON.stringify(id)} ${range}.]`
    : `[${count} earlier messages are not included ${range}.]`;
}

export function truncateHistoryForInjection(
  messages: readonly CacheMessage[],
  aiThreadId: string,
  filePath: string | null,
  maxChars = 80_000,
): { messages: CacheMessage[]; omittedNotice?: string } {
  const result = recentSuffix(messages, maxChars, (m) =>
    m.content.reduce((sum, part) => sum + part.text.length, 0),
  );
  return {
    messages: result.kept,
    omittedNotice: result.omitted
      ? historyNotice(
          result.omitted,
          aiThreadId,
          filePath,
          result.kept[0]?.metadata.thread_id,
          messages.at(-1)?.metadata.thread_id,
        )
      : undefined,
  };
}

async function passageGroup(
  result: ReturnType<typeof recentSuffix<Passage>>,
  all: Passage[],
  id: string,
  cache?: ConversationCache,
) {
  if (!result.omitted) return result.kept;
  const path = (await cache?.threadFilePath(id)) ?? null;
  const end = all.at(-1)?.postId;
  const text = historyNotice(
    result.omitted,
    id,
    path,
    result.kept[0]?.postId,
    end,
  );
  return [{ postId: id, role: "user" as const, text }, ...result.kept];
}
export async function runInjectionHistory(
  runs: Run[],
  id: string,
  cache?: ConversationCache,
) {
  const history = runs.flatMap((r) => [
    { postId: r.promptId, role: "user" as const, text: r.prompt },
    ...(r.answer
      ? [{ postId: r.answerId, role: "assistant" as const, text: r.answer }]
      : []),
  ]);
  return passageGroup(
    recentSuffix(history, 80_000, (p) => p.text.length),
    history,
    id,
    cache,
  );
}

export async function sideInjectionHistory(
  parent: Passage[],
  child: Passage[],
  parentId: string,
  childId: string,
  cache?: ConversationCache,
) {
  const size = (part: Passage) => labeled(part).length;
  const recent = recentSuffix(child, 80_000, size);
  const prior = recentSuffix(
    parent,
    recent.omitted ? 0 : recent.remaining,
    size,
  );
  return {
    parent: await passageGroup(prior, parent, parentId, cache),
    child: await passageGroup(recent, child, childId, cache),
  };
}
