import assert from "node:assert/strict";
import test from "node:test";
import {
  dataChange,
  dataPullCommands,
  privateDataSelection,
  publishDataUpload,
} from "../src/data-pulls.ts";
import {
  deviceTargetSelectionGraph,
  expandTargetSelection,
  isTargetExcluded,
  toggleExcludedTargetSelection,
  toggleIncludedTargetSelection,
} from "../src/device-data.ts";
import { foldRowChange, orderRowChanges } from "../src/fold-row-change.ts";

const targetId = "019d0010-4120-7000-8000-000000000001";
const requestId = "019d0010-4121-7000-8000-000000000002";
const update = {
  id: requestId,
  version: 2,
  seq: 4,
  rdbId: "db",
  targetId,
  targetKind: "table",
  op: "update",
  recordedBy: "member",
  recordedAgent: null,
  recordedAt: "2026-11-27T11:41:00.000Z",
  schemaName: "public",
  tableName: "accounts",
  primaryKey: { org: "AC", id: "9007199254740993" },
  before: { stage: "open" },
  after: { stage: "done" },
};

test("Private selections keep values on the device and public uploads identify a version", () => {
  const privateInput = { dataTargets: [targetId] };
  assert.deepEqual(privateDataSelection.parse(privateInput), privateInput);
  assert.equal(
    privateDataSelection.safeParse({ ...privateInput, dataChanges: [update] })
      .success,
    false,
  );
  const input = { requestId, dataChanges: [update] };
  assert.deepEqual(publishDataUpload.parse(input), input);
  assert.equal(
    dataChange.safeParse({ ...update, after: { unrelated: "done" } }).success,
    false,
  );
  assert.equal(
    dataChange.safeParse({ ...update, primaryKey: {} }).success,
    false,
  );
  assert.equal(
    dataPullCommands.add.input.safeParse({ ...input, pullRequestId: "pr" })
      .success,
    true,
  );
  assert.equal(
    dataPullCommands.add.input.safeParse({
      ...input,
      pullRequestId: "pr",
      requestId: "retry",
    }).success,
    false,
  );
  assert.equal(
    dataPullCommands.apply.input.safeParse({ pullRequestId: "pr", requestId })
      .success,
    false,
  );
});

test("an inaccessible database contributes one opaque row, regardless of the number of targets", () => {
  const summary = { dataVersion: 3, databases: [{ access: "restricted" }] };
  assert.deepEqual(dataPullCommands.get.output.parse(summary), summary);
  for (const fields of [
    { rdbId: "db" },
    { targets: [] },
    { displayName: "secret" },
    { state: "pending" },
  ])
    assert.equal(
      dataPullCommands.get.output.safeParse({
        dataVersion: 3,
        databases: [{ access: "restricted", ...fields }],
      }).success,
      false,
    );
  assert.equal(
    dataPullCommands.get.output.safeParse({
      ...summary,
      databases: [...summary.databases, ...summary.databases],
    }).success,
    false,
  );
});

test("a files merge can leave data pending; a completed merge cannot", () => {
  const database = {
    access: "visible",
    rdbId: "one",
    displayName: "RDB",
    state: "applied",
    applyId: requestId,
    targets: [],
  };
  const outstanding = {
    ...database,
    rdbId: "two",
    state: "failed",
    applyId: null,
  };
  const partial = {
    state: "files_merged",
    dataVersion: 4,
    databases: [database, outstanding],
  };
  const result = dataPullCommands.apply.output;
  assert.deepEqual(result.parse(partial), partial);
  assert.equal(
    result.safeParse({ ...partial, state: "merged" }).success,
    false,
  );
  assert.equal(
    result.safeParse({ ...partial, state: "merged", databases: [database] })
      .success,
    true,
  );
});

