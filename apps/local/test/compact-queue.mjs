import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { Runtime } from "../src/runtime.ts";

const claudeSessionId = "claude-queue-session";
const codexSessionId = "fixture-session";

// Stands in for Claude Code's stream-json stdio protocol during normal turns
// and /compact requests, with a gate file so tests can hold compaction open
// deterministically while exercising the device queue (04 4-16, 4-17).
const claudeFixtureScript = `#!/usr/bin/env node
import { appendFileSync, existsSync, rmSync, writeFileSync } from "node:fs";
import { createInterface } from "node:readline";
if (process.argv.includes("--help")) {
  writeFileSync(
    1,
    [
      "Usage: claude [options]",
      "  --input-format <format>",
      "  --replay-user-messages",
      "  --forward-subagent-text",
      "  --system-prompt-snapshot <on|off>",
    ].join("\\n") + "\\n",
  );
  process.exit(0);
}
const traceFile = process.env.WS_CLAUDE_TRACE;
const record = (entry) => {
  if (traceFile) appendFileSync(traceFile, JSON.stringify(entry) + "\\n");
};
const send = (message) => process.stdout.write(JSON.stringify(message) + "\\n");
createInterface({ input: process.stdin }).on("line", (line) => {
  const m = JSON.parse(line);
  if (m.type === "control_request") {
    if (m.request.subtype === "initialize") {
      send({
        type: "control_response",
        response: {
          subtype: "success",
          request_id: m.request_id,
          response: {
            commands: [{ name: "review" }, { name: "compact" }],
          },
        },
      });
      return;
    }
    if (
      ["set_permission_mode", "set_model", "apply_flag_settings"].includes(
        m.request.subtype,
      )
    ) {
      send({
        type: "control_response",
        response: {
          subtype: "success",
          request_id: m.request_id,
          response: { mode: m.request.mode },
        },
      });
      return;
    }
    if (m.request.subtype === "interrupt") {
      send({
        type: "control_response",
        response: {
          subtype: "success",
          request_id: m.request_id,
          response: { still_queued: [] },
        },
      });
      send({
        type: "result",
        is_error: false,
        subtype: "error_during_execution",
        session_id: ${JSON.stringify(claudeSessionId)},
      });
      return;
    }
  }
  if (m.type === "user" && m.message?.content === "/compact") {
    record({
      type: "compact_start",
      sessionId: m.session_id ?? null,
      args: process.argv.slice(2),
    });
    const failFile = process.env.WS_CLAUDE_COMPACT_FAIL_FILE;
    const fail = Boolean(failFile && existsSync(failFile));
    if (fail) rmSync(failFile, { force: true });
    const finish = () => {
      record({
        type: "compact_end",
        sessionId: m.session_id ?? null,
        failed: fail,
      });
      if (fail) {
        send({
          type: "result",
          is_error: true,
          result: "The model could not summarize the context.",
          session_id: m.session_id,
        });
        return;
      }
      send({
        type: "system",
        subtype: "compact_boundary",
        session_id: m.session_id,
      });
      send({
        type: "result",
        is_error: false,
        result: "",
        session_id: m.session_id,
      });
    };
    const gateFile = process.env.WS_CLAUDE_COMPACT_GATE_FILE;
    if (gateFile) {
      const waitGate = setInterval(() => {
        if (!existsSync(gateFile)) return;
        clearInterval(waitGate);
        rmSync(gateFile, { force: true });
        finish();
      }, 15);
      waitGate.unref();
      return;
    }
    finish();
    return;
  }
  if (m.type === "user") {
    record({
      type: "turn_start",
      sessionId: m.session_id ?? null,
      prompt: m.message?.content ?? "",
      args: process.argv.slice(2),
    });
    send({
      type: "system",
      subtype: "init",
      session_id: ${JSON.stringify(claudeSessionId)},
    });
    send({
      ...m,
      session_id: ${JSON.stringify(claudeSessionId)},
      uuid: "prompt-replay",
      isReplay: true,
    });
    const text = "Answer: " + String(m.message?.content ?? "");
    send({
      type: "assistant",
      uuid: "answer-1",
      parent_tool_use_id: null,
      message: {
        model: "claude-sonnet-5-5",
        content: [{ type: "text", text }],
      },
    });
    send({
      type: "result",
      is_error: false,
      result: text,
      session_id: ${JSON.stringify(claudeSessionId)},
    });
  }
});
`;

