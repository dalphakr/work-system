import { randomBytes, randomUUID } from "node:crypto";
import { hostname } from "node:os";
import { agentRunCommands as commands } from "@work-system/protocol/agent-runs";
import {
  type PluginScreenContext,
  pluginScreenContextsInput,
} from "@work-system/protocol/plugin-screen-context";
import { z } from "zod";
import { LocalError } from "./http.ts";
import { postId } from "./post-id.ts";
import type { PrivateStore, PrivateThread, Run } from "./private-store.ts";
import { type PromptSettings, promptSettings } from "./prompt-settings.ts";

const prompt = z.string().trim().min(1).max(80000);
const action = z.enum(["enqueue", "edit", "cancel", "claim"]);
type Action = z.infer<typeof action>;
const definition = z.object({
  // Missing on prompts queued before the answer kept its Agent's name.
  agentName: z.string().optional(),
  projectId: z.string().optional(),
  pluginContexts: pluginScreenContextsInput.optional(),
  aiModelId: z.uuid().optional(),
  runId: z.uuid(),
  threadId: z.uuid(),
  parentThreadId: z.uuid().optional(),
  promptId: z.uuid(),
  answerId: z.uuid(),
  startedAt: z.string(),
  prompt,
  settings: promptSettings,
});
const queueRow = definition.omit({ pluginContexts: true });
const result = commands.enqueue.output;
const draft = z.object({
  prompt,
  pluginContexts: pluginScreenContextsInput.optional(),
  settings: promptSettings,
  aiModelId: z.uuid().nullish(),
  agentName: z.string().optional(),
});
const receiptDraft = draft.omit({ pluginContexts: true });
const change = z.object({
  runId: z.uuid(),
  threadId: z.uuid(),
  revision: z.int().positive(),
  requestId: z.uuid(),
});
const methods = {
  enqueue: commands.enqueue,
  edit: commands.editQueued,
  cancel: commands.cancelQueued,
  claim: commands.claimQueued,
};
const outcomes = {
  enqueue: "queued",
  edit: "edited",
  cancel: "canceled",
  claim: "claimed",
};
const collision = () =>
  new LocalError(
    "request_conflict",
    "The request ID belongs to another action.",
    409,
  );
