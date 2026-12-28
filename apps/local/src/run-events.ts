import { dirname, sep } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import type { Fields, RpcId } from "./codex.ts";
import { LocalError } from "./http.ts";
import type { Run } from "./private-store.ts";
import { contextAssembledMethod } from "./run-log.ts";
import {
  contextReadTool,
  journalFields,
  trackedTools,
  trackTools,
} from "./run-privacy.ts";
import { rowLogPayload } from "./run-row-privacy.ts";

export const eventPage = z.object({
  threadId: z.uuid(),
  runId: z.uuid(),
  afterSeq: z.number().int().nonnegative().default(0),
  limit: z.number().int().min(1).max(200).default(100),
});
const object = (value: unknown) =>
  z.record(z.string(), z.unknown()).safeParse(value).data;
const string = (value: unknown) => (typeof value === "string" ? value : null);
export type EventKind =
  | "notification"
  | "request"
  | "response"
  | "resolved"
  | "expired";

// Enforce the same boundary for writes and legacy rows read from disk.
// A native input echo is not proof that a stored receipt may be disclosed.
export function journalProjection(method: string, payload: Fields): Fields {
  if (method === contextAssembledMethod) {
    const { characters, eventCount, coveredAt } = payload;
    return {
      ...(typeof characters === "number" && { characters }),
      ...(typeof eventCount === "number" && { eventCount }),
      ...(typeof coveredAt === "string" &&
        z.iso.datetime({ offset: true }).safeParse(coveredAt).success && {
          coveredAt,
        }),
    };
  }
  if (method === "turn/started" || method === "turn/completed") {
    const turn = object(payload.turn);
    if (turn?.items) {
      const { items: _items, ...rest } = turn;
      return { ...payload, turn: rest };
    }
  }
  const item = object(payload.item);
  if (item?.type === "userMessage" || item?.type === "hookPrompt")
    return { item: { id: item.id, type: item.type } };
  return payload;
}
// Native turn snapshots can contain prior items, including non-public reasoning.
export function publicNotification(
  method: string,
  params: Fields,
): Fields | undefined {
  if (
    method.startsWith("rawResponse") ||
    method.startsWith("codex/event/") ||
    (method.startsWith("item/reasoning/") &&
      ![
        "item/reasoning/summaryTextDelta",
        "item/reasoning/summaryPartAdded",
      ].includes(method))
  )
    return;
  if (method === "turn/completed" || method === "turn/started") {
    const turn = object(params.turn);
    if (!turn) return;
    const { items: _items, ...rest } = turn;
    return { ...params, turn: rest };
  }
  if (params.thread) {
    const thread = object(params.thread);
    if (!thread) return;
    return { ...params, thread: { id: thread.id } };
  }
  if (
    method.toLowerCase().includes("imagegeneration") &&
    method.toLowerCase().includes("partial")
  )
    return;
  const item = object(params.item);
  if (item?.type === "imageView" || item?.type === "imageGeneration")
    return {
      threadId: params.threadId,
      turnId: params.turnId,
      item: {
        id: item.id,
        type: item.type,
        ...(typeof item.status === "string" && { status: item.status }),
      },
    };
  if (item?.type === "userMessage" && Array.isArray(item.content))
    return {
      ...params,
      item: {
        ...item,
        content: item.content.map((raw) => {
          const v = object(raw);
          if (v?.type === "skill") return { type: "skill", name: v.name };
          if (v?.type === "localImage" || v?.type === "image")
            return { type: v.type };
          if (v?.type === "text" && typeof v.text === "string")
            return {
              ...v,
              text: v.text.split("\n\nWork System attachments:\n")[0],
            };
          return raw;
        }),
      },
    };
  if (item?.type === "reasoning")
    return {
      ...params,
      item: { id: item.id, type: item.type, summary: item.summary },
    };
  return params;
}

