import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { setTimeout as wait } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { Runtime } from "../src/runtime.ts";

test("without the device connection a run starts without MCP and never hands the server delegation to the harness", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "ws run delegation "));
  const trace = join(dir, "stdio.jsonl");
  const env = {
    WORK_SYSTEM_LOCAL_DATA_DIR: dir,
    WORK_SYSTEM_CLAUDE_PATH: fileURLToPath(
      new URL("./fixtures/side-harness.mjs", import.meta.url),
    ),
    WS_SIDE_TRACE: trace,
  };
  for (const [key, value] of Object.entries(env)) process.env[key] = value;
  const rt = new Runtime();
  t.after(async () => {
    rt.close();
    for (const key of Object.keys(env)) delete process.env[key];
    await rm(dir, { recursive: true, force: true });
  });
  await rt.parent({
    type: "bind",
    workspaceId: "workspace",
    accountId: "owner",
    serverOrigin: "https://fixture.invalid",
  });
  assert.equal(rt.agents.actionAccess, undefined);
  const { threadId, runId } = await rt.command("local.agent.start", {
    harness: "claude",
    connectionId: rt.agents.connection("claude"),
    channelId: "fixture",
    prompt: "hello",
    mcpToken: "server-delegation-secret",
  });
  for (let i = 0; ; i++) {
    const run = (await rt.command("local.agent.read", { threadId })).runs.find(
      (r) => r.id === runId,
    );
    assert.notEqual(run.state, "failed", run.error);
    if (run.state === "completed") break;
    assert(i < 200, "run did not complete");
    await wait(25);
  }
  const [launch] = (await readFile(trace, "utf8"))
    .trim()
    .split("\n")
    .map(JSON.parse)
    .filter((x) => x.method === "claude");
  const config = launch.args[launch.args.indexOf("--mcp-config") + 1];
  assert.deepEqual(JSON.parse(config), { mcpServers: {} });
  assert(!launch.args.join(" ").includes("server-delegation-secret"));
});

