import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";
import type { CacheMessage, ConversationCache } from "./conversation-cache.ts";
import { LocalError } from "./http.ts";
import type { PrivateStore, PrivateThread } from "./private-store.ts";
import { orderReplies, type ReplyPair } from "./replay-order.ts";
import {
  captureBoundary,
  remoteConversation,
  type SideBoundary,
} from "./side-conversation.ts";

type Passage = SideBoundary["history"][number];

// A regrant can restore a previously delivered conversation projection only
// from fresh authenticated rows. The digest binds order, identities, route
// and revisions. It is never used to establish current server permission.
export type HistoryProjection = {
  digest: string;
  through?: string;
  answers: Map<string, string>;
  side?: SideBoundary;
};

export function historyProjection(
  thread: PrivateThread,
  cache: ConversationCache,
  side: SideBoundary | undefined,
  rows: readonly CacheMessage[],
  through?: string,
): HistoryProjection | undefined {
  const owner = cache.owner;
  if (!owner || !cache.workspace) return;
  const digest = createHash("sha256");
  const add = (fields: unknown[]) => digest.update(JSON.stringify(fields));
  add([
    cache.workspace,
    owner,
    thread.id,
    thread.channelId,
    thread.projectId,
    thread.parentThreadId,
  ]);
  const answers = new Map<string, string>();
  if (thread.side) {
    // getSideHistory returns the server-frozen branch, not a live parent.
    // Never widen the cutoff or promote a tool, plan or intermediate item.
    const route = side?.external;
    if (
      !side ||
      !route ||
      !side.runId ||
      !side.history.length ||
      through ||
      side.parentAiThreadId !== thread.side.parentAiThreadId ||
      route.channelId !== thread.channelId ||
      route.excludeThreadIds.at(-1) !== thread.id ||
      route.excludeThreadIds.at(-2) !== side.parentAiThreadId
    )
      return;
    const parents = new Set(route.excludeThreadIds.slice(0, -1));
    add([
      side.parentAiThreadId,
      side.runId,
      route.threadId,
      route.excludeThreadIds,
    ]);
    // A completed message can share its answer ID with an older tool or
    // commentary item. Recovery is limited to the actual frozen posts.
    side = {
      ...side,
      history: side.history.filter((p) => p.kind !== "item"),
      activeHistory: [],
    };
    for (const p of side.history) {
      if (
        p.kind !== "post" ||
        p.seq !== undefined ||
        !p.sourceThreadId ||
        !parents.has(p.sourceThreadId) ||
        !p.createdAt ||
        p.editedAt === undefined ||
        p.postRevision === undefined ||
        !p.authorId ||
        p.bodyHash !== createHash("sha256").update(p.text).digest("hex")
      )
        return;
      if (p.role === "assistant") {
        if (p.authorId !== owner || !p.postRunId || answers.has(p.postId))
          return;
        answers.set(p.postId, p.text);
      }
      add([
        p.kind,
        p.role,
        p.sourceThreadId,
        p.authorId,
        p.postId,
        p.postRunId,
        p.postRevision,
        p.createdAt,
        p.editedAt,
        p.bodyHash,
      ]);
    }
  } else {
    // New ordinary replies are allowed after the previously confirmed prefix.
    // Never substitute a changed prompt, reordered post or shortened preview.
    const last = through
      ? rows.findIndex((m) => m.metadata.thread_id === through)
      : rows.findLastIndex((m) => m.role === "assistant");
    if (last < 0 || rows[last]?.role !== "assistant") return;
    through = rows[last]?.metadata.thread_id;
    for (const m of rows.slice(0, last + 1)) {
      const p = m.metadata;
      if (!p.author || p.edited_at === undefined || p.shared_from) return;
      const text = m.content.map((c) => c.text).join("\n");
      if (m.role === "assistant") {
        if (
          p.author !== owner ||
          p.kind !== "answer" ||
          !p.agent ||
          !text.trim() ||
          answers.has(p.thread_id)
        )
          return;
        answers.set(p.thread_id, text);
      }
      add([
        m.role,
        p.kind,
        p.author,
        p.agent,
        p.thread_id,
        p.parent_id,
        p.posted_at,
        p.edited_at,
        text,
      ]);
    }
  }
  if (!answers.size || answers.size > 4096) return;
  return { digest: digest.digest("hex"), through, answers, side };
}

export function passageKey(p: Passage) {
  return JSON.stringify([
    p.kind ?? "post",
    p.role,
    p.postId,
    p.runId,
    p.seq,
    p.revision,
    p.text,
  ]);
}

