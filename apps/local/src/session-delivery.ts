import { createHash, randomBytes } from "node:crypto";
import { hostname } from "node:os";
import type { DatabaseSync } from "node:sqlite";
import { sessionRequestCommands as commands } from "@work-system/protocol/session-requests";
import { LocalError } from "./http.ts";

type Post = (name: string, input: unknown) => Promise<unknown>;
export class SessionDelivery {
  readonly deviceId: string;
  private readonly key: string;
  private readonly db: DatabaseSync;
  constructor(db: DatabaseSync) {
    this.db = db;
    db.exec(`CREATE TABLE IF NOT EXISTS session_device(id INTEGER PRIMARY KEY CHECK(id=1),key TEXT NOT NULL);
     CREATE TABLE IF NOT EXISTS session_bindings(ref TEXT PRIMARY KEY,thread_id TEXT NOT NULL,device_name TEXT NOT NULL,bound INTEGER NOT NULL DEFAULT 0,ended INTEGER NOT NULL DEFAULT 0,end_synced INTEGER NOT NULL DEFAULT 0,rejection TEXT);
     UPDATE session_bindings SET ended=1 WHERE ended=0;`);
    db.prepare("INSERT OR IGNORE INTO session_device VALUES(1,?)").run(
      randomBytes(32).toString("hex"),
    );
    this.key = String(
      db.prepare("SELECT key FROM session_device WHERE id=1").get()?.key,
    );
    this.deviceId = createHash("sha256").update(this.key, "utf8").digest("hex");
  }
  catalogDevice() {
    return { deviceId: this.deviceId, deviceKey: this.key };
  }
  open(ref: string, threadId: string) {
    this.db
      .prepare(
        "INSERT OR IGNORE INTO session_bindings(ref,thread_id,device_name) VALUES(?,?,?)",
      )
      .run(ref, threadId, hostname().slice(0, 256) || "Desktop");
  }
  end(ref: string) {
    this.db.prepare("UPDATE session_bindings SET ended=1 WHERE ref=?").run(ref);
  }
  private pending() {
    return this.db.prepare(`SELECT b.* FROM session_bindings b WHERE b.rejection IS NULL AND b.end_synced=0 AND
     NOT EXISTS(SELECT 1 FROM outbox WHERE id=b.thread_id AND synced<>1) AND
     (b.bound=0 OR b.ended=1 OR EXISTS(SELECT 1 FROM session_updates s WHERE s.session_ref=b.ref AND s.synced=0)) ORDER BY b.rowid`);
  }
  ready() {
    return !!this.pending().get();
  }
  async flush(post: Post, closed: () => boolean) {
    let sent = false;
    for (const b of this.pending().all()) {
      if (closed()) return sent;
      const ref = {
        aiThreadId: String(b.thread_id),
        sessionRef: String(b.ref),
        deviceId: this.deviceId,
        deviceKey: this.key,
      };
      try {
        if (!b.bound) {
          const c = commands.bind;
          const ack = c.output.parse(
            await post(
              c.name,
              c.input.parse({ ...ref, deviceName: b.device_name }),
            ),
          );
          if (closed()) return sent;
          if (
            ack.sessionRef !== ref.sessionRef ||
            ack.deviceId !== ref.deviceId ||
            ack.aiThreadId !== ref.aiThreadId
          )
            throw Error("Incorrect session acknowledgment");
          this.db
            .prepare("UPDATE session_bindings SET bound=1 WHERE ref=?")
            .run(ref.sessionRef);
        }
        const rows = this.db
          .prepare(
            "SELECT request_id,revision,state,display FROM session_updates WHERE session_ref=? AND synced=0 ORDER BY rowid LIMIT 50",
          )
          .all(ref.sessionRef);
        for (const row of rows) {
          if (closed()) return sent;
          const c = commands.update;
          const input = c.input.parse({
            ...ref,
            requestId: JSON.parse(String(row.request_id)),
            revision: row.revision,
            state: row.state,
            display: JSON.parse(String(row.display)),
          });
          const ack = c.output.parse(await post(c.name, input));
          if (closed()) return sent;
          if (
            ack.sessionRef !== ref.sessionRef ||
            ack.deviceId !== ref.deviceId ||
            ack.aiThreadId !== ref.aiThreadId ||
            ack.requestId !== input.requestId ||
            ack.revision < input.revision
          )
            throw Error("Incorrect session request acknowledgment");
          this.db
            .prepare(
              "UPDATE session_updates SET synced=1 WHERE session_ref=? AND request_id=? AND revision=?",
            )
            .run(
              ref.sessionRef,
              JSON.stringify(input.requestId),
              input.revision,
            );
        }
        if (b.ended && rows.length < 50) {
          const c = commands.end;
          const ack = c.output.parse(await post(c.name, ref));
          if (closed()) return sent;
          if (
            !ack.ended ||
            ack.sessionRef !== ref.sessionRef ||
            ack.deviceId !== ref.deviceId ||
            ack.aiThreadId !== ref.aiThreadId
          )
            throw Error("Incorrect session close acknowledgment");
          this.db
            .prepare("UPDATE session_bindings SET end_synced=1 WHERE ref=?")
            .run(ref.sessionRef);
        }
        sent = true;
      } catch (error) {
        if (closed()) return sent;
        if (
          error instanceof LocalError &&
          [403, 404, 409, 422].includes(error.status) &&
          !["unknown_command", "command_not_found"].includes(error.code)
        ) {
          this.db
            .prepare("UPDATE session_bindings SET rejection=? WHERE ref=?")
            .run(error.message, ref.sessionRef);
          continue;
        }
        throw error;
      }
    }
    return sent;
  }
}
