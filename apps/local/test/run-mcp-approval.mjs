import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  toolApprovalMeta,
  toolCommandMeta,
} from "@work-system/protocol/agent-runs";
import { LocalError } from "../src/http.ts";
import { IssueActions } from "../src/issue-actions.ts";
import { toolSearch } from "../src/pi/tool-search.ts";
import { workSystemTools } from "../src/pi-work-system-tools.ts";
import { PrivateStore } from "../src/private-store.ts";
import { openRunMcp } from "../src/run-mcp.ts";

test("the server's approval marks in tools/list decide which calls are previewed and carded", {
  timeout: 10000,
}, async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "ws approval meta "));
  const store = new PrivateStore(dir);
  t.after(async () => {
    store.db.close();
    await rm(dir, { recursive: true, force: true });
  });
  const thread = {
    id: randomUUID(),
    channelId: "fixture",
    connectionId: "agent",
    harness: "codex",
    sessionId: "native",
  };
  const run = store.newRun(thread, "fixture");
  store.db
    .prepare("UPDATE run_delivery SET bound=1 WHERE run_id=?")
    .run(run.id);
  const schema = {
    type: "object",
    properties: { callId: { type: "string" }, threadId: { type: "string" } },
    required: ["threadId", "callId"],
  };
  const marked = (command) => ({
    [toolCommandMeta]: command,
    [toolApprovalMeta]: "preview",
  });
  const forwarded = [];
  const upstream = createServer(async (req, res) => {
    let raw = "";
    for await (const chunk of req) raw += chunk;
    const msg = JSON.parse(raw);
    forwarded.push(msg.params?.name ?? msg.method);
    const result =
      msg.method === "tools/list"
        ? {
            tools: [
              {
                name: "thread_update",
                inputSchema: schema,
                _meta: marked("thread.update"),
              },
              {
                name: "projects_pull_change",
                inputSchema: schema,
                _meta: marked("projects.pull.change"),
              },
              {
                name: "get_thread",
                inputSchema: { type: "object" },
                annotations: { readOnlyHint: true },
                _meta: { [toolCommandMeta]: "thread.get" },
              },
            ],
          }
        : { content: [{ type: "text", text: "upstream" }] };
    res
      .writeHead(200, { "Content-Type": "application/json" })
      .end(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result }));
  });
  await new Promise((resolve) => upstream.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => upstream.close(resolve)));
  const previews = [],
    applied = [];
  const access = {
    delegate: async () => "live",
    call: async (_token, name, p) => {
      if (name === "agentRun.previewAction") {
        previews.push(p.command);
        return {
          inputHash: "1".repeat(64),
          effect: { threadId: p.input.threadId },
          requiresApproval: p.command === "thread.update",
        };
      }
      applied.push([name, typeof p.callId]);
      return { ok: name };
    },
    human: async (name, p) => {
      assert.equal(name, "agentRun.approveAction");
      return { decision: p.decision };
    },
  };
  let card;
  const actions = new IssueActions(store, thread, run, access, () => card?.());
  const proxy = await openRunMcp(
    { url: `http://127.0.0.1:${upstream.address().port}`, token: "server" },
    actions,
  );
  t.after(() => proxy.close());
  const send = async (id, method, params) => {
    const response = await fetch(proxy.mcp.url, {
      method: "POST",
      headers: {
        authorization: `Bearer ${proxy.mcp.token}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({ id, jsonrpc: "2.0", method, params }),
    });
    return (await response.json()).result;
  };
  const { tools } = await send(1, "tools/list", {});
  const byName = Object.fromEntries(tools.map((tool) => [tool.name, tool]));
  for (const name of ["thread_update", "projects_pull_change"]) {
    assert.deepEqual(byName[name].inputSchema.required, ["threadId"]);
    assert.equal(byName[name].inputSchema.properties.callId, undefined);
  }

  const waiting = new Promise((resolve) => {
    card = resolve;
  });
  const signal = new AbortController().signal;
  const listedTools = await workSystemTools(proxy.mcp, {
    reserved: [],
    hidden: () => false,
    signal,
  });
  const planTools = listedTools({ signal, planMode: true });
  assert.ok(planTools.some((tool) => tool.name === "get_thread"));
  assert.ok(!planTools.some((tool) => tool.name === "thread_update"));
  const completed = [];
  const deferred = listedTools({
    signal,
    record: { started: () => {}, completed: (item) => completed.push(item) },
  });
  const search = toolSearch(deferred, 8);
  assert.equal(search.offered(deferred).length, 0);
  await search.tool.execute("search", { query: "thread_update", limit: 1 });
  const [found] = search.offered(deferred);
  assert.equal(found.name, "thread_update");
  const update = found.execute("update", { threadId: "t1" });
  await waiting;
  const [request] = actions.cards();
  assert.equal(request.params.command, "thread.update");
  assert.deepEqual(request.params.effect, { threadId: "t1" });
  assert.deepEqual(applied, []);
  await actions.respond({
    runId: run.id,
    requestId: request.requestId,
    responseId: randomUUID(),
    result: { decision: "allow" },
  });
  assert.deepEqual(JSON.parse((await update).content[0].text), {
    ok: "thread.update",
  });

  assert.equal(completed[0].server, "work_system");
  assert.equal(completed[0].status, "completed");
  const change = await send(3, "tools/call", {
    name: "projects_pull_change",
    arguments: { threadId: "t1" },
  });
  assert.deepEqual(JSON.parse(change.content[0].text), {
    ok: "projects.pull.change",
  });
  assert.equal(actions.cards().length, 0);

  const read = await send(4, "tools/call", {
    name: "get_thread",
    arguments: {},
  });
  assert.equal(read.content[0].text, "upstream");
  assert.deepEqual(previews, ["thread.update", "projects.pull.change"]);
  assert.deepEqual(applied, [
    ["thread.update", "string"],
    ["projects.pull.change", "string"],
  ]);
  assert.deepEqual(forwarded, ["tools/list", "tools/list", "get_thread"]);
});

test("a two-step action passes the token and effect to the harness, then carries the reason to the card", {
  timeout: 10000,
}, async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "ws two step "));
  const store = new PrivateStore(dir);
  t.after(async () => {
    store.db.close();
    await rm(dir, { recursive: true, force: true });
  });
  const thread = {
    id: randomUUID(),
    channelId: "fixture",
    connectionId: "agent",
    harness: "codex",
    sessionId: "native",
  };
  const run = store.newRun(thread, "fixture");
  store.db
    .prepare("UPDATE run_delivery SET bound=1 WHERE run_id=?")
    .run(run.id);
  const upstream = createServer(async (req, res) => {
    let raw = "";
    for await (const chunk of req) raw += chunk;
    const msg = JSON.parse(raw);
    const result = {
      tools: [
        {
          name: "thread_delete",
          inputSchema: {
            type: "object",
            properties: {
              callId: { type: "string" },
              threadId: { type: "string" },
              confirm_token: { type: "string" },
              reason: { type: "string" },
            },
            required: ["threadId", "callId"],
          },
          _meta: {
            [toolCommandMeta]: "thread.delete",
            [toolApprovalMeta]: "preview",
          },
        },
      ],
    };
    res
      .writeHead(200, { "Content-Type": "application/json" })
      .end(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result }));
  });
  await new Promise((resolve) => upstream.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => upstream.close(resolve)));
  const effect = { threadId: "t1", channelId: "c1", before: "Draft" };
  const previews = [],
    applied = [];
  const access = {
    delegate: async () => "live",
    call: async (_token, name, p) => {
      if (name === "agentRun.previewAction") {
        previews.push(p.input);
        if (!p.input.confirm_token)
          throw new LocalError(
            "confirmation_required",
            "This action can't be undone.",
            409,
            undefined,
            { confirm_token: "token-1", effect },
          );
        return { inputHash: "1".repeat(64), effect, requiresApproval: true };
      }
      applied.push([name, p]);
      return { ok: true };
    },
    human: async (_name, p) => ({ decision: p.decision }),
  };
  let card;
  const actions = new IssueActions(store, thread, run, access, () => card?.());
  const proxy = await openRunMcp(
    { url: `http://127.0.0.1:${upstream.address().port}`, token: "server" },
    actions,
  );
  t.after(() => proxy.close());
  const send = async (id, method, params) => {
    const response = await fetch(proxy.mcp.url, {
      method: "POST",
      headers: {
        authorization: `Bearer ${proxy.mcp.token}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({ id, jsonrpc: "2.0", method, params }),
    });
    return (await response.json()).result;
  };
  await send(1, "tools/list", {});
  const first = await send(2, "tools/call", {
    name: "thread_delete",
    arguments: { threadId: "t1" },
  });
  assert.equal(first.isError, true);
  assert.deepEqual(JSON.parse(first.content[0].text), {
    error: {
      code: "confirmation_required",
      message: "This action can't be undone.",
      confirm_token: "token-1",
      effect,
    },
  });
  assert.equal(actions.cards().length, 0);

  const waiting = new Promise((resolve) => {
    card = resolve;
  });
  const second = send(3, "tools/call", {
    name: "thread_delete",
    arguments: {
      threadId: "t1",
      confirm_token: "token-1",
      reason: "The owner asked to remove the draft.",
    },
  });
  await waiting;
  const [request] = actions.cards();
  assert.deepEqual(
    [request.params.reason, request.params.effect],
    ["The owner asked to remove the draft.", effect],
  );
  await actions.respond({
    runId: run.id,
    requestId: request.requestId,
    responseId: randomUUID(),
    result: { decision: "allow" },
  });
  assert.deepEqual(JSON.parse((await second).content[0].text), { ok: true });
  assert.deepEqual(previews, [
    { threadId: "t1" },
    {
      threadId: "t1",
      confirm_token: "token-1",
      reason: "The owner asked to remove the draft.",
    },
  ]);
  assert.equal(applied.length, 1);
  assert.equal(applied[0][0], "thread.delete");
  assert.equal(applied[0][1].confirm_token, "token-1");
  assert.equal(applied[0][1].reason, "The owner asked to remove the draft.");
});

test("forwarded tool calls carry the run's credential and replace it once when the server refuses it", {
  timeout: 10000,
}, async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "ws run credential "));
  const store = new PrivateStore(dir);
  t.after(async () => {
    store.db.close();
    await rm(dir, { recursive: true, force: true });
  });
  const thread = {
    id: randomUUID(),
    channelId: "fixture",
    connectionId: "agent",
    harness: "codex",
    sessionId: "native",
  };
  const run = store.newRun(thread, "fixture");
  store.db
    .prepare("UPDATE run_delivery SET bound=1 WHERE run_id=?")
    .run(run.id);
  const seen = [];
  const refused = new Set(["run-1"]);
  const upstream = createServer(async (req, res) => {
    let raw = "";
    for await (const chunk of req) raw += chunk;
    const msg = JSON.parse(raw);
    const credential = req.headers.authorization?.slice("Bearer ".length);
    seen.push([msg.params?.name ?? msg.method, credential]);
    if (refused.has(credential)) {
      res
        .writeHead(401, { "Content-Type": "application/json" })
        .end(JSON.stringify({ error: { code: "unauthorized" } }));
      return;
    }
    const result =
      msg.method === "tools/list"
        ? {
            tools: [
              {
                name: "issue_create",
                inputSchema: { type: "object" },
                _meta: { [toolCommandMeta]: "projects.issue.create" },
              },
              {
                name: "get_thread",
                inputSchema: { type: "object" },
                annotations: { readOnlyHint: true },
                _meta: { [toolCommandMeta]: "thread.get" },
              },
              {
                name: "issue_update",
                inputSchema: { type: "object" },
                _meta: {
                  [toolCommandMeta]: "projects.issue.update",
                  [toolApprovalMeta]: "preview",
                },
              },
              {
                name: "thread_update",
                inputSchema: {
                  type: "object",
                  properties: {
                    callId: { type: "string" },
                    threadId: { type: "string" },
                  },
                  required: ["threadId", "callId"],
                },
                _meta: {
                  [toolCommandMeta]: "thread.update",
                  [toolApprovalMeta]: "preview",
                },
              },
            ],
          }
        : { content: [{ type: "text", text: credential }] };
    res
      .writeHead(200, { "Content-Type": "application/json" })
      .end(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result }));
  });
  await new Promise((resolve) => upstream.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => upstream.close(resolve)));
  let delegations = 0,
    failDelegation = false;
  const previewCredentials = [];
  const access = {
    delegate: async () => {
      if (failDelegation)
        throw new LocalError(
          "sync_pending",
          "This conversation is still syncing.",
          503,
        );
      delegations += 1;
      return `run-${delegations}`;
    },
    call: async (credential, name, p) => {
      previewCredentials.push([name, credential]);
      if (refused.has(credential))
        throw new LocalError("unauthorized", "Expired.", 401);
      if (name === "agentRun.previewAction")
        return {
          inputHash: "1".repeat(64),
          effect: { threadId: p.input.threadId },
          requiresApproval: false,
        };
      return { ok: name };
    },
    human: async (_name, p) => ({ decision: p.decision }),
  };
  const actions = new IssueActions(store, thread, run, access, () => {});
  const proxy = await openRunMcp(
    { url: `http://127.0.0.1:${upstream.address().port}`, token: "server" },
    actions,
  );
  t.after(() => proxy.close());
  const send = async (id, method, params) => {
    const response = await fetch(proxy.mcp.url, {
      method: "POST",
      headers: {
        authorization: `Bearer ${proxy.mcp.token}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({ id, jsonrpc: "2.0", method, params }),
    });
    assert.equal(response.status, 200);
    return (await response.json()).result;
  };
  const before = await send(1, "tools/list", {});

  // The first run credential is refused: the proxy delegates again and retries once.
  const created = await send(2, "tools/call", {
    name: "issue_create",
    arguments: {},
  });
  assert.equal(created.content[0].text, "run-2");
  const again = await send(3, "tools/call", {
    name: "issue_create",
    arguments: {},
  });
  assert.equal(again.content[0].text, "run-2");
  assert.equal(delegations, 2);

  // Delegated previews share the cached credential and are retried the same way.
  refused.add("run-2");
  const preview = await send(4, "tools/call", {
    name: "thread_update",
    arguments: { threadId: "t1" },
  });
  assert.deepEqual(JSON.parse(preview.content[0].text), {
    ok: "thread.update",
  });
  assert.deepEqual(previewCredentials, [
    ["agentRun.previewAction", "run-2"],
    ["agentRun.previewAction", "run-3"],
    ["thread.update", "run-3"],
  ]);

  // Refused twice, or no credential at all, is a tool error the harness can read.
  refused.add("run-3");
  refused.add("run-4");
  const stale = await send(5, "tools/call", {
    name: "issue_create",
    arguments: {},
  });
  assert.equal(stale.isError, true);
  assert.equal(JSON.parse(stale.content[0].text).error.code, "unauthorized");
  failDelegation = true;
  const pending = await send(6, "tools/call", {
    name: "issue_create",
    arguments: {},
  });
  assert.equal(pending.isError, true);
  assert.equal(JSON.parse(pending.content[0].text).error.code, "sync_pending");
  // A read writes nothing, so it keeps the server credential and works
  // while the run is still registering. Its command name reads the same way.
  for (const [n, name] of [
    [8, "get_thread"],
    [9, "thread_get"],
  ]) {
    const read = await send(n, "tools/call", { name, arguments: {} });
    assert.equal(read.content[0].text, "server");
  }
  failDelegation = false;
  // The server also answers a tool by its command name, so that name is
  // previewed on this device as well.
  const aliased = await send(10, "tools/call", {
    name: "projects_issue_update",
    arguments: { threadId: "t1" },
  });
  assert.deepEqual(JSON.parse(aliased.content[0].text), {
    ok: "projects.issue.update",
  });
  assert.deepEqual(previewCredentials.slice(-2), [
    ["agentRun.previewAction", "run-5"],
    ["projects.issue.update", "run-5"],
  ]);

  const after = await send(7, "tools/list", {});
  assert.deepEqual(after, before);
  assert.deepEqual(seen, [
    ["tools/list", "server"],
    ["issue_create", "run-1"],
    ["issue_create", "run-2"],
    ["issue_create", "run-2"],
    ["issue_create", "run-3"],
    ["issue_create", "run-4"],
    ["get_thread", "server"],
    ["thread_get", "server"],
    ["tools/list", "server"],
  ]);
});

test("local folder and Git tools are listed beside the server's tools and answered on this device", {
  timeout: 10000,
}, async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "ws local repo mcp "));
  const store = new PrivateStore(dir);
  t.after(async () => {
    store.db.close();
    await rm(dir, { recursive: true, force: true });
  });
  const thread = {
    id: randomUUID(),
    channelId: "fixture",
    connectionId: "agent",
    harness: "codex",
    sessionId: "native",
  };
  const run = store.newRun(thread, "fixture");
  store.db
    .prepare("UPDATE run_delivery SET bound=1 WHERE run_id=?")
    .run(run.id);
  const forwarded = [];
  const upstream = createServer(async (req, res) => {
    let raw = "";
    for await (const chunk of req) raw += chunk;
    const msg = JSON.parse(raw);
    forwarded.push(msg.params?.name ?? msg.method);
    const result =
      msg.method === "tools/list"
        ? { tools: [{ name: "get_thread", inputSchema: { type: "object" } }] }
        : { content: [{ type: "text", text: "upstream" }] };
    res
      .writeHead(200, { "Content-Type": "application/json" })
      .end(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result }));
  });
  await new Promise((resolve) => upstream.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => upstream.close(resolve)));
  const repoCalls = [];
  const access = {
    delegate: async () => "live",
    call: async () => assert.fail("a read needs no server ruling"),
    human: async () => assert.fail("a read needs no card"),
    repo: async (name, input) => {
      repoCalls.push([name, input]);
      return { branch: "main" };
    },
  };
  const actions = new IssueActions(store, thread, run, access, () => {});
  const proxy = await openRunMcp(
    { url: `http://127.0.0.1:${upstream.address().port}`, token: "server" },
    actions,
  );
  t.after(() => proxy.close());
  const send = async (id, method, params) => {
    const response = await fetch(proxy.mcp.url, {
      method: "POST",
      headers: {
        authorization: `Bearer ${proxy.mcp.token}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({ id, jsonrpc: "2.0", method, params }),
    });
    return (await response.json()).result;
  };
  const { tools } = await send(1, "tools/list", {});
  assert.deepEqual(
    tools.map((tool) => tool.name),
    [
      "get_thread",
      "local_repo_get_status",
      "local_repo_get_file_diff",
      "local_repo_clear_current_issue",
      "local_repo_set_current_issue",
      "local_repo_unlink",
      "local_repo_commit_and_push",
      "local_repo_get_diff",
      "local_repo_link",
      "local_repo_start_base_merge",
      "local_repo_write_resolution",
      "local_repo_complete_base_merge",
      "local_repo_abort_base_merge",
      "local_repo_cleanup_merged",
      "attachment_upload",
      "local_plugin_loadDev",
      "local_plugin_unloadDev",
    ],
  );
  const projectId = randomUUID();
  const status = await send(2, "tools/call", {
    name: "local_repo_get_status",
    arguments: { projectId },
  });
  assert.deepEqual(JSON.parse(status.content[0].text), { branch: "main" });
  assert.deepEqual(repoCalls, [["local.getStatus", { projectId }]]);
  assert.deepEqual(forwarded, ["tools/list"]);
});

test("upstream server credential for tools/list, initialize, ping and reads replaces once on 401 and returns MCP errors on failure", {
  timeout: 10000,
}, async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "ws server credential "));
  const store = new PrivateStore(dir);
  t.after(async () => {
    store.db.close();
    await rm(dir, { recursive: true, force: true });
  });
  const thread = {
    id: randomUUID(),
    channelId: "fixture",
    connectionId: "agent-conn",
    harness: "codex",
    sessionId: "native",
  };
  const run = store.newRun(thread, "fixture");
  store.db
    .prepare("UPDATE run_delivery SET bound=1 WHERE run_id=?")
    .run(run.id);
  const seen = [];
  const refused = new Set(["server-1"]);
  let upstreamStatus = 200;
  const upstream = createServer(async (req, res) => {
    let raw = "";
    for await (const chunk of req) raw += chunk;
    const msg = JSON.parse(raw);
    const credential = req.headers.authorization?.slice("Bearer ".length);
    seen.push([msg.params?.name ?? msg.method, credential]);
    if (upstreamStatus !== 200) {
      res
        .writeHead(upstreamStatus, { "Content-Type": "application/json" })
        .end(JSON.stringify({ error: { code: "unavailable" } }));
      return;
    }
    if (refused.has(credential)) {
      res
        .writeHead(401, { "Content-Type": "application/json" })
        .end(JSON.stringify({ error: { code: "unauthorized" } }));
      return;
    }
    const result =
      msg.method === "tools/list"
        ? {
            tools: [
              {
                name: "get_thread",
                inputSchema: { type: "object" },
                annotations: { readOnlyHint: true },
                _meta: { [toolCommandMeta]: "thread.get" },
              },
            ],
          }
        : msg.method === "initialize"
          ? {
              protocolVersion: "2025-11-25",
              serverInfo: { name: "work_system", version: "0.1" },
              capabilities: { tools: {} },
            }
          : msg.method === "ping"
            ? {}
            : { content: [{ type: "text", text: credential }] };
    res
      .writeHead(200, { "Content-Type": "application/json" })
      .end(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result }));
  });
  await new Promise((resolve) => upstream.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => upstream.close(resolve)));
  let serverDelegations = 1;
  let delegateError;
  const humanCalls = [];
  const access = {
    delegate: async () => assert.fail("run delegation should not be called"),
    call: async () => assert.fail("direct command call should not be called"),
    location: async () => ({ workspaceId: "ws" }),
    human: async (name, input) => {
      humanCalls.push([name, input]);
      if (delegateError) throw delegateError;
      assert.equal(name, "auth.delegate");
      assert.deepEqual(input, { agentId: "agent-conn" });
      serverDelegations += 1;
      return { token: `server-${serverDelegations}` };
    },
  };
  const actions = new IssueActions(store, thread, run, access, () => {});
  const proxy = await openRunMcp(
    { url: `http://127.0.0.1:${upstream.address().port}`, token: "server-1" },
    actions,
  );
  t.after(() => proxy.close());
  const send = async (id, method, params, mcp = proxy.mcp) => {
    const response = await fetch(mcp.url, {
      method: "POST",
      headers: {
        authorization: `Bearer ${mcp.token}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({ id, jsonrpc: "2.0", method, params }),
    });
    return { status: response.status, body: await response.json() };
  };

  // Expired initial token on tools/list refreshes once and succeeds.
  const listed = await send(1, "tools/list", {});
  assert.equal(listed.status, 200);
  assert.deepEqual(
    listed.body.result.tools.map((tool) => tool.name),
    ["get_thread", "context_get_location", "attachment_upload"],
  );

  // Subsequent initialize reuses the refreshed server credential without delegating again.
  const init = await send(2, "initialize", { protocolVersion: "2025-11-25" });
  assert.equal(init.status, 200);
  assert.equal(init.body.result.serverInfo.name, "work_system");
  assert.equal(humanCalls.length, 1);

  // Expiry on concurrent ping and tools/list shares a single refresh and succeeds.
  refused.add("server-2");
  const beforeConcurrent = seen.length;
  const [pinged, concurrentList] = await Promise.all([
    send(3, "ping", {}),
    send(30, "tools/list", {}),
  ]);
  const concurrentSeen = seen.slice(beforeConcurrent);
  assert.equal(pinged.status, 200);
  assert.deepEqual(pinged.body.result, {});
  assert.equal(concurrentList.status, 200);
  assert.deepEqual(
    concurrentList.body.result.tools.map((tool) => tool.name),
    ["get_thread", "context_get_location", "attachment_upload"],
  );
  assert.equal(humanCalls.length, 2);
  assert.ok(
    concurrentSeen.some(([m, c]) => m === "ping" && c === "server-3") &&
      concurrentSeen.some(([m, c]) => m === "tools/list" && c === "server-3"),
  );
  const afterConcurrent = seen.length;

  // Expiry on initialize refreshes once and succeeds.
  refused.add("server-3");
  const reinit = await send(4, "initialize", { protocolVersion: "2025-11-25" });
  assert.equal(reinit.status, 200);
  assert.equal(reinit.body.result.serverInfo.name, "work_system");
  assert.equal(humanCalls.length, 3);

  // Expiry on a read-only tools/call also refreshes once and succeeds.
  refused.add("server-4");
  const read = await send(5, "tools/call", {
    name: "get_thread",
    arguments: {},
  });
  assert.equal(read.status, 200);
  assert.equal(read.body.result.content[0].text, "server-5");
  assert.equal(humanCalls.length, 4);

  // When both the cached token and replacement are refused, tools/list returns an MCP JSON-RPC error
  // and drops the refused replacement instead of keeping it or falling back to the expired initial token.
  refused.add("server-5");
  refused.add("server-6");
  const rejected = await send(6, "tools/list", {});
  assert.equal(rejected.status, 200);
  assert.equal(rejected.body.error.code, -32000);
  assert.equal(rejected.body.error.data.code, "unauthorized");
  assert.equal(humanCalls.length, 5);

  // The next tools/list delegates a fresh token directly without resending server-6 or server-1.
  const recovered = await send(7, "tools/list", {});
  assert.equal(recovered.status, 200);
  assert.deepEqual(
    recovered.body.result.tools.map((tool) => tool.name),
    ["get_thread", "context_get_location", "attachment_upload"],
  );
  assert.equal(humanCalls.length, 6);

  // When auth.delegate itself fails with 401, tools/list returns an MCP JSON-RPC error without retrying.
  refused.add("server-7");
  delegateError = new LocalError("unauthenticated", "Sign in again.", 401);
  const authFailed = await send(8, "tools/list", {});
  assert.equal(authFailed.status, 200);
  assert.equal(authFailed.body.error.code, -32000);
  assert.equal(authFailed.body.error.data.code, "unauthenticated");
  assert.equal(humanCalls.length, 7);

  // A read-only tools/call surfaces delegation failure as an MCP tool error.
  const readFailed = await send(9, "tools/call", {
    name: "get_thread",
    arguments: {},
  });
  assert.equal(readFailed.status, 200);
  assert.equal(readFailed.body.result.isError, true);
  assert.equal(
    JSON.parse(readFailed.body.result.content[0].text).error.code,
    "unauthenticated",
  );
  assert.equal(humanCalls.length, 8);

  // Offline handshake fallback still works on 503 when local tools exist.
  delegateError = undefined;
  upstreamStatus = 503;
  const offlineList = await send(10, "tools/list", {});
  assert.equal(offlineList.status, 200);
  assert.deepEqual(
    offlineList.body.result.tools.map((tool) => tool.name),
    ["context_get_location", "attachment_upload"],
  );

  assert.deepEqual(seen.slice(0, beforeConcurrent), [
    ["tools/list", "server-1"],
    ["tools/list", "server-2"],
    ["initialize", "server-2"],
  ]);
  assert.deepEqual(seen.slice(afterConcurrent), [
    ["initialize", "server-3"],
    ["initialize", "server-4"],
    ["get_thread", "server-4"],
    ["get_thread", "server-5"],
    ["tools/list", "server-5"],
    ["tools/list", "server-6"],
    ["tools/list", "server-7"],
    ["tools/list", "server-7"],
    ["tools/list", "server-8"],
  ]);

  // A server-only tool remains a valid MCP call when its upstream goes away.
  const unavailable = async (id, mcp) => {
    const reply = await send(
      id,
      "tools/call",
      {
        name: "get_thread",
        arguments: {},
      },
      mcp,
    );
    assert.equal(reply.status, 200);
    assert.equal(reply.body.result?.isError, true);
    assert.equal(
      JSON.parse(reply.body.result.content[0].text).error.code,
      "unavailable",
    );
  };
  await unavailable(11);
  upstreamStatus = 403;
  assert.equal(
    (await send(12, "tools/call", { name: "get_thread" })).status,
    403,
  );
  upstreamStatus = 200;
  assert.equal(
    (await send(13, "tools/call", { name: "get_thread" })).body.result
      .content[0].text,
    "server-8",
  );
  await new Promise((resolve) => upstream.close(resolve));
  await unavailable(14);

  const cold = await openRunMcp(undefined, actions);
  t.after(() => cold.close());
  await unavailable(15, cold.mcp);
  const local = await send(
    16,
    "tools/call",
    { name: "context_get_location" },
    cold.mcp,
  );
  assert.deepEqual(JSON.parse(local.body.result.content[0].text), {
    workspaceId: "ws",
  });
  const unsupported = await send(17, "nonexistent", {}, cold.mcp);
  assert.equal(unsupported.body.error.code, -32601);
});

test("dynamic two-step issue_update carries reason to card and pullRequest_addDataChanges strips recordingProofs", {
  timeout: 10000,
}, async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "ws pr data mcp "));
  const store = new PrivateStore(dir);
  t.after(async () => {
    store.db.close();
    await rm(dir, { recursive: true, force: true });
  });
  const thread = {
    id: randomUUID(),
    channelId: "fixture",
    connectionId: "agent",
    harness: "codex",
    sessionId: "native",
  };
  const run = store.newRun(thread, "fixture");
  store.db
    .prepare("UPDATE run_delivery SET bound=1 WHERE run_id=?")
    .run(run.id);
  const marked = (command) => ({
    [toolCommandMeta]: command,
    [toolApprovalMeta]: "preview",
  });
  const upstream = createServer(async (req, res) => {
    let raw = "";
    for await (const chunk of req) raw += chunk;
    const msg = JSON.parse(raw);
    const result = {
      tools: [
        {
          name: "issue_update",
          inputSchema: {
            type: "object",
            properties: {
              callId: { type: "string" },
              threadId: { type: "string" },
              status: { type: "string" },
              confirm_token: { type: "string" },
              reason: { type: "string" },
            },
            required: ["threadId", "callId"],
          },
          _meta: marked("projects.issue.update"),
        },
        {
          name: "pullRequest_addDataChanges",
          inputSchema: {
            type: "object",
            properties: {
              callId: { type: "string" },
              pullRequestId: { type: "string" },
              requestId: { type: "string" },
              dataChanges: { type: "array" },
              recordingProofs: { type: "object" },
            },
            required: ["pullRequestId", "requestId", "dataChanges", "callId"],
          },
          _meta: marked("pullRequest.addDataChanges"),
        },
        {
          name: "projects_pull_merge",
          inputSchema: {
            type: "object",
            properties: {
              callId: { type: "string" },
              pullId: { type: "string" },
              headSha: { type: "string" },
              confirm_token: { type: "string" },
              reason: { type: "string" },
            },
            required: ["pullId", "headSha", "callId"],
          },
          _meta: marked("projects.pull.merge"),
        },
      ],
    };
    res
      .writeHead(200, { "Content-Type": "application/json" })
      .end(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result }));
  });
  await new Promise((resolve) => upstream.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => upstream.close(resolve)));
  const effect = {
    threadId: "i1",
    mergePulls: [{ pullId: "p1", number: 7, headSha: "a".repeat(40) }],
  };
  const access = {
    delegate: async () => "live",
    call: async (_token, name, p) => {
      if (name === "agentRun.previewAction") {
        if (p.command === "projects.issue.update" && !p.input.confirm_token)
          throw new LocalError(
            "confirmation_required",
            "This action can't be undone.",
            409,
            undefined,
            { confirm_token: "tok-issue-1", effect },
          );
        return {
          inputHash: "2".repeat(64),
          effect,
          group: "issues_prs",
          requiresApproval: true,
        };
      }
      return { ok: name, status: p.status };
    },
    human: async (_name, p) => ({ decision: p.decision }),
  };
  let card;
  const actions = new IssueActions(store, thread, run, access, () => card?.());
  const proxy = await openRunMcp(
    { url: `http://127.0.0.1:${upstream.address().port}`, token: "server" },
    actions,
  );
  t.after(() => proxy.close());
  const send = async (id, method, params) => {
    const response = await fetch(proxy.mcp.url, {
      method: "POST",
      headers: {
        authorization: `Bearer ${proxy.mcp.token}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({ id, jsonrpc: "2.0", method, params }),
    });
    return (await response.json()).result;
  };
  const { tools } = await send(1, "tools/list", {});
  const byName = Object.fromEntries(tools.map((tool) => [tool.name, tool]));
  assert.equal(
    byName.pullRequest_addDataChanges.inputSchema.properties.recordingProofs,
    undefined,
  );
  assert.equal(
    byName.projects_pull_merge.inputSchema.properties.callId,
    undefined,
  );

  const first = await send(2, "tools/call", {
    name: "issue_update",
    arguments: { threadId: "i1", status: "completed" },
  });
  assert.equal(first.isError, true);
  assert.equal(
    JSON.parse(first.content[0].text).error.confirm_token,
    "tok-issue-1",
  );

  const waiting = new Promise((resolve) => {
    card = resolve;
  });
  const second = send(3, "tools/call", {
    name: "issue_update",
    arguments: {
      threadId: "i1",
      status: "completed",
      confirm_token: "tok-issue-1",
      reason: "Owner asked to complete the issue and merge its PR.",
    },
  });
  await waiting;
  const [request] = actions.cards();
  assert.equal(request.params.command, "projects.issue.update");
  assert.equal(
    request.params.reason,
    "Owner asked to complete the issue and merge its PR.",
  );
  assert.equal(request.params.confirmToken, "tok-issue-1");
  await actions.respond({
    runId: run.id,
    requestId: request.requestId,
    responseId: randomUUID(),
    result: { decision: "allow" },
  });
  assert.deepEqual(JSON.parse((await second).content[0].text), {
    ok: "projects.issue.update",
    status: "completed",
  });
});
