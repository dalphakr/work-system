import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { setTimeout as wait } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import {
  mergeAgentReplies,
  projectAgentThread,
} from "../../web/src/features/local/thread-projection.ts";
import { PrivateStore } from "../src/private-store.ts";
import { Runtime } from "../src/runtime.ts";

async function until(check) {
  for (let i = 0; i < 200; i++) {
    const value = await check();
    if (value) return value;
    await wait(30);
  }
  assert.fail("Timed out waiting for fixture");
}
test("private turns persist first, retry sync and refuse offline reuse of synchronized external history", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "private threads "));
  t.after(() => rm(dir, { recursive: true, force: true }));
  process.env.WORK_SYSTEM_CODEX_PATH = fileURLToPath(
    new URL("./fixtures/codex.mjs", import.meta.url),
  );
  process.env.WORK_SYSTEM_LOCAL_DATA_DIR = dir;
  t.after(() => {
    delete process.env.WORK_SYSTEM_CODEX_PATH;
    delete process.env.WORK_SYSTEM_LOCAL_DATA_DIR;
  });
  process.env.WS_FIXTURE_USAGE = "1";
  t.after(() => {
    delete process.env.WS_FIXTURE_USAGE;
  });
  let offline = true;
  const received = new Map();
  const calls = [];
  const server = createServer(async (req, res) => {
    if (offline) {
      res.writeHead(503).end();
      return;
    }
    assert.equal(req.headers.cookie, "fixture=owner");
    let raw = "";
    for await (const c of req) raw += c;
    const msg = JSON.parse(raw);
    if (req.url.endsWith("me.get")) {
      res.end(JSON.stringify({ member: { id: "owner" } }));
      return;
    }
    if (req.url.endsWith("thread.listAgentRoots")) {
      res.end(JSON.stringify({ threads: [] }));
      return;
    }
    if (req.url.endsWith("thread.listInChannel")) {
      res.end(JSON.stringify({ threads: [], nextBefore: null }));
      return;
    }
    if (
      req.url.endsWith("aiThread.bindSession") ||
      req.url.endsWith("aiThread.endSession")
    ) {
      res.end(
        JSON.stringify({
          aiThreadId: msg.aiThreadId,
          deviceId: msg.deviceId,
          sessionRef: msg.sessionRef,
          ended: req.url.endsWith("endSession"),
        }),
      );
      return;
    }
    if (req.url.includes("/agentRun.")) {
      const name = req.url.split("/").at(-1);
      const { agentRunCommands: c } = await import(
        "@work-system/protocol/agent-runs"
      );
      c[name.split(".")[1]].input.parse(msg);
      calls.push({ name, msg });
      if (name === "agentRun.bind")
        received.set(msg.answerId, { kind: "bind" });
      if (name === "agentRun.respond") {
        res.end(
          JSON.stringify({
            requestId: msg.requestId,
            cursor: 1,
            resolution: { status: "resolved", responseId: msg.responseId },
          }),
        );
        return;
      }
      res.end(
        JSON.stringify({
          runId: msg.runId,
          updateSeq: msg.updateSeq ?? 0,
          lastSeq: 0,
          cursor: 0,
          state: msg.state ?? "running",
        }),
      );
      return;
    }
    assert.equal(req.url, "/api/commands/thread.syncPrivate");
    assert.equal(msg.expectedMemberId, "owner");
    received.set(msg.id, msg);
    res.end(JSON.stringify({ id: msg.id, revision: msg.revision }));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => {
    server.close();
    server.closeAllConnections();
  });
  const scope = {
    type: "bind",
    accountId: "owner",
    serverOrigin: `http://127.0.0.1:${server.address().port}`,
    sessionCookie: "fixture=owner",
  };
  let rt = new Runtime();
  await rt.parent(scope);
  const connectionId = rt.agents.connection("codex");
  const payload = {
    channelId: "channel",
    channelDisplay: {
      name: "fixture-channel",
      type: "workspace",
      folderPath: "",
    },
    parentThreadId: "fixture-issue",
    harness: "codex",
    connectionId,
    prompt: "Write a note",
  };
  const { threadId, runId } = await rt.command("local.agent.start", payload);
  const view = () => rt.command("local.agent.read", { threadId });
  const a = await until(async () => (await view()).approvals[0]);
  const session = { member: { id: "owner" } };
  const first = await view();
  const projected = projectAgentThread(session, first);
  assert.equal(first.runs[0].contextUsage.remainingPercent, 60);
  assert.equal(first.runs[0].contextUsage.total.totalTokens, 2000);
  assert.deepEqual(
    first.runs[0].accountLimits.map((x) => [x.window, x.usedPercent]),
    [
      ["primary", 86],
      ["secondary", 91],
    ],
  );
  assert.equal(first.runs[0].accountLimits[1].resetsAt, 1890000000);
  assert.equal(first.rootSynced, false);
  assert.equal(projected.root.id, threadId);
  assert.equal(projected.root.parentThreadId, "fixture-issue");
  assert.equal(projected.channel.name, "fixture-channel");
  assert.equal(projected.root.replyCount, 2);
  assert.deepEqual(
    projected.pendingReplies.map((row) => row.id),
    [first.runs[0].promptId, first.runs[0].answerId],
  );
  assert.equal(projectAgentThread({ member: { id: "other" } }, first), null);
  assert.equal(
    projectAgentThread(session, { ...first, sync: { state: "rejected" } }),
    null,
  );
  await assert.rejects(
    rt.command("local.agent.approve", {
      threadId,
      requestId: a.id,
      decision: "allow",
      expectedMemberId: "other",
    }),
    { code: "wrong_account" },
  );
  assert.match(a.target, /fixture command/);
  assert((await rt.command("local.agent.pending", {})).changes.length >= 2);
  await rt.command("local.agent.approve", {
    threadId,
    requestId: a.id,
    decision: "deny",
  });
  await until(async () => (await view()).runs[0].state === "completed");
  assert.equal((await view()).runs[0].answer, "Denied");
  assert(!JSON.stringify(await view()).includes("PRIVATE INTERNAL"));
  rt.close();
  rt = new Runtime();
  await rt.parent(scope);
  const restored = await view();
  assert.deepEqual(restored.runs[0].accountLimits, first.runs[0].accountLimits);
  assert.equal(restored.rootSynced, false);
  assert.equal(restored.runs[0].answer, "Denied");
  assert.deepEqual(
    projectAgentThread(session, restored).replies.map((row) => row.id),
    projected.replies.map((row) => row.id),
  );
  offline = false;
  rt.sync.schedule(0);
  t.after(() => rt.close());
  await until(() => received.size === 3);
  await until(
    async () =>
      (await view()).rootSynced && (await view()).pendingReplyIds.length === 0,
  );
  const uploaded = projectAgentThread(session, await view());
  assert.deepEqual(uploaded.pendingReplies, []);
  const edited = {
    ...uploaded.replies[0],
    body: "Edited on server",
    reactions: [{ emoji: "👍", count: 1, mine: true }],
  };
  assert.deepEqual(mergeAgentReplies([edited], uploaded.pendingReplies), [
    edited,
  ]);
  assert.equal(
    mergeAgentReplies([edited], uploaded.replies).find(
      (row) => row.id === edited.id,
    ),
    edited,
  );
  assert.equal(received.get(threadId).parentThreadId, "fixture-issue");
  await until(() =>
    calls.some(
      (c) => c.name === "agentRun.update" && c.msg.state === "completed",
    ),
  );
  assert(
    calls.findIndex((c) => c.name === "agentRun.respond") >
      calls.findIndex((c) => c.msg.workLog?.some((i) => i.kind === "request")),
  );
  const shared = await rt.command("local.agent.getRun", {
    threadId,
    answerId: (await view()).runs[0].answerId,
  });
  assert(
    shared.items.some(
      (i) => i.entry.kind === "request" && i.resolution.outcome === "denied",
    ),
  );
  assert(!JSON.stringify(shared).includes(calls[0].msg.deviceKey));
  const quota = shared.items.find(
    (i) => i.entry.method === "account/rateLimits/updated",
  );
  assert.deepEqual(quota.entry.detail, {});
  assert(!JSON.stringify(calls).includes("usedPercent"));
  assert(!JSON.stringify(calls).includes("PRIVATE-PLAN"));
  const events = (afterSeq = 0) =>
    rt.command("local.agent.events", { threadId, runId, afterSeq, limit: 3 });
  const page = await events();
  const next = await events(page.nextAfterSeq);
  const entries = [...page.events, ...next.events];
  assert.deepEqual(
    entries.map((e) => e.seq),
    [1, 2, 3, 4, 5, 6],
  );
  assert(
    entries.every(
      (e) =>
        e.runId === runId &&
        e.threadId === threadId &&
        e.nativeThreadId === "fixture-session",
    ),
  );
  const allEntries = (
    await rt.command("local.agent.events", { threadId, runId, limit: 200 })
  ).events;
  assert.equal(
    allEntries.find((e) => e.method === "account/rateLimits/updated").payload
      .windows[0].usedPercent,
    86,
  );
  assert(
    allEntries.some((e) => e.itemId === "cmd" && e.payload.delta === "hello"),
  );
  assert(allEntries.some((e) => e.payload.diff === "+a"));
  assert(
    allEntries.some(
      (e) => e.itemId === "future" && e.payload.item.type === "futureItem",
    ),
  );
  assert(!JSON.stringify(entries).includes("PRIVATE INTERNAL"));
  assert.equal((await view()).thread.sessionId, "fixture-session");
  offline = true;
  await rt.command("local.agent.start", {
    ...payload,
    remoteThreadId: threadId,
    parentThreadId: first.runs[0].answerId,
    // The first usage fixture advertises just 1000 tokens. Select a
    // different model so this request exercises source access itself.
    model: "other-fixture",
    prompt: "Continue",
  });
  // The nested reply stays in the outbox. No new approval or model input
  // can use a synchronized answer while the current source is unreachable.
  await until(async () => (await view()).runs[1]?.state === "failed");
  const continued = await view();
  assert.deepEqual(continued.approvals, []);
  assert.match(continued.runs[1].error, /verify this conversation/);
  assert.equal(continued.rootSynced, true);
  assert.deepEqual(
    projectAgentThread(
      session,
      continued,
      first.runs[0].answerId,
    ).pendingReplies.map((row) => row.id),
    [continued.runs[1].promptId, continued.runs[1].answerId],
  );
  const nested = continued.runs[1];
  rt.close();
  rt = new Runtime();
  await rt.parent(scope);
  assert.equal((await view()).runs[1].parentThreadId, first.runs[0].answerId);
  offline = false;
  rt.sync.schedule(0);
  await until(
    () => received.has(nested.promptId) && received.has(nested.answerId),
  );
  assert.equal(received.get(nested.promptId).aiThreadId, threadId);
  assert.equal(
    received.get(nested.promptId).parentThreadId,
    first.runs[0].answerId,
  );
  const binding = calls.find(
    (c) => c.name === "agentRun.bind" && c.msg.runId === nested.id,
  );
  assert.equal(binding.msg.threadId, threadId);
  assert.equal(binding.msg.parentThreadId, first.runs[0].answerId);
  const other = new Runtime();
  await other.parent({
    ...scope,
    accountId: "other",
    sessionCookie: undefined,
  });
  t.after(() => other.close());
  assert.deepEqual(await other.command("local.agent.list", {}), []);
  await assert.rejects(
    other.command("local.agent.start", payload),
    /account's harness/,
  );
});

