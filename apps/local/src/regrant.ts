import { createHash } from "node:crypto";
import type { Checkpoint, HistoryProof } from "./context-checkpoints.ts";
import type { PrivateStore, PrivateThread, Run } from "./private-store.ts";
import type { remoteConversation } from "./side-conversation.ts";

type Download = Awaited<ReturnType<typeof remoteConversation>>;
type Binding = Pick<HistoryProof, "runId" | "answerId" | "accessId">;
type Check = (binding: Binding, ids?: string[]) => Promise<boolean>;
type Loss = NonNullable<Checkpoint["regrant"]>;
const hash = (value: unknown) =>
  createHash("sha256").update(JSON.stringify(value)).digest("hex");

// Bound the extra producer lookups on a regrant without rejecting a long
// conversation. The later binding must still cover its entire original set.
const maxProducers = 32;

function evidence(
  store: PrivateStore,
  thread: PrivateThread,
  runs: Run[],
  fresh: Download,
  owner: string,
  restoring: boolean,
) {
  const rows = store.db
    .prepare(`
    SELECT r.id,d.answer_id,a.access_id,x.revision,x.suppressed,
           c.channel_id,c.anchor_id, s.post_id, l.run_id AS logged
    FROM runs r JOIN run_delivery d ON d.run_id=r.id
    JOIN run_context_access a ON a.run_id=r.id
    JOIN context_receipts c ON c.run_id=r.id
    LEFT JOIN context_log l ON l.run_id=r.id
    LEFT JOIN context_redactions s ON s.thread_id=r.thread_id AND s.post_id=d.answer_id
    LEFT JOIN context_revisions x ON x.run_id=r.id
    WHERE r.thread_id=? AND r.id IN (SELECT value FROM json_each(?))
      AND json_extract(r.data,'$.state')='completed'
      AND json_extract(r.data,'$.answerId')=d.answer_id
      AND NOT EXISTS(SELECT 1 FROM outbox
        WHERE id IN (d.answer_id,json_extract(r.data,'$.promptId')) AND synced<>1)
      AND d.bound=1 AND d.done=1 AND d.last_state='completed'
      AND d.retired=0 AND d.rejection IS NULL
      AND NOT EXISTS(SELECT 1 FROM context_tool_runs WHERE run_id=r.id)
      AND NOT EXISTS(SELECT 1 FROM run_retries WHERE previous_id=r.id OR new_id=r.id)
  `)
    .all(thread.id, JSON.stringify(runs.map((r) => r.id)));
  if (rows.length !== runs.length) return;
  const receipts = new Map(rows.map((row) => [row.id, row]));
  const messages = new Map(
    fresh.messages.map((m) => [m.metadata.thread_id, m]),
  );
  if (messages.size !== fresh.messages.length) return;
  const bindings: Binding[] = [];
  const prompts: [string, string][] = [];
  const answers = new Map<string, string>();
  const hidden = store.retries.checkpoints.redacted(thread.id);
  for (const r of runs) {
    const row = receipts.get(r.id);
    const key = fresh.order.originalPrompt(r.promptId);
    const p = messages.get(r.promptId);
    const a = messages.get(r.answerId);
    if (
      !row ||
      row.answer_id !== r.answerId ||
      typeof row.access_id !== "string" ||
      r.state !== "completed" ||
      !r.endedAt ||
      r.reviewTarget ||
      r.planMode ||
      r.threadId !== thread.id ||
      (r.parentThreadId && r.parentThreadId !== thread.id) ||
      hidden.has(r.promptId) ||
      !key ||
      !p ||
      p.role !== "user" ||
      p.metadata.author !== owner ||
      p.metadata.visibility !== "private" ||
      p.metadata.shared_from ||
      p.metadata.agent ||
      p.metadata.parent_id !==
        (r.promptId === thread.id ? thread.parentThreadId : thread.id) ||
      p.content.map((c) => c.text).join("\n") !== r.prompt ||
      p.metadata.kind !== (r.promptId === thread.id ? "thread" : "prompt")
    )
      return;
    if (restoring) {
      // Only the first suppression caused by losing synchronized
      // parent answers is eligible. Prompt and answer revisions must
      // independently match their live versions below and on the server.
      if (
        !row.post_id ||
        row.logged ||
        row.channel_id ||
        row.anchor_id ||
        (row.revision &&
          (thread.side || row.revision !== 1 || !row.suppressed)) ||
        !a ||
        a.role !== "assistant" ||
        a.metadata.author !== owner ||
        a.metadata.kind !== "answer" ||
        a.metadata.visibility !== "private" ||
        a.metadata.parent_id !== thread.id ||
        a.metadata.shared_from ||
        !a.metadata.agent
      )
        return;
      const text = a.content.map((c) => c.text).join("\n");
      if (!text.trim() || text !== r.answer) return;
      answers.set(r.answerId, text);
    } else if (
      a ||
      row.post_id ||
      !row.logged ||
      row.channel_id !== thread.channelId ||
      row.anchor_id !==
        (thread.side?.external?.threadId ?? thread.parentThreadId) ||
      row.revision ||
      row.suppressed ||
      hidden.has(r.answerId)
    )
      return;
    prompts.push([r.promptId, key]);
    bindings.push({
      runId: r.id,
      answerId: r.answerId,
      accessId: row.access_id,
    });
  }
  return {
    bindings,
    answers,
    fingerprint: (proof: HistoryProof, ids: string[]) =>
      hash([
        thread.id,
        owner,
        thread.channelId,
        thread.parentThreadId,
        proof.digest,
        proof.through,
        proof.runId,
        proof.answerId,
        proof.accessId,
        bindings,
        prompts,
        ids,
      ]),
    // Keep this digest only until dispatch. It includes the refreshed
    // conversation, while the checkpoint contains no message bodies.
    snapshot: () =>
      hash([fresh.messages, fresh.side, fresh.sidePairs, prompts, bindings]),
  };
}

