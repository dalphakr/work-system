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
import { agentRunCommands } from "@work-system/protocol/agent-runs";
import { conversationCommands } from "@work-system/protocol/conversations";
import { agentInstructions } from "../src/agent-instructions.ts";
import { Runtime } from "../src/runtime.ts";
import { conversationSnapshot } from "./fixtures/conversation-snapshot.mjs";

async function until(check) {
  for (let i = 0; i < 200; i++) {
    if (await check()) return;
    await wait(25);
  }
  assert.fail("Timed out waiting for the fixture");
}

test("an installed plugin submits once from the member's original private session", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "original plugin prompt "));
  const trace = join(dir, "stdio.jsonl");
  const env = {
    WORK_SYSTEM_LOCAL_DATA_DIR: dir,
    WORK_SYSTEM_CODEX_PATH: fileURLToPath(
      new URL("./fixtures/codex.mjs", import.meta.url),
    ),
    WS_FIXTURE_SETTINGS: "supported",
    WS_FIXTURE_PLAN: "supported",
    WS_FIXTURE_TURN_TRACE: trace,
  };
  const previous = Object.fromEntries(
    Object.keys(env).map((k) => [k, process.env[k]]),
  );
  Object.assign(process.env, env);
  const member = randomUUID(),
    workspace = randomUUID(),
    channelId = randomUUID();
  const calls = [],
    changes = [],
    binds = [],
    reservations = new Map();
  const proof = {
    sequence: 1,
    asOf: new Date().toISOString(),
    receipt: "plugin_fixture",
    accessId: randomUUID(),
  };
  let dropReserve = false,
    dropUpload = true,
    dropBind = true,
    duringReserve;
  const server = createServer(async (req, res) => {
    const cmd = req.url.split("/").at(-1);
    let data = "";
    for await (const chunk of req) data += chunk;
    const p = data ? JSON.parse(data) : {};
    assert.equal(req.headers.cookie, "session=fixture");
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
      assert.equal(p.channelId, channelId);
      const completed = new Set(
        rt.agents.store
          .runs(threadId)
          .filter((r) => r.state === "completed")
          .map((r) => r.answerId),
      );
      for (const id of p.replayAnswerIds ?? []) assert.ok(completed.has(id));
      return send({
        context: "",
        asOf: proof.asOf,
        cursor: proof,
        unavailableAnswerIds: [],
        composition: {
          mode: p.cursor && !p.requireFull ? "delta" : "full",
          sensitive: true,
          characters: 0,
          eventCount: 0,
          threadIds: [],
          omitted: [],
          coveredUntil: null,
        },
      });
    }
    if (cmd === "agentRun.checkPreparedContext") {
      const check = agentRunCommands.checkPreparedContext.input.parse({
        channelId: p.channelId,
        cursor: p.cursor,
      });
      assert.deepEqual(check, { channelId, cursor: proof });
      return send({ allowed: true });
    }
    if (cmd === "plugin.reserveThreadPrompt") {
      calls.push(p);
      if (p.viewId !== "fixture-installed-view")
        return send(
          { error: { code: "forbidden", message: "View unavailable" } },
          403,
        );
      if (!reservations.has(p.requestId))
        reservations.set(p.requestId, randomUUID());
      const id = reservations.get(p.requestId);
      if (duringReserve) duringReserve();
      if (dropReserve) {
        dropReserve = false;
        return res.destroy();
      }
      return send({ requestId: p.requestId, promptId: id });
    }
    if (cmd === "thread.syncPrivate") {
      changes.push(conversationCommands.syncPrivate.input.parse(p));
      if (p.pluginMessageRequestId && dropUpload) return res.destroy();
      return send({ id: p.id, revision: p.revision });
    }
    if (cmd.startsWith("aiThread."))
      return send({ ...p, ended: cmd.endsWith("endSession") });
    if (cmd === "agentRun.bind") {
      binds.push(agentRunCommands.bind.input.parse(p));
      if (p.pluginMessageRequestId && dropBind) return res.destroy();
    }
    if (cmd.startsWith("agentRun."))
      return send({
        runId: p.runId,
        updateSeq: p.updateSeq ?? 0,
        lastSeq: 0,
        cursor: 0,
        state: p.state ?? "running",
      });
    return send(
      {
        error: {
          code: "unknown_command",
          message: "Fixture command not implemented",
        },
      },
      404,
    );
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const scope = {
    type: "bind",
    serverOrigin: `http://127.0.0.1:${server.address().port}`,
    accountId: member,
    workspaceId: workspace,
    sessionCookie: "session=fixture",
  };
  let rt = new Runtime();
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
  await rt.parent(scope);
  const identity = { expectedMemberId: member, expectedWorkspaceId: workspace };
  const agent = {
    harness: "codex",
    model: "fixture-model",
    connectionId: rt.agents.connection("codex"),
  };
  await rt.command("local.agent.registrations.add", {
    ...identity,
    agent: {
      ...agent,
      alias: "Personal",
      prefix: "@",
      efforts: ["high"],
      actionApprovals: { issues_prs: "never" },
    },
  });
  const { threadId } = await rt.command("local.agent.start", {
    channelId,
    projectId: null,
    ...agent,
    prompt: "Original user request",
  });
  const runs = () => rt.agents.store.runs(threadId);
  await until(
    () => runs()[0].state === "completed" && !rt.agents.active.has(threadId),
  );
  const message = { viewId: "fixture-installed-view", requestId: randomUUID() };
  const input = {
    ...identity,
    ...agent,
    threadId,
    channelId,
    projectId: null,
    prompt: "  Check this account  ",
    pluginMessage: message,
  };
  const reply = (overrides = {}) =>
    rt.command("local.agent.reply", { ...input, ...overrides });
  for (const [overrides, code] of [
    [{ expectedMemberId: randomUUID() }, "wrong_account"],
    [{ expectedWorkspaceId: randomUUID() }, "wrong_account"],
    [{ channelId: randomUUID() }, "not_found"],
    [{ projectId: randomUUID() }, "not_found"],
    [{ threadId: randomUUID() }, "not_found"],
    [{ parentThreadId: randomUUID() }, "wrong_location"],
    [{ model: "not registered" }, "not_registered"],
  ])
    await assert.rejects(reply(overrides), { code });
  await assert.rejects(
    rt.command("local.agent.start", { ...input, remoteThreadId: threadId }),
    { code: "wrong_location" },
  );
  const original = rt.agents.store.thread(threadId);
  rt.agents.store.saveThread({ ...original, imported: true }, false);
  await assert.rejects(reply(), { code: "not_found" });
  rt.agents.store.saveThread(original, false);
  assert.equal(calls.length, 0);

  await assert.rejects(
    reply({ pluginMessage: { viewId: "closed", requestId: randomUUID() } }),
    { code: "forbidden" },
  );
  duringReserve = () =>
    rt.agents.store.saveThread({ ...original, imported: true }, false);
  await assert.rejects(
    reply({ pluginMessage: { ...message, requestId: randomUUID() } }),
    { code: "not_found" },
  );
  duringReserve = undefined;
  rt.agents.store.saveThread(original, false);
  assert.equal(runs().length, 1);

  dropReserve = true;
  const accepted = await reply({ parentThreadId: threadId });
  assert.deepEqual(await reply(), accepted);
  await assert.rejects(reply({ prompt: "changed body" }), { code: "conflict" });
  const posted = () =>
    changes.filter((p) => p.pluginMessageRequestId === message.requestId);
  await until(() => runs().at(-1).state === "completed" && posted().length);
  const run = runs().at(-1);
  assert.equal(run.id, accepted.runId);
  assert.equal(run.promptId, reservations.get(message.requestId));
  assert.equal(run.prompt, input.prompt);
  assert.equal(run.createdAt, posted()[0].createdAt);
  assert.deepEqual(posted()[0].pluginMessageTurn, {
    runId: run.id,
    answerId: run.answerId,
  });
  const bound = () => binds.filter((b) => b.runId === run.id);
  assert.deepEqual(
    calls.filter((p) => p.requestId === message.requestId),
    Array(2).fill({
      viewId: message.viewId,
      requestId: message.requestId,
      threadId,
      parentThreadId: threadId,
      body: input.prompt,
    }),
  );
  assert.deepEqual(
    [
      posted()[0].id,
      posted()[0].body,
      posted()[0].kind,
      posted()[0].aiThreadId,
      posted()[0].parentThreadId,
    ],
    [run.promptId, input.prompt, "prompt", threadId, threadId],
  );

  await rt.shutdown();
  dropUpload = false;
  rt = new Runtime();
  await rt.parent(scope);
  assert.deepEqual(await reply(), accepted);
  await until(
    () =>
      posted().length >= 2 &&
      rt.agents.store.parentSyncState(run.promptId) === "synced",
  );
  await until(() => bound().length > 0);
  assert.equal(bound()[0].pluginMessageRequestId, message.requestId);
  assert.equal(bound()[0].answerId, run.answerId);
  await rt.shutdown();
  dropBind = false;
  rt = new Runtime();
  await rt.parent(scope);
  await until(
    () =>
      bound().length >= 2 &&
      rt.agents.store.parentSyncState(run.answerId) === "synced",
  );
  assert.deepEqual(bound().at(-1), bound()[0]);
  assert.deepEqual(posted().at(-1), posted()[0]);
  assert.equal(runs().length, 2);
  assert.deepEqual(
    changes.filter((p) => p.pluginMessageRequestId).map((p) => p.id),
    Array(posted().length).fill(run.promptId),
  );
  assert.ok(!JSON.stringify(changes).includes(message.viewId));
  const clean = { ...message, requestId: randomUUID() };
  await reply({ pluginMessage: clean });
  await assert.rejects(
    reply({ pluginMessage: { ...message, requestId: randomUUID() } }),
    { code: "turn_running" },
  );
  await until(
    () =>
      runs().at(-1).state === "completed" && !rt.agents.active.has(threadId),
  );
  assert.equal(calls.filter((p) => p.requestId === clean.requestId).length, 1);
  const next = { ...message, requestId: randomUUID() };
  const [one, two] = await Promise.all([
    reply({ pluginMessage: next }),
    reply({ pluginMessage: next }),
  ]);
  assert.deepEqual(one, two);
  await until(() => runs().at(-1).state === "completed");
  assert.equal(runs().length, 4);
  await until(
    () => rt.agents.store.parentSyncState(runs().at(-1).answerId) === "synced",
  );
  for (const [i, turn] of runs().entries()) {
    const expectedRequest = [
      undefined,
      message.requestId,
      clean.requestId,
      next.requestId,
    ][i];
    const prompts = changes.filter((p) => p.id === turn.promptId);
    const registered = binds.filter((b) => b.runId === turn.id);
    assert.ok(prompts.length && registered.length);
    // Every run registers the Agent's action settings with its settings.
    assert.deepEqual(registered[0].settings?.actionApprovals, {
      issues_prs: "never",
    });
    for (const p of prompts) {
      assert.equal(p.pluginMessageRequestId, expectedRequest);
      assert.deepEqual(
        p.pluginMessageTurn,
        expectedRequest
          ? { runId: turn.id, answerId: turn.answerId }
          : undefined,
      );
    }
    for (const b of registered) {
      assert.equal(b.pluginMessageRequestId, expectedRequest);
      assert.equal(b.answerId, turn.answerId);
    }
  }
  const native = (await readFile(trace, "utf8"))
    .trim()
    .split("\n")
    .map((s) => JSON.parse(s));
  assert.deepEqual(
    native.map((e) => e.method),
    [
      "thread/start",
      "turn/start",
      "thread/resume",
      "turn/start",
      "thread/resume",
      "turn/start",
      "thread/resume",
      "turn/start",
    ],
  );
  // The run context names the group the Agent's settings turned off.
  for (const opened of native.filter((e) => e.method !== "turn/start"))
    assert.equal(
      opened.developerInstructions,
      agentInstructions(
        { permissionMode: "ask", actionApprovals: { issues_prs: "never" } },
        false,
        opened.method === "thread/start" ? threadId : undefined,
      ),
    );
  const submitted = native.filter((e) => e.method === "turn/start").slice(1);
  for (const turn of submitted) {
    assert.equal(turn.threadId, "fixture-session");
    const text = turn.input.find((item) => item.type === "text").text;
    // The first assembled turn and the first after restart need the paths.
    // The last turn resumes the same verified session with no changes.
    if (turn === submitted.at(-1)) assert.equal(text, input.prompt);
    else {
      assert.ok(text.includes(original.cwd));
      assert.ok(text.includes(rt.agents.cache.dir));
      assert.ok(text.endsWith(`\n\n${input.prompt}`));
    }
  }
});

