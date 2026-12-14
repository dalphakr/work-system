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
import { Runtime } from "../src/runtime.ts";

const EXPECTED_MESSAGE = "Update Claude Code to 2.1.330 or later.";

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

async function bumpMtime(file) {
  const info = await stat(file);
  const next = new Date(info.mtimeMs + 2000);
  await utimes(file, next, next);
}

test("Claude Code below 2.1.330 reports version shortage on inspect and rejects run start, while 2.1.330 and unreadable versions run (04 1-12)", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "claude min version "));
  const runLog = join(dir, "claude-runs.log");
  const readLog = async () => {
    const raw = await readFile(runLog, "utf8").catch(() => "");
    return raw.trim() ? raw.trim().split("\n") : [];
  };
  const claudeBin = await makeExecutable(
    dir,
    "fake-claude.mjs",
    `
import { appendFileSync } from "node:fs";
import { createInterface } from "node:readline";
if (process.argv.includes("--help")) process.exit(0);
if (process.argv[2] === "--version") {
  const mode = process.env.WS_TEST_CLAUDE_VERSION;
  if (mode === "fail") process.exit(1);
  if (mode) process.stdout.write(mode + "\\n");
  process.exit(0);
}
if (process.argv.includes("--no-session-persistence")) {
  // Older CLI fails inspect if invoked when unsupported.
  if (process.env.WS_TEST_CLAUDE_FAIL_INSPECT === "1") process.exit(1);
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
            commands: [{ name: "compact", description: "Compact", builtin: true }],
            models: [{ value: "claude-sonnet", displayName: "Claude Sonnet", supportedEffortLevels: ["medium"] }],
          },
        },
      }) + "\\n");
    }
  });
} else {
  appendFileSync(process.env.WS_TEST_RUN_LOG, JSON.stringify(process.argv.slice(2)) + "\\n");
  const send = (m) => process.stdout.write(JSON.stringify(m) + "\\n");
  createInterface({ input: process.stdin }).on("line", (line) => {
    const m = JSON.parse(line);
    if (m.type === "control_request" && ["set_model", "apply_flag_settings"].includes(m.request.subtype))
      send({ type: "control_response", response: { subtype: "success", request_id: m.request_id, response: {} } });
    if (m.type === "user") {
      send({ type: "system", subtype: "init", session_id: "claude-session-1" });
      send({ type: "assistant", uuid: "msg-1", message: { content: [{ type: "text", text: "Completed turn" }] } });
      send({ type: "result", is_error: false, result: "Completed turn", session_id: "claude-session-1" });
    }
  });
}
`,
  );
  const vars = [
    "WORK_SYSTEM_LOCAL_DATA_DIR",
    "WORK_SYSTEM_CLAUDE_PATH",
    "WS_TEST_CLAUDE_VERSION",
    "WS_TEST_CLAUDE_FAIL_INSPECT",
    "WS_TEST_RUN_LOG",
  ];
  const saved = Object.fromEntries(vars.map((k) => [k, process.env[k]]));
  process.env.WORK_SYSTEM_LOCAL_DATA_DIR = dir;
  process.env.WORK_SYSTEM_CLAUDE_PATH = claudeBin;
  process.env.WS_TEST_RUN_LOG = runLog;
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

  // 1. Version 2.1.200 (< 2.1.330): inspect reports version shortage without failing in inspectClaude.
  process.env.WS_TEST_CLAUDE_VERSION = "2.1.200 (Claude Code)";
  process.env.WS_TEST_CLAUDE_FAIL_INSPECT = "1";
  const oldInspect = await rt.command("local.agent.inspect", {
    harness: "claude",
  });
  assert.equal(oldInspect.state, "error");
  assert.equal(oldInspect.version, "2.1.200");
  assert.equal(oldInspect.minVersion, "2.1.330");
  assert.equal(oldInspect.versionUnsupported, true);
  assert.equal(oldInspect.error, EXPECTED_MESSAGE);

  const channelId = randomUUID();
  await assert.rejects(
    rt.command("local.agent.start", {
      channelId,
      projectId: null,
      harness: "claude",
      connectionId: oldInspect.connectionId,
      model: "claude-sonnet",
      prompt: "Hello from old CLI",
    }),
    { code: "unsupported_version", message: EXPECTED_MESSAGE },
  );
  assert.deepEqual(await readLog(), []);
  assert.deepEqual(await rt.command("local.agent.list"), []);

  await assert.rejects(
    rt.command("local.agent.registrations.add", {
      agent: {
        harness: "claude",
        connectionId: oldInspect.connectionId,
        model: "claude-sonnet",
        prefix: "Claude Code",
        alias: "Claude Sonnet",
        efforts: ["medium"],
      },
    }),
    { code: "unsupported_version", message: EXPECTED_MESSAGE },
  );

  // 2. Numeric and prerelease comparisons below 2.1.330 are also rejected.
  for (const oldVer of ["2.1.4 (Claude Code)", "2.1.330-rc.1 (Claude Code)"]) {
    await bumpMtime(claudeBin);
    process.env.WS_TEST_CLAUDE_VERSION = oldVer;
    const status = await rt.command("local.agent.inspect", {
      harness: "claude",
    });
    assert.equal(status.state, "error");
    assert.equal(status.versionUnsupported, true);
    assert.equal(status.error, EXPECTED_MESSAGE);
  }

  // 3. Version 2.1.330: inspect is ready and run starts and completes.
  await bumpMtime(claudeBin);
  process.env.WS_TEST_CLAUDE_VERSION = "2.1.330 (Claude Code)";
  process.env.WS_TEST_CLAUDE_FAIL_INSPECT = "0";
  const supportedInspect = await rt.command("local.agent.inspect", {
    harness: "claude",
  });
  assert.equal(supportedInspect.state, "ready");
  assert.equal(supportedInspect.version, "2.1.330");
  assert.equal(supportedInspect.versionUnsupported, undefined);
  assert.equal(supportedInspect.error, undefined);

  const started = await rt.command("local.agent.start", {
    channelId,
    projectId: null,
    harness: "claude",
    connectionId: supportedInspect.connectionId,
    model: "claude-sonnet",
    prompt: "Hello from 2.1.330",
  });
  await until(
    async () =>
      (await rt.command("local.agent.read", { threadId: started.threadId }))
        .runs[0]?.state === "completed",
  );
  assert.equal((await readLog()).length, 1);

  // 4. Downgrading to 2.1.200 blocks reply and compact on an existing thread.
  await bumpMtime(claudeBin);
  process.env.WS_TEST_CLAUDE_VERSION = "2.1.200 (Claude Code)";
  await assert.rejects(
    rt.command("local.agent.reply", {
      threadId: started.threadId,
      prompt: "Follow up on old CLI",
    }),
    { code: "unsupported_version", message: EXPECTED_MESSAGE },
  );
  await assert.rejects(
    rt.command("local.agent.compact", {
      threadId: started.threadId,
      requestId: randomUUID(),
    }),
    { code: "unsupported_version", message: EXPECTED_MESSAGE },
  );
  assert.equal((await readLog()).length, 1);

  // 5. Unreadable version: inspect is ready and execution still runs as before.
  await bumpMtime(claudeBin);
  process.env.WS_TEST_CLAUDE_VERSION = "fail";
  const unreadableInspect = await rt.command("local.agent.inspect", {
    harness: "claude",
  });
  assert.equal(unreadableInspect.state, "ready");
  assert.equal(unreadableInspect.version, undefined);

  const unreadableRun = await rt.command("local.agent.start", {
    channelId,
    projectId: null,
    harness: "claude",
    connectionId: unreadableInspect.connectionId,
    model: "claude-sonnet",
    prompt: "Hello without version",
  });
  await until(
    async () =>
      (
        await rt.command("local.agent.read", {
          threadId: unreadableRun.threadId,
        })
      ).runs[0]?.state === "completed",
  );
  assert.equal((await readLog()).length, 2);
});
