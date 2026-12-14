import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { deviceChangeSnapshot } from "../src/device-data-changes.ts";
import { PrivateStore } from "../src/private-store.ts";
import { recordingTools, recordRunChange } from "../src/run-data-record.ts";

async function harness(t) {
  const dir = await mkdtemp(join(tmpdir(), "agent-structure-tools-"));
  const store = new PrivateStore(dir);
  t.after(async () => {
    store.db.close();
    await rm(dir, { recursive: true, force: true });
  });
  return {
    store,
    workspaceId: randomUUID(),
    memberId: randomUUID(),
    branch: randomUUID(),
    runId: randomUUID(),
  };
}
function schemaChange(workspaceId, branch, name) {
  return {
    op: "structure",
    targetKind: "schema",
    rdbId: workspaceId,
    branch,
    schemaName: name,
    name,
    structureReadAt: "2026-12-07T10:00:00.000Z",
    before: null,
    after: { name },
  };
}

// 08 DA-04, MCP tools: structure commands are recording tools.
test("structure tools are offered without server-only inputs", () => {
  for (const name of [
    "schema_create",
    "schema_rename",
    "schema_drop",
    "table_rename",
    "table_drop",
    "table_alter",
    "index_create",
    "index_drop",
    "comment_set",
    "dataHistory_revert",
  ]) {
    const tool = recordingTools.find((item) => item.name === name);
    assert.ok(tool, name);
    for (const field of [
      "local_changes",
      "recordingRunId",
      "includeTargetId",
      "includeTableIndexes",
    ])
      assert.equal(tool.inputSchema.properties[field], undefined, field);
  }
  const alter = recordingTools.find((item) => item.name === "table_alter");
  for (const field of [
    "addColumn",
    "column",
    "newName",
    "alterColumn",
    "dropColumn",
    "retainValues",
  ])
    assert.ok(alter.inputSchema.properties[field], field);
});

test("an Agent's schema_create attests the change with the server's proof", async (t) => {
  const { store, workspaceId, memberId, branch, runId } = await harness(t);
  const proof = `table1.${"a".repeat(43)}`;
  const attested = [];
  const recorded = await recordRunChange(
    store,
    { memberId, workspaceId },
    { runId, agentId: "Agent" },
    "schema_create",
    { rdb: workspaceId, branch, schema: "agent_area" },
    async (name, input) => {
      if (name === "projects.issue.get")
        return { threadId: branch, projectId: workspaceId, branch: null };
      assert.equal(name, "schema.create");
      assert.equal(input.recordingRunId, runId);
      assert.equal(input.includeTargetId, undefined);
      return {
        changes: [schemaChange(workspaceId, branch, "agent_area")],
        calculationProofs: [proof],
      };
    },
    async (name, input) => {
      assert.equal(name, "data.attestRecordedChange");
      attested.push(input.calculationProof);
      return { proof: ["issue1", runId, branch, "s".repeat(43)].join(".") };
    },
    new AbortController().signal,
  );
  assert.equal(recorded.changeCount, 1);
  assert.deepEqual(attested, [proof]);
});

test("a structure change without the server's proof is not recorded", async (t) => {
  const { store, workspaceId, memberId, branch, runId } = await harness(t);
  await assert.rejects(
    recordRunChange(
      store,
      { memberId, workspaceId },
      { runId, agentId: "Agent" },
      "schema_rename",
      { rdb: workspaceId, branch, schema: "a", newName: "b" },
      async (name, input) => {
        assert.equal(name, "schema.rename");
        assert.equal(input.includeTargetId, true);
        return { changes: [schemaChange(workspaceId, branch, "a")] };
      },
      async () => assert.fail("nothing to attest"),
      new AbortController().signal,
    ),
    { code: "unavailable", status: 503 },
  );
  const snapshot = deviceChangeSnapshot(store.db, {
    rdb: workspaceId,
    branch,
    expectedMemberId: memberId,
    expectedWorkspaceId: workspaceId,
  });
  assert.deepEqual(snapshot.changes, []);
});

test("dataHistory_revert names the History entry and returns its conflicts", async (t) => {
  const { store, workspaceId, memberId, branch, runId } = await harness(t);
  const entry = randomUUID(),
    conflict = randomUUID();
  const result = await recordRunChange(
    store,
    { memberId, workspaceId },
    { runId, agentId: "Agent" },
    "dataHistory_revert",
    { rdb: workspaceId, branch, id: entry },
    async (name, input) => {
      assert.equal(name, "dataHistory.revert");
      assert.deepEqual(input, {
        id: entry,
        branch,
        local_changes: [],
        includeColumnDrops: true,
        includeRetainedTypeChanges: true,
        includeTableDrops: true,
        includeTableIndexes: true,
        recordingRunId: runId,
      });
      return { changes: [], conflicts: [conflict], calculationProofs: [] };
    },
    async () => assert.fail("nothing to attest"),
    new AbortController().signal,
  );
  assert.deepEqual(result, { changeCount: 0, conflicts: [conflict] });
});

test("a History revert logs the affected rows for each table", async (t) => {
  const { store, workspaceId, memberId, branch, runId } = await harness(t);
  const restored = ["customers", "orders", "orders"].map(
    (tableName, index) => ({
      op: "insert",
      branch,
      rdbId: workspaceId,
      schemaName: "public",
      tableName,
      relationOid: tableName === "customers" ? 101 : 102,
      structureReadAt: "2026-12-07T10:00:00.000Z",
      primaryKey: [],
      after: { name: { type: "text", text: String(index) } },
    }),
  );
  const result = await recordRunChange(
    store,
    { memberId, workspaceId },
    { runId, agentId: "Agent" },
    "dataHistory_revert",
    { rdb: workspaceId, branch, id: randomUUID() },
    async (name) => {
      if (name === "projects.issue.get")
        return { threadId: branch, projectId: workspaceId, branch: null };
      assert.equal(name, "dataHistory.revert");
      return {
        changes: restored,
        conflicts: [],
        calculationProofs: [null, null, null],
      };
    },
    async () => ({
      proof: ["issue1", runId, branch, "s".repeat(43)].join("."),
    }),
    new AbortController().signal,
  );
  assert.equal(result.changeCount, 3);
  const rows = store.db
    .prepare(
      "SELECT table_name, row_count FROM run_row_log WHERE run_id=? ORDER BY table_name",
    )
    .all(runId);
  assert.deepEqual(
    rows.map((row) => [row.table_name, row.row_count]),
    [
      ["customers", 1],
      ["orders", 2],
    ],
  );
});
