import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { setTimeout as wait } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import {
  accountFailureMessage,
  claudeAccountFailure,
  codexAccountFailure,
} from "../src/run-failure.ts";
import { Runtime } from "../src/runtime.ts";

async function until(check) {
  for (let i = 0; i < 200; i++) {
    const value = await check();
    if (value) return value;
    await wait(30);
  }
  assert.fail("Timed out waiting for fixture");
}

// 04 6-2: a failed run names the account or tool problem instead of the harness's raw text.
async function failedRun(t, failure) {
  const dir = await mkdtemp(join(tmpdir(), "run failure "));
  t.after(() => rm(dir, { recursive: true, force: true }));
  process.env.WORK_SYSTEM_CODEX_PATH = fileURLToPath(
    new URL("./fixtures/codex.mjs", import.meta.url),
  );
  process.env.WORK_SYSTEM_LOCAL_DATA_DIR = dir;
  process.env.WS_FIXTURE_TURN_FAILURE = failure;
  t.after(() => {
    delete process.env.WORK_SYSTEM_CODEX_PATH;
    delete process.env.WORK_SYSTEM_LOCAL_DATA_DIR;
    delete process.env.WS_FIXTURE_TURN_FAILURE;
  });
  const server = createServer((_req, res) => res.writeHead(503).end());
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => {
    server.close();
    server.closeAllConnections();
  });
  const rt = new Runtime();
  t.after(() => rt.close());
  await rt.parent({
    type: "bind",
    accountId: "owner",
    serverOrigin: `http://127.0.0.1:${server.address().port}`,
    sessionCookie: "fixture=owner",
  });
  const { threadId } = await rt.command("local.agent.start", {
    channelId: "channel",
    channelDisplay: { name: "fixture", type: "workspace", folderPath: "" },
    harness: "codex",
    connectionId: rt.agents.connection("codex"),
    prompt: "Write a note",
  });
  return until(async () => {
    const run = (await rt.command("local.agent.read", { threadId })).runs[0];
    return run?.state === "failed" ? run : undefined;
  });
}

test("a signed-out Codex turn asks to sign in to Codex", async (t) => {
  const run = await failedRun(t, JSON.stringify("unauthorized"));
  assert.equal(run.error, "Sign in to Codex and try again.");
});

test("a used-up Codex account names the agent and the reset time", async (t) => {
  const run = await failedRun(
    t,
    JSON.stringify({ responseStreamDisconnected: { httpStatusCode: 429 } }),
  );
  assert.match(run.error, /^Usage limit reached for .+\. Resets .+\.$/);
  assert(!run.error.includes("raw harness failure"));
});

test("an unclassified Codex failure keeps the harness's message", async (t) => {
  const run = await failedRun(t, JSON.stringify("other"));
  assert.equal(run.error, "raw harness failure");
});

test("a run whose Work System tools did not start fails with that reason", async (t) => {
  const run = await failedRun(t, "mcp");
  assert.equal(run.error, "Work System tools are unavailable.");
});

test("Claude Code failures use the same sentences", () => {
  assert.equal(claudeAccountFailure("invalid_request"), undefined);
  assert.equal(
    codexAccountFailure({ other: { httpStatusCode: 500 } }),
    undefined,
  );
  assert.equal(
    accountFailureMessage(
      claudeAccountFailure("authentication_failed"),
      "Claude Code",
      {},
    ),
    "Sign in to Claude Code and try again.",
  );
  const resetsAt = Math.floor(Date.now() / 1000) + 3 * 86400;
  assert.match(
    accountFailureMessage(
      claudeAccountFailure("rate_limit", resetsAt),
      "Claude Code",
      {
        agentName: "Personal Sonnet",
      },
    ),
    /^Usage limit reached for Personal Sonnet\. Resets [A-Z][a-z]{2} \d+, .+\.$/,
  );
  assert.equal(
    accountFailureMessage({ kind: "usage_limit" }, "Claude Code", {}),
    "Usage limit reached for Claude Code.",
  );
});