test("root receipt survives in-flight edits, legacy database migration, and restart", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "private-receipt-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const root = { id: crypto.randomUUID(), imported: false };
  const change = {
    id: root.id,
    channelId: "room",
    kind: "thread",
    body: "first",
  };
  let store = new PrivateStore(dir);
  try {
    store.enqueue(change);
    store.enqueue({ ...change, body: "edited" });
    store.acknowledge(root.id, 1);
    assert.equal(store.rootSynced(root), true);
    assert.equal(store.pending()[0].revision, 2);
    assert.equal(
      store.rootSynced({ id: crypto.randomUUID(), imported: true }),
      true,
    );
    store.db.close();
    store = new PrivateStore(dir);
    assert.equal(store.rootSynced(root), true);
    store.acknowledge(root.id, 2);
    store.db.exec("DROP TABLE acknowledged_roots");
    store.db.close();
    store = new PrivateStore(dir);
    assert.equal(store.rootSynced(root), true);
  } finally {
    store.db.close();
  }
});

test("a second device downloads Work System records and imports only conversation messages", async (t) => {
  const { randomUUID } = await import("node:crypto");
  const { readFile } = await import("node:fs/promises");
  const { ConversationCache } = await import("../src/conversation-cache.ts");
  const dir = await mkdtemp(join(tmpdir(), "second device "));
  process.env.WORK_SYSTEM_LOCAL_DATA_DIR = dir;
  process.env.WORK_SYSTEM_CODEX_PATH = fileURLToPath(
    new URL("./fixtures/codex.mjs", import.meta.url),
  );
  process.env.WS_FIXTURE_HISTORY_FILE = join(dir, "injected.json");
  t.after(async () => {
    delete process.env.WORK_SYSTEM_LOCAL_DATA_DIR;
    delete process.env.WORK_SYSTEM_CODEX_PATH;
    delete process.env.WS_FIXTURE_HISTORY_FILE;
    await rm(dir, { recursive: true, force: true });
  });
  const rt = new Runtime();
  await rt.parent({
    type: "bind",
    accountId: "owner",
    serverOrigin: "https://workspace.invalid",
  });
  t.after(() => rt.close());
  const id = randomUUID(),
    replyId = randomUUID();
  const base = {
    id,
    authorId: "owner",
    channelId: "channel",
    parentThreadId: null,
    authorAgent: null,
    body: "Earlier question",
    createdAt: "2026-01-01",
    isPrivate: true,
    deletedAt: null,
    replyCount: 1,
  };
  const reply = {
    ...base,
    id: replyId,
    parentThreadId: id,
    authorAgent: "codex",
    body: "<details><summary>Work summary</summary>\n\nSUMMARY EXCLUDED\n\n</details>\n\nEarlier answer",
    createdAt: "2026-01-02",
    replyCount: 0,
  };
  let allowed = true;
  const cache = new ConversationCache(
    rt.projects.dir,
    "owner",
    async (name) => {
      if (name === "me.get") return { member: { id: "owner" } };
      if (name === "thread.listAgentRoots")
        return { threads: allowed ? [{ ...base, projectId: null }] : [] };
      if (name === "thread.get") return { thread: base };
      if (name === "thread.listReplies")
        return { threads: [reply], nextBefore: null };
      if (name === "thread.listInChannel")
        return { threads: [], nextBefore: null };
      throw Error(name);
    },
  );
  rt.agents.attachCache(cache);
  await rt.agents.refreshCache();
  const raw = await readFile(cache.file(id), "utf8");
  assert.equal(raw.trim().split("\n").length, 2);
  assert(!raw.includes("SUMMARY EXCLUDED"));
  const { threadId } = await rt.command("local.agent.start", {
    channelId: "channel",
    projectId: null,
    remoteThreadId: id,
    harness: "codex",
    connectionId: rt.agents.connection("codex"),
    prompt: "Continue from the other device",
  });
  assert.equal(threadId, id);
  await until(
    async () =>
      (await rt.command("local.agent.read", { threadId })).approvals[0],
  );
  const injected = JSON.parse(
    await readFile(process.env.WS_FIXTURE_HISTORY_FILE, "utf8"),
  );
  assert.deepEqual(
    injected.map((m) => [m.role, m.content[0].text]),
    [
      ["user", "Earlier question"],
      ["assistant", "Earlier answer"],
    ],
  );
  assert(
    !(await rt.command("local.agent.pending")).changes.some(
      (post) => post.id === id,
    ),
  );
  await rt.command("local.agent.stop", { threadId });
  allowed = false;
  await rt.agents.refreshCache();
  assert.equal(await cache.history(id).then((v) => v.length), 0);
});

