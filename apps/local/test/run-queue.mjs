import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { LocalError } from "../src/http.ts";
import { postId } from "../src/post-id.ts";
import { PrivateStore } from "../src/private-store.ts";
import { RunSteering } from "../src/run-steer.ts";
import {
  beforePromptBoundary,
  captureBoundary,
} from "../src/side-conversation.ts";

const settings = {
  harness: "codex",
  permissionMode: "ask",
  model: "first",
  effort: "low",
  planMode: false,
};
async function device(t, threadId = postId()) {
  const dir = await mkdtemp(join(tmpdir(), "queued-device "));
  let store = new PrivateStore(dir);
  t.after(async () => {
    store.db.close();
    await rm(dir, { recursive: true, force: true });
  });
  const thread = {
    id: threadId,
    channelId: "channel",
    projectId: null,
    parentThreadId: null,
    connectionId: "personal",
    harness: "codex",
    model: null,
    cwd: dir,
    sessionId: null,
    imported: true,
    body: "root",
    createdAt: new Date().toISOString(),
  };
  store.saveThread(thread, false);
  return {
    thread,
    get store() {
      return store;
    },
    restart() {
      store.db.close();
      store = new PrivateStore(dir);
    },
    add(prompt, requestId = randomUUID()) {
      return store.transaction(() =>
        store.queue.enqueue(thread, requestId, prompt, settings),
      );
    },
    async flush(post, start = () => {}, active = false) {
      return store.queue.flush(
        post,
        () => false,
        () => active,
        start,
      );
    },
  };
}
function server() {
  const rows = new Map(),
    receipts = new Map(),
    calls = [];
  return {
    rows,
    calls,
    async post(name, input) {
      calls.push({ name, ...input });
      const prior = receipts.get(input.requestId);
      if (prior) return prior;
      let r = rows.get(input.runId);
      if (name === "aiThread.sendPrompt") {
        assert(!r);
        r = {
          state: "queued",
          revision: 1,
          deviceKey: input.deviceKey,
          prompt: input.prompt,
          settings: input.settings,
        };
        rows.set(input.runId, r);
      } else {
        assert.equal(r.deviceKey, input.deviceKey);
        if (r.state !== "queued" || r.revision !== input.expectedRevision)
          return {
            runId: input.runId,
            state: r.state,
            revision: r.revision,
            outcome: "conflict",
          };
        if (
          name === "agentRun.claimQueued" &&
          ([...rows.values()].some((other) => other.state === "running") ||
            [...rows.values()].find((other) => other.state === "queued") !== r)
        )
          return {
            runId: input.runId,
            state: r.state,
            revision: r.revision,
            outcome: "waiting",
          };
        r.revision++;
        if (name === "agentRun.claimQueued") r.state = "running";
        if (name === "agentRun.cancelQueued") r.state = "interrupted";
        if (name === "agentRun.editQueued") {
          r.prompt = input.prompt;
          r.settings = input.settings;
        }
      }
      const ack = {
        runId: input.runId,
        state: r.state,
        revision: r.revision,
        outcome: {
          "aiThread.sendPrompt": "queued",
          "agentRun.claimQueued": "claimed",
          "agentRun.cancelQueued": "canceled",
          "agentRun.editQueued": "edited",
        }[name],
      };
      receipts.set(input.requestId, ack);
      return ack;
    },
  };
}
test("claim response loss and original-device restart consume one native launch, then recover an interrupted turn", async (t) => {
  const d = await device(t),
    s = server(),
    starts = [];
  const req = randomUUID(),
    added = d.add("Continue", req);
  assert.deepEqual(d.add("Continue", req), added);
  await d.flush(s.post);
  await assert.rejects(
    d.flush(async (n, i) => {
      await s.post(n, i);
      throw Error("connection closed after commit");
    }),
    /connection closed/,
  );
  assert.equal(d.store.runs(d.thread.id).length, 0);
  d.restart();
  await d.flush(s.post, (_t, r) => starts.push(r.id));
  assert.deepEqual(starts, [added.runId]);
  assert.equal(s.calls[1].requestId, s.calls[2].requestId);
  await d.flush(s.post, (_t, r) => starts.push(r.id));
  d.restart();
  assert.equal(d.store.runs(d.thread.id)[0].state, "interrupted");
  assert.deepEqual(d.store.queue.list(d.thread.id), []);
  await d.flush(s.post, () => assert.fail("consumed permission replayed"));
  const updates = [];
  await d.store.delivery.flush(
    added.runId,
    async (_n, i) => {
      updates.push(i);
      return {
        runId: i.runId,
        updateSeq: i.updateSeq,
        state: i.state,
        lastSeq: 0,
        cursor: 0,
      };
    },
    () => false,
  );
  assert.equal(updates[0].state, "interrupted");
  assert.equal(updates[0].deviceKey, s.calls[0].deviceKey);
  assert.deepEqual(starts, [added.runId]);
});
test("a crash between spending a claim and starting its harness sends interruption without launching on restart", async (t) => {
  const d = await device(t),
    s = server();
  const q = d.add("recover");
  await d.flush(s.post);
  await assert.rejects(
    d.flush(s.post, () => {
      throw Error("process stopped before spawn");
    }),
    /process stopped/,
  );
  d.restart();
  assert.equal(
    d.store.runs(d.thread.id).find((r) => r.id === q.runId).state,
    "interrupted",
  );
  assert.deepEqual(d.store.delivery.ready(), [q.runId]);
  await d.flush(s.post, () => assert.fail("new spawn"));
});
test("two originating devices keep server order, changes survive restart and conflicts retain the proposed prompt and settings", async (t) => {
  const a = await device(t),
    b = await device(t, a.thread.id),
    s = server(),
    starts = [];
  const qa = a.add("first");
  const qb = b.add("second");
  await a.flush(s.post);
  await b.flush(s.post);
  await b.flush(s.post, () => assert.fail("passed preceding device"));
  const revised = {
    prompt: "edited",
    settings: {
      ...settings,
      model: "second",
      permissionMode: "ask",
      effort: "high",
    },
  };
  const edit = {
    runId: qb.runId,
    threadId: b.thread.id,
    revision: 1,
    requestId: randomUUID(),
  };
  b.store.queue.change("edit", edit, revised);
  b.restart();
  await b.flush(s.post);
  assert.equal(
    b.store.queue.receipt(b.thread.id, edit.requestId).receipt.outcome,
    "edited",
  );
  assert.equal(b.store.queue.list(b.thread.id)[0].settings.model, "second");
  const stale = { ...edit, requestId: randomUUID() };
  const preserved = { ...revised, prompt: "my unsent edit" };
  b.store.queue.change("edit", stale, preserved);
  await b.flush(s.post);
  const conflict = b.store.queue.receipt(b.thread.id, stale.requestId);
  assert.equal(conflict.receipt.outcome, "conflict");
  assert.deepEqual(conflict.draft, preserved);
  const cancel = {
    runId: qa.runId,
    threadId: a.thread.id,
    revision: 1,
    requestId: randomUUID(),
  };
  a.store.queue.change("cancel", cancel);
  a.restart();
  await a.flush(s.post, () => assert.fail("canceled run launched"));
  assert.equal(a.store.runs(a.thread.id)[0].answer, "Canceled before start");
  assert.deepEqual(a.store.delivery.ready(), []);
  await b.flush(s.post, (_t, r) => starts.push(r));
  assert.equal(starts.length, 1);
  assert.equal(starts[0].prompt, "edited");
  assert.deepEqual(starts[0].settings, revised.settings);
  assert(
    !JSON.stringify(b.store.queue.list(b.thread.id)).includes(
      s.calls[1].deviceKey,
    ),
  );
});