async function until(check, label, attempts = 320, stepMs = 25) {
  for (let i = 0; i < attempts; i++) {
    const value = await check();
    if (value) return value;
    await delay(stepMs);
  }
  assert.fail(`Timed out waiting for ${label}`);
}

function deferred() {
  let resolve;
  const promise = new Promise((ok) => {
    resolve = ok;
  });
  return { promise, resolve };
}

function createQueueServer(store) {
  const rows = new Map();
  const receipts = new Map();
  const calls = [];
  let sendPromptGate = null;
  let claimMode = "allow";
  let claimGate = null;

  const holdSendPrompt = () => {
    const arrived = deferred();
    const release = deferred();
    sendPromptGate = { arrived, release };
    return {
      arrived: arrived.promise,
      release: () => {
        sendPromptGate = null;
        release.resolve();
      },
    };
  };

  const holdNextClaim = () => {
    const arrived = deferred();
    const release = deferred();
    claimMode = "hold";
    claimGate = { arrived, release };
    return {
      arrived: arrived.promise,
      release: (mode = "allow") => {
        claimMode = mode;
        claimGate = null;
        release.resolve(mode);
      },
    };
  };

  const handleQueueCommand = async (name, input) => {
    calls.push({ name, ...input });
    if (name === "aiThread.sendPrompt" && sendPromptGate) {
      const gate = sendPromptGate;
      gate.arrived.resolve(input);
      await gate.release.promise;
    }
    let effectiveClaimMode = claimMode;
    if (name === "agentRun.claimQueued" && claimMode === "hold" && claimGate) {
      const gate = claimGate;
      gate.arrived.resolve(input);
      effectiveClaimMode = await gate.release.promise;
    }
    const prior = receipts.get(input.requestId);
    if (prior) return prior;
    let r = rows.get(input.runId);
    if (name === "aiThread.sendPrompt") {
      assert(!r, "Duplicate queued runId");
      r = {
        state: "queued",
        revision: 1,
        deviceKey: input.deviceKey,
        prompt: input.prompt,
        settings: input.settings,
      };
      rows.set(input.runId, r);
    } else {
      assert(r, `Unknown queued run ${input.runId}`);
      assert.equal(r.deviceKey, input.deviceKey);
      if (r.state !== "queued" || r.revision !== input.expectedRevision) {
        return {
          runId: input.runId,
          state: r.state,
          revision: r.revision,
          outcome: "conflict",
        };
      }
      if (
        name === "agentRun.claimQueued" &&
        (effectiveClaimMode === "waiting" ||
          [...rows.values()].some((other) => other.state === "running") ||
          [...rows.values()].find((other) => other.state === "queued") !== r)
      ) {
        return {
          runId: input.runId,
          state: r.state,
          revision: r.revision,
          outcome: "waiting",
        };
      }
      r.revision++;
      if (name === "agentRun.claimQueued") r.state = "running";
      if (name === "agentRun.cancelQueued") r.state = "interrupted";
      if (name === "agentRun.editQueued") {
        r.prompt = input.prompt;
        r.settings = input.settings;
      }
    }
    const ack = {
      runId: input.runId,
      state: r.state,
      revision: r.revision,
      outcome: {
        "aiThread.sendPrompt": "queued",
        "agentRun.claimQueued": "claimed",
        "agentRun.cancelQueued": "canceled",
        "agentRun.editQueued": "edited",
      }[name],
    };
    receipts.set(input.requestId, ack);
    return ack;
  };

  const http = createServer(async (req, res) => {
    let raw = "";
    for await (const chunk of req) raw += chunk;
    const input = raw ? JSON.parse(raw) : {};
    const name = req.url.split("/").at(-1);
    let ack;
    if (name === "me.get") ack = { member: { id: "owner" } };
    else if (name === "thread.get" || name === "thread.listReplies") {
      const root = store().thread(input.threadId);
      const base = {
        channelId: root.channelId,
        isPrivate: true,
        authorId: "owner",
        authorAgent: null,
        deletedAt: null,
        replyCount: 0,
      };
      const replies = store()
        .harnessHistory(root.id)
        .runs.filter((r) => r.endedAt)
        .flatMap((r) => [
          {
            ...base,
            id: r.promptId,
            parentThreadId: root.id,
            body: r.prompt,
            createdAt: r.createdAt,
            agentPostKind: "prompt",
          },
          {
            ...base,
            id: r.answerId,
            parentThreadId: root.id,
            body: r.answer,
            authorAgent: "Assistant",
            createdAt: r.endedAt,
            agentPostKind: "answer",
          },
        ]);
      ack =
        name === "thread.get"
          ? {
              thread: {
                ...base,
                id: root.id,
                parentThreadId: null,
                body: root.body,
                createdAt: root.createdAt,
                agentPostKind: "thread",
                replyCount: replies.length,
              },
            }
          : { threads: replies, nextBefore: null };
    } else if (name === "context.assemble") {
      const asOf = "2026-12-28T00:00:00.000Z";
      ack = {
        context: "",
        asOf,
        cursor: { sequence: 1, asOf, receipt: "queue_scope" },
        composition: {
          mode: input.cursor && !input.requireFull ? "delta" : "full",
          threadIds: [],
          omitted: [],
          characters: 0,
          eventCount: 0,
          coveredUntil: null,
        },
        unavailableAnswerIds: [],
      };
    } else if (name === "thread.syncPrivate")
      ack = { id: input.id, revision: input.revision };
    else if (
      name === "thread.listAgentRoots" ||
      name === "thread.listInChannel"
    )
      ack = { threads: [], nextBefore: null };
    else if (
      name === "aiThread.sendPrompt" ||
      name === "agentRun.claimQueued" ||
      name === "agentRun.cancelQueued" ||
      name === "agentRun.editQueued"
    )
      ack = await handleQueueCommand(name, input);
    else if (name === "auth.delegate") ack = { token: "fixture" };
    else if (name === "agentRun.bind")
      ack = {
        runId: input.runId,
        state: "running",
        updateSeq: 0,
        lastSeq: 0,
        cursor: 0,
      };
    else if (name === "agentRun.syncChildLog")
      ack = {
        runId: input.runId,
        state: "completed",
        updateSeq: 0,
        lastSeq: 0,
        cursor: 0,
      };
    else if (name === "agentRun.update") {
      const queuedRow = rows.get(input.runId);
      if (
        queuedRow &&
        ["completed", "failed", "interrupted"].includes(input.state)
      ) {
        queuedRow.state = input.state;
      }
      ack = {
        runId: input.runId,
        state: input.state ?? "running",
        updateSeq: input.updateSeq,
        lastSeq: 0,
        cursor: 0,
      };
    } else if (
      name === "aiThread.bindSession" ||
      name === "aiThread.endSession"
    )
      ack = {
        aiThreadId: input.aiThreadId,
        deviceId: input.deviceId,
        sessionRef: input.sessionRef,
        ended: name === "aiThread.endSession",
      };
    else if (name === "aiThread.updateSessionRequest")
      ack = {
        aiThreadId: input.aiThreadId,
        sessionRef: input.sessionRef,
        deviceId: input.deviceId,
        requestId: input.requestId,
        revision: input.revision,
      };
    else {
      res.writeHead(404).end(
        JSON.stringify({
          error: {
            code: "unknown_command",
            message: "Fixture command unavailable.",
          },
        }),
      );
      return;
    }
    res
      .writeHead(200, { "Content-Type": "application/json" })
      .end(JSON.stringify(ack));
  });

  return {
    http,
    calls,
    rows,
    holdSendPrompt,
    holdNextClaim,
    setClaimMode(mode) {
      claimMode = mode;
    },
  };
}

