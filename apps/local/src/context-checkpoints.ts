import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { contextCursor } from "@work-system/protocol/context";
import { z } from "zod";
import type { PrivateThread, Run } from "./private-store.ts";

// Remember which authenticated history was covered by a completed delivery.
// This contains no passage text and grants no authority to replay anything.
const historyProof = z.object({
  digest: z.string().regex(/^[a-f0-9]{64}$/),
  through: z.uuid().optional(),
  runId: z.uuid(),
  answerId: z.uuid(),
  accessId: z.uuid(),
  restored: z.boolean(),
});
export type HistoryProof = z.output<typeof historyProof>;

// One exact preceding admission. Server projections preserve request order,
// so a later list alone cannot prove the order of an earlier delivery.
export function inputFingerprint(
  thread: string,
  binding: Pick<HistoryProof, "runId" | "answerId" | "accessId">,
  replay: string[],
) {
  return createHash("sha256")
    .update(
      JSON.stringify([
        thread,
        binding.runId,
        binding.answerId,
        binding.accessId,
        replay,
      ]),
    )
    .digest("hex");
}

const preceding = z
  .string()
  .regex(/^[a-f0-9]{64}$/)
  .optional();
const checkpoint = z.object({
  preceding,
  historyProof: historyProof.optional(),
  // A receipt can admit rows the adapter had no room to send. This private
  // hint only requests a fresh projection. Unknown readers retain the proof.
  nativeImport: z
    .object({
      version: z.literal(1),
      // Exact row positions and the presence of a verified prompt label. No IDs or text.
      rows: z.array(z.tuple([z.int().nonnegative(), z.boolean()])).max(4096),
      externalBytes: z.int().nonnegative(),
    })
    .optional()
    .catch(undefined),
  // Presentation only. This never authorizes a post or a session.
  revisedHistory: z.literal(true).optional(),
  // Never replay prompts or outputs from attempts skipped on recovery.
  // These IDs can only narrow history. They are not delivery evidence.
  excludedAttempts: z.array(z.uuid()).optional(),
  // A content-free lookup hint. Never an access grant or a native cursor.
  regrant: z
    .object({
      version: z.literal(1),
      size: z.int().min(2).max(4096),
      fingerprint: z.string().regex(/^[a-f0-9]{64}$/),
      preceding,
    })
    .optional(),
  cursor: contextCursor.optional(),
  sensitive: z.boolean(),
  ownerOnly: z.boolean().optional(),
  session: z.string().nullable(),
  binding: z.string(),
  boundary: z.string().optional(),
  imported: z.string().optional(),
  replay: z.array(z.uuid()).max(4096).optional(),
  frozen: z.array(z.uuid()).max(4096).optional(),
  maxCharacters: z.number().int().min(4096).max(120000).optional(),
});
export type Checkpoint = z.infer<typeof checkpoint>;

// Compare projections only within one verified download and session. The
// caller supplies already visible rows. No lookup or admission occurs here.
export function nativeImportGap(
  rows: readonly {
    at: number;
    role: "user" | "assistant";
    createdAt?: string;
    labelled: boolean;
  }[],
  coverage: Checkpoint["nativeImport"],
) {
  const previous = new Map(coverage?.rows);
  const latest = rows.findLast((p) => p.role === "user");
  const keys = new Set([
    rows.find((p) => p.role === "user")?.at,
    rows.findLast((p) => p.role === "assistant")?.at,
    ...rows.filter((p) => p.labelled).map((p) => p.at),
  ]);
  // A different note sorted after a verified correction at the same
  // instant must not displace it. This does not establish a reply link.
  if (
    latest &&
    !rows.some((p) => p.labelled && p.createdAt === latest.createdAt)
  )
    keys.add(latest.at);
  const required = rows.filter((p) => keys.has(p.at));
  const covered = required
    .filter((p) => previous.get(p.at) === p.labelled)
    .map((p) => p.at);
  const missing = required
    .filter((p) => previous.get(p.at) !== p.labelled)
    .map((p) => p.at);
  if (!missing.length) return;
  // Adding an incidental row cannot justify replacing a native session.
  // Equal-size selections can still recover an omitted question or answer.
  return (offered: ReadonlySet<number>) =>
    covered.every((at) => offered.has(at)) &&
    missing.some((at) => offered.has(at));
}

