import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { ConversationCache } from "../src/conversation-cache.ts";
import { Runtime } from "../src/runtime.ts";

test("only current prompt attachments reach pi while the project and parent remain readable and unchanged", {
  skip: process.platform !== "darwin",
  timeout: 30000,
}, async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "ws-pi-image-"));
  const old = process.env.WORK_SYSTEM_LOCAL_DATA_DIR;
  process.env.WORK_SYSTEM_LOCAL_DATA_DIR = join(dir, "registration");
  const modelId = randomUUID(),
    parent = randomUUID(),
    imageId = randomUUID();
  const model = "fixture-vision",
    prompt = "Describe the picture in the parent post.";
  const link = `![image](attachment://${imageId})`;
  const bytes =
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/lGQAAAAASUVORK5CYII=";
  let scenario = "allowed",
    read = false;
  let metadataReads = 0,
    parentReads = 0;
  const requests = [];
  const provider = createServer(async (req, res) => {
    if (req.url === "/v1/models") {
      res.writeHead(200, { "content-type": "application/json" }).end(
        JSON.stringify({
          data: [
            {
              id: model,
              input_modalities:
                scenario === "text" ? ["text"] : ["text", "image"],
            },
          ],
        }),
      );
      return;
    }
    assert.equal(req.url, "/v1/chat/completions");
    const body = [];
    for await (const b of req) body.push(b);
    const request = JSON.parse(Buffer.concat(body).toString());
    // Answers the key check that local.models.connect sends before saving the connection.
    if (!request.stream) {
      res.writeHead(200, { "Content-Type": "application/json" }).end(
        JSON.stringify({
          choices: [{ message: { role: "assistant", content: "OK" } }],
        }),
      );
      return;
    }
    requests.push(request);
    res.writeHead(200, { "content-type": "text/event-stream" });
    const current = requests.at(-1);
    if (
      ["question", "stop"].includes(scenario) &&
      current.messages.at(-1).role !== "tool"
    ) {
      const tool = current.tools?.find(
        (t) => t.function.name === "request_user_input",
      );
      if (tool) {
        const args = {
          header: "Palette",
          question: "Which color should I use?",
          options: [
            { label: "Blue", description: "Cool" },
            { label: "Red", description: "Warm" },
          ],
        };
        const tool_calls = [
          {
            index: 0,
            id: "call_palette",
            type: "function",
            function: {
              name: tool.function.name,
              arguments: JSON.stringify(args),
            },
          },
        ];
        res.write(
          "data: " +
            JSON.stringify({
              id: "fixture",
              model,
              created: 1,
              object: "chat.completion.chunk",
              choices: [
                {
                  index: 0,
                  delta: { role: "assistant", tool_calls },
                  finish_reason: "tool_calls",
                },
              ],
            }) +
            "\n\n",
        );
        res.end("data: [DONE]\n\n");
        return;
      }
    }
    const last = current.messages.at(-1);
    const reply =
      last.role === "tool"
        ? "Palette: " + JSON.parse(last.content).answers.choice.answers[0]
        : "Image receipt";
    for (const [content, finish_reason] of [
      [reply, null],
      ["", "stop"],
    ])
      res.write(
        "data: " +
          JSON.stringify({
            id: "fixture",
            model,
            created: 1,
            object: "chat.completion.chunk",
            choices: [
              {
                index: 0,
                delta: { role: "assistant", content },
                finish_reason,
              },
            ],
          }) +
          "\n\n",
      );
    res.end("data: [DONE]\n\n");
  });
  provider.listen(0, "127.0.0.1");
  await once(provider, "listening");
  const rt = new Runtime();
  const scope = { expectedWorkspaceId: "ws", expectedMemberId: "member" };
  await rt.parent({
    type: "bind",
    workspaceId: "ws",
    accountId: "member",
    serverOrigin: "https://fixture.invalid",
  });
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
  const repo = join(dir, "repo");
  execFileSync("git", ["init", "-q", "-b", "main", repo]);
  execFileSync("git", [
    "-C",
    repo,
    "remote",
    "add",
    "origin",
    "git@github.com:fixture/pictures.git",
  ]);
  await rt.projects.command("local.connectFolder", {
    projectId: "project",
    repository: "fixture/pictures",
    defaultBranch: "main",
    method: "existing",
    ...(await rt.projects.grant(repo)),
  });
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
  const size = Buffer.from(bytes, "base64").length;
  const draft = await rt.command("local.agent.attachment.begin", {
    ...scope,
    requestId: randomUUID(),
    name: "picked.png",
    size,
  });
  await rt.command("local.agent.attachment.upload", {
    ...scope,
    id: draft.id,
    name: "picked.png",
    size,
    offset: 0,
    data: bytes,
  });
  const picked = await rt.command("local.agent.attachment.get", {
    ...scope,
    id: draft.id,
  });
  const pickedLink = `![${picked.name}](attachment://${picked.id})`;
  const proof = {
    sequence: 1,
    receipt: "current_attachment",
    asOf: new Date().toISOString(),
    accessId: randomUUID(),
  };
  rt.agents.cache = new ConversationCache(
    rt.projects.dir,
    "member",
    async (name, input) => {
      if (name === "me.get")
        return {
          workspace: { id: "ws" },
          member: { id: scenario === "account" && read ? "other" : "member" },
        };
      if (name === "context.assemble") {
        assert.equal(input.channelId, "channel");
        assert.equal(
          input.threadId,
          scenario === "context-recent" ? undefined : parent,
        );
        const context = scenario === "no-context" ? "" : link;
        return {
          context,
          asOf: proof.asOf,
          cursor: proof,
          composition: {
            mode: "full",
            sensitive: true,
            coveredUntil: null,
            characters: context.length,
            eventCount: 0,
            threadIds: context ? [parent] : [],
            omitted: [],
          },
        };
      }
      if (name === "agentRun.checkPreparedContext") {
        assert.equal(input.channelId, "channel");
        assert.equal(
          input.threadId,
          scenario === "context-recent" ? undefined : parent,
        );
        assert.deepEqual(input.cursor, proof);
        return {
          allowed: ![
            "revoked-before",
            "revoked",
            "changed",
            "metadata",
            "draft-changed",
            "account",
          ].includes(scenario),
        };
      }
      if (name === "channel.get")
        return {
          id: "channel",
          projectId: scenario === "channel" ? null : "project",
        };
      if (name === "thread.get") {
        assert.equal(input.threadId, parent);
        parentReads++;
        if (scenario === "revoked-before" || (scenario === "revoked" && read))
          throw new Error("Post unavailable");
        return {
          thread: {
            id: parent,
            channelId: "channel",
            body: link + " " + link,
            editedAt:
              (scenario === "changed" || scenario === "draft-changed") &&
              parentReads > 1
                ? "2026-12-01T00:00:01Z"
                : null,
            deletedAt: null,
          },
        };
      }
      if (name === "attachment.get") {
        metadataReads++;
        assert.equal(input.id, imageId);
        return {
          id: imageId,
          ready: true,
          preview: "image/png",
          size: Buffer.from(bytes, "base64").length,
          name: scenario === "metadata" && read ? "changed.png" : "screen.png",
        };
      }
      if (name === "attachment.read") {
        assert.deepEqual(input, { id: imageId, offset: 0 });
        read = true;
        return { data: bytes };
      }
      throw new Error("Unexpected command " + name);
    },
    "ws",
  );
  for (scenario of [
    "context-parent",
    "allowed",
    "channel",
    "draft",
    "draft-changed",
    "context-recent",
    "no-context",
    "revoked-before",
    "revoked",
    "changed",
    "metadata",
    "account",
    "text",
  ]) {
    read = false;
    parentReads = 0;
    metadataReads = 0;
    const contextOnly =
      scenario.startsWith("context-") || scenario === "no-context";
    const localDraft = scenario.startsWith("draft");
    const attachment = localDraft ? pickedLink : link;
    const previous = requests.length;
    const turn = await rt.command("local.agent.start", {
      ...scope,
      ...choice,
      channelId: "channel",
      projectId: scenario === "channel" ? null : "project",
      parentThreadId: scenario === "context-recent" ? null : parent,
      prompt: contextOnly
        ? prompt
        : [prompt, attachment, attachment].join("\n"),
      context: scenario === "no-context" ? undefined : link,
    });
    let run;
    for (let i = 0; i < 200; i++) {
      run = (
        await rt.command("local.agent.read", { threadId: turn.threadId })
      ).runs.find((r) => r.id === turn.runId);
      if (run?.endedAt) break;
      await delay(25);
    }
    if (
      scenario === "allowed" ||
      scenario === "channel" ||
      scenario === "draft" ||
      scenario === "text" ||
      contextOnly
    ) {
      assert.equal(run.state, "completed", run.error);
      assert.equal(run.answer, "Image receipt");
      assert.equal(requests.length, previous + 1);
      const content = requests.at(-1).messages.at(-1).content;
      const images = Array.isArray(content)
        ? content.filter((c) => c.type === "image_url")
        : [];
      assert.deepEqual(
        images.map((c) => c.image_url.url),
        scenario === "text" || contextOnly
          ? []
          : ["data:image/png;base64," + bytes],
      );
      assert.equal(read, !contextOnly && !localDraft);
      if (contextOnly) {
        assert.equal(metadataReads, 0);
        assert.equal(parentReads, 0);
        assert.ok(
          !JSON.stringify(content).includes("Work System attachments:"),
        );
      } else {
        const text =
          typeof content === "string"
            ? content
            : content.find((b) => b.type === "text").text;
        const lines = text
          .split("Work System attachments:\n")
          .at(-1)
          .split("\n");
        assert.equal(lines.length, 1);
        const info = JSON.parse(lines[0]);
        assert.equal(info.size, size);
        assert.equal(
          info.uri,
          `attachment://${localDraft ? draft.id : imageId}`,
        );
        assert.ok(!info.path.startsWith(repo + "/"));
        assert.equal(info.name, localDraft ? "picked.png" : "screen.png");
      }
      const view = await rt.command("local.agent.getRun", {
        threadId: turn.threadId,
        answerId: run.answerId,
      });
      assert.equal(view.run.body, "Image receipt");
      assert.ok(!JSON.stringify(view).includes(bytes));
    } else {
      assert.equal(run.state, "failed", scenario);
      assert.equal(
        read,
        scenario !== "revoked-before" && !localDraft,
        scenario,
      );
      assert.equal(requests.length, previous, scenario);
    }
  }
  for (scenario of ["question", "stop"]) {
    const prev = requests.length;
    const turn = await rt.command("local.agent.start", {
      ...scope,
      ...choice,
      channelId: "channel",
      projectId: "project",
      parentThreadId: parent,
      prompt: prompt + "\n" + pickedLink,
      context: link,
      planMode: true,
    });
    const state = () =>
      rt.command("local.agent.read", { threadId: turn.threadId });
    let page;
    for (let i = 0; i < 200; i++) {
      page = await state();
      if (page.requests.length || page.runs[0].endedAt) break;
      await delay(25);
    }
    assert.equal(page.runs[0].state, "waiting_input", page.runs[0].error);
    assert.equal(page.requests.length, 1);
    const [card] = page.requests;
    assert.equal(card.kind, "question");
    assert.deepEqual(
      card.params.questions[0].options.map((o) => o.label),
      ["Blue", "Red"],
    );
    const response = {
      ...turn,
      requestId: card.requestId,
      responseId: randomUUID(),
      result: { answers: { choice: { answers: ["Blue"] } } },
    };
    if (scenario === "stop") {
      await rt.command("local.agent.stop", turn);
      await assert.rejects(rt.command("local.agent.respond", response), {
        code: "request_expired",
      });
      const stopped = await state();
      assert.equal(stopped.runs[0].state, "interrupted");
      assert.deepEqual(stopped.requests, []);
      const log = await rt.command("local.agent.getRun", {
        threadId: turn.threadId,
        answerId: stopped.runs[0].answerId,
      });
      assert.equal(
        log.items.find((i) => i.entry.request?.kind === "question").resolution
          .status,
        "expired",
      );
      assert.equal(requests.length, prev + 1);
      continue;
    }
    await assert.rejects(
      rt.command("local.agent.respond", {
        ...response,
        result: { answers: { choice: { answers: ["Green"] } } },
      }),
      { code: "invalid_response" },
    );
    assert.equal((await state()).requests.length, 1);
    await rt.command("local.agent.respond", response);
    for (let i = 0; i < 200; i++) {
      page = await state();
      if (page.runs[0].endedAt) break;
      await delay(25);
    }
    assert.equal(page.runs[0].state, "completed", page.runs[0].error);
    assert.equal(page.runs[0].answer, "Palette: Blue");
    assert.equal(requests.length, prev + 2);
    const last = requests.at(-1).messages.at(-1);
    assert.equal(last.role, "tool");
    assert.equal(last.tool_call_id, "call_palette");
    assert.ok(JSON.stringify(last.content).includes("Blue"));
    assert.ok(!JSON.stringify(requests.at(-1)).includes(bytes));
    const view = await rt.command("local.agent.getRun", {
      threadId: turn.threadId,
      answerId: page.runs[0].answerId,
    });
    const question = view.items.find(
      (i) => i.entry.request?.kind === "question",
    );
    assert.ok(question);
    assert.equal(question.resolution.outcome, "answered");
    assert.deepEqual(question.resolution.answer, response.result);
    const events = await rt.command("local.agent.events", turn);
    assert.equal(
      events.events.filter(
        (e) =>
          e.method === "item/tool/requestUserInput" && e.kind === "response",
      ).length,
      1,
    );
  }
});