async function connectDevice(t, harness, options = {}) {
  const dir = await mkdtemp(join(tmpdir(), `compact queue ${harness} `));
  const traceFile = join(dir, "trace.jsonl");
  const gateFile = options.gateCompaction ? join(dir, "compact.gate") : null;
  const failFile = join(dir, "compact.fail");
  const claudeBin = join(dir, "claude-fixture.mjs");
  await writeFile(claudeBin, claudeFixtureScript);
  await chmod(claudeBin, 0o755);

  const server = createQueueServer(() => rt.agents.store);
  server.http.listen(0, "127.0.0.1");
  await once(server.http, "listening");

  const envKeys = [
    "WORK_SYSTEM_LOCAL_DATA_DIR",
    "WORK_SYSTEM_CODEX_PATH",
    "WORK_SYSTEM_CLAUDE_PATH",
    "WS_FIXTURE_TURN_TRACE",
    "WS_FIXTURE_COMPACT_GATE_FILE",
    "WS_FIXTURE_COMPACT_FAIL_FILE",
    "WS_CLAUDE_TRACE",
    "WS_CLAUDE_COMPACT_GATE_FILE",
    "WS_CLAUDE_COMPACT_FAIL_FILE",
  ];
  const prev = new Map(envKeys.map((k) => [k, process.env[k]]));

  process.env.WORK_SYSTEM_LOCAL_DATA_DIR = join(dir, "device");
  process.env.WORK_SYSTEM_CODEX_PATH = fileURLToPath(
    new URL("./fixtures/codex.mjs", import.meta.url),
  );
  process.env.WORK_SYSTEM_CLAUDE_PATH = claudeBin;
  process.env.WS_FIXTURE_TURN_TRACE = traceFile;
  process.env.WS_FIXTURE_COMPACT_FAIL_FILE = failFile;
  process.env.WS_CLAUDE_TRACE = traceFile;
  process.env.WS_CLAUDE_COMPACT_FAIL_FILE = failFile;
  if (gateFile) {
    process.env.WS_FIXTURE_COMPACT_GATE_FILE = gateFile;
    process.env.WS_CLAUDE_COMPACT_GATE_FILE = gateFile;
  } else {
    delete process.env.WS_FIXTURE_COMPACT_GATE_FILE;
    delete process.env.WS_CLAUDE_COMPACT_GATE_FILE;
  }

  const rt = new Runtime();
  t.after(async () => {
    await rt.shutdown();
    server.http.closeAllConnections();
    await new Promise((ok) => server.http.close(ok));
    for (const [k, v] of prev) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    await rm(dir, { recursive: true, force: true });
  });

  await rt.parent({
    type: "bind",
    serverOrigin: `http://127.0.0.1:${server.http.address().port}`,
    accountId: "owner",
    sessionCookie: "fixture=owner",
  });

  const cmd = (name, input) => rt.command(`local.agent.${name}`, input);
  const read = (threadId) => cmd("read", { threadId });
  const queueList = (threadId) => cmd("queueList", { threadId });
  const readTrace = async () => {
    const raw = await readFile(traceFile, "utf8").catch(() => "");
    return raw
      .trim()
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line));
  };

  // Start an initial run and settle it so the thread has a harness session and
  // its root post is synchronized with the mock server.
  const startIdleThread = async () => {
    const model = harness === "codex" ? "fixture-model" : "claude-sonnet-5-5";
    const started = await cmd("start", {
      channelId: "fixture",
      harness,
      connectionId: rt.agents.connection(harness),
      model,
      prompt: "Establish session",
    });
    const { threadId, runId } = started;
    if (harness === "codex") {
      await until(
        async () =>
          (await read(threadId)).runs.find((r) => r.id === runId)?.state ===
          "waiting_approval",
        "initial Codex run to pause on approval",
      );
      await cmd("stop", { threadId });
      await until(
        async () =>
          (await read(threadId)).runs.find((r) => r.id === runId)?.state ===
          "interrupted",
        "initial Codex run to stop",
      );
    } else {
      await until(
        async () =>
          (await read(threadId)).runs.find((r) => r.id === runId)?.state ===
          "completed",
        "initial Claude run to complete",
      );
    }
    await until(
      async () => (await read(threadId)).rootSynced === true,
      "thread root to sync to server",
    );
    const detail = await read(threadId);
    assert.equal(detail.canCompact, true);
    assert.equal(
      detail.thread.sessionId,
      harness === "codex" ? codexSessionId : claudeSessionId,
    );
    return { threadId, runId, model };
  };

  return {
    rt,
    server,
    gateFile,
    failFile,
    cmd,
    read,
    queueList,
    readTrace,
    startIdleThread,
  };
}

