import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { Runtime } from "../src/runtime.ts";

test("editing an ended main prompt forks its precise boundary once, without touching the source or its files", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "ws edit resend "));
  const path = fileURLToPath(
    new URL("./fixtures/side-harness.mjs", import.meta.url),
  );
  const trace = join(dir, "stdio.jsonl");
  const vars = {
    WORK_SYSTEM_LOCAL_DATA_DIR: dir,
    WORK_SYSTEM_CODEX_PATH: path,
    WORK_SYSTEM_CLAUDE_PATH: path,
    WS_SIDE_TRACE: trace,
  };
  const original = { ...process.env };
  Object.assign(process.env, vars);
  const owner = { expectedMemberId: "owner", expectedWorkspaceId: "workspace" };
  const bind = {
    type: "bind",
    serverOrigin: "https://fixture.invalid",
    accountId: "owner",
    workspaceId: "workspace",
  };
  let rt = new Runtime();
  await rt.parent(bind);
  t.after(async () => {
    await rt.shutdown();
    for (const k of [...Object.keys(vars), "WS_WRONG_FORK"])
      if (original[k] === undefined) delete process.env[k];
      else process.env[k] = original[k];
    await rm(dir, { recursive: true, force: true });
  });
  async function completed(ref) {
    for (let i = 0; i < 220; i++) {
      const row = rt.agents.store
        .runs(ref.threadId)
        .find((r) => r.id === ref.runId);
      if (row?.endedAt) {
        assert.equal(row.state, "completed", row.error);
        return row;
      }
      await sleep(25);
    }
    assert.fail("Child turn did not finish");
  }
  const logs = async () =>
    (await readFile(trace, "utf8")).trim().split("\n").map(JSON.parse);
  for (const harness of ["codex", "claude"]) {
    const first = await rt.command("local.agent.start", {
      ...owner,
      channelId: "c",
      projectId: null,
      harness,
      connectionId: rt.agents.connection(harness),
      prompt: "early evidence",
      model: "fixture-model",
      // Claude starts without a client name and falls back to its prefix.
      ...(harness === "codex" && { agentName: "Codex Fixture" }),
    });
    const early = await completed(first);
    const agentName = harness === "codex" ? "Codex Fixture" : "Claude Code";
    assert.equal(early.agentName, agentName);
    const send = (s) =>
      rt.command("local.agent.reply", {
        ...owner,
        threadId: first.threadId,
        prompt: s,
      });
    const second = await completed(await send("selected input"));
    await completed(await send("later private material"));
    const root = rt.agents.store.thread(first.threadId);
    const work = join(root.cwd, "original.md");
    await writeFile(work, "later edits");
    const sourceBefore = rt.agents.store.runs(first.threadId);
    const edit = (promptId, prompt) => ({
      ...owner,
      threadId: first.threadId,
      promptId,
      prompt,
      requestId: randomUUID(),
    });
    const open = (p) => rt.command("local.agent.editAndResend", p);
    const command = edit(early.promptId, "edited first");
    const [child, replayed] = await Promise.all([open(command), open(command)]);
    assert.deepEqual(child, replayed);
    const answer = await completed(child);
    assert.equal(answer.promptId, child.threadId);
    assert.equal(answer.answerId, child.answerId);
    // A resent prompt is a new post, so it carries the Agent's current name
    // (04 1-6). The fixture has no registration, so that is the harness prefix.
    assert.equal(
      answer.agentName,
      harness === "codex" ? "Codex" : "Claude Code",
    );
    const firstSide = rt.agents.store.thread(child.threadId);
    assert.equal(firstSide.parentThreadId, early.promptId);
    assert.deepEqual(firstSide.side.manifest.history, []);
    const firstEvents = (await logs()).filter(
      (e) => e.session === firstSide.sessionId,
    );
    assert.equal(
      firstEvents.filter(
        (e) => e.method === "turn/start" || e.method === "claude",
      ).length,
      1,
    );
    assert.ok(
      !firstEvents.some(
        (e) => e.method === "thread/fork" || e.args?.includes("--fork-session"),
      ),
    );
    await assert.rejects(open({ ...command, prompt: "different" }), {
      code: "conflict",
    });

    const edited = edit(
      second.promptId,
      `[/qa-skill](skill://${harness}/qa-skill)`,
    );
    const later = await open(edited);
    await completed(later);
    const branch = rt.agents.store.thread(later.threadId);
    assert.equal(branch.side.manifest.beforePromptId, second.promptId);
    assert.equal(branch.side.manifest.baseRunId, early.id);
    assert.doesNotMatch(
      JSON.stringify(branch.side.history),
      /selected input|later private material/,
    );
    // A side chat's root prompt opens a new side chat under that side chat
    // with only the history it inherited (04 4-13, D-56).
    const [laterRun] = rt.agents.store.runs(later.threadId);
    const nested = await open({
      ...edit(laterRun.promptId, "nested edit"),
      threadId: later.threadId,
    });
    await completed(nested);
    const grand = rt.agents.store.thread(nested.threadId);
    assert.equal(grand.side.parentAiThreadId, later.threadId);
    assert.equal(grand.side.manifest.beforePromptId, laterRun.promptId);
    assert.deepEqual(grand.side.history, branch.side.history);
    const events = (await logs()).filter((e) => e.session === branch.sessionId);
    if (harness === "codex") {
      assert.equal(
        events.find((e) => e.method === "thread/fork").params.lastTurnId,
        early.nativeBoundaryId,
      );
      assert.equal(events.filter((e) => e.method === "turn/start").length, 1);
      assert.deepEqual(
        events
          .find((e) => e.method === "turn/start")
          .params.input.map((i) => [i.type, i.name]),
        [["skill", "qa-skill"]],
      );
    } else {
      const invocation = events.find((e) => e.method === "claude");
      assert.equal(
        invocation.args[invocation.args.indexOf("--resume-session-at") + 1],
        early.nativeBoundaryId,
      );
      assert.equal(invocation.content.at(-1).text, "/qa-skill");
    }
    if (harness === "codex") {
      const data =
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/l9sAAAAASUVORK5CYII=";
      const name = "edited.png",
        size = Buffer.from(data, "base64").length;
      const { id } = await rt.command("local.agent.attachment.begin", {
        ...owner,
        requestId: randomUUID(),
        name,
        size,
      });
      await rt.command("local.agent.attachment.upload", {
        ...owner,
        id,
        name,
        size,
        offset: 0,
        data,
      });
      const image = await open(
        edit(second.promptId, `![edited](attachment://${id})`),
      );
      await completed(image);
      const imageSession = rt.agents.store.thread(image.threadId).sessionId;
      const native = (await logs()).find(
        (e) => e.session === imageSession && e.method === "turn/start",
      ).params.input;
      assert.equal(native.filter((i) => i.type === "localImage").length, 1);
      assert.deepEqual(
        await readFile(native.find((i) => i.type === "localImage").path),
        Buffer.from(data, "base64"),
      );
    }
    process.env.WS_WRONG_FORK = "1";
    const fallback = await open(edit(second.promptId, "alternate"));
    await completed(fallback);
    const restored = rt.agents.store.thread(fallback.threadId);
    const restore = (await logs()).filter(
      (e) =>
        e.session === restored.sessionId &&
        ["thread/inject_items", "claude"].includes(e.method),
    );
    assert.match(JSON.stringify(restore), /early evidence/);
    assert.doesNotMatch(
      JSON.stringify(restore),
      /selected input|later private material/,
    );
    delete process.env.WS_WRONG_FORK;
    assert.deepEqual(rt.agents.store.runs(first.threadId), sourceBefore);
    assert.equal(await readFile(work, "utf8"), "later edits");
    await rt.shutdown();
    rt = new Runtime();
    await rt.parent(bind);
    const count = (await logs()).length;
    assert.deepEqual(await open(edited), later);
    assert.equal((await logs()).length, count);
  }
});
