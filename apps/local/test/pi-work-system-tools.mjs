import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { providerSchema } from "../src/pi-work-system-tools.ts";
import { Runtime } from "../src/runtime.ts";

// 04 9-7 and 3-6: a Work System harness run calls the Work System MCP tools
// through the run bridge and records each call like Codex's mcpToolCall.
test("a Work System harness run calls a Work System tool and records it in the work log", {
  skip: process.platform !== "darwin",
  timeout: 30000,
}, async (t) => {
  const dir = await realpath(await mkdtemp(join(tmpdir(), "ws-pi-tools-")));
  const old = process.env.WORK_SYSTEM_LOCAL_DATA_DIR;
  process.env.WORK_SYSTEM_LOCAL_DATA_DIR = join(dir, "registration");
  const modelId = randomUUID(),
    projectId = randomUUID(),
    workspaceId = randomUUID(),
    repository = "fixture/pitools";
  const model = "fixture-tools";
  const requests = [];
  const chunk = (delta, finish_reason) =>
    "data: " +
    JSON.stringify({
      id: "fixture",
      model,
      created: 1,
      object: "chat.completion.chunk",
      choices: [
        { index: 0, delta: { role: "assistant", ...delta }, finish_reason },
      ],
    }) +
    "\n\n";
  const provider = createServer(async (req, res) => {
    if (req.url === "/v1/models") {
      res
        .writeHead(200, { "content-type": "application/json" })
        .end(JSON.stringify({ data: [{ id: model }] }));
      return;
    }
    const body = [];
    for await (const b of req) body.push(b);
    const current = JSON.parse(Buffer.concat(body).toString());
    // Answers the key check that local.models.connect sends before saving the connection.
    if (!current.stream) {
      res.writeHead(200, { "content-type": "application/json" }).end(
        JSON.stringify({
          choices: [{ message: { role: "assistant", content: "OK" } }],
        }),
      );
      return;
    }
    requests.push(current);
    res.writeHead(200, { "content-type": "text/event-stream" });
    const last = current.messages.at(-1);
    const discover = last.role !== "tool";
    if (discover || last.tool_call_id === "call_search") {
      res.write(
        chunk(
          {
            tool_calls: [
              {
                index: 0,
                id: discover ? "call_search" : "call_location",
                type: "function",
                function: discover
                  ? {
                      name: "tool_search",
                      arguments: JSON.stringify({ query: "현재 작업 위치" }),
                    }
                  : { name: "context_get_location", arguments: "{}" },
              },
            ],
          },
          "tool_calls",
        ),
      );
    } else {
      res.write(chunk({ content: "Located" }, null));
      res.write(chunk({ content: "" }, "stop"));
    }
    res.end("data: [DONE]\n\n");
  });
  provider.listen(0, "127.0.0.1");
  await once(provider, "listening");
  // The server answers only the account and project checks, so the run's
  // bridge answers the local tools without the server's MCP.
  const service = createServer(async (req, res) => {
    for await (const _ of req);
    const name = req.url.split("/").at(-1);
    const value =
      name === "me.get"
        ? {
            member: { id: "alice", name: "alice", email: "alice@example.test" },
            workspace: { id: workspaceId },
          }
        : name === "projects.get"
          ? {
              id: projectId,
              repository,
              role: "member",
              access: "granted",
              archived: false,
            }
          : undefined;
    res
      .writeHead(value ? 200 : 503, { "Content-Type": "application/json" })
      .end(
        JSON.stringify(
          value ?? {
            error: { code: "unavailable", message: "fixture offline" },
          },
        ),
      );
  });
  service.listen(0, "127.0.0.1");
  await once(service, "listening");
  const rt = new Runtime();
  t.after(async () => {
    try {
      await rt.command("local.models.remove", { modelId });
    } finally {
      await rt.shutdown();
      for (const server of [provider, service]) {
        server.closeAllConnections();
        server.close();
      }
      if (old === undefined) delete process.env.WORK_SYSTEM_LOCAL_DATA_DIR;
      else process.env.WORK_SYSTEM_LOCAL_DATA_DIR = old;
      await rm(dir, { recursive: true, force: true });
    }
  });
  await rt.parent({
    type: "bind",
    accountId: "alice",
    workspaceId,
    sessionCookie: "qa=alice",
    serverOrigin: `http://127.0.0.1:${service.address().port}`,
  });
  const repo = join(dir, "repo");
  execFileSync("git", ["init", "-q", "-b", "main", repo]);
  execFileSync("git", [
    "-C",
    repo,
    "remote",
    "add",
    "origin",
    `https://github.com/${repository}.git`,
  ]);
  await rt.command("local.connectFolder", {
    projectId,
    repository,
    method: "existing",
    defaultBranch: "main",
    ...(await rt.projects.grant(repo)),
  });
  const scope = { expectedWorkspaceId: workspaceId, expectedMemberId: "alice" };
  const reg = await rt.command("local.models.connect", {
    provider: "compatible",
    method: "api_key",
    apiKey: randomUUID(),
    baseUrl: `http://127.0.0.1:${provider.address().port}/v1`,
  });
  await rt.command("local.models.save", {
    modelId,
    connectionId: reg.connectionId,
  });
  const { connectionId } = await rt.command("local.agent.inspect", {
    ...scope,
    harness: "work-system",
    aiModelId: modelId,
  });
  const choice = {
    harness: "work-system",
    connectionId,
    aiModelId: modelId,
    model,
  };
  await rt.command("local.agent.registrations.add", {
    ...scope,
    agent: { ...choice, prefix: "Work System", alias: "Fixture", efforts: [] },
  });
  const turn = await rt.command("local.agent.start", {
    ...scope,
    ...choice,
    channelId: randomUUID(),
    projectId,
    prompt: "Where does this run work?",
  });
  let run;
  for (let i = 0; i < 400; i++) {
    run = (
      await rt.command("local.agent.read", { threadId: turn.threadId })
    ).runs.find((r) => r.id === turn.runId);
    if (run?.endedAt) break;
    await delay(25);
  }
  assert.equal(run.state, "completed", run.error);
  assert.equal(run.answer, "Located");

  // Even the offline bridge has dozens of tools. Load just the selected one.
  const names = (request) => request.tools.map((tool) => tool.function.name);
  const first = names(requests[0]);
  assert.ok(first.includes("tool_search") && first.includes("read"));
  assert.ok(!first.includes("context_get_location"));
  assert.equal(new Set(first).size, first.length);
  assert.deepEqual(names(requests[1]), [...first, "context_get_location"]);
  assert.match(requests[1].messages.at(-1).content, /context_get_location/);
  assert.deepEqual(requests[2].tools, requests[1].tools);
  // The tool answered with this run's location.
  const answer = requests[2].messages.at(-1);
  assert.equal(answer.tool_call_id, "call_location");
  assert.ok(JSON.stringify(answer.content).includes(projectId));

  const { events } = await rt.command("local.agent.events", {
    ...turn,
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
      ["item/started", "work_system", "context_get_location", "inProgress"],
      ["item/completed", "work_system", "context_get_location", "completed"],
    ],
  );
  assert.ok(JSON.stringify(calls[1].payload.item.result).includes(projectId));
});

