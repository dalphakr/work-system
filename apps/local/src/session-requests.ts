import { randomUUID } from "node:crypto";
import { once } from "node:events";
import type { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import type { Codex, Fields, RpcId } from "./codex.ts";
import { requestCard } from "./codex-requests.ts";
import { LocalError } from "./http.ts";
import { expired } from "./native-requests.ts";
import { requestJournal } from "./run-privacy.ts";
import { SessionDelivery } from "./session-delivery.ts";
import { sessionDisplay } from "./session-display.ts";

const method = "mcpServer/elicitation/request";
const rid = z.union([z.string(), z.number().int()]);
const state = z.enum([
  "pending",
  "answered",
  "declined",
  "canceled",
  "expired",
]);
type State = z.infer<typeof state>;
const stored = z.object({
  threadId: z.uuid(),
  sessionRef: z.uuid(),
  requestId: rid,
  revision: z.number().int(),
  state,
  createdAt: z.string(),
  updatedAt: z.string(),
  display: z.record(z.string(), z.unknown()),
});
export const sessionResponse = z.object({
  threadId: z.uuid(),
  sessionRef: z.uuid(),
  requestId: rid,
  responseId: z.uuid(),
  result: z.record(z.string(), z.unknown()),
});
type Pending = { params: Fields; card: ReturnType<typeof requestCard> };
type Transport = {
  ref: string;
  threadId: string;
  nativeId: string | null;
  rpc: Codex;
  pending: Map<RpcId, Pending>;
  changes: EventTarget;
  retired: boolean;
};
const query = `SELECT s.thread_id AS threadId,s.session_ref AS sessionRef,s.request_id AS requestId,s.revision,s.state,s.created_at AS createdAt,s.updated_at AS updatedAt,s.display FROM session_updates s`;
function decode(row: Record<string, unknown>) {
  return stored.parse({
    ...row,
    requestId: JSON.parse(String(row.requestId)),
    display: JSON.parse(String(row.display)),
  });
}

export class SessionRequests {
  private readonly db: DatabaseSync;
  private readonly live = new Map<string, Transport>();
  readonly delivery: SessionDelivery;
  private readonly wake: () => void;
  constructor(db: DatabaseSync, wake: () => void) {
    this.db = db;
    this.wake = wake;
    this.delivery = new SessionDelivery(db);
    db.exec(`CREATE TABLE IF NOT EXISTS session_updates(
    session_ref TEXT NOT NULL,request_id TEXT NOT NULL,revision INTEGER NOT NULL,thread_id TEXT NOT NULL,state TEXT NOT NULL,
    created_at TEXT NOT NULL,updated_at TEXT NOT NULL,display TEXT NOT NULL,response_id TEXT,synced INTEGER DEFAULT 0 NOT NULL,
    PRIMARY KEY(session_ref,request_id,revision));
    CREATE INDEX IF NOT EXISTS session_updates_thread ON session_updates(thread_id);
    CREATE INDEX IF NOT EXISTS session_updates_outbox ON session_updates(synced);`);
    db.prepare(`INSERT INTO session_updates(session_ref,request_id,revision,thread_id,state,created_at,updated_at,display)
    SELECT session_ref,request_id,2,thread_id,'expired',created_at,?,display FROM session_updates WHERE revision=1
    ON CONFLICT DO NOTHING`).run(new Date().toISOString());
  }
  attach(threadId: string, rpc: Codex) {
    const t: Transport = {
      ref: randomUUID(),
      threadId,
      nativeId: null,
      rpc,
      pending: new Map(),
      changes: new EventTarget(),
      retired: false,
    };
    this.live.set(t.ref, t);
    return t.ref;
  }
  identify(ref: string, id: string) {
    const t = this.live.get(ref);
    if (!t) return;
    t.nativeId = id;
    this.delivery.open(ref, t.threadId);
    this.wake();
    for (const other of this.live.values()) {
      if (other === t || other.threadId !== t.threadId) continue;
      other.retired = true;
      if (!other.pending.size) this.release(other);
    }
  }
  retained(ref: string) {
    const t = this.live.get(ref);
    return !!t?.nativeId && (!t.retired || t.pending.size > 0);
  }
  async prepareResume(threadId: string, nativeId: string, signal: AbortSignal) {
    for (const t of this.live.values()) {
      if (t.threadId !== threadId || t.nativeId !== nativeId) continue;
      while (t.pending.size) await once(t.changes, "settled", { signal });
      signal.throwIfAborted();
      if (!this.live.has(t.ref)) continue;
      this.disconnect(t.ref);
      await t.rpc.releaseWriter();
    }
  }
  private release(t: Transport) {
    this.disconnect(t.ref);
    t.rpc.close();
  }
  disconnect(ref: string) {
    const t = this.live.get(ref);
    if (!t) return;
    this.live.delete(ref);
    this.delivery.end(ref);
    this.wake();
    for (const id of t.pending.keys()) this.settle(t, id, "expired");
  }
  close() {
    for (const t of this.live.values()) this.release(t);
  }
  private settle(
    t: Transport,
    id: RpcId,
    status: Exclude<State, "pending">,
    responseId?: string,
    publicAnswers?: Fields,
  ) {
    const pending = t.pending.get(id);
    const display =
      pending && publicAnswers
        ? JSON.stringify(sessionDisplay(pending.params, publicAnswers))
        : null;
    const changed = this.db
      .prepare(`INSERT INTO session_updates(session_ref,request_id,revision,thread_id,state,created_at,updated_at,display,response_id)
      SELECT session_ref,request_id,2,thread_id,?,created_at,?,COALESCE(?,display),? FROM session_updates WHERE session_ref=? AND request_id=? AND revision=1
      ON CONFLICT DO NOTHING`)
      .run(
        status,
        new Date().toISOString(),
        display,
        responseId ?? null,
        t.ref,
        JSON.stringify(id),
      );
    t.pending.delete(id);
    t.changes.dispatchEvent(new Event("settled"));
    if (changed.changes) this.wake();
    return !!changed.changes;
  }
  route(ref: string, name: string, params: Fields, id?: RpcId) {
    const t = this.live.get(ref);
    if (!t) return false;
    if (
      name === "serverRequest/resolved" &&
      id === undefined &&
      params.threadId === t.nativeId
    ) {
      const req = rid.safeParse(params.requestId);
      if (!req.success) return false;
      if (t.pending.has(req.data)) {
        this.settle(t, req.data, "expired");
        if (t.retired && !t.pending.size) this.release(t);
        return true;
      }
      return !!this.db
        .prepare(
          "SELECT 1 FROM session_updates WHERE session_ref=? AND request_id=? LIMIT 1",
        )
        .get(t.ref, JSON.stringify(req.data));
    }
    if (name !== method || id === undefined || params.turnId !== null)
      return false;
    if (!t.nativeId || params.threadId !== t.nativeId || t.retired) {
      t.rpc.write({
        id,
        error: { code: -32602, message: "This session is no longer active." },
      });
      return true;
    }
    const card = requestCard(name, params);
    const now = new Date().toISOString();
    const inserted = this.db
      .prepare(
        `INSERT INTO session_updates(session_ref,request_id,revision,thread_id,state,created_at,updated_at,display) VALUES(?,?,1,?,'pending',?,?,?) ON CONFLICT DO NOTHING`,
      )
      .run(
        t.ref,
        JSON.stringify(id),
        t.threadId,
        now,
        now,
        JSON.stringify(sessionDisplay(params)),
      );
    if (inserted.changes) {
      t.pending.set(id, { params, card });
      this.wake();
    }
    return true;
  }
  list(threadId: string) {
    const rows = this.db
      .prepare(
        query +
          ` WHERE s.thread_id=? AND NOT EXISTS(SELECT 1 FROM session_updates n WHERE n.session_ref=s.session_ref AND n.request_id=s.request_id AND n.revision>s.revision) ORDER BY s.created_at,s.rowid`,
      )
      .all(threadId);
    return {
      rows: rows.map((row) => {
        const record = decode(row),
          p = this.live.get(record.sessionRef)?.pending.get(record.requestId);
        return {
          ...record,
          aiThreadId: threadId,
          deviceId: this.delivery.deviceId,
          canRespond: !!p,
          ...(p
            ? {
                params: {
                  ...requestJournal(method, p.params),
                  ...(p.params.mode === "url" ? { url: p.params.url } : {}),
                },
              }
            : {}),
        };
      }),
    };
  }
  respond(input: z.infer<typeof sessionResponse>) {
    const previous = this.db
      .prepare(
        "SELECT response_id FROM session_updates WHERE thread_id=? AND session_ref=? AND request_id=? AND revision=2",
      )
      .get(input.threadId, input.sessionRef, JSON.stringify(input.requestId));
    if (previous?.response_id === input.responseId) return { ok: true };
    const t = this.live.get(input.sessionRef),
      p = t?.pending.get(input.requestId);
    if (t?.threadId !== input.threadId || !p) throw expired();
    const reply = p.card.respond(input.result);
    if (!("result" in reply))
      throw new LocalError(
        "invalid_response",
        "Expected an elicitation result.",
      );
    const status =
      reply.result.action === "accept"
        ? "answered"
        : reply.result.action === "decline"
          ? "declined"
          : "canceled";
    const answers = z
      .record(z.string(), z.unknown())
      .safeParse(reply.log.content).data;
    if (!this.settle(t, input.requestId, status, input.responseId, answers))
      throw expired();
    t.rpc.write({ id: input.requestId, result: reply.result });
    if (t.retired && !t.pending.size) this.release(t);
    return { ok: true };
  }
}
