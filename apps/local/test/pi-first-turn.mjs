import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { sideMarker } from "../src/agent-instructions.ts";
import { Runtime } from "../src/runtime.ts";

test("a Work System turn reads its saved device model, streams the answer and retains its journal", {
  skip: process.platform !== "darwin",
}, async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "pi-first-turn-"));
  const old = process.env.WORK_SYSTEM_LOCAL_DATA_DIR;
  process.env.WORK_SYSTEM_LOCAL_DATA_DIR = dir;
  let rt = new Runtime();
  const key = randomUUID();
  const modelId = randomUUID();
  const prompt = "Reply with the fixture greeting";
  const answer = "Hello from the provider fixture";
  const followUp = "What was the greeting?";
  const requests = [];
  const systems = [];
  const provider = createServer(async (req, res) => {
    assert.equal(req.headers.authorization, "Bearer " + key);
    if (req.url === "/v1/models") {
      res
        .writeHead(200, { "Content-Type": "application/json" })
        .end(JSON.stringify({ data: [{ id: "fixture-chat" }] }));
      return;
    }
    assert.equal(req.url, "/v1/chat/completions");
    let raw = "";
    for await (const chunk of req) raw += chunk;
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
    assert.equal(request.model, "fixture-chat");
    systems.push(
      request.messages
        .filter((m) => m.role === "system" || m.role === "developer")
        .map((m) => m.content)
        .join("\n"),
    );
    requests.push(
      request.messages
        .filter((m) => m.role !== "system" && m.role !== "developer")
        .map((m) => [
          m.role,
          typeof m.content === "string"
            ? m.content
            : m.content.map((c) => c.text).join(""),
        ]),
    );
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    for (const [content, reason] of [
      [requests.length === 1 ? answer : "The greeting was: " + answer, null],
      ["", "stop"],
    ]) {
      res.write(
        "data: " +
          JSON.stringify({
            id: "fixture",
            object: "chat.completion.chunk",
            model: "fixture-chat",
            created: 1,
            choices: [
              {
                index: 0,
                delta: { role: "assistant", content },
                finish_reason: reason,
              },
            ],
          }) +
          "\n\n",
      );
    }
    // The model reports usage in a last chunk without choices.
    res.write(
      "data: " +
        JSON.stringify({
          id: "fixture",
          object: "chat.completion.chunk",
          model: "fixture-chat",
          created: 1,
          choices: [],
          usage: {
            prompt_tokens: 120,
            completion_tokens: 8,
            total_tokens: 128,
            prompt_tokens_details: { cached_tokens: 20 },
          },
        }) +
        "\n\n",
    );
    res.end("data: [DONE]\n\n");
  });
  provider.listen(0, "127.0.0.1");
  await once(provider, "listening");
  const binding = {
    type: "bind",
    workspaceId: "fixture",
    accountId: "owner",
    serverOrigin: "https://workspace.example.test",
  };
  t.after(async () => {
    try {
      await rt.command("local.models.remove", { modelId });
    } finally {
      await rt.shutdown();
      provider.closeAllConnections();
      provider.close();
      if (old === undefined) delete process.env.WORK_SYSTEM_LOCAL_DATA_DIR;
      else process.env.WORK_SYSTEM_LOCAL_DATA_DIR = old;
      await rm(dir, { recursive: true, force: true });
    }
  });
  await rt.parent(binding);
  const registration = await rt.command("local.models.connect", {
    method: "api_key",
    provider: "compatible",
    baseUrl: "http://127.0.0.1:" + provider.address().port + "/v1",
    apiKey: key,
  });
  await rt.command("local.models.save", {
    modelId,
    connectionId: registration.connectionId,
  });
  const harness = "work-system";
  const scope = { expectedMemberId: "owner", expectedWorkspaceId: "fixture" };
  const inspected = await rt.command("local.agent.inspect", {
    harness,
    aiModelId: modelId,
    ...scope,
  });
  const { connectionId } = inspected;
  assert.deepEqual(
    inspected.models.map((m) => m.model),
    ["fixture-chat"],
  );
  assert.deepEqual(inspected.boundModels, [
    { aiModelId: modelId, modelIds: ["fixture-chat"] },
  ]);
  const agent = {
    harness,
    connectionId,
    model: "fixture-chat",
    aiModelId: modelId,
    prefix: "Work System",
    alias: "fixture",
    efforts: [],
  };
  await assert.rejects(
    rt.command("local.agent.registrations.add", {
      ...scope,
      agent: { ...agent, model: "absent" },
    }),
    { code: "model_unavailable" },
  );
  await rt.command("local.agent.registrations.add", { ...scope, agent });
  assert.equal(
    (await rt.command("local.agent.registrations.get", scope)).agents[0]
      .aiModelId,
    modelId,
  );
  const { threadId, runId } = await rt.command("local.agent.start", {
    harness,
    connectionId,
    model: "fixture-chat",
    aiModelId: modelId,
    channelId: "fixture-channel",
    prompt,
    permissionMode: "full-access",
    workspaceName: "Fixture-" + modelId,
  });
  let run;
  for (let i = 0; i < 200; i++) {
    run = (await rt.command("local.agent.read", { threadId })).runs.find(
      (r) => r.id === runId,
    );
    if (run?.endedAt) break;
    await delay(25);
  }
  assert.equal(run.state, "completed", run.error);
  assert.equal(run.answer, answer);
  // The composer's context size and the model's usage read these (04 3-6).
  assert.deepEqual(run.contextUsage.last, {
    inputTokens: 120,
    outputTokens: 8,
    totalTokens: 128,
  });
  assert.deepEqual(requests, [[["user", prompt]]]);
  const view = await rt.command("local.agent.getRun", {
    threadId,
    answerId: run.answerId,
  });
  assert.equal(view.run.body, answer);
  assert.equal(view.run.harness, harness);
  assert.equal(
    view.items.find((i) => i.entry.kind === "message")?.entry.detail.text,
    answer,
  );
  await rt.shutdown();
  rt = new Runtime();
  await rt.parent(binding);
  // The thread keeps the permission sent with its last prompt (04 4-7).
  const saved = await rt.command("local.agent.promptSettings", {
    ...scope,
    threadId,
  });
  assert.equal(saved.permissionMode, "full-access");
  assert.equal(saved.model, "fixture-chat");
  const resumed = await rt.command("local.agent.reply", {
    ...scope,
    threadId,
    prompt: followUp,
  });
  assert.equal(resumed.threadId, threadId);
  let second;
  for (let i = 0; i < 200; i++) {
    second = (await rt.command("local.agent.read", { threadId })).runs.find(
      (r) => r.id === resumed.runId,
    );
    if (second?.endedAt) break;
    await delay(25);
  }
  assert.equal(second.state, "completed", second.error);
  assert.equal(second.answer, "The greeting was: " + answer);
  assert.deepEqual(requests[1], [
    ["user", prompt],
    ["assistant", answer],
    ["user", followUp],
  ]);
  assert.equal(requests.length, 2);
  // A side conversation starts from the parent history up to its boundary (04 4-13).
  const side = await rt.command("local.agent.startSide", {
    harness,
    connectionId,
    model: "fixture-chat",
    aiModelId: modelId,
    channelId: "fixture-channel",
    prompt: "Side question",
    parentAiThreadId: threadId,
    parentThreadId: second.answerId,
    workspaceName: "Fixture-" + modelId,
  });
  let sideRun;
  for (let i = 0; i < 200; i++) {
    sideRun = (
      await rt.command("local.agent.read", { threadId: side.threadId })
    ).runs.find((r) => r.id === side.runId);
    if (sideRun?.endedAt) break;
    await delay(25);
  }
  assert.equal(sideRun.state, "completed", sideRun.error);
  assert.equal(requests[2].length, 2);
  const [[role, history], request] = requests[2];
  assert.equal(role, "user");
  assert.deepEqual(request, ["user", "Side question"]);
  assert.ok(!systems[2].includes(prompt) && !systems[2].includes(sideMarker));
  const inherited = history
    .split("<conversation_history>\n")[1]
    ?.split("\n</conversation_history>")[0];
  assert.ok(inherited?.includes(prompt), systems[2]);
  assert.ok(inherited.includes(followUp));
  assert.ok(inherited.includes(answer));
  assert.ok(
    history.indexOf(sideMarker) > history.indexOf("</conversation_history>"),
  );
});
