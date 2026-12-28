import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  agentToolName,
  toolCommandMeta,
} from "@work-system/protocol/agent-runs";
import {
  trackContextMeta,
  trackedPostCommands,
} from "@work-system/protocol/tracked-tools";
import { ConversationCache } from "../src/conversation-cache.ts";
import { IssueActions } from "../src/issue-actions.ts";
import { PrivateStore } from "../src/private-store.ts";
import { RunEvents } from "../src/run-events.ts";
import { openRunMcp } from "../src/run-mcp.ts";
import { Runtime } from "../src/runtime.ts";

const marker = "PRIVATE_READ_한글🌱";
const safe = (value) => assert.ok(!JSON.stringify(value).includes(marker));
const at = new Date().toISOString();
async function device(t) {
  const dir = await mkdtemp(join(tmpdir(), "ws-tracked-"));
  const store = new PrivateStore(dir);
  t.after(async () => {
    store.db.close();
    await rm(dir, { recursive: true, force: true });
  });
  const thread = {
    id: randomUUID(),
    channelId: randomUUID(),
    harness: "codex",
    connectionId: "fixture",
  };
  const run = store.newRun(thread, "Ordinary prompt");
  const page = (afterSeq, limit = 1) =>
    store.events.page({ threadId: thread.id, runId: run.id, afterSeq, limit })
      .events;
  const saved = () =>
    store.db
      .prepare("SELECT data FROM run_events WHERE run_id=? ORDER BY seq")
      .all(run.id)
      .map((row) => row.data);
  const legacy = (method, itemId, payload, extra = {}) => {
    const data = {
      kind: "notification",
      method,
      itemId,
      nativeThreadId: "session",
      nativeTurnId: "turn",
      nativeRequestId: null,
      createdAt: at,
      payload,
      ...extra,
    };
    store.db
      .prepare("INSERT INTO run_events(run_id,seq,data) VALUES(?,?,?)")
      .run(run.id, store.events.lastSequence(run.id) + 1, JSON.stringify(data));
  };
  return { store, thread, run, page, saved, legacy };
}

test("pre-upgrade tracked events stay private on sparse pages, side references and outgoing logs", async (t) => {
  const { store, thread, run, page, saved, legacy } = await device(t);
  const names = new Set([
    "thread_search",
    "list_threads",
    "mcp__work_system__pluginToolResult_get",
    "mcp__work_system__thread_list_replies",
  ]);
  for (const command of [
    ...trackedPostCommands,
    "context.getThread",
    "context.getChannel",
    "context.assemble",
  ]) {
    names.add(agentToolName(command));
    names.add(command.replaceAll(".", "_"));
  }
  let n = 0;
  for (const tool of names) {
    const id = `call-${n++}`;
    legacy("item/started", id, {
      item: {
        id,
        type: "mcpToolCall",
        server: "work_system",
        tool,
        arguments: { q: marker },
      },
    });
    legacy("item/mcpToolCall/progress", id, { message: marker });
    legacy("item/completed", id, {
      item: {
        id,
        ...(n % 2 ? { error: marker } : { result: { content: marker } }),
      },
    });
  }
  legacy("turn/completed", null, {
    turn: { id: "turn", items: [{ tool: "get_thread", result: marker }] },
  });
  const another = { nativeTurnId: "other" };
  legacy(
    "item/started",
    "call-0",
    {
      item: {
        id: "call-0",
        type: "mcpToolCall",
        server: "other",
        tool: "get_thread",
        arguments: "normal input",
      },
    },
    another,
  );
  legacy(
    "item/mcpToolCall/progress",
    "call-0",
    { message: "normal progress" },
    another,
  );
  legacy(
    "item/completed",
    "call-0",
    {
      item: {
        id: "call-0",
        type: "mcpToolCall",
        tool: "get_thread",
        result: "normal output",
      },
    },
    another,
  );
  const raw = saved();
  assert.ok(raw[1].includes(marker));
  for (let i = 0; i < raw.length; i++) safe(page(i));
  assert.deepEqual(saved(), raw);
  const view = store.delivery.view(thread.id, run.answerId, 0, 200);
  safe(view);
  const details = view.items
    .filter((x) => x.entry.kind === "tool_call")
    .map((x) => x.entry.detail);
  assert.deepEqual(
    details.slice(0, n),
    Array.from(names, (name, i) => ({
      name,
      status: i % 2 ? "completed" : "failed",
    })),
  );
  assert.deepEqual(details.at(-1), {
    name: "mcp__other__get_thread",
    status: "completed",
    argumentsSummary: "normal input",
    progress: ["normal progress"],
    resultSummary: "normal output",
  });
  const refs = store.delivery.completedReferences(run.id);
  safe(refs);
  assert.deepEqual(
    refs.map((r) => JSON.parse(r.text)),
    details,
  );
  run.state = "completed";
  run.answer = "Ordinary reply";
  run.endedAt = at;
  store.saveRun(run);
  const sent = [];
  const post = async (name, input) => {
    safe(input);
    if (name === "agentRun.update") sent.push(input);
    const last = Math.max(
      0,
      ...sent.flatMap((s) => s.workLog.map((e) => e.seq)),
    );
    return {
      runId: run.id,
      state: input.state ?? "running",
      updateSeq: input.updateSeq ?? 0,
      lastSeq: last,
      cursor: last,
    };
  };
  await store.delivery.bind(run.answerId, post, () => false);
  for (let i = 0; i < 6 && store.delivery.ready().length; i++)
    await store.delivery.flush(run.id, post, () => false);
  assert.deepEqual(store.delivery.ready(), []);
  assert.equal(sent.at(-1).body, run.answer);
  assert.ok(
    sent.some((s) =>
      s.workLog.some((e) => e.detail.resultSummary === "normal output"),
    ),
  );
  assert.ok(
    sent.some((s) => s.workLog.some((e) => e.detail.name === "attachment_get")),
  );
});

