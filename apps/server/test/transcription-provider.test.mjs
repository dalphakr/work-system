import assert from "node:assert/strict";
import test from "node:test";
import { complete } from "../src/modules/account/model-provider.ts";

const prompt = "Keep the release blocked until approval.";
const text = JSON.stringify({
  title: "Release",
  topics: [[0, "Release", [0]]],
  edits: [],
  speakers: [],
});
const choice = (content) => ({
  finish_reason: "stop",
  message: { role: "assistant", content },
});
const usage = {
  prompt_tokens: 1362,
  completion_tokens: 2430,
  completion_tokens_details: { reasoning_tokens: 2320 },
};
const exhausted = (tokens) => ({
  choices: [{ ...choice(""), finish_reason: "length" }],
  usage: {
    prompt_tokens: 1362,
    completion_tokens: tokens,
    completion_tokens_details: { reasoning_tokens: tokens },
  },
});
const fixtureBase = "https://fixture.invalid/v1";
const openAIBase = "https://api.openai.com/v1";
function request(
  provider,
  model,
  mode = "transcription",
  onText,
  baseUrl = fixtureBase,
) {
  return complete(
    provider,
    { baseUrl, apiKey: "fixture-key" },
    model,
    mode === "connect" ? "Reply with OK." : prompt,
    undefined,
    onText,
    mode === "connect",
    mode === "transcription" ? mode : undefined,
  );
}

test("a registered reasoning model has room for its answer in a single transcription call", async (t) => {
  const sent = [];
  t.mock.method(globalThis, "fetch", async (url, options) => {
    const body = JSON.parse(options.body);
    sent.push({ url, body });
    const limit = body.max_completion_tokens ?? body.max_tokens;
    return Response.json(
      limit < usage.completion_tokens
        ? exhausted(limit)
        : { choices: [choice(text)], usage },
    );
  });
  for (const [provider, model, medium] of [
    ["openai", "gpt-6-luna", true],
    ["openai", "gpt-6-luna-2026-12-01", true],
    ["openai", "gpt-6-sol"],
    ["openai", "gpt-6-astra"],
    ["openai", "gpt-6.2-sol"],
    ["openai", "gpt-6.3-astra"],
    ["openai", "gpt-5.6-luna"],
    ["openai", "gpt-5.6-sol"],
    ["openai", "gpt-5.6-astra"],
    ["openai", "gpt-5.4-mini"],
    ["openai", "o3-mini"],
    ["openai", "o4-mini-2025-04-16"],
    ["compatible", "gpt-6-luna"],
    ["compatible", "openai/gpt-6-luna"],
    ["compatible", "anthropic/claude-sonnet-5.6"],
  ]) {
    const before = sent.length;
    const base = provider === "openai" ? openAIBase : fixtureBase;
    const result = await request(
      provider,
      model,
      "transcription",
      () => assert.fail("Unvalidated text must never stream to the caller"),
      base,
    );
    assert.deepEqual(result, { text, inputTokens: 1362, outputTokens: 2430 });
    assert.equal(sent.length, before + 1);
    assert.deepEqual(sent.at(-1), {
      url: `${base}/chat/completions`,
      body: {
        model,
        messages: [{ role: "user", content: prompt }],
        [provider === "openai" ? "max_completion_tokens" : "max_tokens"]: 8192,
        ...(medium ? { reasoning_effort: "medium" } : {}),
      },
    });
  }
});

test("ordinary chat, custom aliases and local servers keep their own request format", async (t) => {
  let body;
  t.mock.method(globalThis, "fetch", async (_url, options) => {
    body = JSON.parse(options.body);
    return Response.json({ choices: [choice(text)] });
  });
  for (const [provider, model] of [
    ["openai", "gpt-4o-mini"],
    ["openai", "gpt-5-chat-latest"],
    ["compatible", "customer/gpt-6-luna"],
    ["compatible", "gpt-6-luna-local"],
    ["compatible", "claude-sonnet-5-6-custom"],
    ["compatible", "o3-mini:latest"],
    ["compatible", "openai/custom"],
    ["ollama", "gpt-6-luna"],
    ["lmstudio", "gpt-5.4"],
  ]) {
    assert.deepEqual(await request(provider, model), {
      text,
      inputTokens: null,
      outputTokens: null,
    });
    assert.deepEqual(body, {
      model,
      messages: [{ role: "user", content: prompt }],
      [provider === "openai" ? "max_completion_tokens" : "max_tokens"]: 2048,
    });
  }
  await request("openai", "gpt-6-luna");
  assert.deepEqual(body, {
    model: "gpt-6-luna",
    messages: [{ role: "user", content: prompt }],
    max_completion_tokens: 8192,
  });
  await request("openai", "gpt-6-luna", "ordinary", undefined, openAIBase);
  assert.deepEqual(body, {
    model: "gpt-6-luna",
    messages: [{ role: "user", content: prompt }],
  });
});

