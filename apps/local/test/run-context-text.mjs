import assert from "node:assert/strict";
import test from "node:test";
import { RunLog } from "../src/run-log.ts";

test("the Context handed to the harness stays on the device row and out of the shared entry (04 3-6, 8-11)", () => {
  const log = new RunLog();
  const handed = "<channel_context>Launch notes</channel_context>";
  const row = log.apply({
    seq: 1,
    kind: "notification",
    method: "item/completed",
    nativeThreadId: "thread",
    nativeTurnId: "turn",
    nativeRequestId: null,
    itemId: "input",
    createdAt: "2026-01-01T00:00:00Z",
    payload: {
      item: {
        id: "input",
        type: "userMessage",
        content: [
          { type: "text", text: handed, text_elements: [] },
          { type: "localImage", path: "/tmp/screen.png" },
          { type: "text", text: "Summarize the thread.", text_elements: [] },
        ],
      },
    },
  });
  assert.equal(row.entry.kind, "context");
  assert.equal(row.contextText, `${handed}\n\nSummarize the thread.`);
  assert.equal(JSON.stringify(row.entry).includes("Launch notes"), false);
});

test("a context published before the first native message keeps its journal identity across approval updates", () => {
  const log = new RunLog();
  const base = {
    kind: "notification",
    nativeThreadId: "thread",
    nativeTurnId: null,
    nativeRequestId: null,
    itemId: null,
    createdAt: "2026-01-01T00:00:00Z",
  };
  const first = log.apply({
    ...base,
    seq: 1,
    method: "workSystem/context/assembled",
    payload: { characters: 218, eventCount: 2 },
  }).entry;
  const input = (seq, method, id) =>
    log.apply({
      ...base,
      seq,
      method,
      nativeTurnId: "turn",
      itemId: id,
      payload: {
        item: {
          id,
          type: "userMessage",
          content: [{ type: "text", text: "private input" }],
        },
      },
    });
  const started = input(2, "item/started", "native-input").entry;
  const completed = input(3, "item/completed", "native-input");
  for (const entry of [started, completed.entry]) {
    assert.equal(entry.seq, first.seq);
    assert.equal(entry.itemId, first.itemId);
    assert.deepEqual(entry.detail, first.detail);
    assert.ok(entry.revision > first.revision);
  }
  assert.equal(completed.contextText, "private input");
  assert.equal(completed.entry.status, "completed");
  const steer = input(4, "item/completed", "next-input");
  assert.notEqual(steer.entry.seq, first.seq);
  assert.equal(steer.entry.itemId, "next-input");
});