// The first sync fills in the server's post revision, owner and timestamps.
// Once known, provenance is part of the boundary. Never promote an item to
// the final answer, add a later reply, or accept a replacement under the same ID.
export function reconcileHistory(previous: Passage[], authorized: Passage[]) {
  const known = new Map(
    previous.map((p, index) => [passageKey(p), { p, index }]),
  );
  const history: Passage[] = [];
  let intact = true;
  for (const current of authorized) {
    const key = passageKey(current);
    const match = known.get(key);
    if (!match) continue;
    known.delete(key);
    const { p, index } = match;
    if (
      (p.sourceThreadId !== undefined &&
        p.sourceThreadId !== current.sourceThreadId) ||
      (p.postRunId !== undefined && p.postRunId !== current.postRunId) ||
      (p.postRevision !== undefined &&
        p.postRevision !== current.postRevision) ||
      (p.bodyHash !== undefined && p.bodyHash !== current.bodyHash) ||
      (p.editedAt !== undefined && p.editedAt !== current.editedAt) ||
      (p.authorId !== undefined && p.authorId !== current.authorId)
    )
      continue;
    if (history.length !== index) intact = false;
    history.push(current);
  }
  return { history, intact: intact && history.length === previous.length };
}

// An old snapshot may contain a raw tool payload which today's log would
// redact. Reproject each local run once and compare exact immutable items.
// A different completed item from the same answer is never a substitute.
export function checkedItems(
  store: PrivateStore,
  side: SideBoundary,
  remote = false,
) {
  const byRun = new Map<
    string,
    {
      thread: string;
      answer: string;
      items: Map<number, { revision: number; text: string }>;
    } | null
  >();
  const visible = (p: Passage) => {
    if (p.kind !== "item" && p.seq === undefined && !p.runId) return true;
    if (p.role !== "assistant" || !p.runId || !p.seq || !p.revision)
      return false;
    if (!byRun.has(p.runId)) {
      const run = store.db
        .prepare(`SELECT r.thread_id,d.answer_id,d.retired,d.rejection,json_extract(r.data,'$.state') AS state
        FROM runs r JOIN run_delivery d ON d.run_id=r.id WHERE r.id=?`)
        .get(p.runId);
      // A remote-only item is accepted only from a just-authorized
      // getSideHistory response. That route returns completed messages only.
      if (!run) return remote;
      byRun.set(
        p.runId,
        run.retired === 0 &&
          !run.rejection &&
          run.state !== "failed" &&
          run.state !== "interrupted"
          ? {
              thread: String(run.thread_id),
              answer: String(run.answer_id),
              items: new Map(
                store.delivery
                  .completedReferences(p.runId)
                  .map((item) => [item.seq, item]),
              ),
            }
          : null,
      );
    }
    const run = byRun.get(p.runId);
    const item = run?.items.get(p.seq);
    return (
      run?.thread === (p.sourceThreadId ?? side.parentAiThreadId) &&
      run.answer === p.postId &&
      item?.revision === p.revision &&
      item.text === p.text
    );
  };
  const history = side.history.filter(visible);
  const activeHistory = side.activeHistory.filter(visible);
  if (
    history.length === side.history.length &&
    activeHistory.length === side.activeHistory.length
  )
    return side;
  return {
    ...side,
    history,
    activeHistory,
    parentSessionId: null,
    completedTurnId: null,
  };
}

/**
 * P-109: run synchronously, before even the tool catalog request. Later reads
 * establish access, never the time boundary. The local mirror is the only
 * cache state we know already existed when this command was accepted.
 */