test("Claude receives cached messages as read-only context and waits for its new permission request", async (t) => {
  const { randomUUID } = await import("node:crypto");
  const { ConversationCache } = await import("../src/conversation-cache.ts");
  const dir = await mkdtemp(join(tmpdir(), "Claude device "));
  process.env.WORK_SYSTEM_LOCAL_DATA_DIR = dir;
  process.env.WORK_SYSTEM_CLAUDE_PATH = fileURLToPath(
    new URL("./fixtures/claude.mjs", import.meta.url),
  );
  t.after(async () => {
    delete process.env.WORK_SYSTEM_LOCAL_DATA_DIR;
    delete process.env.WORK_SYSTEM_CLAUDE_PATH;
    await rm(dir, { recursive: true, force: true });
  });
  const rt = new Runtime();
  await rt.parent({
    type: "bind",
    accountId: "owner",
    serverOrigin: "https://workspace.invalid",
  });
  t.after(() => rt.close());
  const id = randomUUID(),
    root = {
      id,
      channelId: "channel",
      projectId: null,
      body: "Earlier answer",
      createdAt: "2026-01-01",
    };
  rt.agents.attachCache(
    new ConversationCache(rt.projects.dir, "owner", async (name) => {
      if (name === "me.get") return { member: { id: "owner" } };
      if (name === "thread.listAgentRoots") return { threads: [root] };
      if (name === "thread.get")
        return {
          thread: {
            ...root,
            parentThreadId: null,
            authorId: "owner",
            authorAgent: "Claude",
            isPrivate: true,
            replyCount: 0,
            deletedAt: null,
          },
        };
      throw Error(name);
    }),
  );
  await rt.agents.refreshCache();
  await rt.command("local.agent.start", {
    channelId: "channel",
    harness: "claude",
    connectionId: rt.agents.connection("claude"),
    remoteThreadId: id,
    prompt: "Continue",
  });
  const read = () => rt.command("local.agent.read", { threadId: id });
  const approval = await until(async () => (await read()).approvals[0]);
  await rt.command("local.agent.approve", {
    threadId: id,
    requestId: approval.id,
    decision: "deny",
  });
  await until(async () => (await read()).runs[0].state === "completed");
  assert.equal((await read()).runs[0].answer, "New answer after denial");
  await rt.command("local.agent.reply", {
    threadId: id,
    prompt: "Continue on this device",
  });
  const resumed = await until(async () => (await read()).approvals[0]);
  await rt.command("local.agent.approve", {
    threadId: id,
    requestId: resumed.id,
    decision: "deny",
  });
  await until(async () => (await read()).runs[1].state === "completed");
  assert.equal((await read()).thread.sessionId, "claude-fixture");
});

