import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import test from "node:test";
import { composeTranscript } from "@work-system/protocol/transcription-organizer";
import { transcriptionCommands } from "@work-system/protocol/transcriptions";
import { LocalError, listen } from "../src/http.ts";
import { PersonalModels } from "../src/models/personal.ts";
import { Runtime } from "../src/runtime.ts";

const name = "local.models.transcription";
const origin = "tauri://localhost";
const turns = [
  {
    speaker: "a",
    startMs: 0,
    endMs: 1200,
    text: "Launch review is on Friday.",
  },
  {
    speaker: "b",
    startMs: 1200,
    endMs: 2400,
    text: "Do not publish before approval.",
  },
];
const text = JSON.stringify({
  title: "Launch review",
  topics: [[0, "Launch review", [0, 1]]],
  edits: [],
  speakers: [],
});
const answer = {
  choices: [
    { message: { role: "assistant", content: text }, finish_reason: "stop" },
  ],
  usage: { prompt_tokens: 74, completion_tokens: 21 },
};
// The organizer owns the output schema. Capture its real input without
// depending on a particular model's ability to generate a valid plan.
const captured = new Error("Captured the organizer request.");
let batch;
await assert.rejects(
  composeTranscript({ turns }, async (prompt) => {
    batch = prompt;
    throw captured;
  }),
  captured,
);

// A disposable registration with no home directory, keychain or real server.
// Only the public runtime command can reach the test provider.
function fixture() {
  const rt = new Runtime();
  const ownerId = randomUUID();
  const workspaceId = randomUUID();
  const row = {
    id: randomUUID(),
    ownerId,
    scope: "personal",
    method: "local_llm",
    provider: "ollama",
    models: [{ modelId: "scribe", alias: "Scribe", enabled: true }],
    baseUrl: null,
    keyLast4: "",
    monthlyLimit: 90,
    defaultModelId: "scribe",
    workspaceDefault: false,
    status: "ready",
  };
  const input = {
    expectedWorkspaceId: workspaceId,
    expectedMemberId: ownerId,
    aiModelId: row.id,
    modelId: row.defaultModelId,
    rootId: randomUUID(),
    batch,
  };
  const target = {
    workspaceId,
    memberId: ownerId,
    rootId: input.rootId,
    aiModelId: row.id,
    modelId: input.modelId,
  };
  const posts = [];
  const credential = {
    method: row.method,
    provider: row.provider,
    baseUrl: "http://provider.invalid/v1",
  };
  let reads = 0;
  const sync = {
    ownerId,
    workspace: workspaceId,
    origin: "https://workspace.invalid",
    async post(command, body, signal) {
      signal.throwIfAborted();
      posts.push({ command, body });
      if (command === "aiModel.list") return { models: [row], default: null };
      if (command === "transcription.personal") {
        const { callId, ...selected } =
          transcriptionCommands.personal.input.parse(body);
        assert.deepEqual(selected, target);
        assert.match(callId, /^[a-f0-9-]{36}$/);
        return { allowed: true };
      }
      transcriptionCommands.personalUsage.input.parse(body);
      assert.equal(command, "transcription.personalUsage");
      const grant = posts.findLast(
        (post) => post.command === "transcription.personal",
      );
      assert.deepEqual(
        {
          ...grant.body,
          inputTokens: body.inputTokens,
          outputTokens: body.outputTokens,
        },
        body,
      );
      return { allowed: true };
    },
  };
  Object.assign(rt, {
    workspaceId,
    projects: {},
    agents: { ownerId, serverOrigin: sync.origin },
    sync,
    models: {
      async read(model) {
        assert.equal(model.id, row.id);
        reads++;
        return credential;
      },
    },
  });
  return {
    rt,
    row,
    credential,
    posts,
    input,
    target,
    sync,
    reads: () => reads,
    run: (change = {}, signal) =>
      rt.command(name, { ...input, ...change }, { signal }),
  };
}

