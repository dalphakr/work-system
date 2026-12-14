import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import {
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { projectRunLog } from "@work-system/protocol/agent-runs";
import { folderIdentity, git } from "../src/projects.ts";
import { RunLog } from "../src/run-log.ts";
import { Runtime } from "../src/runtime.ts";

test("the turn snapshot replaces earlier files while individual patch and approval rows remain independent", () => {
  const cwd = "/fixture/project";
  const log = new RunLog(cwd);
  const apply = (seq, method, payload, itemId = null) =>
    log.apply({
      seq,
      method,
      kind: "notification",
      nativeThreadId: "thread",
      nativeTurnId: "turn",
      nativeRequestId: null,
      itemId,
      createdAt: "2026-01-01T00:00:00Z",
      payload,
    });
  // The installed harness sends absolute item paths, a bare add body, and Git headers in the turn snapshot.
  const one =
    "diff --git a/docs/first file.md b/docs/first file.md\n--- a/docs/first file.md\n+++ b/docs/first file.md\n@@ -1 +1,2 @@\n---before\n+++after\n+second line\n";
  const two =
    "diff --git a/docs/둘째.md b/docs/둘째.md\nnew file mode 100644\n--- /dev/null\n+++ b/docs/둘째.md\n@@ -0,0 +1 @@\n+fixture\n";
  const changes = [
    {
      path: `${cwd}/docs/first file.md`,
      kind: { type: "update", move_path: null },
      diff: one.slice(one.indexOf("@@")),
    },
    { path: `${cwd}/docs/둘째.md`, kind: { type: "add" }, diff: "fixture\n" },
  ];
  apply(1, "item/started", { item: { type: "fileChange", changes } }, "item");
  apply(2, "turn/diff/updated", { diff: one });
  apply(3, "item/completed", { item: { type: "fileChange", changes } }, "item");
  apply(4, "turn/diff/updated", { diff: one + two });
  const [item, summary] = log.rows;
  assert.equal(log.rows.length, 2);
  assert.equal(summary.entry.revision, 2);
  const compact = (row) =>
    row.entry.detail.files.map((f) => [f.path, f.added, f.removed]);
  assert.deepEqual(compact(item), [
    ["docs/first file.md", 2, 1],
    ["docs/둘째.md", 1, 0],
  ]);
  assert.deepEqual(compact(summary), compact(item));
  assert.deepEqual(
    summary.entry.detail.files.map((f) => f.patch),
    [one, two],
  );
  assert.match(item.entry.detail.files[1].patch, /^@@ -0,0 \+1 @@\n\+fixture/);
  assert.deepEqual(projectRunLog(summary.entry).entry, summary.entry);
  apply(5, "turn/diff/updated", { diff: two });
  assert.deepEqual(compact(summary), [["docs/둘째.md", 1, 0]]);
  apply(6, "turn/diff/updated", { diff: "" });
  assert.deepEqual(compact(summary), []);
  assert.equal(item.entry.detail.files.length, 2);
});

test("View local changes reads only the registered run's original Git worktree, including after reopening", async (t) => {
  const dir = await realpath(await mkdtemp(join(tmpdir(), "ws run changes ")));
  const cwd = join(dir, "checkout");
  const projectId = randomUUID(),
    workspaceId = randomUUID(),
    member = "fixture",
    repository = "example/run-changes";
  const old = process.env.WORK_SYSTEM_LOCAL_DATA_DIR;
  const open = async (owner) => {
    const rt = new Runtime();
    await rt.parent({
      type: "bind",
      serverOrigin: "https://fixture.invalid",
      accountId: owner,
      workspaceId,
    });
    t.after(() => rt.shutdown());
    return rt;
  };
  t.after(async () => {
    if (old === undefined) delete process.env.WORK_SYSTEM_LOCAL_DATA_DIR;
    else process.env.WORK_SYSTEM_LOCAL_DATA_DIR = old;
    await rm(dir, { recursive: true, force: true });
  });
  process.env.WORK_SYSTEM_LOCAL_DATA_DIR = join(dir, "device");
  const prepare = async () => {
    await mkdir(cwd);
    await git(cwd, "init", "-b", "current");
    await git(
      cwd,
      "remote",
      "add",
      "origin",
      `https://github.com/${repository}.git`,
    );
    await writeFile(join(cwd, "old.md"), "before\n");
    await git(cwd, "add", ".");
    await git(
      cwd,
      "-c",
      "user.name=fixture",
      "-c",
      "user.email=fixture@example.test",
      "commit",
      "-qm",
      "Base",
    );
  };
  await prepare();
  let rt = await open(member);
  await rt.command("local.connectFolder", {
    projectId,
    repository,
    defaultBranch: "current",
    method: "existing",
    ...(await rt.projects.grant(cwd)),
  });
  const store = rt.agents.store,
    thread = {
      id: randomUUID(),
      cwd,
      projectId,
      channelId: randomUUID(),
      parentThreadId: null,
      model: null,
      sessionId: null,
      harness: "codex",
      connectionId: rt.agents.connection("codex"),
      body: "fixture",
      createdAt: new Date().toISOString(),
    };
  store.saveThread(thread, false);
  const run = store.newRun(thread, "test");
  run.worktreeKey = await folderIdentity(cwd);
  store.saveRun(run);
  const input = {
    threadId: thread.id,
    runId: run.id,
    answerId: run.answerId,
    expectedMemberId: member,
    expectedWorkspaceId: workspaceId,
  };
  const read = (add = {}) =>
    rt.command("local.agent.getRunChanges", { ...input, ...add });
  const preview = (changes = {}) =>
    rt.command("local.agent.previewRestore", { ...input, ...changes });
  await assert.rejects(preview(), { code: "run_active" });
  run.state = "completed";
  run.endedAt = new Date().toISOString();
  store.saveRun(run);
  assert.deepEqual(await preview(), {
    status: "unavailable",
    reason: "unsupported_harness",
    message: "File restore unavailable for this harness.",
  });
  await assert.rejects(preview({ answerId: randomUUID() }), {
    code: "not_found",
  });
  await assert.rejects(preview({ expectedWorkspaceId: randomUUID() }), {
    code: "wrong_account",
  });
  await assert.rejects(preview({ expectedMemberId: randomUUID() }), {
    code: "wrong_account",
  });
  assert.equal((await read()).diff, null);
  await writeFile(join(cwd, "old.md"), "after\n");
  await assert.rejects(rt.command("local.agent.restoreFiles", input), {
    code: "unsupported_harness",
  });
  assert.equal(await readFile(join(cwd, "old.md"), "utf8"), "after\n");
  await writeFile(join(cwd, "둘째.md"), "added\n");
  const view = await read({ path: "old.md" });
  assert.equal(view.projectId, projectId);
  assert.equal(view.branch, "current");
  assert.equal(view.selected, "old.md");
  assert.match(view.diff, /-before\n\+after/);
  assert.deepEqual(view.changes.map((f) => f.path).sort(), [
    "old.md",
    "둘째.md",
  ]);
  assert.equal((await read({ path: "둘째.md" })).diff, "+added\n+");
  await assert.rejects(read({ answerId: randomUUID() }), { code: "not_found" });
  await assert.rejects(read({ expectedMemberId: "other" }), {
    code: "wrong_account",
  });
  await assert.rejects(read({ expectedWorkspaceId: "other" }), {
    code: "wrong_account",
  });
  await rt.shutdown();
  rt = await open(member);
  assert.equal((await read()).changes.length, 2);
  const other = await open("other");
  await assert.rejects(
    other.command("local.agent.getRunChanges", {
      ...input,
      expectedMemberId: "other",
    }),
    { code: "not_found" },
  );
  await rename(cwd, join(dir, "original"));
  await prepare();
  await assert.rejects(read(), { code: "folder_changed" });
});
