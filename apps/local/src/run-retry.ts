import type { DatabaseSync } from "node:sqlite";
import { agentRunCommands } from "@work-system/protocol/agent-runs";
import { z } from "zod";
import { LocalError } from "./http.ts";
import { postId } from "./post-id.ts";
import type { PrivateStore, PrivateThread, Run } from "./private-store.ts";
import { type RunLocation, withRunLocation } from "./run-location.ts";
import { RunPluginContexts } from "./run-plugin-context.ts";

export const retryInput = z
  .object({
    threadId: z.uuid(),
    runId: z.uuid(),
    answerId: z.uuid(),
    requestId: z.uuid(),
    expectedMemberId: z.string().min(1),
    expectedWorkspaceId: z.string().min(1),
  })
  .strict();
type Input = z.infer<typeof retryInput>;
const conflict = () =>
  new LocalError(
    "conflict",
    "Only the last failed or interrupted run on this device can be retried.",
    409,
  );

export class RunRetries {
  private readonly store: PrivateStore;
  readonly plugins: RunPluginContexts;
  constructor(store: PrivateStore) {
    this.store = store;
    this.db = store.db;
    this.plugins = new RunPluginContexts(this.db);
    this.db.exec(`CREATE TABLE IF NOT EXISTS run_retries(
      previous_id TEXT PRIMARY KEY, request_id TEXT NOT NULL UNIQUE, new_id TEXT NOT NULL UNIQUE
    );
    CREATE TABLE IF NOT EXISTS run_inputs(run_id TEXT PRIMARY KEY,context TEXT,has_mcp INTEGER NOT NULL);`);
    // 04 8-8: where the last context sent to a thread's session ended.
    this.db.exec(`CREATE TABLE IF NOT EXISTS context_cursors(
      thread_id TEXT PRIMARY KEY, sequence INTEGER NOT NULL, as_of TEXT NOT NULL
    );`);
    // An interrupted import can retry its frozen input before the harness
    // ever received it. Keep that cursor separate until delivery.
    this.db.exec(`CREATE TABLE IF NOT EXISTS pending_context_cursors(
      thread_id TEXT PRIMARY KEY, run_id TEXT NOT NULL, sequence INTEGER NOT NULL, as_of TEXT NOT NULL
    );`);
    // Context assembled on this device while the server was unreachable (04 13-5).
    if (
      !this.db
        .prepare(
          "SELECT 1 FROM pragma_table_info('run_inputs') WHERE name='offline'",
        )
        .get()
    )
      this.db.exec(
        "ALTER TABLE run_inputs ADD COLUMN offline INTEGER NOT NULL DEFAULT 0",
      );
  }
  private readonly db: DatabaseSync;
  // 04 8-5 and 8-7: the Work System context, then the plugin context, then
  // the prompt inside <request>. A new session also gets the run's <location>
  // (8-5 item 2). A resumed session with no changes gets the prompt alone (8-8).
  input(run: Run, pluginContext?: string, location?: RunLocation) {
    const row = this.db
      .prepare("SELECT context,has_mcp FROM run_inputs WHERE run_id=?")
      .get(run.id);
    const stored = typeof row?.context === "string" ? row.context : undefined;
    const context = [
      location ? withRunLocation(stored, location) : stored,
      pluginContext,
    ]
      .filter(Boolean)
      .join("\n");
    return {
      prompt: context
        ? `${context}\n<request>\n${run.prompt}\n</request>`
        : run.prompt,
      withMcp: row?.has_mcp === 1,
    };
  }
  remember(
    run: Run,
    context: string | undefined,
    withMcp: boolean,
    offline = false,
  ) {
    this.db
      .prepare(
        "INSERT INTO run_inputs(run_id,context,has_mcp,offline) VALUES(?,?,?,?)",
      )
      .run(run.id, context ?? null, Number(withMcp), Number(offline));
  }
  hasContext(run: Run) {
    return !!this.db
      .prepare(
        "SELECT 1 FROM run_inputs WHERE run_id=? AND context IS NOT NULL",
      )
      .get(run.id);
  }
  stageCursor(run: Run, cursor: { sequence: number; asOf: string }) {
    this.db
      .prepare("INSERT OR REPLACE INTO pending_context_cursors VALUES(?,?,?,?)")
      .run(run.threadId, run.id, cursor.sequence, cursor.asOf);
  }
  acceptCursor(run: Run) {
    // Publish in a single statement. A crash must not lose a checkpoint
    // between removing the pending row and saving the delivered cursor.
    this.db
      .prepare(
        "INSERT OR REPLACE INTO context_cursors(thread_id,sequence,as_of) SELECT thread_id,sequence,as_of FROM pending_context_cursors WHERE thread_id=? AND run_id=?",
      )
      .run(run.threadId, run.id);
    this.db
      .prepare(
        "DELETE FROM pending_context_cursors WHERE thread_id=? AND run_id=?",
      )
      .run(run.threadId, run.id);
  }
  forgetThread(threadId: string) {
    this.plugins.forgetThread(threadId);
    this.db
      .prepare("DELETE FROM context_cursors WHERE thread_id=?")
      .run(threadId);
    this.db
      .prepare("DELETE FROM pending_context_cursors WHERE thread_id=?")
      .run(threadId);
  }
  contextCursor(threadId: string) {
    const row = this.db
      .prepare("SELECT sequence,as_of FROM context_cursors WHERE thread_id=?")
      .get(threadId);
    return row
      ? { sequence: Number(row.sequence), asOf: String(row.as_of) }
      : undefined;
  }
  rememberContextCursor(
    threadId: string,
    cursor: { sequence: number; asOf: string },
  ) {
    this.db
      .prepare(
        "INSERT INTO context_cursors VALUES(?,?,?) ON CONFLICT(thread_id) DO UPDATE SET sequence=excluded.sequence,as_of=excluded.as_of",
      )
      .run(threadId, cursor.sequence, cursor.asOf);
  }
  // The changes since the last run fill a queued run's empty context once.
  rememberUpdates(run: Run, context: string) {
    this.db
      .prepare(
        "UPDATE run_inputs SET context=? WHERE run_id=? AND context IS NULL",
      )
      .run(context, run.id);
  }
  receipt(p: Input) {
    const row = this.db
      .prepare(`SELECT x.previous_id,x.new_id,r.thread_id,d.answer_id FROM run_retries x
      JOIN runs r ON r.id=x.new_id JOIN run_delivery d ON d.run_id=r.id WHERE x.request_id=?`)
      .get(p.requestId);
    if (!row) return;
    if (
      row.previous_id !== p.runId ||
      row.thread_id !== p.threadId ||
      row.answer_id !== p.answerId
    )
      throw conflict();
    return {
      threadId: p.threadId,
      runId: String(row.new_id),
      answerId: p.answerId,
      requestId: p.requestId,
    };
  }
  create(t: PrivateThread, p: Input) {
    const old = this.store.runs(t.id).at(-1);
    if (
      !old?.settings ||
      old.id !== p.runId ||
      old.answerId !== p.answerId ||
      !["failed", "interrupted"].includes(old.state)
    )
      throw conflict();
    const retired = this.db
      .prepare(
        "UPDATE run_delivery SET retired=1 WHERE run_id=? AND answer_id=? AND retired=0 AND rejection IS NULL",
      )
      .run(old.id, p.answerId);
    if (!retired.changes) throw conflict();
    const next: Run = {
      id: postId(),
      threadId: t.id,
      projectId: old.projectId,
      parentThreadId: old.parentThreadId,
      prompt: old.prompt,
      promptId: old.promptId,
      answerId: old.answerId,
      aiModelId: old.aiModelId,
      agentName: old.agentName,
      settings: old.settings,
      settingsRevision: old.settingsRevision,
      planMode: old.planMode,
      reviewTarget: old.reviewTarget,
      createdAt: new Date(
        Math.max(Date.now(), Date.parse(old.createdAt)),
      ).toISOString(),
      postCreatedAt: old.postCreatedAt ?? old.createdAt,
      endedAt: null,
      state: "running",
      answer: "",
      summary: "",
      error: null,
    };
    this.store.saveRun(next);
    this.store.delivery.create(next, t);
    this.db
      .prepare("INSERT INTO run_retries VALUES(?,?,?)")
      .run(old.id, p.requestId, next.id);
    this.db
      .prepare(
        "INSERT INTO run_inputs(run_id,context,has_mcp,offline) SELECT ?,context,has_mcp,offline FROM run_inputs WHERE run_id=?",
      )
      .run(next.id, old.id);
    this.db
      .prepare(
        "UPDATE pending_context_cursors SET run_id=? WHERE thread_id=? AND run_id=?",
      )
      .run(next.id, t.id, old.id);
    this.plugins.copy(next.id, old.id);
    this.store.onChange?.();
    return next;
  }
  ready() {
    return this.db
      .prepare(`SELECT x.new_id FROM run_retries x JOIN run_delivery before ON before.run_id=x.previous_id
      JOIN run_delivery after ON after.run_id=x.new_id WHERE before.done<>0 AND after.bound=0 AND after.rejection IS NULL ORDER BY x.rowid`)
      .all()
      .map((r) => String(r.new_id));
  }
  async bind(
    id: string,
    post: (name: string, body: unknown) => Promise<unknown>,
    closed: () => boolean,
  ) {
    const row = this.db
      .prepare(`SELECT x.*,r.data,b.device_key AS old_key,b.rejection,a.device_key,a.answer_id FROM run_retries x
      JOIN runs r ON r.id=x.new_id JOIN run_delivery b ON b.run_id=x.previous_id JOIN run_delivery a ON a.run_id=x.new_id
      WHERE x.new_id=? AND b.done<>0 AND a.bound=0 AND a.rejection IS NULL`)
      .get(id);
    if (!row) return;
    if (row.rejection) {
      this.store.delivery.reject(id, String(row.rejection));
      return;
    }
    const startedAt = z
      .object({ createdAt: z.iso.datetime() })
      .parse(JSON.parse(String(row.data))).createdAt;
    const c = agentRunCommands.retry;
    const input = c.input.parse({
      runId: row.previous_id,
      deviceKey: row.old_key,
      newRunId: id,
      newDeviceKey: row.device_key,
      requestId: row.request_id,
      startedAt,
      delegation: this.store.delivery.widgets.delegation(id),
    });
    const ack = c.output.parse(await post(c.name, input));
    if (ack.runId !== id || ack.answerId !== row.answer_id)
      throw Error("Incorrect retry acknowledgment.");
    if (!closed())
      this.db.prepare("UPDATE run_delivery SET bound=1 WHERE run_id=?").run(id);
  }
}
