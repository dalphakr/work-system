import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { Runtime } from "../../apps/local/src/runtime.ts";
import { makeRegistry } from "../../apps/server/src/commands.ts";
import { listenToCommands } from "../../apps/server/test/command-http.fixture.mjs";
import { signup } from "../../apps/server/test/directory-session.fixture.mjs";
import { openDatabase } from "../../packages/db/src/connection.ts";
import { models, workspaces } from "../../packages/db/src/schema/account.ts";
import { channels } from "../../packages/db/src/schema/conversations.ts";
import {
  projectMembers,
  projects,
  repositoryGrants,
} from "../../packages/db/src/schema/projects.ts";

test("pi opens a Context attachment only on its explicit delegated call and respects a revoked origin", {
  skip: process.platform !== "darwin",
  timeout: 60000,
}, async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "pi-attachment-get-"));
  const old = process.env.WORK_SYSTEM_LOCAL_DATA_DIR;
  process.env.WORK_SYSTEM_LOCAL_DATA_DIR = join(dir, "device");
  const runtime = new Runtime(),
    workspaceId = randomUUID(),
    projectId = randomUUID(),
    channelId = randomUUID(),
    modelId = randomUUID();
  const secret = randomBytes(32).toString("hex");
  let host, provider, which;
  const seen = [];
  const png =
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/lGQAAAAASUVORK5CYII=";
  t.after(async () => {
    try {
      if (runtime.models)
        await runtime.command("local.models.remove", { modelId });
    } finally {
      await runtime.shutdown();
      provider?.closeAllConnections();
      provider?.close();
      await host?.close();
      if (old === undefined) delete process.env.WORK_SYSTEM_LOCAL_DATA_DIR;
      else process.env.WORK_SYSTEM_LOCAL_DATA_DIR = old;
      await rm(dir, { recursive: true, force: true });
    }
  });
  host = await openDatabase(join(dir, "server"), undefined, {
    release: "a".repeat(40),
  });
  const db = host.db;
  await db.insert(workspaces).values({ id: workspaceId, name: "Test" });
  const a = await signup(host, "Author", workspaceId, secret),
    b = await signup(host, "Reader", workspaceId, secret);
  await db.insert(models).values({
    workspaceId,
    creatorId: a.id,
    modelId: "fixture",
    alias: "Fixture",
    baseUrl: "http://localhost",
    secret: "",
    keyLast4: "",
  });
  await db.insert(projects).values({
    id: projectId,
    workspaceId,
    name: "Pictures",
    identifier: "PIC",
    visibility: "public",
    repository: "fixture/pictures",
    repositoryId: "1",
    defaultBranch: "main",
  });
  await db.insert(channels).values({
    id: channelId,
    workspaceId,
    creatorId: a.id,
    type: "project",
    projectId,
    name: "General",
  });
  await db.insert(projectMembers).values([
    { projectId, userId: a.id, role: "owner" },
    { projectId, userId: b.id, role: "member" },
  ]);
  await db.insert(repositoryGrants).values(
    [a, b].map((m, i) => ({
      projectId,
      memberId: m.id,
      login: i ? "reader" : "author",
      state: "granted",
    })),
  );
  const http = await listenToCommands(t, db, makeRegistry(), secret);
  const invoke = http.invoke;
  await invoke(a, "channel.join", { channelId });
  await invoke(b, "channel.join", { channelId });
  let attachmentId, link, post;
  async function postImage() {
    attachmentId = randomUUID();
    await invoke(a, "attachment.upload", {
      id: attachmentId,
      name: "original.png",
      offset: 0,
      size: Buffer.from(png, "base64").length,
      data: png,
    });
    link = `![Original](attachment://${attachmentId})`;
    post = await invoke(a, "thread.create", { channelId, body: link });
  }
  const parent = await invoke(a, "thread.create", {
    channelId,
    body: "Discuss this image",
  });
  let first;
  provider = createServer(async (req, res) => {
    if (req.url === "/v1/models") {
      res.writeHead(200, { "content-type": "application/json" }).end(
        JSON.stringify({
          data: [{ id: "fixture", input_modalities: ["text", "image"] }],
        }),
      );
      return;
    }
    const chunks = [];
    for await (const part of req) chunks.push(part);
    const request = JSON.parse(Buffer.concat(chunks).toString());
    seen.push(request);
    if (first && which === "revoked")
      await invoke(a, "thread.delete", { threadId: post.id });
    const tool = request.tools?.some(
      (t) => t.function?.name === "attachment_get",
    );
    const nextToolResult = request.messages.find((m) => m.role === "tool");
    if (which === "allowed" && nextToolResult) {
      const file = JSON.parse(nextToolResult.content);
      assert.ok(
        (await realpath(file.path)).startsWith(
          (await realpath(dir)) + "/device/",
        ),
      );
      assert.equal((await readFile(file.path)).toString("base64"), png);
    }
    const question = first && tool;
    first = false;
    const delta = question
      ? {
          role: "assistant",
          tool_calls: [
            {
              index: 0,
              id: "call_read",
              type: "function",
              function: {
                name: "attachment_get",
                arguments: JSON.stringify({ id: attachmentId }),
              },
            },
          ],
        }
      : { role: "assistant", content: "Finished" };
    res.writeHead(200, { "content-type": "text/event-stream" });
    res.write(
      "data: " +
        JSON.stringify({
          id: "fixture",
          model: "fixture",
          created: 1,
          object: "chat.completion.chunk",
          choices: [
            {
              index: 0,
              delta,
              finish_reason: question ? "tool_calls" : "stop",
            },
          ],
        }) +
        "\n\n",
    );
    res.end("data: [DONE]\n\n");
  });
  provider.listen(0, "127.0.0.1");
  await once(provider, "listening");
  const who = b;
  await runtime.parent({
    type: "bind",
    workspaceId,
    accountId: who.id,
    serverOrigin: http.origin,
    sessionCookie: who.state.headers.get("cookie"),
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
  await runtime.projects.command("local.connectFolder", {
    projectId,
    repository: "fixture/pictures",
    defaultBranch: "main",
    method: "existing",
    ...(await runtime.projects.grant(repo)),
  });
  const scope = { expectedWorkspaceId: workspaceId, expectedMemberId: who.id };
  const saved = await runtime.command("local.models.connect", {
    provider: "compatible",
    method: "api_key",
    apiKey: randomUUID(),
    baseUrl: `http://127.0.0.1:${provider.address().port}/v1`,
  });
  await runtime.command("local.models.save", {
    modelId,
    connectionId: saved.connectionId,
  });
  const { connectionId } = await runtime.command("local.agent.inspect", {
    ...scope,
    harness: "work-system",
    aiModelId: modelId,
  });
  const agent = {
    harness: "work-system",
    connectionId,
    aiModelId: modelId,
    model: "fixture",
  };
  await runtime.command("local.agent.registrations.add", {
    ...scope,
    agent: { ...agent, prefix: "WS", alias: "Fixture", efforts: [] },
  });
  const { token } = await invoke(b, "auth.delegate", { agentId: connectionId });
  for (which of ["allowed", "revoked", "before-delivery"]) {
    await postImage();
    await invoke(b, "attachment.get", { id: attachmentId });
    if (which === "before-delivery") {
      let checks = 0;
      const revoke = async () => {
        if (++checks === 3)
          await invoke(a, "thread.delete", { threadId: post.id });
        else http.beforeNextCommand("attachment.get", revoke);
      };
      http.beforeNextCommand("attachment.get", revoke);
    }
    first = true;
    const start = seen.length;
    const turn = await runtime.command("local.agent.start", {
      ...scope,
      ...agent,
      mcpToken: token,
      channelId,
      projectId,
      parentThreadId: which === "allowed" ? post.id : parent.id,
      context: link,
      prompt: "Open the attachment in the context.",
    });
    let run;
    for (let i = 0; i < 300; i++) {
      run = (
        await runtime.command("local.agent.read", { threadId: turn.threadId })
      ).runs.find((r) => r.id === turn.runId);
      if (run?.endedAt) break;
      await delay(25);
    }
    if (which === "before-delivery") {
      assert.equal(run.state, "failed", run.error);
      assert.equal(seen.length, start + 1);
      assert.ok(!JSON.stringify(seen[start].messages).includes(png));
      await assert.rejects(invoke(b, "attachment.get", { id: attachmentId }), {
        status: 404,
      });
      continue;
    }
    assert.equal(run.state, "completed", run.error);
    assert.equal(seen.length, start + 2);
    assert.ok(!JSON.stringify(seen[start].messages).includes(png));
    const follow = seen[start + 1].messages;
    const result = follow.find((m) => m.role === "tool");
    assert.equal(result.tool_call_id, "call_read");
    if (which === "allowed") {
      const file = JSON.parse(result.content);
      assert.equal(file.uri, `attachment://${attachmentId}`);
      assert.equal(file.name, "original.png");
      assert.equal(file.size, Buffer.from(png, "base64").length);
      assert.ok(!file.path.startsWith(repo + "/"));
      assert.equal(
        follow
          .flatMap((m) => (Array.isArray(m.content) ? m.content : []))
          .filter(
            (block) => block.image_url?.url === "data:image/png;base64," + png,
          ).length,
        1,
      );
    } else {
      assert.ok(!JSON.stringify(follow).includes(png));
      assert.ok(!result.content.includes("original.png"));
      await assert.rejects(invoke(b, "attachment.get", { id: attachmentId }), {
        status: 404,
      });
    }
  }
});
