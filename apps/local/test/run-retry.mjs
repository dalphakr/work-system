import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { RunDelivery } from "../src/run-delivery.ts";
import { RunEvents } from "../src/run-events.ts";

test("upgrading preserves an unacknowledged flight and admits just one current writer per answer", () => {
  const db = new DatabaseSync(":memory:");
  try {
    db.exec(
      `CREATE TABLE run_delivery(run_id TEXT PRIMARY KEY,answer_id TEXT UNIQUE NOT NULL,device_key TEXT NOT NULL,device_name TEXT NOT NULL,harness TEXT NOT NULL,bound INTEGER DEFAULT 0 NOT NULL,position INTEGER DEFAULT 0 NOT NULL,update_seq INTEGER DEFAULT 0 NOT NULL,last_at INTEGER DEFAULT 0 NOT NULL,last_state TEXT,done INTEGER DEFAULT 0 NOT NULL,rejection TEXT,flight TEXT)`,
    );
    const id = randomUUID(),
      answerId = randomUUID(),
      flight = JSON.stringify({
        kind: "update",
        input: { updateSeq: 4 },
        end: 9,
        terminal: true,
      });
    db.prepare(
      "INSERT INTO run_delivery(run_id,answer_id,device_key,device_name,harness,bound,position,update_seq,flight) VALUES(?,?,?,?,?,1,6,3,?)",
    ).run(id, answerId, "a".repeat(64), "test device", "codex", flight);
    const old = db.prepare("SELECT * FROM run_delivery").get();
    new RunEvents(db);
    const delivery = new RunDelivery(db);
    assert.deepEqual(
      { ...db.prepare("SELECT * FROM run_delivery").get() },
      { ...old, retired: 0 },
    );
    assert.equal(delivery.deviceKey(id), "a".repeat(64));
    const next = { id: randomUUID(), answerId },
      thread = { harness: "codex" };
    assert.throws(() => delivery.create(next, thread));
    db.prepare("UPDATE run_delivery SET retired=1 WHERE run_id=?").run(id);
    delivery.create(next, thread);
    assert.throws(() => delivery.deviceKey(id), { code: "sync_pending" });
    assert.throws(() => delivery.deviceKey(next.id), { code: "sync_pending" });
    assert.deepEqual(new RunDelivery(db).ready(), [id]);
  } finally {
    db.close();
  }
});