test("foldRowChange advances seq for delete and key moves after intermediate child edits", () => {
  const cell = (type, text) => ({ type, text });
  const key = (id, nextId = id) => ({
    kind: "primary",
    columns: [{ name: "id", type: "int8" }],
    oldValues: [cell("int8", id)],
    ...(nextId !== undefined && { newValues: [cell("int8", nextId)] }),
  });
  const base = {
    id: requestId,
    version: 1,
    rdbId: "db",
    targetId,
    targetKind: "table",
    recordedBy: "member",
    recordedAgent: null,
    recordedAt: "2026-12-06T00:00:00.000Z",
    schemaName: "public",
    tableName: "accounts",
    relationOid: 100,
    originalRowId: "019d0010-4122-7000-8000-000000000003",
  };
  const editName = {
    ...base,
    seq: 1,
    op: "update",
    rowKey: key("1", "1"),
    before: { id: cell("int8", "1"), name: cell("text", "Acme") },
    after: { name: cell("text", "Acme Corp") },
  };
  const delParent = {
    ...base,
    id: "019d0010-4123-7000-8000-000000000004",
    seq: 3,
    op: "delete",
    rowKey: {
      kind: "primary",
      columns: [{ name: "id", type: "int8" }],
      oldValues: [cell("int8", "1")],
    },
    before: { id: cell("int8", "1"), name: cell("text", "Acme Corp") },
  };
  const foldedDelete = foldRowChange(editName, delParent);
  assert.equal(foldedDelete?.op, "delete");
  assert.equal(foldedDelete?.seq, 3);

  const rekeyParent = {
    ...base,
    id: "019d0010-4124-7000-8000-000000000005",
    seq: 4,
    op: "update",
    rowKey: key("1", "99"),
    before: { id: cell("int8", "1"), name: cell("text", "Acme Corp") },
    after: { id: cell("int8", "99") },
  };
  const foldedRekey = foldRowChange(editName, rekeyParent);
  assert.equal(foldedRekey?.op, "update");
  assert.equal(foldedRekey?.seq, 4);

  // If the first update moved a key and the second only edited a non-key column,
  // keep first.seq so intermediate child rows referencing the new key still follow it.
  const firstRekey = {
    ...base,
    seq: 1,
    op: "update",
    rowKey: key("1", "99"),
    before: { id: cell("int8", "1"), name: cell("text", "Acme") },
    after: { id: cell("int8", "99") },
  };
  const secondName = {
    ...base,
    id: "019d0010-4125-7000-8000-000000000006",
    seq: 3,
    op: "update",
    rowKey: key("99", "99"),
    before: { id: cell("int8", "99"), name: cell("text", "Acme") },
    after: { name: cell("text", "Acme Corp") },
  };
  const foldedAfterRekey = foldRowChange(firstRekey, secondName);
  assert.equal(foldedAfterRekey?.seq, 1);

  // Vacated key reuse on the same table is still ordered before the later insert.
  const delAfterRekey = foldRowChange(firstRekey, {
    ...delParent,
    seq: 3,
    rowKey: {
      kind: "primary",
      columns: [{ name: "id", type: "int8" }],
      oldValues: [cell("int8", "99")],
    },
    before: { id: cell("int8", "99"), name: cell("text", "Acme") },
  });
  const reuseKey = {
    ...base,
    id: "019d0010-4126-7000-8000-000000000007",
    originalRowId: undefined,
    seq: 2,
    op: "insert",
    rowKey: {
      kind: "primary",
      columns: [{ name: "id", type: "int8" }],
      newValues: [cell("int8", "1")],
    },
    after: { id: cell("int8", "1"), name: cell("text", "Reused") },
  };
  const ordered = orderRowChanges([delAfterRekey, reuseKey]);
  assert.deepEqual(
    ordered.map((c) => c.op),
    ["delete", "insert"],
  );
});

