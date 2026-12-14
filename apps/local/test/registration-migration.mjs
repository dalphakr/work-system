import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { postId } from "../src/post-id.ts";
import { connectionRoot } from "../src/registration-work.ts";
import { Runtime } from "../src/runtime.ts";

async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), "registration-migration-"));
  const before = process.env.WORK_SYSTEM_LOCAL_DATA_DIR;
  process.env.WORK_SYSTEM_LOCAL_DATA_DIR = join(dir, "device");
  const instances = [];
  t.after(async () => {
    for (const runtime of instances) runtime.close();
    if (before === undefined) delete process.env.WORK_SYSTEM_LOCAL_DATA_DIR;
    else process.env.WORK_SYSTEM_LOCAL_DATA_DIR = before;
    await rm(dir, { force: true, recursive: true });
  });
  function runtime() {
    const r = new Runtime();
    instances.push(r);
    return r;
  }
  return {
    dir,
    runtime,
    bind: async (key, workspaceId = key.workspaceId, legacyUnique = false) => {
      const r = runtime();
      await r.parent({
        type: "bind",
        serverOrigin: key.origin,
        accountId: key.memberId,
        workspaceId,
        legacyUnique,
      });
      return r;
    },
  };
}

function stageDataChange(rt, rdbId, branch) {
  const id = postId();
  rt.agents.store.db
    .prepare("INSERT INTO working_data_changes(id,branch,data) VALUES(?,?,?)")
    .run(
      id,
      branch,
      JSON.stringify({
        id,
        rdbId,
        recordedAt: "2026-12-06T00:00:00Z",
        op: "insert",
        after: { note: "keep-across-move" },
      }),
    );
}

test("prepare + finalize migrates folders, agent conversations, RDB changes, and connection identity while keeping other accounts isolated", async (t) => {
  const f = await fixture(t);
  const maint = f.runtime();
  const originA = "http://192.168.0.10:3000";
  const originB = "https://work.example.com";
  const keyA = { origin: originA, workspaceId: "ws-1", memberId: "mem-1" };
  const otherAccount = {
    origin: originA,
    workspaceId: "ws-1",
    memberId: "mem-2",
  };
  const keyB = { origin: originB, workspaceId: "ws-1", memberId: "mem-1" };

  const a = await f.bind(keyA);
  const b = await f.bind(otherAccount);
  const originalDir = a.projects.dir;
  const originalConnectionId = a.agents.connection("codex");

  // Populate project folder mapping, local agent conversation, and RDB working changes.
  const rawProjectFolder = join(f.dir, "linked-repo");
  await mkdir(rawProjectFolder);
  execFileSync("git", ["init", "-q"], { cwd: rawProjectFolder });
  const projectFolder = await realpath(rawProjectFolder);
  await writeFile(join(projectFolder, "README.md"), "linked");
  await mkdir(join(a.projects.dir, "projects"), { recursive: true });
  await writeFile(
    a.projects.mappingFile("proj-1"),
    JSON.stringify({
      projectId: "proj-1",
      root: projectFolder,
      repository: "acme/repo",
      projectPath: "",
      defaultBranch: "main",
    }),
  );
  const threadId = postId();
  a.agents.store.enqueue({
    id: threadId,
    channelId: "ch-1",
    kind: "thread",
    body: "agent conversation",
  });
  stageDataChange(a, "rdb-1", "ISS-42");
  stageDataChange(b, "rdb-other", "original");

  // Cannot migrate while runtime holds the writer lease.
  await assert.rejects(
    maint.parent({
      type: "prepareRegistrationMigration",
      oldKey: keyA,
      newOrigin: originB,
      migrationId: "mig-1",
    }),
    { code: "storage_busy" },
  );

  a.close();
  b.close();

  const prepared = await maint.parent({
    type: "prepareRegistrationMigration",
    oldKey: keyA,
    newOrigin: originB,
    migrationId: "mig-1",
  });
  assert.deepEqual(prepared, { status: "staged", hasSource: true });

  // Original data stays completely intact until finalize.
  assert.deepEqual(await maint.parent({ type: "countLocalWork", key: keyA }), {
    agentThreads: 1,
    dataChanges: 1,
  });

  // Finalize commits target and removes old directory; calling twice is idempotent.
  assert.deepEqual(
    await maint.parent({
      type: "finalizeRegistrationMigration",
      oldKey: keyA,
      newOrigin: originB,
      migrationId: "mig-1",
    }),
    { finalized: true },
  );
  assert.deepEqual(
    await maint.parent({
      type: "finalizeRegistrationMigration",
      oldKey: keyA,
      newOrigin: originB,
      migrationId: "mig-1",
    }),
    { finalized: true },
  );

  assert.deepEqual(await maint.parent({ type: "countLocalWork", key: keyA }), {
    agentThreads: 0,
    dataChanges: 0,
  });
  assert.deepEqual(await maint.parent({ type: "countLocalWork", key: keyB }), {
    agentThreads: 1,
    dataChanges: 1,
  });
  // Other account on originA is untouched.
  assert.deepEqual(
    await maint.parent({ type: "countLocalWork", key: otherAccount }),
    { agentThreads: 0, dataChanges: 1 },
  );

  // Rebinding at originB keeps project link, RDB branch, outbox thread, and harness connectionId.
  const moved = await f.bind(keyB);
  assert.notEqual(moved.projects.dir, originalDir);
  assert.equal(connectionRoot(moved.projects.dir), originalDir);
  assert.equal(moved.agents.connection("codex"), originalConnectionId);
  assert.equal((await moved.projects.resolve("proj-1")).root, projectFolder);
  assert.equal(
    (await moved.command("local.data.listBranches", {})).branches.length,
    1,
  );
  assert.equal(moved.agents.store.pending().length, 1);
  assert.equal(
    await readFile(join(projectFolder, "README.md"), "utf8"),
    "linked",
  );
});

