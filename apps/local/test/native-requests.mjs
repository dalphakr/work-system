import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { NativeRequests } from "../src/native-requests.ts";
import { PrivateStore } from "../src/private-store.ts";

test("official interactive requests keep typed ids, choices and order through response, withdrawal and restart", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "run requests "));
  let store = new PrivateStore(dir);
  t.after(async () => {
    store.db.close();
    await rm(dir, { recursive: true, force: true });
  });
  const thread = { id: randomUUID(), channelId: "fixture", harness: "codex" };
  const run = store.newRun(thread, "fixture"),
    writes = [];
  const requests = new NativeRequests(store, run, {
    write: (m) => writes.push(m),
  });
  const receive = (method, id, extra = {}) =>
    requests.receive(
      method,
      { threadId: "native", turnId: "turn", itemId: "item", ...extra },
      id,
      "native",
      "turn",
    );
  const send = (id, result, responseId = randomUUID()) =>
    requests.respond(id, result, responseId);
  const events = () =>
    store.events.page({
      runId: run.id,
      threadId: thread.id,
      afterSeq: 0,
      limit: 100,
    }).events;
  const amendment = {
    acceptWithExecpolicyAmendment: { execpolicy_amendment: ["fixture"] },
  };
  receive("item/tool/requestUserInput", 3, {
    questions: [
      {
        id: "q",
        header: "Key",
        question: "Enter value",
        options: null,
        isOther: true,
        isSecret: true,
      },
    ],
  });
  assert.equal(run.state, "waiting_input");
  receive("item/commandExecution/requestApproval", 1, {
    availableDecisions: ["accept", "decline", "cancel", amendment],
  });
  receive("item/commandExecution/requestApproval", 1, {});
  receive("item/fileChange/requestApproval", "1");
  receive("item/permissions/requestApproval", 2, {
    permissions: { network: { enabled: true } },
    reason: "fetch one ref",
  });
  receive("mcpServer/elicitation/request", 4, {
    mode: "url",
    turnId: null,
    url: "https://example.invalid/authorize",
  });
  receive("item/tool/call", 5, {
    callId: "call",
    tool: "fixture",
    arguments: {},
  });
  receive("future/request", 6, { availableDecisions: ["continue", "stop"] });
  receive("item/fileChange/requestApproval", 7, { turnId: "other-turn" });
  receive("account/chatgptAuthTokens/refresh", 8, { secret: "do-not-record" });
  assert.equal(requests.cards().length, 6);
  assert.equal(run.state, "waiting_approval");
  send(3, { answers: { q: { answers: ["fixture-secret-value"] } } });
  assert.equal(
    writes.find((x) => x.id === 3).result.answers.q.answers[0],
    "fixture-secret-value",
  );
  assert.equal(run.state, "waiting_approval");
  assert.deepEqual(
    requests.cards().find((card) => card.requestId === 1).choices,
    ["accept", "decline", "cancel", amendment],
  );
  assert.throws(() => send(1, { decision: "acceptForSession" }));
  const responseId = randomUUID();
  send(1, { decision: amendment }, responseId);
  send(1, { decision: amendment }, responseId);
  assert.equal(writes.filter((x) => x.id === 1).length, 1);
  assert.throws(() =>
    send(2, {
      scope: "session",
      permissions: { fileSystem: { read: ["out-of-scope"] } },
    }),
  );
  send(2, {
    scope: "turn",
    permissions: { network: { enabled: true } },
    strictAutoReview: true,
  });
  send(4, { action: "decline", content: null, _meta: null });
  assert.equal(writes.find((x) => x.id === 5).result.success, false);
  assert.throws(() => send(5, { success: true, contentItems: [] }), {
    code: "request_expired",
  });
  requests.resolved("1");
  requests.resolved("1");
  assert.throws(() => send("1", { decision: "accept" }), {
    code: "request_expired",
  });
  assert.equal(run.state, "waiting_approval");
  assert.equal(events().filter((e) => e.kind === "resolved").length, 1);
  store.db.close();
  store = new PrivateStore(dir);
  assert.equal(store.runs(thread.id)[0].state, "interrupted");
  const all = events();
  assert.deepEqual(
    all.map((e) => e.seq),
    all.map((_, i) => i + 1),
  );
  assert.equal(all.at(-1).kind, "expired");
  assert.equal(all.at(-1).nativeRequestId, 6);
  assert(!JSON.stringify(all).includes("fixture-secret-value"));
  assert(!JSON.stringify(all).includes("do-not-record"));
});

