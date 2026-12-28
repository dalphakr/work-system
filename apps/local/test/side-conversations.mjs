import assert from "node:assert/strict";
import { mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { setTimeout as wait } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { workSystemSkill } from "../bundled-skills.ts";
import {
  agentInstructions,
  sideInstructions,
  sideMarker,
} from "../src/agent-instructions.ts";
import { Runtime } from "../src/runtime.ts";

test("private side conversations freeze the live boundary and run independently in the parent's folder", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "private side "));
  const trace = join(dir, "stdio.jsonl");
  const binary = fileURLToPath(
    new URL("./fixtures/side-harness.mjs", import.meta.url),
  );
  const env = {
    WORK_SYSTEM_LOCAL_DATA_DIR: dir,
    WORK_SYSTEM_CODEX_PATH: binary,
    WORK_SYSTEM_CLAUDE_PATH: binary,
    WS_SIDE_TRACE: trace,
  };
  for (const [key, value] of Object.entries(env)) process.env[key] = value;
  const rt = new Runtime();
  t.after(async () => {
    rt.close();
    for (const key of Object.keys(env)) delete process.env[key];
    await rm(dir, { recursive: true, force: true });
  });
  await rt.parent({
    type: "bind",
    workspaceId: "workspace",
    accountId: "owner",
    serverOrigin: "https://fixture.invalid",
  });
  const start = (prompt, harness = "codex", parent, reply = parent) =>
    rt.command(parent ? "local.agent.startSide" : "local.agent.start", {
      harness,
      connectionId: rt.agents.connection(harness),
      channelId: "fixture",
      prompt,
      parentAiThreadId: parent,
      parentThreadId: reply,
    });
  const read = (threadId) => rt.command("local.agent.read", { threadId });
  const state = async (r, expected) => {
    for (let i = 0; i < 180; i++) {
      const view = await read(r.threadId);
      const run = view.runs.find((v) => v.id === r.runId);
      assert.notEqual(run.state, "failed", run.error);
      if (run.state === expected)
        return { run, thread: view.thread, approvals: view.approvals };
      await wait(25);
    }
    assert.fail(`state ${expected}`);
  };
  const logs = async () =>
    (await readFile(trace, "utf8")).trim().split("\n").map(JSON.parse);
  const parent = await start("first parent");
  const { thread: root, run: rootRun } = await state(parent, "completed");
  const idle = await start("idle child", "codex", root.id, rootRun.answerId);
  const { thread: idleThread, run: idleRun } = await state(idle, "completed");
  const idleLog = (await logs()).filter(
    (x) => x.session === idleThread.sessionId,
  );
  assert.equal(
    idleLog.find((x) => x.method === "thread/fork").params.lastTurnId,
    undefined,
  );
  assert.notEqual(root.sessionId, idleThread.sessionId);
  assert.notEqual(parent.runId, idle.runId);
  assert.equal(idleRun.promptId, idleThread.id);
  assert.equal(idleThread.body, "idle child");
  assert.equal(idleThread.parentThreadId, rootRun.answerId);
  assert.deepEqual(
    rt.agents.store
      .pending()
      .filter((p) => p.parentThreadId === idleThread.id)
      .map((p) => p.kind),
    ["answer"],
  );
  const live = await rt.command("local.agent.reply", {
    threadId: root.id,
    parentThreadId: rootRun.answerId,
    effort: "high",
    model: "fixture",
    prompt: "hold parent",
  });
  const waiting = await state(live, "waiting_approval");
  assert.equal(waiting.run.parentThreadId, rootRun.answerId);
  assert.equal(waiting.thread.sessionId, root.sessionId);
  const pending = rt.agents.store
    .pending()
    .filter((row) =>
      [waiting.run.promptId, waiting.run.answerId].includes(row.id),
    );
  assert.deepEqual(
    pending.map((row) => [row.aiThreadId, row.parentThreadId]),
    [
      [root.id, rootRun.answerId],
      [root.id, rootRun.answerId],
    ],
  );
  const { projectAgentThread } = await import(
    "../../web/src/features/local/thread-projection.ts"
  );
  const detail = await read(root.id),
    owner = { member: { id: "owner" } };
  assert.ok(
    !projectAgentThread(owner, detail).replies.some(
      (row) => row.id === waiting.run.promptId,
    ),
  );
  assert.deepEqual(
    projectAgentThread(owner, detail, rootRun.answerId).replies.map(
      (row) => row.id,
    ),
    [waiting.run.promptId, waiting.run.answerId],
  );
  const { getAgentComposerOptions, sendAgentPrompt } = await import(
    "../../web/src/features/local/composer.ts"
  );
  const storage = new Map(),
    origin = "https://fixture.invalid";
  globalThis.location = { origin };
  globalThis.localStorage = {
    getItem: (k) => storage.get(k) ?? null,
    setItem: (k, v) => storage.set(k, v),
  };
  globalThis.window = {
    workSystemLocal: {
      discovery: async () => ({
        baseUrl: "http://127.0.0.1:1234",
        token: "fixture",
      }),
    },
  };
  t.after(() => {
    for (const key of ["location", "window", "localStorage"])
      Reflect.deleteProperty(globalThis, key);
  });
  const session = { ...owner, workspace: { id: "workspace" } },
    connectionId = rt.agents.connection("codex");
  const a = {
    connectionId,
    harness: "codex",
    model: "fixture",
    prefix: "QA",
    alias: "A",
    defaultEffort: "low",
    efforts: ["low", "high"],
  };
  storage.set(
    JSON.stringify([
      "work-system",
      "local-agents",
      origin,
      session.workspace.id,
      session.member.id,
    ]),
    JSON.stringify([a]),
  );
  let remote = false;
  let remoteEffort = "high";
  let prepared;
  const gateway = t.mock.method(globalThis, "fetch", async (url, opts) => {
    if (String(url).endsWith("local.agent.prepareSide")) {
      assert.equal(prepared, undefined);
      const result = await rt.command(
        "local.agent.prepareSide",
        JSON.parse(opts.body),
      );
      prepared = result.handle;
      assert.ok(prepared);
      return Response.json(result);
    }
    if (String(url) === "/api/commands/auth.delegate")
      throw new TypeError("Offline");
    if (String(url).includes("/local.agent.registrations."))
      return Response.json(
        await rt.command(
          new URL(url).pathname.split("/").at(-1),
          JSON.parse(opts.body),
        ),
      );
    if (String(url).endsWith("local.agent.inspect"))
      return Response.json({
        state: "ready",
        connectionId,
        path: binary,
        models: [
          {
            model: "fixture",
            displayName: "Fixture",
            supportedReasoningEfforts: a.efforts.map((reasoningEffort) => ({
              reasoningEffort,
            })),
          },
        ],
      });
    if (String(url).endsWith("local.agent.promptSettings")) {
      if (remote)
        return Response.json(
          { error: { code: "not_found", message: "Not on this device." } },
          { status: 404 },
        );
      return Response.json(
        await rt.command("local.agent.promptSettings", JSON.parse(opts.body)),
      );
    }
    if (String(url).endsWith("aiThread.getPromptSettings")) {
      assert.equal(JSON.parse(opts.body).aiThreadId, root.id);
      return Response.json({
        revision: 1,
        settings: {
          model: "fixture",
          harness: "codex",
          effort: remoteEffort,
          permissionMode: "ask",
          planMode: false,
        },
      });
    }
    assert.match(String(url), /local.agent.startSide$/);
    assert.ok(prepared);
    assert.equal(JSON.parse(opts.body).sideHandle, prepared);
    return Response.json(
      await rt.command("local.agent.startSide", JSON.parse(opts.body)),
    );
  });
  const fromComposer = await sendAgentPrompt(session, {
    channelId: "fixture",
    projectId: null,
    parentAiThreadId: root.id,
    parentThreadId: waiting.run.promptId,
    prompt: "default from registration",
    model: "fixture",
    connectionId,
    effort: "",
  });
  assert.equal(
    (await getAgentComposerOptions(session, root.id)).selected.effort,
    "high",
  );
  remote = true;
  assert.equal(
    (await getAgentComposerOptions(session, root.id)).selected.effort,
    "high",
  );
  remoteEffort = "max";
  const unmatched = await getAgentComposerOptions(session, root.id);
  assert.equal(unmatched.selected, null);
  assert.equal(unmatched.agents.length, 1);
  gateway.mock.restore();
  const saved = await state(fromComposer, "completed");
  assert.equal(saved.run.settings.effort, "low");
  assert.ok(
    (await logs()).some(
      (r) =>
        r.method === "turn/start" &&
        r.session === saved.thread.sessionId &&
        r.params.effort === "low",
    ),
  );
  assert.ok(
    (await logs()).some(
      (r) =>
        r.method === "turn/start" &&
        r.session === root.sessionId &&
        r.params.effort === "high",
    ),
  );
  await assert.rejects(
    rt.command("local.agent.reply", {
      threadId: idleThread.id,
      parentThreadId: rootRun.answerId,
      prompt: "wrong session",
    }),
    { code: "wrong_location" },
  );
  const side = await start("live child", "codex", root.id);
  const { thread: child } = await state(side, "completed");
  const childLog = (await logs()).filter((x) => x.session === child.sessionId);
  const fork = childLog.find((x) => x.method === "thread/fork");
  assert.equal(fork.cwd, await realpath(root.cwd));
  assert.equal(fork.params.threadId, root.sessionId);
  assert.equal(fork.params.lastTurnId, undefined);
  assert.equal(
    fork.params.developerInstructions,
    agentInstructions({ permissionMode: "ask" }, true),
  );
  const calls = childLog.filter((x) =>
    ["thread/fork", "thread/inject_items", "turn/start"].includes(x.method),
  );
  assert.deepEqual(
    calls.map((x) => x.method),
    ["thread/fork", "thread/inject_items", "turn/start"],
  );
  assert.deepEqual(
    calls[1].params.items.map((x) => [x.role, x.content[0].text]),
    [
      ["developer", sideInstructions],
      ["user", sideMarker],
    ],
  );
  assert.equal(calls[2].params.input[0].text, "live child");
  assert.equal((await read(root.id)).approvals[0].id, waiting.approvals[0].id);
  const wire = rt.agents.store.pending().find((p) => p.id === child.id).side;
  assert.equal(wire.baseRunId, live.runId);
  assert.deepEqual(
    wire.history
      .filter((p) => p.kind === "item")
      .map((p) => Object.keys(p).sort()),
    Array.from({ length: 4 }, () => ["kind", "revision", "runId", "seq"]),
  );
  const linkedItems = wire.history.filter((p) => p.kind === "item");
  assert.deepEqual(
    linkedItems.map((p) => p.runId),
    [rootRun.id, rootRun.id, live.runId, live.runId],
  );
  assert.ok(!JSON.stringify(wire).includes("unabridged first-turn result"));
  assert.equal(JSON.stringify(wire).includes(root.sessionId), false);
  const cross = await start("Claude fallback", "claude", root.id);
  const { thread: claude, run: claudeRun } = await state(cross, "completed");
  const claudeLog = (await logs()).find(
    (x) => x.method === "claude" && x.session === claude.sessionId,
  );
  assert.equal(claudeLog.args.includes("--fork-session"), false);
  const [before, after] = claudeLog.content;
  const paragraphs = before.text
    .split("<conversation_history>\n")[1]
    .split("\n</conversation_history>")[0]
    .split("\n")
    .map(JSON.parse);
  const expected = [
    "first parent",
    "completed first-turn progress",
    "unabridged first-turn result",
    "Answer to first parent",
    "hold parent",
    "confirmed progress",
    "closed result",
  ];
  assert.equal(paragraphs.length, expected.length);
  for (const [i, value] of expected.entries())
    assert.ok(paragraphs[i].text.includes(value), value);
  assert.ok(paragraphs[2].text.includes("x".repeat(18000)));
  for (const excluded of ["live child", "pending delta", "uncompleted call"])
    assert.ok(!before.text.includes(excluded), excluded);
  assert.ok(before.text.endsWith(sideMarker));
  assert.equal(after.text, "Claude fallback");
  const crossBack = await start("Codex grandchild", "codex", claude.id);
  const grandchild = await state(crossBack, "completed");
  const childCalls = (await logs()).filter(
    (x) => x.session === grandchild.thread.sessionId,
  );
  const injected = childCalls.find((x) => x.method === "thread/inject_items")
    .params.items;
  assert.ok(injected.every((item) => item.type === "message"));
  const texts = injected.map((item) => item.content[0].text);
  assert.equal(
    texts.filter((text) => text.includes("unabridged first-turn result"))
      .length,
    1,
  );
  const held = texts.findIndex((text) => text.endsWith("\nhold parent"));
  assert.ok(held >= 0);
  assert.ok(texts[held].includes(waiting.run.promptId));
  assert.ok(
    texts[held].includes(waiting.run.postCreatedAt ?? waiting.run.createdAt),
  );
  const progress = texts.indexOf("completed first-turn progress");
  assert.ok(progress >= 0 && progress < held);
  assert.equal(
    texts.filter((text) => text === "Answer to first parent").length,
    1,
  );
  assert.ok(
    !texts.some(
      (text) =>
        text.includes("pending delta") || text.includes("uncompleted call"),
    ),
  );
  assert.deepEqual(texts.slice(-2), [sideInstructions, sideMarker]);
  assert.deepEqual(
    childCalls
      .filter((c) => c.method === "turn/start")
      .map((c) => c.params.input[0].text),
    ["Codex grandchild"],
  );
  const nested = await start("nested child", "claude", claude.id);
  const { thread: leaf } = await state(nested, "completed");
  const nestedLog = (await logs()).find(
    (x) => x.method === "claude" && x.session === leaf.sessionId,
  );
  assert.notEqual(leaf.sessionId, claude.sessionId);
  for (const [flag, arg] of [
    ["--resume", claude.sessionId],
    ["--resume-session-at", claudeRun.nativeBoundaryId],
    ["--system-prompt-snapshot", "off"],
    [
      "--append-system-prompt",
      agentInstructions({ permissionMode: "ask" }, true),
    ],
  ])
    assert.equal(nestedLog.args[nestedLog.args.indexOf(flag) + 1], arg);
  assert.ok(nestedLog.args.includes("--fork-session"));
  // 04 9-16: the resumed Claude turn's system prompt names the two-step rule,
  // the work-system skill and its SKILL.md path.
  const claudeInstructions =
    nestedLog.args[nestedLog.args.indexOf("--append-system-prompt") + 1];
  for (const sentence of [
    "Read the work-system skill before you change anything other people can see.",
    "Actions that can't be undone, such as deleting, publishing, merging, closing, and archiving, take two calls.",
    `The work-system skill's SKILL.md is at ${JSON.stringify(workSystemSkill.path)}.`,
  ])
    assert.ok(claudeInstructions.includes(sentence), sentence);
  assert.deepEqual(
    nestedLog.content.map((v) => v.text),
    [sideMarker, "nested child"],
  );
  const resumed = await rt.command("local.agent.reply", {
    threadId: leaf.id,
    prompt: "same child",
  });
  await state(resumed, "completed");
  const last = (await logs()).filter((x) => x.method === "claude").at(-1);
  assert.equal(last.session, leaf.sessionId);
  assert.equal(last.content, "same child");
  assert.ok(!last.args.includes("--fork-session"));
  assert.equal(
    (await logs()).find((x) => x.method === "thread/start").params
      .developerInstructions,
    agentInstructions({ permissionMode: "ask" }, false, parent.threadId),
  );
  await assert.rejects(start("wrong subtree", "codex", root.id, leaf.id), {
    code: "wrong_location",
  });
  for (const first of [true, false]) {
    const base = await start(first ? "hold Claude" : "Claude first", "claude");
    if (!first) await state(base, "completed");
    const running = first
      ? base
      : await rt.command("local.agent.reply", {
          threadId: base.threadId,
          prompt: "hold Claude",
        });
    const blocked = await state(running, "waiting_approval");
    const result = await start("separate question", "claude", base.threadId);
    const side = await state(result, "completed");
    const trace = (await logs()).find(
      (x) => x.method === "claude" && x.session === side.thread.sessionId,
    );
    assert.equal(trace.args.includes("--fork-session"), !first);
    const [ref, prompt] = trace.content;
    assert.equal(prompt.text, "separate question");
    for (const phrase of [
      "hold Claude",
      "closed Claude result",
      "Claude completed item",
    ])
      assert.equal(ref.text.split(phrase).length, 2, phrase);
    assert.ok(!ref.text.includes("uncompleted call"));
    assert.equal(
      (await read(base.threadId)).approvals[0].id,
      blocked.approvals[0].id,
    );
    await rt.command("local.agent.stop", { threadId: base.threadId });
  }
  process.env.WS_FAIL_SIDE_MARKER = "1";
  try {
    const failed = await start("must not be sent", "codex", root.id);
    let failure;
    for (let i = 0; i < 120; i++) {
      failure = (await read(failed.threadId)).runs[0];
      if (failure.state === "failed") break;
      await wait(25);
    }
    assert.equal(failure.state, "failed");
    assert.match(failure.error, /Boundary injection/);
    assert.equal((await read(failed.threadId)).thread.sessionId, null);
    assert.ok(
      !(await logs()).some(
        (e) =>
          e.method === "turn/start" &&
          e.params.input[0].text === "must not be sent",
      ),
    );
  } finally {
    delete process.env.WS_FAIL_SIDE_MARKER;
  }
  await rt.command("local.agent.stop", { threadId: root.id });
  assert.equal((await read(child.id)).runs[0].state, "completed");
});

