import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { setTimeout as wait } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { Runtime } from "../src/runtime.ts";
import { conversationSnapshot } from "./fixtures/conversation-snapshot.mjs";

async function until(check) {
  for (let i = 0; i < 200; i++) {
    if (await check()) return;
    await wait(25);
  }
  assert.fail("Timed out waiting for the fixture");
}

// 04 8-8: a later run in the same session gets only what changed since the
// context the session last received, also when the reply reaches the device
// without assembled context (the web's prompt to the existing thread, or a
// plugin's message).
test("a reply without assembled context receives the session's updates once", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "context updates "));
  const trace = join(dir, "stdio.jsonl");
  const env = {
    WORK_SYSTEM_LOCAL_DATA_DIR: dir,
    WORK_SYSTEM_CODEX_PATH: fileURLToPath(
      new URL("./fixtures/codex.mjs", import.meta.url),
    ),
    WS_FIXTURE_SETTINGS: "supported",
    WS_FIXTURE_TURN_TRACE: trace,
  };
  const previous = Object.fromEntries(
    Object.keys(env).map((k) => [k, process.env[k]]),
  );
  Object.assign(process.env, env);
  const member = randomUUID(),
    workspace = randomUUID(),
    channelId = randomUUID();
  const assembles = [];
  let failAssemble = false;
  const server = createServer(async (req, res) => {
    const cmd = req.url.split("/").at(-1);
    let data = "";
    for await (const chunk of req) data += chunk;
    const p = data ? JSON.parse(data) : {};
    const send = (x, status = 200) =>
      res
        .writeHead(status, { "Content-Type": "application/json" })
        .end(JSON.stringify(x));
    if (cmd === "me.get")
      return send({ member: { id: member }, workspace: { id: workspace } });
    if (cmd === "thread.listAgentRoots" || cmd === "thread.listInChannel")
      return send({ threads: [], nextBefore: null });
    if (cmd === "thread.get" || cmd === "cache.exportChannel")
      return send(
        conversationSnapshot(rt.agents.store, cmd, p, member, channelId),
      );
    if (cmd === "context.assemble") {
      assembles.push(p);
      if (failAssemble)
        return send({ error: { code: "internal", message: "Down" } }, 500);
      const sequence = (p.cursor?.sequence ?? 4) + 1;
      return send({
        context: `<work_system_updates>update ${sequence}</work_system_updates>`,
        asOf: new Date().toISOString(),
        cursor: { sequence, asOf: new Date().toISOString() },
        ...(p.replayAnswerIds && { unavailableAnswerIds: [] }),
        composition: {
          characters: 1,
          coveredUntil: null,
          eventCount: 1,
          threadIds: [],
          omitted: [],
        },
      });
    }
    if (cmd === "thread.syncPrivate")
      return send({ id: p.id, revision: p.revision });
    if (cmd.startsWith("aiThread."))
      return send({ ...p, ended: cmd.endsWith("endSession") });
    if (cmd.startsWith("agentRun."))
      return send({
        runId: p.runId,
        updateSeq: p.updateSeq ?? 0,
        lastSeq: 0,
        cursor: 0,
        state: p.state ?? "running",
      });
    return send(
      { error: { code: "unknown_command", message: "Not in fixture" } },
      404,
    );
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const rt = new Runtime();
  t.after(async () => {
    await rt.shutdown();
    server.closeAllConnections();
    await new Promise((done) => server.close(done));
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    await rm(dir, { recursive: true, force: true });
  });
  await rt.parent({
    type: "bind",
    serverOrigin: `http://127.0.0.1:${server.address().port}`,
    accountId: member,
    workspaceId: workspace,
    sessionCookie: "session=fixture",
  });
  const agent = {
    harness: "codex",
    model: "fixture-model",
    connectionId: rt.agents.connection("codex"),
  };
  const { threadId } = await rt.command("local.agent.start", {
    channelId,
    projectId: null,
    ...agent,
    prompt: "First request",
    context: "<work_system_context>initial</work_system_context>",
    contextCursor: { sequence: 5, asOf: new Date().toISOString() },
  });
  const runs = () => rt.agents.store.runs(threadId);
  const settled = (count) =>
    until(
      () =>
        runs().length === count &&
        runs().at(-1).state === "completed" &&
        rt.agents.store.delivery.finished(runs().at(-1).id) &&
        !rt.agents.active.has(threadId),
    );
  await settled(1);
  assert.equal(assembles.length, 1);
  assert.equal(assembles[0].cursor, undefined);
  const turns = async () =>
    (await readFile(trace, "utf8"))
      .trim()
      .split("\n")
      .map((s) => JSON.parse(s))
      .filter((e) => e.method === "turn/start")
      .map((e) => JSON.stringify(e.input));

  // The web sends a follow-up to the existing thread with no context.
  await rt.command("local.agent.start", {
    channelId,
    projectId: null,
    ...agent,
    prompt: "Second request",
    remoteThreadId: threadId,
  });
  await settled(2);
  assert.deepEqual(assembles.at(-1), {
    channelId,
    cursor: { sequence: 5, asOf: assembles.at(-1).cursor.asOf },
    excludeThreadIds: [threadId],
    replayAnswerIds: [runs()[0].answerId],
  });
  assert.match((await turns()).at(-1), /update 6/);

  // The next reply starts from the cursor the previous updates returned.
  await rt.command("local.agent.reply", {
    threadId,
    prompt: "Third request",
  });
  await settled(3);
  assert.equal(assembles.at(-1).cursor.sequence, 6);
  assert.match((await turns()).at(-1), /update 7/);
  assert.doesNotMatch((await turns()).at(-1), /update 6/);

  // A web delta does not authorize earlier synchronized tool results.
  await rt.command("local.agent.reply", {
    threadId,
    prompt: "Fourth request",
    context: "<work_system_updates>from the web</work_system_updates>",
  });
  await settled(4);
  assert.equal(assembles.length, 4);
  assert.match((await turns()).at(-1), /update 8/);
  assert.doesNotMatch((await turns()).at(-1), /from the web/);
  assert.deepEqual(
    new Set(assembles.at(-1).replayAnswerIds),
    new Set(
      runs()
        .slice(0, 3)
        .map((r) => r.answerId),
    ),
  );

  // An outage cannot authorize a native session with synchronized answers.
  failAssemble = true;
  await rt.command("local.agent.reply", { threadId, prompt: "Fifth request" });
  await until(() => runs().length === 5 && runs().at(-1).state === "failed");
  assert.equal(assembles.length, 5);
  assert.equal((await turns()).length, 4);
  assert.equal(rt.agents.store.retries.contextCursor(threadId).sequence, 8);
});

