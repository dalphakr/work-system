import assert from "node:assert/strict";
import { execFile } from "node:child_process";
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
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { Runtime } from "../src/runtime.ts";

const exec = promisify(execFile);
const git = (cwd, ...args) => exec("git", args, { cwd });
const projectId = "local-project";
const scope = { expectedMemberId: "owner", expectedWorkspaceId: "workspace" };

async function fixture(t) {
  const dir = await realpath(await mkdtemp(join(tmpdir(), "ws-folder-sync-")));
  const root = join(dir, "repo");
  await mkdir(root);
  await git(root, "init", "-b", "main");
  await git(root, "config", "user.name", "Fixture");
  await git(root, "config", "user.email", "fixture@example.test");
  await git(
    root,
    "remote",
    "add",
    "origin",
    "https://github.com/fixture/repo.git",
  );
  await writeFile(join(root, "Old.txt"), "original\n");
  await mkdir(join(root, "demo.notebook"));
  await writeFile(join(root, "demo.notebook", "index.md"), "# Demo\n");
  const db = new DatabaseSync(join(root, "cache.db"));
  db.exec("CREATE TABLE records(id INT)");
  db.close();
  await git(root, "add", ".");
  await git(root, "commit", "-m", "Initial");
  const runtime = new Runtime();
  const env = new Map();
  function setEnv(key, value) {
    if (!env.has(key)) env.set(key, process.env[key]);
    process.env[key] = value;
  }
  t.after(async () => {
    await runtime.shutdown();
    for (const [key, value] of env) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    await rm(dir, { recursive: true, force: true });
  });
  setEnv("WORK_SYSTEM_LOCAL_DATA_DIR", join(dir, "runtime"));
  await runtime.parent({
    type: "bind",
    accountId: scope.expectedMemberId,
    workspaceId: scope.expectedWorkspaceId,
    serverOrigin: "https://workspace.example.test",
  });
  async function link(folder = root, id = projectId) {
    const { grantId } = await runtime.parent({ type: "folder", path: folder });
    return runtime.command("local.connectFolder", {
      ...scope,
      projectId: id,
      grantId,
      name: id === projectId ? "Local project" : "Another project",
      method: "existing",
      repository: "fixture/repo",
      projectPath: "",
      defaultBranch: "main",
    });
  }
  return { dir, root, runtime, link, setEnv };
}

test("LF-05 delivers coalesced Git and folder status without SQLite sidecars and stops on unlink", {
  timeout: 30000,
}, async (t) => {
  const { root, runtime, link } = await fixture(t);
  const get = () => runtime.command("local.getStatus", { projectId });
  const events = async (after, timeout = 2500) => {
    const wait = new AbortController();
    const timer = setTimeout(() => wait.abort(), timeout);
    try {
      return await runtime.command(
        "local.repo.events",
        { ...scope, after },
        { signal: wait.signal },
      );
    } finally {
      clearTimeout(timer);
    }
  };
  await assert.rejects(
    runtime.command("local.repo.events", {
      ...scope,
      expectedMemberId: "another",
      after: null,
    }),
    { code: "wrong_account" },
  );
  let { cursor } = await events(null);
  await link();
  let batch = await events(cursor);
  assert.deepEqual(batch.events, [
    { type: "local.repo.folderChanged", projectId },
  ]);
  cursor = batch.cursor;

  await rename(join(root, "Old.txt"), join(root, "New.txt"));
  await writeFile(
    join(root, "demo.notebook", "prior.txt"),
    "inside a custom file\n",
  );
  await writeFile(join(root, "demo.notebook", "index.md"), "# Updated\n");
  assert.deepEqual((await events(cursor, 300)).events, []);
  batch = await events(cursor);
  assert.deepEqual(
    batch.events.filter(({ type }) => type === "local.repo.statusChanged"),
    [{ type: "local.repo.statusChanged", projectId }],
  );
  cursor = batch.cursor;
  assert.deepEqual((await get()).changes, [
    { path: "demo.notebook/index.md", status: "modified" },
    { path: "New.txt", status: "renamed", originalPath: "Old.txt" },
    { path: "demo.notebook/prior.txt", status: "added" },
  ]);

  await writeFile(join(root, "cache.db-shm"), "");
  await writeFile(join(root, "cache.db-journal"), "");
  await writeFile(join(root, "cache.db-wal"), "");
  assert.deepEqual((await events(cursor, 1600)).events, []);

  await git(
    root,
    "update-index",
    "--assume-unchanged",
    "demo.notebook/index.md",
  );
  batch = await events(cursor);
  assert.deepEqual(batch.events, [
    { type: "local.repo.statusChanged", projectId },
  ]);
  cursor = batch.cursor;
  assert.ok(
    !(await get()).changes.some(
      ({ path }) => path === "demo.notebook/index.md",
    ),
  );
  await git(root, "switch", "-c", "issue/FLOW-001");
  batch = await events(cursor);
  assert.ok(
    batch.events.some(({ type }) => type === "local.repo.statusChanged"),
  );
  assert.equal((await get()).branch, "issue/FLOW-001");

  await writeFile(join(root, "pending.txt"), "Pending before unlink\n");
  await runtime.command("local.disconnectFolder", { projectId });
  const unlinked = await events(batch.cursor);
  assert.deepEqual(unlinked.events, [
    { type: "local.repo.folderChanged", projectId },
  ]);
  await writeFile(join(root, "pending.txt"), "Changed after unlink\n");
  assert.deepEqual((await events(unlinked.cursor, 1600)).events, []);
  await assert.rejects(get(), { code: "not_connected" });
});

