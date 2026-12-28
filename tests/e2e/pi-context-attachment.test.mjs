import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { registerHooks } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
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
  // Exercise the actual connect, save and reopen flow without ever loading
  // the device credential adapter. This test process owns the in-memory store.
  const vault = new URL(
    "../../apps/local/src/models/keychain.ts",
    import.meta.url,
  );
  const hooks = registerHooks({
    load(url, context, next) {
      if (url.split("?")[0] !== vault.href) return next(url, context);
      return {
        shortCircuit: true,
        format: "module",
        source: `
          const entries = new Map();
          export const operations = [];
          export async function keychain(op, id, value, service = "Work System personal model") {
            operations.push([service, op]);
            const key = JSON.stringify([service, id]);
            if (op === "read") return entries.get(key) ?? null;
            if (op === "save") entries.set(key, value);
            else if (op === "remove") entries.delete(key);
            else throw new Error("Unexpected fixture operation.");
            return null;
          }
        `,
      };
    },
  });
  t.after(() => hooks.deregister());
  const { operations } = await import(vault.href);
  assert.ok(
    Array.isArray(operations),
    "Only use the in-memory credential adapter",
  );
  const { Runtime } = await import("../../apps/local/src/runtime.ts");
  const dir = await mkdtemp(join(tmpdir(), "pi-attachment-get-"));
  const old = process.env.WORK_SYSTEM_LOCAL_DATA_DIR;
  const oldServer = process.env.WORK_SYSTEM_DATA_DIR;
  process.env.WORK_SYSTEM_DATA_DIR = join(dir, "server");
  process.env.WORK_SYSTEM_LOCAL_DATA_DIR = join(dir, "device");
  const runtime = new Runtime(),
    workspaceId = randomUUID(),
    projectId = randomUUID(),
    channelId = randomUUID(),
    sourceChannelId = randomUUID(),
    modelId = randomUUID();
  const secret = randomBytes(32).toString("hex");
  let provider, which;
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
    }
  });
  const host = await openDatabase(join(dir, "server"), undefined, {
    release: "a".repeat(40),
  });
  const db = host.db;
  const registry = makeRegistry();
  // Stop the Runtime, drain its outstanding HTTP requests, then close
  // PostgreSQL. listenToCommands registers the middle cleanup on this test.
  const http = await listenToCommands(t, db, registry, secret);
  t.after(async () => {
    await host.close();
    if (oldServer === undefined) delete process.env.WORK_SYSTEM_DATA_DIR;
    else process.env.WORK_SYSTEM_DATA_DIR = oldServer;
    if (old === undefined) delete process.env.WORK_SYSTEM_LOCAL_DATA_DIR;
    else process.env.WORK_SYSTEM_LOCAL_DATA_DIR = old;
    await rm(dir, { recursive: true, force: true });
  });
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
  const channel = { workspaceId, creatorId: a.id, type: "project", projectId };
  await db.insert(channels).values([
    { ...channel, id: channelId, name: "General" },
    { ...channel, id: sourceChannelId, name: "Images" },
  ]);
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
  const invoke = http.invoke;
  // Keep the on-demand source outside the initial delivery for the two
  // withdrawal cases. Losing an initial dependency interrupts registration
  // before the delegated attachment call can check the source itself.
  for (const id of [channelId, sourceChannelId]) {
    await invoke(a, "channel.join", { channelId: id });
    await invoke(b, "channel.join", { channelId: id });
  }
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
    post = await invoke(a, "thread.create", {
      channelId: which === "allowed" ? channelId : sourceChannelId,
      body: link,
    });
  }
  let first;
  let handshakes = 0;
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
    assert.equal(req.url, "/v1/chat/completions");
    // verifyKey makes a non-streaming probe before a credential is saved.
    if (!request.stream) {
      assert.equal(request.model, "fixture");
      assert.deepEqual(request.messages, [
        { role: "user", content: "Reply with OK." },
      ]);
      handshakes++;
      res.writeHead(200, { "content-type": "application/json" }).end(
        JSON.stringify({
          choices: [{ message: { role: "assistant", content: "OK" } }],
        }),
      );
      return;
    }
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
  assert.equal(handshakes, 1);
  assert.ok(
    operations.some(
      ([service, op]) =>
        service === "Work System personal model" && op === "save",
    ),
  );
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
  // Cache maintenance also calls attachment.get. Only the registered
  // run's reads of the selected attachment determine this race.
  const reads = [];
  for (const name of ["attachment.get", "attachment.read"]) {
    const entry = registry.commands.get(name);
    const original = entry.run;
    t.mock.method(entry, "run", async (input, ctx) => {
      const { runId } = ctx.actor;
      if (!runId || input.id !== attachmentId) return original(input, ctx);
      const read = { name, runId };
      reads.push(read);
      if (
        which === "before-delivery" &&
        name === "attachment.get" &&
        reads.filter((r) => r.name === name).length === 3
      )
        await invoke(a, "thread.delete", { threadId: post.id });
      try {
        return await original(input, ctx);
      } catch (error) {
        read.error = error.code;
        throw error;
      }
    });
  }
  for (which of ["allowed", "revoked", "before-delivery"]) {
    await postImage();
    const parent =
      which === "allowed"
        ? post
        : await invoke(a, "thread.create", {
            channelId,
            body: `Discuss the image with attachment ID ${attachmentId}`,
          });
    await invoke(b, "attachment.get", { id: attachmentId });
    reads.length = 0;
    first = true;
    const start = seen.length;
    const turn = await runtime.command("local.agent.start", {
      ...scope,
      ...agent,
      mcpToken: token,
      channelId,
      projectId,
      parentThreadId: parent.id,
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
    assert.ok(
      JSON.stringify(seen[start].messages).includes(attachmentId),
      which,
    );
    assert.deepEqual(
      reads.map((r) => r.name),
      which === "revoked"
        ? ["attachment.get"]
        : [
            "attachment.get",
            "attachment.read",
            "attachment.get",
            "attachment.get",
          ],
      which,
    );
    assert.ok(reads.every((r) => r.runId === turn.runId));
    assert.deepEqual(
      reads.flatMap((r) => r.error ?? []),
      which === "allowed" ? [] : ["not_found"],
    );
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
