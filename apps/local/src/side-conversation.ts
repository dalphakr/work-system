import {
  frozenReplyPairs,
  sideExternal,
} from "@work-system/protocol/side-history";
import { z } from "zod";
import { contextTooLarge } from "./context-budget.ts";
import type { CacheMessage, ConversationCache } from "./conversation-cache.ts";
import { LocalError } from "./http.ts";
import type { PrivateStore, PrivateThread, Run } from "./private-store.ts";
import { orderReplies, ReplayOrder, type ReplyPair } from "./replay-order.ts";
import { memoryPolicy, type RecallOptions, recall } from "./thread-memory.ts";

const passage = z
  .object({
    postId: z.string(),
    sourceThreadId: z.string().optional(),
    kind: z.enum(["item", "post"]).optional(),
    runId: z.string().optional(),
    seq: z.int().positive().optional(),
    revision: z.int().nonnegative().optional(),
    postRevision: z.int().nonnegative().optional(),
    postRunId: z.string().optional(),
    editedAt: z.string().nullable().optional(),
    bodyHash: z.string().optional(),
    authorId: z.string().optional(),
    createdAt: z.string().optional(),
    role: z.enum(["user", "assistant"]),
    text: z.string(),
  })
  .transform((p) => {
    // freezeSide compares posts by role, ID and exact frozen text. A local
    // post has no server revision yet. Keep that provenance distinct from
    // the run/sequence/revision identity of completed intermediate items.
    if (p.kind !== "post") return p;
    return {
      ...p,
      runId: undefined,
      revision: undefined,
      postRunId: p.runId ?? p.postRunId,
      postRevision: p.revision ?? p.postRevision,
    };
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
  external: sideExternal.optional(),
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

export type RemoteReplay = {
  messages: CacheMessage[];
  sidePairs: ReplyPair[];
  editedPrompts: ReadonlyMap<string, string>;
};

// Keep the uploaded and persisted boundary in its original order. A live
// correction is a delivery projection of those exact posts only.
export function orderedSide(
  side: SideBoundary | undefined,
  pairs: ReplyPair[],
) {
  if (!side || !pairs.length) return side;
  const history = orderReplies(side.history, pairs, (p) =>
    p.kind === "post" ? p.postId : undefined,
  );
  return history === side.history ? side : { ...side, history };
}

// A device without the native session restores only references authorized by the server now.
export async function remoteConversation(
  cache: ConversationCache,
  id: string,
  channelId: string,
) {
  return cache.serial(async (view) => {
    await cache.authenticated();
    // 04 13-13: if the file is missing or channel.json is still syncing, fetch
    // from the server into the cache before reading history.
    const order = new ReplayOrder(id);
    const root = await view.cacheThread(id, order);
    if (
      !root ||
      root.id !== id ||
      root.channelId !== channelId ||
      root.deletedAt ||
      (root.agentPostKind && root.agentPostKind !== "thread") ||
      root.authorId !== cache.owner
    )
      throw new LocalError(
        "not_found",
        "This private conversation is unavailable.",
        404,
      );
    let side: SideBoundary | undefined;
    let sidePairs: ReplyPair[] = [];
    if (root.parentThreadId) {
      const result = z
        .object({
          side: z
            .object({
              parentAiThreadId: z.uuid(),
              external: sideExternal.optional(),
              baseRunId: z.uuid().nullable(),
              history: z.array(passage),
              replyPairs: frozenReplyPairs.optional(),
            })
            .nullable(),
        })
        .parse(
          await cache.call("aiThread.getSideHistory", { aiThreadId: id }),
        ).side;
      if (
        result?.external &&
        (result.external.channelId !== channelId ||
          result.external.excludeThreadIds.at(-1) !== id ||
          result.external.excludeThreadIds.at(-2) !== result.parentAiThreadId ||
          new Set(result.external.excludeThreadIds).size !==
            result.external.excludeThreadIds.length ||
          (result.external.threadId &&
            result.external.excludeThreadIds.includes(
              result.external.threadId,
            )))
      )
        throw new LocalError(
          "not_found",
          "This private conversation is unavailable.",
          404,
        );
      if (result?.replyPairs?.length && result.external) {
        const parents = new Set(result.external.excludeThreadIds.slice(0, -1));
        const posts = new Map(
          result.history
            .filter((p) => p.kind === "post")
            .map((p) => [p.postId, p]),
        );
        sidePairs = result.replyPairs.filter(({ promptId, answerId }) => {
          const p = posts.get(promptId),
            a = posts.get(answerId);
          return (
            p?.role === "user" &&
            a?.role === "assistant" &&
            p.authorId === cache.owner &&
            a.authorId === cache.owner &&
            p.sourceThreadId &&
            parents.has(p.sourceThreadId) &&
            p.sourceThreadId === a.sourceThreadId &&
            p.createdAt &&
            p.createdAt === a.createdAt &&
            a.postRunId &&
            p.postRevision !== undefined &&
            a.postRevision !== undefined
          );
        });
      }
      if (result)
        side = {
          external: result.external,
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
    const rows = await view.history(id, channelId);
    const { pairs, editedPrompts } = order.evidence(rows, cache.owner);
    return {
      root,
      side,
      sidePairs,
      editedPrompts,
      pairs,
      rows,
      messages: orderReplies(rows, pairs, (m) => m.metadata.thread_id),
    };
  });
}

export function completedHistory(runs: readonly Run[]): Passage[] {
  return runs.flatMap((r) => [
    {
      postId: r.promptId,
      role: "user" as const,
      text: r.prompt,
      createdAt: r.postCreatedAt ?? r.createdAt,
      sourceThreadId: r.threadId,
    },
    ...(r.state === "completed" && r.answer
      ? [
          {
            postId: r.answerId,
            role: "assistant" as const,
            text: r.answer,
            createdAt: r.endedAt ?? r.createdAt,
            sourceThreadId: r.threadId,
          },
        ]
      : []),
  ]);
}

export function cachedHistory(messages: readonly CacheMessage[]): Passage[] {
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
    history: { ...history, createdAt },
    ref: { kind: "post", postId: history.postId, text: history.text },
  };
}

// A nested child must not resurrect a passage that was removed when
// either its immediate parent or an earlier owner session was rebuilt.
function hiddenPosts(store: PrivateStore, parent: PrivateThread) {
  const removed = store.retries.checkpoints.redacted(parent.id);
  const sources = new Set(parent.side?.history.map((p) => p.sourceThreadId));
  if (parent.side) sources.add(parent.side.parentAiThreadId);
  for (const id of sources) {
    if (id && id !== parent.id)
      for (const post of store.retries.checkpoints.redacted(id))
        removed.add(post);
  }
  return removed;
}

function runParts(
  store: PrivateStore,
  run: Run,
  hidden: ReadonlySet<string>,
): HistoryPart[] {
  const parts = [
    postPart(
      { postId: run.promptId, role: "user", text: run.prompt },
      run.postCreatedAt ?? run.createdAt,
    ),
  ];
  if (hidden.has(run.promptId)) return [];
  if (hidden.has(run.answerId)) return parts;
  const items = store.delivery
    .completedReferences(run.id)
    .filter(
      (item) => item.finishedAt && Number.isFinite(Date.parse(item.finishedAt)),
    );
  const answer = run.state === "completed" && run.answer;
  const lastMessage = items.findLast((item) => item.kind === "message");
  for (const item of items) {
    // The final message also has a durable answer post. An earlier commentary
    // with identical text is still a distinct completed item.
    if (answer && item === lastMessage && item.text === answer) continue;
    parts.push({
      at: Date.parse(item.finishedAt),
      history: {
        postId: run.answerId,
        role: "assistant",
        text: item.text,
        createdAt: item.finishedAt,
        kind: "item",
        runId: run.id,
        seq: item.seq,
        revision: item.revision,
      },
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
  const { runs: all, unstarted } = store.harnessHistory(parent.id);
  const runs = all.filter(
    (r) =>
      store.parentSyncState(r.promptId) !== "rejected" &&
      store.parentSyncState(r.answerId) !== "rejected",
  );
  const latest = runs.at(-1);
  const completed = runs.findLast((r) => r.state === "completed");
  const active = latest && !latest.endedAt ? latest : undefined;
  const hidden = hiddenPosts(store, parent);
  const inherited = (parent.side?.history ?? []).filter(
    (p) => !hidden.has(p.postId),
  );
  const localIds = new Set(all.flatMap((r) => [r.promptId, r.answerId]));
  const posts = cachedHistory(cache)
    .filter(
      (p) =>
        !hidden.has(p.postId) &&
        !localIds.has(p.postId) &&
        !unstarted.has(p.postId) &&
        (p.postId !== parent.id || !!parent.side || !runs.length),
    )
    .map((p) => postPart(p, p.createdAt ?? parent.createdAt));
  const local: HistoryPart[] = [];
  const activeHistory: Passage[] = [];
  const boundaryIndex = completed ? runs.indexOf(completed) : -1;
  for (const [index, run] of runs.entries()) {
    const rows = runParts(store, run, hidden);
    for (const row of rows) {
      row.history.sourceThreadId = parent.id;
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
    history: [
      ...inherited,
      ...parts.map((p) => ({ ...p.history, sourceThreadId: parent.id })),
    ],
    parentHarness: parent.harness,
    parentSessionId: hidden.size ? null : parent.sessionId,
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
  const hidden = hiddenPosts(store, parent);
  const unstarted = store.queue.unstartedPosts(parent.id);
  const prior = runs
      .slice(0, index)
      .filter(
        (r) =>
          !unstarted.has(r.promptId) &&
          store.parentSyncState(r.promptId) !== "rejected" &&
          store.parentSyncState(r.answerId) !== "rejected",
      ),
    previous = prior.at(-1);
  const localIds = new Set(runs.flatMap((run) => [run.promptId, run.answerId]));
  const cutoff = Date.parse(selected.postCreatedAt ?? selected.createdAt);
  const posts: HistoryPart[] = [];
  for (const p of cachedHistory(cache)) {
    if (
      p.createdAt &&
      promptId !== parent.id &&
      (p.postId !== parent.id || !!parent.side) &&
      !unstarted.has(p.postId) &&
      !hidden.has(p.postId) &&
      !localIds.has(p.postId) &&
      Date.parse(p.createdAt) < cutoff
    )
      posts.push(postPart(p, p.createdAt));
  }
  const parts = withCachedPosts(
    prior
      .flatMap((run) => runParts(store, run, hidden))
      .filter((row) => row.at < cutoff),
    posts,
  );
  const turn =
    previous?.state === "completed" &&
    previous.endedAt &&
    Date.parse(previous.endedAt) < cutoff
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
    history: [
      ...(parent.side?.history ?? []).filter((p) => !hidden.has(p.postId)),
      ...parts.map((p) => ({ ...p.history, sourceThreadId: parent.id })),
    ],
    parentHarness: parent.harness,
    parentSessionId: hidden.size ? null : parent.sessionId,
    completedTurnId: turn ?? null,
    activeRunId: null,
    eventCursor: 0,
    activeHistory: [],
  };
}

// A literal delimiter or fake boundary in user text cannot end a JSON line.
function quoted(value: unknown) {
  return JSON.stringify(value)
    .replaceAll("<", "\\u003c")
    .replaceAll(">", "\\u003e")
    .replaceAll(
      "Side conversation boundary.",
      "\\u0053ide conversation boundary.",
    );
}

function labeled(p: Passage) {
  const text = p.text.replaceAll(
    "Side conversation boundary.",
    "[quoted boundary]",
  );
  return p.role === "user" && p.createdAt
    ? `[${p.authorId ?? "user"} · ${p.createdAt} · ${p.postId}]\n${text}`
    : text;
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
    memoryPolicy +
    "\n<conversation_history>\n" +
    parts.map(quoted).join("\n") +
    "\n</conversation_history>"
  );
}

const maxHistory = 80_000;
const limit = (value = maxHistory) =>
  Math.min(maxHistory, Math.max(0, Math.floor(value)));
const encodedSize = (p: Passage) =>
  Math.max(quoted(p).length, quoted(referenceItem(p)).length) + 1;
const framing =
  referenceText([{ postId: "", role: "user", text: "" }]).length -
  quoted({ postId: "", role: "user", text: "" }).length;

function historyNotice(
  count: number,
  id: string,
  path: string | null,
  all: Passage[],
  frozen: boolean,
) {
  // Completed intermediate results share an answer id with a future final
  // post. That id must never become a lookup pointer into the parent's future.
  const end = all.findLast(
    (p) => p.kind !== "item" && (!p.sourceThreadId || p.sourceThreadId === id),
  );
  const where = path
    ? `cache ${quoted(path)}, lines with "ai_thread_id":${quoted(id)}`
    : `AI thread ${quoted(id)}`;
  const through = end ? ` through ${quoted(end.postId)}` : "";
  const read = frozen
    ? "Frozen parent. Only use the cited versions within each source boundary. Never fetch later text, siblings or replacements for completed items."
    : "For missing details use context_get_thread with the cited post ID and excerpt.query. Do not retry denied or stale reads via thread_get or cache. Use attachment_get for attachment:// links.";
  return `[${count} messages omitted or excerpted. ${where}${through}. ${read} ${memoryPolicy}]`;
}

// Charge the larger provider representation, including Claude's two
// newlines before the next block. Empty groups contribute no separator.
function replayBytes(rows: Passage[]) {
  if (!rows.length) return 0;
  return Math.max(
    Buffer.byteLength(referenceText(rows)) + 2,
    Buffer.byteLength(JSON.stringify(rows.map(referenceItem))),
  );
}

// The initial character cap protects against three-byte UTF-8 characters.
// If it discarded an endpoint, try the remaining *bytes* on the already
// authorized rows. No lookup, no extra allowance and no parent reselection.
function fitReplay(
  all: Passage[],
  kept: Passage[],
  id: string,
  query: string,
  bytes?: number,
) {
  if (bytes === undefined || bytes <= framing || !all.length) return;
  const budget = Math.min(maxHistory, bytes);
  const anchors = new Set(
    [
      all.find((p) => p.role === "user"),
      // Native recovery can append this device's completed turns after an
      // imported prefix. Preserve the last exchange from each side of it.
      all.findLast((p) => !p.sourceThreadId && p.role === "user"),
      all.findLast((p) => !p.sourceThreadId),
      all.findLast((p) => p.role === "user"),
      all.at(-1),
    ].filter((p): p is Passage => !!p),
  );
  if ([...anchors].every((p) => kept.some((row) => row.postId === p.postId)))
    return;
  // Check a lower bound before constructing either complete encoding.
  let minimum = framing;
  for (const row of all) {
    minimum += Buffer.byteLength(row.text) + Buffer.byteLength(row.postId);
    if (minimum > budget) break;
  }
  if (minimum <= budget && replayBytes(all) <= budget) return all;
  // Retain the citation, role and literal text even when optional metadata
  // and the usual cache pointer would displace the conversation itself.
  const rows = all.map(({ postId, role, text }) => ({ postId, role, text }));
  if (minimum <= budget && replayBytes(rows) <= budget) return rows;
  const notice = (count: number): Passage => ({
    postId: id,
    role: "user",
    text: `[${count} messages omitted or excerpted. Use only authorized post reads.]`,
  });
  const size = (p: Passage) =>
    1 +
    Math.max(
      Buffer.byteLength(quoted(p)),
      Buffer.byteLength(quoted(referenceItem(p))),
    );
  const available = budget - 2 - framing - size(notice(rows.length));
  if (available < 0) return;
  // Reserve both user ends and the last reply as a group when possible.
  // Rank the rest by the current query, then restore original source order.
  const indexed = rows.map((p, index) => ({ ...p, index }));
  const ends = indexed.filter(({ index }) => {
    const original = all[index];
    return original && anchors.has(original);
  });
  const cost = ({ index: _, ...row }: (typeof indexed)[number]) => size(row);
  const extra = available - ends.reduce((n, p) => n + cost(p), 0);
  const candidates =
    extra >= 0 ? indexed.filter((p) => !ends.includes(p)) : indexed;
  const chosen = recall(
    candidates,
    extra >= 0 ? extra : available,
    query,
    cost,
  );
  if (extra >= 0) chosen.push(...ends);
  // Keep a useful existing selection if a replacement would just trade
  // one absent endpoint for another.
  if (
    kept.length &&
    !ends.every((p) => chosen.some((r) => r.index === p.index))
  )
    return;
  const count =
    rows.length - chosen.filter((p) => rows[p.index]?.text === p.text).length;
  const selected = chosen
    .sort((a, b) => a.index - b.index)
    .map(({ index: _, ...row }) => row);
  const result = [notice(count), ...selected];
  return replayBytes(result) <= budget ? result : undefined;
}

export function truncateHistoryForInjection(
  messages: readonly CacheMessage[],
  aiThreadId: string,
  filePath: string | null,
  maxChars = maxHistory,
  query = "",
  maxBytes?: number,
): { messages: CacheMessage[]; omittedNotice?: string; compact?: Passage[] } {
  const budget = limit(maxChars);
  const inputs = cachedHistory(messages);
  const all = inputs.map((row, index) => ({ ...row, index }));
  const restore = (row: (typeof all)[number]): CacheMessage => {
    const message = messages[row.index];
    if (!message) throw new Error("Missing history source");
    if (row.text === all[row.index]?.text) return message;
    return {
      ...message,
      content: [
        {
          type: message.role === "user" ? "input_text" : "output_text",
          text: row.text,
        },
      ],
    };
  };
  const size = (row: (typeof all)[number]) => quoted(restore(row)).length + 1;
  if (all.reduce((n, p) => n + size(p), 0) <= budget)
    return { messages: messages.slice() };
  const notice = (count: number) =>
    historyNotice(count, aiThreadId, filePath, all, false);
  const chosen = recall(
    all,
    budget - notice(all.length).length - 1,
    query,
    size,
  );
  const compact = fitReplay(inputs, chosen, aiThreadId, query, maxBytes);
  if (compact) return { messages: [], compact };
  const count =
    messages.length -
    chosen.filter((p) => all[p.index]?.text === p.text).length;
  return {
    messages: chosen.map(restore),
    omittedNotice: notice(count).length <= budget ? notice(count) : undefined,
  };
}

function fullSize(all: Passage[]) {
  return all.length ? framing + all.reduce((n, p) => n + encodedSize(p), 0) : 0;
}
// When the usual notice and optional provenance would crowd out the
// evidence, keep the two ends of the actual frozen user discussion with
// short citations. Measure both native and JSONL encodings in UTF-8.
function compactParent(all: Passage[], characters: number, bytes?: number) {
  const users = all.filter((p) => p.role === "user" && p.text.trim());
  const first = users[0] ?? all[0],
    last = users.at(-1) ?? all.at(-1);
  if (!first || !last) throw contextTooLarge();
  const head = Array.from(first.text),
    tail = Array.from(last.text);
  for (const width of [192, 128, 96, 64, 48, 32, 24]) {
    const notice = `[${all.length} messages omitted or excerpted. Frozen history only.] `;
    const left = head.slice(0, width).join("");
    const right = tail.slice(-width).join("");
    const rows: Passage[] =
      first === last
        ? [
            {
              postId: first.postId,
              role: first.role,
              text:
                notice +
                (head.length > width * 2 ? left + " […] " + right : first.text),
            },
          ]
        : [
            {
              postId: first.postId,
              role: first.role,
              text: notice + left + (head.length > width ? " […]" : ""),
            },
            {
              postId: last.postId,
              role: last.role,
              text: (tail.length > width ? "[…] " : "") + right,
            },
          ];
    const encodings = [
      referenceText(rows),
      JSON.stringify(rows.map(referenceItem)),
    ];
    if (
      encodings.every((text) =>
        bytes === undefined
          ? text.length <= characters
          : Buffer.byteLength(text) <= bytes,
      )
    )
      return rows;
  }
  throw contextTooLarge();
}

async function passageGroup(
  all: Passage[],
  id: string,
  cache: ConversationCache | undefined,
  budget: number,
  query: string,
  frozen: boolean,
  bytes?: number,
) {
  if (!all.length) return [];
  if (fullSize(all) <= budget) return all;
  if (frozen && budget < 1600) return compactParent(all, budget, bytes);
  if (budget <= framing) return fitReplay(all, [], id, query, bytes) ?? [];
  const path = (await cache?.threadFilePath(id)) ?? null;
  const notice = (count: number): Passage => ({
    postId: id,
    role: "user",
    text: historyNotice(count, id, path, all, frozen),
  });
  const available = budget - framing - encodedSize(notice(all.length));
  const chosen =
    available > 0
      ? recall(
          all.map((p, index) => ({ ...p, index })),
          available,
          query,
          encodedSize,
        )
      : [];
  if (!chosen.length && frozen) return compactParent(all, budget, bytes);
  const compact = !frozen && fitReplay(all, chosen, id, query, bytes);
  if (compact) return compact;
  if (available <= 0) return [];
  const count =
    all.length - chosen.filter((p) => p.text === all[p.index]?.text).length;
  return [notice(count), ...chosen.map(({ index: _, ...p }) => p)];
}

export async function runInjectionHistory(
  runs: Run[],
  id: string,
  cache?: ConversationCache,
  options: RecallOptions & { maxBytes?: number } = {},
) {
  return passageGroup(
    completedHistory(runs),
    id,
    cache,
    limit(options.maxCharacters),
    options.query ?? "",
    false,
    options.maxBytes,
  );
}

export async function sideInjectionHistory(
  parent: Passage[],
  child: Passage[],
  parentId: string,
  childId: string,
  cache?: ConversationCache,
  options: RecallOptions & { maxBytes?: number } = {},
) {
  const budget = limit(options.maxCharacters),
    query = options.query ?? "";
  // Reserve room on both sides. A large child cannot evict the inherited
  // objective, and no selection can move a parent post past the boundary.
  const parentBudget = Math.max(
    budget - fullSize(child),
    Math.floor(budget * 0.4),
  );
  const earlier = await passageGroup(
    parent,
    parentId,
    cache,
    parentBudget,
    query,
    true,
    options.maxBytes === undefined
      ? undefined
      : Math.min(options.maxBytes, parentBudget * 3),
  );
  if (!child.length) return { parent: earlier, child: [] };
  const later = await passageGroup(
    child,
    childId,
    cache,
    budget - fullSize(earlier),
    query,
    false,
    options.maxBytes === undefined
      ? undefined
      : options.maxBytes - replayBytes(earlier),
  );
  return { parent: earlier, child: later };
}
