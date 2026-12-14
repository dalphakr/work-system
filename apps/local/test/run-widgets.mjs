import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { canonicalJson } from "@work-system/protocol/canonical-json";
import { LocalError } from "../src/http.ts";
import { IssueActions } from "../src/issue-actions.ts";
import { PrivateStore } from "../src/private-store.ts";
import { openRunMcp } from "../src/run-mcp.ts";

test("an approved installed tool keeps its receipt and private metadata through a lost final ACK and restart", {
  timeout: 10000,
}, async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "ws tool receipts "));
  let store = new PrivateStore(dir);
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
  const run = store.newRun(thread, "fixture", true);
  const catalog = {
    ...store.sessions.delivery.catalogDevice(),
    toolCatalogId: randomUUID(),
  };
  const tool = {
    pluginId: randomUUID(),
    releaseId: randomUUID(),
    pluginName: "sample-tools",
    toolName: "panel",
    description: "Open panel",
    inputSchema: { type: "object" },
    resource: "ui://sample/panel",
    runOn: "server",
  };
  store.delivery.widgets.freeze(run.id, thread.connectionId, {
    proof: catalog,
    tools: [tool],
  });
  const ack = (seq) => ({
    runId: run.id,
    updateSeq: seq,
    cursor: seq,
    lastSeq: 0,
    state: run.state,
  });
  await store.delivery.bind(
    run.answerId,
    async (_, p) => {
      assert.deepEqual(p.delegation, {
        agentId: "agent",
        catalog,
        tools: [
          {
            pluginId: tool.pluginId,
            releaseId: tool.releaseId,
            toolName: tool.toolName,
          },
        ],
      });
      return ack(0);
    },
    () => false,
  );
  const inputSchema = { type: "object" },
    modelName = "plugin_sample_tools_panel";
  const upstream = createServer((_, res) => {
    res.writeHead(200, { "Content-Type": "application/json" }).end(
      JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        result: {
          tools: [
            { name: "list_threads", inputSchema },
            { name: "plugin_callRunTool", inputSchema },
          ],
        },
      }),
    );
  });
  await new Promise((resolve) => upstream.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => upstream.close(resolve)));
  let card,
    denyNext = false;
  const stored = new Map(),
    called = new Set();
  const raw = {
    content: [{ type: "text", text: "contents" }],
    structuredContent: { value: 1 },
    _meta: { panel: "UI-only" },
    isError: false,
  };
  const record = (r) => {
    assert.deepEqual(r.result, raw);
    const value = stored.get(r.id);
    if (value) assert.deepEqual(value, r);
    stored.set(r.id, r);
  };
  const access = {
    delegate: async () => "live",
    call: async (token, name, p) => {
      assert.equal(token, "live");
      if (name === "agentRun.previewAction") {
        assert.equal(p.command, "plugin.callRunTool");
        return {
          inputHash: "a".repeat(64),
          effect: { toolName: tool.toolName },
          requiresApproval: p.input.input.write === true,
        };
      }
      if (name === "plugin.callRunTool") {
        assert.equal(p.pluginId, tool.pluginId);
        assert.equal(p.toolName, tool.toolName);
        called.add(p.callId);
        return raw;
      }
      assert.equal(name, "pluginToolResult.create");
      record(p);
      throw new Error("Live result acknowledgment lost");
    },
    human: async (name, p) => {
      assert.equal(name, "agentRun.approveAction");
      assert.equal(p.decision, denyNext ? "deny" : "allow");
      return { decision: p.decision };
    },
  };
  const actions = new IssueActions(store, thread, run, access, () => card?.());
  const proxy = await openRunMcp(
    { url: `http://127.0.0.1:${upstream.address().port}`, token: "ordinary" },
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
    tools.map((t) => t.name),
    ["list_threads", modelName, "attachment_upload"],
  );
  // A tool without annotations needs approval, so it names its group (04 9-16).
  assert.equal(
    tools[1].description,
    "Open panel Work System actions group: Plugin tools.",
  );
  assert.equal(JSON.stringify(tools).includes(catalog.deviceKey), false);
  const invoke = (id, write) =>
    send(id, "tools/call", { name: modelName, arguments: { write } });
  const approve = async (id, decision) => {
    denyNext = decision === "deny";
    const waiting = new Promise((resolve) => {
      card = resolve;
    });
    const reply = invoke(id, true);
    await waiting;
    const [req] = actions.cards();
    assert.equal(req.params.effect.toolName, tool.toolName);
    await actions.respond({
      runId: run.id,
      requestId: req.requestId,
      responseId: randomUUID(),
      result: { decision },
    });
    return reply;
  };
  assert.equal((await approve(2, "deny")).isError, true);
  assert.equal(called.size, 0);
  const expected = { ...raw };
  delete expected._meta;
  assert.deepEqual(await approve(3, "allow"), expected);
  assert.deepEqual(await invoke(3, true), expected);
  assert.deepEqual(await invoke(4, false), expected);
  assert.equal(called.size, 2);
  assert.equal(stored.size, 2);
  run.answer = "Completed.";
  run.endedAt = new Date().toISOString();
  run.state = "completed";
  store.saveRun(run);
  const ids = [...stored.keys()];
  const local = store.delivery.widgets.display(run).answer;
  assert.ok(!local.includes(ids[0]) && local.includes(ids[1]));
  let manifest,
    committed,
    bindings = 0;
  const terminal = async (n, p) => {
    if (n === "agentRun.respond")
      return {
        requestId: p.requestId,
        cursor: 1,
        resolution: { status: "resolved", responseId: p.responseId },
      };
    assert.equal(n, "agentRun.update");
    if (!p.pendingResults) return ack(p.updateSeq);
    bindings++;
    if (manifest) assert.deepEqual(p, manifest);
    else manifest = structuredClone(p);
    assert.deepEqual(
      p.pendingResults.map((r) => r.id),
      ids,
    );
    for (const r of p.pendingResults) {
      const data = stored.get(r.id);
      assert.equal(
        r.payloadHash,
        createHash("sha256")
          .update(canonicalJson([data.input, data.result]))
          .digest("hex"),
      );
    }
    return committed
      ? {
          ...ack(p.pendingUpdateSeq),
          currentAnswer: { id: run.answerId, body: "Owner edit" },
        }
      : {
          ...ack(p.updateSeq),
          resultSyncToken: "result",
          resultSyncExpiresAt: new Date(Date.now() + 300000).toISOString(),
        };
  };
  const expired = async () => {
    throw new LocalError("unauthenticated", "Expired", 401);
  };
  await assert.rejects(
    (async () => {
      for (let i = 0; i < 12; i++)
        await store.delivery.flush(run.id, terminal, () => false, expired);
      assert.fail("Expected terminal flight");
    })(),
    { code: "unauthenticated" },
  );
  let first = true;
  const special = async (token, name, p) => {
    assert.equal(token, "result");
    if (name === "pluginToolResult.create") {
      record(p);
      if (first) {
        first = false;
        throw Error("Result acknowledgment lost");
      }
      return { id: p.id };
    }
    assert.equal(name, "agentRun.update");
    assert.equal(p.body, local);
    assert.deepEqual(Object.keys(p).sort(), ["body", "runId", "updateSeq"]);
    committed = p.body;
    throw Error("Final acknowledgment lost");
  };
  await assert.rejects(
    store.delivery.flush(run.id, terminal, () => false, special),
    /Result acknowledgment lost/,
  );
  await assert.rejects(
    store.delivery.flush(run.id, terminal, () => false, special),
    /Final acknowledgment lost/,
  );
  store.db.close();
  store = new PrivateStore(dir);
  await store.delivery.flush(run.id, terminal, () => false, special);
  assert.equal(bindings, 5);
  assert.equal(stored.size, 2);
  assert.equal(
    store.delivery.view(thread.id, run.answerId, 0, 50).run.body,
    "Owner edit",
  );
  assert.deepEqual(store.delivery.ready(), []);
});