test("all six official requests traverse the sidecar and stdio with distinct callback identities", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "interactive stdio "));
  process.env.WORK_SYSTEM_LOCAL_DATA_DIR = dir;
  process.env.WORK_SYSTEM_CODEX_PATH = fileURLToPath(
    new URL("./fixtures/codex.mjs", import.meta.url),
  );
  process.env.WS_FIXTURE_INTERACTIVE = "1";
  const rt = new Runtime();
  t.after(async () => {
    rt.close();
    delete process.env.WORK_SYSTEM_LOCAL_DATA_DIR;
    delete process.env.WORK_SYSTEM_CODEX_PATH;
    delete process.env.WS_FIXTURE_INTERACTIVE;
    await rm(dir, { recursive: true, force: true });
  });
  await rt.parent({
    type: "bind",
    accountId: "owner",
    serverOrigin: "https://fixture.invalid",
  });
  const { threadId, runId } = await rt.command("local.agent.start", {
    channelId: "c",
    harness: "codex",
    connectionId: rt.agents.connection("codex"),
    prompt: "Fixture",
  });
  const read = () => rt.command("local.agent.read", { threadId });
  const detail = await until(async () => {
    const d = await read();
    return d.requests.some((r) => r.requestId === 109) && d;
  });
  // The local read keeps the verification title but never the challenge (04 5-8).
  assert(!JSON.stringify(detail.requests).includes("fixture-challenge"));
  assert.equal(
    detail.requests.find((r) => r.requestId === 109).params.title,
    "Confirm deployment",
  );
  const checkPending = async (state, approvals, inputs) => {
    const { run } = await rt.command("local.agent.getRun", {
      threadId,
      answerId: detail.runs[0].answerId,
    });
    assert.deepEqual(
      [run.state, run.pendingApprovals, run.pendingInputs],
      [state, approvals, inputs],
    );
  };
  await checkPending("waiting_approval", 4, 4);
  const respond = (requestId, result) =>
    rt.command("local.agent.respond", {
      threadId,
      runId,
      requestId,
      responseId: crypto.randomUUID(),
      result,
    });
  // A managed checkpoint offers only a one-time decision (04 5-3).
  const choices = (requestId) =>
    detail.requests.find((r) => r.requestId === requestId).choices;
  assert.deepEqual(choices(108), ["accept", "decline", "cancel"]);
  await assert.rejects(respond(108, { decision: "acceptForSession" }), {
    code: "invalid_response",
  });
  await respond(108, { decision: "accept" });
  // Device verification shows the request but never returns a proof (04 5-8).
  assert.deepEqual(choices(109), ["decline", "cancel"]);
  await assert.rejects(
    respond(109, { action: "accept", content: {}, _meta: null }),
    { code: "invalid_response" },
  );
  await respond(109, { action: "decline", content: null, _meta: null });
  await checkPending("waiting_approval", 3, 3);
  await assert.rejects(respond(106, { decision: "stop" }), {
    code: "request_expired",
  });
  await respond(101, { decision: "decline" });
  await respond("101", { decision: "cancel" });
  await checkPending("waiting_approval", 1, 3);
  await respond(102, { scope: "turn", permissions: {} });
  await checkPending("waiting_input", 0, 3);
  await respond(103, { answers: { q: { answers: ["secret-stdio"] } } });
  await assert.rejects(
    respond(104, { action: "accept", content: { n: "bad" }, _meta: null }),
    { code: "invalid_response" },
  );
  await checkPending("waiting_input", 0, 2);
  await respond(104, { action: "accept", content: { n: 2 }, _meta: null });
  await checkPending("running", 0, 1);
  await respond(107, { answers: { note: { answers: ["Continue"] } } });
  await until(async () => (await read()).runs[0].state === "completed");
  const { events } = await rt.command("local.agent.events", {
    runId,
    threadId,
  });
  await checkPending("completed", 0, 0);
  assert.equal(events.filter((e) => e.kind === "request").length, 10);
  assert.equal(events.filter((e) => e.kind === "response").length, 9);
  assert.equal(events.filter((e) => e.kind === "resolved").length, 1);
  assert(!JSON.stringify(events).includes("secret-stdio"));
  assert(!JSON.stringify(events).includes("fixture-challenge"));
  const verification = events.find(
    (e) => e.kind === "request" && e.nativeRequestId === 109,
  );
  assert.equal(verification.payload.params.title, "Confirm deployment");
  assert.equal((await read()).runs[0].answer, "Acknowledged");
});