async function until(read, check) {
  for (let i = 0; i < 160; i++) {
    const result = await read();
    if (check(result)) return result;
    await delay(25);
  }
  assert.fail("Expected project sync state did not arrive");
}

test("LF-08/14-7 registers one Codex project, records Claude's first local session, and runs despite a Codex project error", {
  timeout: 30000,
}, async (t) => {
  const { dir, root, runtime, link, setEnv } = await fixture(t);
  const harness = fileURLToPath(
    new URL("./fixtures/side-harness.mjs", import.meta.url),
  );
  const trace = join(dir, "trace.jsonl");
  const registered = join(dir, "projects.json");
  setEnv("WORK_SYSTEM_CODEX_PATH", harness);
  setEnv("WORK_SYSTEM_CLAUDE_PATH", harness);
  setEnv("WS_SIDE_TRACE", trace);
  setEnv("WS_SIDE_PROJECTS", registered);
  const inspect = await runtime.command("local.agent.inspect", {
    harness: "codex",
  });
  assert.equal(inspect.state, "ready");
  const status = async (id = projectId) =>
    (await runtime.command("local.agent.projectStatus", scope)).find(
      (value) => value.projectId === id,
    );
  const traceRows = async () =>
    (await readFile(trace, "utf8")).trim().split("\n").map(JSON.parse);

  await link();
  const linked = await until(status, (row) => row?.codex?.state === "synced");
  assert.equal(linked.claude, "created_on_first_run");
  await link();
  await runtime.command("local.agent.projectSync", { ...scope, projectId });
  assert.equal((await status()).codex.nativeId, linked.codex.nativeId);

  async function run(harness, id = projectId) {
    const start = await runtime.command("local.agent.start", {
      ...scope,
      projectId: id,
      harness,
      connectionId: runtime.agents.connection(harness),
      channelId: "project-channel",
      model: "fixture",
      prompt: "Confirm the local project",
    });
    const completed = await until(
      () => runtime.command("local.agent.read", { threadId: start.threadId }),
      (view) => view.runs.some((r) => r.id === start.runId && r.endedAt),
    );
    assert.equal(
      completed.runs.find((r) => r.id === start.runId).state,
      "completed",
    );
    return completed.thread;
  }
  assert.equal((await run("claude")).cwd, root);
  assert.equal((await status()).claude, "synced");
  assert.equal((await run("codex")).cwd, root);
  assert.equal(
    (await traceRows()).find((event) => event.method === "thread/start").params
      .projectId,
    linked.codex.nativeId,
  );
  assert.equal(JSON.parse(await readFile(registered, "utf8")).length, 1);
  assert.equal(
    (await traceRows()).filter(({ method }) => method === "project/create")
      .length,
    1,
  );

  const second = join(dir, "second");
  await git(dir, "clone", root, second);
  await git(
    second,
    "remote",
    "set-url",
    "origin",
    "https://github.com/fixture/repo.git",
  );
  setEnv("WS_SIDE_PROJECT_ERROR", "failed");
  await link(second);
  const failed = await until(status, (row) => row?.codex?.state === "failed");
  assert.equal(failed.claude, "created_on_first_run");
  assert.equal((await run("codex")).cwd, second);
  assert.equal(
    (await traceRows())
      .filter((event) => event.method === "thread/start")
      .at(-1).params.projectId,
    undefined,
  );
  assert.equal((await status()).codex.state, "failed");
  setEnv("WS_SIDE_PROJECT_ERROR", "unsupported");
  await runtime.command("local.agent.projectSync", { ...scope, projectId });
  assert.equal((await status()).codex.state, "folder_only");
  assert.equal(JSON.parse(await readFile(registered, "utf8")).length, 1);
});