export function binding(thread: PrivateThread, run: Run) {
  return JSON.stringify([
    thread.harness,
    thread.connectionId,
    run.aiModelId ?? null,
    run.settings?.model ?? thread.model,
    thread.channelId,
    thread.parentThreadId,
  ]);
}

/**
 * A checkpoint describes the context actually retained by ONE native session.
 * A staged response lives only in its active turn. Mark the session uncertain
 * before writing to the adapter, so a crash cannot turn a partial send into a
 * successful delivery. Keep the old receipt for comparison, never for replay.
 */
export class ContextCheckpoints {
  private readonly db: DatabaseSync;
  readonly active = new Map<string, Checkpoint>();
  constructor(db: DatabaseSync) {
    this.db = db;
    db.exec(`CREATE TABLE IF NOT EXISTS device_context (
      thread_id TEXT PRIMARY KEY, checkpoint TEXT, uncertain INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS context_redactions (
      thread_id TEXT NOT NULL, post_id TEXT NOT NULL, PRIMARY KEY(thread_id,post_id)
    );
    CREATE INDEX IF NOT EXISTS redactions_by_thread ON context_redactions(thread_id);
    CREATE TABLE IF NOT EXISTS context_revisions (
      run_id TEXT PRIMARY KEY, thread_id TEXT NOT NULL, answer_id TEXT NOT NULL,
      prompt_at TEXT, answer_at TEXT, revision INTEGER NOT NULL, suppressed INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS revisions_by_thread ON context_revisions(thread_id);
    CREATE TABLE IF NOT EXISTS context_log (
      run_id TEXT PRIMARY KEY, composition TEXT NOT NULL
    );`);
    // Old cursors were published before delivery. Their sequence alone cannot
    // authorize a resume. Migrate the need to refresh, never a pending cursor.
    for (const name of ["context_cursors", "pending_context_cursors"]) {
      if (
        db
          .prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?")
          .get(name)
      ) {
        db.exec(`INSERT OR IGNORE INTO device_context SELECT thread_id,NULL,1 FROM ${name};
          DROP TABLE ${name}`);
      }
    }
    db.exec(`INSERT OR IGNORE INTO device_context
      SELECT DISTINCT r.thread_id,NULL,1 FROM run_inputs i JOIN runs r ON r.id=i.run_id
      WHERE i.context IS NOT NULL AND NOT EXISTS (SELECT 1 FROM context_log WHERE run_id=i.run_id);
      UPDATE run_inputs SET context=NULL WHERE context IS NOT NULL
      AND NOT EXISTS (SELECT 1 FROM context_log WHERE run_id=run_inputs.run_id);`);
  }
  read(id: string) {
    const row = this.db
      .prepare(
        "SELECT checkpoint,uncertain FROM device_context WHERE thread_id=?",
      )
      .get(id);
    if (!row) return;
    const saved =
      typeof row.checkpoint === "string"
        ? checkpoint.safeParse(JSON.parse(row.checkpoint)).data
        : undefined;
    return { saved, uncertain: !saved || row.uncertain === 1 };
  }
  invalidate(id: string) {
    this.db
      .prepare(`INSERT INTO device_context VALUES(?,NULL,1)
      ON CONFLICT(thread_id) DO UPDATE SET uncertain=1`)
      .run(id);
  }
  // Only commit() can publish this hint. A dispatch invalidates the native
  // session, but never overwrites the preceding completed admission.
  private precedingInput(id: string, next: Checkpoint) {
    if (
      !next.replay?.length ||
      next.regrant ||
      !next.historyProof ||
      next.historyProof.restored ||
      !next.cursor?.receipt ||
      !next.cursor.accessId
    )
      return;
    const previous = this.read(id)?.saved;
    const answerId = next.replay.at(-1);
    if (
      !answerId ||
      !previous?.replay?.length ||
      !previous.historyProof ||
      previous.historyProof.restored ||
      previous.regrant ||
      previous.ownerOnly ||
      previous.binding !== next.binding ||
      previous.frozen?.length !== 0 ||
      previous.excludedAttempts?.length ||
      !previous.cursor?.receipt ||
      !previous.cursor.accessId ||
      previous.replay.length + 1 !== next.replay.length ||
      previous.replay.some((key, i) => key !== next.replay?.[i])
    )
      return;
    const { accessId } = previous.cursor;
    const row = this.db
      .prepare(`SELECT r.id FROM run_delivery d
      JOIN runs r ON r.id=d.run_id JOIN context_log l ON l.run_id=r.id
      JOIN run_context_access a ON a.run_id=r.id
      WHERE d.answer_id=? AND d.retired=0 AND d.done=1 AND d.bound=1
        AND d.last_state='completed' AND d.rejection IS NULL
        AND r.thread_id=? AND a.access_id=?`)
      .get(answerId, id, accessId);
    if (typeof row?.id !== "string") return;
    const proof = previous.historyProof;
    if (
      proof.through
        ? proof.runId !== row.id ||
          proof.answerId !== answerId ||
          proof.accessId !== accessId ||
          proof.through !== previous.replay.at(-1)
        : next.historyProof.through || next.historyProof.digest !== proof.digest
    )
      return;
    return inputFingerprint(
      id,
      { runId: row.id, answerId, accessId },
      previous.replay,
    );
  }
  commit(id: string, data: Checkpoint) {
    const preceding = this.precedingInput(id, data);
    this.db
      .prepare("INSERT OR REPLACE INTO device_context VALUES(?,?,0)")
      .run(id, JSON.stringify(checkpoint.parse({ ...data, preceding })));
  }
  redacted(id: string) {
    return new Set(
      this.db
        .prepare(`SELECT post_id FROM context_redactions WHERE thread_id=?
          UNION SELECT x.answer_id FROM context_revisions x JOIN run_delivery d ON d.run_id=x.run_id
          WHERE x.thread_id=? AND x.suppressed=1 AND d.retired=0`)
        .all(id, id)
        .map((r) => String(r.post_id)),
    );
  }
  hide(id: string, postId: string) {
    this.db
      .prepare("INSERT OR IGNORE INTO context_redactions VALUES(?,?)")
      .run(id, postId);
  }
  // Keep the user's own posts. Derived answers, plans, summaries, and even a
  // superseded retry must not re-enter another turn through a recovery path.
  scrub(id: string, extra: Iterable<string> = []) {
    this.invalidate(id);
    this.db
      .prepare(
        "UPDATE context_receipts SET channel_id=NULL, anchor_id=NULL WHERE run_id IN (SELECT id FROM runs WHERE thread_id=?)",
      )
      .run(id);
    this.db
      .prepare(`INSERT OR IGNORE INTO context_redactions
      SELECT thread_id,json_extract(data,'$.answerId') FROM runs WHERE thread_id=?
        AND json_extract(data,'$.endedAt') IS NOT NULL
        AND NOT EXISTS (SELECT 1 FROM run_retries WHERE previous_id=runs.id)`)
      .run(id);
    const hide = this.db.prepare(
      "INSERT OR IGNORE INTO context_redactions VALUES(?,?)",
    );
    for (const post of extra) hide.run(id, post);
    this.db
      .prepare(
        "DELETE FROM context_log WHERE run_id IN (SELECT id FROM runs WHERE thread_id=?)",
      )
      .run(id);
    this.db
      .prepare(
        "UPDATE run_inputs SET context=NULL WHERE run_id IN (SELECT id FROM runs WHERE thread_id=?)",
      )
      .run(id);
    this.db
      .prepare(`UPDATE run_events SET data=json_remove(data,
      '$.payload.item.content','$.payload.item.fragments','$.payload.threadIds','$.payload.omitted')
      WHERE run_id IN (SELECT id FROM runs WHERE thread_id=?) AND
      (json_extract(data,'$.method')='workSystem/context/assembled'
       OR json_extract(data,'$.payload.item.type') IN ('userMessage','hookPrompt'))`)
      .run(id);
    this.discardMemory(id);
  }
  // Replacing a post invalidates derived memory, but the newly authorized
  // replacement itself remains eligible for the next assembly.
  discardMemory(id: string) {
    if (
      this.db
        .prepare("SELECT 1 FROM sqlite_master WHERE name='pi_summaries'")
        .get()
    )
      this.db.prepare("DELETE FROM pi_summaries WHERE thread_id=?").run(id);
    this.db
      .prepare("DELETE FROM plugin_context_sessions WHERE thread_id=?")
      .run(id);
  }
  revision(id: string) {
    return Number(
      this.db
        .prepare(
          "SELECT sum(revision) AS version FROM context_revisions WHERE thread_id=?",
        )
        .get(id)?.version ?? 0,
    );
  }
  revised(id: string) {
    return new Set(
      this.db
        .prepare(
          "SELECT run_id FROM context_revisions WHERE thread_id=? AND revision>0",
        )
        .all(id)
        .map((row) => String(row.run_id)),
    );
  }
  // Keep revision stamps separate from answers and public work logs. An
  // edit can replace a post with the same text and different provenance.
  observe(
    run: Run,
    promptAt: string | null | undefined,
    answerAt: string | null | undefined,
    promptChanged: boolean,
    answerChanged: boolean,
    dependent: boolean,
  ) {
    const prior = this.db
      .prepare(
        "SELECT prompt_at,answer_at,suppressed FROM context_revisions WHERE run_id=?",
      )
      .get(run.id);
    const prompt =
      promptAt === undefined ? (prior?.prompt_at ?? null) : (promptAt ?? "");
    const answer =
      answerAt === undefined ? (prior?.answer_at ?? null) : (answerAt ?? "");
    const changed =
      promptChanged ||
      answerChanged ||
      (prior?.prompt_at != null && prior.prompt_at !== prompt) ||
      (prior?.answer_at != null && prior.answer_at !== answer);
    const suppressed = answerChanged
      ? 0
      : promptChanged || dependent
        ? 1
        : Number(prior?.suppressed ?? 0);
    if (
      !changed &&
      !dependent &&
      (prior
        ? prior.prompt_at === prompt && prior.answer_at === answer
        : prompt === null && answer === null)
    )
      return false;
    this.db
      .prepare(`INSERT INTO context_revisions VALUES(?,?,?,?,?,?,?)
      ON CONFLICT(run_id) DO UPDATE SET prompt_at=excluded.prompt_at, answer_at=excluded.answer_at,
      revision=context_revisions.revision+excluded.revision,suppressed=excluded.suppressed`)
      .run(
        run.id,
        run.threadId,
        run.answerId,
        prompt,
        answer,
        Number(changed || dependent),
        suppressed,
      );
    return changed;
  }
  forget(id: string) {
    this.active.delete(id);
    this.db.prepare("DELETE FROM context_revisions WHERE thread_id=?").run(id);
    this.db
      .prepare(
        "DELETE FROM context_tool_runs WHERE run_id IN (SELECT id FROM runs WHERE thread_id=?)",
      )
      .run(id);
    this.db
      .prepare(
        "DELETE FROM context_receipts WHERE run_id IN (SELECT id FROM runs WHERE thread_id=?)",
      )
      .run(id);
    this.db
      .prepare(
        "DELETE FROM run_context_access WHERE run_id IN (SELECT id FROM runs WHERE thread_id=?)",
      )
      .run(id);
    this.db
      .prepare(
        "DELETE FROM context_log WHERE run_id IN (SELECT id FROM runs WHERE thread_id=?)",
      )
      .run(id);
    this.db
      .prepare(
        "DELETE FROM run_inputs WHERE run_id IN (SELECT id FROM runs WHERE thread_id=?)",
      )
      .run(id);
    this.db.prepare("DELETE FROM context_redactions WHERE thread_id=?").run(id);
    this.db.prepare("DELETE FROM device_context WHERE thread_id=?").run(id);
  }
}