test("another device restores the authorized parent version before the boundary and only this child's posts after it", async (t) => {
  const { ConversationCache } = await import("../src/conversation-cache.ts");
  const dir = await mkdtemp(join(tmpdir(), "side restore "));
  const trace = join(dir, "trace.jsonl");
  process.env.WORK_SYSTEM_LOCAL_DATA_DIR = dir;
  process.env.WORK_SYSTEM_CODEX_PATH = fileURLToPath(
    new URL("./fixtures/side-harness.mjs", import.meta.url),
  );
  process.env.WS_SIDE_TRACE = trace;
  const rt = new Runtime();
  t.after(async () => {
    rt.close();
    delete process.env.WS_SIDE_TRACE;
    delete process.env.WORK_SYSTEM_CODEX_PATH;
    delete process.env.WORK_SYSTEM_LOCAL_DATA_DIR;
    await rm(dir, { recursive: true, force: true });
  });
  await rt.parent({
    type: "bind",
    accountId: "owner",
    serverOrigin: "https://fixture.invalid",
  });
  const parent = crypto.randomUUID(),
    child = crypto.randomUUID(),
    answer = crypto.randomUUID(),
    other = crypto.randomUUID();
  const root = {
    id: child,
    channelId: "c",
    projectId: null,
    parentThreadId: parent,
    agentPostKind: "thread",
    isPrivate: true,
    authorId: "owner",
    authorAgent: null,
    body: "Child question",
    createdAt: "2026-11-28T00:01:00Z",
    deletedAt: null,
    replyCount: 2,
  };
  let member = "owner",
    branchesRead = 0,
    preflights = 0;
  const frozenAnswer = crypto.randomUUID(),
    baseRun = crypto.randomUUID();
  const staged = {
    sequence: 1,
    asOf: root.createdAt,
    receipt: "frozen-owner",
    accessId: crypto.randomUUID(),
  };
  const cache = new ConversationCache(
    rt.projects.dir,
    "owner",
    async (name, input) => {
      if (name === "me.get") return { member: { id: member } };
      if (name === "thread.listAgentRoots") return { threads: [root] };
      if (name === "thread.get") {
        assert.equal(input.threadId, child);
        return { thread: root };
      }
      if (name === "thread.listReplies") {
        assert.equal(input.threadId, child);
        return {
          threads: [
            {
              ...root,
              id: answer,
              parentThreadId: child,
              agentPostKind: "answer",
              body: "Child answer",
              replyCount: 0,
              createdAt: "2026-11-28T00:02:00Z",
            },
            {
              ...root,
              id: other,
              parentThreadId: child,
              body: "Other branch",
              replyCount: 1,
            },
          ],
          nextBefore: null,
        };
      }
      if (name === "context.assemble") {
        assert.equal(member, "owner");
        assert.deepEqual(input.replayAnswerIds, [answer]);
        assert.deepEqual(input.frozenItemAnswerIds, [frozenAnswer]);
        assert.deepEqual(
          new Set(input.excludeBranchIds),
          new Set([parent, child]),
        );
        return {
          context: "",
          asOf: staged.asOf,
          cursor: staged,
          unavailableAnswerIds: [],
          composition: {
            mode: "full",
            sensitive: true,
            characters: 0,
            eventCount: 0,
            threadIds: [],
            omitted: [],
            coveredUntil: null,
          },
        };
      }
      if (name === "agentRun.checkPreparedContext") {
        assert.equal(member, "owner");
        assert.equal(input.channelId, "c");
        assert.deepEqual(input.cursor, staged);
        preflights++;
        return { allowed: true };
      }
      if (name === "aiThread.getSideHistory") {
        branchesRead++;
        assert.deepEqual(input, { aiThreadId: child });
        return {
          side: {
            parentAiThreadId: parent,
            baseRunId: baseRun,
            external: { channelId: "c", excludeThreadIds: [parent, child] },
            history: [
              {
                kind: "post",
                postId: parent,
                role: "user",
                text: "Parent when forked",
                authorId: "owner",
                createdAt: root.createdAt,
              },
              {
                kind: "item",
                seq: 2,
                revision: 1,
                runId: baseRun,
                sourceThreadId: parent,
                postId: frozenAnswer,
                role: "assistant",
                text: "Finished intermediate message",
              },
            ],
          },
        };
      }
      throw Error(name);
    },
  );
  rt.agents.attachCache(cache);
  await rt.agents.refreshCache();
  const input = {
    channelId: "c",
    remoteThreadId: child,
    prompt: "Resume here",
    harness: "codex",
    connectionId: rt.agents.connection("codex"),
  };
  member = "different";
  await assert.rejects(rt.command("local.agent.start", input), {
    code: "wrong_account",
  });
  assert.equal(branchesRead, 0);
  assert.deepEqual(await cache.roots(), []);
  member = "owner";
  const result = await rt.command("local.agent.start", input);
  assert.equal(result.threadId, child);
  for (let i = 0; i < 100; i++) {
    const view = await rt.command("local.agent.read", { threadId: child });
    assert.notEqual(view.runs[0].state, "failed", view.runs[0].error);
    if (view.runs[0].state === "completed") break;
    await wait(25);
  }
  const logs = (await readFile(trace, "utf8"))
    .trim()
    .split("\n")
    .map(JSON.parse);
  const items = logs.find((x) => x.method === "thread/inject_items").params
    .items;
  assert.deepEqual(
    items.map((i) => [i.role, i.content[0].text.split("\n").at(-1)]),
    [
      ["user", "Parent when forked"],
      ["assistant", "Finished intermediate message"],
      ["developer", sideInstructions],
      ["user", sideMarker],
      ["user", "Child question"],
      ["assistant", "Child answer"],
    ],
  );
  assert.ok(preflights >= 1);
  assert.equal(logs.filter((x) => x.method === "turn/start").length, 1);
  assert.equal(logs.filter((x) => x.method === "thread/fork").length, 0);
});
