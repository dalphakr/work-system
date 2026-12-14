import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { RunEvents } from "../src/run-events.ts";
import { RunLog } from "../src/run-log.ts";

test("DA-06 native events hide device-only row inputs across page boundaries and tool outcomes", (t) => {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  const events = new RunEvents(db);
  const run = {
    id: randomUUID(),
    threadId: randomUUID(),
    answerId: randomUUID(),
  };
  db.exec("CREATE TABLE runs (id TEXT,thread_id TEXT)");
  db.prepare("INSERT INTO runs VALUES(?,?)").run(run.id, run.threadId);
  const native = { threadId: "native", turnId: "turn", itemId: "tool-1" };
  const notify = (method, payload, ref = native) =>
    events.append(run, "notification", method, payload, ref);
  const secret = "row-value-example";
  const start = (server, ref = native) =>
    notify(
      "item/started",
      {
        item: {
          id: ref.itemId,
          type: "mcpToolCall",
          server,
          tool: "row_update",
          arguments: { value: secret },
        },
      },
      ref,
    );
  const read = (afterSeq, limit = 100) =>
    events.page({ threadId: run.threadId, runId: run.id, afterSeq, limit })
      .events;
  const saved = (seq) =>
    db
      .prepare("SELECT data FROM run_events WHERE run_id=? AND seq=?")
      .get(run.id, seq).data;
  start("work_system");
  notify("item/mcpToolCall/progress", { message: secret });
  notify("item/completed", { item: { id: "tool-1", error: secret } });
  assert.ok([1, 2, 3].every((seq) => !saved(seq).includes(secret)));
  // Restore an unfiltered progress payload from a pre-upgrade journal. The new
  // page starts after item/started and must not rewrite what's on disk.
  const old = JSON.parse(saved(2));
  old.payload.message = secret;
  db.prepare("UPDATE run_events SET data=? WHERE run_id=? AND seq=2").run(
    JSON.stringify(old),
    run.id,
  );
  const other = { ...native, turnId: "another-turn" };
  start("another", other);
  notify(
    "item/mcpToolCall/progress",
    { message: "other tool progress" },
    other,
  );
  assert.equal(read(1, 1)[0].payload.message, undefined);
  assert.equal(JSON.parse(saved(2)).payload.message, secret);
  assert.equal(read(4, 1)[0].payload.message, "other tool progress");
  notify(
    "item/completed",
    {
      item: {
        id: "claude",
        type: "dynamicToolCall",
        tool: "mcp__work_system__row_delete",
        status: "failed",
        arguments: { private: secret },
        result: secret,
      },
    },
    { ...native, itemId: "claude" },
  );
  events.append(
    run,
    "request",
    "claude/canUseTool",
    {
      key: "request",
      kind: "tool",
      choices: ["allow", "deny"],
      params: {
        tool: "mcp__work_system__row_delete",
        serverName: "Claude Code",
        argumentsSummary: secret,
        reason: secret,
      },
    },
    { ...native, itemId: "approval", requestId: 1 },
  );
  assert.ok(!saved(6).includes(secret) && !saved(7).includes(secret));
  const log = new RunLog();
  for (const event of read(0)) log.apply(event);
  const [codex, foreign, claude, approval] = log.rows.map((r) => r.entry);
  assert.deepEqual(codex.detail, {
    name: "mcp__work_system__row_update",
    status: "failed",
  });
  assert.equal(foreign.detail.name, "mcp__another__row_update");
  assert.deepEqual(foreign.detail.progress, ["other tool progress"]);
  assert.ok(foreign.detail.argumentsSummary.includes(secret));
  assert.deepEqual(claude.detail, {
    name: "mcp__work_system__row_delete",
    status: "failed",
  });
  assert.deepEqual(
    approval.request.choices.map((x) => x.id),
    ["allow", "deny"],
  );
  assert.ok(!JSON.stringify(approval).includes(secret));
});
