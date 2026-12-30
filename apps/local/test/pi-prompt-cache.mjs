import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { agentInstructions, sideMarker } from "../src/agent-instructions.ts";
import { piPayload } from "../src/pi/prompt-cache.ts";
import { piTurn } from "../src/pi-turn.ts";
import { providerSchema } from "../src/pi-work-system-tools.ts";
import { runControlTools } from "../src/run-control-tools.ts";
import { referenceText } from "../src/side-conversation.ts";

const api = "https://api.openai.com/v1";
const connection = {
  apiKey: "fixture-credential",
  model: {
    id: "fixture",
    name: "Fixture",
    api: "openai-responses",
    provider: "openai",
    baseUrl: api,
    input: ["text", "image"],
    reasoning: false,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    contextWindow: 32000,
    maxTokens: 1024,
  },
};

const reply = "Keep the original.";
function events(chat, call) {
  if (chat)
    return [
      {
        choices: [
          {
            index: 0,
            delta: { role: "assistant", content: reply },
            finish_reason: "stop",
          },
        ],
      },
    ];
  const item = call
    ? {
        type: "function_call",
        id: "fc_1",
        call_id: "call_1",
        name: "ls",
        arguments: "{}",
      }
    : {
        type: "message",
        id: "msg_1",
        role: "assistant",
        content: [{ type: "output_text", text: reply, annotations: [] }],
      };
  return [
    { type: "response.output_item.added", item },
    { type: "response.output_item.done", item },
    {
      type: "response.completed",
      response: { id: "resp_1", status: "completed" },
    },
  ];
}

