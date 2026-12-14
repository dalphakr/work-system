import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import {
  chmod,
  mkdtemp,
  readFile,
  rm,
  stat,
  utimes,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { setTimeout as wait } from "node:timers/promises";
import { runLogItem } from "@work-system/protocol/agent-runs";
import { claudeTurn } from "../src/claude.ts";
import { ConversationCache } from "../src/conversation-cache.ts";
import { Runtime } from "../src/runtime.ts";

const NOTICE = "Started a new session from the thread.";

async function until(check) {
  for (let i = 0; i < 200; i++) {
    const value = await check();
    if (value) return value;
    await wait(25);
  }
  assert.fail("Timed out waiting for fixture");
}

async function makeExecutable(dir, name, source) {
  const file = join(dir, name);
  await writeFile(file, `#!/usr/bin/env node\n${source}`, "utf8");
  await chmod(file, 0o755);
  return file;
}

test("local.agent.inspect reads and caches Codex and Claude Code versions without caching failures (04 1-2)", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "harness version "));
  const codexVersionLog = join(dir, "codex-version-calls.log");
  const claudeVersionLog = join(dir, "claude-version-calls.log");
  const countLines = async (file) => {
    const raw = await readFile(file, "utf8").catch(() => "");
    return raw.trim() ? raw.trim().split("\n").length : 0;
  };
  const bumpMtime = async (file) => {
    const info = await stat(file);
    const next = new Date(info.mtimeMs + 2000);
    await utimes(file, next, next);
  };
  const codexBin = await makeExecutable(
    dir,
    "fake-codex.mjs",
    `
import { appendFileSync } from "node:fs";
import { createInterface } from "node:readline";
if (process.argv[2] === "--version") {
  appendFileSync(process.env.WS_TEST_CODEX_VERSION_LOG, "1\\n");
  const mode = process.env.WS_TEST_CODEX_CLI_VERSION;
  if (mode === "fail") process.exit(1);
  if (mode) process.stdout.write(mode + "\\n");
  process.exit(0);
}
const reply = (id, result) => process.stdout.write(JSON.stringify({ id, result }) + "\\n");
createInterface({ input: process.stdin }).on("line", (line) => {
  const m = JSON.parse(line);
  if (m.id === undefined) return;
  if (m.method === "initialize") {
    const ua = process.env.WS_TEST_CODEX_INIT_UA;
    return reply(m.id, ua ? { userAgent: ua } : {});
  }
  if (m.method === "account/read")
    return reply(m.id, { account: { type: "chatgpt", email: "codex@example.com" } });
  if (m.method === "model/list")
    return reply(m.id, {
      data: [{ model: "gpt-5", displayName: "GPT-5", supportedReasoningEfforts: [] }],
    });
  if (m.method === "collaborationMode/list") return reply(m.id, { data: [] });
  reply(m.id, {});
});
`,
  );
  const claudeBin = await makeExecutable(
    dir,
    "fake-claude.mjs",
    `
import { appendFileSync } from "node:fs";
import { createInterface } from "node:readline";
if (process.argv[2] === "--version") {
  appendFileSync(process.env.WS_TEST_CLAUDE_VERSION_LOG, "1\\n");
  const mode = process.env.WS_TEST_CLAUDE_CLI_VERSION;
  if (mode === "fail") process.exit(1);
  if (mode) process.stdout.write(mode + "\\n");
  process.exit(0);
}
createInterface({ input: process.stdin }).on("line", (line) => {
  const m = JSON.parse(line);
  if (m.type === "control_request" && m.request_id === "inspect") {
    process.stdout.write(JSON.stringify({
      type: "control_response",
      response: {
        subtype: "success",
        request_id: "inspect",
        response: {
          account: { email: "claude@example.com", tokenSource: "oauth" },
          commands: [],
          models: [{ value: "claude-sonnet", displayName: "Claude Sonnet" }],
        },
      },
    }) + "\\n");
  }
});
`,
  );
  const vars = [
    "WORK_SYSTEM_LOCAL_DATA_DIR",
    "WORK_SYSTEM_CODEX_PATH",
    "WORK_SYSTEM_CLAUDE_PATH",
    "WS_TEST_CODEX_INIT_UA",
    "WS_TEST_CODEX_CLI_VERSION",
    "WS_TEST_CLAUDE_CLI_VERSION",
    "WS_TEST_CODEX_VERSION_LOG",
    "WS_TEST_CLAUDE_VERSION_LOG",
  ];
  const saved = Object.fromEntries(vars.map((k) => [k, process.env[k]]));
  process.env.WORK_SYSTEM_LOCAL_DATA_DIR = dir;
  process.env.WORK_SYSTEM_CODEX_PATH = codexBin;
  process.env.WORK_SYSTEM_CLAUDE_PATH = claudeBin;
  process.env.WS_TEST_CODEX_VERSION_LOG = codexVersionLog;
  process.env.WS_TEST_CLAUDE_VERSION_LOG = claudeVersionLog;
  const rt = new Runtime();
  t.after(async () => {
    rt.close();
    for (const k of vars)
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    await rm(dir, { recursive: true, force: true });
  });
  await rt.parent({
    type: "bind",
    accountId: "owner",
    serverOrigin: "https://fixture.invalid",
  });

  // 1. Codex initialize response userAgent avoids calling --version
  process.env.WS_TEST_CODEX_INIT_UA =
    "work_system/0.171.0-alpha.13.2 (Mac OS 15.0; arm64)";
  process.env.WS_TEST_CODEX_CLI_VERSION = "fail";
  const fromInit = await rt.command("local.agent.inspect", {
    harness: "codex",
  });
  assert.ok(
    fromInit &&
      typeof fromInit === "object" &&
      "state" in fromInit &&
      "path" in fromInit &&
      "version" in fromInit,
  );
  assert.equal(fromInit.state, "ready");
  assert.equal(fromInit.path, codexBin);
  assert.equal("binary" in fromInit, false);
  assert.equal(fromInit.version, "0.171.0-alpha.13.2");
  assert.equal(await countLines(codexVersionLog), 0);

  // 2. Codex tolerates unreadable --version and does not cache the failure
  delete process.env.WS_TEST_CODEX_INIT_UA;
  process.env.WS_TEST_CODEX_CLI_VERSION = "fail";
  const codexNoVersion = await rt.command("local.agent.inspect", {
    harness: "codex",
  });
  assert.equal(codexNoVersion.state, "ready");
  assert.equal(codexNoVersion.version, undefined);
  assert.equal(await countLines(codexVersionLog), 1);

  // 3. Codex falls back to --version and caches it across repeated inspects
  process.env.WS_TEST_CODEX_CLI_VERSION = "codex-cli 0.171.0-alpha.13.2";
  const fromCliFirst = await rt.command("local.agent.inspect", {
    harness: "codex",
  });
  const fromCliSecond = await rt.command("local.agent.inspect", {
    harness: "codex",
  });
  assert.equal(fromCliFirst.state, "ready");
  assert.equal(fromCliFirst.version, "0.171.0-alpha.13.2");
  assert.equal(fromCliSecond.version, "0.171.0-alpha.13.2");
  assert.equal(await countLines(codexVersionLog), 2);

  // 4. Updating executable mtime invalidates the version cache
  await bumpMtime(codexBin);
  process.env.WS_TEST_CODEX_CLI_VERSION = "codex-cli 0.172.0";
  const fromCliUpgraded = await rt.command("local.agent.inspect", {
    harness: "codex",
  });
  assert.equal(fromCliUpgraded.version, "0.172.0");
  assert.equal(await countLines(codexVersionLog), 3);

  // 5. Claude Code tolerates unreadable --version and does not cache the failure
  process.env.WS_TEST_CLAUDE_CLI_VERSION = "fail";
  const claudeNoVersion = await rt.command("local.agent.inspect", {
    harness: "claude",
  });
  assert.equal(claudeNoVersion.state, "ready");
  assert.equal(claudeNoVersion.version, undefined);
  assert.equal(await countLines(claudeVersionLog), 1);

  // 6. Claude Code reads --version once and reuses the cached version on a second inspect
  process.env.WS_TEST_CLAUDE_CLI_VERSION = "2.1.330 (Claude Code)";
  const claudeFirst = await rt.command("local.agent.inspect", {
    harness: "claude",
  });
  const claudeSecond = await rt.command("local.agent.inspect", {
    harness: "claude",
  });
  assert.ok(
    claudeFirst &&
      typeof claudeFirst === "object" &&
      "state" in claudeFirst &&
      "path" in claudeFirst &&
      "version" in claudeFirst,
  );
  assert.equal(claudeFirst.state, "ready");
  assert.equal(claudeFirst.path, claudeBin);
  assert.equal("binary" in claudeFirst, false);
  assert.equal(claudeFirst.version, "2.1.330");
  assert.equal(claudeSecond.version, "2.1.330");
  assert.equal(await countLines(claudeVersionLog), 2);

  // 7. Updating Claude executable mtime reads the new version
  await bumpMtime(claudeBin);
  process.env.WS_TEST_CLAUDE_CLI_VERSION = "2.1.331 (Claude Code)";
  const claudeUpgraded = await rt.command("local.agent.inspect", {
    harness: "claude",
  });
  assert.equal(claudeUpgraded.version, "2.1.331");
  assert.equal(await countLines(claudeVersionLog), 3);
});