type Post = (name: string, input: unknown) => Promise<unknown>;
export class RunQueue {
  constructor(privateStore: PrivateStore) {
    this.store = privateStore;
    this.db = privateStore.db;
    this.db.exec(`CREATE TABLE IF NOT EXISTS device_queue(run_id TEXT PRIMARY KEY,thread_id TEXT NOT NULL,data TEXT NOT NULL,
      device_key TEXT NOT NULL,device_name TEXT NOT NULL,revision INTEGER NOT NULL DEFAULT 1, state TEXT NOT NULL DEFAULT 'registering',consumed INTEGER NOT NULL DEFAULT 0);
      CREATE TABLE IF NOT EXISTS queue_actions(request_id TEXT PRIMARY KEY,run_id TEXT NOT NULL,action TEXT NOT NULL,revision INTEGER NOT NULL,draft TEXT,receipt TEXT);
      CREATE INDEX IF NOT EXISTS queue_pending ON queue_actions(run_id) WHERE receipt IS NULL;`);
  }
  private readonly store: PrivateStore;
  private readonly db: PrivateStore["db"];
  private op(
    kind: Action,
    runId: string,
    revision: number,
    requestId: string,
    value?: z.infer<typeof draft>,
  ) {
    const packed = value ? JSON.stringify(value) : null;
    const prior = this.db
      .prepare("SELECT * FROM queue_actions WHERE request_id=?")
      .get(requestId);
    if (prior) {
      if (
        prior.run_id !== runId ||
        prior.action !== kind ||
        prior.revision !== revision ||
        prior.draft !== packed
      )
        throw collision();
      return {
        runId,
        requestId,
        receipt: prior.receipt ? JSON.parse(String(prior.receipt)) : null,
      };
    }
    this.db
      .prepare(
        "INSERT INTO queue_actions(request_id,run_id,action,revision,draft) VALUES(?,?,?,?,?)",
      )
      .run(requestId, runId, kind, revision, packed);
    this.store.onChange?.();
    return { runId, requestId, receipt: null };
  }
  enqueue(
    t: PrivateThread,
    requestId: string,
    text: string,
    settings: PromptSettings,
    parentThreadId?: string,
    offer?: import("./run-widgets.ts").RunOffer,
    aiModelId?: string,
    agentName?: string,
    pluginContexts?: PluginScreenContext[],
  ) {
    const value = draft.parse({
      prompt: text,
      settings,
      aiModelId,
      agentName,
      pluginContexts,
    });
    const prior = this.db
      .prepare(
        "SELECT q.run_id,q.thread_id,q.data FROM device_queue q JOIN queue_actions a USING(run_id) WHERE request_id=?",
      )
      .get(requestId);
    if (
      prior &&
      (prior.thread_id !== t.id ||
        definition.parse(JSON.parse(String(prior.data))).parentThreadId !==
          parentThreadId)
    )
      throw collision();
    const runId = prior ? String(prior.run_id) : postId();
    if (!prior) {
      this.store.delivery.widgets.freeze(runId, t.connectionId, offer);
      const data = definition.parse({
        runId,
        threadId: t.id,
        projectId: t.projectId ?? undefined,
        aiModelId,
        parentThreadId,
        promptId: postId(),
        answerId: postId(),
        startedAt: new Date().toISOString(),
        ...value,
      });
      this.db
        .prepare(
          "INSERT INTO device_queue(run_id,thread_id,data,device_key,device_name) VALUES(?,?,?,?,?)",
        )
        .run(
          runId,
          t.id,
          JSON.stringify(data),
          randomBytes(32).toString("hex"),
          hostname().slice(0, 256) || "Desktop",
        );
    }
    return this.op("enqueue", runId, 1, requestId, value);
  }
  change(
    kind: "edit" | "cancel",
    input: unknown,
    value?: z.infer<typeof draft>,
  ) {
    const p = change.parse(input);
    if (
      !this.db
        .prepare("SELECT 1 FROM device_queue WHERE run_id=? AND thread_id=?")
        .get(p.runId, p.threadId)
    )
      throw new LocalError(
        "not_found",
        "Queued run not found on this device.",
        404,
      );
    return this.op(kind, p.runId, p.revision, p.requestId, value);
  }
  // The transcript retains pending and canceled posts. They were never input
  // to the harness. An explicit Retry reuses both post IDs for a new run.
  unstartedPosts(threadId: string) {
    const rows = this.db
      .prepare(
        `SELECT json_extract(q.data,'$.promptId') AS prompt,
                json_extract(q.data,'$.answerId') AS answer
         FROM device_queue q WHERE q.thread_id=? AND q.consumed=0
         AND NOT EXISTS (SELECT 1 FROM run_retries WHERE previous_id=q.run_id)`,
      )
      .all(threadId);
    return new Set(rows.flatMap((r) => [String(r.prompt), String(r.answer)]));
  }
  list(threadId: string) {
    return this.db
      .prepare(
        "SELECT data,revision,state FROM device_queue WHERE thread_id=? AND state IN ('registering','queued','refused','conflict') ORDER BY rowid",
      )
      .all(threadId)
      .map((r) => ({
        ...queueRow.parse(JSON.parse(String(r.data))),
        revision: r.revision,
        state: r.state,
      }));
  }
  receipt(threadId: string, requestId: string) {
    const r = this.db
      .prepare(
        "SELECT a.receipt,a.draft,a.run_id FROM queue_actions a JOIN device_queue q USING(run_id) WHERE a.request_id=? AND q.thread_id=?",
      )
      .get(requestId, threadId);
    if (!r) throw new LocalError("not_found", "Queue action not found.", 404);
    return {
      requestId,
      runId: r.run_id,
      receipt: r.receipt ? JSON.parse(String(r.receipt)) : null,
      draft: r.draft ? receiptDraft.parse(JSON.parse(String(r.draft))) : null,
    };
  }
  /** A null project counts the whole device queue. */
  countProject(projectId: string | null, excludeRunId?: string) {
    const row = this.db
      .prepare(
        `SELECT COUNT(*) AS count
         FROM device_queue q
         LEFT JOIN threads t ON t.id = q.thread_id
         WHERE q.state IN ('registering', 'queued')
           AND q.consumed = 0
           AND (? IS NULL OR COALESCE(json_extract(q.data, '$.projectId'), json_extract(t.data, '$.projectId')) = ?)
           AND (? IS NULL OR q.run_id != ?)
           AND NOT EXISTS (
             SELECT 1 FROM queue_actions a
             WHERE a.run_id = q.run_id AND a.action = 'cancel' AND a.receipt IS NULL
           )`,
      )
      .get(projectId, projectId, excludeRunId ?? null, excludeRunId ?? null);
    return Number(row?.count ?? 0);
  }
  /** A null project cancels the whole device queue. */
  cancelProject(projectId: string | null) {
    return this.store.transaction(() => {
      const rows = this.db
        .prepare(
          `SELECT q.run_id,
                  q.revision + (
                    SELECT COUNT(*) FROM queue_actions e
                    WHERE e.run_id = q.run_id AND e.action = 'edit' AND e.receipt IS NULL
                  ) AS next_revision
           FROM device_queue q
           LEFT JOIN threads t ON t.id = q.thread_id
           WHERE q.state IN ('registering', 'queued')
             AND q.consumed = 0
             AND (? IS NULL OR COALESCE(json_extract(q.data, '$.projectId'), json_extract(t.data, '$.projectId')) = ?)
             AND NOT EXISTS (
               SELECT 1 FROM queue_actions a
               WHERE a.run_id = q.run_id AND a.action = 'cancel' AND a.receipt IS NULL
             )`,
        )
        .all(projectId, projectId);
      for (const row of rows)
        this.op(
          "cancel",
          String(row.run_id),
          Number(row.next_revision),
          randomUUID(),
        );
      return rows.length;
    });
  }
  ready() {
    return !!this.db
      .prepare(
        "SELECT 1 FROM queue_actions WHERE receipt IS NULL UNION ALL SELECT 1 FROM device_queue WHERE state='queued' LIMIT 1",
      )
      .get();
  }
  async flush(
    post: Post,
    closed: () => boolean,
    isActive: (threadId: string) => boolean,
    start: (t: PrivateThread, r: Run) => void,
  ) {
    // Send edits and cancels before allocating a new claim. An already-sent claim retains its request ID.
    const rows = this.db
      .prepare(
        `SELECT * FROM device_queue q WHERE state='queued' OR EXISTS(SELECT 1 FROM queue_actions a WHERE a.run_id=q.run_id AND a.receipt IS NULL) ORDER BY q.rowid`,
      )
      .all();
    // A thread whose earlier queued prompt is still waiting to reach the server must not let a later prompt claim first.
    const heldThreads = new Set<string>();
    for (const row of rows) {
      if (closed()) return;
      const q = definition.parse(JSON.parse(String(row.data)));
      const pending = this.db.prepare(
        "SELECT * FROM queue_actions WHERE run_id=? AND receipt IS NULL ORDER BY rowid LIMIT 1",
      );
      let op = pending.get(q.runId);
      if (
        !op &&
        row.state === "queued" &&
        !isActive(q.threadId) &&
        !heldThreads.has(q.threadId)
      ) {
        this.op("claim", q.runId, Number(row.revision), randomUUID());
        op = pending.get(q.runId);
      }
      if (!op) continue;
      const kind = action.parse(op.action);
      // Keep the server's queue positions in local order behind the held prompt.
      if (
        heldThreads.has(q.threadId) &&
        (kind === "enqueue" || kind === "claim")
      )
        continue;
      const thread = this.store.thread(q.threadId);
      const parent = this.store.parentSyncState(q.parentThreadId);
      if (
        kind === "enqueue" &&
        (!this.store.rootSynced(thread) || parent !== "synced")
      ) {
        if (
          parent !== "rejected" &&
          this.store.syncState(thread.id).state !== "rejected"
        ) {
          heldThreads.add(q.threadId);
          continue;
        }
        this.store.transaction(() => {
          this.db
            .prepare("UPDATE queue_actions SET receipt=? WHERE request_id=?")
            .run(
              JSON.stringify({
                error: {
                  code: "not_found",
                  message: "The private thread could not be synchronized.",
                },
              }),
              String(op.request_id),
            );
          this.db
            .prepare("UPDATE device_queue SET state='refused' WHERE run_id=?")
            .run(q.runId);
        });
        continue;
      }
      const edit = op.draft ? draft.parse(JSON.parse(String(op.draft))) : null;
      const transportDraft = edit && {
        prompt: edit.prompt,
        settings: edit.settings,
        agentName: edit.agentName,
      };
      const args = {
        runId: q.runId,
        requestId: String(op.request_id),
        deviceKey: String(row.device_key),
      };
      const body =
        kind === "enqueue"
          ? {
              threadId: q.threadId,
              projectId: q.projectId,
              parentThreadId: q.parentThreadId,
              promptId: q.promptId,
              answerId: q.answerId,
              startedAt: q.startedAt,
              prompt: q.prompt,
              settings: q.settings,
              ...args,
              ...transportDraft,
              delegation: this.store.delivery.widgets.delegation(q.runId),
              queueRevision: 1,
              deviceName: String(row.device_name),
              harness: q.settings.harness,
            }
          : {
              ...args,
              expectedRevision: op.revision,
              ...(kind === "edit" ? transportDraft : {}),
            };
      let ack: z.infer<typeof result>;
      try {
        const command = methods[kind];
        ack = result.parse(await post(command.name, command.input.parse(body)));
      } catch (e) {
        if (closed()) return;
        if (
          e instanceof LocalError &&
          [400, 403, 404, 409, 422].includes(e.status) &&
          !["unknown_command", "command_not_found"].includes(e.code)
        ) {
          this.store.transaction(() => {
            this.db
              .prepare("UPDATE queue_actions SET receipt=? WHERE request_id=?")
              .run(
                JSON.stringify({ error: { code: e.code, message: e.message } }),
                args.requestId,
              );
            if (kind === "enqueue" || kind === "claim")
              this.db
                .prepare(
                  "UPDATE device_queue SET state='refused' WHERE run_id=?",
                )
                .run(q.runId);
          });
          continue;
        }
        throw e;
      }
      if (closed()) return;
      if (
        ack.runId !== q.runId ||
        (ack.outcome !== "waiting" &&
          ack.outcome !== "conflict" &&
          ack.outcome !== outcomes[kind])
      )
        throw Error("Invalid queue acknowledgment.");
      const run = this.store.transaction(() => {
        if (ack.outcome === "waiting") {
          if (kind !== "claim" || ack.state !== "queued")
            throw Error("Invalid waiting acknowledgment.");
          // A waiting claim made no transition. Let pending edits go first on the next sweep.
          this.db
            .prepare("DELETE FROM queue_actions WHERE request_id=?")
            .run(args.requestId);
          return;
        }
        this.db
          .prepare("UPDATE queue_actions SET receipt=? WHERE request_id=?")
          .run(JSON.stringify(ack), args.requestId);
        if (ack.outcome === "conflict") {
          if (ack.state !== "queued" || ack.revision !== row.revision)
            this.db
              .prepare(
                "UPDATE device_queue SET state=?,revision=? WHERE run_id=?",
              )
              .run(
                ack.state === "queued" ? "conflict" : ack.state,
                ack.revision,
                q.runId,
              );
          return;
        }
        const state =
          kind === "claim"
            ? "running"
            : kind === "cancel"
              ? "interrupted"
              : "queued";
        const revision = Number(op.revision) + (kind === "enqueue" ? 0 : 1);
        if (ack.state !== state || ack.revision !== revision)
          throw Error("Invalid queue transition.");
        const data =
          kind === "edit" && edit
            ? {
                ...q,
                ...edit,
                aiModelId:
                  edit.aiModelId === undefined &&
                  edit.settings.model === q.settings.model
                    ? q.aiModelId
                    : (edit.aiModelId ?? undefined),
              }
            : q;
        this.db
          .prepare(
            "UPDATE device_queue SET revision=?,state=?,data=? WHERE run_id=?",
          )
          .run(ack.revision, ack.state, JSON.stringify(data), q.runId);
        if (kind !== "claim" && kind !== "cancel") return;
        const t = this.store.thread(q.threadId);
        const r = this.asRun(q);
        if (kind === "cancel") {
          // The server already wrote the answer. Keep its journal for this
          // device and an explicit Retry, without spending the launch right.
          r.state = "interrupted";
          r.answer = "Canceled before start";
          r.endedAt = r.createdAt;
        } else {
          if (
            !this.db
              .prepare(
                "UPDATE device_queue SET consumed=1 WHERE run_id=? AND consumed=0",
              )
              .run(q.runId).changes
          )
            return;
          t.planMode = r.planMode;
          this.store.saveThread(t, false);
        }
        // The journal and the queue transition must survive a restart together.
        this.store.saveRun(r);
        this.store.retries.remember(r, undefined, true);
        this.store.retries.plugins.remember(r.id, q.pluginContexts);
        this.db
          .prepare(
            `INSERT INTO run_delivery(run_id,answer_id,device_key,device_name,harness,bound,done,last_state)
             VALUES(?,?,?,?,?,1,?,?)`,
          )
          .run(
            r.id,
            r.answerId,
            args.deviceKey,
            String(row.device_name),
            q.settings.harness,
            kind === "cancel" ? 1 : 0,
            kind === "cancel" ? r.state : null,
          );
        if (kind === "cancel") return;
        return { t, r };
      });
      if (run) start(run.t, run.r);
    }
  }
  private asRun(q: z.infer<typeof definition>): Run {
    return {
      id: q.runId,
      agentName: q.agentName,
      projectId: q.projectId,
      aiModelId: q.aiModelId,
      threadId: q.threadId,
      ...(q.parentThreadId && { parentThreadId: q.parentThreadId }),
      prompt: q.prompt,
      answer: "",
      summary: "",
      promptId: q.promptId,
      answerId: q.answerId,
      state: "running",
      settings: q.settings,
      planMode: q.settings.planMode,
      error: null,
      createdAt: new Date().toISOString(),
      endedAt: null,
    };
  }
}