test("abort rolls back pending staged copy without touching original or unrelated target", async (t) => {
  const f = await fixture(t);
  const maint = f.runtime();
  const originA = "http://192.168.0.10:3000";
  const originB = "https://work.example.com";
  const keyA = { origin: originA, workspaceId: "ws-1", memberId: "mem-1" };
  const keyB = { origin: originB, workspaceId: "ws-1", memberId: "mem-1" };

  const a = await f.bind(keyA);
  stageDataChange(a, "rdb-1", "original");
  a.close();

  await maint.parent({
    type: "prepareRegistrationMigration",
    oldKey: keyA,
    newOrigin: originB,
    migrationId: "mig-abort",
  });
  await maint.parent({
    type: "abortRegistrationMigration",
    oldKey: keyA,
    newOrigin: originB,
    migrationId: "mig-abort",
  });

  // Original still has its data; target was rolled back cleanly.
  assert.deepEqual(await maint.parent({ type: "countLocalWork", key: keyA }), {
    agentThreads: 0,
    dataChanges: 1,
  });
  assert.deepEqual(await maint.parent({ type: "countLocalWork", key: keyB }), {
    agentThreads: 0,
    dataChanges: 0,
  });

  // A subsequent retry succeeds cleanly.
  const retry = await maint.parent({
    type: "prepareRegistrationMigration",
    oldKey: keyA,
    newOrigin: originB,
    migrationId: "mig-retry",
  });
  assert.deepEqual(retry, { status: "staged", hasSource: true });
  await maint.parent({
    type: "finalizeRegistrationMigration",
    oldKey: keyA,
    newOrigin: originB,
    migrationId: "mig-retry",
  });
  assert.deepEqual(await maint.parent({ type: "countLocalWork", key: keyB }), {
    agentThreads: 0,
    dataChanges: 1,
  });
});

test("ambiguous legacy store is preserved rather than moved, while uniquely owned legacy store migrates", async (t) => {
  const f = await fixture(t);
  const maint = f.runtime();
  const originA = "http://192.168.0.20:3000";
  const originB = "https://moved.example.com";
  const keyA = { origin: originA, workspaceId: "ws-1", memberId: "mem-1" };
  const keyB = { origin: originB, workspaceId: "ws-1", memberId: "mem-1" };

  const legacy = await f.bind({ ...keyA, workspaceId: undefined });
  stageDataChange(legacy, "rdb-legacy", "original");
  legacy.close();

  // Without unique native evidence, do not guess ownership; preserve legacy store.
  const ambiguous = await maint.parent({
    type: "prepareRegistrationMigration",
    oldKey: keyA,
    newOrigin: originB,
    legacyUnique: false,
    migrationId: "mig-ambig",
  });
  assert.deepEqual(ambiguous, {
    status: "ambiguous_preserved",
    hasSource: false,
  });
  assert.deepEqual(
    await maint.parent({
      type: "countLocalWork",
      key: keyA,
      legacyUnique: true,
    }),
    { agentThreads: 0, dataChanges: 1 },
  );

  // Once ownership is confirmed, migration moves it to originB cleanly.
  const confirmed = await maint.parent({
    type: "prepareRegistrationMigration",
    oldKey: keyA,
    newOrigin: originB,
    legacyUnique: true,
    migrationId: "mig-owned",
  });
  assert.deepEqual(confirmed, { status: "staged", hasSource: true });
  await maint.parent({
    type: "finalizeRegistrationMigration",
    oldKey: keyA,
    newOrigin: originB,
    legacyUnique: true,
    migrationId: "mig-owned",
  });
  assert.deepEqual(await maint.parent({ type: "countLocalWork", key: keyB }), {
    agentThreads: 0,
    dataChanges: 1,
  });
});

test("prepare rejects overwriting an existing target store", async (t) => {
  const f = await fixture(t);
  const maint = f.runtime();
  const keyA = {
    origin: "http://192.168.0.30:3000",
    workspaceId: "ws-1",
    memberId: "mem-1",
  };
  const keyB = {
    origin: "https://existing.example.com",
    workspaceId: "ws-1",
    memberId: "mem-1",
  };

  const a = await f.bind(keyA);
  stageDataChange(a, "rdb-a", "original");
  a.close();
  const b = await f.bind(keyB);
  stageDataChange(b, "rdb-b", "original");
  b.close();

  await assert.rejects(
    maint.parent({
      type: "prepareRegistrationMigration",
      oldKey: keyA,
      newOrigin: keyB.origin,
      migrationId: "mig-conflict",
    }),
    { code: "target_exists" },
  );
  // Both stores remain untouched.
  assert.deepEqual(await maint.parent({ type: "countLocalWork", key: keyA }), {
    agentThreads: 0,
    dataChanges: 1,
  });
  assert.deepEqual(await maint.parent({ type: "countLocalWork", key: keyB }), {
    agentThreads: 0,
    dataChanges: 1,
  });
});