test("an MCP session accepts a callback after its turn and expires the next one after restart", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "idle MCP "));
  process.env.WORK_SYSTEM_LOCAL_DATA_DIR = dir;
  process.env.WS_FIXTURE_IDLE_MCP = "1";
  process.env.WORK_SYSTEM_CODEX_PATH = fileURLToPath(
    new URL("./fixtures/codex.mjs", import.meta.url),
  );
  let rt = new Runtime();
  t.after(async () => {
    rt.close();
    delete process.env.WORK_SYSTEM_LOCAL_DATA_DIR;
    delete process.env.WS_FIXTURE_IDLE_MCP;
    delete process.env.WORK_SYSTEM_CODEX_PATH;
    await rm(dir, { recursive: true, force: true });
  });
  const owner = {
    type: "bind",
    accountId: "owner",
    serverOrigin: "https://fixture.invalid",
  };
  await rt.parent(owner);
  const { threadId, runId } = await rt.command("local.agent.start", {
    channelId: "fixture",
    harness: "codex",
    connectionId: rt.agents.connection("codex"),
    prompt: "Fixture",
  });
  const rows = async () =>
    (await rt.command("local.agent.sessionRequests", { threadId })).rows;
  const q = await until(async () =>
    (await rows()).find((r) => r.requestId === 91),
  );
  const read = () => rt.command("local.agent.read", { threadId });
  assert.equal((await read()).runs[0].state, "completed");
  assert(q.canRespond);
  const input = {
    threadId,
    sessionRef: q.sessionRef,
    requestId: q.requestId,
    responseId: crypto.randomUUID(),
    result: {
      action: "accept",
      content: { name: "example", password: "input-only" },
      _meta: null,
    },
  };
  await assert.rejects(
    rt.command("local.agent.respondSessionRequest", {
      ...input,
      sessionRef: crypto.randomUUID(),
    }),
    { code: "request_expired" },
  );
  await rt.command("local.agent.respondSessionRequest", input);
  await rt.command("local.agent.respondSessionRequest", input);
  const next = await until(async () =>
    (await rows()).find((r) => r.requestId === "next"),
  );
  assert.equal(next.display.origin, "https://example.invalid");
  assert.match(next.params.url, /code=hidden/);
  assert.deepEqual((await rows())[0].display.answers, { name: "example" });
  assert.equal((await read()).runs.length, 1);
  assert(
    !(await rt.command("local.agent.events", { runId, threadId })).events.some(
      (e) => e.kind === "request",
    ),
  );
  rt.close();
  rt = new Runtime();
  await rt.parent(owner);
  const saved = await rows();
  assert.equal(saved[1].state, "expired");
  assert(saved.every((r) => !r.canRespond));
  assert(!/input-only|hidden-metadata|code=hidden/.test(JSON.stringify(saved)));
});