test("normal local queue commands spend the web server claim before one installed-protocol turn", async (t) => {
  const { Runtime } = await import("../src/runtime.ts");
  const { createServer } = await import("node:http");
  const { once } = await import("node:events");
  const { fileURLToPath } = await import("node:url");
  const { setTimeout: delay } = await import("node:timers/promises");
  const dir = await mkdtemp(join(tmpdir(), "run queue ipc "));
  const s = server(),
    http = createServer(async (req, res) => {
      let raw = "";
      for await (const chunk of req) raw += chunk;
      const i = JSON.parse(raw),
        name = req.url.split("/").at(-1);
      let ack;
      if (name === "me.get") ack = { member: { id: "owner" } };
      else if (
        name === "thread.listAgentRoots" ||
        name === "thread.listInChannel"
      )
        ack = { threads: [], nextBefore: null };
      else if (
        name === "aiThread.sendPrompt" ||
        name === "agentRun.claimQueued"
      )
        ack = await s.post(name, i);
      else if (name === "thread.get") {
        assert.equal(i.threadId, threadId);
        ack = {
          thread: {
            id: threadId,
            channelId: "room",
            authorId: "owner",
            authorAgent: null,
            body: "",
            parentThreadId: null,
            isPrivate: true,
            createdAt: new Date().toISOString(),
            replyCount: 0,
            deletedAt: null,
          },
        };
      } else if (name === "auth.delegate") ack = { token: "fixture" };
      else if (name === "agentRun.update")
        ack = {
          runId: i.runId,
          state: i.state ?? "running",
          updateSeq: i.updateSeq,
          lastSeq: 0,
          cursor: 0,
        };
      else if (
        name === "aiThread.bindSession" ||
        name === "aiThread.endSession"
      )
        ack = { ...i, ended: name === "aiThread.endSession" };
      else {
        res.writeHead(404).end(
          JSON.stringify({
            error: {
              code: "unknown_command",
              message: "Fixture command unavailable.",
            },
          }),
        );
        return;
      }
      res.end(JSON.stringify(ack));
    });
  http.listen(0, "127.0.0.1");
  await once(http, "listening");
  const prevDir = process.env.WORK_SYSTEM_LOCAL_DATA_DIR,
    prevBin = process.env.WORK_SYSTEM_CODEX_PATH;
  process.env.WORK_SYSTEM_LOCAL_DATA_DIR = dir;
  process.env.WORK_SYSTEM_CODEX_PATH = fileURLToPath(
    new URL("./fixtures/codex.mjs", import.meta.url),
  );
  const rt = new Runtime();
  t.after(async () => {
    rt.close();
    http.close();
    http.closeAllConnections();
    if (prevDir === undefined) delete process.env.WORK_SYSTEM_LOCAL_DATA_DIR;
    else process.env.WORK_SYSTEM_LOCAL_DATA_DIR = prevDir;
    if (prevBin === undefined) delete process.env.WORK_SYSTEM_CODEX_PATH;
    else process.env.WORK_SYSTEM_CODEX_PATH = prevBin;
    await rm(dir, { recursive: true, force: true });
  });
  await rt.parent({
    type: "bind",
    serverOrigin: `http://127.0.0.1:${http.address().port}`,
    accountId: "owner",
    sessionCookie: "fixture=owner",
  });
  const threadId = postId();
  rt.agents.store.saveThread(
    {
      id: threadId,
      channelId: "room",
      parentThreadId: null,
      projectId: null,
      connectionId: rt.agents.connection("codex"),
      harness: "codex",
      model: null,
      cwd: dir,
      sessionId: null,
      imported: true,
      body: "root",
      createdAt: new Date().toISOString(),
    },
    false,
  );
  const fileContext = {
    id: "file-frame",
    plugin: "crm",
    title: "CRM",
    entrypoint: "file",
    resource: "ui://crm/company",
    file: "QA:Bravo.company",
    content: [{ type: "text", text: "Selected on this device" }],
  };
  const q = await rt.command("local.agent.queue", {
    threadId,
    requestId: randomUUID(),
    pluginContexts: [fileContext],
    prompt: "Queued fixture",
    model: "fixture-model",
  });
  let detail;
  for (let i = 0; i < 240; i++) {
    detail = await rt.command("local.agent.read", { threadId });
    if (detail.approvals.length) break;
    await delay(30);
  }
  assert.equal(detail.runs.length, 1);
  assert.equal(detail.runs[0].id, q.runId);
  assert.match(
    rt.agents.store.retries.plugins.forRun(q.runId, threadId).text(null),
    /Selected on this device/,
  );
  assert.doesNotMatch(JSON.stringify(s.calls), /Selected on this device/);
  assert.equal(detail.runs[0].state, "waiting_approval");
  assert.equal(
    s.calls.filter((c) => c.name === "agentRun.claimQueued").length,
    1,
  );
  assert.deepEqual(
    (await rt.command("local.agent.queueList", { threadId })).rows,
    [],
  );
  await rt.command("local.agent.stop", { threadId });
  assert.equal(
    (await rt.command("local.agent.read", { threadId })).runs[0].state,
    "interrupted",
  );
});