export function freezeSide(store: PrivateStore, id: string) {
  if (!store.hasThread(id)) return;
  const parent = store.thread(id);
  const cache = store.remoteReplies(id).map(
    (p): CacheMessage => ({
      type: "message",
      role: p.agent ? "assistant" : "user",
      content: [{ type: p.agent ? "output_text" : "input_text", text: p.body }],
      metadata: {
        thread_id: p.id,
        parent_id: p.parentId,
        author: "", // Display names in the mirror are never proof of identity.
        agent: p.agent,
        posted_at: p.postedAt,
        edited_at: p.editedAt ?? null,
        visibility: p.visibility,
        kind: p.agent ? "answer" : "prompt",
      },
    }),
  );
  const frozen = captureBoundary(store, parent, cache);
  const remote = new Map(cache.map((m) => [m.metadata.thread_id, m.metadata]));
  return (
    current: PrivateThread,
    authorized: CacheMessage[] | undefined,
    pairs: ReplyPair[] = [],
  ): SideBoundary => {
    if (
      !store.hasThread(id) ||
      current.id !== id ||
      current.channelId !== parent.channelId ||
      current.projectId !== parent.projectId ||
      current.cwd !== parent.cwd
    )
      throw new LocalError(
        "not_found",
        "Private parent conversation not found.",
        404,
      );
    const manifest = frozen.manifest;
    if (!manifest) throw new Error("Missing side boundary.");
    const inheritedCount = frozen.history.length - manifest.history.length;
    const inherited = reconcileHistory(
      frozen.history.slice(0, inheritedCount),
      current.side?.history ?? [],
    );
    const posted = new Map(
      authorized?.map((m) => [
        m.metadata.thread_id,
        {
          text: m.content.map((c) => c.text).join("\n"),
          authorId: m.metadata.author,
          role: m.role,
          metadata: m.metadata,
        },
      ]),
    );
    const hidden = store.retries.checkpoints.redacted(id);
    const revised = store.retries.checkpoints.revised(id);
    const { runs } = store.harnessHistory(id);
    const posts = new Map(
      runs.flatMap(
        (r) =>
          [
            [r.promptId, { run: r, text: r.prompt }],
            [r.answerId, { run: r, text: r.answer }],
          ] as const,
      ),
    );
    const visible = new Set<string>();
    const parts: { post: Passage; ref: (typeof manifest.history)[number] }[] =
      [];
    for (const [index, p] of frozen.history.slice(inheritedCount).entries()) {
      if (
        hidden.has(p.postId) ||
        store.parentSyncState(p.postId) === "rejected"
      )
        continue;
      const key = passageKey(p);
      const ref = manifest.history[index];
      if (!ref) continue;
      const local = posts.get(p.postId);
      if (local) {
        // The same answer ID may have been reused by Retry. A completed
        // intermediate item must never turn into a later final answer.
        if (ref.kind === "item") {
          if (
            revised.has(local.run.id) ||
            local.run.id !== ref.runId ||
            ["failed", "interrupted"].includes(local.run.state)
          )
            continue;
        } else if (
          local.text !== p.text ||
          (authorized &&
            store.delivery.finished(local.run.id) &&
            store.parentSyncState(p.postId) === "synced" &&
            (p.role === "assistant"
              ? store.remoteAnswer(local.run, posted.get(p.postId)?.text ?? "")
              : posted.get(p.postId)?.text) !== p.text)
        )
          continue;
      } else {
        const post = posted.get(p.postId);
        const prior = remote.get(p.postId);
        if (
          !prior ||
          post?.text !== p.text ||
          post.role !== p.role ||
          prior.parent_id !== post.metadata.parent_id ||
          prior.posted_at !== post.metadata.posted_at ||
          prior.edited_at !== (post.metadata.edited_at ?? null) ||
          prior.visibility !== post.metadata.visibility
        )
          continue;
        p.authorId = post.authorId || undefined;
      }
      parts.push({ post: p, ref });
      visible.add(key);
    }
    // Exchange only surviving mirrored posts. Carry the corresponding
    // upload references with them, keeping native events in their slots.
    const ordered = orderReplies(parts, pairs, ({ ref }) =>
      ref.kind === "post" && remote.has(ref.postId) && !posts.has(ref.postId)
        ? ref.postId
        : undefined,
    );
    const history = [
      ...inherited.history.filter(
        (p) =>
          !hidden.has(p.postId) &&
          store.parentSyncState(p.postId) !== "rejected",
      ),
      ...ordered.map((part) => part.post),
    ];
    const latest = runs.at(-1);
    const intact =
      inherited.intact &&
      ordered === parts &&
      history.length === frozen.history.length &&
      latest?.id === frozen.runId &&
      current.sessionId === frozen.parentSessionId &&
      (!frozen.activeRunId ||
        (!latest?.endedAt &&
          store.events.lastSequence(frozen.activeRunId) ===
            frozen.eventCursor));
    return checkedItems(
      store,
      {
        ...frozen,
        history,
        manifest: { ...manifest, history: ordered.map((part) => part.ref) },
        activeHistory: frozen.activeHistory.filter((p) =>
          visible.has(passageKey(p)),
        ),
        parentSessionId: intact ? frozen.parentSessionId : null,
        completedTurnId: intact ? frozen.completedTurnId : null,
      },
      !!authorized,
    );
  };
}

