import type { DatabaseSync } from "node:sqlite";
import { agentRunCommands } from "@work-system/protocol/agent-runs";
import { z } from "zod";
import { ContextCheckpoints } from "./context-checkpoints.ts";
import { ContextJournal } from "./context-journal.ts";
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
  readonly checkpoints: ContextCheckpoints;
  readonly journal: ContextJournal;
  readonly plugins: RunPluginContexts;
  constructor(store: PrivateStore) {
    this.store = store;
    this.db = store.db;
    this.plugins = new RunPluginContexts(this.db);
    this.db.exec(`CREATE TABLE IF NOT EXISTS run_retries(
      previous_id TEXT PRIMARY KEY, request_id TEXT NOT NULL UNIQUE, new_id TEXT NOT NULL UNIQUE
    );
    CREATE TABLE IF NOT EXISTS run_inputs(run_id TEXT PRIMARY KEY,context TEXT,has_mcp INTEGER NOT NULL);`);
    this.journal = new ContextJournal(this.db);
    this.checkpoints = new ContextCheckpoints(this.db);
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
  input(
    run: Run,
    pluginContext?: string,
    location?: RunLocation,
    staged?: string,
  ) {
    const row = this.db
      .prepare("SELECT context,has_mcp,offline FROM run_inputs WHERE run_id=?")
      .get(run.id);
    // Online content is only available from this attempt's validated stage.
    const stored =
      staged ??
      (row?.offline === 1 && typeof row?.context === "string"
        ? row.context
        : undefined);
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
  forgetThread(threadId: string) {
    this.plugins.forgetThread(threadId);
    this.checkpoints.forget(threadId);
  }
  contextCursor(threadId: string) {
    return this.checkpoints.read(threadId)?.saved?.cursor;
  }
  setContext(run: Run, text: string | undefined, offline = false) {
    this.db
      .prepare("UPDATE run_inputs SET context=?,offline=? WHERE run_id=?")
      .run(text ?? null, Number(offline), run.id);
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
    this.store.plans.assertRetryable(old);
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
        "INSERT INTO run_inputs(run_id,context,has_mcp,offline) SELECT ?,NULL,has_mcp,0 FROM run_inputs WHERE run_id=?",
      )
      .run(next.id, old.id);
    // Retry preserves the request and tool policy. External and plugin
    // selections are snapshots, not permission to send them again.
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