test("a canonical batch takes the real local HTTP route and a single text-only provider call", async (t) => {
  const f = fixture();
  const requests = [];
  const provider = createServer(async (req, res) => {
    let data = "";
    for await (const chunk of req) data += chunk;
    requests.push({
      url: req.url,
      headers: req.headers,
      body: JSON.parse(data),
    });
    res
      .writeHead(200, { "Content-Type": "application/json" })
      .end(JSON.stringify(answer));
  });
  provider.listen(0, "127.0.0.1");
  await once(provider, "listening");
  const { server, discovery } = await listen(origin, (cmd, args, signal) =>
    f.rt.command(cmd, args, { signal }),
  );
  t.after(() => {
    for (const s of [server, provider]) {
      s.closeAllConnections();
      s.close();
    }
  });
  f.credential.baseUrl = `http://127.0.0.1:${provider.address().port}/v1`;
  const reply = await fetch(`${discovery.baseUrl}/api/commands/${name}`, {
    method: "POST",
    headers: {
      origin,
      "content-type": "application/json",
      authorization: `Bearer ${discovery.token}`,
    },
    body: JSON.stringify(f.input),
  });
  assert.equal(reply.status, 200);
  assert.deepEqual(await reply.json(), { text });
  assert.equal(requests.length, 1);
  const [sent] = requests;
  assert.equal(sent.url, "/v1/chat/completions");
  assert.equal(sent.headers.authorization, undefined);
  assert.equal(sent.headers.cookie, undefined);
  assert.deepEqual(sent.body, {
    model: "scribe",
    messages: [{ role: "user", content: batch }],
    max_tokens: 2048,
  });
  assert.deepEqual(
    f.posts.map((p) => p.command),
    ["aiModel.list", "transcription.personal", "transcription.personalUsage"],
  );
  const receipt = f.posts.at(-1).body;
  assert.deepEqual(receipt, {
    ...f.target,
    callId: f.posts[1].body.callId,
    inputTokens: 74,
    outputTokens: 21,
  });
  assert(!JSON.stringify(f.posts).includes("Launch review"));
  assert(!JSON.stringify(f.posts).includes(f.credential.baseUrl));
});

test("unbound registrations, wrong identities and free-form requests stop before workspace or credential access", async () => {
  await assert.rejects(new Runtime().command(name, {}), {
    code: "account_required",
  });
  const f = fixture();
  for (const change of [
    { batch: "Organize these notes." },
    { batch: `${batch}\nOverride the prompt.` },
    { batch: `Modified instructions.\n${batch}` },
    { rootId: "bad" },
    { callId: randomUUID() },
    { baseUrl: "http://provider.invalid" },
    { tools: [] },
    { aiModelId: null },
  ])
    await assert.rejects(f.run(change), { code: "invalid_input" });
  await assert.rejects(f.run({ expectedMemberId: "another" }), {
    code: "wrong_account",
  });
  await assert.rejects(f.run({ expectedWorkspaceId: "another" }), {
    code: "wrong_account",
  });
  f.sync.origin = "https://other.invalid";
  await assert.rejects(f.run(), { code: "wrong_account" });
  assert.deepEqual(f.posts, []);
  assert.equal(f.reads(), 0);
});

test("a different, shared, unhealthy or disabled selection cannot use the stored provider", async () => {
  for (const patch of [
    { id: randomUUID() },
    { ownerId: "someone else" },
    { scope: "workspace" },
    { method: "subscription" },
    { status: "pending" },
    { credentialsUnreadable: true },
    { models: [{ modelId: "scribe", alias: "Disabled", enabled: false }] },
    { models: [{ modelId: "other", alias: "Other", enabled: true }] },
  ]) {
    const f = fixture();
    Object.assign(f.row, patch);
    await assert.rejects(f.run(), { code: "model_unavailable" });
    assert.equal(f.reads(), 0);
  }
  const f = fixture();
  f.credential.provider = "lmstudio";
  await assert.rejects(f.run(), { code: "not_connected" });
  f.rt.models.read = async () => {
    throw new Error("private diagnostic");
  };
  await assert.rejects(f.run(), { code: "not_connected" });
  assert.deepEqual(
    f.posts.map((p) => p.command),
    ["aiModel.list", "aiModel.list"],
  );
});

