import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { Runtime } from "../../src/runtime.ts";

export async function exerciseRetry({
  origin,
  owner,
  another,
  get,
  workspaceId,
  memberId,
  channelId,
}) {
  const dir = await mkdtemp(join(tmpdir(), "ws retry "));
  const vars = [
    "WORK_SYSTEM_LOCAL_DATA_DIR",
    "WORK_SYSTEM_CODEX_PATH",
    "WS_SIDE_TRACE",
    "WS_SIDE_FINISH_HELD",
  ];
  const before = vars.map((k) => process.env[k]);
  const trace = join(dir, "turns.jsonl"),
    live = new Set();
  process.env.WORK_SYSTEM_CODEX_PATH = fileURLToPath(
    new URL("../fixtures/side-harness.mjs", import.meta.url),
  );
  process.env.WS_SIDE_TRACE = trace;
  delete process.env.WS_SIDE_FINISH_HELD;
  async function open(name, cookie) {
    process.env.WORK_SYSTEM_LOCAL_DATA_DIR = join(dir, name);
    const rt = new Runtime();
    live.add(rt);
    await rt.parent({
      type: "bind",
      serverOrigin: origin,
      accountId: memberId,
      workspaceId,
      sessionCookie: cookie,
    });
    return rt;
  }
  async function until(fn, label) {
    for (let n = 0; n < 240; n++) {
      if (await fn()) return;
      await sleep(50);
    }
    assert.fail(label);
  }
  try {
    let a = await open("original", owner.cookie);
    const b = await open("other", another.cookie);
    const send = a.sync.post.bind(a.sync);
    let online = false,
      lost = false;
    const wires = [];
    a.sync.post = async (n, p, ...args) => {
      if (!online || lost) throw Error("fixture offline");
      const out = await send(n, p, ...args);
      if (n === "agentRun.retry") {
        wires.push(p);
        lost = true;
        throw Error("ACK lost after commit");
      }
      return out;
    };
    const { threadId, runId } = await a.command("local.agent.start", {
      channelId,
      projectId: null,
      harness: "codex",
      connectionId: a.agents.connection("codex"),
      model: "fixture",
      effort: "high",
      context: "original context",
      prompt: "hold parent",
    });
    await until(
      () => a.agents.store.runs(threadId)[0].state === "waiting_approval",
      "initial approval",
    );
    await a.command("local.agent.stop", { threadId, runId });
    const old = a.agents.store.runs(threadId)[0];
    assert.equal(old.state, "interrupted");
    const p = {
      threadId,
      runId,
      answerId: old.answerId,
      requestId: randomUUID(),
      expectedMemberId: memberId,
      expectedWorkspaceId: workspaceId,
    };
    await assert.rejects(b.command("local.agent.retry", p), {
      code: "not_found",
    });
    await assert.rejects(
      a.command("local.agent.retry", {
        ...p,
        expectedWorkspaceId: "unrelated",
      }),
      { code: "wrong_account" },
    );
    await assert.rejects(
      a.command("local.agent.retry", {
        ...p,
        expectedMemberId: "another-member",
      }),
      { code: "wrong_account" },
    );
    process.env.WS_SIDE_FINISH_HELD = "1";
    const [x, y] = await Promise.all([
      a.command("local.agent.retry", p),
      a.command("local.agent.retry", p),
    ]);
    assert.deepEqual(x, y);
    assert.notEqual(x.runId, runId);
    assert.equal(x.answerId, old.answerId);
    const next = () => a.agents.store.runs(threadId)[0];
    await until(() => next().state === "completed", "retry completion offline");
    assert.equal(a.agents.store.runs(threadId).length, 1);
    assert.equal(next().promptId, old.promptId);
    assert.deepEqual(next().settings, old.settings);
    assert.equal(next().postCreatedAt, old.createdAt);
    const turns = async () =>
      (await readFile(trace, "utf8"))
        .trim()
        .split("\n")
        .map(JSON.parse)
        .filter((m) => m.method === "turn/start");
    const [first, second] = await turns();
    assert.equal((await turns()).length, 2);
    assert.deepEqual(first.params.input, second.params.input);
    assert.equal(first.params.model, second.params.model);
    assert.equal(second.params.effort, "high");
    assert.match(second.params.input[0].text, /original context/);
    const local = await a.command("local.agent.getRun", {
      threadId,
      answerId: old.answerId,
    });
    assert.equal(local.run.runId, x.runId);
    assert.equal(local.run.pendingApprovals, 0);
    await assert.rejects(
      a.command("local.agent.retry", { ...p, requestId: randomUUID() }),
      { code: "conflict" },
    );
    online = true;
    await until(async () => {
      await a.sync.flush();
      return lost;
    }, "retry reached server after original offline bind and terminal update");
    await a.shutdown();
    live.delete(a);
    a = await open("original", owner.cookie);
    const restored = a.sync.post.bind(a.sync);
    a.sync.post = async (n, p, ...rest) => {
      if (n === "agentRun.retry") wires.push(p);
      return restored(n, p, ...rest);
    };
    assert.deepEqual(await a.command("local.agent.retry", p), x);
    await until(async () => {
      await a.sync.flush();
      const result = await get(another, "agentRun.get", {
        answerId: old.answerId,
      });
      return result.run?.runId === x.runId && result.run?.state === "completed";
    }, "registered retry completed");
    assert.equal(wires.length, 2);
    assert.deepEqual(wires[0], wires[1]);
    assert.notEqual(wires[0].deviceKey, wires[0].newDeviceKey);
    assert.equal((await turns()).length, 2);
    const stale = await owner.call("agentRun.update", {
      runId,
      deviceKey: wires[0].deviceKey,
      updateSeq: 99,
      state: "completed",
      body: "late",
    });
    assert.ok([403, 404, 409].includes(stale.status));
    const actual = await get(another, "agentRun.get", {
      answerId: old.answerId,
    });
    assert.equal(actual.run.runId, x.runId);
    assert.equal(actual.run.body, next().answer);
    assert.equal(
      actual.items.some(
        (row) => row.entry?.method === "item/commandExecution/requestApproval",
      ),
      false,
    );
  } finally {
    for (const rt of live) await rt.shutdown();
    vars.forEach((k, i) => {
      if (before[i] === undefined) delete process.env[k];
      else process.env[k] = before[i];
    });
    await rm(dir, { recursive: true, force: true });
  }
}