test("the original session orders an acknowledged reserved prompt before its answer at the same instant", async () => {
  const { mergeAgentReplies, projectAgentThread } = await import(
    "../../web/src/features/local/thread-projection.ts"
  );
  const createdAt = "2026-11-28T10:21:11.492Z";
  const ownerId = randomUUID();
  const thread = {
    id: randomUUID(),
    channelId: randomUUID(),
    harness: "codex",
    body: "Root",
    createdAt,
    parentThreadId: null,
  };
  // The installed Thread fixture reserved a v4 prompt and generated the answer on the device.
  const run = {
    id: "01a221ac-53c4-7000-b290-48d7dea87eac",
    threadId: thread.id,
    promptId: "03f04a99-9782-4b15-828d-10b83c61bd69",
    answerId: "01a221ac-53c4-7001-bd6b-45ef88f3bbf3",
    createdAt,
    prompt: "Fixture follow-up",
    answer: "Fixture answer",
    state: "completed",
  };
  const detail = {
    ownerId,
    thread,
    runs: [run],
    pendingReplyIds: [],
    history: [],
  };
  const projected = projectAgentThread({ member: { id: ownerId } }, detail);
  const pair = projected.replyPairs;
  const prompt = {
    ...projected.replies.find((row) => row.id === run.promptId),
    viaPlugin: "CRM",
    createdAt: "2026-11-28 19:21:11.492+09",
  };
  const answer = {
    ...projected.replies.find((row) => row.id === run.answerId),
    createdAt: prompt.createdAt,
  };
  const other = { ...answer, id: randomUUID(), agentPostKind: null };
  assert.deepEqual(
    projected.replies.map((row) => row.id),
    [prompt.id, answer.id],
  );
  const before = [answer, other, prompt];
  const order = (rows) => mergeAgentReplies(rows, [], pair);
  const actual = order(before);
  assert.deepEqual(actual, [prompt, answer, other]);
  assert.equal(actual[0], prompt);
  assert.equal(actual[1], answer);
  assert.deepEqual(order([prompt, other, answer]), [prompt, other, answer]);
  assert.deepEqual(order([answer]), [answer]);
  assert.deepEqual(mergeAgentReplies(before, [], []), before);
  for (const change of [
    { authorId: randomUUID() },
    { parentThreadId: randomUUID() },
    { isPrivate: false },
    { deletedAt: createdAt },
  ]) {
    const different = [answer, other, { ...prompt, ...change }];
    assert.deepEqual(order(different), different);
  }
});
