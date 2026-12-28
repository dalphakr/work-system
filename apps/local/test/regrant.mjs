import assert from "node:assert/strict";
import { randomUUID as uuid } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { PrivateStore } from "../src/private-store.ts";
import { observeLoss, recoverPosts } from "../src/regrant.ts";
import { ReplayOrder } from "../src/replay-order.ts";

function trial(t, count = 3) {
  const dir = mkdtempSync(join(tmpdir(), "ws-regrant-"));
  let store = new PrivateStore(dir);
  t.after(() => {
    store.db.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const owner = uuid(),
    base = [uuid(), uuid()];
  const thread = {
    id: uuid(),
    channelId: uuid(),
    parentThreadId: uuid(),
    projectId: null,
    cwd: dir,
    connectionId: "test",
    harness: "codex",
    sessionId: uuid(),
    model: "fixture",
    createdAt: new Date().toISOString(),
    body: "Handoff",
    imported: true,
  };
  store.saveThread(thread, true);
  const order = new ReplayOrder(thread.id);
  const messages = [],
    answers = [];
  const finish = (i) => {
    const run = store.newRun(thread, `Request ${i}`);
    const accessId = uuid();
    store.saveRun({
      ...run,
      state: "completed",
      endedAt: thread.createdAt,
      answer: `Answer ${i}`,
    });
    store.delivery.contextAccess(run.id, accessId);
    store.db
      .prepare(
        "UPDATE run_delivery SET done=1,bound=1,last_state='completed' WHERE run_id=?",
      )
      .run(run.id);
    store.db.prepare("INSERT INTO context_log VALUES(?, '{}')").run(run.id);
    store.db
      .prepare("INSERT INTO context_receipts VALUES(?,'{}',?,?)")
      .run(run.id, thread.channelId, thread.parentThreadId);
    store.db.exec("UPDATE outbox SET synced=1");
    const line = (id, role, text) => ({
      role,
      content: [{ text }],
      metadata: {
        thread_id: id,
        agent: role === "user" ? null : "Fixture",
        author: owner,
        parent_id: thread.id,
        visibility: "private",
        kind: role === "user" ? "prompt" : "answer",
      },
    });
    order.record({
      post: {
        id: run.promptId,
        ai_thread_id: thread.id,
        visibility: "private",
      },
      agentPostKind: "prompt",
      replayPromptKey: i.toString(16).padStart(64, "0"),
    });
    messages.push(line(run.promptId, "user", run.prompt));
    answers.push(line(run.answerId, "assistant", `Answer ${i}`));
    return {
      runId: run.id,
      promptId: run.promptId,
      answerId: run.answerId,
      accessId,
    };
  };
  const runs = Array.from({ length: count }, (_, i) => finish(i));
  const final = runs.at(-1);
  const ids = [...base, ...runs.slice(0, -1).map((r) => r.answerId)];
  const saved = {
    session: thread.sessionId,
    binding: "test",
    sensitive: true,
    historyProof: {
      ...final,
      through: runs.at(-2).answerId,
      digest: "a".repeat(64),
      restored: false,
    },
    cursor: {
      asOf: thread.createdAt,
      sequence: 5,
      accessId: final.accessId,
      receipt: "synthetic",
    },
    replay: ids,
    frozen: [],
  };
  const current = {
    id: uuid(),
    promptId: uuid(),
    prompt: "What remains?",
    state: "running",
  };
  const marker = observeLoss(
    store,
    thread,
    current,
    saved,
    { messages, order },
    owner,
  );
  assert.deepEqual(Object.keys(marker).sort(), [
    "fingerprint",
    "size",
    "version",
  ]);
  store.retries.checkpoints.scrub(thread.id);
  const reduced = finish(count);
  store.retries.checkpoints.commit(thread.id, {
    ...saved,
    regrant: marker,
    cursor: { ...saved.cursor, accessId: reduced.accessId },
    replay: [],
  });
  store.db.close();
  store = new PrivateStore(dir);
  const cp = store.retries.checkpoints.read(thread.id).saved;
  const download = { messages: [...messages, ...answers], order };
  const calls = [];
  const check = async (b, sourceIds) => {
    calls.push(b.runId);
    return (
      runs.some(
        (r) =>
          r.runId === b.runId &&
          r.answerId === b.answerId &&
          r.accessId === b.accessId,
      ) &&
      (b.runId === final.runId
        ? JSON.stringify(ids) === JSON.stringify(sourceIds)
        : sourceIds === undefined)
    );
  };
  const restore = (verify = check) =>
    recoverPosts(store, thread, current, cp, download, owner, base, verify);
  return {
    store,
    thread,
    runs,
    cp,
    restore,
    check,
    calls,
    download,
    base,
    owner,
    current,
  };
}

test("a cold regrant checks each producer and the whole later input, without reopening an old journal", async (t) => {
  const { store, thread, runs, restore, calls, download } = trial(t, 14);
  const result = await restore();
  assert.deepEqual(
    [...result.answers.keys()],
    runs.slice(0, -1).map((r) => r.answerId),
  );
  assert.equal(calls.length, runs.length);
  assert.equal(await result.recheck(download), true);
  assert.equal(store.retries.checkpoints.redacted(thread.id).size, runs.length);
  assert.equal(
    store.db.prepare("SELECT count(*) AS n FROM context_log").get().n,
    1,
  );
  download.messages[0].content[0].text = "Changed before dispatch";
  assert.equal(await result.recheck(download), false);
});
test("a long history requires the first and latest 31 producers and the complete later input", async (t) => {
  const { restore, check, calls, runs } = trial(t, 45);
  const expected = [runs[0], ...runs.slice(-32, -1)];
  const final = runs.at(-1);
  const result = await restore();
  assert.equal(result.answers.size, 32);
  assert.equal(result.answers.has(final.answerId), false);
  assert.deepEqual(
    [...result.answers.keys()],
    expected.map((r) => r.answerId),
  );
  assert.deepEqual(calls, [final.runId, ...expected.map((r) => r.runId)]);
  const denied = await restore(
    async (b, ids) => b.runId !== runs[0].runId && check(b, ids),
  );
  assert.equal(denied, undefined);
});
test("a marker never grants access and cannot select a different proof, scope or attempt", async (t) => {
  const { restore, check, runs, base, cp } = trial(t);
  const blocked = async (id) =>
    assert.equal(
      await restore(async (b, ids) => b.runId !== id && check(b, ids)),
      undefined,
    );
  await blocked(runs[0].runId);
  await blocked(runs.at(-1).runId);
  base.reverse();
  assert.equal(await restore(), undefined);
  base.reverse();
  cp.regrant.fingerprint = "0".repeat(64);
  assert.equal(await restore(), undefined);
});
for (const [label, sql] of [
  ["tool dependency", "INSERT INTO context_tool_runs VALUES(?)"],
  [
    "pending change",
    "UPDATE outbox SET synced=0 WHERE id=(SELECT answer_id FROM run_delivery WHERE run_id=?)",
  ],
  [
    "interrupted attempt",
    "UPDATE run_delivery SET last_state='interrupted' WHERE run_id=?",
  ],
  ["missing binding", "DELETE FROM run_context_access WHERE run_id=?"],
  [
    "independent suppression",
    "INSERT INTO context_revisions SELECT r.id,r.thread_id,d.answer_id,NULL,NULL,2,1 FROM runs r JOIN run_delivery d ON r.id=d.run_id WHERE r.id=?",
  ],
]) {
  test(`regrant blocks ${label} even when the prior text still matches`, async (t) => {
    const { store, runs, restore } = trial(t);
    store.db.prepare(sql).run(runs[0].runId);
    assert.equal(await restore(), undefined);
  });
}

function syncedPrompt({ current, owner, thread }) {
  return {
    type: "message",
    role: "user",
    content: [{ type: "input_text", text: current.prompt }],
    metadata: {
      thread_id: current.promptId,
      author: owner,
      visibility: "private",
      parent_id: thread.id,
      kind: "prompt",
      agent: null,
      edited_at: null,
      posted_at: thread.createdAt,
    },
  };
}
for (const step of [1, 2]) {
  test(`the exact outgoing prompt can sync at release check ${step} without changing history`, async (t) => {
    const f = trial(t);
    const restored = await f.restore();
    if (step === 2) assert.equal(await restored.recheck(f.download), true);
    const next = structuredClone(f.download.messages);
    next.push(syncedPrompt(f));
    const fresh = { ...f.download, messages: next };
    const count = f.calls.length;
    assert.equal(await restored.recheck(fresh), true);
    assert.equal(f.calls.length, count + 1);
    assert.equal(await restored.recheck(fresh), true);
    assert.equal(await restored.recheck(f.download), false);
  });
}
for (const mutation of [
  "other request",
  "other author",
  "edited",
  "different scope",
  "answer",
  "shared",
  "different ID",
  "prior revision",
  "duplicate",
  "removed prior",
]) {
  test(`a synced prompt cannot mask a change to the recovery snapshot: ${mutation}`, async (t) => {
    const f = trial(t);
    const restored = await f.restore();
    const row = syncedPrompt(f),
      messages = structuredClone(f.download.messages);
    if (mutation === "other request") row.content[0].text = "Something else";
    if (mutation === "other author") row.metadata.author = uuid();
    if (mutation === "edited") row.metadata.edited_at = f.thread.createdAt;
    if (mutation === "different scope") row.metadata.parent_id = uuid();
    if (mutation === "answer") row.role = "assistant";
    if (mutation === "shared") row.metadata.shared_from = uuid();
    if (mutation === "different ID") row.metadata.thread_id = uuid();
    if (mutation === "prior revision") messages[0].content[0].text = "Revised";
    if (mutation === "duplicate") messages.push(row);
    if (mutation === "removed prior") messages.shift();
    messages.push(row);
    assert.equal(await restored.recheck({ ...f.download, messages }), false);
  });
}