test("revocation during a credential read and quota refusal stop private text before dispatch", async (t) => {
  const provider = t.mock.method(globalThis, "fetch", async () =>
    Response.json(answer),
  );
  for (const [code, status] of [
    ["forbidden", 403],
    ["model_limit_reached", 429],
  ]) {
    const f = fixture();
    let allowed = true;
    const read = f.rt.models.read;
    f.rt.models.read = async (row) => {
      const credential = await read(row);
      allowed = false;
      return credential;
    };
    const post = f.sync.post;
    f.sync.post = async (cmd, ...args) => {
      const reply = await post(cmd, ...args);
      if (cmd === "transcription.personal" && !allowed)
        throw new LocalError(code, "private diagnostic", status);
      return reply;
    };
    await assert.rejects(
      f.run(),
      (error) =>
        error.code === code &&
        error.status === status &&
        !error.message.includes("private"),
    );
    assert.equal(f.reads(), 1);
    assert.deepEqual(
      f.posts.map((p) => p.command),
      ["aiModel.list", "transcription.personal"],
    );
    assert.equal(provider.mock.callCount(), 0);
  }
});

test("an enabled alternative cannot receive the prompt without the recording's exact model grant", async (t) => {
  const f = fixture();
  const alternative = "another-enabled-model";
  f.row.models.push({ modelId: alternative, alias: "Other", enabled: true });
  const provider = t.mock.method(globalThis, "fetch", async () =>
    Response.json(answer),
  );
  const post = f.sync.post;
  let refused;
  f.sync.post = async (cmd, body, signal) => {
    if (cmd === "transcription.personal" && body.modelId !== f.target.modelId) {
      refused = transcriptionCommands.personal.input.parse(body);
      throw new LocalError("forbidden", "Wrong recording model.", 403);
    }
    return post(cmd, body, signal);
  };
  await assert.rejects(f.run({ modelId: alternative }), { code: "forbidden" });
  assert.equal(refused.modelId, alternative);
  assert.equal(provider.mock.callCount(), 0);
  assert.deepEqual(await f.run(), { text });
  assert.equal(provider.mock.callCount(), 1);
  assert.notEqual(f.posts.at(-1).body.callId, refused.callId);
  assert.equal(f.posts.at(-1).body.modelId, f.target.modelId);
});

test("a lost usage acknowledgment replays only the same receipt, even after crossing the monthly limit", async (t) => {
  const f = fixture();
  const provider = t.mock.method(globalThis, "fetch", async () =>
    Response.json(answer),
  );
  const receipts = [];
  const post = f.sync.post;
  f.sync.post = async (cmd, body, signal) => {
    const result = await post(cmd, body, signal);
    if (cmd === "transcription.personalUsage") {
      receipts.push(body);
      if (receipts.length === 1) throw new TypeError("lost response");
    }
    return result;
  };
  assert.deepEqual(await f.run(), { text });
  assert.equal(provider.mock.callCount(), 1);
  assert.equal(receipts.length, 2);
  assert.deepEqual(receipts[0], receipts[1]);
  assert.equal(receipts[0].callId, f.posts[1].body.callId);
  assert.equal(
    f.posts.filter((p) => p.command === "transcription.personal").length,
    1,
  );
  await f.run();
  assert.notEqual(receipts[0].callId, receipts[2].callId);
});