// The old device supplied the root and answer. The new Runtime owns a fresh
// database, session cache and harness. No local cursor or session was copied.
test("an imported conversation receives the baseline once, then only new discussion and channel summaries", async (t) => {
  const { ConversationCache } = await import("../src/conversation-cache.ts");
  const dir = await mkdtemp(join(tmpdir(), "imported-context-"));
  const trace = join(dir, "trace.jsonl");
  const env = {
    WORK_SYSTEM_LOCAL_DATA_DIR: dir,
    WORK_SYSTEM_CODEX_PATH: fileURLToPath(
      new URL("./fixtures/codex.mjs", import.meta.url),
    ),
    WS_FIXTURE_SETTINGS: "supported",
    WS_FIXTURE_TURN_TRACE: trace,
  };
  const saved = Object.fromEntries(
    [...Object.keys(env), "WS_FIXTURE_EXPECT_REPLY"].map((k) => [
      k,
      process.env[k],
    ]),
  );
  let rt;
  t.after(async () => {
    await rt?.shutdown();
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    await rm(dir, { recursive: true, force: true });
  });
  Object.assign(process.env, env);
  const owner = randomUUID(),
    workspace = randomUUID(),
    channelId = randomUUID();
  const bind = {
    type: "bind",
    accountId: owner,
    workspaceId: workspace,
    serverOrigin: "https://workspace.invalid",
  };
  process.env.WORK_SYSTEM_LOCAL_DATA_DIR = join(dir, "source");
  const first = new Runtime();
  let threadId, previous;
  try {
    process.env.WS_FIXTURE_TURN_TRACE = join(dir, "first.jsonl");
    await first.parent(bind);
    ({ threadId } = await first.command("local.agent.start", {
      channelId,
      projectId: null,
      connectionId: first.agents.connection("codex"),
      harness: "codex",
      model: "fixture-model",
      prompt: "Earlier question",
      context: "First device context",
      contextCursor: { sequence: 4, asOf: new Date().toISOString() },
    }));
    await until(() => !first.agents.active.has(threadId));
    previous = first.agents.store.runs(threadId).at(-1);
    assert.equal(previous.state, "completed");
    assert.ok(previous.answer);
    assert.equal(
      first.agents.store.retries.contextCursor(threadId).sequence,
      4,
    );
  } finally {
    await first.shutdown();
  }
  process.env.WORK_SYSTEM_LOCAL_DATA_DIR = join(dir, "destination");
  process.env.WS_FIXTURE_TURN_TRACE = trace;
  process.env.WS_FIXTURE_EXPECT_REPLY = previous.answer;
  rt = new Runtime();
  await rt.parent(bind);
  assert.equal(rt.agents.store.retries.contextCursor(threadId), undefined);
  const root = {
    id: threadId,
    channelId,
    projectId: null,
    parentThreadId: null,
    authorId: owner,
    authorAgent: null,
    body: previous.prompt,
    createdAt: "2026-01-01",
    isPrivate: true,
    deletedAt: null,
    replyCount: 1,
  };
  const reply = {
    ...root,
    id: previous.answerId,
    parentThreadId: threadId,
    authorAgent: "codex",
    body: previous.answer,
    createdAt: "2026-01-02",
    replyCount: 0,
  };
  const requests = [];
  let gate;
  let offline = false;
  const asOf = new Date().toISOString();
  const cache = new ConversationCache(
    rt.projects.dir,
    owner,
    async (name, input) => {
      if (name === "me.get") return { member: { id: owner } };
      if (name === "thread.listAgentRoots") return { threads: [root] };
      if (name === "thread.get") return { thread: root };
      if (name === "thread.listReplies")
        return { threads: [reply], nextBefore: null };
      if (name === "thread.listInChannel")
        return { threads: [], nextBefore: null };
      if (name !== "context.assemble") throw Error(name);
      requests.push(input);
      if (offline) throw Error("Temporarily offline");
      const sequence = 10 + requests.length;
      if (gate) await gate;
      const context = !input.cursor
        ? '<work_system_context version="1">Baseline summary</work_system_context>'
        : input.cursor.sequence === 11
          ? "<work_system_updates>New colleague reply and updated channel summary</work_system_updates>"
          : "";
      return {
        context,
        asOf,
        cursor: { sequence, asOf },
        composition: {
          characters: context.length,
          coveredUntil: null,
          eventCount: 0,
          threadIds: [],
          omitted: [],
        },
      };
    },
  );
  rt.agents.attachCache(cache);
  const send = (prompt) =>
    rt.command("local.agent.start", {
      channelId,
      projectId: null,
      remoteThreadId: threadId,
      harness: "codex",
      connectionId: rt.agents.connection("codex"),
      model: "fixture-model",
      prompt,
    });
  const last = () => rt.agents.store.runs(threadId).at(-1);
  const done = async () => {
    await until(() => !rt.agents.active.has(threadId));
    assert.equal(last().state, "completed", last().error);
  };
  const cursor = () =>
    rt.agents.store.retries.contextCursor(threadId)?.sequence;
  await send("Resume here");
  await done();
  assert.equal(requests.length, 1);
  assert.equal(requests[0].cursor, undefined);
  assert.deepEqual(
    new Set(requests[0].excludeThreadIds),
    new Set([threadId, reply.id]),
  );
  assert.equal(cursor(), 11);
  let release;
  gate = new Promise((resolve) => {
    release = resolve;
  });
  await send("Send the changes");
  await until(() => requests.length === 2);
  const interrupted = last();
  await rt.command("local.agent.stop", { threadId, runId: interrupted.id });
  gate = undefined;

  assert.equal(last().state, "interrupted");
  assert.equal(cursor(), 11);
  const retry = {
    threadId,
    runId: interrupted.id,
    answerId: interrupted.answerId,
    requestId: randomUUID(),
    expectedMemberId: owner,
    expectedWorkspaceId: workspace,
  };
  const replay = await rt.command("local.agent.retry", retry);
  await done();
  // The cancelled request returns after its retry. It cannot move the
  // cursor backwards or overwrite the retried input.
  release();
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(await rt.command("local.agent.retry", retry), replay);
  assert.equal(cursor(), 13);
  await send("Anything else?");
  await done();
  assert.deepEqual(
    requests.map((x) => x.cursor?.sequence),
    [undefined, 11, 11, 13],
  );
  assert.equal(cursor(), 14);
  offline = true;
  await send("Check without the server");
  await done();
  assert.equal(cursor(), 14);
  offline = false;
  await send("Check after reconnect");
  await done();
  assert.equal(cursor(), 16);
  assert.deepEqual(
    requests.slice(-2).map((x) => x.cursor.sequence),
    [14, 14],
  );
  const messages = (await readFile(trace, "utf8"))
    .trim()
    .split("\n")
    .map((s) => JSON.parse(s));
  const inject = messages.filter((m) => m.method === "thread/inject_items");
  assert.equal(inject.length, 1);
  assert.match(JSON.stringify(inject), /Earlier question/);
  assert.equal(
    inject[0].items.find((m) => m.role === "assistant").content[0].text,
    previous.answer,
  );
  const turns = messages
    .filter((m) => m.method === "turn/start")
    .map((m) => JSON.stringify(m.input));
  assert.equal(turns.length, 5);
  assert.doesNotMatch(turns.join(" "), /Earlier question|First device context/);
  assert.ok(
    !turns.join(" ").includes(JSON.stringify(previous.answer).slice(1, -1)),
  );
  assert.match(turns[0], /Baseline summary/);
  assert.match(turns[1], /New colleague reply and updated channel summary/);
  assert.doesNotMatch(turns[1], /Baseline summary/);
  assert.doesNotMatch(
    turns.slice(2).join(" "),
    /work_system_updates|updated channel summary|New colleague reply|Baseline summary/,
  );
});