test("Codex records the 6-4 notice when starting a new session from a thread without a session or after rejected resume", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "codex 6-4 "));
  const trace = join(dir, "codex-trace.jsonl");
  const codexBin = await makeExecutable(
    dir,
    "fake-codex.mjs",
    `
import { appendFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { createInterface } from "node:readline";
if (process.argv[2] === "features" || process.argv[2] === "--version") process.exit(0);
let session = "codex-" + randomUUID();
const send = (m) => process.stdout.write(JSON.stringify(m) + "\\n");
const log = (row) => appendFileSync(process.env.WS_TEST_TRACE, JSON.stringify(row) + "\\n");
createInterface({ input: process.stdin }).on("line", (line) => {
  const m = JSON.parse(line);
  if (m.id === undefined) return;
  if (m.method === "initialize") return send({ id: m.id, result: {} });
  if (m.method === "account/rateLimits/read") return send({ id: m.id, result: {} });
  if (m.method === "thread/name/set") return send({ id: m.id, result: {} });
  if (m.method === "thread/resume") {
    log({ method: "thread/resume", threadId: m.params.threadId });
    if (process.env.WS_TEST_REJECT_RESUME === "1") {
      return send({ id: m.id, error: { code: -32000, message: "Thread not found" } });
    }
    session = m.params.threadId;
    return send({
      id: m.id,
      result: {
        thread: { id: session },
        approvalPolicy: "on-request",
        sandbox: { type: "workspaceWrite" },
        cwd: process.cwd(),
      },
    });
  }
  if (m.method === "thread/start") {
    session = "codex-" + randomUUID();
    log({ method: "thread/start", session });
    return send({
      id: m.id,
      result: {
        thread: { id: session },
        approvalPolicy: "on-request",
        sandbox: { type: "workspaceWrite" },
        cwd: process.cwd(),
      },
    });
  }
  if (m.method === "thread/inject_items") {
    log({ method: "thread/inject_items", session, items: m.params.items });
    return send({ id: m.id, result: {} });
  }
  if (m.method === "turn/start") {
    const turnId = "turn-" + randomUUID();
    send({ id: m.id, result: { turn: { id: turnId } } });
    send({ method: "turn/started", params: { threadId: session, turn: { id: turnId, status: "inProgress" } } });
    send({
      method: "item/completed",
      params: { threadId: session, turnId, item: { id: "msg-1", type: "agentMessage", text: "Codex reply" } },
    });
    send({ method: "turn/completed", params: { threadId: session, turn: { id: turnId, status: "completed" } } });
    return;
  }
  send({ id: m.id, result: {} });
});
`,
  );
  const vars = [
    "WORK_SYSTEM_LOCAL_DATA_DIR",
    "WORK_SYSTEM_CODEX_PATH",
    "WS_TEST_TRACE",
    "WS_TEST_REJECT_RESUME",
  ];
  const saved = Object.fromEntries(vars.map((k) => [k, process.env[k]]));
  process.env.WORK_SYSTEM_LOCAL_DATA_DIR = dir;
  process.env.WORK_SYSTEM_CODEX_PATH = codexBin;
  process.env.WS_TEST_TRACE = trace;
  const rt = new Runtime();
  t.after(async () => {
    rt.close();
    for (const k of vars)
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    await rm(dir, { recursive: true, force: true });
  });
  await rt.parent({
    type: "bind",
    accountId: "owner",
    serverOrigin: "https://fixture.invalid",
  });

  const noticesFor = async (threadId, answerId) => {
    const { items } = await rt.command("local.agent.getRun", {
      threadId,
      answerId,
    });
    return items
      .filter((row) => row.entry.kind === "notice")
      .map((row) => runLogItem.parse(row.entry))
      .map((entry) => (entry.kind === "notice" ? entry.detail.text : ""));
  };
  const waitDone = async (threadId, index) =>
    until(async () => {
      const view = await rt.command("local.agent.read", { threadId });
      const run = view.runs[index];
      if (!run) return false;
      assert.notEqual(run.state, "failed", run.error);
      return run.state === "completed" ? { view, run } : false;
    });

  // 1. Brand-new AI thread on this device does NOT record the 6-4 notice.
  const brandNew = await rt.command("local.agent.start", {
    channelId: "ch",
    harness: "codex",
    connectionId: rt.agents.connection("codex"),
    prompt: "Fresh start",
  });
  const firstRun = await waitDone(brandNew.threadId, 0);
  assert.ok(
    !(await noticesFor(brandNew.threadId, firstRun.run.answerId)).includes(
      NOTICE,
    ),
  );

  // 2. Normal resume does NOT record the 6-4 notice.
  await rt.command("local.agent.reply", {
    threadId: brandNew.threadId,
    prompt: "Normal resume",
  });
  const resumedRun = await waitDone(brandNew.threadId, 1);
  assert.ok(
    !(await noticesFor(brandNew.threadId, resumedRun.run.answerId)).includes(
      NOTICE,
    ),
  );

  // 3. Rejected resume opens a new session, injects thread history, and records the 6-4 notice.
  const previousSession = resumedRun.view.thread.sessionId;
  process.env.WS_TEST_REJECT_RESUME = "1";
  await rt.command("local.agent.reply", {
    threadId: brandNew.threadId,
    prompt: "After session expired",
  });
  const recoveredRun = await waitDone(brandNew.threadId, 2);
  delete process.env.WS_TEST_REJECT_RESUME;
  assert.notEqual(recoveredRun.view.thread.sessionId, previousSession);
  const recoveredNotices = await noticesFor(
    brandNew.threadId,
    recoveredRun.run.answerId,
  );
  assert.ok(
    recoveredNotices.includes(NOTICE),
    JSON.stringify(recoveredNotices),
  );
  const traceRows = (await readFile(trace, "utf8"))
    .trim()
    .split("\n")
    .map(JSON.parse);
  const injectedAfterReject = traceRows.find(
    (r) =>
      r.method === "thread/inject_items" &&
      r.session === recoveredRun.view.thread.sessionId,
  );
  assert.ok(injectedAfterReject);
  assert.match(JSON.stringify(injectedAfterReject.items), /Fresh start/);

  // 4. Continuing an AI thread created on another device (no session on this device) records the 6-4 notice.
  const remoteId = randomUUID();
  const replyId = randomUUID();
  const rootPost = {
    id: remoteId,
    authorId: "owner",
    channelId: "ch",
    parentThreadId: null,
    authorAgent: null,
    body: "Other device prompt",
    createdAt: "2026-12-01T00:00:00Z",
    isPrivate: true,
    deletedAt: null,
    replyCount: 1,
  };
  rt.agents.attachCache(
    new ConversationCache(rt.projects.dir, "owner", async (name) => {
      if (name === "me.get") return { member: { id: "owner" } };
      if (name === "thread.listAgentRoots")
        return { threads: [{ ...rootPost, projectId: null }] };
      if (name === "thread.get") return { thread: rootPost };
      if (name === "thread.listReplies")
        return {
          threads: [
            {
              ...rootPost,
              id: replyId,
              parentThreadId: remoteId,
              authorAgent: "Codex",
              body: "Other device answer",
              createdAt: "2026-12-01T00:01:00Z",
              replyCount: 0,
            },
          ],
          nextBefore: null,
        };
      if (name === "thread.listInChannel")
        return { threads: [], nextBefore: null };
      throw Error(name);
    }),
  );
  await rt.agents.refreshCache();
  await rt.command("local.agent.start", {
    channelId: "ch",
    harness: "codex",
    connectionId: rt.agents.connection("codex"),
    remoteThreadId: remoteId,
    prompt: "Continue on this device",
  });
  const importedRun = await waitDone(remoteId, 0);
  const importedNotices = await noticesFor(remoteId, importedRun.run.answerId);
  assert.ok(importedNotices.includes(NOTICE), JSON.stringify(importedNotices));
});

