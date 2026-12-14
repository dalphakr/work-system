import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { setTimeout as wait } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { Runtime } from "../src/runtime.ts";

async function device(t, key) {
  const dir = await mkdtemp(join(tmpdir(), "turn controls "));
  process.env.WORK_SYSTEM_LOCAL_DATA_DIR = dir;
  process.env.WORK_SYSTEM_CODEX_PATH = fileURLToPath(
    new URL("./fixtures/codex.mjs", import.meta.url),
  );
  process.env[key] = "1";
  const rt = new Runtime();
  t.after(async () => {
    rt.close();
    delete process.env.WORK_SYSTEM_LOCAL_DATA_DIR;
    delete process.env.WORK_SYSTEM_CODEX_PATH;
    delete process.env[key];
    await rm(dir, { recursive: true, force: true });
  });
  await rt.parent({
    type: "bind",
    accountId: "owner",
    serverOrigin: "https://fixture.invalid",
  });
  const cmd = (name, input) => rt.command("local.agent." + name, input);
  const start = (prompt, options) =>
    cmd("start", {
      channelId: "fixture",
      harness: "codex",
      connectionId: rt.agents.connection("codex"),
      model: "fixture-model",
      prompt,
      ...options,
    });
  const state = async (id, want = "completed") => {
    for (let i = 0; i < 180; i++) {
      const view = await cmd("read", { threadId: id.threadId });
      const run = view.runs.find((r) => r.id === id.runId);
      assert.notEqual(run?.state, "failed", run?.error);
      if (run?.state === want) return view;
      await wait(25);
    }
    assert.fail("Expected " + want);
  };
  return { rt, start, state, cmd };
}

test("only the latest completed plan can start a new turn; a todo update is not a decision", async (t) => {
  const { start, state, cmd } = await device(t, "WS_FIXTURE_REVIEW");
  const first = await start("plan", { planMode: true });
  await state(first);
  const { plan, todos } = await cmd("getPlan", first);
  assert.equal(plan.text, "## Finished plan");
  assert.equal(plan.canReview, true);
  assert.deepEqual(todos, [{ step: "Inspect", status: "completed" }]);
  const review = {
    ...first,
    itemId: plan.itemId,
    revision: plan.revision,
    action: "continue",
    feedback: "Check the tests",
    requestId: crypto.randomUUID(),
  };
  await assert.rejects(
    cmd("reviewPlan", { ...review, revision: review.revision - 1 }),
    { code: "plan_changed" },
  );
  const [second, replayed] = await Promise.all([
    cmd("reviewPlan", review),
    cmd("reviewPlan", review),
  ]);
  assert.deepEqual(second, replayed);
  let view = await state(second);
  assert.equal(view.runs.length, 2);
  assert.equal(view.runs[1].answer, "plan:Check the tests");
  assert.equal(view.thread.sessionId, "fixture-session");
  assert.deepEqual((await cmd("getPlan", first)).plan.decision, {
    nextRunId: second.runId,
    action: "continue",
    feedback: "Check the tests",
  });
  await assert.rejects(
    cmd("reviewPlan", { ...review, requestId: crypto.randomUUID() }),
    { code: "plan_changed" },
  );
  const next = (await cmd("getPlan", second)).plan;
  const third = await cmd("reviewPlan", {
    ...second,
    itemId: next.itemId,
    revision: next.revision,
    action: "implement",
    requestId: crypto.randomUUID(),
  });
  view = await state(third);
  assert.equal(view.runs[2].answer, "default:Implement the approved plan.");
  const onlyTodos = await start("todos only", { planMode: true });
  await state(onlyTodos);
  assert.equal((await cmd("getPlan", onlyTodos)).plan, null);
});

test("Send now targets the existing native turn, deduplicates receipts and preserves refused input", async (t) => {
  const { start, state, cmd } = await device(t, "WS_FIXTURE_STEER");
  const live = await start("hold this turn");
  await state(live, "waiting_approval");
  const instruction = {
    ...live,
    promptId: crypto.randomUUID(),
    prompt: "Check one more file",
  };
  const [one, two] = await Promise.all([
    cmd("steer", instruction),
    cmd("steer", instruction),
  ]);
  assert.deepEqual(one, two);
  const summary = await cmd("getRun", {
    threadId: live.threadId,
    answerId: (await cmd("read", { threadId: live.threadId })).runs[0].answerId,
  });
  assert.equal(
    summary.items.filter((x) => x.entry.method === "workSystem/turn/steered")
      .length,
    1,
  );
  await assert.rejects(cmd("steer", { ...instruction, prompt: "changed" }), {
    code: "steer_conflict",
  });
  await assert.rejects(
    cmd("steer", {
      ...instruction,
      promptId: crypto.randomUUID(),
      prompt: "Not accepted",
    }),
    { code: "steer_unavailable" },
  );
  await cmd("stop", { threadId: live.threadId });
  assert.deepEqual(await cmd("steer", instruction), one);
  await assert.rejects(
    cmd("steer", { ...instruction, promptId: crypto.randomUUID() }),
    { code: "steer_unavailable" },
  );
  const view = await cmd("read", { threadId: live.threadId });
  assert.equal(view.runs.length, 1);
});

test("an instruction left unconfirmed when the run ends returns to the list as not delivered", async (t) => {
  const { start, state, cmd } = await device(t, "WS_FIXTURE_STEER");
  const live = await start("hold this turn");
  await state(live, "waiting_approval");
  const instruction = {
    ...live,
    promptId: crypto.randomUUID(),
    prompt: "Unconfirmed",
  };
  await assert.rejects(cmd("steer", instruction), {
    code: "steer_unconfirmed",
  });
  const list = () => cmd("queueList", { threadId: live.threadId });
  assert.deepEqual((await list()).notDelivered, []);
  await cmd("stop", { threadId: live.threadId });
  await state(live, "interrupted");
  assert.deepEqual((await list()).notDelivered, [
    {
      promptId: instruction.promptId,
      runId: live.runId,
      prompt: "Unconfirmed",
      state: "not_delivered",
    },
  ]);
  await assert.rejects(cmd("steer", instruction), {
    code: "steer_unavailable",
  });
  await cmd("dismissNotDelivered", {
    threadId: live.threadId,
    promptId: instruction.promptId,
  });
  assert.deepEqual((await list()).notDelivered, []);
  await assert.rejects(cmd("steer", instruction), {
    code: "steer_unavailable",
  });
});