test("active tracked events keep the failure status and the approval decision", async (t) => {
  const { store, thread, run, saved, page } = await device(t);
  const native = {
    threadId: "session",
    turnId: "turn",
    itemId: "request",
    requestId: 13,
  };
  const tool = "mcp__work_system__get_thread";
  const rule = { permissionRule: { index: 1, label: marker } };
  store.events.append(
    run,
    "request",
    "claude/canUseTool",
    {
      key: "approval",
      kind: "tool",
      choices: ["allow", "deny", rule],
      params: {
        tool,
        serverName: "Claude Code",
        reason: marker,
        argumentsSummary: marker,
        permissions: { hidden: marker },
      },
    },
    native,
  );
  store.events.append(
    run,
    "response",
    "claude/canUseTool",
    {
      responseId: randomUUID(),
      feedback: marker,
      result: { decision: rule, content: { hidden: marker } },
    },
    native,
  );
  for (const [id, type, identity] of [
    ["a", "dynamicToolCall", { tool }],
    ["b", "functionCallOutput", { name: "context_get_channel" }],
  ]) {
    store.events.append(
      run,
      "notification",
      "item/completed",
      {
        item: {
          id,
          type,
          ...identity,
          arguments: marker,
          output: marker,
          result: { isError: true, content: marker },
        },
      },
      { ...native, itemId: id },
    );
  }
  safe(saved());
  safe(page(1));
  const rows = store.delivery.view(thread.id, run.answerId, 0, 10).items;
  safe(rows);
  assert.equal(rows[0].resolution.outcome, "allowed");
  assert.equal(rows[0].resolution.choiceId, "choice-2");
  assert.deepEqual(
    rows[0].entry.request.choices.map((c) => c.id),
    ["allow", "deny", "choice-2"],
  );
  assert.deepEqual(
    rows.slice(1).map((r) => r.entry.detail),
    [
      { name: tool, status: "failed" },
      { name: "context_get_channel", status: "failed" },
    ],
  );
  assert.ok(
    store.db
      .prepare("SELECT 1 FROM context_tool_runs WHERE run_id=?")
      .get(run.id),
  );
});

