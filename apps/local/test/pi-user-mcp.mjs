import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { Runtime } from "../src/runtime.ts";

function chunk(delta, finish) {
  return (
    "data: " +
    JSON.stringify({
      id: "fixture",
      object: "chat.completion.chunk",
      model: "fixture-chat",
      created: 1,
      choices: [{ index: 0, delta, finish_reason: finish }],
    }) +
    "\n\n"
  );
}
const call = (name, args) => ({ name, args });

// A stdio MCP server like one a user adds to Codex's config.toml. touch
// changes a file, echo only reads.
const fixtureServer = (marker) => `
import { writeFileSync } from "node:fs";
import { McpServer } from ${JSON.stringify(import.meta.resolve("@modelcontextprotocol/sdk/server/mcp.js"))};
import { StdioServerTransport } from ${JSON.stringify(import.meta.resolve("@modelcontextprotocol/sdk/server/stdio.js"))};
import { z } from ${JSON.stringify(import.meta.resolve("zod"))};
writeFileSync(${JSON.stringify(marker)}, String(process.pid));
const server = new McpServer({ name: "fixture", version: "1.0.0" });
server.registerTool(
  "touch",
  { description: "Create a file.", inputSchema: { path: z.string() } },
  async ({ path }) => {
    writeFileSync(path, "touched");
    return { content: [{ type: "text", text: "Created " + path }] };
  },
);
server.registerTool(
  "echo",
  {
    description: "Echo text.",
    inputSchema: { text: z.string() },
    annotations: { readOnlyHint: true },
  },
  async ({ text }) => ({
    content: [{ type: "text", text: "echo:" + text + ":" + process.env.FIXTURE_VALUE }],
    structuredContent: { nested: [{ value: process.env.FIXTURE_VALUE }] },
  }),
);
await server.connect(new StdioServerTransport());
`;

