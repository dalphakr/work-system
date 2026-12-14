import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { invalidInputMessage } from "@work-system/protocol/command";
import { deviceChangeSnapshot } from "../src/device-data-changes.ts";
import { uploadDataPull } from "../src/device-data-upload.ts";
import { LocalError } from "../src/http.ts";
import { PrivateStore } from "../src/private-store.ts";
import { recordRunChange } from "../src/run-data-record.ts";

test("an Agent's refused recording arguments read as invalid input with each path, before any server call", async () => {
  const rdb = randomUUID();
  const refused = (name, input) =>
    recordRunChange(
      undefined,
      { memberId: randomUUID(), workspaceId: rdb },
      { runId: randomUUID(), agentId: "Agent" },
      name,
      input,
      async () => assert.fail("The server is not asked."),
      async () => assert.fail("The server is not asked."),
      new AbortController().signal,
    );
  for (const [name, input, path] of [
    [
      "data_execute",
      { rdb, sql: "update public.people set name='A'", dryRun: true },
      "",
    ],
    ["row_insert", { rdb, schema: "public", values: {} }, "table"],
  ]) {
    await assert.rejects(refused(name, input), (error) => {
      assert.ok(error instanceof LocalError);
      assert.equal(error.code, "invalid_input");
      assert.equal(error.status, 400);
      assert.equal(error.message, invalidInputMessage);
      assert.ok(error.details.issues.some((issue) => issue.path === path));
      return true;
    });
  }
});

test("a refused Issue recording never falls back to Original, and old unbound proofs leave a selection editable", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "device-issue-proof-"));
  const store = new PrivateStore(dir);
  t.after(async () => {
    store.db.close();
    await rm(dir, { recursive: true, force: true });
  });
  const workspaceId = randomUUID(),
    memberId = randomUUID(),
    branch = randomUUID(),
    runId = randomUUID();
  const args = {
    rdb: workspaceId,
    schema: "public",
    table: "people",
    branch,
    values: { name: "New" },
  };
  const scope = {
    rdb: workspaceId,
    branch,
    expectedMemberId: memberId,
    expectedWorkspaceId: workspaceId,
  };
  const read = () => deviceChangeSnapshot(store.db, scope);
  const mac = "s".repeat(43),
    legacy = runId + "." + mac;
  const current = ["issue1", runId, branch, mac].join(".");
  let selectedProof = legacy,
    calls = 0;
  const record = () =>
    recordRunChange(
      store,
      { memberId, workspaceId },
      { runId, agentId: "Agent" },
      "row_insert",
      args,
      async (name, input) => {
        if (name === "projects.issue.get")
          return { threadId: branch, projectId: workspaceId, branch: null };
        assert.equal(name, "row.insert");
        assert.equal(input.branch, branch);
        return {
          changes: [
            {
              op: "insert",
              branch,
              rdbId: workspaceId,
              schemaName: "public",
              tableName: "people",
              relationOid: 123,
              structureReadAt: new Date().toISOString(),
              primaryKey: [],
              after: { name: { type: "text", text: "New" } },
            },
          ],
        };
      },
      async (name, input) => {
        calls++;
        assert.equal(name, "data.attestRecordedChange");
        assert.equal(input.branch, branch);
        if (!selectedProof) throw new Error("Access revoked");
        return { proof: selectedProof };
      },
      new AbortController().signal,
    );
  for (const invalid of [
    legacy,
    ["issue1", randomUUID(), branch, mac].join("."),
    ["issue1", runId, randomUUID(), mac].join("."),
    null,
  ]) {
    selectedProof = invalid;
    await assert.rejects(record());
    assert.equal(read().changes.length, 0);
  }
  assert.equal(calls, 4);
  const summaries = () =>
    store.db
      .prepare("SELECT row_count FROM run_row_log WHERE run_id=?")
      .all(runId)
      .map((r) => r.row_count);
  assert.deepEqual(summaries(), []);
  selectedProof = current;
  await record();
  assert.deepEqual(summaries(), [1]);
  const snapshot = read(),
    [change] = snapshot.changes;
  store.db
    .prepare("UPDATE data_recording_proofs SET proof=? WHERE change_id=?")
    .run(legacy, change.id);
  let sent = 0;
  await assert.rejects(
    uploadDataPull(
      store,
      memberId,
      workspaceId,
      {
        ...scope,
        baseHash: snapshot.hash,
        targetIds: [change.targetId],
        destination: "create_pull_request",
        draft: false,
        body: "Review",
      },
      async () => {
        sent++;
      },
      () => true,
    ),
    { code: "conflict" },
  );
  assert.equal(sent, 0);
  assert.equal(
    store.db.prepare("SELECT count(*) AS n FROM data_pull_uploads").get().n,
    0,
  );
  assert.deepEqual(read(), snapshot);

  store.db
    .prepare("UPDATE data_recording_proofs SET proof=? WHERE change_id=?")
    .run(current, change.id);
  const attempt = {
    ...scope,
    baseHash: snapshot.hash,
    targetIds: [change.targetId],
    destination: "create_pull_request",
    draft: false,
    body: "Review",
  };
  let firstBody;
  const upload = (send) =>
    uploadDataPull(store, memberId, workspaceId, attempt, send, () => true);
  await assert.rejects(
    upload(async (name, body) => {
      assert.equal(name, "pullRequest.createData");
      assert.deepEqual(body.pull_request.recordingProofs, {
        [change.id]: current,
      });
      firstBody = body;
      throw new Error("Response lost");
    }),
    /Response lost/,
  );
  store.db
    .prepare("DELETE FROM data_recording_proofs WHERE change_id=?")
    .run(change.id);
  await upload(async (name, body) => {
    assert.equal(name, "pullRequest.createData");
    assert.deepEqual(body, firstBody);
    return {
      id: body.id,
      type: "pr",
      dataUpload: {
        requestId: body.id,
        dataVersion: 1,
        accepted: [{ id: change.id, version: change.version }],
      },
    };
  });
  assert.equal(read().changes.length, 0);
  assert.equal(
    store.db
      .prepare("SELECT count(*) AS n FROM data_pull_recording_proofs")
      .get().n,
    0,
  );
});