test("queued nested Write keeps its posting parent through restart and claim", async (t) => {
  const d = await device(t);
  const parentThreadId = postId(),
    requestId = randomUUID();
  const queued = d.store.queue.enqueue(
    d.thread,
    requestId,
    "nested",
    settings,
    parentThreadId,
  );
  assert.throws(
    () =>
      d.store.queue.enqueue(d.thread, requestId, "nested", settings, postId()),
    { code: "request_conflict" },
  );
  const wire = server();
  d.store.enqueue({
    id: parentThreadId,
    parentThreadId: d.thread.id,
    aiThreadId: d.thread.id,
    kind: "prompt",
    channelId: d.thread.channelId,
    body: "offline",
  });
  await d.flush(wire.post, undefined, true);
  assert.equal(wire.calls.length, 0);
  d.store.acknowledge(parentThreadId, 1);
  await d.flush(wire.post, undefined, true);
  assert.equal(wire.calls[0].parentThreadId, parentThreadId);
  d.restart();
  let started;
  await d.flush(wire.post, (_, run) => {
    started = run;
  });
  assert.equal(started.id, queued.runId);
  assert.equal(started.parentThreadId, parentThreadId);
});

test("a later queued prompt waits while an earlier one on the same thread awaits its parent sync", async (t) => {
  const d = await device(t),
    wire = server(),
    starts = [];
  const parentThreadId = postId();
  d.store.enqueue({
    id: parentThreadId,
    parentThreadId: d.thread.id,
    aiThreadId: d.thread.id,
    kind: "prompt",
    channelId: d.thread.channelId,
    body: "offline",
  });
  const first = d.store.queue.enqueue(
    d.thread,
    randomUUID(),
    "first",
    settings,
    parentThreadId,
  );
  const second = d.add("second");
  await d.flush(wire.post, (_, run) => starts.push(run.id));
  await d.flush(wire.post, (_, run) => starts.push(run.id));
  assert.deepEqual(wire.calls, []);
  assert.deepEqual(starts, []);
  d.store.acknowledge(parentThreadId, 1);
  await d.flush(wire.post, (_, run) => starts.push(run.id));
  await d.flush(wire.post, (_, run) => starts.push(run.id));
  assert.deepEqual(starts, [first.runId]);
  assert.ok(wire.calls.some((c) => c.runId === second.runId));
});

