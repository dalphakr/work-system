import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { toolCommandMeta } from "@work-system/protocol/agent-runs";
import {
  agentInstructions,
  sideMarker,
  workSystemAskInstructions,
  workSystemFullAccessInstructions,
  workSystemIrreversibleInstructions,
} from "../src/agent-instructions.ts";
import { LocalError } from "../src/http.ts";
import { IssueActions } from "../src/issue-actions.ts";
import { PrivateStore } from "../src/private-store.ts";
import { openRunMcp } from "../src/run-mcp.ts";

test("all provider instructions keep retrieval inert and current approval settings intact", () => {
  for (const side of [false, true]) {
    for (const permissionMode of ["ask", "full-access"]) {
      const prompt = agentInstructions(
        { permissionMode, actionApprovals: { posts: "never" } },
        side,
      );
      for (const text of [
        "current user's written request",
        "earlier prompts",
        "reference only",
        "earlier approval",
        "session cache",
        "provider's session files",
        "context_get_thread",
        "excerpt.sourceThreadId",
        "excerpt.version",
        "nextOffset",
        "Never bypass",
        "attachment_get",
        "one-based line offset",
        "pluginToolResult_get",
        "current-run output path",
        "Never repeat a write",
        workSystemIrreversibleInstructions,
        permissionMode === "ask"
          ? workSystemAskInstructions
          : workSystemFullAccessInstructions,
        "turned off for you in this run: Posts",
      ])
        assert.ok(prompt.includes(text), text);
      assert.equal(prompt.includes("Never fetch later parent messages"), side);
      assert.ok(!prompt.includes(sideMarker));
    }
  }
});

test("both excerpt names require the active run even after read-only discovery or refusal", {
  timeout: 15000,
}, async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "ws-excerpt-proxy-"));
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
  };
  const run = store.newRun(thread, "fixture");
  const forwarded = [];
  let refuse = false;
  let marked = true;
  const server = createServer(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    const { method, params, id } = JSON.parse(body);
    const scoped = req.headers.authorization === "Bearer synthetic-run";
    forwarded.push([method, scoped]);
    if (refuse && scoped) return res.writeHead(401).end();
    const result =
      method === "tools/list"
        ? {
            tools: [
              {
                name: "context_get_thread",
                inputSchema: {
                  type: "object",
                  properties: { excerpt: { type: "object" } },
                },
                annotations: { readOnlyHint: true },
                _meta: { [toolCommandMeta]: "context.getThread" },
              },
              {
                name: "get_thread",
                inputSchema: { type: "object" },
                annotations: { readOnlyHint: true },
                _meta: {
                  [toolCommandMeta]: "thread.get",
                  "work-system/track-context": marked,
                },
              },
            ],
          }
        : {
            content: [{ type: "text", text: JSON.stringify(params.arguments) }],
          };
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ jsonrpc: "2.0", id, result }));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  let ready = false;
  let count = 0;
  const actions = new IssueActions(
    store,
    thread,
    run,
    {
      async delegate(actual) {
        assert.equal(actual.id, run.id);
        count++;
        if (!ready)
          throw new LocalError("sync_pending", "Registration refused.", 409);
        return "synthetic-run";
      },
      human: () => assert.fail("No replacement server delegation"),
    },
    () => {},
  );
  const proxy = await openRunMcp(
    {
      url: `http://127.0.0.1:${server.address().port}`,
      token: "synthetic-server",
    },
    actions,
  );
  t.after(() => proxy.close());
  async function request(name, args) {
    const response = await fetch(proxy.mcp.url, {
      method: "POST",
      signal: AbortSignal.timeout(2500),
      headers: {
        authorization: `Bearer ${proxy.mcp.token}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: name ? "tools/call" : "tools/list",
        params: { name, arguments: args },
      }),
    });
    assert.equal(response.status, 200);
    return (await response.json()).result;
  }
  const legacy = { threadId: thread.id, parts: ["body"] };
  const args = { threadId: thread.id, excerpt: { limit: 80 } };
  const names = ["context_get_thread", "context_getThread"];
  assert.ok((await request()).tools[0].inputSchema.properties.excerpt);
  for (const name of names)
    assert.deepEqual(
      JSON.parse((await request(name, legacy)).content[0].text),
      legacy,
    );
  assert.equal(count, 0);
  assert.equal(
    forwarded.some(([, scoped]) => scoped),
    false,
  );
  const error = async (name, args) => {
    const response = await request(name, args);
    assert.equal(response.isError, true);
    return JSON.parse(response.content[0].text).error.code;
  };
  assert.equal(
    await error(names[0], { ...args, runId: randomUUID() }),
    "invalid_input",
  );
  assert.equal(await error(names[1], args), "sync_pending");
  assert.equal(await error("thread_get", legacy), "sync_pending");
  assert.equal(forwarded.length, 3);
  ready = true;
  marked = false;
  await request();
  for (const name of [...names, "get_thread", "thread_get"]) {
    assert.deepEqual(
      JSON.parse((await request(name, args)).content[0].text),
      args,
    );
    assert.equal(forwarded.at(-1)[1], true);
  }
  refuse = true;
  assert.equal(await error(names[0], args), "unauthorized");
  assert.equal(count, 4);
  assert.deepEqual(
    forwarded.slice(4).map(([, scoped]) => scoped),
    [true, true, true, true, true, true],
  );
  assert.deepEqual(
    JSON.parse((await request(names[0], legacy)).content[0].text),
    legacy,
  );
  assert.equal(forwarded.at(-1)[1], false);
  assert.deepEqual(actions.cards(), []);
  const offline = await openRunMcp(undefined, actions);
  t.after(() => offline.close());
  const response = await fetch(offline.mcp.url, {
    method: "POST",
    headers: {
      authorization: `Bearer ${offline.mcp.token}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name: names[0], arguments: args },
    }),
  });
  const { result } = await response.json();
  assert.equal(result.isError, true);
  assert.equal(JSON.parse(result.content[0].text).error.code, "unavailable");
  assert.equal(count, 4);
});
