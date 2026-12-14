import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { applyDeviceChanges } from "../src/device-data-apply.ts";
import { deviceDataChanges } from "../src/device-data-changes.ts";
import { deviceApplyConflict } from "../src/device-data-conflicts.ts";
import { LocalError } from "../src/http.ts";
import { PrivateStore } from "../src/private-store.ts";
import { postId } from "../src/post-id.ts";

test("a member resolving an Agent edit cannot carry its run proof onto the new revision", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "device-conflict-"));
  const store = new PrivateStore(dir);
  t.after(async () => {
    store.db.close();
    await rm(dir, { recursive: true, force: true });
  });
  const member = randomUUID(),
    rdb = randomUUID();
  const scope = {
    expectedMemberId: member,
    expectedWorkspaceId: rdb,
    rdb,
    branch: "original",
  };
  const value = (text) => ({ type: "text", text });
  const id = { type: "int8", text: "1" };
  const edit = (tableName, relationOid) => ({
    rdbId: rdb,
    branch: "original",
    schemaName: "public",
    tableName,
    relationOid,
    structureReadAt: new Date().toISOString(),
    op: "update",
    originalRowId: randomUUID(),
    rowKey: {
      kind: "primary",
      columns: [{ name: "id", type: "int8" }],
      oldValues: [id],
      newValues: [id],
    },
    before: { id, name: value("A") },
    after: { name: value("Mine") },
  });
  const read = () =>
    deviceDataChanges(store, member, rdb, "local.data.getChanges", scope);
  const agent = {
    id: "test-agent",
    signal: new AbortController().signal,
    attest: async () => randomUUID() + "." + "s".repeat(43),
  };
  await deviceDataChanges(
    store,
    member,
    rdb,
    "local.data.record",
    {
      ...scope,
      requestId: postId(),
      baseHash: read().hash,
      changes: [edit("one", 111), edit("two", 112)],
    },
    agent,
  );
  const original = read().changes;
  const [row, other] = original;
  const requestId = postId();
  await applyDeviceChanges(
    store,
    member,
    rdb,
    {
      ...scope,
      requestId,
      baseHash: read().hash,
      targetIds: original.map((c) => c.targetId),
    },
    async (_, payload) => {
      assert.equal(Object.keys(payload.recordingProofs).length, 2);
      return {
        state: "conflicts",
        requestId,
        conflicts: [
          { id: row.id, reason: "original_changed" },
          { id: other.id, reason: "conflict" },
        ],
      };
    },
    () => true,
  );
  const inputs = {
    ...scope,
    changeId: row.id,
    version: row.version,
    requestId,
  };
  const send = async (name, body) => {
    assert.equal(name, "data.getApplyConflict");
    assert.deepEqual(body, {
      requestId,
      rdb,
      changeId: row.id,
      includeKeyConflict: true,
      dataChanges: original,
    });
    return {
      id: row.id,
      version: row.version,
      kind: "update_update",
      choices: ["keep_original", "keep_mine"],
      stamp: "b".repeat(64),
      columns: [
        {
          name: "name",
          recorded: value("A"),
          current: value("B"),
          mine: value("Mine"),
        },
      ],
    };
  };
  const view = await deviceApplyConflict(
    "local.data.getApplyConflict",
    store,
    member,
    rdb,
    inputs,
    send,
    () => true,
  );
  const resolve = (transmit, bound = () => true) =>
    deviceApplyConflict(
      "local.data.resolveApplyConflict",
      store,
      member,
      rdb,
      { ...inputs, stamp: view.stamp, choice: "keep_mine" },
      transmit,
      bound,
    );
  await assert.rejects(
    resolve(send, () => false),
    { code: "wrong_account" },
  );
  await assert.rejects(
    resolve(async () => {
      throw new Error("revoked");
    }),
    /revoked/,
  );
  assert.deepEqual(read().changes, original);
  const pendingId = postId();
  await assert.rejects(
    applyDeviceChanges(
      store,
      member,
      rdb,
      {
        ...scope,
        requestId: pendingId,
        baseHash: read().hash,
        targetIds: [row.targetId],
      },
      async () => {
        throw new Error("lost");
      },
      () => true,
    ),
    /lost/,
  );
  await assert.rejects(resolve(send), { code: "conflict" });
  await applyDeviceChanges(
    store,
    member,
    rdb,
    { ...scope, requestId: pendingId },
    async () => ({
      state: "conflicts",
      requestId: pendingId,
      conflicts: [{ id: row.id, reason: "original_changed" }],
    }),
    () => true,
  );
  const unsupported = new LocalError(
    "invalid_input",
    'Unrecognized key: "includeKeyConflict"',
    400,
  );
  for (const error of [
    new LocalError("forbidden", unsupported.message, 403),
    new LocalError("not_found", unsupported.message, 404),
    new LocalError(
      "invalid_input",
      'Unrecognized keys: "includeKeyConflict", "rdb"',
      400,
    ),
    new LocalError("internal_error", unsupported.message, 500),
  ]) {
    let calls = 0;
    await assert.rejects(
      resolve(async () => {
        calls++;
        throw error;
      }),
      error,
    );
    assert.equal(calls, 1);
  }
  const legacyInputs = [];
  const oldServer = async (name, body) => {
    legacyInputs.push(body);
    if (body.includeKeyConflict) throw unsupported;
    return send(name, { ...body, includeKeyConflict: true });
  };
  assert.deepEqual(
    await deviceApplyConflict(
      "local.data.getApplyConflict",
      store,
      member,
      rdb,
      inputs,
      oldServer,
      () => true,
    ),
    view,
  );
  assert.equal((await resolve(oldServer)).version, row.version + 1);
  const oldBody = { requestId, rdb, changeId: row.id, dataChanges: original };
  const newBody = { ...oldBody, includeKeyConflict: true };
  assert.deepEqual(legacyInputs, [newBody, oldBody, newBody, oldBody]);
  const changed = read().changes.find((c) => c.id === row.id);
  assert.deepEqual(
    [
      changed.recordedBy,
      changed.recordedAgent,
      changed.originalRowId,
      changed.before.name.text,
      changed.after.name.text,
    ],
    [member, null, row.originalRowId, "B", "Mine"],
  );
  assert.deepEqual(
    read().changes.find((c) => c.id === other.id),
    other,
  );
  const proof = store.db.prepare(
    "SELECT proof FROM data_recording_proofs WHERE change_id=?",
  );
  assert.equal(proof.get(row.id), undefined);
  assert.ok(proof.get(other.id));
  await assert.rejects(resolve(send), { code: "conflict" });
  const occupied = {
    id: other.id,
    version: other.version,
    kind: "key_occupied",
    choices: ["keep_original"],
    columns: [],
    stamp: "a".repeat(64),
  };
  const inspectKey = async (name, body) => {
    assert.equal(name, "data.getApplyConflict");
    assert.deepEqual(body, {
      requestId,
      rdb,
      changeId: other.id,
      includeKeyConflict: true,
      dataChanges: original,
    });
    return occupied;
  };
  const keyInput = { ...inputs, changeId: other.id, version: other.version };
  const command = (operation, args) =>
    deviceApplyConflict(
      operation,
      store,
      member,
      rdb,
      args,
      inspectKey,
      () => true,
    );
  assert.deepEqual(await command("local.data.getApplyConflict", keyInput), {
    ...occupied,
    requestId,
  });
  const choose = (choice) =>
    command("local.data.resolveApplyConflict", {
      ...keyInput,
      stamp: occupied.stamp,
      choice,
    });
  await assert.rejects(choose("keep_mine"), { code: "conflict" });
  assert.deepEqual(
    read().changes.find((change) => change.id === other.id),
    other,
  );
  assert.deepEqual(await choose("keep_original"), {
    id: other.id,
    version: other.version,
    removed: true,
  });
  assert.deepEqual(read().changes, [changed]);
});