test("a Plan question uses the selected turn mode and the original callback, then the same session returns to Default", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "plan question "));
  process.env.WORK_SYSTEM_LOCAL_DATA_DIR = dir;
  process.env.WORK_SYSTEM_CODEX_PATH = fileURLToPath(
    new URL("./fixtures/codex.mjs", import.meta.url),
  );
  process.env.WS_FIXTURE_PLAN = "plan";
  const rt = new Runtime();
  t.after(async () => {
    rt.close();
    delete process.env.WS_FIXTURE_PLAN;
    delete process.env.WORK_SYSTEM_CODEX_PATH;
    delete process.env.WORK_SYSTEM_LOCAL_DATA_DIR;
    await rm(dir, { recursive: true, force: true });
  });
  await rt.parent({
    type: "bind",
    accountId: "owner",
    serverOrigin: "https://fixture.invalid",
  });
  const { connectionId, planModeSupported, accountWindows } = await rt.command(
    "local.agent.inspect",
    { harness: "codex", includeLimits: true },
  );
  assert.deepEqual(
    accountWindows.map((w) => [w.window, w.usedPercent, w.resetsAt]),
    [
      ["primary", 10, undefined],
      ["secondary", 91, 1890000000],
    ],
  );
  assert.equal(planModeSupported, true);
  const input = {
    connectionId,
    channelId: "fixture",
    harness: "codex",
    model: "fixture-model",
    prompt: "Pick a tree",
    planMode: true,
    effort: "high",
  };
  const { threadId, runId } = await rt.command("local.agent.start", input);
  const read = () => rt.command("local.agent.read", { threadId });
  const waiting = await until(async () => {
    const view = await read();
    return view.runs[0].state === "waiting_input" && view;
  });
  assert.equal(waiting.requests[0].requestId, 0);
  assert.equal(waiting.runs[0].planMode, true);
  await rt.command("local.agent.respond", {
    threadId,
    runId,
    requestId: 0,
    responseId: crypto.randomUUID(),
    result: { answers: { choice: { answers: ["Maple"] } } },
  });
  const waited = await until(async () => {
    const view = await read();
    return view.runs[0].state === "completed" && view;
  });
  assert.equal(waited.runs.length, 1);
  assert.equal(waited.runs[0].answer, "Maple");
  process.env.WS_FIXTURE_PLAN = "default";
  await rt.command("local.agent.reply", {
    threadId,
    planMode: false,
    effort: null,
    prompt: "Continue",
  });
  const done = await until(async () => {
    const view = await read();
    return view.runs[1]?.state === "completed" && view;
  });
  assert.equal(done.thread.sessionId, waited.thread.sessionId);
  assert.deepEqual(
    done.runs.map((r) => r.planMode),
    [true, false],
  );
  process.env.WS_FIXTURE_PLAN = "unsupported";
  assert.equal(
    (await rt.command("local.agent.inspect", { harness: "codex" }))
      .planModeSupported,
    false,
  );
  await rt.command("local.agent.reply", {
    threadId,
    planMode: true,
    prompt: "Plan",
  });
  const failed = await until(async () => {
    const view = await read();
    return view.runs[2]?.state === "failed" && view.runs[2];
  });
  assert.match(failed.error, /mode or model is unavailable/);
});

