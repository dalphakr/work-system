import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { Runtime } from "../../src/runtime.ts";

// Both cookies are real, distinct sessions of one member on a disposable server.
export async function exerciseRunSettings({
  origin,
  owner,
  another,
  get,
  workspaceId,
  memberId,
  channelId,
}) {
  const dir = await mkdtemp(join(tmpdir(), "ws run choices "));
  const trace = join(dir, "native.jsonl");
  const devices = [];
  const env = new Map(
    [
      "WORK_SYSTEM_LOCAL_DATA_DIR",
      "WORK_SYSTEM_CODEX_PATH",
      "WS_SIDE_TRACE",
    ].map((k) => [k, process.env[k]]),
  );
  process.env.WORK_SYSTEM_CODEX_PATH = fileURLToPath(
    new URL("../fixtures/side-harness.mjs", import.meta.url),
  );
  process.env.WS_SIDE_TRACE = trace;
  async function device(name, actor) {
    process.env.WORK_SYSTEM_LOCAL_DATA_DIR = join(dir, name);
    const rt = new Runtime();
    devices.push(rt);
    await rt.parent({
      type: "bind",
      serverOrigin: origin,
      accountId: memberId,
      workspaceId,
      sessionCookie: actor.cookie,
    });
    return rt;
  }
  async function until(fn) {
    for (let i = 0; i < 220; i++) {
      const v = await fn();
      if (v) return v;
      await delay(40);
    }
    assert.fail("Settings fixture timed out");
  }
  const turns = async () =>
    (await readFile(trace, "utf8"))
      .trim()
      .split("\n")
      .map(JSON.parse)
      .filter((x) => x.method === "turn/start");
  try {
    const a = await device("a", owner);
    const real = a.sync.post.bind(a.sync);
    const wires = [];
    let offline = false,
      lost = false;
    a.sync.post = async (name, input, ...options) => {
      if (offline) throw Error("offline");
      const result = await real(name, input, ...options);
      if (name === "agentRun.bind") {
        wires.push({ input: structuredClone(input), result });
        if (!lost) {
          lost = true;
          throw Error("ACK lost after commit");
        }
      }
      return result;
    };
    const start = (rt, p) =>
      rt.command("local.agent.start", {
        channelId,
        projectId: null,
        harness: "codex",
        model: "fixture",
        connectionId: rt.agents.connection("codex"),
        ...p,
      });
    const { threadId, runId } = await start(a, {
      prompt: "first",
      effort: "high",
    });
    const restored = (actor) =>
      get(actor, "aiThread.getPromptSettings", { aiThreadId: threadId });
    await until(async () => {
      await a.sync.flush();
      return a.agents.store.delivery.choiceRevision(threadId) === 1;
    });
    assert.equal(wires.filter((x) => x.input.runId === runId).length, 2);
    assert.deepEqual(wires[0].input, wires[1].input);
    assert.equal(wires[1].input.settingsRevision, 0);
    const first = await restored(another);
    assert.equal(first.settings.effort, "high");
    assert.equal(first.revision, 1);
    await until(
      async () => a.agents.store.runs(threadId)[0]?.state === "completed",
    );
    offline = true;
    const stale = await start(a, {
      remoteThreadId: threadId,
      prompt: "old offline choice",
      effort: "medium",
      settingsRevision: first.revision,
    });
    await until(
      async () => a.agents.store.runs(threadId).at(-1)?.state === "completed",
    );

    const b = await device("b", another);
    await b.agents.refreshCache();
    await assert.rejects(
      b.command("local.agent.promptSettings", { threadId }),
      { code: "not_found" },
    );
    const settings = await restored(another);
    const next = await start(b, {
      remoteThreadId: threadId,
      prompt: "continue on this device",
      ...settings.settings,
      settingsRevision: settings.revision,
    });
    assert.equal(next.threadId, threadId);
    await until(async () => {
      await b.sync.flush();
      const run = b.agents.store.runs(threadId).at(-1);
      assert.notEqual(run?.state, "failed", run?.error);
      const sync = b.agents.store.syncState(threadId);
      assert.notEqual(sync.state, "rejected", sync.reason);
      return (
        b.agents.store.delivery.choiceRevision(threadId) === 2 &&
        b.agents.store.runs(threadId).at(-1)?.state === "completed"
      );
    });
    const native = b.agents.store.thread(threadId).sessionId;
    assert(
      (await turns()).some(
        (call) =>
          call.session === native &&
          call.params.effort === "high" &&
          call.params.model === "fixture",
      ),
    );
    await start(b, {
      remoteThreadId: threadId,
      prompt: "newer device choice",
      effort: "low",
      settingsRevision: 2,
    });
    await until(async () => {
      await b.sync.flush();
      return b.agents.store.delivery.choiceRevision(threadId) === 3;
    });
    offline = false;
    await until(async () => {
      await a.sync.flush();
      return wires.some((w) => w.input.runId === stale.runId);
    });
    const replay = wires.find((w) => w.input.runId === stale.runId);
    assert.equal(replay.input.settingsRevision, 1);
    assert.equal(replay.input.settings.effort, "medium");
    assert.equal(replay.result.settingsApplied, false);
    const unchanged = await restored(owner);
    assert.equal(unchanged.revision, 3);
    assert.equal(unchanged.settings.effort, "low");
    assert.equal((await turns()).length, 4);
  } finally {
    for (const d of devices.reverse()) await d.shutdown();
    for (const [key, value] of env) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    await rm(dir, { recursive: true, force: true });
  }
}
