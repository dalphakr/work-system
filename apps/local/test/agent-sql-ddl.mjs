import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { deviceChangeSnapshot } from "../src/device-data-changes.ts";
import { postId } from "../src/post-id.ts";
import { PrivateStore } from "../src/private-store.ts";
import { recordRunChange } from "../src/run-data-record.ts";

// 08 DA-04: an Agent's data_execute batch with DDL records each structure
// change with the server's proof of that change, views included.
test("an Agent's data_execute DDL attests each structure change with its own proof", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "agent-sql-ddl-"));
  const store = new PrivateStore(dir);
  t.after(async () => {
    store.db.close();
    await rm(dir, { recursive: true, force: true });
  });
  const workspaceId = randomUUID(),
    memberId = randomUUID(),
    branch = randomUUID(),
    runId = randomUUID();
  const readAt = "2026-12-07T10:00:00.000Z";
  const preview = { id: postId(), version: 1, targetId: postId() };
  const changes = [
    {
      op: "structure",
      targetKind: "schema",
      rdbId: workspaceId,
      branch,
      schemaName: "s1",
      name: "s1",
      structureReadAt: readAt,
      before: null,
      after: { name: "s1" },
    },
    {
      op: "structure",
      targetKind: "table",
      rdbId: workspaceId,
      branch,
      schemaName: "s1",
      tableName: "notes",
      name: "notes",
      structureReadAt: readAt,
      before: null,
      after: {
        name: "notes",
        description: "",
        columns: [
          {
            name: "id",
            type: "integer",
            defaultValue: "",
            nullable: false,
            primaryKey: true,
            unique: false,
          },
        ],
        createdSchema: preview,
      },
    },
    {
      op: "structure",
      targetKind: "table",
      rdbId: workspaceId,
      branch,
      schemaName: "s1",
      tableName: "note_ids",
      name: "note_ids",
      structureReadAt: readAt,
      before: null,
      after: {
        kind: "view",
        schema: "s1",
        name: "note_ids",
        query: " SELECT notes.id\n   FROM s1.notes;",
        options: [],
        description: null,
        columns: [{ name: "id", type: "integer", description: null }],
      },
    },
  ];
  const proofs = ["a", "b", "c"].map((c) => "table1." + c.repeat(43));
  const attested = new Map();
  const recorded = await recordRunChange(
    store,
    { memberId, workspaceId },
    { runId, agentId: "Agent" },
    "data_execute",
    { rdb: workspaceId, branch, sql: "create schema s1; ..." },
    async (name, input) => {
      if (name === "projects.issue.get")
        return { threadId: branch, projectId: workspaceId, branch: null };
      assert.equal(name, "data.execute");
      assert.equal(input.recordingRunId, runId);
      return {
        columns: [],
        rows: [],
        truncated: false,
        elapsed_ms: 1,
        changes,
        calculationProofs: proofs,
      };
    },
    async (name, input) => {
      assert.equal(name, "data.attestRecordedChange");
      attested.set(input.change.name, input.calculationProof);
      return { proof: ["issue1", runId, branch, "s".repeat(43)].join(".") };
    },
    new AbortController().signal,
  );
  assert.equal(recorded.changeCount, 3);
  assert.deepEqual(Object.fromEntries(attested), {
    s1: proofs[0],
    notes: proofs[1],
    note_ids: proofs[2],
  });
  const snapshot = deviceChangeSnapshot(store.db, {
    rdb: workspaceId,
    branch,
    expectedMemberId: memberId,
    expectedWorkspaceId: workspaceId,
  });
  const [schema, table, view] = snapshot.changes;
  // The device names the batch's schema by its own change.
  assert.equal(table.after.createdSchema.id, schema.id);
  assert.equal(view.after.kind, "view");
});