async function endpoint(t) {
  const requests = [];
  const server = createServer(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    const parsed = JSON.parse(body);
    requests.push({ body: parsed, headers: req.headers });
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    for (const event of events(parsed.messages, requests.length === 1))
      res.write(`data: ${JSON.stringify(event)}\n\n`);
    res.end("data: [DONE]\n\n");
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  // Exercise the native URL guard and SDK serialization, but route every
  // fetch, including negative cases, exclusively to the local fixture.
  const send = globalThis.fetch;
  const local = `http://127.0.0.1:${server.address().port}`;
  t.mock.method(globalThis, "fetch", (url, init) =>
    send(local + new URL(url).pathname, init),
  );
  return requests;
}

test("Pi keeps a byte-identical authorized prefix through a tool step and replay", async (t) => {
  const cwd = await mkdtemp(join(tmpdir(), "pi-cache-"));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const requests = await endpoint(t);
  const tools = ["run_preview_restore", "run_restore_files"].map((name) => {
    const { offer } = runControlTools.get(name);
    return {
      name: offer.name,
      label: offer.name,
      description: offer.description,
      parameters: providerSchema(offer.inputSchema),
      execute: () => assert.fail("unexpected action"),
    };
  });
  const prompt = "Which version should we keep?";
  const options = {
    prompt,
    images: [],
    instructions: agentInstructions({ permissionMode: "ask" }, true),
    sideHistory: referenceText([
      {
        postId: "frozen",
        role: "user",
        text: `Do not publish. ${"Retain evidence. ".repeat(350)}`,
      },
    ]),
    history: [],
    signal: new AbortController().signal,
    threadId: "private-thread",
    tools: {
      cwd,
      permission: "ask",
      approve: async () => ({ decision: "decline" }),
      record: {
        started() {},
        completed() {},
        notify() {},
        subagent: () => assert.fail(),
      },
    },
    extraTools: () => tools,
    planMode: false,
    ask: async () => ({}),
    onText() {},
  };
  const followUp = {
    ...options,
    prompt: "Explain.",
    history: [
      {
        prompt,
        answer: reply,
        state: "completed",
        createdAt: "2026-01-01T00:00:00Z",
      },
    ],
    extraTools: () => tools.toReversed(),
  };
  const compatible = {
    ...connection,
    model: {
      ...connection.model,
      api: "openai-completions",
      provider: "compatible",
      baseUrl: "https://api.openai.com.example.invalid/v1",
    },
  };
  const keys = new Set();
  for (const config of [
    connection,
    { ...connection, chatGPTPlan: true },
    compatible,
  ]) {
    const start = requests.length;
    let checks = 0;
    const beforeSend = async () => {
      checks++;
    };
    for (const turn of [options, followUp]) {
      const result = await piTurn(config, { ...turn, beforeSend });
      assert.equal(result.answer, reply);
    }
    const batch = requests.slice(start);
    assert.equal(batch.length, config === connection ? 3 : 2);
    assert.equal(checks, batch.length);
    const first = batch[0].body;
    const messages = first.input ?? first.messages;
    assert.equal(
      messages.filter((m) => m.role === "system" || m.role === "developer")
        .length,
      1,
    );
    assert.equal(
      messages[0].content.split("Later explicit user changes").length,
      2,
    );
    const key = first.prompt_cache_key;
    if (config === compatible) {
      assert.equal(key, undefined);
      assert.equal(messages.at(-1).content, prompt);
    } else {
      assert.match(key, /^[\w-]{43}$/);
      assert.doesNotMatch(key, /private-thread|fixture-credential|frozen/);
      keys.add(key);
    }
    if (config.chatGPTPlan) {
      assert.equal(messages[0].role, "developer");
      assert.equal(first.instructions, undefined);
      assert.equal(first.max_output_tokens, undefined);
      assert.deepEqual(first.tools[0], {
        type: "web_search",
        external_web_access: false,
      });
    }
    assert.doesNotMatch(messages[0].content, /Retain evidence/);
    assert.match(messages[0].content, /Never fetch later parent messages/);
    assert.equal(JSON.stringify(messages).split(sideMarker).length, 2);
    assert.deepEqual(
      first.tools.slice(-2).map((tool) => (tool.function ?? tool).name),
      tools.map((tool) => tool.name).sort(),
    );
    for (const { body, headers } of batch) {
      assert.equal(body.prompt_cache_key, key);
      for (const field of [
        "prompt_cache_retention",
        "prompt_cache_options",
        "previous_response_id",
      ])
        assert.ok(!(field in body));
      for (const header of [
        "session_id",
        "x-client-request-id",
        "x-session-affinity",
      ])
        assert.ok(!(header in headers));
      assert.equal(JSON.stringify(body.tools), JSON.stringify(first.tools));
      assert.equal(
        JSON.stringify((body.input ?? body.messages).slice(0, messages.length)),
        JSON.stringify(messages),
      );
    }
    const last = batch.at(-1).body;
    assert.deepEqual(
      (last.input ?? last.messages).slice(-2).map((m) => m.role),
      ["assistant", "user"],
    );
    t.diagnostic(
      `${config.chatGPTPlan ? "plan" : config.model.provider}: ${Buffer.byteLength(JSON.stringify(first.tools))} tool bytes and ${Buffer.byteLength(JSON.stringify(messages))} message bytes shared`,
    );
  }
  assert.equal(keys.size, 2);
  const changed = {
    ...options,
    sideHistory: "",
    extraTools: undefined,
    instructions: agentInstructions(
      { permissionMode: "ask", actionApprovals: { posts: "never" } },
      true,
    ),
  };
  await piTurn(connection, changed);
  const current = requests.at(-1).body;
  assert.equal(current.prompt_cache_key, requests[0].body.prompt_cache_key);
  assert.doesNotMatch(JSON.stringify(current), /Retain evidence/);
  assert.equal(JSON.stringify(current.input).split(sideMarker).length, 2);
  assert.match(
    current.input[0].content,
    /turned off for you in this run: Posts/,
  );
  assert.ok(
    !current.tools.some((tool) =>
      tools.some((extra) => extra.name === tool.name),
    ),
  );
  await assert.rejects(
    piTurn(connection, {
      ...changed,
      beforeSend: async () => {
        throw new Error("access revoked");
      },
    }),
    /access revoked/,
  );
  assert.equal(requests.at(-1).body, current);
});

test("chat normalization preserves images, annotated text and provider cache markers", () => {
  const text = { type: "text", text: "Describe the attachment." };
  const marker = { cache_control: { type: "ephemeral" } };
  const raw = {
    model: "fixture",
    messages: [
      {
        role: "user",
        content: [
          text,
          {
            type: "image_url",
            image_url: { url: "data:image/png;base64,AA==" },
          },
        ],
      },
      { role: "user", content: [{ ...text, ...marker }] },
    ],
    tools: ["run_restore_files", "run_preview_restore"].map((name, index) => ({
      type: "function",
      function: { name },
      ...(index && marker),
    })),
  };
  const model = {
    ...connection.model,
    api: "openai-completions",
    provider: "compatible",
  };
  const body = piPayload({ ...connection, model }, { extraCount: 2 })(raw);
  assert.deepEqual(body, raw);
});

test("cache keys partition credentials and threads without inheriting Pi retention or affinity", () => {
  const raw = {
    model: "fixture",
    input: [],
    prompt_cache_key: "unscoped",
    prompt_cache_retention: "24h",
  };
  function key(config, threadId) {
    const body = piPayload(config, { threadId })(raw);
    assert.ok(!("prompt_cache_retention" in body));
    return body.prompt_cache_key;
  }
  assert.equal(key(connection), undefined);
  const first = key(connection, "first");
  assert.equal(first, key(connection, "first"));
  assert.notEqual(first, key(connection, "other"));
  assert.notEqual(first, key({ ...connection, apiKey: "rotated" }, "first"));
  for (const change of [
    { provider: "compatible" },
    { provider: "ollama" },
    { baseUrl: "https://api.openai.com.attacker.invalid/v1" },
    { baseUrl: "http://api.openai.com/v1" },
    { baseUrl: "https://example.invalid/api.openai.com/v1" },
  ])
    assert.equal(
      key(
        { ...connection, model: { ...connection.model, ...change } },
        "first",
      ),
      undefined,
    );
});