for (const switchRegistration of [false, true]) {
  test(`queue edit keeps explicit registration B through lost ACK and launch (switch=${switchRegistration})`, async (t) => {
    const d = await device(t),
      s = server();
    const a = randomUUID(),
      b = randomUUID();
    const enqueueId = randomUUID();
    const enqueue = (id) =>
      d.store.queue.enqueue(
        d.thread,
        enqueueId,
        "one",
        settings,
        undefined,
        undefined,
        id,
      );
    const initial = switchRegistration ? a : b;
    const queued = enqueue(initial);
    assert.deepEqual(enqueue(initial), queued);
    assert.throws(() => enqueue(switchRegistration ? b : a), {
      code: "request_conflict",
    });
    await d.flush(s.post);
    assert.equal(d.store.queue.list(d.thread.id)[0].aiModelId, initial);
    const edit = {
      runId: queued.runId,
      threadId: d.thread.id,
      revision: 1,
      requestId: randomUUID(),
    };
    const update = { prompt: "two", settings, aiModelId: b };
    d.store.queue.change("edit", edit, update);
    await assert.rejects(
      d.flush(async (name, input) => {
        await s.post(name, input);
        throw Error("lost ACK");
      }),
      /lost ACK/,
    );
    d.restart();
    d.store.queue.change("edit", edit, update);
    assert.throws(
      () => d.store.queue.change("edit", edit, { ...update, aiModelId: a }),
      { code: "request_conflict" },
    );
    await d.flush(s.post);
    assert.equal(d.store.queue.list(d.thread.id)[0].aiModelId, b);
    const starts = [];
    await d.flush(s.post, (_thread, run) => starts.push(run.aiModelId));
    assert.deepEqual(starts, [b]);
    assert.equal(d.store.runs(d.thread.id)[0].aiModelId, b);
    for (const input of s.calls) {
      assert.equal(Object.hasOwn(input, "aiModelId"), false);
      assert.equal(Object.hasOwn(input.settings ?? {}, "aiModelId"), false);
    }
  });
}

