import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { createServer as listenSocket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { Runtime } from "../src/runtime.ts";

const controlTools = [
  "agent_run_cancel_queued",
  "agent_run_edit_queued",
  "agent_run_retry",
  "ai_thread_send_prompt",
  "ai_thread_start",
  "run_compact",
  "run_interrupt",
  "run_invoke_action",
  "run_preview_restore",
  "run_resend_edited",
  "run_restore_files",
  "run_steer",
];

test("04 9-7: a run controls AI threads on its device without widening its permission mode", {
  timeout: 30000,
}, async (t) => {
  const dir = await realpath(await mkdtemp(join(tmpdir(), "ws-run-control-")));
  const workspaceId = randomUUID();
  const prev = new Map(
    [
      "WORK_SYSTEM_LOCAL_DATA_DIR",
      "WORK_SYSTEM_CODEX_PATH",
      "WS_FIXTURE_ISSUE_SOCKET",
      "WS_FIXTURE_SETTINGS",
    ].map((k) => [k, process.env[k]]),
  );
  // The server answers only the account check, so delegation is unavailable
  // and runs start without the server's tools.
  const service = createServer(async (req, res) => {
    for await (const _ of req);
    const name = req.url.split("/").at(-1);
    const value =
      name === "me.get"
        ? {
            member: { id: "alice", name: "alice", email: "alice@example.test" },
            workspace: { id: workspaceId },
          }
        : undefined;
    res
      .writeHead(value ? 200 : 503, { "Content-Type": "application/json" })
      .end(
        JSON.stringify(
          value ?? {
            error: { code: "unavailable", message: "fixture offline" },
          },
        ),
      );
  });
  await new Promise((ok) => service.listen(0, "127.0.0.1", ok));
  const harness = listenSocket(),
    sock = join(dir, "c.sock");
  await new Promise((ok) => harness.listen(sock, ok));
  process.env.WS_FIXTURE_ISSUE_SOCKET = sock;
  // The fixture accepts a full-access thread only with this set.
  process.env.WS_FIXTURE_SETTINGS = "1";
  process.env.WORK_SYSTEM_CODEX_PATH = fileURLToPath(
    new URL("fixtures/codex.mjs", import.meta.url),
  );
  process.env.WORK_SYSTEM_LOCAL_DATA_DIR = join(dir, "device");
  const rt = new Runtime();
  const sockets = [];
  t.after(async () => {
    for (const s of sockets) s.destroy();
    await rt.shutdown();
    harness.close();
    service.closeAllConnections();
    await new Promise((ok) => service.close(ok));
    for (const [k, v] of prev)
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    await rm(dir, { recursive: true, force: true });
  });
  // Names the step that stalls instead of timing out the whole test.
  const within = (label, promise, ms = 8000) =>
    Promise.race([
      promise,
      delay(ms, undefined, { ref: false }).then(() => {
        throw new Error(`Timed out: ${label}`);
      }),
    ]);
  await within(
    "bind",
    rt.parent({
      type: "bind",
      accountId: "alice",
      workspaceId,
      sessionCookie: "qa=alice",
      serverOrigin: `http://127.0.0.1:${service.address().port}`,
    }),
  );
  const channelId = randomUUID();
  const connectionId = rt.agents.connection("codex");
  const startRun = async (input) => {
    const next = once(harness, "connection");
    const started = await within(
      `start ${input.prompt}`,
      rt.command("local.agent.start", {
        channelId,
        harness: "codex",
        connectionId,
        ...input,
      }),
    );
    const [socket] = await within(`connect ${input.prompt}`, next);
    sockets.push(socket);
    return { ...started, socket };
  };
  const ended = async (threadId) => {
    for (let i = 0; i < 200; i++) {
      const run = rt.agents.store.runs(threadId).at(-1);
      if (run?.endedAt) return run;
      await delay(25);
    }
    throw new Error("The run didn't end.");
  };
  // The calling run asks before changes. The member's own run has full access.
  const caller = await startRun({ prompt: "Manage my threads." });
  const wide = await startRun({
    prompt: "Wide run.",
    permissionMode: "full-access",
  });
  assert.equal(
    rt.agents.store.runs(wide.threadId)[0].settings.permissionMode,
    "full-access",
  );
  const waiters = new Map();
  createInterface({ input: caller.socket }).on("line", (line) => {
    const p = JSON.parse(line);
    waiters.get(p.serial)?.(p);
    waiters.delete(p.serial);
  });
  const rpc = (id, method, params = {}) =>
    new Promise((ok, fail) => {
      const serial = randomUUID();
      const late = setTimeout(
        () => fail(new Error(`No answer to ${method} ${params.name ?? ""}`)),
        10000,
      );
      waiters.set(serial, (p) => {
        clearTimeout(late);
        if (p.body?.result) ok(p.body.result);
        else
          fail(
            new Error(`${method} ${params.name ?? ""}: ${JSON.stringify(p)}`),
          );
      });
      caller.socket.write(
        `${JSON.stringify({ serial, message: { jsonrpc: "2.0", id, method, params } })}\n`,
      );
    });
  const call = async (id, name, args) => {
    const result = await rpc(id, "tools/call", { name, arguments: args });
    return { isError: result.isError, ...JSON.parse(result.content[0].text) };
  };

  await rpc(0, "initialize", { protocolVersion: "2025-11-25" });
  const offered = new Map(
    (await rpc(1, "tools/list")).tools.map((tool) => [tool.name, tool]),
  );
  for (const name of controlTools) assert.ok(offered.has(name), name);
  assert.equal(
    offered.get("run_preview_restore").annotations.readOnlyHint,
    true,
  );
  assert.equal(
    offered.get("run_restore_files").annotations.destructiveHint,
    true,
  );
  for (const name of controlTools)
    assert.equal(
      offered.get(name).inputSchema.properties.actionApprovals,
      undefined,
      name,
    );

  // 9-8: no wider permission mode, approval settings, or credentials.
  const wider = await call(2, "ai_thread_start", {
    channelId,
    harness: "codex",
    prompt: "Do everything.",
    permissionMode: "full-access",
  });
  assert.equal(wider.error.code, "forbidden");
  for (const extra of [
    { actionApprovals: { posts: "always" } },
    { mcpToken: "secret" },
  ]) {
    const refused = await call(3, "ai_thread_start", {
      channelId,
      harness: "codex",
      prompt: "Do everything.",
      ...extra,
    });
    assert.equal(refused.error.code, "forbidden");
  }

  // The member's full-access run stops, and its retry would be wider.
  const stopped = await call(4, "run_interrupt", { threadId: wide.threadId });
  assert.equal(stopped.isError, undefined, JSON.stringify(stopped));
  const wideRun = await ended(wide.threadId);
  const retry = await call(5, "agent_run_retry", {
    threadId: wide.threadId,
    runId: wideRun.id,
    answerId: wideRun.answerId,
  });
  assert.equal(retry.error.code, "forbidden");
  assert.equal(rt.agents.store.runs(wide.threadId).length, 1);

  // A new thread without a mode takes the caller's, not a wider default.
  const next = once(harness, "connection");
  const started = await call(6, "ai_thread_start", {
    channelId,
    harness: "codex",
    prompt: "Summarize the channel.",
  });
  assert.equal(started.isError, undefined, JSON.stringify(started));
  const [childSocket] = await within("connect child", next);
  sockets.push(childSocket);
  const child = rt.agents.store.runs(started.threadId)[0];
  assert.equal(child.id, started.runId);
  assert.equal(child.prompt, "Summarize the channel.");
  assert.equal(child.settings.permissionMode, "ask");
  childSocket.write('{"finish":true}\n');
  const childRun = await ended(started.threadId);

  // Codex has no file checkpoint, so restore stops before a token is issued.
  const target = {
    threadId: started.threadId,
    runId: childRun.id,
    answerId: childRun.answerId,
  };
  const preview = await call(7, "run_preview_restore", target);
  assert.equal(preview.status, "unavailable");
  assert.equal(preview.reason, "unsupported_harness");
  const restore = await call(8, "run_restore_files", target);
  assert.equal(restore.error.code, "unsupported_harness");
  const busy = await call(9, "run_preview_restore", {
    threadId: caller.threadId,
    runId: caller.runId,
    answerId: rt.agents.store.runs(caller.threadId)[0].answerId,
  });
  assert.equal(busy.error.code, "run_active");

  // A prompt to the caller's own running thread waits in the queue (04 4-8),
  // where the queue tools edit and cancel it.
  const queued = await call(10, "ai_thread_send_prompt", {
    threadId: caller.threadId,
    prompt: "Then check the tests.",
  });
  assert.equal(queued.isError, undefined, JSON.stringify(queued));
  const queue = async () =>
    (await rt.command("local.agent.queueList", { threadId: caller.threadId }))
      .rows;
  const [waiting] = await queue();
  assert.equal(waiting.prompt, "Then check the tests.");
  const edited = await call(12, "agent_run_edit_queued", {
    threadId: caller.threadId,
    runId: waiting.runId,
    revision: waiting.revision,
    prompt: "Then run the tests.",
  });
  assert.equal(edited.isError, undefined, JSON.stringify(edited));
  // Queue edits and cancels wait for the server's receipt (04 4-8), so the
  // device records the action with its draft and leaves the row until then.
  const result = (requestId) =>
    rt.command("local.agent.queueResult", {
      threadId: caller.threadId,
      requestId,
    });
  const editRecord = await result(edited.requestId);
  assert.equal(editRecord.runId, waiting.runId);
  assert.equal(editRecord.draft.prompt, "Then run the tests.");
  assert.equal(editRecord.receipt, null);
  const canceled = await call(13, "agent_run_cancel_queued", {
    threadId: caller.threadId,
    runId: waiting.runId,
    revision: waiting.revision,
  });
  assert.equal(canceled.isError, undefined, JSON.stringify(canceled));
  const cancelRecord = await result(canceled.requestId);
  assert.equal(cancelRecord.runId, waiting.runId);
  assert.equal(cancelRecord.receipt, null);
  const unknown = await call(11, "run_compact", { threadId: randomUUID() });
  assert.equal(unknown.error.code, "not_found");

  caller.socket.write('{"finish":true}\n');
  await ended(caller.threadId);
});
