import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { postId } from "../src/post-id.ts";
import { Runtime } from "../src/runtime.ts";

async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), "registration work "));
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
const key = {
  origin: "https://fixture.invalid",
  workspaceId: "space",
  memberId: "member",
};
function stage(rt, rdbId, branch) {
  const id = postId();
  rt.agents.store.db
    .prepare("INSERT INTO working_data_changes(id,branch,data) VALUES(?,?,?)")
    .run(
      id,
      branch,
      JSON.stringify({
        id,
        rdbId,
        recordedAt: "2026-01-01T00:00:00Z",
        op: "insert",
        after: { note: "fixture" },
      }),
    );
}
test("parent counts one owner registration and checks again under the writer lease before removing it", async (t) => {
  const f = await fixture(t),
    maintenance = f.runtime();
  const a = await f.bind(key),
    sameMember = { ...key, workspaceId: "space-b" },
    b = await f.bind(sameMember);
  const otherMember = { ...key, memberId: "second" },
    c = await f.bind(otherMember);
  const otherOrigin = { ...key, origin: "https://second.invalid" },
    d = await f.bind(otherOrigin);
  for (const r of [b, c, d]) stage(r, "b", "original");
  const root = postId();
  a.agents.store.enqueue({
    id: root,
    channelId: "c",
    kind: "thread",
    body: "private",
  });
  a.agents.store.enqueue({
    id: postId(),
    channelId: "c",
    parentThreadId: root,
    kind: "prompt",
    body: "reply",
  });
  const store = a.agents.store;
  const delayedRoot = postId();
  const delayed = store.newRun(
    { id: delayedRoot, channelId: "c", harness: "codex" },
    "delayed",
  );
  for (const change of store
    .pending()
    .filter((c) => c.parentThreadId === delayedRoot))
    store.acknowledge(change.id, change.revision);
  assert.equal(store.delivery.managed(delayed.answerId), true);
  const original = join(f.dir, "actual checkout");
  await mkdir(original);
  await writeFile(join(original, "note"), "keep");
  await mkdir(join(a.projects.dir, "projects"));
  await writeFile(
    a.projects.mappingFile("fixture"),
    JSON.stringify({ root: original }),
  );
  stage(a, "one", "original");
  stage(a, "one", "ISS-1");
  stage(a, "two", "original");
  const count = (k = key) =>
    maintenance.parent({ type: "countLocalWork", key: k });
  const remove = (counts) =>
    maintenance.parent({
      type: "removeIfUnchanged",
      key,
      expectedCounts: counts,
    });
  const initial = await count();
  assert.deepEqual(initial, { agentThreads: 2, dataChanges: 3 });
  assert.equal(
    (await a.command("local.data.listBranches", {})).branches.length,
    3,
  );
  await assert.rejects(maintenance.command("removeIfUnchanged", { key }), {
    code: "not_found",
  });
  await assert.rejects(remove(initial), { code: "storage_busy" });
  stage(a, "two", "ISS-2");
  a.close();
  const writer = new DatabaseSync(join(a.projects.dir, "private.sqlite"));
  writer.exec("BEGIN IMMEDIATE");
  try {
    await assert.rejects(remove(initial));
  } finally {
    writer.exec("ROLLBACK");
    writer.close();
  }
  const latest = { agentThreads: 2, dataChanges: 4 };
  assert.deepEqual(await remove(initial), { removed: false, counts: latest });
  assert.deepEqual(await count(), latest);
  assert.deepEqual(await remove(latest), { removed: true });
  assert.deepEqual(await count(), { agentThreads: 0, dataChanges: 0 });
  for (const k of [sameMember, otherMember, otherOrigin])
    assert.deepEqual(await count(k), { agentThreads: 0, dataChanges: 1 });
  assert.equal(await readFile(join(original, "note"), "utf8"), "keep");
});
test("legacy ownership needs unique native evidence, preserves the original cwd and fails closed on an unreadable store", async (t) => {
  const f = await fixture(t),
    maint = f.runtime();
  const old = await f.bind({ ...key, workspaceId: undefined });
  const dir = old.projects.dir;
  stage(old, "old", "original");
  old.close();
  const read = (key, legacyUnique = false) =>
    maint.parent({ type: "countLocalWork", key, legacyUnique });
  await assert.rejects(read(key), { code: "ambiguous_registration" });
  assert.deepEqual(await read(key, true), { agentThreads: 0, dataChanges: 1 });
  const owned = await f.bind(key);
  assert.equal(owned.projects.dir, dir);
  assert.deepEqual(await read({ ...key, workspaceId: "unrelated" }), {
    agentThreads: 0,
    dataChanges: 0,
  });
  await assert.rejects(f.bind({ ...key, workspaceId: undefined }), {
    code: "workspace_required",
  });
  owned.close();
  const db = new DatabaseSync(join(dir, "private.sqlite"));
  db.exec("DROP TABLE outbox");
  db.close();
  await assert.rejects(
    maint.parent({
      type: "removeIfUnchanged",
      key,
      expectedCounts: { agentThreads: 0, dataChanges: 1 },
    }),
  );
  const verify = new DatabaseSync(join(dir, "private.sqlite"), {
    readOnly: true,
  });
  assert.equal(
    verify.prepare("SELECT count(*) AS n FROM working_data_changes").get().n,
    1,
  );
  verify.close();
});