test("each prompt keeps its model, effort and admitted permission settings", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "private settings "));
  process.env.WORK_SYSTEM_LOCAL_DATA_DIR = dir;
  process.env.WORK_SYSTEM_CODEX_PATH = fileURLToPath(
    new URL("./fixtures/codex.mjs", import.meta.url),
  );
  process.env.WS_FIXTURE_SETTINGS = "supported";
  const rt = new Runtime();
  t.after(async () => {
    rt.close();
    delete process.env.WORK_SYSTEM_LOCAL_DATA_DIR;
    delete process.env.WORK_SYSTEM_CODEX_PATH;
    delete process.env.WS_FIXTURE_SETTINGS;
    await rm(dir, { recursive: true, force: true });
  });
  await rt.parent({
    type: "bind",
    accountId: "owner",
    serverOrigin: "https://fixture.invalid",
  });
  const result = await rt.command("local.agent.start", {
    channelId: "settings",
    harness: "codex",
    connectionId: rt.agents.connection("codex"),
    model: "personal-1",
    effort: "medium",
    prompt: "First",
  });
  const { threadId } = result,
    read = () => rt.command("local.agent.read", { threadId });
  const ended = (id) =>
    until(async () => {
      const run = (await read()).runs.find((r) => r.id === id);
      return run?.endedAt && run;
    });
  const first = await ended(result.runId);
  assert.deepEqual(JSON.parse(first.answer), {
    model: "personal-1",
    effort: "medium",
    sandbox: "workspaceWrite",
    full: false,
  });
  const reply = (params) =>
    rt.command("local.agent.reply", { threadId, prompt: "Next", ...params });
  // Changing models starts an independent session with the prior messages.
  process.env.WS_FIXTURE_EXPECT_REPLY = first.answer;
  t.after(() => {
    delete process.env.WS_FIXTURE_EXPECT_REPLY;
  });
  const sent = await reply({
    model: "personal-2",
    effort: "high",
    permissionMode: "full-access",
  });
  // The composer reads the thread's settings right after sending (04 4-7).
  const reread = await rt.command("local.agent.promptSettings", { threadId });
  assert.equal(reread.permissionMode, "full-access");
  assert.equal(reread.model, "personal-2");
  const second = await ended(sent.runId);
  assert.deepEqual(JSON.parse(second.answer), {
    model: "personal-2",
    effort: "high",
    sandbox: "dangerFullAccess",
    full: true,
  });
  const third = await ended((await reply({ permissionMode: "ask" })).runId);
  assert.deepEqual(JSON.parse(third.answer), {
    model: "personal-2",
    effort: "high",
    sandbox: "workspaceWrite",
    full: false,
  });
  process.env.WS_FIXTURE_SETTINGS = "restricted";
  const rejected = await ended(
    (await reply({ permissionMode: "full-access" })).runId,
  );
  assert.equal(rejected.error, "Full access is unavailable on this device.");
  assert.equal(rejected.answer, "");
  const final = await read();
  assert.equal(final.thread.settings.permissionMode, "ask");
  assert.deepEqual(
    final.runs.slice(0, 3).map((r) => r.settings.model),
    ["personal-1", "personal-2", "personal-2"],
  );
  await assert.rejects(reply({ connectionId: "other-owner" }), {
    code: "invalid_connection",
  });
});