test("Claude returns only visible text and the provider's measured totals", async (t) => {
  let payload = {
    role: "assistant",
    stop_reason: "end_turn",
    content: [
      { type: "thinking", thinking: "hidden", signature: "fixture" },
      { type: "redacted_thinking", data: "hidden" },
      { type: "text", text: text.slice(0, 9) },
      { type: "text", text: text.slice(9) },
    ],
    usage: { input_tokens: 517, output_tokens: 2881 },
  };
  let sent;
  t.mock.method(globalThis, "fetch", async (url, options) => {
    sent = { url, body: JSON.parse(options.body) };
    return Response.json(payload);
  });
  for (const model of [
    "claude-opus-5-6",
    "claude-sonnet-5-5",
    "claude-haiku-5-5",
    "claude-sonnet-5-6",
    "claude-haiku-5-6",
    "claude-sonnet-5-6-20261201",
  ]) {
    assert.deepEqual(await request("anthropic", model), {
      text,
      inputTokens: 517,
      outputTokens: 2881,
    });
    assert.deepEqual(sent, {
      url: "https://fixture.invalid/v1/messages",
      body: {
        model,
        max_tokens: 8192,
        messages: [{ role: "user", content: prompt }],
      },
    });
  }
  const model = "claude-opus-5-6";
  await request("anthropic", model, "ordinary");
  assert.equal(sent.body.max_tokens, 2048);
  for (const change of [
    { stop_reason: "refusal" },
    { stop_reason: "max_tokens" },
    { content: [...payload.content, { type: "tool_use", name: "example" }] },
    { content: [{ type: "thinking", text }] },
  ]) {
    const original = payload;
    payload = { ...original, ...change };
    assert.deepEqual(await request("anthropic", model), {
      text: "",
      inputTokens: 517,
      outputTokens: 2881,
    });
    payload = original;
  }
});

test("compatible choices expose only the first safe answer, never a substitute for refusal or truncation", async (t) => {
  const first = choice([{ type: "text", text }]);
  let payload = { choices: [first, choice("unused")], usage };
  const calls = t.mock.method(globalThis, "fetch", async () =>
    Response.json(payload),
  );
  const run = () => request("compatible", "gpt-6-luna");
  assert.deepEqual(await run(), {
    text,
    inputTokens: 1362,
    outputTokens: 2430,
  });
  const refused = choice(text);
  refused.message.refusal = "Declined";
  const tool = choice(text);
  tool.message.tool_calls = [{ type: "function" }];
  for (const choices of [
    [refused, first],
    [{ ...first, refusal: "Declined" }, first],
    [tool, first],
    [first, tool],
    [choice(""), first],
    [{ ...first, finish_reason: "length" }, first],
    [choice([{ type: "refusal", text }])],
    [choice("x".repeat(24577))],
    [choice("invalid\0text")],
  ]) {
    payload = { choices, usage };
    assert.deepEqual(await run(), {
      text: "",
      inputTokens: 1362,
      outputTokens: 2430,
    });
  }
  const before = calls.mock.callCount();
  payload = exhausted(8192);
  assert.deepEqual(await run(), {
    text: "",
    inputTokens: 1362,
    outputTokens: 8192,
  });
  assert.equal(calls.mock.callCount(), before + 1);
});

test("a fully measured reasoning-only connection check stays at 64 tokens and cannot authorize a transcript", async (t) => {
  let payload = exhausted(64);
  const sent = [];
  t.mock.method(globalThis, "fetch", async (_url, options) => {
    sent.push(JSON.parse(options.body));
    return Response.json(payload);
  });
  const model = "gpt-6-luna";
  assert.deepEqual(
    await request("openai", model, "connect", undefined, openAIBase),
    {
      text: "",
      inputTokens: 1362,
      outputTokens: 64,
    },
  );
  assert.deepEqual(sent, [
    {
      model,
      messages: [{ role: "user", content: "Reply with OK." }],
      max_completion_tokens: 64,
    },
  ]);
  await assert.rejects(request("openai", model, "ordinary"));
  await assert.rejects(request("compatible", "custom", "connect"));
  payload.usage.completion_tokens_details.reasoning_tokens = 63;
  await assert.rejects(request("openai", model, "connect"));
  payload = {
    stop_reason: "max_tokens",
    content: [{ type: "thinking", thinking: "hidden" }],
    usage: { input_tokens: 12, output_tokens: 64 },
  };
  assert.deepEqual(await request("anthropic", "claude-opus-5-6", "connect"), {
    text: "",
    inputTokens: 12,
    outputTokens: 64,
  });
  assert.equal(sent.at(-1).max_tokens, 64);
});