test("cascadeGroups survive folding and bundle cause/child target selection", () => {
  const cell = (type, text) => ({ type, text });
  const key = (id, nextId = id) => ({
    kind: "primary",
    columns: [{ name: "id", type: "int8" }],
    oldValues: [cell("int8", id)],
    ...(nextId !== undefined && { newValues: [cell("int8", nextId)] }),
  });
  const parentTarget = "019d0010-4200-7000-8000-000000000001";
  const childTarget = "019d0010-4200-7000-8000-000000000002";
  const grandTarget = "019d0010-4200-7000-8000-000000000003";
  const otherTarget = "019d0010-4200-7000-8000-000000000004";
  const g1 = "019d0010-4201-7000-8000-000000000001";
  const g2 = "019d0010-4201-7000-8000-000000000002";
  const base = {
    version: 1,
    rdbId: "db",
    targetKind: "table",
    recordedBy: "member",
    recordedAgent: null,
    recordedAt: "2026-12-06T00:00:00.000Z",
    schemaName: "public",
  };

  // Folding a user edit on a child row BEFORE a cascaded update preserves cascadeGroups and advances seq.
  const childUserEdit = {
    ...base,
    id: "019d0010-4202-7000-8000-000000000001",
    seq: 1,
    targetId: childTarget,
    tableName: "orders",
    relationOid: 200,
    originalRowId: "019d0010-4203-7000-8000-000000000001",
    op: "update",
    rowKey: key("10", "10"),
    before: {
      id: cell("int8", "10"),
      account_id: cell("int8", "1"),
      label: cell("text", "Old"),
    },
    after: { label: cell("text", "New") },
  };
  const childCascaded = {
    ...childUserEdit,
    id: "019d0010-4202-7000-8000-000000000002",
    seq: 3,
    cascadeGroups: [g1],
    before: {
      id: cell("int8", "10"),
      account_id: cell("int8", "1"),
      label: cell("text", "New"),
    },
    after: { account_id: cell("int8", "2") },
  };
  const foldedChild = foldRowChange(childUserEdit, childCascaded);
  assert.equal(foldedChild?.seq, 3);
  assert.deepEqual(foldedChild?.cascadeGroups, [g1]);

  // Folding a subsequent non-key user edit AFTER a cascaded SET NULL keeps first.seq (before parent delete).
  const setNullChild = {
    ...childUserEdit,
    seq: 1,
    cascadeGroups: [g1],
    before: {
      id: cell("int8", "10"),
      account_id: cell("int8", "1"),
      label: cell("text", "Old"),
    },
    after: { account_id: cell("int8", null) },
  };
  const followUpEdit = {
    ...childUserEdit,
    id: "019d0010-4202-7000-8000-000000000003",
    seq: 4,
    before: {
      id: cell("int8", "10"),
      account_id: cell("int8", null),
      label: cell("text", "Old"),
    },
    after: { label: cell("text", "Edited after null") },
  };
  const keptBeforeParent = foldRowChange(setNullChild, followUpEdit);
  assert.equal(keptBeforeParent?.seq, 1);
  assert.deepEqual(keptBeforeParent?.cascadeGroups, [g1]);

  // Transitive target bundling across g1 (parent<->child) and g2 (child<->grand).
  const changes = [
    {
      ...base,
      id: "019d0010-4202-7000-8000-000000000010",
      seq: 1,
      targetId: parentTarget,
      tableName: "accounts",
      relationOid: 100,
      originalRowId: "019d0010-4203-7000-8000-000000000010",
      op: "delete",
      rowKey: {
        kind: "primary",
        columns: [{ name: "id", type: "int8" }],
        oldValues: [cell("int8", "1")],
      },
      before: { id: cell("int8", "1") },
      cascadeGroups: [g1],
    },
    {
      ...foldedChild,
      cascadeGroups: [g1, g2],
    },
    {
      ...base,
      id: "019d0010-4202-7000-8000-000000000011",
      seq: 4,
      targetId: grandTarget,
      tableName: "items",
      relationOid: 300,
      originalRowId: "019d0010-4203-7000-8000-000000000011",
      op: "delete",
      rowKey: {
        kind: "primary",
        columns: [{ name: "id", type: "int8" }],
        oldValues: [cell("int8", "100")],
      },
      before: { id: cell("int8", "100") },
      cascadeGroups: [g2],
    },
    {
      ...base,
      id: "019d0010-4202-7000-8000-000000000012",
      seq: 5,
      targetId: otherTarget,
      tableName: "notes",
      relationOid: 400,
      originalRowId: "019d0010-4203-7000-8000-000000000012",
      op: "delete",
      rowKey: {
        kind: "primary",
        columns: [{ name: "id", type: "int8" }],
        oldValues: [cell("int8", "1")],
      },
      before: { id: cell("int8", "1") },
    },
  ];
  assert.deepEqual(
    [...expandTargetSelection(changes, [parentTarget])].sort(),
    [parentTarget, childTarget, grandTarget].sort(),
  );
  const graph = deviceTargetSelectionGraph(changes);
  const excluded = toggleExcludedTargetSelection([], graph, grandTarget, false);
  assert.deepEqual(
    [...excluded].sort(),
    [parentTarget, childTarget, grandTarget].sort(),
  );
  assert.equal(isTargetExcluded(parentTarget, [grandTarget], graph), true);
  assert.equal(isTargetExcluded(otherTarget, [grandTarget], graph), false);
  const included = toggleIncludedTargetSelection([], graph, childTarget, true);
  assert.deepEqual(
    [...included].sort(),
    [parentTarget, childTarget, grandTarget].sort(),
  );
  assert.deepEqual(
    toggleIncludedTargetSelection(included, graph, parentTarget, false),
    [],
  );
});