export class RunEvents {
  private readonly skillPaths = new Map<string, Map<string, string>>();
  skillPath(
    runId: string,
    path: string,
    name: string,
    bundledFor?: "codex" | "claude" | "work-system",
  ) {
    const paths = this.skillPaths.get(runId) ?? new Map<string, string>();
    const uri = `skill://${bundledFor ?? "codex"}/${encodeURIComponent(name)}`;
    paths.set(path, uri);
    if (bundledFor) paths.set(dirname(path) + sep, `${uri}/`);
    this.skillPaths.set(runId, paths);
  }
  forgetSkillPaths(runId: string) {
    this.skillPaths.delete(runId);
    this.registered.delete(runId);
  }
  displayText(runId: string, text: string) {
    for (const [path, uri] of this.skillPaths.get(runId) ?? [])
      text = text.replaceAll(path, uri);
    return text;
  }
  private readonly db: DatabaseSync;
  constructor(db: DatabaseSync) {
    this.db = db;
    this.db.exec(`CREATE TABLE IF NOT EXISTS run_events(
      run_id TEXT NOT NULL, seq INTEGER NOT NULL, data TEXT NOT NULL,
      PRIMARY KEY(run_id,seq)) WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS context_tool_runs(run_id TEXT PRIMARY KEY);
      CREATE TABLE IF NOT EXISTS run_context_tool_names(
        run_id TEXT NOT NULL,name TEXT NOT NULL,PRIMARY KEY(run_id,name)
      ) WITHOUT ROWID;
      CREATE INDEX IF NOT EXISTS run_event_items ON run_events(run_id,json_extract(data,'$.itemId'),json_extract(data,'$.nativeThreadId'));`);
  }
  private readonly registered = new Map<string, ReadonlySet<string>>();
  private toolNames(runId: string) {
    const cached = this.registered.get(runId);
    if (cached) return cached;
    const names = trackedTools(this.db, runId);
    this.registered.set(runId, names);
    return names;
  }
  trackTools(runId: string, names: readonly string[]) {
    trackTools(this.db, runId, names);
    this.registered.set(runId, trackedTools(this.db, runId));
  }
  append(
    run: Run,
    kind: EventKind,
    method: string,
    payload: Fields,
    native: {
      threadId: string | null;
      turnId?: string | null;
      itemId?: string | null;
      requestId?: RpcId;
      parentItemId?: string;
      subagentRecord?: "control" | "summary";
    },
  ) {
    const data = {
      threadId: run.threadId,
      runId: run.id,
      answerId: run.answerId,
      kind,
      method,
      nativeThreadId: native.threadId,
      nativeTurnId:
        native.turnId ??
        string(payload.turnId) ??
        string(object(payload.turn)?.id),
      itemId:
        native.itemId ??
        string(payload.itemId) ??
        string(object(payload.item)?.id) ??
        string(payload.callId),
      nativeRequestId: native.requestId ?? null,
      ...(native.parentItemId && { parentItemId: native.parentItemId }),
      ...(native.subagentRecord && { subagentRecord: native.subagentRecord }),
      ...(run.endedAt &&
        (native.subagentRecord || native.parentItemId) && {
          afterParentEnd: true,
        }),
      createdAt: new Date().toISOString(),
      payload,
    };
    const registered = this.toolNames(run.id);
    const filtered = rowLogPayload(this.db, run.id, data, registered);
    const item = object(filtered.item);
    if (contextReadTool(item?.tool ?? item?.name, item?.server, registered))
      this.db
        .prepare("INSERT OR IGNORE INTO context_tool_runs VALUES(?)")
        .run(run.id);
    data.payload = journalFields(journalProjection(method, filtered));
    this.db
      .prepare(
        "INSERT INTO run_events(run_id,seq,data) SELECT ?,COALESCE(MAX(seq),0)+1,? FROM run_events WHERE run_id=?",
      )
      .run(
        run.id,
        JSON.stringify(data, (_key, v: unknown) =>
          typeof v === "string" ? this.displayText(run.id, v) : v,
        ),
        run.id,
      );
  }
  lastSequence(runId: string) {
    return Number(
      this.db
        .prepare("SELECT max(seq) AS last FROM run_events WHERE run_id=?")
        .get(runId)?.last ?? 0,
    );
  }
  completedTurn(runId: string, session: string | null) {
    const value = this.db
      .prepare(
        `SELECT json_extract(data,'$.nativeTurnId') AS id FROM run_events WHERE run_id=? AND json_extract(data,'$.method')='turn/completed' AND json_extract(data,'$.nativeThreadId')=? ORDER BY seq DESC LIMIT 1`,
      )
      .get(runId, session)?.id;
    return typeof value === "string" ? value : null;
  }
  expire(run: Run) {
    const rows = this.db
      .prepare(`SELECT data FROM run_events e WHERE run_id=? AND json_extract(data,'$.kind')='request'
      AND NOT EXISTS (SELECT 1 FROM run_events t WHERE t.run_id=e.run_id AND t.seq>e.seq AND
      json_extract(t.data,'$.kind') IN ('response','resolved','expired') AND json_extract(t.data,'$.nativeRequestId')=json_extract(e.data,'$.nativeRequestId')) ORDER BY seq`)
      .all(run.id);
    for (const row of rows) {
      const e = z
        .object({
          method: z.string(),
          nativeThreadId: z.string().nullable(),
          nativeTurnId: z.string().nullable(),
          itemId: z.string().nullable(),
          nativeRequestId: z.union([z.string(), z.number()]),
          payload: z.object({ kind: z.string().optional() }).optional(),
        })
        .parse(JSON.parse(String(row.data)));
      const native = {
        threadId: e.nativeThreadId,
        turnId: e.nativeTurnId,
        itemId: e.itemId,
      };
      this.append(
        run,
        "expired",
        e.method,
        { status: "expired" },
        { ...native, requestId: e.nativeRequestId },
      );
      // An unanswered file card's change was never applied, so the run's changed files leave it out (04 3-7).
      const fileCard =
        e.method === "item/fileChange/requestApproval" ||
        e.payload?.kind === "file_change";
      if (fileCard && e.itemId && !this.itemCompleted(run.id, e.itemId))
        this.append(
          run,
          "notification",
          "item/completed",
          {
            item: {
              id: e.itemId,
              type: "fileChange",
              status: "declined",
              changes: [],
            },
          },
          native,
        );
    }
  }
  private itemCompleted(runId: string, itemId: string) {
    return Boolean(
      this.db
        .prepare(
          `SELECT 1 FROM run_events WHERE run_id=? AND json_extract(data,'$.method')='item/completed' AND json_extract(data,'$.itemId')=? LIMIT 1`,
        )
        .get(runId, itemId),
    );
  }
  page(input: z.infer<typeof eventPage>) {
    if (
      !this.db
        .prepare("SELECT 1 FROM runs WHERE id=? AND thread_id=?")
        .get(input.runId, input.threadId)
    )
      throw new LocalError("not_found", "Run not found.", 404);
    const rows = this.db
      .prepare(
        "SELECT seq,data FROM run_events WHERE run_id=? AND seq>? ORDER BY seq LIMIT ?",
      )
      .all(input.runId, input.afterSeq, input.limit);
    const registered = trackedTools(this.db, input.runId);
    return {
      events: rows.map((r) => {
        const event = JSON.parse(String(r.data));
        return {
          ...event,
          payload: journalProjection(
            event.method,
            rowLogPayload(
              this.db,
              input.runId,
              {
                ...event,
                seq: Number(r.seq),
              },
              registered,
            ),
          ),
          seq: Number(r.seq),
        };
      }),
      nextAfterSeq: Number(rows.at(-1)?.seq ?? input.afterSeq),
    };
  }
}