test("offline receipts replay after their request with immutable updates and device-only secrets", async (t) => {
  const { agentRunCommands: c } = await import(
    "@work-system/protocol/agent-runs"
  );
  const dir = await mkdtemp(join(tmpdir(), "run relay "));
  let store = new PrivateStore(dir);
  t.after(async () => {
    store.db.close();
    await rm(dir, { recursive: true, force: true });
  });
  const thread = { id: randomUUID(), channelId: "fixture", harness: "codex" },
    run = store.newRun(thread, "prompt");
  const reqs = new NativeRequests(store, run, { write() {} });
  const scope = { threadId: "official", turnId: "turn", itemId: "q" };
  reqs.receive(
    "item/tool/requestUserInput",
    {
      ...scope,
      questions: [
        {
          id: "public",
          isSecret: false,
          isOther: false,
          options: [{ label: "one", description: "Option" }],
          question: "Choose",
          header: "Question",
        },
        {
          id: "secret",
          isSecret: true,
          isOther: true,
          options: null,
          question: "Secret",
          header: "Secret",
        },
      ],
    },
    7,
    "official",
    "turn",
  );
  reqs.respond(7, {
    answers: {
      public: { answers: ["one"] },
      secret: { answers: ["private-input-value"] },
    },
  });
  reqs.receive(
    "mcpServer/elicitation/request",
    {
      ...scope,
      mode: "form",
      message: "Choose",
      _meta: { accessToken: "private-input-value" },
      token: "private-input-value",
      client_secret: "private-input-value",
      otp: "private-input-value",
      requestedSchema: {
        type: "object",
        properties: { field: { type: "integer", minimum: 3 } },
        required: ["field"],
      },
    },
    "mcp",
    "official",
    "turn",
  );
  assert.throws(() =>
    reqs.respond("mcp", {
      action: "accept",
      content: { field: 1 },
      _meta: null,
    }),
  );
  reqs.respond("mcp", {
    action: "accept",
    content: { field: 4 },
    _meta: { example: "private-input-value" },
  });
  run.state = "completed";
  run.endedAt = new Date().toISOString();
  store.saveRun(run);
  const called = [];
  let lost = true;
  async function post(name, input) {
    const key = name.split(".")[1];
    c[key].input.parse(input);
    called.push({ key, input });
    if (key === "update" && lost) {
      lost = false;
      throw Error("acknowledgment lost");
    }
    if (key === "respond")
      return {
        requestId: input.requestId,
        resolution: { status: "resolved", responseId: input.responseId },
        cursor: 4,
      };
    return {
      runId: run.id,
      updateSeq: input.updateSeq ?? 0,
      lastSeq: 0,
      cursor: 0,
      state: input.state ?? "running",
    };
  }
  await store.delivery.bind(run.answerId, post, () => false);
  await assert.rejects(store.delivery.flush(run.id, post, () => false));
  store.db.close();
  store = new PrivateStore(dir);
  for (let i = 0; i < 10 && store.delivery.ready().length; i++)
    await store.delivery.flush(run.id, post, () => false);
  assert.deepEqual(store.delivery.ready(), []);
  assert.deepEqual(called[1], called[2]);
  const receipts = called
    .filter((x) => x.key === "respond")
    .map((x) => x.input);
  assert.deepEqual(
    receipts.map((r) => r.answer),
    [{ answers: { public: { answers: ["one"] } } }, { field: 4 }],
  );
  assert.equal(called.at(-1).input.state, "completed");
  assert(!JSON.stringify(called).includes("private-input-value"));
  const view = store.delivery.view(thread.id, run.answerId, 0, 100);
  assert.deepEqual(
    view.items.map((x) => x.resolution.status),
    ["resolved", "resolved"],
  );
  assert.deepEqual(
    store.delivery.view(randomUUID(), run.answerId, 0, 100).run,
    null,
  );
  assert(!JSON.stringify(view).includes("private-input-value"));
  assert(!JSON.stringify(view).includes(called[0].input.deviceKey));
});
