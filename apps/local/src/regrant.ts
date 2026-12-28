import { createHash } from "node:crypto";
import {
  type Checkpoint,
  type HistoryProof,
  inputFingerprint,
} from "./context-checkpoints.ts";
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
// The preceding case repeats producer checks at dispatch. Limit it to one
// complete batch rather than selecting a subset of a longer predecessor.
const batchSize = 4;

function evidence(
  store: PrivateStore,
  thread: PrivateThread,
  runs: Run[],
  fresh: Download,
  owner: string,
  mode: "loss" | "full" | "preceding",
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
  // Only a clean withdrawal or a single later edit of the witness fits
  // this case. These flags can disqualify a delivery, never authorize it.
  if (mode === "preceding") {
    const witness = receipts.get(runs.at(-2)?.id ?? "");
    const tail = receipts.get(runs.at(-1)?.id ?? "");
    const initial = thread.side ? 0 : 1;
    const revision = Number(witness?.revision);
    if (
      !witness ||
      !tail ||
      (revision !== initial && revision !== initial + 1) ||
      Number(witness.suppressed) !== (revision === initial ? initial : 0) ||
      Number(tail.revision) !== revision ||
      Number(tail.suppressed) !== Number(revision > 0)
    )
      return;
  }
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
    if (mode !== "loss") {
      // Only the first suppression caused by losing synchronized
      // parent answers is eligible. Prompt and answer revisions must
      // independently match their live versions below and on the server.
      if (!row.post_id || row.logged || row.channel_id || row.anchor_id) return;
      // Neither of these outputs is part of the preceding input. The
      // missing terminal answer is never requested. The visible witness
      // supplies a run binding only, even if its output looks unchanged.
      const tail = mode === "preceding" && r === runs.at(-1);
      const witness = mode === "preceding" && r === runs.at(-2);
      if (
        tail
          ? !!a
          : a?.role !== "assistant" ||
            a.metadata.author !== owner ||
            a.metadata.kind !== "answer" ||
            a.metadata.visibility !== "private" ||
            a.metadata.parent_id !== thread.id ||
            a.metadata.shared_from ||
            !a.metadata.agent
      )
        return;
      if (!tail && !witness) {
        if (
          !a ||
          (mode === "preceding" &&
            Number(row.revision) !== (thread.side ? 0 : 1)) ||
          (row.revision &&
            (thread.side || row.revision !== 1 || !row.suppressed))
        )
          return;
        const text = a.content.map((c) => c.text).join("\n");
        if (!text.trim() || text !== r.answer) return;
        answers.set(r.answerId, text);
      }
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
    snapshot: (messages = fresh.messages) =>
      hash([messages, fresh.side, fresh.sidePairs, prompts, bindings]),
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
  const data = evidence(store, thread, runs, fresh, owner, "loss");
  const replay = new Set(saved.replay);
  if (
    !data ||
    data.bindings.at(-1)?.accessId !== saved.cursor.accessId ||
    replay.has(last.answerId) ||
    replay.size !== saved.replay.length ||
    runs.slice(0, -1).some((r) => !replay.has(r.answerId))
  )
    return;
  const earlier = data.bindings.at(-2);
  const preceding =
    earlier &&
    saved.preceding &&
    runs.length >= 3 &&
    runs.length <= batchSize + 2 &&
    saved.replay.at(-1) === earlier.answerId &&
    inputFingerprint(thread.id, earlier, saved.replay.slice(0, -1)) ===
      saved.preceding
      ? saved.preceding
      : undefined;
  return {
    version: 1,
    size: runs.length,
    ...(preceding && { preceding }),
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
  excluded?: ReadonlySet<string>,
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
    saved.excludedAttempts?.some((id) => !excluded?.has(id)) ||
    saved.ownerOnly ||
    run.reviewTarget
  )
    return;
  const runs = store
    .harnessHistory(thread.id)
    .runs.filter((r) => r.id !== run.id);
  const { size } = loss;
  // Never move the seal by removing runs from its original prefix.
  const tail = runs
    .slice(size)
    .filter(
      (r) =>
        !(
          excluded?.has(r.id) &&
          r.endedAt &&
          (r.state === "failed" || r.state === "interrupted")
        ),
    );
  const last = tail.at(-1);
  if (
    !last ||
    !store.delivery.finished(last.id) ||
    runs.length - size - tail.length !== (excluded?.size ?? 0) ||
    // A parent created here may contain only local turns. In that case
    // the ordered local IDs below must match the entire sealed input.
    (!base.length && (thread.side || thread.imported)) ||
    tail.some((r) => r.state !== "completed")
  )
    return;
  const prefix = runs.slice(0, size);
  // Select one independently recorded input before any access request.
  // A missing projected ID or a denied check never selects a shorter list.
  const earlier =
    !!loss.preceding &&
    size >= 3 &&
    size <= batchSize + 2 &&
    !fresh.messages.some(
      (m) => m.metadata.thread_id === prefix.at(-1)?.answerId,
    );
  const mode = earlier ? "preceding" : "full";
  const data = evidence(store, thread, prefix, fresh, owner, mode);
  if (!data) return;
  const terminal = data.bindings.at(-1);
  if (!terminal) return;
  if (
    thread.side
      ? !data.bindings.some(
          (b) =>
            b.runId === proof.runId &&
            b.answerId === proof.answerId &&
            b.accessId === proof.accessId,
        )
      : terminal.runId !== proof.runId ||
        terminal.answerId !== proof.answerId ||
        terminal.accessId !== proof.accessId ||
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
  const seal = earlier ? data.bindings.at(-2) : terminal;
  if (!seal) return;
  const producers = data.bindings.slice(0, earlier ? -2 : -1);
  if (earlier) {
    // The full loss fingerprint above is a veto on drift only. Check the
    // independently committed order and submit only this earlier binding.
    if (
      ids.pop() !== seal.answerId ||
      inputFingerprint(thread.id, seal, ids) !== loss.preceding ||
      (thread.side && !producers.some((p) => p.runId === proof.runId))
    )
      return;
  }
  // Keep the opening goal and the most recent answers in their original order.
  if (producers.length > maxProducers)
    producers.splice(1, producers.length - maxProducers);
  const admitted = new Set(saved.replay);
  // A retained native session already consumed these exact attempts. Its
  // subsequent assembly still checks every ID and inherited dependency.
  const retained =
    !earlier &&
    thread.sessionId &&
    thread.sessionId === saved.session &&
    producers.every((b) => admitted.has(b.answerId));
  if (!(await check(seal, ids))) return;
  const selected = new Set<string>();
  for (let i = 0; i < producers.length; i += batchSize) {
    const batch = producers.slice(i, i + batchSize);
    if (
      !retained &&
      !(await Promise.all(batch.map((b) => check(b)))).every(Boolean)
    )
      return;
    for (const binding of batch) selected.add(binding.answerId);
  }
  for (const id of data.answers.keys())
    if (!selected.has(id)) data.answers.delete(id);
  let digest = data.snapshot();
  // The outbox can publish this turn's own prompt between the authenticated
  // read and either release check. It is already the current input, never
  // historical evidence. Allow exactly that append once, then pin it too.
  let awaitingPrompt = !fresh.messages.some(
    (m) => m.metadata.thread_id === run.promptId,
  );
  return {
    answers: data.answers,
    async recheck(current) {
      const now = evidence(store, thread, prefix, current, owner, mode);
      if (!now) return false;
      const latest = now.snapshot();
      if (latest !== digest) {
        const row = current.messages.at(-1);
        const m = row?.metadata;
        if (
          !awaitingPrompt ||
          current.messages.length !== fresh.messages.length + 1 ||
          !m ||
          m.thread_id !== run.promptId ||
          m.parent_id !== (run.parentThreadId ?? thread.id) ||
          m.author !== owner ||
          m.visibility !== "private" ||
          m.kind !== "prompt" ||
          m.shared_from ||
          m.agent ||
          m.edited_at !== null ||
          row.role !== "user" ||
          row.content.length !== 1 ||
          row.content[0]?.type !== "input_text" ||
          row.content[0].text !== run.prompt ||
          now.snapshot(current.messages.slice(0, -1)) !== digest
        )
          return false;
        awaitingPrompt = false;
        digest = latest;
      }
      if (
        earlier &&
        !(await Promise.all(producers.map((b) => check(b)))).every(Boolean)
      )
        return false;
      return check(seal, ids);
    },
  };
}