test("Claude Code records the 6-4 notice when starting a new session from a thread without a session or after rejected resume", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "claude 6-4 "));
  const trace = join(dir, "claude-trace.jsonl");
  const claudeBin = await makeExecutable(
    dir,
    "fake-claude.mjs",
    `
import { appendFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { createInterface } from "node:readline";
import { parseArgs } from "node:util";
if (process.argv[2] === "--version") {
  process.stdout.write("2.1.330 (Claude Code)\\n");
  process.exit(0);
}
const { values } = parseArgs({
  strict: false,
  allowPositionals: true,
  options: { resume: { type: "string" } },
});
const rejectMode = process.env.WS_TEST_CLAUDE_REJECT;
if (values.resume && rejectMode === "stderr") {
  process.stderr.write("No conversation found with session ID: " + values.resume + "\\n");
  process.exit(1);
}
const send = (m) => process.stdout.write(JSON.stringify(m) + "\\n");
const log = (row) => appendFileSync(process.env.WS_TEST_CLAUDE_TRACE, JSON.stringify(row) + "\\n");
const session = values.resume || "claude-" + randomUUID();
createInterface({ input: process.stdin }).on("line", (line) => {
  const m = JSON.parse(line);
  if (m.type !== "user") return;
  if (values.resume && rejectMode === "result") {
    send({
      type: "result",
      subtype: "error_during_execution",
      is_error: true,
      errors: ["No conversation found with session ID: " + values.resume],
    });
    process.exit(0);
  }
  log({ resume: values.resume ?? null, session, content: m.message.content });
  send({ type: "system", subtype: "init", session_id: session });
  send({
    type: "assistant",
    uuid: randomUUID(),
    message: { content: [{ type: "text", text: "Claude reply" }] },
  });
  send({ type: "result", is_error: false, result: "Claude reply" });
});
`,
  );
  const vars = [
    "WORK_SYSTEM_LOCAL_DATA_DIR",
    "WORK_SYSTEM_CLAUDE_PATH",
    "WS_TEST_CLAUDE_TRACE",
    "WS_TEST_CLAUDE_REJECT",
  ];
  const saved = Object.fromEntries(vars.map((k) => [k, process.env[k]]));
  process.env.WORK_SYSTEM_LOCAL_DATA_DIR = dir;
  process.env.WORK_SYSTEM_CLAUDE_PATH = claudeBin;
  process.env.WS_TEST_CLAUDE_TRACE = trace;
  const rt = new Runtime();
  t.after(async () => {
    rt.close();
    for (const k of vars)
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    await rm(dir, { recursive: true, force: true });
  });
  await rt.parent({
    type: "bind",
    accountId: "owner",
    serverOrigin: "https://fixture.invalid",
  });

  const noticesFor = async (threadId, answerId) => {
    const { items } = await rt.command("local.agent.getRun", {
      threadId,
      answerId,
    });
    return items
      .filter((row) => row.entry.kind === "notice")
      .map((row) => runLogItem.parse(row.entry))
      .map((entry) => (entry.kind === "notice" ? entry.detail.text : ""));
  };
  const waitDone = async (threadId, index) =>
    until(async () => {
      const view = await rt.command("local.agent.read", { threadId });
      const run = view.runs[index];
      if (!run) return false;
      assert.notEqual(run.state, "failed", run.error);
      return run.state === "completed" ? { view, run } : false;
    });

  // 1. Brand-new AI thread on this device does NOT record the 6-4 notice.
  const brandNew = await rt.command("local.agent.start", {
    channelId: "ch",
    harness: "claude",
    connectionId: rt.agents.connection("claude"),
    prompt: "First Claude prompt",
  });
  const firstRun = await waitDone(brandNew.threadId, 0);
  assert.ok(
    !(await noticesFor(brandNew.threadId, firstRun.run.answerId)).includes(
      NOTICE,
    ),
  );

  // 2. Normal resume does NOT record the 6-4 notice.
  await rt.command("local.agent.reply", {
    threadId: brandNew.threadId,
    prompt: "Normal Claude resume",
  });
  const resumedRun = await waitDone(brandNew.threadId, 1);
  assert.ok(
    !(await noticesFor(brandNew.threadId, resumedRun.run.answerId)).includes(
      NOTICE,
    ),
  );

  // 3. Rejected resume via stderr + exit opens a new session with prior history and records the 6-4 notice.
  const sessionBeforeStderr = resumedRun.view.thread.sessionId;
  process.env.WS_TEST_CLAUDE_REJECT = "stderr";
  await rt.command("local.agent.reply", {
    threadId: brandNew.threadId,
    prompt: "Recover after stderr rejection",
  });
  const recoveredStderr = await waitDone(brandNew.threadId, 2);
  delete process.env.WS_TEST_CLAUDE_REJECT;
  assert.notEqual(recoveredStderr.view.thread.sessionId, sessionBeforeStderr);
  const stderrNotices = await noticesFor(
    brandNew.threadId,
    recoveredStderr.run.answerId,
  );
  assert.ok(stderrNotices.includes(NOTICE), JSON.stringify(stderrNotices));

  // 4. Rejected resume via stream-json error result also recovers and records the 6-4 notice.
  const sessionBeforeResult = recoveredStderr.view.thread.sessionId;
  process.env.WS_TEST_CLAUDE_REJECT = "result";
  await rt.command("local.agent.reply", {
    threadId: brandNew.threadId,
    prompt: "Recover after result rejection",
  });
  const recoveredResult = await waitDone(brandNew.threadId, 3);
  delete process.env.WS_TEST_CLAUDE_REJECT;
  assert.notEqual(recoveredResult.view.thread.sessionId, sessionBeforeResult);
  const resultNotices = await noticesFor(
    brandNew.threadId,
    recoveredResult.run.answerId,
  );
  assert.ok(resultNotices.includes(NOTICE), JSON.stringify(resultNotices));
  const traceRows = (await readFile(trace, "utf8"))
    .trim()
    .split("\n")
    .map(JSON.parse);
  const fallbackRow = traceRows.find(
    (r) => r.session === recoveredResult.view.thread.sessionId,
  );
  assert.equal(fallbackRow.resume, null);
  assert.match(JSON.stringify(fallbackRow.content), /First Claude prompt/);

  // 5. Continuing an AI thread created on another device (no session on this device) records the 6-4 notice.
  const remoteId = randomUUID();
  const rootPost = {
    id: remoteId,
    authorId: "owner",
    channelId: "ch",
    parentThreadId: null,
    authorAgent: "Claude Code",
    body: "Remote Claude history",
    createdAt: "2026-12-01T00:00:00Z",
    isPrivate: true,
    deletedAt: null,
    replyCount: 0,
  };
  rt.agents.attachCache(
    new ConversationCache(rt.projects.dir, "owner", async (name) => {
      if (name === "me.get") return { member: { id: "owner" } };
      if (name === "thread.listAgentRoots")
        return { threads: [{ ...rootPost, projectId: null }] };
      if (name === "thread.get") return { thread: rootPost };
      if (name === "thread.listReplies")
        return { threads: [], nextBefore: null };
      if (name === "thread.listInChannel")
        return { threads: [], nextBefore: null };
      throw Error(name);
    }),
  );
  await rt.agents.refreshCache();
  await rt.command("local.agent.start", {
    channelId: "ch",
    harness: "claude",
    connectionId: rt.agents.connection("claude"),
    remoteThreadId: remoteId,
    prompt: "Continue Claude on this device",
  });
  const importedRun = await waitDone(remoteId, 0);
  const importedNotices = await noticesFor(remoteId, importedRun.run.answerId);
  assert.ok(importedNotices.includes(NOTICE), JSON.stringify(importedNotices));
});

