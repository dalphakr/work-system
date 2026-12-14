import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { serve } from "@hono/node-server";
import { Hono } from "hono";
import { commandTextResponse } from "../src/command-stream.ts";
import { complete } from "../src/modules/account/model-provider.ts";
import { sampleText } from "../src/modules/account/server-codex/index.ts";
import { CommandError } from "../src/registry.ts";

test("provider SSE reaches the HTTP consumer before completion and Stop cancels the upstream", {
  timeout: 20000,
}, async (t) => {
  let release, closed;
  const upstreamClosed = new Promise((r) => {
    closed = r;
  });
  const waiting = new Promise((r) => {
    release = r;
  });
  const provider = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks));
    assert.equal(body.stream, true);
    assert.equal(body.tools, undefined);
    res.writeHead(200, { "content-type": "text/event-stream" });
    const send = (d) => res.write(`data: ${JSON.stringify(d)}\r\n\r\n`);
    if (req.url === "/messages") {
      send({ type: "message_start", message: { usage: { input_tokens: 8 } } });
      send({
        type: "content_block_delta",
        delta: { type: "text_delta", text: "안녕" },
      });
      send({ type: "message_delta", usage: { output_tokens: 3 } });
      send({ type: "message_stop" });
      res.end();
      return;
    }
    const prompt = body.messages[0].content;
    send({ choices: [{ delta: { content: "첫 " } }] });
    if (prompt === "stop") {
      res.once("close", closed);
      return;
    }
    if (prompt === "bad") {
      send({ choices: [{ delta: { tool_calls: [{}] } }] });
      res.end();
      return;
    }
    await waiting;
    send({ choices: [{ delta: { content: "문장" } }] });
    send({ choices: [], usage: { prompt_tokens: 4, completion_tokens: 2 } });
    res.end("data: [DONE]\n\n");
  });
  provider.listen(0, "127.0.0.1");
  await once(provider, "listening");
  t.after(() => {
    provider.closeAllConnections();
    return new Promise((r) => provider.close(r));
  });
  const creds = {
    baseUrl: `http://127.0.0.1:${provider.address().port}`,
    apiKey: "synthetic",
  };
  const app = new Hono();
  app.onError((e, c) => c.json({ error: { code: e.code } }, e.status));
  app.get("/:mode", (c) => {
    const mode = c.req.param("mode");
    const ctrl = new AbortController();
    c.env.outgoing.once("close", () => ctrl.abort());
    return commandTextResponse(
      async (stream) => {
        if (mode === "denied")
          throw new CommandError("forbidden", "Not permitted.", 403);
        const result = await complete(
          "openai",
          creds,
          "fixture",
          mode,
          stream.signal,
          stream.write,
        );
        return { description: result.text };
      },
      ctrl.signal,
      new Headers(),
    );
  });
  const frontend = serve({ fetch: app.fetch, hostname: "127.0.0.1", port: 0 });
  await once(frontend, "listening");
  t.after(() => {
    frontend.closeAllConnections();
    return new Promise((r) => frontend.close(r));
  });
  const url = `http://127.0.0.1:${frontend.address().port}/`;
  const denied = await fetch(`${url}denied`);
  assert.equal(denied.status, 403);
  assert.equal((await denied.json()).error.code, "forbidden");
  const first = await fetch(`${url}normal`);
  const reader = first.body.pipeThrough(new TextDecoderStream()).getReader();
  assert.deepEqual(JSON.parse((await reader.read()).value), {
    type: "delta",
    text: "첫 ",
  });
  release();
  let rest = "";
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    rest += value;
  }
  assert.deepEqual(
    rest
      .trim()
      .split("\n")
      .map((s) => JSON.parse(s)),
    [
      { type: "delta", text: "문장" },
      { type: "done", result: { description: "첫 문장" } },
    ],
  );
  const bad = await (await fetch(`${url}bad`)).text();
  assert.equal(
    JSON.parse(bad.trim().split("\n").at(-1)).error.code,
    "model_unavailable",
  );
  const ctrl = new AbortController();
  const stopping = await fetch(`${url}stop`, { signal: ctrl.signal });
  await stopping.body.getReader().read();
  ctrl.abort();
  await upstreamClosed;
  const received = [];
  assert.deepEqual(
    await complete(
      "anthropic",
      creds,
      "fixture",
      "messages",
      undefined,
      async (s) => {
        received.push(s);
      },
    ),
    { text: "안녕", inputTokens: 8, outputTokens: 3 },
  );
  assert.deepEqual(received, ["안녕"]);
});