test("a .510 bind keeps its original payload across upgrade, including a lost acknowledgment", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "legacy bind "));
  const store = new PrivateStore(dir);
  t.after(async () => {
    store.db.close();
    await rm(dir, { recursive: true, force: true });
  });
  const thread = {
    id: crypto.randomUUID(),
    channelId: "room",
    parentThreadId: null,
    projectId: null,
    cwd: dir,
    sessionId: null,
    harness: "codex",
    connectionId: "original",
    model: "fixture",
    body: "fixture",
    createdAt: new Date().toISOString(),
  };
  const settings = {
    harness: "codex",
    model: "fixture",
    effort: "high",
    permissionMode: "ask",
    planMode: false,
  };
  store.saveThread(thread, false);
  const run = store.newRun(thread, "original", false, settings);
  // .510 stored Run.settings but did not send it at bind. The server may have
  // committed a bind with null settings before the device lost its response.
  store.db
    .prepare(
      "UPDATE runs SET data=json_remove(data,'$.settingsRevision') WHERE id=?",
    )
    .run(run.id);
  const observed = [];
  const bind = () =>
    store.delivery.bind(
      run.answerId,
      async (_name, input) => {
        observed.push(input);
        return {
          runId: run.id,
          updateSeq: 0,
          lastSeq: 0,
          cursor: 0,
          state: "running",
        };
      },
      () => false,
    );
  await bind();
  assert.equal(observed.length, 1);
  assert.equal(observed[0].settings, undefined);
  assert.equal(observed[0].settingsRevision, undefined);
  await bind();
  assert.equal(observed.length, 1);
  assert.equal(store.delivery.choiceRevision(thread.id), 0);
});

test("two replies sent together on one thread start a single run", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "concurrent replies "));
  process.env.WORK_SYSTEM_LOCAL_DATA_DIR = dir;
  process.env.WORK_SYSTEM_CODEX_PATH = fileURLToPath(
    new URL("./fixtures/codex.mjs", import.meta.url),
  );
  process.env.WS_FIXTURE_SETTINGS = "supported";
  const rt = new Runtime();
  t.after(async () => {
    rt.close();
    delete process.env.WORK_SYSTEM_LOCAL_DATA_DIR;
    delete process.env.WORK_SYSTEM_CODEX_PATH;
    delete process.env.WS_FIXTURE_SETTINGS;
    await rm(dir, { recursive: true, force: true });
  });
  await rt.parent({
    type: "bind",
    accountId: "owner",
    serverOrigin: "https://fixture.invalid",
  });
  const { threadId, runId } = await rt.command("local.agent.start", {
    channelId: "concurrent",
    harness: "codex",
    connectionId: rt.agents.connection("codex"),
    prompt: "First",
  });
  const read = () => rt.command("local.agent.read", { threadId });
  await until(
    async () => (await read()).runs.find((r) => r.id === runId)?.endedAt,
  );
  const results = await Promise.allSettled(
    ["One", "Two"].map((prompt) =>
      rt.command("local.agent.reply", { threadId, prompt }),
    ),
  );
  // Each reply awaits file and harness checks before the run starts, so
  // either one can reach the start first. Only one of them starts a run.
  const accepted = results.filter((r) => r.status === "fulfilled");
  const refused = results.filter((r) => r.status === "rejected");
  assert.equal(accepted.length, 1);
  assert.equal(refused.length, 1);
  assert.equal(refused[0].reason.code, "turn_running");
  const { runs } = await read();
  assert.equal(runs.length, 2);
  assert.equal(runs[1].id, accepted[0].value.runId);
});
