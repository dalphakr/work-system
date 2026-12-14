import assert from "node:assert/strict";
import { canonicalJson } from "@work-system/protocol/canonical-json";
import { createHash, randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { deviceDataChanges } from "../src/device-data-changes.ts";
import { postId } from "../src/post-id.ts";
import { Runtime } from "../src/runtime.ts";

test("Move checks both confirmed branches before a durable, registration-bound transfer", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "data-move-"));
  const previous = process.env.WORK_SYSTEM_LOCAL_DATA_DIR;
  process.env.WORK_SYSTEM_LOCAL_DATA_DIR = dir;
  const member = randomUUID(),
    workspace = randomUUID(),
    issue = randomUUID(),
    another = randomUUID();
  const source = {
    expectedMemberId: member,
    expectedWorkspaceId: workspace,
    branch: "original",
    rdb: workspace,
  };
  const target = { ...source, branch: issue };
  let rt,
    corruptAttestation = false;
  let count = 0,
    check = () => ({ rowCount: 1 });
  async function bind(accountId = member) {
    await rt?.shutdown();
    rt = new Runtime();
    await rt.parent({
      type: "bind",
      serverOrigin: "https://fixture.invalid",
      sessionCookie: "fixture=account",
      workspaceId: workspace,
      accountId,
    });
    rt.sync.post = async (name, body) => {
      if (name === "dataBranch.checkMove") {
        count++;
        return check(body);
      }
      if (name === "data.attestMovedRecordings") {
        const planHash = createHash("sha256")
          .update(canonicalJson(body))
          .digest("hex");
        const recordingProofs = Object.fromEntries(
          body.recordings.map(({ change, proof }) => {
            const branch = [body.source, body.destination].find((side) =>
              side.finalOrder.some((c) => c.id === change.id),
            ).branch;
            return [
              change.id,
              [
                "move1",
                proof.startsWith("move1.")
                  ? proof.split(".")[1]
                  : proof.split(".")[0],
                body.requestId,
                branch,
                planHash,
                "m".repeat(43),
              ].join("."),
            ];
          }),
        );
        return {
          requestId: body.requestId,
          planHash: corruptAttestation ? "a".repeat(64) : planHash,
          recordingProofs,
        };
      }
      throw new Error("Offline");
    };
  }
  t.after(async () => {
    await rt?.shutdown();
    if (previous === undefined) delete process.env.WORK_SYSTEM_LOCAL_DATA_DIR;
    else process.env.WORK_SYSTEM_LOCAL_DATA_DIR = previous;
    await rm(dir, { recursive: true, force: true });
  });
  await bind();
  const run = (name, body) => rt.command("local.data." + name, body);
  const read = (scope) => run("getChanges", scope);
  const cell = (text) => ({ type: "text", text });
  async function record(
    scope,
    name,
    rowId,
    agent,
    extra = {},
    relationOid = 123,
  ) {
    const id = { type: "int8", text: "1" };
    const change = {
      op: "update",
      rdbId: scope.rdb,
      branch: scope.branch,
      schemaName: "public",
      tableName: "people",
      relationOid,
      structureReadAt: new Date().toISOString(),
      originalRowId: rowId,
      rowKey: {
        kind: "primary",
        columns: [{ name: "id", type: "int8" }],
        oldValues: [id],
        newValues: [id],
      },
      before: {
        id,
        name: cell("Initial"),
        ...Object.fromEntries(
          Object.keys(extra).map((k) => [k, cell("Before")]),
        ),
      },
      after: { name: cell(name), ...extra },
    };
    const args = {
      ...scope,
      requestId: postId(),
      baseHash: (await read(scope)).hash,
      changes: [change],
    };
    if (!agent) return run("record", args);
    return deviceDataChanges(
      rt.agents.store,
      member,
      workspace,
      "local.data.record",
      args,
      {
        id: agent,
        signal: new AbortController().signal,
        attest: async () => randomUUID() + "." + "s".repeat(43),
      },
    );
  }
  async function confirmation(from, to, select = () => true) {
    const left = await read(from);
    return {
      ...from,
      requestId: postId(),
      baseHash: left.hash,
      destinationBranch: to.branch,
      destinationHash: (await read(to)).hash,
      changes: left.changes
        .filter(select)
        .map(({ id, version }) => ({ id, version })),
    };
  }
  const keyA = randomUUID(),
    keyB = randomUUID(),
    a = "Agent A",
    b = "Agent B";
  await record(source, "A", keyA, a, { note: cell("Destination only") });
  const first = (await read(source)).changes[0];
  const req = await confirmation(source, target);
  check = () => {
    throw new Error("Offline");
  };
  await assert.rejects(run("move", req), /Offline/);
  assert.deepEqual((await read(source)).changes, [first]);
  assert.equal((await read(target)).changes.length, 0);
  check = () => ({ rowCount: 10000 });
  await run("move", req);
  await record(source, "B", keyB, b);
  const second = (await read(source)).changes[0];
  assert.equal(first.seq, second.seq);
  const signedRequest = await confirmation(source, target);
  corruptAttestation = true;
  await assert.rejects(run("move", signedRequest), /attest this exact move/);
  corruptAttestation = false;
  await bind();
  assert.deepEqual((await read(source)).changes, [second]);
  assert.deepEqual((await read(target)).changes, [first]);
  const proof = rt.agents.store.db.prepare(
    "SELECT proof FROM data_recording_proofs WHERE change_id=?",
  );
  assert.ok(proof.get(first.id));
  assert.ok(proof.get(second.id));
  // Move the second Agent's exact row to an empty Issue. The replacement proof retains the recording run.
  const alternate = { ...target, branch: another };
  const agentMove = await confirmation(source, alternate);
  await run("move", agentMove);
  assert.deepEqual((await read(alternate)).changes, [second]);

  // The two seq values already fit. Changing just the Agent's target still requires attestation.
  await record(source, "Spacer", randomUUID());
  await record(source, "Keep target", randomUUID(), b);
  const signedSource = await read(source);
  const retained = signedSource.changes[1];
  assert.equal(retained.seq, first.seq + 1);
  const signedOnly = await confirmation(
    source,
    target,
    (c) => c.id === retained.id,
  );
  const sourceProof = rt.agents.store.db
    .prepare("SELECT proof FROM data_recording_proofs WHERE change_id=?")
    .get(retained.id).proof;
  corruptAttestation = true;
  await assert.rejects(run("move", signedOnly), /attest this exact move/);
  corruptAttestation = false;
  assert.deepEqual(await read(source), signedSource);
  assert.deepEqual((await read(target)).changes, [first]);
  assert.equal(
    rt.agents.store.db
      .prepare("SELECT proof FROM data_recording_proofs WHERE change_id=?")
      .get(retained.id).proof,
    sourceProof,
  );
  await run("discard", {
    ...source,
    requestId: postId(),
    baseHash: signedSource.hash,
    changes: signedSource.changes.map(({ id, version }) => ({ id, version })),
  });
  const userRow = randomUUID();
  await record(source, "Local member change", userRow);
  const otherScope = { ...target, rdb: randomUUID() };
  await record(otherScope, "Only a count", randomUUID());
  const secondRequest = await confirmation(source, target);
  let observed;
  check = async (body) => {
    observed = body;
    await record(target, "Concurrent edit", randomUUID());
    return { rowCount: 3 };
  };
  await assert.rejects(run("move", secondRequest), { code: "conflict" });
  assert.equal(observed.otherRdbRows, 1);
  assert.deepEqual(
    observed.local_changes.map((c) => c.recordedAgent),
    [a, null],
  );
  assert.equal((await read(source)).changes.length, 1);
  assert.equal((await read(target)).changes.length, 2);

  const current = await confirmation(source, target);
  check = () => ({ rowCount: 10001 });
  await assert.rejects(run("move", current), { code: "too_many_changes" });
  check = async () => {
    await record(otherScope, "Different RDB edit during check", randomUUID());
    return { rowCount: 4 };
  };
  await assert.rejects(run("move", current), { code: "conflict" });
  assert.equal((await read(source)).hash, current.baseHash);
  const otherBefore = await read(otherScope);
  check = () => ({ rowCount: 4 });
  await run("move", current);
  await bind();
  const calls = count;
  assert.deepEqual(await run("move", current), { changeCount: 0 });
  assert.equal(count, calls);
  assert.deepEqual(await read(otherScope), otherBefore);
  assert.deepEqual((await read(alternate)).changes, [second]);
  // An independent observation of the same lifetime wins over the destination value.
  await record(source, "Moving side wins", keyA);
  const overlap = await confirmation(source, target);
  const preMerge = [await read(source), await read(target)];
  // Force a write failure after removing the old records, before saving the merged version.
  rt.agents.store.db.exec(
    "CREATE TEMP TRIGGER fail_move BEFORE INSERT ON working_data_changes BEGIN SELECT RAISE(ABORT,'fixture write failure'); END",
  );
  await assert.rejects(run("move", overlap), /fixture write failure/);
  assert.deepEqual([await read(source), await read(target)], preMerge);
  rt.agents.store.db.exec("DROP TRIGGER fail_move");
  await run("move", overlap);
  const merged = (await read(target)).changes.filter(
    (c) => c.originalRowId === keyA,
  );
  assert.equal(merged.length, 1);
  assert.equal(merged[0].after.name.text, "Moving side wins");
  assert.equal(merged[0].after.note.text, "Destination only");
  assert.equal(merged[0].before.note.text, "Before");
  assert.equal(merged[0].recordedAgent, null);
  assert.ok(merged[0].version > first.version);
  assert.equal(
    rt.agents.store.db
      .prepare("SELECT proof FROM data_recording_proofs WHERE change_id=?")
      .get(first.id),
    undefined,
  );
  const last = await confirmation(target, { ...target, branch: another });
  await assert.rejects(
    run("upload", {
      ...target,
      baseHash: last.baseHash,
      targetIds: [merged[0].targetId],
      destination: "create_pull_request",
      body: "Prepared",
      draft: false,
    }),
  );
  const before = await read(target);
  await bind();
  await assert.rejects(run("move", last), { code: "conflict" });
  assert.deepEqual(await read(target), before);
  assert.deepEqual((await read(alternate)).changes, [second]);
  await record(source, "Sent for apply", randomUUID());
  const applying = await read(source);
  await assert.rejects(
    run("apply", {
      ...source,
      baseHash: applying.hash,
      requestId: postId(),
      targetIds: [applying.changes[0].targetId],
    }),
  );
  const duringApply = await confirmation(source, target);
  await bind();
  assert.equal((await read(source)).pendingApplies.length, 1);
  await assert.rejects(run("move", duringApply), { code: "conflict" });
  assert.deepEqual((await read(source)).changes, applying.changes);
  const legacy = { ...target, branch: randomUUID() },
    fresh = { ...target, branch: randomUUID() };
  await record(legacy, "First", randomUUID());
  await record(legacy, "Second", randomUUID());
  await record(legacy, "Recreated table", randomUUID(), undefined, {}, 124);
  const fragmented = (await read(legacy)).changes;
  // An older device snapshot can contain multiple target IDs for one physical table.
  rt.agents.store.db
    .prepare(
      "UPDATE working_data_changes SET data=json_set(data,'$.targetId',?) WHERE id=?",
    )
    .run(postId(), fragmented[1].id);
  await run("move", await confirmation(legacy, fresh));
  await bind();
  const freshRows = (await read(fresh)).changes;
  assert.equal(freshRows.length, 3);
  assert.deepEqual(
    freshRows.map((c) => c.targetId),
    [fragmented[0].targetId, fragmented[0].targetId, fragmented[2].targetId],
  );
  assert.notEqual(freshRows[0].targetId, freshRows[2].targetId);
  await bind(randomUUID());
  await assert.rejects(run("move", current), { code: "wrong_account" });
});