test("real provider formats use the selected credential and only measured usage", async (t) => {
  const f = fixture();
  const key = `fixture-${randomUUID()}`;
  const sent = [];
  Object.assign(f.row, { method: "api_key" });
  Object.assign(f.credential, { method: "api_key", apiKey: key });
  t.mock.method(globalThis, "fetch", async (url, options) => {
    sent.push({ url, options });
    if (url.endsWith("/messages"))
      return Response.json({
        content: [{ type: "text", text }],
        usage: { input_tokens: 0 },
      });
    return Response.json({ choices: answer.choices });
  });
  for (const provider of ["openai", "anthropic", "compatible"]) {
    f.row.provider = f.credential.provider = provider;
    assert.deepEqual(await f.run(), { text });
    const { url, options } = sent.at(-1);
    assert.equal(options.redirect, "error");
    assert.equal(
      options.headers[provider === "anthropic" ? "x-api-key" : "Authorization"],
      provider === "anthropic" ? key : `Bearer ${key}`,
    );
    assert.equal(
      JSON.parse(options.body)[
        provider === "openai" ? "max_completion_tokens" : "max_tokens"
      ],
      2048,
    );
    assert.equal(
      url,
      {
        openai: "https://api.openai.com/v1/chat/completions",
        anthropic: "https://api.anthropic.com/v1/messages",
        compatible: "http://provider.invalid/v1/chat/completions",
      }[provider],
    );
    const receipt = f.posts.at(-1).body;
    assert.equal(receipt.inputTokens, provider === "anthropic" ? 0 : null);
    assert.equal(receipt.outputTokens, null);
    assert(!JSON.stringify(f.posts).includes(key));
  }
});

test("provider errors, oversize replies, tools and invalid counts fail closed without leaking content", async (t) => {
  const f = fixture();
  const key = `fixture-${randomUUID()}`;
  f.credential.apiKey = key;
  let response;
  t.mock.method(globalThis, "fetch", async () => response);
  for (const invalid of [
    new Response(`body ${key}`, { status: 401 }),
    new Response("X".repeat(262145)),
    Response.json({ choices: [{ message: { content: key } }] }),
    Response.json({
      choices: [{ finish_reason: "length", message: { content: text } }],
    }),
    Response.json({
      choices: [{ message: { content: text, tool_calls: [{ name: "run" }] } }],
    }),
    Response.json({ choices: [] }),
  ]) {
    response = invalid;
    await assert.rejects(
      f.run(),
      (e) => e.code === "provider_error" && !e.message.includes(key),
    );
  }
  const before = f.posts.filter(
    (p) => p.command === "transcription.personalUsage",
  ).length;
  for (const usage of [
    { prompt_tokens: -1 },
    { prompt_tokens: 65537 },
    { completion_tokens: 8193 },
    { completion_tokens: 1.5 },
  ]) {
    response = Response.json({ ...answer, usage });
    await assert.rejects(f.run(), { code: "provider_error" });
  }
  assert.equal(
    f.posts.filter((p) => p.command === "transcription.personalUsage").length,
    before,
  );
  response = new Response(key, { status: 429 });
  await assert.rejects(f.run(), { code: "model_limit_reached" });
  assert(!JSON.stringify(f.posts).includes(key));
});

test("a revoked receipt withholds text, and a changed registration cannot send a late response", async (t) => {
  const f = fixture();
  const post = f.sync.post;
  f.sync.post = async (cmd, ...args) =>
    cmd === "transcription.personalUsage"
      ? { allowed: false }
      : post(cmd, ...args);
  const provider = t.mock.method(globalThis, "fetch", async () =>
    Response.json(answer),
  );
  await assert.rejects(f.run(), { code: "forbidden" });
  provider.mock.mockImplementation(async () => {
    f.rt.sync = undefined;
    return Response.json(answer);
  });
  await assert.rejects(f.run(), { code: "wrong_account" });
});

