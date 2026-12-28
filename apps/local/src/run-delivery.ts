import { randomBytes } from "node:crypto";
import { hostname } from "node:os";
import type { DatabaseSync } from "node:sqlite";
import {
  agentRunCommands as c,
  maskLegacyRunImage,
  projectRunLog,
  promptSettings,
  type RunLogItem,
} from "@work-system/protocol/agent-runs";
import { publicRunRowItem } from "@work-system/protocol/run-row-tools";
import { z } from "zod";
import { LocalError } from "./http.ts";
import type { PrivateThread, Run } from "./private-store.ts";
import { journalProjection } from "./run-events.ts";
import { contextAssembledMethod, eventSchema, RunLog } from "./run-log.ts";
import { trackedTools } from "./run-privacy.ts";
import { rowLogPayload, trackedResponse } from "./run-row-privacy.ts";
import { RunWidgets, serverAnswer } from "./run-widgets.ts";

type Post = (name: string, input: unknown) => Promise<unknown>;
type Flight = {
  kind: "update" | "respond" | "childLog";
  input: Record<string, unknown>;
  end: number;
  terminal: boolean;
};
const flight = z.object({
  kind: z.enum(["update", "respond", "childLog"]),
  input: z.record(z.string(), z.unknown()),
  end: z.number(),
  terminal: z.boolean(),
});
const terminal = (state: Run["state"]) =>
  ["completed", "failed", "interrupted"].includes(state);
const completedImage = z.object({
  type: z.literal("imageGeneration"),
  status: z.literal("completed"),
});
const readyDelivery = `d.bound=1 AND (d.done=0 OR
  (d.done=1 AND d.retired=0 AND EXISTS(SELECT 1 FROM run_events e WHERE e.run_id=d.run_id AND e.seq>d.position AND json_extract(e.data,'$.afterParentEnd')=1)))`;

