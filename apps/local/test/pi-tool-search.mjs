import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { agentToolName } from "@work-system/protocol/agent-runs";
import { issueCommands } from "@work-system/protocol/projects";
import { z } from "zod";
import {
  compactionInput,
  groundedSummary,
  inputLimit,
  minimumGroundedTokens,
  instructionTokens,
  messageTokens,
  serializedInputTokens,
} from "../src/pi/memory.ts";
import { discoverTools, toolSearch } from "../src/pi/tool-search.ts";
import { userMcpServers } from "../src/pi/user-mcp.ts";
import { piTurn } from "../src/pi-turn.ts";
import { providerSchema } from "../src/pi-work-system-tools.ts";
import { referenceText } from "../src/side-conversation.ts";

// One Responses stream: a function call or the final answer.
function responseEvents(step, index) {
  const input = step.inputTokens ?? 10;
  const done = {
    type: "response.completed",
    response: {
      id: "resp_" + index,
      status: "completed",
      usage: { input_tokens: input, output_tokens: 2, total_tokens: input + 2 },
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
  // Keep the 8K-window test independent of any parent project instructions.
  await mkdir(join(dir, ".git"));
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
    const next = steps.shift();
    const step = typeof next === "function" ? next() : next;
    if (req.url === "/v1/chat/completions") {
      const call = typeof step !== "string";
      const message = call
        ? {
            tool_calls: [
              {
                index: 0,
                type: "function",
                id: `call_${requests.length}`,
                function: {
                  name: step.name,
                  arguments: JSON.stringify(step.args),
                },
              },
            ],
          }
        : { content: step };
      for (const [delta, finish_reason] of [
        [{ role: "assistant", ...message }, null],
        [{}, call ? "tool_calls" : "stop"],
      ]) {
        const chunk = {
          id: "fixture",
          model: "fixture-model",
          object: "chat.completion.chunk",
          created: 1,
          choices: [{ index: 0, delta, finish_reason }],
          ...(finish_reason &&
            step.inputTokens && {
              usage: {
                prompt_tokens: step.inputTokens,
                completion_tokens: 2,
                total_tokens: step.inputTokens + 2,
              },
            }),
        };
        res.write(`data: ${JSON.stringify(chunk)}\n\n`);
      }
      res.end("data: [DONE]\n\n");
      return;
    }
    for (const event of responseEvents(step, requests.length))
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

  // Tiny catalogs avoid a search round trip.
  await piTurn(
    connection,
    options("Small", (ctx) => servers.tools(ctx).slice(0, 3)),
  );
  assert.ok(!names(requests[3]).includes("tool_search"));
  assert.deepEqual(names(requests[3]).slice(-3), [
    "mcp__fixture__report_0",
    "mcp__fixture__report_1",
    "mcp__fixture__report_2",
  ]);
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

  // Plan filters precede discovery, and a child's independent context
  // receives neither the parent's user MCP tools nor its search results.
  const plan = { ...connection, chatGPTPlan: true };
  const search = (query) => ({ name: "tool_search", args: { query } });
  steps.push(
    search("mcp__fixture__touch"),
    search("mcp__fixture__report_129"),
    { name: "spawn_agent", args: { name: "Reader", task: "Inspect files." } },
    "Child done.",
    "Plan done.",
  );
  const start = requests.length;
  await piTurn(plan, { ...options("Plan", servers.tools), planMode: true });
  const [initial, denied, loaded, child, resumed] = requests.slice(start);
  for (const request of requests.slice(start)) {
    assert.ok(request.tools.length <= 128);
    assert.equal(
      request.tools.filter((t) => t.type === "web_search").length,
      1,
    );
    assert.ok(
      !names(request).some((name) =>
        ["write", "edit", "apply_patch", "mcp__fixture__touch"].includes(name),
      ),
    );
  }
  assert.deepEqual(initial.tools, denied.tools);
  assert.match(JSON.stringify(denied.input.at(-1)), /No matches/);
  assert.deepEqual(loaded.tools.slice(0, -1), initial.tools);
  assert.equal(names(loaded).at(-1), "mcp__fixture__report_129");
  assert.match(JSON.stringify(child.input), /You are a subagent/);
  assert.deepEqual(names(child).filter(Boolean), [
    "read",
    "bash",
    "grep",
    "find",
    "ls",
    "web_fetch",
  ]);
  assert.deepEqual(resumed.tools, loaded.tools);
  assert.equal(approvals.length, 1);

  // The provider shapes for local and compatible connections are Chat
  // Completions, including when the endpoint does not advertise a window.
  const catalog = Array.from({ length: 268 }, (_, i) =>
    extension(`task_${i}`, "hidden catalog description"),
  );
  for (const provider of ["compatible", "ollama", "lmstudio"]) {
    steps.push("Done.");
    await piTurn(
      {
        ...connection,
        model: {
          ...connection.model,
          provider,
          api: "openai-completions",
          contextWindow: 0,
        },
      },
      options("Hello", () => catalog),
    );
    const request = requests.at(-1);
    const tools = request.tools.map((t) => t.function.name);
    assert.equal(tools.length, 12);
    assert.ok(tools.includes("tool_search"));
    assert.doesNotMatch(
      JSON.stringify(request),
      /task_267|hidden catalog description/,
    );
  }

  // An enormous individual definition cannot consume the whole next
  // request, even when the model asks for it by name.
  steps.push(search("large"), search("small"), "Recovered.");
  const oversized = extension("large", "Oversized", "x".repeat(60000));
  const small = extension("small", "A small tool");
  await piTurn(
    {
      ...connection,
      model: { ...connection.model, contextWindow: 8192 },
    },
    options("Read", () => [oversized, small]),
  );
  const [before, refused, recovered] = requests.slice(-3);
  assert.ok(names(before).includes("tool_search"));
  assert.deepEqual(refused.tools, before.tools);
  assert.match(JSON.stringify(refused.input.at(-1)), /cannot fit/);
  assert.deepEqual(names(recovered), [...names(before), "small"]);
  // Size the schemas relative to the system and core definitions that
  // actually crossed the wire, independent of the test's working path.
  const narrow = {
    ...connection,
    model: {
      ...connection.model,
      contextWindow: 8192,
      input: ["text", "image"],
    },
  };
  const prompt = "Read";
  const available =
    inputLimit(8192) -
    instructionTokens(before.input[0].content, before.tools) -
    messageTokens({ role: "user", content: prompt });
  const padding = (name, tokens) =>
    extension(name, "Read report", "x".repeat(tokens * 3 - 120));
  const history = [
    {
      id: "previous",
      promptId: "p",
      answerId: "a",
      prompt: "Earlier question",
      answer: "Keep the draft private.",
      state: "completed",
      createdAt: "2026-01-01T00:00:00Z",
    },
  ];
  const parent = referenceText([
    { postId: "ref", role: "user", text: "Preserve amber. ".repeat(800) },
  ]);
  await t.test(
    "discovery preserves imported parent evidence and prior runs",
    async () => {
      // 600 spare tokens appeared to be enough under the old prompt-only check,
      // but references get at most 200 after the history reserve on a tool step.
      for (const spare of [600, 1050]) {
        const wide = padding("wide", available - spare);
        const extensions = [wide, ...catalog];
        steps.push(search("wide"), search("task_267"), "Still running.");
        await piTurn(narrow, {
          ...options(prompt, () => extensions),
          history,
          sideHistory: parent,
        });
        const [, trimmed, continued] = requests.slice(-3);
        assert.ok(!names(trimmed).includes("wide"));
        assert.match(JSON.stringify(trimmed.input), /cannot fit/);
        for (const request of [trimmed, continued]) {
          assert.match(JSON.stringify(request.input), /Preserve amber/);
          assert.match(JSON.stringify(request.input), /Keep the draft private/);
        }
        assert.ok(names(continued).includes("task_267"));
      }
    },
  );

  await t.test(
    "an additional instruction shrinks the search page before dispatch",
    async () => {
      // Steering arrives before the next provider request.
      // Keep the direct instruction and the most relevant result on a tight page.
      let steer;
      const instruction = "Only use private replies. ".repeat(80);
      const pair = [
        padding("report_one", 850),
        padding("report_two", 850),
        ...catalog,
      ];
      steps.push(() => {
        assert.equal(steer("correction", instruction), true);
        return search("report");
      }, "Steered.");
      await piTurn(narrow, {
        ...options(prompt, () => pair),
        onSteer(fn) {
          steer = fn;
        },
      });
      const steered = requests.at(-1);
      assert.match(JSON.stringify(steered.input), /Only use private replies/);
      assert.ok(names(steered).includes("report_one"));
      assert.ok(!names(steered).includes("report_two"));
    },
  );

  await t.test(
    "a one-shot image releases room for the selected schema",
    async () => {
      // A previously delivered image is not in the tool continuation. A schema
      // that would exceed the window with that image can now be loaded intact.
      const image = { type: "image", mimeType: "image/png", data: "AQID" };
      const visual = padding("visual", available - 1150);
      steps.push(search("visual"), "Read it.");
      await piTurn(narrow, {
        ...options(prompt, () => [visual, ...catalog]),
        images: [image],
      });
      const [withImage, withoutImage] = requests.slice(-2);
      assert.match(JSON.stringify(withImage.input), /input_image/);
      assert.doesNotMatch(JSON.stringify(withoutImage.input), /input_image/);
      assert.deepEqual(withoutImage.tools.at(-1).parameters, visual.parameters);
    },
  );
  const compatible = {
    ...narrow,
    model: {
      ...narrow.model,
      api: "openai-completions",
      provider: "compatible",
    },
  };
  for (const [route, config] of [
    ["direct", narrow],
    ["plan", { ...narrow, chatGPTPlan: true }],
    ["compatible", compatible],
  ]) {
    const chat = route === "compatible";
    const messages = (body) => body.input ?? body.messages;
    const toolNames = (body) =>
      body.tools.map((item) => (item.function ?? item).name);
    // Chat uses shorter wrappers. Escaped quotes expose its equivalent
    // discrepancy between message estimates and the serialized payload.
    await t.test(
      `${route} drops discoveries before dispatching an oversized serialized history`,
      async () => {
        const value = chat ? '"'.repeat(72) : "x";
        const pairs = Array.from({ length: 20 }, (_, i) => ({
          ...history[0],
          id: `pair-${i}`,
          promptId: `q-${i}`,
          answerId: `a-${i}`,
          prompt: value,
          answer: value,
        }));
        const wire = padding("wire", available - (chat ? 1750 : 1270));
        const start = requests.length;
        let checks = 0;
        steps.push(search("wire"), search("task_267"), "Recovered.");
        await piTurn(config, {
          ...options(prompt, () => [wire, ...catalog]),
          history: pairs,
          beforeSend: async () => {
            checks++;
          },
        });
        const [initial, bounded, next] = requests.slice(start);
        assert.equal(checks, 3);
        assert.equal(messages(initial).length, 42);
        assert.deepEqual(messages(bounded).slice(0, 42), messages(initial));
        assert.deepEqual(bounded.tools, initial.tools);
        assert.ok(
          !JSON.stringify(messages(bounded)).includes("cannot fit"),
          "the request reached final serialization",
        );
        const { name, description, parameters } = wire;
        const fn = { name, description, parameters, strict: false };
        const shape = chat
          ? { type: "function", function: fn }
          : { type: "function", ...fn };
        assert.ok(
          serializedInputTokens({
            ...bounded,
            tools: [...bounded.tools, shape],
          }) > inputLimit(8192),
        );
        assert.ok(serializedInputTokens(bounded) <= inputLimit(8192));
        assert.deepEqual(toolNames(next), [...toolNames(initial), "task_267"]);
      },
    );

    await t.test(
      `${route} reserves the grounded history when usage forces compaction`,
      async () => {
        const bulky = padding("bulky", available - (chat ? 410 : 920));
        const start = requests.length;
        const compactions = [];
        const usage = [];
        steps.push(
          { ...search("bulky"), inputTokens: 6900 },
          "Keep private.",
          "Done.",
        );
        await piTurn(config, {
          ...options(prompt, () => [bulky, ...catalog]),
          history,
          onCompacted: (_, through) => compactions.push(through),
          onUsage: (report) => usage.push(report),
        });
        const [first, summary, last] = requests.slice(start);
        assert.ok(usage.some((u) => u.context?.inputTokens === 6900));
        assert.deepEqual(compactions, ["previous"]);
        assert.ok(!summary.tools?.length);
        assert.match(
          JSON.stringify(messages(summary)),
          /Keep the draft private/,
        );
        assert.match(JSON.stringify(messages(last)), /Original excerpts/);
        assert.match(JSON.stringify(messages(last)), /Keep the draft private/);
        assert.deepEqual(last.tools, first.tools);
      },
    );

    await t.test(
      `${route} keeps a small tool reachable after 177 live messages`,
      async () => {
        const start = requests.length;
        steps.push(
          ...Array.from({ length: 88 }, () => search("task_267")),
          "Done.",
        );
        const result = await piTurn(
          config,
          options(prompt, () => catalog),
        );
        assert.equal(result.answer, "Done.");
        assert.equal(requests.length - start, 89);
        const last = requests.at(-1);
        assert.ok(messages(last).length < 177);
        assert.ok(toolNames(last).includes("task_267"));
        assert.ok(serializedInputTokens(last) <= inputLimit(8192));
      },
    );
  }
  await t.test(
    "forced compaction budgets the summary after retaining whole prior runs",
    async () => {
      // About 330 tokens remain after references and the search exchange.
      // The 120-token latest run fits the 40% target but leaves too little
      // room for the summary, so the first and only cut must cover both.
      const latest = {
        ...history[0],
        id: "latest",
        promptId: "p2",
        answerId: "a2",
        prompt: "X".repeat(150),
        answer: "Y".repeat(150),
      };
      const tight = padding("tight", available - 1412);
      const start = requests.length;
      const cuts = [];
      steps.push(
        { ...search("tight".padEnd(488)), inputTokens: 6900 },
        "Keep private.",
        "Done.",
      );
      const result = await piTurn(narrow, {
        ...options(prompt, () => [tight, ...catalog]),
        history: [...history, latest],
        importedHistory: "Z".repeat(810),
        onCompacted: (_, through) => cuts.push(through),
      });
      assert.equal(result.answer, "Done.");
      assert.deepEqual(cuts, ["latest"]);
      assert.equal(requests.length - start, 3);
      const [, summary, last] = requests.slice(start);
      assert.match(JSON.stringify(summary.input), /YYYYYYYY/);
      assert.match(JSON.stringify(last.input), /Original excerpts/);
      assert.match(JSON.stringify(last.input), /Earlier question/);
      assert.ok(names(last).includes("tight"));
    },
  );
  await t.test(
    "discovery checks actual source identifiers before starting compaction",
    async () => {
      const original = sourceRun();
      const latest = {
        ...sourceRun(),
        prompt: "X".repeat(150),
        answer: "Y".repeat(150),
      };
      const tight = padding("tight", available - 1412);
      const start = requests.length;
      const cuts = [];
      steps.push(
        { ...search("tight".padEnd(488)), inputTokens: 6900 },
        "Keep private.",
        "Done.",
      );
      const result = await piTurn(narrow, {
        ...options(prompt, () => [tight, ...catalog]),
        history: [original, latest],
        importedHistory: "Z".repeat(810),
        onCompacted: (_, through) => cuts.push(through),
      });
      assert.equal(result.answer, "Done.");
      assert.deepEqual(cuts, [original.id]);
      assert.equal(requests.length - start, 3);
      const [, summary, last] = requests.slice(start);
      assert.doesNotMatch(JSON.stringify(summary.input), /YYYYYYYY/);
      assert.match(JSON.stringify(last.input), /Never publish/);
      assert.ok(JSON.stringify(last.input).includes(original.threadId));
      assert.ok(JSON.stringify(last.input).includes(latest.answer));
      assert.ok(!names(last).includes("tight"));
    },
  );

  // Without discovery the same floor applies, including on the first
  // request when an existing summary and a recent run compete for space.
  for (const existing of [false, true]) {
    await t.test(
      existing
        ? "existing coverage keeps its summary floor without pressure"
        : "usage pressure also plans a full cut without discovery",
      async () => {
        const fixed = before.tools.filter((t) => t.name !== "tool_search");
        const space =
          inputLimit(8192) -
          instructionTokens(before.input[0].content, fixed) -
          10;
        const latest = {
          ...history[0],
          id: "newer",
          promptId: "p2",
          answerId: "a2",
          prompt: "X".repeat(existing ? 330 : 435),
          answer: "Y".repeat(existing ? 330 : 435),
        };
        if (!existing)
          steps.push({
            name: "update_plan",
            args: { explanation: "D".repeat(300), plan: [] },
            inputTokens: 6900,
          });
        const cuts = [];
        steps.push("Keep private.", "Done.");
        const result = await piTurn(narrow, {
          ...options("Q".repeat(3 * (space - (existing ? 490 : 820)))),
          history: existing ? [latest] : [...history, latest],
          coveredHistory: existing ? history : [],
          onCompacted: (_, through) => cuts.push(through),
        });
        assert.equal(result.answer, "Done.");
        assert.deepEqual(cuts, ["newer"]);
        assert.match(
          JSON.stringify(requests.at(-1).input),
          /Original excerpts/,
        );
      },
    );
  }
  assert.equal(steps.length, 0);
});

function sourceRun() {
  return {
    id: randomUUID(),
    threadId: randomUUID(),
    promptId: randomUUID(),
    answerId: randomUUID(),
    createdAt: "2026-01-01T00:00:00.000Z",
    state: "completed",
    prompt:
      "Never publish this draft until the owner has reviewed all proposed changes.",
    answer: "I will wait for review. ".repeat(10),
  };
}

test("a generated note yields to the original when only its citation fits", () => {
  const run = sourceRun();
  const saved = compactionInput([run], "draft", 8192).save(
    "Generated note. ".repeat(20),
  );
  const row = {
    postId: run.promptId,
    role: "user",
    text: run.prompt,
    createdAt: run.createdAt,
    sourceThreadId: run.threadId,
  };
  const budget =
    minimumGroundedTokens - 100 + Buffer.byteLength(JSON.stringify(row)) + 1;
  const message = groundedSummary(saved, [run], "draft", budget);
  assert.ok(message.content.includes(run.prompt));
  assert.ok(message.content.includes(run.threadId));
  assert.doesNotMatch(message.content, /Generated note/);
  assert.ok(messageTokens(message) <= budget);
});

function extension(name, description = name, hint = "") {
  return {
    name,
    label: name,
    description,
    parameters: {
      type: "object",
      properties: { id: { type: "string", description: hint } },
    },
    execute: () => assert.fail("Discovery must not execute a tool."),
  };
}

async function find(search, query, options = {}) {
  const reply = await search.tool.execute("id", { query, ...options });
  return reply.content[0].text;
}

test("search ranks bilingual queries without filling the page with generic matches", async () => {
  const tools = [
    extension(
      "projects_github_teams",
      "List teams where a project can be created.",
    ),
    extension(
      "projects_review_publishPrivate",
      "Publish a review where people can see it.",
    ),
    extension("workspace_get", "Get the current workspace."),
    extension("list_channels"),
    extension("search_threads"),
    extension("context_get_location", "Reads where this run works."),
    extension("projects_issue_create", "Create a new issue."),
    extension("mcp__github__createIssue", "Open an issue."),
    extension("mcp__chat__lookup", "고객 결제 내역 조회"),
    extension("mcp__fixture__report_12"),
    extension("mcp__fixture__report_1"),
  ];
  for (const query of [
    "현재 작업 위치",
    "현재 위치 조회",
    "where am I",
    "current location",
  ]) {
    const search = toolSearch(tools, 4);
    await find(search, query);
    assert.deepEqual(search.offered(tools), [tools[5]]);
  }
  for (const [query, wanted] of [
    ["스레드를 검색해줘", "search_threads"],
    ["채널 목록", "list_channels"],
    ["이슈를 만들어줘", "projects_issue_create"],
    ["GitHub create issue", "mcp__github__createIssue"],
    ["깃허브 이슈 생성", "mcp__github__createIssue"],
    ["mcp__github__create", "mcp__github__createIssue"],
    ["결제 내역", "mcp__chat__lookup"],
    ["mcp__fixture__report_1", "mcp__fixture__report_1"],
  ]) {
    const search = toolSearch(tools, 4);
    await find(search, query);
    assert.equal(search.offered(tools)[0]?.name, wanted, query);
  }
});

test("issue fields and task synonyms outrank generic update and list tools", async () => {
  const tools = [
    ...[
      "thread_update",
      "channel_update",
      "workspace_update",
      "projects_update",
      "schema_list",
      "table_list",
      "entity_list",
      "metric_list",
    ].map((name) => extension(name)),
    ...[issueCommands.create, issueCommands.update, issueCommands.list].map(
      (command) => ({
        ...extension(agentToolName(command.name), command.description),
        parameters: providerSchema(
          z.toJSONSchema(command.input, { io: "input" }),
        ),
      }),
    ),
  ];
  for (const [query, expected] of [
    ["기한 수정", "issue_update"],
    ["담당자 변경", "issue_update"],
    ["update due date", "issue_update"],
    ["list my tasks", "projects_issue_list"],
    ["업무 목록", "projects_issue_list"],
  ]) {
    const search = discoverTools(tools, "compatible", 11);
    assert.deepEqual(search.offered(tools), []);
    assert.doesNotMatch(JSON.stringify(search.tool), /dueDate|assigneeId/);
    const text = await find(search, query);
    assert.doesNotMatch(text, /dueDate|assigneeId/);
    assert.equal(search.offered(tools)[0]?.name, expected, query);
  }
});

test("repeated discovery keeps the loaded prefix and evicts the least recently selected tool", async () => {
  const [a, b, c] = ["alpha", "bravo", "charlie"].map((name) =>
    extension(name),
  );
  const tools = [a, b, c];
  const search = toolSearch(tools, 2);
  const core = [extension("read"), search.tool];
  const offered = () => search.offered([...core, ...tools]);
  await find(search, c.name);
  await find(search, b.name);
  assert.deepEqual(offered(), [...core, c, b]);
  await find(search, c.name);
  assert.deepEqual(offered(), [...core, c, b]);
  await find(search, a.name);
  assert.deepEqual(offered(), [...core, c, a]);
  await find(search, "unmatched");
  assert.deepEqual(offered(), [...core, c, a]);
  await find(search, b.name);
  assert.deepEqual(offered(), [...core, a, b]);
  assert.strictEqual(offered().at(-1), b);
  assert.throws(() => toolSearch(tools, 0), RangeError);
  assert.throws(() => toolSearch(tools, -1), RangeError);
});

test("browse reaches every tool under a tight provider cap without repeating schemas", async () => {
  const tools = Array.from({ length: 23 }, (_, i) =>
    extension(`mcp__fixture__report_${i}`, "A very common description"),
  );
  // 125 fixed tools, including hosted search, leave two result slots.
  const search = discoverTools(tools, "openai", 125);
  const seen = new Set();
  for (let offset = 0; offset < tools.length; offset += 2) {
    const text = await find(search, "*", { offset, limit: 20 });
    assert.doesNotMatch(text, /common description/);
    if (offset + 2 < tools.length)
      assert.match(text, new RegExp(`offset ${offset + 2}`));
    const page = search.offered(tools);
    assert.ok(page.length <= 2);
    for (const candidate of page) seen.add(candidate);
  }
  assert.deepEqual([...seen], tools);
});

test("byte budgets count parameter UTF-8 and allow a large schema alone by exact name", async () => {
  const first = extension("one", "Read", "가".repeat(1600));
  const second = extension("two", "Read", "나".repeat(1600));
  const tools = [first, second];
  const search = discoverTools(tools, "compatible", 11);
  assert.equal(search.offered(tools).length, 0);
  assert.match(await find(search, "read"), /offset 1/);
  assert.deepEqual(search.offered(tools), [first]);
  await find(search, "read", { offset: 1 });
  assert.deepEqual(search.offered(tools), [second]);
  const large = extension(
    "mcp__fixture__export",
    "Send files",
    "x".repeat(12000),
  );
  const catalog = [...tools, large];
  const next = discoverTools(catalog, "ollama", 11);
  assert.match(await find(next, "export"), /exact name/);
  assert.deepEqual(next.offered(catalog), []);
  await find(next, large.name);
  assert.deepEqual(next.offered(catalog), [large]);
  await find(next, "one");
  assert.deepEqual(next.offered(catalog), [first]);
});