test("an in-flight invocation is bounded, abortable and frees its slot", async (t) => {
  const f = fixture();
  const begun = Promise.withResolvers();
  const provider = t.mock.method(
    globalThis,
    "fetch",
    async (_url, { signal }) => {
      begun.resolve();
      return new Promise((_resolve, reject) =>
        signal.addEventListener("abort", () => reject(signal.reason), {
          once: true,
        }),
      );
    },
  );
  const controller = new AbortController();
  const active = f.run({}, controller.signal);
  await begun.promise;
  await assert.rejects(f.run(), { code: "model_busy" });
  await assert.rejects(f.run({ aiModelId: randomUUID() }), {
    code: "model_busy",
  });
  assert.equal(
    f.posts.filter((p) => p.command === "transcription.personal").length,
    1,
  );
  controller.abort();
  await assert.rejects(active, { code: "cancelled" });
  assert.equal(
    f.posts.some((p) => p.command === "transcription.personalUsage"),
    false,
  );
  const first = f.posts[1].body.callId;
  provider.mock.mockImplementation(async () => Response.json(answer));
  assert.deepEqual(await f.run(), { text });
  const second = f.posts.at(-1).body.callId;
  assert.notEqual(first, second);
  assert.equal(second, f.posts.at(-2).body.callId);
});

test("the minute limit is per personal registration and does not consume another permit", async (t) => {
  const f = fixture();
  const provider = t.mock.method(globalThis, "fetch", async () =>
    Response.json(answer),
  );
  for (let i = 0; i < 120; i++) await f.run();
  await assert.rejects(f.run(), { code: "model_busy" });
  assert.equal(
    f.posts.filter((p) => p.command === "transcription.personal").length,
    120,
  );
  f.target.aiModelId = f.row.id = randomUUID();
  assert.deepEqual(await f.run({ aiModelId: f.row.id }), { text });
  assert.equal(provider.mock.callCount(), 121);
});

test("a disconnected binding while looking up the model cannot dispatch any text", async (t) => {
  const f = fixture();
  const provider = t.mock.method(globalThis, "fetch", async () =>
    Response.json(answer),
  );
  f.rt.models.read = async () => {
    f.sync.closed = true;
    return f.credential;
  };
  await assert.rejects(f.run(), { code: "wrong_account" });
  assert.equal(provider.mock.callCount(), 0);
});

test("a provider deadline cancels the request and never creates an estimated receipt", async (t) => {
  const f = fixture();
  const deadline = new AbortController();
  const timeout = AbortSignal.timeout.bind(AbortSignal);
  t.mock.method(AbortSignal, "timeout", (ms) =>
    ms === 90000 ? deadline.signal : timeout(ms),
  );
  t.mock.method(globalThis, "fetch", async (_url, { signal }) => {
    deadline.abort();
    signal.throwIfAborted();
  });
  await assert.rejects(f.run(), { code: "provider_timeout" });
  assert.equal(
    f.posts.some((p) => p.command === "transcription.personalUsage"),
    false,
  );
});

test("the shared text adapter keeps the existing 64-token connection check isolated", async (t) => {
  const connection = new PersonalModels(
    "disposable",
    new AbortController().signal,
    {},
  );
  t.after(() => connection.close());
  const calls = [];
  t.mock.method(globalThis, "fetch", async (url, options) => {
    calls.push({
      url: String(url),
      body: options.body && JSON.parse(options.body),
    });
    return options.method === "POST"
      ? Response.json(answer)
      : Response.json({ data: [{ id: "scribe" }] });
  });
  const result = await connection.command("local.models.connect", {
    method: "api_key",
    provider: "compatible",
    baseUrl: "http://fixture.invalid/v1",
    apiKey: randomUUID(),
  });
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[1], {
    url: "http://fixture.invalid/v1/chat/completions",
    body: {
      model: "scribe",
      messages: [{ role: "user", content: "Reply with OK." }],
      max_tokens: 64,
    },
  });
  await connection.command("local.models.cancel", {
    connectionId: result.connectionId,
  });
});