const preparation = z.strictObject({
  threadId: z.uuid().optional(),
  expectedMemberId: z.string().min(1),
  expectedWorkspaceId: z.string().min(1),
  parentAiThreadId: z.uuid(),
  channelId: z.string().min(1),
});
const redemption = preparation.extend({ sideHandle: z.uuid() }).strip();
type Frozen = NonNullable<ReturnType<typeof freezeSide>>;
function expired() {
  return new LocalError(
    "side_boundary_expired",
    "This side conversation could not be opened. Send the request again.",
    409,
  );
}

// One per bound Runtime. Retain no transferable history, timestamps or
// approvals in the composer. Timers also release abandoned preparations.
export class PreparedSides {
  private readonly entries = new Map<
    string,
    {
      scope: z.output<typeof preparation>;
      frozen: Frozen;
      expires: number;
      timer: NodeJS.Timeout;
    }
  >();
  private epoch = 0;
  private forget(handle: string) {
    const entry = this.entries.get(handle);
    if (entry) clearTimeout(entry.timer);
    this.entries.delete(handle);
    return entry;
  }
  clear() {
    this.epoch++;
    for (const key of this.entries.keys()) this.forget(key);
  }
  async prepare(
    input: unknown,
    store: PrivateStore,
    cache: ConversationCache | undefined,
    owner: string,
    workspace: string | undefined,
  ) {
    const scope = preparation.parse(input);
    if (scope.threadId && scope.threadId !== scope.parentAiThreadId)
      throw expired();
    if (
      scope.expectedMemberId !== owner ||
      scope.expectedWorkspaceId !== workspace
    )
      throw expired();
    const id = scope.parentAiThreadId,
      epoch = this.epoch;
    let frozen = freezeSide(store, id);
    if (frozen) {
      if (store.thread(id).channelId !== scope.channelId) throw expired();
    } else {
      // No device-local parent exists yet. Fetch at preparation, then
      // intersect again on consumption without adding later remote replies.
      if (!cache || cache.closed) throw expired();
      const first = await remoteConversation(cache, id, scope.channelId);
      if (
        epoch !== this.epoch ||
        cache.closed ||
        !first.root.isPrivate ||
        store.hasThread(id)
      )
        throw expired();
      frozen = (current, authorized, pairs = []) => {
        if (
          !authorized ||
          store.hasThread(id) ||
          first.side?.parentAiThreadId !== current.side?.parentAiThreadId
        )
          throw expired();
        const versions = new Map(
          authorized.map((m) => [m.metadata.thread_id, m]),
        );
        const messages = first.rows.filter((m) => {
          const now = versions.get(m.metadata.thread_id);
          return (
            now &&
            now.role === m.role &&
            now.metadata.author === m.metadata.author &&
            now.metadata.edited_at === m.metadata.edited_at &&
            now.metadata.posted_at === m.metadata.posted_at &&
            now.metadata.visibility === m.metadata.visibility &&
            now.metadata.parent_id === m.metadata.parent_id &&
            now.content.map((c) => c.text).join("\n") ===
              m.content.map((c) => c.text).join("\n")
          );
        });
        const side = current.side && {
          ...current.side,
          history: reconcileHistory(
            first.side?.history ?? [],
            current.side.history,
          ).history,
        };
        return captureBoundary(
          store,
          { ...current, side },
          orderReplies(messages, pairs, (m) => m.metadata.thread_id),
        );
      };
    }
    if (this.entries.size >= 8) {
      const oldest = this.entries.keys().next().value;
      if (oldest) this.forget(oldest);
    }
    const handle = randomUUID(),
      ttl = 120000;
    const timer = setTimeout(() => this.forget(handle), ttl);
    timer.unref();
    this.entries.set(handle, {
      scope,
      frozen,
      expires: performance.now() + ttl,
      timer,
    });
    return { handle };
  }
  consume(input: unknown) {
    const selected = redemption.parse(input);
    const entry = this.forget(selected.sideHandle);
    if (
      !entry ||
      performance.now() >= entry.expires ||
      entry.scope.parentAiThreadId !== selected.parentAiThreadId ||
      entry.scope.channelId !== selected.channelId ||
      entry.scope.expectedMemberId !== selected.expectedMemberId ||
      entry.scope.expectedWorkspaceId !== selected.expectedWorkspaceId
    )
      throw expired();
    return entry.frozen;
  }
}
