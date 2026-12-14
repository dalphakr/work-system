import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import test from "node:test";
import { piTurn } from "../src/pi-turn.ts";

test("a ChatGPT plan turn offers the hosted web search, records each search in the work log and reports usage", async (t) => {
  const requests = [];
  const server = createServer(async (req, res) => {
    let raw = "";
    for await (const c of req) raw += c;
    requests.push(JSON.parse(raw));
    const search = {
      type: "web_search_call",
      id: "ws_1",
      status: "in_progress",
    };
    const item = {
      type: "message",
      id: "msg_1",
      role: "assistant",
      content: [],
    };
    const part = { type: "output_text", text: "", annotations: [] };
    const text = "pi 0.74.2 is the latest release.";
    res.writeHead(200, {
      "Content-Type": "text/event-stream",
      "x-codex-primary-used-percent": "42",
      "x-codex-primary-window-minutes": "300",
      "x-codex-primary-reset-at": "1796000000",
      "x-codex-secondary-used-percent": "7",
      "x-codex-secondary-window-minutes": "10080",
    });
    for (const event of [
      {
        type: "response.created",
        response: { id: "resp_1", status: "in_progress" },
      },
      { type: "response.output_item.added", item: search },
      {
        type: "response.output_item.done",
        item: {
          ...search,
          status: "completed",
          action: { type: "search", query: "pi agent latest release" },
        },
      },
      {
        type: "response.output_item.added",
        item: { ...search, id: "ws_2" },
      },
      {
        type: "response.output_item.done",
        item: {
          ...search,
          id: "ws_2",
          status: "completed",
          action: { type: "open_page", url: "https://example.test/releases" },
        },
      },
      { type: "response.output_item.added", item },
      { type: "response.content_part.added", part },
      { type: "response.output_text.delta", delta: text },
      {
        type: "response.output_item.done",
        item: { ...item, content: [{ ...part, text }] },
      },
      {
        type: "response.completed",
        response: {
          id: "resp_1",
          status: "completed",
          usage: {
            input_tokens: 300,
            output_tokens: 12,
            total_tokens: 312,
            input_tokens_details: { cached_tokens: 100 },
          },
        },
      },
    ])
      res.write("data: " + JSON.stringify(event) + "\n\n");
    res.end();
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  const events = [];
  const record = {
    notify: () => {},
    started: (item) => events.push(["started", item]),
    completed: (item) => events.push(["completed", item]),
    subagent: () => record,
  };
  const usage = [];
  const limits = [];
  const result = await piTurn(
    {
      chatGPTPlan: true,
      apiKey: "fixture-token",
      model: {
        api: "openai-responses",
        provider: "openai",
        baseUrl: "http://127.0.0.1:" + server.address().port + "/v1",
        id: "fixture-plan",
        name: "Fixture plan",
        reasoning: false,
        input: ["text"],
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
        contextWindow: 200000,
        maxTokens: 0,
      },
    },
    {
      prompt: "What is the latest pi release?",
      images: [],
      ask: async () => ({}),
      instructions: "",
      history: [],
      signal: new AbortController().signal,
      onText: () => {},
      threadId: "thread",
      tools: {
        cwd: process.cwd(),
        permission: "ask",
        approve: async () => ({ decision: "decline" }),
        record,
      },
      planMode: false,
      onUsage: (value) => usage.push(value),
      onAccountLimits: (value) => limits.push(value),
    },
  );
  assert.equal(result.answer, "pi 0.74.2 is the latest release.");
  assert.deepEqual(
    requests[0].tools.filter((tool) => tool.type !== "function"),
    [{ type: "web_search", external_web_access: false }],
  );
  const searches = events.filter(([, item]) => item.type === "webSearch");
  assert.deepEqual(
    searches.map(([phase, item]) => [phase, item.id, item.action.type]),
    [
      ["started", "ws_1", "other"],
      ["completed", "ws_1", "search"],
      ["started", "ws_2", "other"],
      ["completed", "ws_2", "openPage"],
    ],
  );
  assert.equal(searches[1][1].query, "pi agent latest release");
  assert.equal(searches[3][1].action.url, "https://example.test/releases");
  assert.deepEqual(usage, [
    {
      inputTokens: 300,
      outputTokens: 12,
      context: {
        inputTokens: 300,
        outputTokens: 12,
        totalTokens: 312,
        window: 200000,
      },
    },
  ]);
  assert.deepEqual(limits, [
    {
      rateLimitsByLimitId: {
        codex: {
          limitId: "codex",
          limitName: null,
          primary: {
            usedPercent: 42,
            windowDurationMins: 300,
            resetsAt: 1796000000,
          },
          secondary: { usedPercent: 7, windowDurationMins: 10080 },
        },
      },
    },
  ]);
});