for (const harness of ["codex", "claude"]) {
  test(`Compact context is rejected while a queued prompt is registering, queued, or claiming, and succeeds once the queue clears (${harness})`, {
    timeout: 20000,
  }, async (t) => {
    const { cmd, read, queueList, readTrace, server, startIdleThread } =
      await connectDevice(t, harness);
    const { threadId, model } = await startIdleThread();

    // 1. Prompt is in 'registering' (server has not acknowledged sendPrompt yet).
    const sendGate = server.holdSendPrompt();
    const firstQueued = await cmd("queue", {
      threadId,
      requestId: randomUUID(),
      prompt: "Queued before compaction",
      model,
    });
    await sendGate.arrived;
    assert.deepEqual(
      (await queueList(threadId)).rows.map((r) => [r.runId, r.state]),
      [[firstQueued.runId, "registering"]],
    );
    await assert.rejects(
      cmd("compact", { threadId, requestId: randomUUID() }),
      { code: "turn_running", status: 409 },
    );
    assert.deepEqual((await read(threadId)).compactions, []);

    // 2. Prompt is in 'queued' while the server holds the claim in 'waiting'.
    server.setClaimMode("waiting");
    sendGate.release();
    await until(
      async () =>
        (await queueList(threadId)).rows.some(
          (r) => r.runId === firstQueued.runId && r.state === "queued",
        ),
      "queued prompt to become queued",
    );
    await assert.rejects(
      cmd("compact", { threadId, requestId: randomUUID() }),
      { code: "turn_running", status: 409 },
    );
    assert.deepEqual((await read(threadId)).compactions, []);

    // 3. Prompt is in 'queued' while agentRun.claimQueued is in-flight over HTTP.
    // Compaction must still be rejected so the claimed run is not interrupted.
    const claimGate = server.holdNextClaim();
    await claimGate.arrived;
    await assert.rejects(
      cmd("compact", { threadId, requestId: randomUUID() }),
      { code: "turn_running", status: 409 },
    );
    assert.deepEqual((await read(threadId)).compactions, []);

    // Releasing the claim starts the queued prompt cleanly instead of interrupting it.
    claimGate.release("allow");
    const wantState = harness === "codex" ? "waiting_approval" : "completed";
    await until(
      async () =>
        (await read(threadId)).runs.find((r) => r.id === firstQueued.runId)
          ?.state === wantState,
      `claimed ${harness} run to reach ${wantState}`,
    );
    if (harness === "codex") {
      await cmd("stop", { threadId });
      await until(
        async () =>
          (await read(threadId)).runs.find((r) => r.id === firstQueued.runId)
            ?.state === "interrupted",
        "claimed Codex run to stop",
      );
    }

    // 4. Canceling a queued prompt clears the queue so Compact context succeeds.
    server.setClaimMode("waiting");
    const canceledQueued = await cmd("queue", {
      threadId,
      requestId: randomUUID(),
      prompt: "Cancel before compact",
      model,
    });
    await until(
      async () =>
        (await queueList(threadId)).rows.some(
          (r) => r.runId === canceledQueued.runId && r.state === "queued",
        ),
      "second queued prompt to become queued",
    );
    await assert.rejects(
      cmd("compact", { threadId, requestId: randomUUID() }),
      { code: "turn_running", status: 409 },
    );
    await cmd("cancelQueued", {
      threadId,
      runId: canceledQueued.runId,
      revision: 1,
      requestId: randomUUID(),
    });
    await until(
      async () => (await queueList(threadId)).rows.length === 0,
      "canceled prompt to clear the queue",
    );

    const compactId = randomUUID();
    await cmd("compact", { threadId, requestId: compactId });
    const done = await until(
      async () =>
        (await read(threadId)).compactions.find(
          (c) => c.id === compactId && c.state === "completed",
        ),
      "compaction after queue cleared",
    );
    assert.equal(done.error, null);
    const trace = await readTrace();
    const compactStarts = trace.filter((e) =>
      harness === "codex"
        ? e.method === "thread/compact/start"
        : e.type === "compact_start",
    );
    assert.equal(compactStarts.length, 1);
  });

  test(`A prompt queued during Compact context waits for compaction to finish, then claims and runs on the resumed session (${harness})`, {
    timeout: 20000,
  }, async (t) => {
    const {
      rt,
      cmd,
      read,
      queueList,
      readTrace,
      server,
      gateFile,
      startIdleThread,
    } = await connectDevice(t, harness, { gateCompaction: true });
    const { threadId, model } = await startIdleThread();

    const compactId = randomUUID();
    const started = await cmd("compact", { threadId, requestId: compactId });
    assert.equal(started.state, "running");

    // Wait until the harness process actually receives the compaction request.
    await until(async () => {
      const trace = await readTrace();
      return trace.some((e) =>
        harness === "codex"
          ? e.method === "thread/compact/start"
          : e.type === "compact_start",
      );
    }, `${harness} fixture to receive compaction`);

    // Queue a prompt while compaction is running; the server registers it as
    // queued, but this device must not claim it while busy() is true.
    const queued = await cmd("queue", {
      threadId,
      requestId: randomUUID(),
      prompt: "Prompt queued during compaction",
      model,
    });
    await until(
      async () =>
        (await queueList(threadId)).rows.some(
          (r) => r.runId === queued.runId && r.state === "queued",
        ),
      "prompt queued during compaction to register with server",
    );

    // Force an explicit sync flush while compaction is still held open to prove
    // RunQueue.flush sees isActive(threadId) === true and does not claim.
    await rt.sync.flush();
    assert.equal(
      server.calls.filter((c) => c.name === "agentRun.claimQueued").length,
      0,
    );
    assert.equal((await read(threadId)).runs.length, 1);
    assert.equal(
      (await read(threadId)).compactions.find((c) => c.id === compactId)?.state,
      "running",
    );

    // Release compaction and let the real PrivateSync loop claim and launch the
    // queued prompt automatically (without calling rt.sync.flush() manually).
    await writeFile(gateFile, "");
    await until(
      async () =>
        (await read(threadId)).compactions.find((c) => c.id === compactId)
          ?.state === "completed",
      "compaction to complete",
    );

    const wantState = harness === "codex" ? "waiting_approval" : "completed";
    const nextRun = await until(async () => {
      const found = (await read(threadId)).runs.find(
        (r) => r.id === queued.runId,
      );
      return found?.state === wantState ? found : undefined;
    }, `queued ${harness} run to start after compaction`);

    assert.equal(nextRun.prompt, "Prompt queued during compaction");
    assert.equal(
      server.calls.filter(
        (c) => c.name === "agentRun.claimQueued" && c.runId === queued.runId,
      ).length,
      1,
    );
    assert.deepEqual((await queueList(threadId)).rows, []);

    if (harness === "claude") {
      assert.match(nextRun.answer, /Prompt queued during compaction/);
    } else {
      await cmd("stop", { threadId });
      await until(
        async () =>
          (await read(threadId)).runs.find((r) => r.id === queued.runId)
            ?.state === "interrupted",
        "queued Codex run to stop",
      );
    }

    // Verify strict ordering in the harness stdio trace: compaction finished
    // before the queued prompt resumed the same session.
    const trace = await readTrace();
    if (harness === "codex") {
      const compactEndIndex = trace.findIndex(
        (e) => e.method === "thread/compact/completed" && !e.failed,
      );
      const queuedTurnIndex = trace.findIndex(
        (e) =>
          e.method === "turn/start" &&
          e.input?.some((part) =>
            String(part.text ?? "").includes("Prompt queued during compaction"),
          ),
      );
      assert(
        compactEndIndex >= 0,
        "Expected thread/compact/completed in trace",
      );
      assert(
        queuedTurnIndex > compactEndIndex,
        "Queued turn started before compaction finished",
      );
      assert.equal(trace[queuedTurnIndex].threadId, codexSessionId);
      assert.equal(trace[queuedTurnIndex - 1].method, "thread/resume");
      assert.equal(trace[queuedTurnIndex - 1].threadId, codexSessionId);
    } else {
      const compactStartIndex = trace.findIndex(
        (e) => e.type === "compact_start",
      );
      const compactEndIndex = trace.findIndex(
        (e) => e.type === "compact_end" && !e.failed,
      );
      const queuedTurnIndex = trace.findIndex(
        (e) =>
          e.type === "turn_start" &&
          String(e.prompt).includes("Prompt queued during compaction"),
      );
      assert(compactStartIndex >= 0, "Expected compact_start in trace");
      assert(
        compactEndIndex > compactStartIndex,
        "Expected compact_end after compact_start",
      );
      assert(
        queuedTurnIndex > compactEndIndex,
        "Queued turn started before compaction finished",
      );
      assert.equal(trace[compactStartIndex].sessionId, claudeSessionId);
      assert.equal(trace[queuedTurnIndex].sessionId, claudeSessionId);
      const resumeArg =
        trace[queuedTurnIndex].args[
          trace[queuedTurnIndex].args.indexOf("--resume") + 1
        ];
      assert.equal(resumeArg, claudeSessionId);
    }
  });

  test(`A prompt queued during a failed Compact context still claims and starts once compaction fails (${harness})`, {
    timeout: 20000,
  }, async (t) => {
    const {
      rt,
      cmd,
      read,
      queueList,
      readTrace,
      server,
      gateFile,
      failFile,
      startIdleThread,
    } = await connectDevice(t, harness, { gateCompaction: true });
    const { threadId, model } = await startIdleThread();

    await writeFile(failFile, "");
    const compactId = randomUUID();
    await cmd("compact", { threadId, requestId: compactId });
    await until(async () => {
      const trace = await readTrace();
      return trace.some((e) =>
        harness === "codex"
          ? e.method === "thread/compact/start"
          : e.type === "compact_start",
      );
    }, `${harness} fixture to receive failing compaction`);

    const queued = await cmd("queue", {
      threadId,
      requestId: randomUUID(),
      prompt: "Prompt after failed compaction",
      model,
    });
    await until(
      async () =>
        (await queueList(threadId)).rows.some(
          (r) => r.runId === queued.runId && r.state === "queued",
        ),
      "prompt queued during failing compaction to register",
    );
    await rt.sync.flush();
    assert.equal(
      server.calls.filter((c) => c.name === "agentRun.claimQueued").length,
      0,
    );

    await writeFile(gateFile, "");
    const failed = await until(
      async () =>
        (await read(threadId)).compactions.find(
          (c) => c.id === compactId && c.state === "failed",
        ),
      "compaction to fail",
    );
    assert.equal(failed.error, "The model could not summarize the context.");

    const wantState = harness === "codex" ? "waiting_approval" : "completed";
    const nextRun = await until(async () => {
      const found = (await read(threadId)).runs.find(
        (r) => r.id === queued.runId,
      );
      return found?.state === wantState ? found : undefined;
    }, `queued ${harness} run to start after failed compaction`);
    assert.equal(nextRun.prompt, "Prompt after failed compaction");
    assert.deepEqual((await queueList(threadId)).rows, []);

    if (harness === "codex") {
      await cmd("stop", { threadId });
      await until(
        async () =>
          (await read(threadId)).runs.find((r) => r.id === queued.runId)
            ?.state === "interrupted",
        "queued Codex run after failed compaction to stop",
      );
    }
  });
}
