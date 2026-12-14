import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { PrivateStore } from "../src/private-store.ts";
import { SubagentHistory } from "../src/subagent-history.ts";

test("collaboration rows separate receivers and replay late child work without changing the parent", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "child-work-"));
  let store = new PrivateStore(dir);
  t.after(async () => {
    store.db.close();
    await rm(dir, { recursive: true, force: true });
  });
  const thread = { id: randomUUID(), channelId: "fixture", harness: "codex" };
  const run = store.newRun(thread, "Review");
  const history = new SubagentHistory(store, run, {
    rpc: async () => ({ thread: null }),
  });
  const root = "parent",
    turn = "parentTurn";
  const observe = (method, params) =>
    history.observe(method, params, root, turn, !!run.endedAt);
  const item = (
    sender,
    phase,
    i,
    tid = sender === root ? turn : "shared-turn",
  ) => observe("item/" + phase, { threadId: sender, turnId: tid, item: i });
  const control = (tool, ids, states, prompt) =>
    item(root, "completed", {
      type: "collabAgentToolCall",
      id: tool,
      tool,
      status: "completed",
      senderThreadId: root,
      receiverThreadIds: ids,
      agentsStates: states,
      prompt,
    });
  const message = (sender, text, tid) =>
    item(
      sender,
      "completed",
      { id: "same-item", type: "agentMessage", text },
      tid,
    );
  const activity = {
    id: "creation",
    type: "subAgentActivity",
    agentThreadId: "B",
    agentPath: "/root/Beta",
    kind: "started",
  };
  const prompt = "a".repeat(8001);
  control(
    "spawnAgent",
    ["A"],
    { A: { status: "pendingInit", message: null } },
    prompt,
  );
  item(root, "started", activity);
  item(root, "completed", activity);
  observe("turn/started", {
    threadId: "A",
    turn: { id: "shared-turn", status: "inProgress" },
  });
  message("A", "A message");
  message("B", "B message");
  assert.equal(message("foreign", "Foreign message"), false);
  control(
    "wait",
    ["A", "B", "C"],
    {
      A: { status: "running", message: "Working" },
      B: { status: "completed", message: "B result" },
      C: { status: "completed", message: "C result" },
    },
    null,
  );
  assert.equal(message("C", "unrelated history"), false);
  item("A", "completed", {
    id: "reason",
    type: "reasoning",
    summary: ["Public summary"],
    content: ["private reasoning"],
  });
  item("A", "completed", {
    id: "cmd",
    type: "commandExecution",
    command: "pwd",
    status: "completed",
    exitCode: 0,
  });
  const rows = () =>
    store.delivery
      .view(thread.id, run.answerId, 0, 100)
      .items.map((i) => i.entry);
  const groups = () => rows().filter((e) => e.kind === "subagent");
  const summaries = groups();
  assert.deepEqual(
    summaries.map((e) => e.detail.agentThreadId),
    ["A", "B", "C"],
  );
  assert.equal(summaries[0].detail.status, "running");
  assert.deepEqual(summaries[0].detail.progress, ["Working"]);
  assert.equal(summaries[0].detail.prompt.length, 8001);
  assert.equal(summaries[1].detail.name, "Beta");
  assert.equal(summaries[2].detail.result, "C result");
  assert.deepEqual(
    rows()
      .filter((e) => e.kind === "message")
      .map((e) => [e.parentItemId, e.detail.text]),
    [
      ["subagent:A", "A message"],
      ["subagent:B", "B message"],
    ],
  );
  assert.ok(!JSON.stringify(rows()).includes("private reasoning"));
  run.state = "completed";
  run.answer = "Parent answer";
  run.endedAt = new Date().toISOString();
  store.saveRun(run);
  const observed = [];
  const post = async (name, input) => {
    observed.push({ name, input });
    return {
      runId: run.id,
      state: input.state ?? "completed",
      updateSeq: input.updateSeq ?? 1,
      lastSeq: 32,
      cursor: 32,
    };
  };
  await store.delivery.bind(run.answerId, post, () => false);
  await store.delivery.flush(run.id, post, () => false);
  assert.deepEqual(store.delivery.ready(), []);
  const sent = observed.at(-1).input;
  assert.equal(sent.state, "completed");
  assert.equal(
    sent.workLog.find((e) => e.itemId === "subagent:A").detail.prompt.length,
    8000,
  );
  item("A", "completed", {
    type: "agentMessage",
    id: "late",
    text: "Late A result",
  });
  message("B", "wrong turn", "future-turn");
  item(root, "completed", {
    ...activity,
    agentThreadId: "new-unconfirmed",
    agentPath: "/root/foreign",
  });
  observe("turn/completed", {
    threadId: "A",
    turn: { id: "shared-turn", status: "completed" },
  });
  let packet;
  await assert.rejects(
    store.delivery.flush(
      run.id,
      async (name, input) => {
        assert.equal(name, "agentRun.syncChildLog");
        packet = input;
        throw Error("lost reply");
      },
      () => false,
    ),
    /lost reply/,
  );
  store.db.close();
  store = new PrivateStore(dir);
  await store.delivery.flush(run.id, post, () => false);
  const ack = observed.at(-1);
  assert.equal(ack.name, "agentRun.syncChildLog");
  assert.deepEqual(ack.input, packet);
  assert.deepEqual(Object.keys(packet).sort(), [
    "deviceKey",
    "runId",
    "workLog",
  ]);
  assert.equal(packet.workLog.length, 2);
  assert.equal(
    packet.workLog.find((e) => e.kind === "subagent").seq,
    summaries[0].seq,
  );
  assert.equal(
    packet.workLog.find((e) => e.kind === "message").parentItemId,
    "subagent:A",
  );
  assert.deepEqual(store.delivery.ready(), []);
  assert.ok(!JSON.stringify(rows()).includes("wrong turn"));
  assert.equal(groups().length, 3);
  assert.equal(
    store.delivery.view(thread.id, run.answerId, 0, 100).run.body,
    "Parent answer",
  );
});
