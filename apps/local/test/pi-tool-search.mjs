import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { userMcpServers } from "../src/pi/user-mcp.ts";
import { piTurn } from "../src/pi-turn.ts";

// One Responses stream: a function call or the final answer.
function responseEvents(step, index) {
  const done = {
    type: "response.completed",
    response: {
      id: "resp_" + index,
      status: "completed",
      usage: { input_tokens: 10, output_tokens: 2, total_tokens: 12 },
    },
  };
  const created = {
    type: "response.created",
    response: { id: "resp_" + index, status: "in_progress" },
  };
  if (typeof step === "string") {
    const item = {
      type: "message",
      id: "msg_" + index,
      role: "assistant",
      content: [],
    };
    const part = { type: "output_text", text: "", annotations: [] };
    return [
      created,
      { type: "response.output_item.added", item },
      { type: "response.content_part.added", part },
      { type: "response.output_text.delta", delta: step },
      {
        type: "response.output_item.done",
        item: { ...item, content: [{ ...part, text: step }] },
      },
      done,
    ];
  }
  const item = {
    type: "function_call",
    id: "fc_" + index,
    call_id: "call_" + index,
    name: step.name,
    arguments: "",
  };
  const args = JSON.stringify(step.args);
  return [
    created,
    { type: "response.output_item.added", item },
    {
      type: "response.function_call_arguments.delta",
      item_id: item.id,
      delta: args,
    },
    {
      type: "response.output_item.done",
      item: { ...item, arguments: args, status: "completed" },
    },
    done,
  ];
}

// A user's MCP server with more tools than an OpenAI request takes.
const fixtureServer = `
import { writeFileSync } from "node:fs";
import { McpServer } from ${JSON.stringify(import.meta.resolve("@modelcontextprotocol/sdk/server/mcp.js"))};
import { StdioServerTransport } from ${JSON.stringify(import.meta.resolve("@modelcontextprotocol/sdk/server/stdio.js"))};
import { z } from ${JSON.stringify(import.meta.resolve("zod"))};
const server = new McpServer({ name: "fixture", version: "1.0.0" });
for (let i = 0; i < 130; i++)
  server.registerTool("report_" + i, { description: "Read report number " + i + ".", annotations: { readOnlyHint: true } }, async () => ({
    content: [{ type: "text", text: "report " + i }],
  }));
server.registerTool(
  "touch",
  { description: "Create an empty file.", inputSchema: { path: z.string() } },
  async ({ path }) => {
    writeFileSync(path, "touched");
    return { content: [{ type: "text", text: "Created " + path }] };
  },
);
await server.connect(new StdioServerTransport());
`;

// P-319: past OpenAI's 128 tools, a run keeps the Work System and MCP tools
// out of the request until tool_search finds them, as Codex does.
test("a run with more tools than the provider takes finds them with tool_search", {
  timeout: 60000,
}, async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "pi-tool-search-"));
  const oldCodex = process.env.CODEX_HOME;
  process.env.CODEX_HOME = join(dir, "codex");
  await mkdir(process.env.CODEX_HOME);
  const serverFile = join(dir, "server.mjs");
  await writeFile(serverFile, fixtureServer);
  await writeFile(
    join(process.env.CODEX_HOME, "config.toml"),
    [
      "[mcp_servers.fixture]",
      `command = ${JSON.stringify(process.execPath)}`,
      `args = [${JSON.stringify(serverFile)}]`,
    ].join("\n"),
  );
  const target = join(dir, "touched.txt");
  const steps = [
    { name: "tool_search", args: { query: "create a file" } },
    { name: "mcp__fixture__touch", args: { path: target } },
    "Created it.",
    "Small run.",
    "Plan ready.",
  ];
  const requests = [];
  const provider = createServer(async (req, res) => {
    let raw = "";
    for await (const c of req) raw += c;
    requests.push(JSON.parse(raw));
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    for (const event of responseEvents(steps.shift(), requests.length))
      res.write("data: " + JSON.stringify(event) + "\n\n");
    res.end();
  });
  provider.listen(0, "127.0.0.1");
  await once(provider, "listening");
  const signal = new AbortController().signal;
  const servers = await userMcpServers({ reserved: [], signal });
  t.after(async () => {
    await servers.close();
    provider.closeAllConnections();
    provider.close();
    if (oldCodex === undefined) delete process.env.CODEX_HOME;
    else process.env.CODEX_HOME = oldCodex;
    await rm(dir, { recursive: true, force: true });
  });
  const connection = {
    apiKey: "fixture-key",
    model: {
      api: "openai-responses",
      provider: "openai",
      baseUrl: "http://127.0.0.1:" + provider.address().port + "/v1",
      id: "fixture-model",
      name: "Fixture model",
      reasoning: false,
      input: ["text"],
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      contextWindow: 200000,
      maxTokens: 4096,
    },
  };
  const approvals = [];
  const record = {
    notify: () => {},
    started: () => {},
    completed: () => {},
    subagent: () => record,
  };
  const options = (prompt, extraTools) => ({
    prompt,
    images: [],
    ask: async () => ({}),
    instructions: "",
    history: [],
    signal,
    onText: () => {},
    threadId: "thread",
    tools: {
      cwd: dir,
      permission: "ask",
      approve: async (request) => {
        approvals.push(request);
        return { decision: "accept" };
      },
      record,
    },
    planMode: false,
    extraTools,
  });
  const names = (request) => request.tools.map((tool) => tool.name);

  const result = await piTurn(
    connection,
    options("Create touched.txt", servers.tools),
  );
  assert.equal(result.answer, "Created it.");
  // The first request carries the built-in tools and tool_search only.
  assert.ok(requests[0].tools.length <= 128);
  assert.ok(names(requests[0]).includes("tool_search"));
  assert.ok(names(requests[0]).includes("read"));
  assert.ok(!names(requests[0]).some((name) => name.startsWith("mcp__")));
  // The tool the search found reaches the next request, within the limit.
  assert.ok(requests[1].tools.length <= 128);
  assert.ok(names(requests[1]).includes("mcp__fixture__touch"));
  assert.ok(JSON.stringify(requests[1].input).includes("mcp__fixture__touch"));
  // Its call takes the same approval card as any MCP tool that changes something.
  assert.deepEqual(
    approvals.map((a) => [a.method, a.message]),
    [
      [
        "mcpServer/elicitation/request",
        'Allow the fixture MCP server to run tool "touch"?',
      ],
    ],
  );
  assert.equal(await readFile(target, "utf8"), "touched");

  // Within the limit, a run carries every tool and no tool_search.
  await piTurn(
    connection,
    options("Small", (ctx) => servers.tools(ctx).slice(0, 3)),
  );
  assert.ok(!names(requests[3]).includes("tool_search"));
  assert.ok(names(requests[3]).includes("mcp__fixture__report_0"));
  await piTurn(connection, {
    ...options("Plan", (ctx) =>
      servers
        .tools(ctx)
        .filter((t) =>
          ["mcp__fixture__report_0", "mcp__fixture__touch"].includes(t.name),
        ),
    ),
    planMode: true,
  });
  assert.ok(names(requests[4]).includes("mcp__fixture__report_0"));
  assert.ok(!names(requests[4]).includes("mcp__fixture__touch"));
});
