import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { Runtime } from "../src/runtime.ts";
import { postId } from "../src/post-id.ts";

test("device row additions persist atomically in the bound registration and can be retried", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "device-row-record-"));
  const previous = process.env.WORK_SYSTEM_LOCAL_DATA_DIR;
  process.env.WORK_SYSTEM_LOCAL_DATA_DIR = dir;
  const rdb = randomUUID(),
    branch = randomUUID(),
    owner = randomUUID(),
    other = randomUUID();
  const live = new Set();
  t.after(async () => {
    try {
      for (const r of live) r.close();
    } finally {
      if (previous === undefined) delete process.env.WORK_SYSTEM_LOCAL_DATA_DIR;
      else process.env.WORK_SYSTEM_LOCAL_DATA_DIR = previous;
      await rm(dir, { recursive: true, force: true });
    }
  });
  async function bind(id) {
    const r = new Runtime();
    live.add(r);
    await r.parent({
      type: "bind",
      serverOrigin: "https://fixture.invalid",
      workspaceId: rdb,
      accountId: id,
    });
    return r;
  }
  let device = await bind(owner);
  const scope = {
    rdb,
    branch,
    expectedMemberId: owner,
    expectedWorkspaceId: rdb,
  };
  const read = () => device.command("local.data.getChanges", scope);
  const initial = await read();
  const edit = {
    op: "insert",
    rdbId: rdb,
    branch,
    schemaName: "public",
    tableName: "notes",
    relationOid: 17000,
    structureReadAt: new Date().toISOString(),
    after: {
      note: { type: "text", text: "Hello" },
      id: { type: "int8", text: "9007199254740993" },
    },
    primaryKey: ["id"],
  };
  const request = {
    ...scope,
    requestId: postId(),
    baseHash: initial.hash,
    changes: [edit],
  };
  const write = (req) => device.command("local.data.record", req);
  assert.deepEqual(await write(request), { changeCount: 1 });
  assert.deepEqual(await write(request), { changeCount: 1 });
  await assert.rejects(
    write({ ...request, changes: [{ ...edit, tableName: "elsewhere" }] }),
    { code: "conflict" },
  );
  await assert.rejects(write({ ...request, requestId: postId() }), {
    code: "conflict",
  });
  const first = await read();
  assert.notEqual(first.hash, initial.hash);
  assert.deepEqual(first.changes[0].primaryKey, {
    id: { type: "int8", text: "9007199254740993" },
  });
  assert.equal(first.changes[0].recordedBy, owner);
  assert.equal(first.changes[0].version, 1);
  assert.equal(first.changes[0].rowKey, undefined);
  assert.deepEqual(first.changes[0].after, edit.after);
  device.close();
  live.delete(device);
  device = await bind(owner);
  assert.deepEqual(await read(), first);
  const keyless = {
    ...edit,
    tableName: "keyless",
    relationOid: 17001,
    primaryKey: [],
  };
  await assert.rejects(
    write({
      ...request,
      baseHash: first.hash,
      requestId: postId(),
      changes: [keyless, { ...keyless, primaryKey: ["missing"] }],
    }),
    { code: "invalid_input" },
  );
  assert.deepEqual(await read(), first);
  await write({
    ...request,
    baseHash: first.hash,
    requestId: postId(),
    changes: [keyless, keyless],
  });
  const all = (await read()).changes;
  assert.equal(all.length, 3);
  assert.notEqual(all[1].id, all[2].id);
  assert.equal(all[1].targetId, all[2].targetId);
  assert.equal(all[1].primaryKey, undefined);
  assert.deepEqual(await write(request), { changeCount: 1 });
  const second = await bind(other);
  await assert.rejects(second.command("local.data.getChanges", scope), {
    code: "wrong_account",
  });
  const empty = await second.command("local.data.getChanges", {
    ...scope,
    expectedMemberId: other,
  });
  assert.deepEqual(empty, initial);
  const confirmed = (view, changes) => ({
    ...scope,
    baseHash: view.hash,
    requestId: postId(),
    changes: changes.map(({ id, version }) => ({ id, version })),
  });
  const discard = (req) => device.command("local.data.discard", req);
  // Structure edits already stored in this registration share the same versioned contract.
  const structure = {
    op: "structure",
    id: postId(),
    version: 3,
    seq: 4,
    rdbId: rdb,
    targetKind: "table",
    targetId: all[0].targetId,
    recordedBy: owner,
    recordedAgent: null,
    recordedAt: new Date().toISOString(),
    schemaName: "public",
    tableName: "notes",
    name: "notes",
    before: {},
    after: { column: "new" },
  };
  device.agents.store.db
    .prepare("INSERT INTO working_data_changes(id,branch,data) VALUES(?,?,?)")
    .run(structure.id, branch, JSON.stringify(structure));
  const schemaEdit = {
    ...structure,
    op: "structure",
    targetKind: "schema",
    targetId: postId(),
    id: postId(),
    seq: 5,
    name: "public",
  };
  delete schemaEdit.tableName;
  device.agents.store.db
    .prepare("INSERT INTO working_data_changes(id,branch,data) VALUES(?,?,?)")
    .run(schemaEdit.id, branch, JSON.stringify(schemaEdit));
  const withSchema = await read();
  assert.deepEqual(await discard(confirmed(withSchema, [schemaEdit])), {
    changeCount: 4,
  });
  const full = await read();
  const table = full.changes.filter((c) => c.targetId === structure.targetId);
  assert.equal(table.length, 2);
  const tableRequest = confirmed(full, table);
  await assert.rejects(second.command("local.data.discard", tableRequest), {
    code: "wrong_account",
  });
  await assert.rejects(
    second.command("local.data.discard", {
      ...tableRequest,
      expectedMemberId: other,
    }),
    { code: "conflict" },
  );
  await assert.rejects(discard({ ...tableRequest, branch: "original" }), {
    code: "conflict",
  });
  await assert.rejects(
    discard({ ...tableRequest, changes: [{ id: structure.id, version: 2 }] }),
    { code: "conflict" },
  );
  assert.deepEqual(await read(), full);
  assert.deepEqual(await discard(tableRequest), { changeCount: 2 });
  const two = await read();
  assert.deepEqual(two.changes, all.slice(1));
  const row = confirmed(two, [two.changes[0]]);
  assert.deepEqual(await discard(row), { changeCount: 1 });
  device.close();
  live.delete(device);
  device = await bind(owner);
  assert.deepEqual(await discard(tableRequest), { changeCount: 2 });
  await assert.rejects(discard({ ...row, changes: tableRequest.changes }), {
    code: "conflict",
  });
  const last = await read();
  assert.deepEqual(last.changes, [two.changes[1]]);
  await assert.rejects(discard(confirmed(two, two.changes)), {
    code: "conflict",
  });
  assert.deepEqual(await discard(confirmed(last, last.changes)), {
    changeCount: 0,
  });
  assert.deepEqual(await read(), initial);
});