test("Claude Code resume-rejection recovery keeps supported flags and disables steer during recovery when replay is unsupported (04 1-12, 6-4)", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "claude legacy recovery "));
  const trace = join(dir, "legacy-claude-trace.jsonl");
  const claudeBin = await makeExecutable(
    dir,
    "fake-legacy-claude.mjs",
    `
import { appendFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { createInterface } from "node:readline";
import { parseArgs } from "node:util";
if (process.argv.includes("--help")) {
  process.stdout.write([
    "Usage: claude [options] [command] [prompt]",
    "",
    "Options:",
    "  --input-format <format>               Input format",
    "  -p, --print                           Print response and exit",
    "  --system-prompt-snapshot <on|off>     Record the system prompt once per session",
  ].join("\\n") + "\\n");
  process.exit(0);
}
if (process.argv.includes("--version")) {
  process.stdout.write("2.1.330 (Claude Code)\\n");
  process.exit(0);
}
for (const unsupported of ["--replay-user-messages", "--forward-subagent-text"]) {
  if (process.argv.includes(unsupported)) {
    process.stderr.write("error: unknown option '" + unsupported + "'\\n");
    process.exit(1);
  }
}
const { values } = parseArgs({
  strict: false,
  allowPositionals: true,
  options: { resume: { type: "string" } },
});
if (values.resume && process.env.WS_TEST_LEGACY_REJECT === "1") {
  process.stderr.write("No conversation found with session ID: " + values.resume + "\\n");
  process.exit(1);
}
const send = (m) => process.stdout.write(JSON.stringify(m) + "\\n");
const session = values.resume || "legacy-" + randomUUID();
createInterface({ input: process.stdin }).on("line", (line) => {
  const m = JSON.parse(line);
  if (m.type !== "user") return;
  appendFileSync(
    process.env.WS_TEST_LEGACY_TRACE,
    JSON.stringify({
      resume: values.resume ?? null,
      session,
      args: process.argv.slice(2),
    }) + "\\n",
  );
  send({ type: "system", subtype: "init", session_id: session });
  send({
    type: "assistant",
    uuid: randomUUID(),
    message: { content: [{ type: "text", text: "Legacy reply" }] },
  });
  send({ type: "result", is_error: false, result: "Legacy reply" });
});
`,
  );
  const vars = [
    "WORK_SYSTEM_LOCAL_DATA_DIR",
    "WORK_SYSTEM_CLAUDE_PATH",
    "WS_TEST_LEGACY_TRACE",
    "WS_TEST_LEGACY_REJECT",
  ];
  const saved = Object.fromEntries(vars.map((k) => [k, process.env[k]]));
  process.env.WORK_SYSTEM_LOCAL_DATA_DIR = dir;
  process.env.WORK_SYSTEM_CLAUDE_PATH = claudeBin;
  process.env.WS_TEST_LEGACY_TRACE = trace;
  const rt = new Runtime();
  t.after(async () => {
    rt.close();
    for (const k of vars)
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    await rm(dir, { recursive: true, force: true });
  });
  await rt.parent({
    type: "bind",
    accountId: "owner",
    serverOrigin: "https://fixture.invalid",
  });

  const waitDone = async (threadId, index) =>
    until(async () => {
      const view = await rt.command("local.agent.read", { threadId });
      const run = view.runs[index];
      if (!run) return false;
      assert.notEqual(run.state, "failed", run.error);
      return run.state === "completed" ? { view, run } : false;
    });

  // 1. First turn opens a session on the older Claude CLI without unsupported flags.
  const started = await rt.command("local.agent.start", {
    channelId: "ch",
    harness: "claude",
    connectionId: rt.agents.connection("claude"),
    prompt: "Initial prompt",
  });
  const first = await waitDone(started.threadId, 0);
  const originalSession = first.view.thread.sessionId;

  // 2. Rejected resume recovers to a fresh session without passing replay/forward flags.
  process.env.WS_TEST_LEGACY_REJECT = "1";
  await rt.command("local.agent.reply", {
    threadId: started.threadId,
    prompt: "Recover on older CLI",
  });
  const recovered = await waitDone(started.threadId, 1);
  delete process.env.WS_TEST_LEGACY_REJECT;
  assert.notEqual(recovered.view.thread.sessionId, originalSession);

  const { items } = await rt.command("local.agent.getRun", {
    threadId: started.threadId,
    answerId: recovered.run.answerId,
  });
  const notices = items
    .filter((row) => row.entry.kind === "notice")
    .map((row) => runLogItem.parse(row.entry))
    .map((entry) => (entry.kind === "notice" ? entry.detail.text : ""));
  assert.ok(notices.includes(NOTICE), JSON.stringify(notices));

  const traceRows = (await readFile(trace, "utf8"))
    .trim()
    .split("\n")
    .map(JSON.parse);
  const fallbackRow = traceRows.find(
    (row) => row.session === recovered.view.thread.sessionId,
  );
  assert.ok(fallbackRow);
  assert.equal(fallbackRow.resume, null);
  assert.equal(fallbackRow.args.includes("--replay-user-messages"), false);
  assert.equal(fallbackRow.args.includes("--forward-subagent-text"), false);
  assert.equal(
    fallbackRow.args[fallbackRow.args.indexOf("--system-prompt-snapshot") + 1],
    "off",
  );

  // 3. While recovering without --replay-user-messages, steer() returns false.
  process.env.WS_TEST_LEGACY_REJECT = "1";
  let releaseFallback;
  let fallbackEntered;
  const entered = new Promise((resolve) => {
    fallbackEntered = resolve;
  });
  /** @type {Set<"--system-prompt-snapshot">} */
  const supported = new Set(["--system-prompt-snapshot"]);
  let steerWhileRecovering;
  let finishedError;
  let turn;
  assert.ok(rt.agents);
  const binary = await rt.agents.executables.resolve("claude");
  /** @type {Promise<void>} */
  const done = new Promise((resolve) => {
    turn = claudeTurn(
      binary,
      dir,
      "missing-session",
      null,
      "Trigger recovery",
      undefined,
      undefined,
      "Fixture instructions",
      {
        session: () => {},
        text: () => {},
        approval: () => {},
        item: () => {},
        subagent: () => {},
        todos: () => {},
        confirmed: () => {},
        finish: (error) => {
          finishedError = error;
          resolve();
        },
      },
      undefined,
      false,
      supported,
      async () => {
        fallbackEntered();
        await new Promise((r) => {
          releaseFallback = r;
        });
        return { prompt: "Recovered prompt" };
      },
    );
    assert.equal(turn.steerable, false);
    void entered.then(() => {
      steerWhileRecovering = turn.steer("steer-id", "Should be rejected");
      releaseFallback();
    });
  });
  await done;
  turn.stop();
  delete process.env.WS_TEST_LEGACY_REJECT;
  assert.equal(steerWhileRecovering, false);
  assert.equal(finishedError, undefined);
});