test("server Codex streams final text only, interrupts Stop and rejects tool items", {
  timeout: 15000,
}, async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "ws stream "));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const previous = process.env.WORK_SYSTEM_DATA_DIR,
    binary = process.env.WORK_SYSTEM_SERVER_CODEX_PATH;
  process.env.WORK_SYSTEM_DATA_DIR = dir;
  process.env.WORK_SYSTEM_SERVER_CODEX_PATH = fileURLToPath(
    new URL("./server-codex.fixture.mjs", import.meta.url),
  );
  t.after(() => {
    for (const [key, value] of [
      ["WORK_SYSTEM_DATA_DIR", previous],
      ["WORK_SYSTEM_SERVER_CODEX_PATH", binary],
    ]) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
  const home = join(
    dir,
    "server-codex",
    "subscriptions",
    "06c6ba29-0df4-4876-b236-7227c46122eb",
    "credentials",
  );
  await mkdir(home, { recursive: true });
  await writeFile(join(home, "fixture-login"), "confirmed");
  const pieces = [];
  assert.deepEqual(
    await sampleText(
      "06c6ba29-0df4-4876-b236-7227c46122eb",
      "fixture",
      "stream fixture",
      undefined,
      async (text) => {
        pieces.push(text);
      },
    ),
    { text: "First second.", inputTokens: 3, outputTokens: 2 },
  );
  assert.deepEqual(pieces, ["First ", "second."]);
  const ctrl = new AbortController();
  await assert.rejects(
    sampleText(
      "06c6ba29-0df4-4876-b236-7227c46122eb",
      "fixture",
      "stop fixture",
      ctrl.signal,
      async () => {
        ctrl.abort();
      },
    ),
  );
  assert.equal(
    await readFile(join(home, "fixture-interrupted"), "utf8"),
    "yes",
  );
  await assert.rejects(
    sampleText(
      "06c6ba29-0df4-4876-b236-7227c46122eb",
      "fixture",
      "tool fixture",
      undefined,
      async () => {},
    ),
    (e) => e.code === "model_unavailable",
  );
  await rm(join(home, "fixture-interrupted"));
  await assert.rejects(
    sampleText(
      "06c6ba29-0df4-4876-b236-7227c46122eb",
      "fixture",
      "completed tool fixture",
    ),
    { code: "model_unavailable" },
  );
  assert.equal(
    await readFile(join(home, "fixture-interrupted"), "utf8"),
    "yes",
  );
});

test("installed Codex offers zero tools to a loopback model with the server text configuration", {
  timeout: 20000,
}, async (t) => {
  const { Connection, serverBinary } = await import(
    "../src/modules/account/server-codex/rpc.ts"
  );
  const { textTurnConfig } = await import(
    "../src/modules/account/server-codex/text-turn.ts"
  );
  if (!(await serverBinary())) {
    t.skip("No installed Codex CLI");
    return;
  }
  const dir = await mkdtemp(join(tmpdir(), "ws official stream "));
  const old = process.env.WORK_SYSTEM_DATA_DIR;
  process.env.WORK_SYSTEM_DATA_DIR = dir;
  t.after(async () => {
    if (old === undefined) delete process.env.WORK_SYSTEM_DATA_DIR;
    else process.env.WORK_SYSTEM_DATA_DIR = old;
    await rm(dir, { recursive: true, force: true });
  });
  let inspect;
  const sent = new Promise((resolve) => {
    inspect = resolve;
  });
  const adapter = createServer(async (req, res) => {
    const parts = [];
    for await (const part of req) parts.push(part);
    let body;
    try {
      body = JSON.parse(Buffer.concat(parts));
    } catch {
      res.writeHead(404).end();
      return;
    }
    inspect(body.tools ?? []);
    res.writeHead(400).end();
  });
  adapter.listen(0, "127.0.0.1");
  await once(adapter, "listening");
  t.after(() => {
    adapter.closeAllConnections();
    return new Promise((r) => adapter.close(r));
  });
  const home = join(
    dir,
    "server-codex",
    "subscriptions",
    "06c6ba29-0df4-4876-b236-7227c46122eb",
    "credentials",
  );
  await mkdir(home, { recursive: true });
  await writeFile(
    join(home, "config.toml"),
    `model_provider="fixture"
[model_providers.fixture]
name="Fixture"
base_url="http://127.0.0.1:${adapter.address().port}/v1"
wire_api="responses"
[features]
responses_websockets=false
responses_websockets_v2=false
[analytics]
enabled=false
`,
  );
  const conn = await Connection.open("06c6ba29-0df4-4876-b236-7227c46122eb");
  try {
    const started = await conn.rpc("thread/start", {
      model: "gpt-5.4",
      modelProvider: "fixture",
      cwd: conn.cwd,
      ephemeral: true,
      environments: [],
      dynamicTools: [],
      selectedCapabilityRoots: [],
      approvalPolicy: "never",
      sandbox: "read-only",
      config: textTurnConfig,
    });
    await conn.rpc("turn/start", {
      threadId: started.thread.id,
      environments: [],
      input: [{ type: "text", text: "Fixture only." }],
      approvalPolicy: "never",
      sandboxPolicy: { type: "readOnly", networkAccess: false },
    });
    assert.deepEqual(await sent, []);
  } finally {
    conn.close();
    await conn.exited;
  }
});

test("server Codex admission is FIFO per registration and skips canceled work", async () => {
  const { withModelSlot } = await import(
    "../src/modules/account/server-codex/admission.ts"
  );
  const active = [];
  const order = [];
  function task(id, label, signal) {
    return withModelSlot(id, signal, async () => {
      order.push(label);
      await new Promise((resolve) => active.push(resolve));
    });
  }
  const ctrl = new AbortController();
  const first = task("a", 1),
    second = task("a", 2);
  const third = task("a", 3),
    canceled = task("a", 4, ctrl.signal),
    fifth = task("a", 5);
  const separate = task("b", 6);
  assert.deepEqual(order, [1, 2, 6]);
  ctrl.abort();
  await assert.rejects(canceled, { name: "AbortError" });
  active[1]();
  await second;
  assert.deepEqual(order, [1, 2, 6, 3]);
  active[0]();
  await first;
  assert.deepEqual(order, [1, 2, 6, 3, 5]);
  for (const release of active) release();
  await Promise.all([third, fifth, separate]);
});