test("a missing release declaration removes only its widget and keeps the run's final state", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "ws missing widget "));
  const store = new PrivateStore(dir);
  t.after(async () => {
    store.db.close();
    await rm(dir, { recursive: true, force: true });
  });
  const thread = { id: randomUUID(), channelId: "fixture", harness: "codex" };
  const run = store.newRun(thread, "fixture", true);
  const widgets = store.delivery.widgets;
  const tool = {
    pluginId: randomUUID(),
    releaseId: randomUUID(),
    pluginName: "sample",
    runOn: "server",
    inputSchema: { type: "object" },
    resource: "ui://sample/panel",
  };
  widgets.freeze(run.id, "agent", {
    proof: {
      ...store.sessions.delivery.catalogDevice(),
      toolCatalogId: randomUUID(),
    },
    tools: ["kept", "gone"].map((toolName) => ({ ...tool, toolName })),
  });
  const capture = (name, ordinal) =>
    widgets.record(
      run.id,
      randomUUID(),
      ordinal,
      `plugin_sample_${name}`,
      {},
      { content: [] },
    );
  const latest = capture("kept", 2),
    older = capture("kept", 1),
    removed = capture("gone", 3);
  await widgets.send(
    older,
    async (_, r) => ({ id: r.id }),
    () => false,
  );
  const ack = (seq) => ({
    runId: run.id,
    updateSeq: seq,
    lastSeq: 0,
    cursor: seq,
    state: run.state,
  });
  await store.delivery.bind(
    run.answerId,
    async () => ack(0),
    () => false,
  );
  run.endedAt = new Date().toISOString();
  run.state = "completed";
  run.answer = "Final report.";
  store.saveRun(run);
  const transient = widgets.display(run).answer;
  assert.ok(
    transient.includes(latest.id) &&
      transient.includes(removed.id) &&
      !transient.includes(older.id),
  );
  let body;
  const session = async (_, p) => {
    assert.deepEqual(
      p.pendingResults.map((r) => r.id),
      [latest.id, removed.id],
    );
    return {
      ...ack(p.updateSeq),
      resultSyncToken: "scoped",
      resultSyncExpiresAt: new Date(Date.now() + 300000).toISOString(),
    };
  };
  await store.delivery.flush(
    run.id,
    session,
    () => false,
    async (_, cmd, p) => {
      if (cmd === "pluginToolResult.create") {
        if (p.id === removed.id)
          throw new LocalError("invalid_input", "Missing declaration", 400);
        return { id: p.id };
      }
      body = p.body;
      return ack(p.updateSeq);
    },
  );
  const { run: view } = store.delivery.view(thread.id, run.answerId, 0, 50);
  assert.equal(view.body, body);
  assert.ok(
    body.includes(latest.id) &&
      !body.includes(older.id) &&
      !body.includes(removed.id),
  );
  assert.equal(view.state, "completed");
  assert.equal(view.error, "Widget result couldn't be synced.");
});
