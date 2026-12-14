import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { hostname, tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { PrivateStore } from "../src/private-store.ts";

async function device(t) {
  const dir = await mkdtemp(join(tmpdir(), "run delivery "));
  const store = new PrivateStore(dir);
  t.after(async () => {
    store.db.close();
    await rm(dir, { recursive: true, force: true });
  });
  const thread = { id: randomUUID(), channelId: "fixture", harness: "codex" };
  return { store, thread, run: store.newRun(thread, "Long run") };
}

test("a long run is projected batch by batch without re-reading delivered events", async (t) => {
  const { store, run } = await device(t);
  const total = 250;
  for (let i = 0; i < total; i++) {
    const item = { type: "agentMessage", id: "m" + i, text: "line " + i };
    store.events.append(
      run,
      "notification",
      "item/completed",
      { item },
      { threadId: "session", turnId: "turn", itemId: item.id },
    );
  }
  run.state = "completed";
  run.answer = "Done";
  run.endedAt = new Date().toISOString();
  store.saveRun(run);
  const delivery = store.delivery;
  const read = delivery.events.bind(delivery);
  let eventsRead = 0;
  delivery.events = function* (...args) {
    for (const event of read(...args)) {
      eventsRead++;
      yield event;
    }
  };
  const sent = [];
  const post = async (_name, input) => {
    sent.push(...(input.workLog ?? []).map((entry) => entry.seq));
    const last = Math.max(0, ...sent);
    return {
      runId: run.id,
      state: input.state ?? "running",
      updateSeq: input.updateSeq ?? 0,
      lastSeq: last,
      cursor: last,
    };
  };
  await delivery.bind(run.answerId, post, () => false);
  for (let i = 0; i < 10 && delivery.ready().length; i++)
    await delivery.flush(run.id, post, () => false);
  assert.deepEqual(delivery.ready(), []);
  assert.equal(new Set(sent).size, total);
  assert.equal(eventsRead, total);
});

test("an answer over the server limit is shortened on the server and kept whole on the device", async (t) => {
  const { store, thread, run } = await device(t);
  const answer = "a".repeat(99_990) + "😀".repeat(10_000);
  run.state = "completed";
  run.answer = answer;
  run.endedAt = new Date().toISOString();
  store.saveRun(run);
  const updates = [];
  const post = async (name, input) => {
    if (name === "agentRun.update") updates.push(input);
    return {
      runId: run.id,
      state: input.state ?? "running",
      updateSeq: input.updateSeq ?? 0,
      lastSeq: 0,
      cursor: 0,
    };
  };
  await store.delivery.bind(run.answerId, post, () => false);
  for (let i = 0; i < 5 && store.delivery.ready().length; i++)
    await store.delivery.flush(run.id, post, () => false);
  assert.deepEqual(store.delivery.ready(), []);
  const body = updates.at(-1).body;
  const notice = `This reply was shortened. Open it on ${hostname().slice(0, 256) || "Desktop"} to read all of it.`;
  assert.ok(body.length <= 100_000);
  assert.ok(body.endsWith("\n\n" + notice));
  assert.ok(answer.startsWith(body.slice(0, -notice.length - 2)));
  assert.equal(store.runs(thread.id)[0].answer, answer);
});

test("the answer keeps the Agent's post name in the outbox and in every bind retry", async (t) => {
  const { store, thread, run: unnamed } = await device(t);
  const named = store.newRun(
    thread,
    "Named",
    false,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    "Codex GPT Fast",
  );
  const outboxName = (answerId) =>
    JSON.parse(
      String(
        store.db.prepare("SELECT data FROM outbox WHERE id=?").get(answerId)
          .data,
      ),
    ).agentName;
  assert.equal(outboxName(named.answerId), "Codex GPT Fast");
  assert.equal(outboxName(unnamed.answerId), "codex");
  const binds = [];
  let loseAck = true;
  const post = async (name, input) => {
    if (name === "agentRun.bind") {
      binds.push(input);
      if (loseAck) {
        loseAck = false;
        throw Error("lost ACK");
      }
    }
    return {
      runId: input.runId,
      state: "running",
      updateSeq: 0,
      lastSeq: 0,
      cursor: 0,
    };
  };
  await assert.rejects(
    store.delivery.bind(named.answerId, post, () => false),
    /lost ACK/,
  );
  await store.delivery.bind(named.answerId, post, () => false);
  await store.delivery.bind(unnamed.answerId, post, () => false);
  assert.deepEqual(
    binds.map((input) => [input.runId, input.agentName]),
    [
      [named.id, "Codex GPT Fast"],
      [named.id, "Codex GPT Fast"],
      [unnamed.id, undefined],
    ],
  );
});