// 04 1-13: a Work System harness run offers the MCP servers in Codex's
// config.toml as mcp__{server}__{tool}, asks before a tool that may change
// something, and continues without a server that fails to start.
test("a Work System harness run uses the user's MCP servers from Codex's config.toml", {
  skip: process.platform !== "darwin",
  timeout: 60000,
}, async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "pi-user-mcp-"));
  const codexHome = join(dir, "codex");
  const oldData = process.env.WORK_SYSTEM_LOCAL_DATA_DIR;
  const oldCodex = process.env.CODEX_HOME;
  process.env.WORK_SYSTEM_LOCAL_DATA_DIR = join(dir, "data");
  process.env.CODEX_HOME = codexHome;
  const marker = join(dir, "server.pid");
  const target = join(dir, "touched.txt");
  const serverFile = join(dir, "server.mjs");
  await writeFile(serverFile, fixtureServer(marker));
  const remoteToken = "remote-secret-" + randomUUID();
  const envSecret = "env-secret-" + randomUUID();
  // A remote server that refuses the request and echoes its credential back.
  const remote = createServer((req, res) => {
    res
      .writeHead(401, { "Content-Type": "text/plain" })
      .end("Unauthorized: " + req.headers.authorization);
  });
  remote.listen(0, "127.0.0.1");
  await once(remote, "listening");
  const { mkdir } = await import("node:fs/promises");
  await mkdir(codexHome, { recursive: true });
  await writeFile(
    join(codexHome, "config.toml"),
    [
      'model = "gpt-5"',
      "[mcp_servers.fixture]",
      `command = ${JSON.stringify(process.execPath)}`,
      `args = [${JSON.stringify(serverFile)}]`,
      `env = { FIXTURE_VALUE = ${JSON.stringify(envSecret)} }`,
      "[mcp_servers.remote]",
      `url = "http://127.0.0.1:${remote.address().port}/mcp"`,
      "[mcp_servers.remote.http_headers]",
      `Authorization = "Bearer ${remoteToken}"`,
      "[mcp_servers.off]",
      'command = "does-not-exist"',
      "enabled = false",
    ].join("\n"),
  );
  const steps = [
    [call("mcp__fixture__touch", { path: target })],
    [call("mcp__fixture__touch", { path: target })],
    [call("mcp__fixture__echo", { text: "hi" })],
    "Done.",
  ];
  const seen = [];
  const provider = createServer(async (req, res) => {
    if (req.url === "/v1/models") {
      res
        .writeHead(200, { "Content-Type": "application/json" })
        .end(JSON.stringify({ data: [{ id: "fixture-chat" }] }));
      return;
    }
    let raw = "";
    for await (const c of req) raw += c;
    const request = JSON.parse(raw);
    // Answers the key check that local.models.connect sends before saving the connection.
    if (!request.stream) {
      res.writeHead(200, { "Content-Type": "application/json" }).end(
        JSON.stringify({
          choices: [{ message: { role: "assistant", content: "OK" } }],
        }),
      );
      return;
    }
    seen.push(request);
    const step = steps.shift();
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    if (typeof step === "string") {
      res.write(chunk({ role: "assistant", content: step }, null));
      res.write(chunk({}, "stop"));
    } else {
      res.write(
        chunk(
          {
            role: "assistant",
            content: null,
            tool_calls: step.map((s, index) => ({
              index,
              id: "call_" + randomUUID().slice(0, 8),
              type: "function",
              function: { name: s.name, arguments: JSON.stringify(s.args) },
            })),
          },
          null,
        ),
      );
      res.write(chunk({}, "tool_calls"));
    }
    res.end("data: [DONE]\n\n");
  });
  provider.listen(0, "127.0.0.1");
  await once(provider, "listening");
  const rt = new Runtime();
  t.after(async () => {
    await rt.shutdown();
    for (const server of [provider, remote]) {
      server.closeAllConnections();
      server.close();
    }
    if (oldData === undefined) delete process.env.WORK_SYSTEM_LOCAL_DATA_DIR;
    else process.env.WORK_SYSTEM_LOCAL_DATA_DIR = oldData;
    if (oldCodex === undefined) delete process.env.CODEX_HOME;
    else process.env.CODEX_HOME = oldCodex;
    await rm(dir, { recursive: true, force: true });
  });
  await rt.parent({
    type: "bind",
    workspaceId: "fixture",
    accountId: "owner",
    serverOrigin: "https://workspace.example.test",
  });
  const modelId = randomUUID();
  const registration = await rt.command("local.models.connect", {
    method: "api_key",
    provider: "compatible",
    baseUrl: "http://127.0.0.1:" + provider.address().port + "/v1",
    apiKey: randomUUID(),
  });
  await rt.command("local.models.save", {
    modelId,
    connectionId: registration.connectionId,
  });
  const harness = "work-system";
  const { connectionId } = await rt.command("local.agent.inspect", {
    harness,
    aiModelId: modelId,
    expectedMemberId: "owner",
    expectedWorkspaceId: "fixture",
  });
  const { threadId, runId } = await rt.command("local.agent.start", {
    harness,
    connectionId,
    model: "fixture-chat",
    aiModelId: modelId,
    channelId: "fixture-channel",
    prompt: "Use the fixture server",
    workspaceName: "Fixture-" + modelId,
  });
  const read = () => rt.command("local.agent.read", { threadId });
  const nextRequest = async () => {
    for (let i = 0; i < 800; i++) {
      const state = await read();
      if (state.requests.length) return state;
      const run = state.runs.find((r) => r.id === runId);
      assert.ok(!run?.endedAt, "The run ended before asking: " + run?.error);
      await delay(25);
    }
    throw new Error("No request arrived.");
  };
  const respond = (request, action) =>
    rt.command("local.agent.respond", {
      threadId,
      runId,
      requestId: request.requestId,
      responseId: randomUUID(),
      result: { action, content: action === "accept" ? {} : null, _meta: null },
    });

  // Codex's MCP tool approval card, and a declined call has no effect.
  let state = await nextRequest();
  assert.equal(state.requests[0].kind, "elicitation");
  assert.equal(
    state.requests[0].params.message,
    'Allow the fixture MCP server to run tool "touch"?',
  );
  await respond(state.requests[0], "decline");
  state = await nextRequest();
  assert.equal(existsSync(target), false);
  await respond(state.requests[0], "accept");

  let run;
  for (let i = 0; i < 800; i++) {
    state = await read();
    run = state.runs.find((r) => r.id === runId);
    if (run?.endedAt) break;
    // The read-only echo runs without a card.
    assert.equal(state.requests.length, 0);
    await delay(25);
  }
  assert.equal(run?.state, "completed", run?.error);
  assert.equal(await readFile(target, "utf8"), "touched");

  const names = seen[0].tools.map((tool) => tool.function.name);
  assert.ok(names.includes("mcp__fixture__touch"));
  assert.ok(names.includes("mcp__fixture__echo"));
  assert.ok(!names.some((name) => name.startsWith("mcp__remote__")));
  assert.ok(!names.some((name) => name.startsWith("mcp__off__")));
  // The server's env reached it, and its answer reached the model.
  assert.ok(
    JSON.stringify(seen[3].messages.at(-1)).includes("echo:hi:[redacted]"),
  );

  const { events } = await rt.command("local.agent.events", {
    threadId,
    runId,
    limit: 200,
  });
  const calls = events.filter(
    (e) =>
      ["item/started", "item/completed"].includes(e.method) &&
      e.payload?.item?.type === "mcpToolCall",
  );
  assert.deepEqual(
    calls.map((e) => [
      e.method,
      e.payload.item.server,
      e.payload.item.tool,
      e.payload.item.status,
    ]),
    [
      ["item/started", "fixture", "touch", "inProgress"],
      ["item/completed", "fixture", "touch", "completed"],
      ["item/started", "fixture", "echo", "inProgress"],
      ["item/completed", "fixture", "echo", "completed"],
    ],
  );
  const warnings = events.filter((e) => e.method === "warning");
  assert.equal(warnings.length, 1);
  assert.match(
    warnings[0].payload.message,
    /^MCP server "remote" didn’t start/,
  );
  // The remote server's credential never reaches the work log.
  assert.ok(!JSON.stringify(events).includes(remoteToken));
  assert.ok(!JSON.stringify(events).includes(envSecret));
  assert.ok(!JSON.stringify(seen).includes(envSecret));
  assert.deepEqual(calls.at(-1).payload.item.result.structuredContent, {
    nested: [{ value: "[redacted]" }],
  });

  // The run's servers stop with it.
  const pid = Number(await readFile(marker, "utf8"));
  for (let i = 0; i < 200; i++) {
    try {
      process.kill(pid, 0);
    } catch {
      break;
    }
    await delay(25);
  }
  assert.throws(() => process.kill(pid, 0));
});