// One Work System tool schema the provider cannot read failed every ChatGPT
// turn: schema_list's empty tuple ("[] should be non-empty") and reaction_add's
// emoji pattern ("is not a 'regex'").
test("Work System tool schemas keep only the keywords model providers accept", () => {
  assert.deepEqual(
    providerSchema({
      $schema: "https://json-schema.org/draft/2020-12/schema",
      type: "object",
      properties: {
        rdb: { type: "string", minLength: 1 },
        local_changes: {
          type: "array",
          prefixItems: [],
          items: false,
          maxItems: 0,
        },
        emoji: {
          type: "string",
          pattern: "^(?:\\p{Extended_Pictographic})+$",
          format: "emoji",
        },
        mode: { anyOf: [], oneOf: [{ const: "a" }, { enum: ["b"] }] },
        pattern: {
          type: "string",
          description: "A field named like a keyword",
        },
        tags: { type: "object", patternProperties: { "^x": {} } },
      },
      required: ["rdb"],
      additionalProperties: false,
    }),
    {
      type: "object",
      properties: {
        rdb: { type: "string", minLength: 1 },
        local_changes: { type: "array", maxItems: 0 },
        emoji: { type: "string" },
        mode: { oneOf: [{ const: "a" }, { enum: ["b"] }] },
        pattern: {
          type: "string",
          description: "A field named like a keyword",
        },
        tags: { type: "object" },
      },
      required: ["rdb"],
      additionalProperties: false,
    },
  );
});