test("a queued prompt carries its Agent's post name to the server, through an edit and into the started run", async (t) => {
  const d = await device(t),
    s = server(),
    starts = [];
  const queued = d.store.transaction(() =>
    d.store.queue.enqueue(
      d.thread,
      randomUUID(),
      "Continue",
      settings,
      undefined,
      undefined,
      undefined,
      "Codex First",
    ),
  );
  await d.flush(s.post, (_t, r) => starts.push(r), true);
  const edit = {
    runId: queued.runId,
    threadId: d.thread.id,
    revision: 1,
    requestId: randomUUID(),
  };
  d.store.queue.change("edit", edit, {
    prompt: "Continue with the second model",
    settings: { ...settings, model: "second" },
    agentName: "Codex Second",
  });
  d.restart();
  await d.flush(s.post, (_t, r) => starts.push(r), true);
  await d.flush(s.post, (_t, r) => starts.push(r));
  assert.deepEqual(
    s.calls
      .filter((call) => call.name !== "agentRun.claimQueued")
      .map((call) => [call.name, call.agentName]),
    [
      ["aiThread.sendPrompt", "Codex First"],
      ["agentRun.editQueued", "Codex Second"],
    ],
  );
  assert.equal(starts.length, 1);
  assert.equal(starts[0].agentName, "Codex Second");
  assert.equal(d.store.runs(d.thread.id)[0].agentName, "Codex Second");
});

test("queue cancellation keeps its transcript, but not its text in a later turn or side conversation", async (t) => {
  const d = await device(t),
    s = server();
  const { id: threadId } = d.thread;
  d.thread.harness = "work-system";
  d.store.saveThread(d.thread, false);
  const q = d.store.transaction(() =>
    d.store.queue.enqueue(d.thread, randomUUID(), "Never send this", {
      ...settings,
      harness: d.thread.harness,
    }),
  );
  const cannotStart = () => assert.fail("started while blocked or canceled");
  await d.flush(s.post, cannotStart, true);
  const [row] = d.store.queue.list(threadId);
  const cached = [
    [row.promptId, row.prompt, "user"],
    [row.answerId, "Canceled before start", "assistant"],
  ].map(([id, text, role]) => ({
    metadata: { thread_id: id, posted_at: d.thread.createdAt },
    role,
    content: [{ text }],
  }));
  const cancel = {
    threadId,
    runId: q.runId,
    revision: 1,
    requestId: randomUUID(),
  };
  d.store.queue.change("cancel", cancel);
  await d.flush(s.post, cannotStart);
  d.restart();
  const [record] = d.store.runs(threadId);
  assert.equal(record.prompt, row.prompt);
  assert.equal(record.answer, "Canceled before start");
  assert.deepEqual(d.store.delivery.ready(), []);
  assert.deepEqual(captureBoundary(d.store, d.thread, cached).history, []);
  assert.deepEqual(d.store.harnessHistory(threadId).runs, []);
  const next = d.store.transaction(() =>
    d.store.queue.enqueue(
      d.thread,
      randomUUID(),
      "Launch this one",
      row.settings,
    ),
  );
  await d.flush(s.post, cannotStart, true);
  await d.flush(s.post, cannotStart, true);
  const launched = [];
  await d.flush(s.post, (_, run) => launched.push(run));
  assert.deepEqual(
    launched.map((r) => r.id),
    [next.runId],
  );
  const stopped = {
    ...launched[0],
    state: "interrupted",
    endedAt: new Date().toISOString(),
  };
  d.store.saveRun(stopped);
  assert.deepEqual(
    d.store.harnessHistory(threadId).runs.map((r) => r.prompt),
    ["Launch this one"],
  );
  const side = beforePromptBoundary(
    d.store,
    d.thread,
    cached,
    stopped.promptId,
  );
  assert.deepEqual(side.history, []);
  assert.deepEqual(d.store.queue.list(threadId), []);
});

