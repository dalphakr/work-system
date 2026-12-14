import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { setTimeout as wait } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { Runtime } from "../src/runtime.ts";

async function device(t, env) {
  const dir = await mkdtemp(join(tmpdir(), "compact context "));
  const vars = {
    WORK_SYSTEM_LOCAL_DATA_DIR: dir,
    WORK_SYSTEM_CODEX_PATH: fileURLToPath(
      new URL("./fixtures/codex.mjs", import.meta.url),
    ),
    ...env(dir),
  };
  Object.assign(process.env, vars);
  const rt = new Runtime();
  t.after(async () => {
    rt.close();
    for (const key of Object.keys(vars)) delete process.env[key];
    await rm(dir, { recursive: true, force: true });
  });
  await rt.parent({
    type: "bind",
    accountId: "owner",
    serverOrigin: "https://fixture.invalid",
  });
  const cmd = (name, input) => rt.command("local.agent." + name, input);
  const start = (prompt) =>
    cmd("start", {
      channelId: "fixture",
      harness: "codex",
      connectionId: rt.agents.connection("codex"),
      model: "fixture-model",
      prompt,
    });
  const state = async (id, want) => {
    for (let i = 0; i < 180; i++) {
      const run = (await cmd("read", { threadId: id.threadId })).runs.find(
        (r) => r.id === id.runId,
      );
      if (run?.state === want) return;
      await wait(25);
    }
    assert.fail("Expected " + want);
  };
  const compaction = async (threadId, id, want) => {
    for (let i = 0; i < 180; i++) {
      const found = (await cmd("read", { threadId })).compactions.find(
        (c) => c.id === id,
      );
      if (found?.state === want) return found;
      await wait(25);
    }
    assert.fail("Expected compaction " + want);
  };
  return { dir, cmd, start, state, compaction };
}

test("Compact context waits for an idle agent, holds new turns while it runs and can be tried again", async (t) => {
  const failFile = (dir) => join(dir, "fail-next-compaction");
  const { dir, cmd, start, state, compaction } = await device(t, (dir) => ({
    WS_FIXTURE_COMPACT_DELAY: "400",
    WS_FIXTURE_COMPACT_FAIL_FILE: failFile(dir),
  }));
  const live = await start("hold this turn");
  await state(live, "waiting_approval");
  const { threadId } = live;
  assert.equal((await cmd("read", { threadId })).canCompact, true);
  // The running turn is not cut (04 4-16).
  await assert.rejects(
    cmd("compact", { threadId, requestId: crypto.randomUUID() }),
    { code: "turn_running" },
  );
  await cmd("stop", { threadId });
  await state(live, "interrupted");

  await writeFile(failFile(dir), "");
  const first = { threadId, requestId: crypto.randomUUID() };
  const [started, resent] = await Promise.all([
    cmd("compact", first),
    cmd("compact", first),
  ]);
  assert.equal(started.id, first.requestId);
  assert.equal(resent.id, first.requestId);
  assert.equal(started.state, "running");
  assert.equal(started.runId, live.runId);
  // While compacting, a new turn, another compaction and Send now wait.
  await assert.rejects(cmd("reply", { threadId, prompt: "too early" }), {
    code: "turn_running",
  });
  await assert.rejects(
    cmd("compact", { threadId, requestId: crypto.randomUUID() }),
    { code: "turn_running" },
  );
  await assert.rejects(
    cmd("steer", {
      ...live,
      promptId: crypto.randomUUID(),
      prompt: "One more thing",
    }),
    { code: "steer_unavailable" },
  );
  const failed = await compaction(threadId, first.requestId, "failed");
  assert.equal(failed.error, "The model could not summarize the context.");
  assert.deepEqual(await cmd("compact", first), failed);

  const again = { threadId, requestId: crypto.randomUUID() };
  await cmd("compact", again);
  await compaction(threadId, again.requestId, "completed");
  const view = await cmd("read", { threadId });
  assert.deepEqual(
    view.compactions.map((c) => c.state),
    ["failed", "completed"],
  );
  assert.equal(view.runs.length, 1);

  const next = await cmd("reply", { threadId, prompt: "after compaction" });
  await state(next, "waiting_approval");
  assert.equal(next.threadId, threadId);
});

test("Codex's own compaction during a turn is one work log row", async (t) => {
  const { cmd, start, state } = await device(t, () => ({
    WS_FIXTURE_AUTO_COMPACT: "1",
  }));
  const live = await start("long turn");
  await state(live, "waiting_approval");
  const { runs } = await cmd("read", { threadId: live.threadId });
  const { items } = await cmd("getRun", {
    threadId: live.threadId,
    answerId: runs[0].answerId,
  });
  const rows = items.filter((i) => i.entry.method === "contextCompaction");
  assert.equal(rows.length, 1);
  assert.equal(rows[0].entry.kind, "notice");
  assert.deepEqual(rows[0].entry.detail, { text: "Context compacted" });
  assert(
    !items.some(
      (i) => i.entry.kind === "unknown" && /compact/i.test(i.entry.method),
    ),
  );
});

test("A second compaction in one turn shows Compacting context… again", async (t) => {
  const { cmd, start, state } = await device(t, () => ({
    WS_FIXTURE_AUTO_COMPACT: "again",
  }));
  const live = await start("long turn");
  await state(live, "waiting_approval");
  const { runs } = await cmd("read", { threadId: live.threadId });
  const { items } = await cmd("getRun", {
    threadId: live.threadId,
    answerId: runs[0].answerId,
  });
  const rows = items.filter((i) => i.entry.method === "contextCompaction");
  assert.equal(rows.length, 1);
  assert.deepEqual(rows[0].entry.detail, { text: "Compacting context…" });
});

test("Compact context needs the thread's folder and records nothing without it", async (t) => {
  const { cmd, start, state } = await device(t, () => ({}));
  const live = await start("hold this turn");
  await state(live, "waiting_approval");
  await cmd("stop", { threadId: live.threadId });
  await state(live, "interrupted");
  const { thread } = await cmd("read", { threadId: live.threadId });
  await rm(thread.cwd, { recursive: true, force: true });
  await assert.rejects(
    cmd("compact", { threadId: live.threadId, requestId: crypto.randomUUID() }),
    { code: "folder_missing" },
  );
  assert.deepEqual(
    (await cmd("read", { threadId: live.threadId })).compactions,
    [],
  );
});