export class RunDelivery {
  private readonly db: DatabaseSync;
  readonly widgets: RunWidgets;
  onContextLost?: (run: Run) => void;
  // Projection state per run, applied through `seq`, so each batch continues after the last one.
  private readonly projections = new Map<
    string,
    { log: RunLog; seq: number }
  >();
  constructor(db: DatabaseSync) {
    this.db = db;
    db.exec(
      `CREATE TABLE IF NOT EXISTS run_context_access(run_id TEXT PRIMARY KEY, access_id TEXT NOT NULL);
       CREATE TABLE IF NOT EXISTS context_tool_runs(run_id TEXT PRIMARY KEY);`,
    );
    this.widgets = new RunWidgets(db);
    const table = `CREATE TABLE IF NOT EXISTS run_delivery(run_id TEXT PRIMARY KEY,answer_id TEXT NOT NULL,device_key TEXT NOT NULL,device_name TEXT NOT NULL,harness TEXT NOT NULL,bound INTEGER DEFAULT 0 NOT NULL,position INTEGER DEFAULT 0 NOT NULL,update_seq INTEGER DEFAULT 0 NOT NULL,last_at INTEGER DEFAULT 0 NOT NULL,last_state TEXT,done INTEGER DEFAULT 0 NOT NULL,rejection TEXT,flight TEXT,retired INTEGER NOT NULL DEFAULT 0)`;
    db.exec(table);
    if (
      !db
        .prepare("PRAGMA table_info(run_delivery)")
        .all()
        .some((row) => row.name === "retired")
    ) {
      db.exec("BEGIN IMMEDIATE");
      try {
        db.exec(`ALTER TABLE run_delivery RENAME TO run_delivery_legacy;
          ${table}; INSERT INTO run_delivery SELECT *,0 FROM run_delivery_legacy;
          DROP TABLE run_delivery_legacy; COMMIT`);
      } catch (error) {
        if (db.isTransaction) db.exec("ROLLBACK");
        throw error;
      }
    }
    db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS run_delivery_answer ON run_delivery(answer_id) WHERE retired=0;
      CREATE TABLE IF NOT EXISTS thread_choice_revisions(thread_id TEXT PRIMARY KEY,revision INTEGER NOT NULL)`);
  }
  /** Private provenance for the answer, bound before any model output.
   * Already prepared flights are immutable, including across restarts. */
  contextAccess(runId: string, accessId?: string) {
    if (accessId)
      this.db
        .prepare("INSERT OR REPLACE INTO run_context_access VALUES(?,?)")
        .run(runId, accessId);
    else
      this.db
        .prepare("DELETE FROM run_context_access WHERE run_id=?")
        .run(runId);
  }
  // A run can read a guarded excerpt after its original dispatch. Include
  // every completed local answer on replay, even for an empty original input
  // or an answer already present in a retained native session.
  replayStatus(threadId: string, currentId?: string) {
    const synced = new Set<string>(),
      unverified = new Set<string>(),
      discarded = new Set<string>();
    const rows = this.db
      .prepare(`SELECT d.answer_id,d.bound,d.done,d.rejection,
      json_extract(r.data,'$.state') AS state,t.run_id AS delegated
      FROM runs r JOIN run_delivery d ON d.run_id=r.id
      LEFT JOIN context_tool_runs t ON t.run_id=r.id
      WHERE r.thread_id=? AND d.retired=0 AND r.id<>?
      AND NOT EXISTS(SELECT 1 FROM context_redactions x WHERE x.thread_id=r.thread_id AND x.post_id=d.answer_id)
      AND NOT EXISTS(SELECT 1 FROM context_revisions x WHERE x.run_id=r.id AND x.suppressed=1)`)
      .iterate(threadId, currentId ?? "");
    for (const row of rows) {
      const id = String(row.answer_id);
      if (
        row.done === 1 &&
        row.bound === 1 &&
        !row.rejection &&
        row.state === "completed"
      )
        synced.add(id);
      else if (
        row.rejection ||
        (row.delegated &&
          (row.state === "failed" || row.state === "interrupted"))
      )
        discarded.add(id);
      else if (row.delegated) unverified.add(id);
    }
    return { synced, unverified, discarded };
  }
  finished(runId: string) {
    return !!this.db
      .prepare(
        "SELECT 1 FROM run_delivery WHERE run_id=? AND done=1 AND retired=0 AND rejection IS NULL",
      )
      .get(runId);
  }
  choiceRevision(threadId: string) {
    return Number(
      this.db
        .prepare(
          "SELECT revision FROM thread_choice_revisions WHERE thread_id=?",
        )
        .get(threadId)?.revision ?? 0,
    );
  }
  create(run: Run, t: PrivateThread) {
    this.db
      .prepare(
        "INSERT INTO run_delivery(run_id,answer_id,device_key,device_name,harness) VALUES(?,?,?,?,?)",
      )
      .run(
        run.id,
        run.answerId,
        randomBytes(32).toString("hex"),
        hostname().slice(0, 256) || "Desktop",
        t.harness,
      );
  }
  deviceKey(runId: string) {
    const row = this.db
      .prepare(
        "SELECT device_key FROM run_delivery WHERE run_id=? AND retired=0 AND bound=1 AND rejection IS NULL AND done=0",
      )
      .get(runId);
    if (!row)
      throw new LocalError(
        "sync_pending",
        "Wait for this run to finish registering before changing an Issue.",
        409,
      );
    // A delegated tool may extend the server's private manifest without
    // producing a visible tool event. Until synced, its history is unverified.
    this.db
      .prepare("INSERT OR IGNORE INTO context_tool_runs VALUES(?)")
      .run(runId);
    return z
      .string()
      .regex(/^[a-f0-9]{64}$/)
      .parse(row?.device_key);
  }
  managed(answerId: string) {
    return !!this.db
      .prepare("SELECT 1 FROM run_delivery WHERE answer_id=?")
      .get(answerId);
  }
  async bind(answerId: string, post: Post, closed: () => boolean) {
    const r = this.db
      .prepare(
        "SELECT d.*,r.data FROM run_delivery d JOIN runs r ON r.id=d.run_id WHERE d.answer_id=? AND NOT EXISTS(SELECT 1 FROM run_retries x WHERE x.new_id=d.run_id)",
      )
      .get(answerId);
    if (!r || r.bound) return;
    const run = z
      .object({
        id: z.string(),
        threadId: z.string(),
        projectId: z.string().optional(),
        parentThreadId: z.uuid().optional(),
        createdAt: z.string(),
        pluginMessageRequestId: c.bind.input.shape.pluginMessageRequestId,
        settings: promptSettings.optional(),
        settingsRevision: z.int().nonnegative().optional(),
        agentName: z.string().optional(),
      })
      .parse(JSON.parse(String(r.data)));
    const input = c.bind.input.parse({
      runId: run.id,
      threadId: run.threadId,
      projectId: run.projectId,
      parentThreadId: run.parentThreadId,
      answerId,
      deviceName: r.device_name,
      deviceKey: r.device_key,
      harness: r.harness,
      agentName: run.agentName,
      startedAt: run.createdAt,
      pluginMessageRequestId: run.pluginMessageRequestId,
      delegation: this.widgets.delegation(run.id),
      // Older unacknowledged binds may already have reached the server without settings.
      ...(run.settingsRevision !== undefined && {
        settings: run.settings,
        settingsRevision: run.settingsRevision,
      }),
    });
    const ack = c.bind.output.parse(await post(c.bind.name, input));
    if (ack.runId !== run.id) throw Error("Incorrect run acknowledgment.");
    if (closed()) return;
    this.db.exec("BEGIN IMMEDIATE");
    try {
      if (ack.settingsApplied && ack.settingsRevision !== undefined)
        this.db
          .prepare(`INSERT INTO thread_choice_revisions(thread_id,revision) VALUES(?,?)
          ON CONFLICT(thread_id) DO UPDATE SET revision=max(revision,excluded.revision)`)
          .run(run.threadId, ack.settingsRevision);
      this.db
        .prepare("UPDATE run_delivery SET bound=1 WHERE run_id=?")
        .run(run.id);
      this.db.exec("COMMIT");
    } catch (error) {
      if (this.db.isTransaction) this.db.exec("ROLLBACK");
      throw error;
    }
  }
  private *events(runId: string, through = Number.MAX_SAFE_INTEGER, after = 0) {
    const registered = trackedTools(this.db, runId);
    for (const r of this.db
      .prepare(
        "SELECT seq,data FROM run_events WHERE run_id=? AND seq>? AND seq<=? ORDER BY seq",
      )
      .iterate(runId, after, through)) {
      const event = eventSchema.parse({
        ...JSON.parse(String(r.data)),
        seq: r.seq,
      });
      if (
        event.method === "item/completed" &&
        event.nativeThreadId &&
        event.itemId &&
        completedImage.safeParse(event.payload.item).success
      ) {
        const key = JSON.stringify([runId, event.nativeThreadId, event.itemId]);
        const id = this.db
          .prepare(
            "SELECT id FROM agent_attachments WHERE run_id=? AND request=? AND ready=1",
          )
          .get(runId, key)?.id;
        if (typeof id === "string") event.generatedAttachmentId = id;
      }
      event.payload = journalProjection(
        event.method,
        rowLogPayload(this.db, runId, event, registered),
      );
      yield { ...event, registered };
    }
  }
  private log(runId: string) {
    const row = this.db
      .prepare(
        "SELECT json_extract(t.data,'$.cwd') AS cwd,i.offline FROM runs r LEFT JOIN threads t ON t.id=r.thread_id LEFT JOIN run_inputs i ON i.run_id=r.id WHERE r.id=?",
      )
      .get(runId);
    return new RunLog(
      typeof row?.cwd === "string" ? row.cwd : undefined,
      row?.offline === 1,
    );
  }
  completedReferences(runId: string) {
    // The pre-edit work log can contain the old final answer and excerpts.
    if (
      this.db
        .prepare(
          "SELECT 1 FROM context_revisions WHERE run_id=? AND revision>0",
        )
        .get(runId)
    )
      return [];
    const log = this.log(runId);
    for (const event of this.events(runId)) log.apply(event);
    return log.rows
      .filter(
        ({ entry }) =>
          !entry.parentItemId &&
          entry.finishedAt &&
          ["message", "command", "file_change", "tool_call"].includes(
            entry.kind,
          ),
      )
      .sort((a, b) => a.cursor - b.cursor)
      .map(({ entry }) => ({
        kind: entry.kind,
        finishedAt: entry.finishedAt ?? entry.at,
        seq: entry.seq,
        revision: entry.revision,
        text:
          entry.kind === "message"
            ? entry.detail.text
            : JSON.stringify(entry.detail),
      }));
  }
  historyReady(
    threadId: string,
    baseRunId: string,
    activeRunId: string | null,
    cursor: number,
  ) {
    const pending = this.db
      .prepare(`SELECT 1 FROM runs r JOIN run_delivery d ON d.run_id=r.id
      WHERE r.thread_id=? AND r.rowid <= (SELECT rowid FROM runs WHERE id=?)
      AND d.rejection IS NULL AND (
        (r.id IS NOT ? AND d.done=0) OR (r.id=? AND (d.bound=0 OR d.position<?))) LIMIT 1`)
      .get(threadId, baseRunId, activeRunId, activeRunId, cursor);
    return !pending;
  }
  view(
    threadId: string,
    answerId: string,
    after: number,
    limit: number,
    contextOnly = false,
  ) {
    const r = this.db
      .prepare(
        "SELECT d.device_name,d.update_seq,d.harness,r.data FROM run_delivery d JOIN runs r ON r.id=d.run_id WHERE d.answer_id=? AND d.retired=0 AND r.thread_id=?",
      )
      .get(answerId, threadId);
    if (!r) return { run: null, items: [], nextCursor: after, hasMore: false };
    const run = this.widgets.display(JSON.parse(String(r.data)));
    const log = this.log(run.id);
    let cursor = 0;
    for (const e of this.events(run.id)) {
      log.apply(e);
      cursor = e.seq;
    }
    // Completion updates the receipt's cursor, sometimes past the answer.
    // An explicit one-row expansion addresses the receipt by its identity.
    const rows = log.rows
        .filter(
          (x) =>
            x.cursor > after &&
            (!contextOnly ||
              (x.entry.kind === "context" &&
                x.entry.method === contextAssembledMethod)),
        )
        .sort((a, b) => a.cursor - b.cursor),
      items = rows.slice(0, limit);
    const pending = log.rows.flatMap((x) =>
      x.entry.kind === "request" && x.resolution?.status === "pending"
        ? [x.entry.request]
        : [],
    );
    const inputs = pending.filter(
      (x) => x.kind === "question" || x.kind === "mcp_input",
    ).length;
    return {
      run: {
        runId: run.id,
        threadId,
        answerId,
        harness: r.harness,
        deviceName: r.device_name,
        state: run.state,
        startedAt: run.createdAt,
        finishedAt: run.endedAt,
        durationMs: Math.max(
          0,
          Date.parse(run.endedAt ?? new Date().toISOString()) -
            Date.parse(run.createdAt),
        ),
        error: run.error,
        updateSeq: Number(r.update_seq),
        lastSeq: log.rows.length,
        cursor,
        body: run.answer,
        logsVisible: true,
        pendingApprovals: pending.length - inputs,
        pendingInputs: inputs,
      },
      items,
      nextCursor: items.at(-1)?.cursor ?? cursor,
      hasMore: rows.length > items.length,
    };
  }
  private next(
    run: Run,
    position: number,
    updateSeq: number,
    lastAt: number,
    lastState: string,
    childOnly: boolean,
  ): Flight | undefined {
    // A cache ahead of the confirmed position belongs to a batch that was not sent; replay from the start.
    const cached = this.projections.get(run.id);
    const projection =
      cached && cached.seq <= position
        ? cached
        : { log: this.log(run.id), seq: 0 };
    const start = projection.seq;
    this.projections.set(run.id, projection);
    const log = projection.log;
    const dirty = new Map<number, RunLogItem>(),
      expireRequestIds: string[] = [];
    const recent = this.db
      .prepare("SELECT max(seq) AS seq FROM run_events WHERE run_id=?")
      .get(run.id);
    const late =
      !childOnly && terminal(run.state)
        ? this.db
            .prepare(
              `SELECT seq FROM run_events WHERE run_id=? AND seq>? AND json_extract(data,'$.afterParentEnd')=1 ORDER BY seq LIMIT 1`,
            )
            .get(run.id, position)
        : undefined;
    const last = late ? Number(late.seq) - 1 : Number(recent?.seq ?? 0);
    if (childOnly && position === last) return;
    const now = Date.now();
    if (last === position && lastState === run.state && !terminal(run.state)) {
      if (now - lastAt < 30000) return;
      return {
        kind: "update",
        input: { updateSeq: updateSeq + 1 },
        end: position,
        terminal: false,
      };
    }
    if (
      last > position &&
      !terminal(run.state) &&
      lastState === run.state &&
      now - lastAt < 5000 &&
      !this.db
        .prepare(
          "SELECT 1 FROM run_events WHERE run_id=? AND seq>? AND json_extract(data,'$.kind')<>'notification' LIMIT 1",
        )
        .get(run.id, position)
    )
      return;
    let end = position;
    for (const e of this.events(
      run.id,
      Math.min(last, position + 100),
      start,
    )) {
      if (e.seq <= position) {
        log.apply(e);
        projection.seq = e.seq;
        continue;
      }
      if (e.kind === "response" && end > position) break;
      const row = log.apply(e);
      end = e.seq;
      projection.seq = end;
      if (!row) continue;
      if (
        e.kind === "response" &&
        row.entry.kind === "request" &&
        row.resolution?.status === "resolved"
      ) {
        const {
          status: _status,
          at: resolvedAt,
          truncation: _cut,
          ...receipt
        } = row.resolution;
        return {
          kind: "respond",
          input: { requestId: row.entry.request.id, resolvedAt, ...receipt },
          end,
          terminal: false,
        };
      }
      if (e.kind === "resolved" || e.kind === "expired") {
        if (
          row.entry.kind === "request" &&
          row.resolution?.status === "expired"
        )
          expireRequestIds.push(row.entry.request.id);
      } else dirty.set(row.entry.seq, row.entry);
    }
    const state = end === last ? run.state : "running";
    const projected: RunLogItem[] = [];
    let patchBudget = 128000;
    for (const r of log.rows) {
      if (r.entry.kind !== "file_change" && !dirty.has(r.entry.seq)) continue;
      const { entry, patchChars } = projectRunLog(r.entry, patchBudget);
      patchBudget = Math.max(0, patchBudget - patchChars);
      // Source IDs, omissions and summary references are private. Even old
      // journal rows can be projected after a client upgrade.
      if (dirty.has(entry.seq))
        projected.push(
          entry.kind === "context"
            ? {
                ...entry,
                detail: { ...entry.detail, threadIds: [], omitted: [] },
              }
            : entry,
        );
    }
    if (childOnly)
      return {
        kind: "childLog",
        end,
        terminal: false,
        input: {
          workLog: projected.filter(
            (entry) => entry.kind === "subagent" || !!entry.parentItemId,
          ),
        },
      };
    const input = {
      updateSeq: updateSeq + 1,
      state,
      workLog: projected,
      expireRequestIds,
      ...(terminal(state) && run.modelUsage && { modelUsage: run.modelUsage }),
      ...((end === last ||
        projected.some((e) => e.kind === "image" && e.detail.attachmentId)) && {
        body: run.answer,
      }),
      ...(end === last
        ? {
            error: run.error,
            durationMs: Math.min(
              2147483647,
              Math.max(
                0,
                (run.endedAt ? Date.parse(run.endedAt) : now) -
                  Date.parse(run.createdAt),
              ),
            ),
          }
        : {}),
    };
    return { kind: "update", input, end, terminal: terminal(state) };
  }
  rejectBind(answerId: string, reason: string) {
    this.db
      .prepare(`UPDATE run_delivery SET done=-1,rejection=? WHERE answer_id=? AND bound=0 AND
      NOT EXISTS(SELECT 1 FROM run_retries WHERE new_id=run_delivery.run_id)`)
      .run(reason, answerId);
  }
  reject(runId: string, reason: string) {
    this.db
      .prepare("UPDATE run_delivery SET done=-1,rejection=? WHERE run_id=?")
      .run(reason, runId);
  }
  threadStatus(threadId: string) {
    return this.db
      .prepare(`SELECT d.rejection, d.done,d.position, d.last_state,
      json_extract(r.data,'$.state') AS state,
      (SELECT max(seq) FROM run_events e WHERE e.run_id=r.id) AS tail
      FROM run_delivery d JOIN runs r ON r.id=d.run_id WHERE r.thread_id=? AND (d.done<>1 OR ${readyDelivery})`)
      .all(threadId);
  }
  ready() {
    return this.db
      .prepare(
        `SELECT run_id FROM run_delivery d WHERE ${readyDelivery} ORDER BY last_at,run_id`,
      )
      .all()
      .map((r) => String(r.run_id));
  }
  async flush(
    runId: string,
    post: Post,
    closed: () => boolean,
    resultCall?: (
      token: string,
      name: string,
      body: unknown,
    ) => Promise<unknown>,
  ) {
    const r = this.db
      .prepare(
        `SELECT d.*,r.data FROM run_delivery d JOIN runs r ON r.id=d.run_id WHERE d.run_id=? AND ${readyDelivery}`,
      )
      .get(runId);
    if (!r) return false;
    const run: Run = JSON.parse(String(r.data));
    const f = r.flight
      ? flight.parse(JSON.parse(String(r.flight)))
      : this.next(
          run,
          Number(r.position),
          Number(r.update_seq),
          Number(r.last_at),
          String(r.last_state ?? ""),
          r.done === 1,
        );
    if (!f) return false;
    if (!r.flight && f.kind === "update") {
      const access = this.db
        .prepare("SELECT access_id FROM run_context_access WHERE run_id=?")
        .get(runId);
      if (access) f.input.contextAccessId = access.access_id;
    }
    if (f.terminal && !r.flight) {
      const pending = this.widgets.pending(runId, Number(f.input.updateSeq));
      if (pending) Object.assign(f.input, pending);
      else f.input.body = this.widgets.body(runId, run.answer);
    }
    let confirmedSeq = Number(f.input.updateSeq ?? r.update_seq);
    let finalBody =
      f.terminal && typeof f.input.body === "string" ? f.input.body : undefined;
    const deviceName = String(r.device_name);
    const body = {
      ...f.input,
      runId,
      deviceKey: String(r.device_key),
      ...(typeof f.input.body === "string" && {
        body: serverAnswer(f.input.body, deviceName),
      }),
    };
    if (!r.flight)
      this.db
        .prepare("UPDATE run_delivery SET flight=? WHERE run_id=?")
        .run(JSON.stringify(f), runId);
    const registered = trackedTools(this.db, runId);
    if (f.kind === "childLog") {
      if (Array.isArray(f.input.workLog) && f.input.workLog.length) {
        const input = c.syncChildLog.input.parse(body);
        input.workLog = input.workLog.map((entry) =>
          publicRunRowItem(maskLegacyRunImage(entry), registered),
        );
        const ack = c.syncChildLog.output.parse(
          await post(c.syncChildLog.name, input),
        );
        if (
          ack.runId !== runId ||
          ack.lastSeq < Math.max(...input.workLog.map((e) => e.seq))
        )
          throw new Error("Incorrect child history acknowledgment.");
      }
      if (!closed())
        this.db
          .prepare(
            "UPDATE run_delivery SET position=?,flight=NULL WHERE run_id=? AND retired=0 AND done=1",
          )
          .run(f.end, runId);
      return true;
    }
    if (f.kind === "respond") {
      const input = c.respond.input.parse(body);
      if (
        r.flight &&
        trackedResponse(this.db, runId, registered, { key: input.requestId })
      ) {
        delete input.feedback;
        delete input.answer;
        delete input.granted;
      }
      const ack = c.respond.output.parse(await post(c.respond.name, input));
      if (
        ack.requestId !== input.requestId ||
        ack.resolution.status !== "resolved" ||
        ack.resolution.responseId !== input.responseId
      )
        throw new Error("Incorrect response acknowledgment.");
    } else {
      const input = c.update.input.parse(body);
      if (input.workLog)
        input.workLog = input.workLog.map((entry) =>
          publicRunRowItem(maskLegacyRunImage(entry), registered),
        );
      // A retry may reuse a flight persisted before account quotas were private.
      for (const item of input.workLog ?? []) {
        if (item.kind === "context") {
          item.detail.threadIds = [];
          item.detail.omitted = [];
        }
        if (
          item.method === "account/rateLimits/updated" &&
          item.kind === "unknown"
        )
          item.detail = {};
      }
      const update = async () => {
        const ack = c.update.output.parse(await post(c.update.name, input));
        if (ack.runId !== runId || ack.updateSeq < input.updateSeq)
          throw Error("Incorrect update acknowledgment.");
        return ack;
      };
      const ack = await update().catch((error: unknown) => {
        if (
          !(error instanceof LocalError) ||
          error.code !== "context_changed" ||
          !input.contextAccessId ||
          closed()
        )
          throw error;
        // A rejected delivery has not consumed this sequence. Retire it with
        // a bodyless interruption. Persist that exact replacement before
        // retrying, never transmit the answer without its provenance.
        this.onContextLost?.(run);
        const last = this.db
          .prepare("SELECT max(seq) AS seq FROM run_events WHERE run_id=?")
          .get(runId);
        const interrupted: Flight = {
          kind: "update",
          terminal: true,
          end: Number(last?.seq ?? f.end),
          input: { updateSeq: input.updateSeq, state: "interrupted" },
        };
        this.db
          .prepare("UPDATE run_delivery SET flight=? WHERE run_id=?")
          .run(JSON.stringify(interrupted), runId);
        this.projections.delete(runId);
        return undefined;
      });
      if (!ack) return true;
      if (input.pendingUpdateSeq && !closed()) {
        const retired = () =>
          this.db
            .prepare("SELECT retired FROM run_delivery WHERE run_id=?")
            .get(runId)?.retired === 1;
        if (!retired()) {
          if (!resultCall) throw Error("Result transport unavailable.");
          const finished = () => closed() || retired();
          const deliver = (grant: typeof ack) =>
            this.widgets.deliver(
              run,
              input,
              grant,
              resultCall,
              finished,
              deviceName,
            );
          const confirmed = await deliver(ack).catch(async (error: unknown) => {
            if (finished()) return;
            if (
              !(error instanceof LocalError) ||
              ![
                "unauthenticated",
                "forbidden",
                "conflict",
                "invalid_widget",
                "invalid_input",
              ].includes(error.code)
            )
              throw error;
            // Original session distinguishes expired credentials, a newer edit and revoked access.
            const renewed = await update();
            if (finished()) return;
            return deliver(renewed);
          });
          if (!confirmed || closed()) return false;
          confirmedSeq = confirmed.seq;
          finalBody = confirmed.body;
        }
      }
    }
    if (!closed()) {
      this.db.exec("BEGIN IMMEDIATE");
      try {
        if (finalBody !== undefined)
          this.db
            .prepare(
              "UPDATE runs SET data=json_set(data,'$.answer',?) WHERE id=?",
            )
            .run(finalBody, runId);
        this.db
          .prepare(
            "UPDATE run_delivery SET position=?,update_seq=?,last_state=?,last_at=?,done=?,flight=NULL WHERE run_id=?",
          )
          .run(
            f.end,
            confirmedSeq,
            String(f.input.state ?? r.last_state ?? ""),
            Date.now(),
            Number(f.terminal),
            runId,
          );
        this.db.exec("COMMIT");
        if (f.terminal) this.projections.delete(runId);
      } catch (e) {
        if (this.db.isTransaction) this.db.exec("ROLLBACK");
        throw e;
      }
    }
    return true;
  }
}