test("only explicit retry can start a canceled question, once and on its original answer", async (t) => {
  const d = await device(t),
    s = server();
  const { id: threadId } = d.thread;
  d.thread.harness = "work-system";
  d.store.saveThread(d.thread, false);
  const { runId } = d.store.transaction(() =>
    d.store.queue.enqueue(d.thread, randomUUID(), "Try this only on request", {
      ...settings,
      harness: d.thread.harness,
    }),
  );
  await d.flush(s.post);
  const [row] = d.store.queue.list(threadId);
  const { answerId } = row;
  const cancel = { threadId, runId, revision: 1, requestId: randomUUID() };
  d.store.queue.change("cancel", cancel);
  await d.flush(s.post, () => assert.fail("canceled question ran"));
  d.restart();
  const other = await device(t, threadId);
  assert.deepEqual(other.store.queue.list(threadId), []);
  assert.equal(other.store.delivery.view(threadId, answerId, 0, 50).run, null);
  assert.throws(() => other.store.queue.receipt(threadId, cancel.requestId), {
    code: "not_found",
  });
  const { run, items } = d.store.delivery.view(threadId, answerId, 0, 50);
  assert.equal(run?.state, "interrupted");
  assert.equal(run.body, "Canceled before start");
  assert.equal(run.durationMs, 0);
  assert.deepEqual(items, []);
  const request = { threadId, runId, answerId, requestId: randomUUID() };
  const retry = d.store.transaction(() =>
    d.store.retries.create(d.thread, request),
  );
  assert.notEqual(retry.id, runId);
  assert.equal(retry.prompt, row.prompt);
  assert.deepEqual(retry.settings, row.settings);
  assert.equal(retry.answerId, answerId);
  assert.equal(d.store.retries.receipt(request).runId, retry.id);
  assert.deepEqual(d.store.retries.ready(), [retry.id]);
  assert.deepEqual(
    d.store.harnessHistory(threadId).runs.map((r) => r.id),
    [retry.id],
  );
  assert.equal(
    d.store.delivery.view(threadId, answerId, 0, 50).run.runId,
    retry.id,
  );
});

test("stop retains an unconfirmed question on a late refusal or acknowledgement until dismissed", async (t) => {
  const d = await device(t),
    other = await device(t, d.thread.id);
  const steering = new RunSteering(d.store);
  const peer = new RunSteering(other.store);
  const threadId = d.thread.id,
    runId = randomUUID();
  const target = { run: { id: runId, threadId }, turnId: "turn" };
  const prompt = {
    threadId,
    runId,
    promptId: randomUUID(),
    prompt: "Keep this question",
  };
  const refused = new LocalError("harness_error", "No longer running", 409);
  await assert.rejects(
    steering.submit(prompt, {
      ...target,
      send: async () => {
        throw refused;
      },
    }),
    { code: "steer_unavailable" },
  );
  assert.deepEqual(steering.notDelivered(threadId), []);
  for (const late of ["refusal", "ack"]) {
    const input = { ...prompt, promptId: randomUUID() };
    const reply = Promise.withResolvers();
    const pending = steering.submit(input, {
      ...target,
      send: () => reply.promise,
    });
    steering.settle(runId);
    if (late === "refusal") reply.reject(refused);
    else reply.resolve({ turnId: "turn" });
    await assert.rejects(pending, { code: "steer_unconfirmed" });
    assert.deepEqual(steering.notDelivered(threadId), [
      {
        promptId: input.promptId,
        runId,
        prompt: input.prompt,
        state: "not_delivered",
      },
    ]);
    assert.deepEqual(peer.notDelivered(threadId), []);
    assert.throws(() => peer.dismiss(threadId, input.promptId), {
      code: "not_found",
    });
    steering.dismiss(threadId, input.promptId);
    steering.confirm(input.promptId, target.run, "session", "turn");
    assert.deepEqual(steering.notDelivered(threadId), []);
  }
});