export function observeLoss(
  store: PrivateStore,
  thread: PrivateThread,
  run: Run,
  saved: Checkpoint | undefined,
  fresh: Download,
  owner: string,
): Loss | undefined {
  if (
    !saved?.historyProof ||
    saved.regrant ||
    !saved.cursor?.receipt ||
    !saved.cursor.accessId ||
    !saved.replay?.length ||
    saved.frozen?.length !== 0 ||
    saved.excludedAttempts?.length ||
    saved.ownerOnly ||
    fresh.messages.some((m) => m.role === "assistant") ||
    saved.historyProof.restored ||
    store.retries.checkpoints.read(thread.id)?.uncertain
  )
    return;
  const runs = store
    .harnessHistory(thread.id)
    .runs.filter((r) => r.id !== run.id);
  const last = runs.at(-1);
  if (!last || runs.length < 2 || runs.length > 4096) return;
  const data = evidence(store, thread, runs, fresh, owner, false);
  const replay = new Set(saved.replay);
  if (
    !data ||
    data.bindings.at(-1)?.accessId !== saved.cursor.accessId ||
    replay.has(last.answerId) ||
    replay.size !== saved.replay.length ||
    runs.slice(0, -1).some((r) => !replay.has(r.answerId))
  )
    return;
  return {
    version: 1,
    size: runs.length,
    fingerprint: data.fingerprint(saved.historyProof, saved.replay),
  };
}

export type Regrant = {
  answers: Map<string, string>;
  recheck: (fresh: Download) => Promise<boolean>;
};

export async function recoverPosts(
  store: PrivateStore,
  thread: PrivateThread,
  run: Run,
  saved: Checkpoint,
  fresh: Download,
  owner: string,
  base: string[],
  check: Check,
): Promise<Regrant | undefined> {
  const proof = saved.historyProof;
  const loss = saved.regrant;
  if (
    !proof ||
    !loss ||
    !saved.cursor?.receipt ||
    !saved.cursor.accessId ||
    !saved.replay ||
    saved.frozen?.length !== 0 ||
    saved.excludedAttempts?.length ||
    saved.ownerOnly ||
    run.reviewTarget
  )
    return;
  const runs = store
    .harnessHistory(thread.id)
    .runs.filter((r) => r.id !== run.id);
  const last = runs.at(-1);
  if (last?.state !== "completed" || !store.delivery.finished(last.id)) return;
  const { size } = loss;
  if (
    size >= runs.length ||
    !base.length ||
    runs.slice(size).some((r) => r.state !== "completed")
  )
    return;
  const prefix = runs.slice(0, size);
  const data = evidence(store, thread, prefix, fresh, owner, true);
  if (!data) return;
  const seal = data.bindings.at(-1);
  if (!seal) return;
  if (
    thread.side
      ? !data.bindings.some(
          (b) =>
            b.runId === proof.runId &&
            b.answerId === proof.answerId &&
            b.accessId === proof.accessId,
        )
      : seal.runId !== proof.runId ||
        seal.answerId !== proof.answerId ||
        seal.accessId !== proof.accessId ||
        proof.through !== prefix.at(-2)?.answerId
  )
    return;
  const ids = [...base, ...prefix.slice(0, -1).map((r) => r.answerId)];
  if (
    ids.length > 4096 ||
    new Set(ids).size !== ids.length ||
    data.fingerprint(proof, ids) !== loss.fingerprint
  )
    return;
  // The final output is absent from its own input. It is never a candidate.
  const producers = data.bindings.slice(0, -1);
  // Keep the opening goal and the most recent answers in their original order.
  if (producers.length > maxProducers)
    producers.splice(1, producers.length - maxProducers);
  const admitted = new Set(saved.replay);
  // A retained native session already consumed these exact attempts. Its
  // subsequent assembly still checks every ID and inherited dependency.
  const retained =
    thread.sessionId &&
    thread.sessionId === saved.session &&
    producers.every((b) => admitted.has(b.answerId));
  if (!(await check(seal, ids))) return;
  const selected = new Set<string>();
  for (let i = 0; i < producers.length; i += 4) {
    const batch = producers.slice(i, i + 4);
    if (
      !retained &&
      !(await Promise.all(batch.map((b) => check(b)))).every(Boolean)
    )
      return;
    for (const binding of batch) selected.add(binding.answerId);
  }
  for (const id of data.answers.keys())
    if (!selected.has(id)) data.answers.delete(id);
  const digest = data.snapshot();
  return {
    answers: data.answers,
    async recheck(current) {
      const now = evidence(store, thread, prefix, current, owner, true);
      return !!now && now.snapshot() === digest && (await check(seal, ids));
    },
  };
}