test("the live MCP catalog protects additional names for this run across restarts and retries", async (t) => {
  const { store, thread, run, legacy, saved } = await device(t);
  const server = createServer(async (req, res) => {
    let raw = "";
    for await (const chunk of req) raw += chunk;
    const { id } = JSON.parse(raw);
    res.writeHead(200, { "content-type": "application/json" });
    res.end(
      JSON.stringify({
        jsonrpc: "2.0",
        id,
        result: {
          tools: [
            {
              name: "future_reader",
              inputSchema: { type: "object" },
              annotations: { readOnlyHint: true },
              _meta: {
                [toolCommandMeta]: "future.readItem",
                [trackContextMeta]: true,
              },
            },
            {
              name: "ordinary_reader",
              inputSchema: { type: "object" },
              annotations: { readOnlyHint: true },
            },
          ],
        },
      }),
    );
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  t.after(() => new Promise((r) => server.close(r)));
  const proxy = await openRunMcp(
    { url: `http://127.0.0.1:${server.address().port}`, token: "fixture" },
    new IssueActions(store, thread, run, {}, () => {}),
    (names) => store.events.trackTools(run.id, names),
  );
  t.after(() => proxy.close());
  const response = await fetch(proxy.mcp.url, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${proxy.mcp.token}`,
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/list",
      params: {},
    }),
  });
  assert.ok(
    (await response.json()).result.tools.some(
      (tool) => tool.name === "future_reader",
    ),
  );
  const item = (tool, result = marker) => ({
    id: tool,
    type: "mcpToolCall",
    server: "work_system",
    tool,
    result,
  });
  store.events.append(
    run,
    "notification",
    "item/completed",
    { item: item("future_reader") },
    { threadId: "session" },
  );
  safe(saved());
  legacy("item/completed", "alias", {
    item: item("mcp__work_system__future_readItem"),
  });
  legacy("item/completed", "ordinary", {
    item: item("ordinary_reader", "visible"),
  });
  legacy("item/completed", "foreign", {
    item: { ...item("future_reader", "foreign output"), server: "other" },
  });
  const restored = new RunEvents(store.db);
  const read = (r) =>
    restored.page({ threadId: thread.id, runId: r.id, afterSeq: 0, limit: 10 })
      .events;
  const events = read(run);
  safe(events);
  assert.equal(events[2].payload.item.result, "visible");
  const references = store.delivery.completedReferences(run.id);
  safe(references);
  assert.deepEqual(JSON.parse(references.at(-1).text), {
    name: "mcp__other__future_reader",
    status: "completed",
    resultSummary: "foreign output",
  });
  const other = store.newRun(thread, "Another run");
  restored.append(
    other,
    "notification",
    "item/completed",
    { item: item("future_reader", "also visible") },
    { threadId: "session" },
  );
  assert.equal(read(other)[0].payload.item.result, "also visible");

  const calls = [];
  const retry = async (kind, input, done = 0) => {
    store.db
      .prepare(
        "UPDATE run_delivery SET bound=1,done=?,position=0,flight=? WHERE run_id=?",
      )
      .run(
        done,
        JSON.stringify({ kind, input, end: 1, terminal: false }),
        run.id,
      );
    assert.equal(
      await store.delivery.flush(
        run.id,
        async (name, body) => {
          safe(body);
          calls.push([name, body]);
          if (name === "agentRun.respond")
            return {
              requestId: body.requestId,
              resolution: { status: "resolved", responseId: body.responseId },
              cursor: 2,
            };
          return {
            runId: run.id,
            state: "running",
            updateSeq: 1,
            lastSeq: 1,
            cursor: 1,
          };
        },
        () => false,
      ),
      true,
    );
  };
  const entry = {
    seq: 1,
    at,
    method: "item/completed",
    itemId: "tool",
    kind: "tool_call",
    detail: {
      name: "future_reader",
      status: "failed",
      argumentsSummary: marker,
      progress: [marker],
      resultSummary: marker,
    },
  };
  await retry("update", { updateSeq: 1, state: "running", workLog: [entry] });
  legacy(
    "claude/canUseTool",
    "request",
    {
      key: "card",
      kind: "tool",
      choices: ["allow", "deny"],
      params: { tool: "future_reader", reason: marker },
    },
    { kind: "request", nativeRequestId: 5 },
  );
  await retry("respond", {
    requestId: "card",
    responseId: randomUUID(),
    outcome: "denied",
    choiceId: "deny",
    answer: marker,
    feedback: marker,
    granted: { input: marker },
  });
  legacy(
    "item/completed",
    "child",
    { item: item("future_reader") },
    { afterParentEnd: true, parentItemId: "child" },
  );
  await retry(
    "childLog",
    { workLog: [{ ...entry, parentItemId: "child" }] },
    1,
  );
  assert.deepEqual(
    calls.map(([name]) => name),
    ["agentRun.update", "agentRun.respond", "agentRun.syncChildLog"],
  );
  assert.equal(calls[1][1].outcome, "denied");
  for (const i of [0, 2])
    assert.deepEqual(calls[i][1].workLog[0].detail, {
      name: "future_reader",
      status: "failed",
    });
});

test("losing the owner receipt hides its text and never restores raw tool results", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "ws-denied-"));
  const old = process.env.WORK_SYSTEM_LOCAL_DATA_DIR;
  process.env.WORK_SYSTEM_LOCAL_DATA_DIR = dir;
  const rt = new Runtime();
  t.after(async () => {
    await rt.shutdown();
    if (old === undefined) delete process.env.WORK_SYSTEM_LOCAL_DATA_DIR;
    else process.env.WORK_SYSTEM_LOCAL_DATA_DIR = old;
    await rm(dir, { recursive: true, force: true });
  });
  const workspaceId = randomUUID(),
    accountId = randomUUID(),
    accessId = randomUUID();
  await rt.parent({
    type: "bind",
    serverOrigin: "https://fixture.invalid",
    workspaceId,
    accountId,
  });
  const store = rt.agents.store;
  const thread = {
    id: randomUUID(),
    channelId: randomUUID(),
    harness: "codex",
    connectionId: rt.agents.connection("codex"),
    sessionId: "session",
    createdAt: at,
    body: "Question",
  };
  store.saveThread(thread, false);
  const run = store.newRun(thread, thread.body);
  const text = "Owner-only original";
  const composition = {
    characters: text.length,
    coveredUntil: null,
    eventCount: 1,
    threadIds: [randomUUID()],
    omitted: [],
    mode: "full",
  };
  store.retries.remember(run, text, true);
  store.retries.journal.record(
    run,
    { channelId: thread.channelId },
    composition,
  );
  store.delivery.contextAccess(run.id, accessId);
  store.db
    .prepare("INSERT INTO context_log VALUES(?,?)")
    .run(run.id, JSON.stringify(composition));
  const notify = (method, payload) =>
    store.events.append(run, "notification", method, payload, {
      threadId: "session",
      turnId: "turn",
    });
  notify("workSystem/context/assembled", composition);
  notify("item/completed", {
    item: {
      id: "reader",
      type: "mcpToolCall",
      server: "work_system",
      tool: "search_threads",
      arguments: { query: marker },
      result: marker,
    },
  });
  run.state = "completed";
  run.answer = "Published answer";
  run.endedAt = at;
  store.saveRun(run);
  store.db
    .prepare(
      "UPDATE run_delivery SET bound=1,done=1,last_state='completed' WHERE run_id=?",
    )
    .run(run.id);
  let allowed = true;
  const checks = [];
  rt.agents.cache = new ConversationCache(
    dir,
    accountId,
    async (name, input) => {
      checks.push([name, input]);
      return {
        run: null,
        items: [],
        hasMore: false,
        nextCursor: 0,
        contextAccessAllowed: allowed,
      };
    },
    workspaceId,
  );
  const read = (method, input) =>
    rt.command(method, {
      expectedMemberId: accountId,
      expectedWorkspaceId: workspaceId,
      threadId: thread.id,
      ...input,
    });
  const journal = (includeContext) =>
    read("local.agent.getRun", { answerId: run.answerId, includeContext });
  const first = await journal(true);
  safe(first);
  assert.equal(first.items[0].contextText, text);
  allowed = false;
  const events = await read("local.agent.events", { runId: run.id });
  const normal = await journal(false);
  assert.equal(checks.length, 1);
  const denied = await journal(true);
  assert.equal(checks.length, 2);
  assert.equal(checks[1][1].checkContextAccess.accessId, accessId);
  assert.equal(denied.items[0].contextReceipt.state, "unavailable");
  assert.deepEqual(denied.items[1].entry.detail, {
    name: "search_threads",
    status: "completed",
  });
  for (const view of [
    events,
    normal,
    denied,
    store.delivery.completedReferences(run.id),
  ]) {
    safe(view);
    assert.ok(!JSON.stringify(view).includes(text));
  }
});