test("Auth, rate-limit, and network errors on resume fail directly without creating a new session (04 6-4)", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "resume error guard "));
  const codexTrace = join(dir, "codex-errors.jsonl");
  const claudeTrace = join(dir, "claude-errors.jsonl");
  const codexBin = await makeExecutable(
    dir,
    "fake-codex-errors.mjs",
    `
import { appendFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { createInterface } from "node:readline";
if (process.argv[2] === "features" || process.argv[2] === "--version") process.exit(0);
let session = "codex-" + randomUUID();
const send = (m) => process.stdout.write(JSON.stringify(m) + "\\n");
const log = (row) => appendFileSync(process.env.WS_TEST_CODEX_ERR_TRACE, JSON.stringify(row) + "\\n");
createInterface({ input: process.stdin }).on("line", (line) => {
  const m = JSON.parse(line);
  if (m.id === undefined) return;
  if (m.method === "initialize") return send({ id: m.id, result: {} });
  if (m.method === "account/rateLimits/read") return send({ id: m.id, result: {} });
  if (m.method === "thread/name/set") return send({ id: m.id, result: {} });
  if (m.method === "thread/resume") {
    log({ method: "thread/resume", threadId: m.params.threadId });
    const errMsg = process.env.WS_TEST_CODEX_RESUME_ERR;
    if (errMsg) return send({ id: m.id, error: { code: -32000, message: errMsg } });
    session = m.params.threadId;
    return send({
      id: m.id,
      result: {
        thread: { id: session },
        approvalPolicy: "on-request",
        sandbox: { type: "workspaceWrite" },
        cwd: process.cwd(),
      },
    });
  }
  if (m.method === "thread/start") {
    session = "codex-" + randomUUID();
    log({ method: "thread/start", session });
    return send({
      id: m.id,
      result: {
        thread: { id: session },
        approvalPolicy: "on-request",
        sandbox: { type: "workspaceWrite" },
        cwd: process.cwd(),
      },
    });
  }
  if (m.method === "turn/start") {
    const turnId = "turn-" + randomUUID();
    send({ id: m.id, result: { turn: { id: turnId } } });
    send({ method: "turn/started", params: { threadId: session, turn: { id: turnId, status: "inProgress" } } });
    send({
      method: "item/completed",
      params: { threadId: session, turnId, item: { id: "msg-1", type: "agentMessage", text: "OK" } },
    });
    send({ method: "turn/completed", params: { threadId: session, turn: { id: turnId, status: "completed" } } });
    return;
  }
  send({ id: m.id, result: {} });
});
`,
  );
  const claudeBin = await makeExecutable(
    dir,
    "fake-claude-errors.mjs",
    `
import { appendFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { createInterface } from "node:readline";
import { parseArgs } from "node:util";
if (process.argv[2] === "--version") {
  process.stdout.write("2.1.330 (Claude Code)\\n");
  process.exit(0);
}
const { values } = parseArgs({
  strict: false,
  allowPositionals: true,
  options: { resume: { type: "string" } },
});
const log = (row) => appendFileSync(process.env.WS_TEST_CLAUDE_ERR_TRACE, JSON.stringify(row) + "\\n");
const mode = process.env.WS_TEST_CLAUDE_ERR_MODE;
const errMsg = process.env.WS_TEST_CLAUDE_ERR_MSG;
if (values.resume && mode === "stderr" && errMsg) {
  log({ resume: values.resume, mode: "stderr", errMsg });
  process.stderr.write(errMsg + "\\n");
  process.exit(1);
}
const send = (m) => process.stdout.write(JSON.stringify(m) + "\\n");
const session = values.resume || "claude-" + randomUUID();
createInterface({ input: process.stdin }).on("line", (line) => {
  const m = JSON.parse(line);
  if (m.type !== "user") return;
  if (values.resume && mode === "result" && errMsg) {
    log({ resume: values.resume, mode: "result", errMsg });
    send({
      type: "result",
      subtype: "error_during_execution",
      is_error: true,
      errors: [errMsg],
    });
    process.exit(0);
  }
  log({ resume: values.resume ?? null, session });
  send({ type: "system", subtype: "init", session_id: session });
  send({
    type: "assistant",
    uuid: randomUUID(),
    message: { content: [{ type: "text", text: "OK" }] },
  });
  send({ type: "result", is_error: false, result: "OK" });
});
`,
  );
  const vars = [
    "WORK_SYSTEM_LOCAL_DATA_DIR",
    "WORK_SYSTEM_CODEX_PATH",
    "WORK_SYSTEM_CLAUDE_PATH",
    "WS_TEST_CODEX_ERR_TRACE",
    "WS_TEST_CODEX_RESUME_ERR",
    "WS_TEST_CLAUDE_ERR_TRACE",
    "WS_TEST_CLAUDE_ERR_MODE",
    "WS_TEST_CLAUDE_ERR_MSG",
  ];
  const saved = Object.fromEntries(vars.map((k) => [k, process.env[k]]));
  process.env.WORK_SYSTEM_LOCAL_DATA_DIR = dir;
  process.env.WORK_SYSTEM_CODEX_PATH = codexBin;
  process.env.WORK_SYSTEM_CLAUDE_PATH = claudeBin;
  process.env.WS_TEST_CODEX_ERR_TRACE = codexTrace;
  process.env.WS_TEST_CLAUDE_ERR_TRACE = claudeTrace;
  const rt = new Runtime();
  t.after(async () => {
    rt.close();
    for (const k of vars)
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    await rm(dir, { recursive: true, force: true });
  });
  await rt.parent({
    type: "bind",
    accountId: "owner",
    serverOrigin: "https://fixture.invalid",
  });

  const waitTerminal = async (threadId, index) =>
    until(async () => {
      const view = await rt.command("local.agent.read", { threadId });
      const run = view.runs[index];
      if (!run) return false;
      return run.state === "completed" || run.state === "failed"
        ? { view, run }
        : false;
    });

  // --- Codex ---
  const codexStart = await rt.command("local.agent.start", {
    channelId: "ch",
    harness: "codex",
    connectionId: rt.agents.connection("codex"),
    prompt: "Start Codex",
  });
  const codexFirst = await waitTerminal(codexStart.threadId, 0);
  assert.equal(codexFirst.run.state, "completed");
  const codexSession = codexFirst.view.thread.sessionId;

  const codexNonResumeErrors = [
    "token expired",
    "authentication expired",
    "rate limit exceeded",
    "network error: ECONNRESET",
    "Failed to resume thread: token expired",
  ];
  for (let i = 0; i < codexNonResumeErrors.length; i++) {
    const errText = codexNonResumeErrors[i];
    process.env.WS_TEST_CODEX_RESUME_ERR = errText;
    await rt.command("local.agent.reply", {
      threadId: codexStart.threadId,
      prompt: `Codex reply ${i}`,
    });
    const failed = await waitTerminal(codexStart.threadId, i + 1);
    delete process.env.WS_TEST_CODEX_RESUME_ERR;
    assert.equal(
      failed.run.state,
      "failed",
      `Expected failure for: ${errText}`,
    );
    assert.equal(failed.run.error, errText);
    assert.equal(failed.view.thread.sessionId, codexSession);
  }
  const codexRows = (await readFile(codexTrace, "utf8"))
    .trim()
    .split("\n")
    .map(JSON.parse);
  assert.equal(
    codexRows.filter((r) => r.method === "thread/start").length,
    1,
    "Non-resume errors must not open new Codex sessions",
  );

  // --- Claude Code ---
  const claudeStart = await rt.command("local.agent.start", {
    channelId: "ch",
    harness: "claude",
    connectionId: rt.agents.connection("claude"),
    prompt: "Start Claude",
  });
  const claudeFirst = await waitTerminal(claudeStart.threadId, 0);
  assert.equal(claudeFirst.run.state, "completed");
  const claudeSession = claudeFirst.view.thread.sessionId;

  const claudeNonResumeErrors = [
    { mode: "result", msg: "token expired" },
    { mode: "stderr", msg: "authentication expired" },
    { mode: "result", msg: "Failed to resume session: authentication expired" },
    { mode: "stderr", msg: "Invalid session token" },
    { mode: "result", msg: "Rate limit exceeded (429)" },
    { mode: "stderr", msg: "Network error: ECONNREFUSED" },
  ];
  for (let i = 0; i < claudeNonResumeErrors.length; i++) {
    const { mode, msg } = claudeNonResumeErrors[i];
    process.env.WS_TEST_CLAUDE_ERR_MODE = mode;
    process.env.WS_TEST_CLAUDE_ERR_MSG = msg;
    await rt.command("local.agent.reply", {
      threadId: claudeStart.threadId,
      prompt: `Claude reply ${i}`,
    });
    const failed = await waitTerminal(claudeStart.threadId, i + 1);
    delete process.env.WS_TEST_CLAUDE_ERR_MODE;
    delete process.env.WS_TEST_CLAUDE_ERR_MSG;
    assert.equal(failed.run.state, "failed", `Expected failure for: ${msg}`);
    assert.equal(failed.view.thread.sessionId, claudeSession);
  }
  const claudeRows = (await readFile(claudeTrace, "utf8"))
    .trim()
    .split("\n")
    .map(JSON.parse);
  assert.equal(
    claudeRows.filter((r) => r.resume === null).length,
    1,
    "Non-resume errors must not open new Claude sessions",
  );
});
