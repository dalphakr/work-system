import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { listen } from "../src/http.ts";
import { postId } from "../src/post-id.ts";
import { Runtime } from "../src/runtime.ts";

test("a device records a calculated new table, survives restart, and selectively uploads only the chosen target and version", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "device-new-table-"));
  const previous = process.env.WORK_SYSTEM_LOCAL_DATA_DIR;
  process.env.WORK_SYSTEM_LOCAL_DATA_DIR = dir;
  const rdb = randomUUID(),
    branch = randomUUID(),
    owner = randomUUID(),
    other = randomUUID();
  const calls = [];
  const createReceipts = new Map();
  const addReceipts = new Map();
  let dropNextCreate = true;
  let dropNextAdd = false;
  let onAddStart;
  let nextDataVersion = 1;

  const server = createServer(async (req, res) => {
    res.setHeader("Content-Type", "application/json");
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks).toString());
    const name = req.url?.replace(/^\/api\/commands\//, "") ?? "";
    calls.push({ name, body });
    if (name === "pullRequest.createData") {
      let receipt = createReceipts.get(body.id);
      if (!receipt) {
        receipt = {
          requestId: body.id,
          dataVersion: 1,
          accepted: body.pull_request.data_changes.map(({ id, version }) => ({
            id,
            version,
          })),
        };
        createReceipts.set(body.id, { body, receipt });
      } else {
        assert.deepEqual(body, receipt.body);
        receipt = receipt.receipt;
      }
      if (dropNextCreate) {
        dropNextCreate = false;
        res.destroy();
        return;
      }
      res.end(JSON.stringify({ id: body.id, type: "pr", dataUpload: receipt }));
      return;
    }
    if (name === "pullRequest.addDataChanges") {
      if (onAddStart) {
        const hook = onAddStart;
        onAddStart = undefined;
        await hook(body);
      }
      let saved = addReceipts.get(body.requestId);
      if (!saved) {
        nextDataVersion++;
        saved = {
          body,
          receipt: {
            requestId: body.requestId,
            dataVersion: nextDataVersion,
            accepted: body.dataChanges.map(({ id, version }) => ({
              id,
              version,
            })),
          },
        };
        addReceipts.set(body.requestId, saved);
      } else {
        assert.deepEqual(body, saved.body);
      }
      if (dropNextAdd) {
        dropNextAdd = false;
        res.destroy();
        return;
      }
      res.end(JSON.stringify(saved.receipt));
      return;
    }
    if (name === "pullRequest.getDataUploadReceipts") {
      const receipts = body.requestIds
        .map((id) => addReceipts.get(id)?.receipt)
        .filter(Boolean);
      res.end(JSON.stringify({ receipts }));
      return;
    }
    res.writeHead(404);
    res.end(
      JSON.stringify({ error: { code: "not_found", message: "Not found" } }),
    );
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const origin = "http://127.0.0.1:" + server.address().port;

  let device = new Runtime();
  const bind = async (accountId = owner) => {
    await device.shutdown();
    device = new Runtime();
    await device.parent({
      type: "bind",
      serverOrigin: origin,
      workspaceId: rdb,
      accountId,
      sessionCookie: "test=fixture",
    });
  };
  t.after(async () => {
    try {
      await device.shutdown();
    } finally {
      server.close();
      if (previous === undefined) delete process.env.WORK_SYSTEM_LOCAL_DATA_DIR;
      else process.env.WORK_SYSTEM_LOCAL_DATA_DIR = previous;
      await rm(dir, { recursive: true, force: true });
    }
  });

  const scopeFor = (memberId, targetBranch = branch) => ({
    rdb,
    branch: targetBranch,
    expectedMemberId: memberId,
    expectedWorkspaceId: rdb,
  });
  const scope = scopeFor(owner);
  const read = (memberId = owner, targetBranch = branch) =>
    device.command("local.data.getChanges", scopeFor(memberId, targetBranch));

  const rowEdit = (targetBranch, name) => ({
    op: "insert",
    rdbId: rdb,
    branch: targetBranch,
    schemaName: "public",
    tableName: "people",
    relationOid: 17001,
    structureReadAt: "2026-12-03T01:00:00.000Z",
    after: {
      id: { type: "int8", text: "10" },
      name: { type: "text", text: name },
    },
    primaryKey: ["id"],
  });

  const tableProposal = (tableName, extra = {}) => ({
    op: "structure",
    targetKind: "table",
    rdbId: rdb,
    branch,
    schemaName: "public",
    tableName,
    name: tableName,
    structureReadAt: "2026-12-03T01:23:45.678Z",
    before: null,
    after: {
      name: tableName,
      description: "New customer table",
      columns: [
        {
          name: "id",
          type: "bigint",
          defaultValue: "generated by default as identity",
          nullable: false,
          primaryKey: true,
          unique: false,
        },
        {
          name: "joined",
          type: "timestamp with time zone",
          defaultValue: "now()",
          nullable: true,
          primaryKey: false,
          unique: false,
          references: {
            schema: "public",
            table: "people",
            column: "id",
            onDelete: "SET NULL",
          },
        },
      ],
    },
    ...extra,
  });

  // Record a private change on B's registration first.
  await bind(other);
  const bInitial = await read(other);
  await device.command("local.data.record", {
    ...scopeFor(other),
    requestId: postId(),
    baseHash: bInitial.hash,
    changes: [rowEdit(branch, "B private")],
  });
  const privateB = await read(other);

  // Switch to A: record an original-branch edit and an Issue row edit.
  await bind(owner);
  const origInitial = await read(owner, "original");
  await device.command("local.data.record", {
    ...scopeFor(owner, "original"),
    requestId: postId(),
    baseHash: origInitial.hash,
    changes: [rowEdit("original", "Original stays")],
  });
  const originalA = await read(owner, "original");

  const issueInitial = await read();
  await device.command("local.data.record", {
    ...scope,
    requestId: postId(),
    baseHash: issueInitial.hash,
    changes: [rowEdit(branch, "A row stays")],
  });
  const prior = await read();
  assert.equal(prior.changes.length, 1);

  // Reject invalid table structure proposals without mutating the store.
  const proposed = tableProposal("proposed_customers");
  for (const invalid of [
    { ...proposed, before: {} },
    { ...proposed, name: "other_name" },
    { ...proposed, after: { ...proposed.after, name: "other_name" } },
    { ...proposed, schemaName: "work_system" },
    { ...proposed, schemaName: "work_system_internal" },
    { ...proposed, schemaName: "pg_temp" },
    { ...proposed, schemaName: "information_schema" },
    {
      ...proposed,
      after: {
        ...proposed.after,
        columns: [proposed.after.columns[0], proposed.after.columns[0]],
      },
    },
    { ...proposed, branch: "original" },
  ]) {
    await assert.rejects(
      device.command("local.data.record", {
        ...scope,
        requestId: postId(),
        baseHash: prior.hash,
        changes: [invalid],
      }),
    );
  }
  assert.deepEqual(await read(), prior);

  // Reject recording a duplicate new table in the same batch atomically.
  await assert.rejects(
    device.command("local.data.record", {
      ...scope,
      requestId: postId(),
      baseHash: prior.hash,
      changes: [proposed, proposed],
    }),
    { code: "invalid_input" },
  );
  assert.deepEqual(await read(), prior);

  // Record the valid calculated new table and confirm idempotent replay.
  const recordReq = {
    ...scope,
    requestId: postId(),
    baseHash: prior.hash,
    changes: [proposed],
  };
  const saved = await device.command("local.data.record", recordReq);
  assert.deepEqual(saved, { changeCount: 2 });
  assert.deepEqual(await device.command("local.data.record", recordReq), saved);
  await assert.rejects(
    device.command("local.data.record", {
      ...recordReq,
      changes: [tableProposal("different_table")],
    }),
    { code: "conflict" },
  );

  const afterRecord = await read();
  const created = afterRecord.changes.find((c) => c.op === "structure");
  assert.ok(created);
  const { branch: _stripped, ...expectedFields } = proposed;
  const {
    id,
    targetId,
    version,
    seq,
    recordedBy,
    recordedAt,
    recordedAgent,
    ...definition
  } = created;
  assert.deepEqual(definition, expectedFields);
  assert.equal(recordedBy, owner);
  assert.equal(recordedAgent, null);
  assert.equal(version, 1);
  assert.ok(Date.parse(recordedAt) > 0);
  assert.ok(seq > prior.changes[0].seq);
  assert.notEqual(targetId, prior.changes[0].targetId);

  // Reject recording a duplicate new table with the same schema and name.
  await assert.rejects(
    device.command("local.data.record", {
      ...scope,
      requestId: postId(),
      baseHash: afterRecord.hash,
      changes: [proposed],
    }),
    { code: "invalid_input" },
  );

  // Restart runtime and verify exact snapshot persistence from SQLite.
  await bind(owner);
  assert.deepEqual(await read(), afterRecord);

  // Selectively upload only the new table target (first reply lost, retry succeeds).
  const uploadReq = {
    ...scope,
    baseHash: afterRecord.hash,
    targetIds: [targetId],
    destination: "create_pull_request",
    body: "New customer table",
    draft: false,
  };
  await assert.rejects(device.command("local.data.upload", uploadReq));
  assert.deepEqual(await read(), afterRecord);
  const receipt = await device.command("local.data.upload", uploadReq);
  assert.deepEqual(receipt.accepted, [{ id, version: 1 }]);
  assert.equal(receipt.dataVersion, 1);
  // Third call returns cached receipt without hitting server again.
  const callsBeforeCached = calls.length;
  assert.deepEqual(await device.command("local.data.upload", uploadReq), receipt);
  assert.equal(calls.length, callsBeforeCached);

  // Verify exact server payload on both initial and retried createData calls.
  const createCalls = calls.filter((c) => c.name === "pullRequest.createData");
  assert.equal(createCalls.length, 2);
  assert.deepEqual(createCalls[0].body, createCalls[1].body);
  assert.deepEqual(createCalls[0].body.pull_request.data_changes, [created]);
  assert.equal("branch" in createCalls[0].body.pull_request.data_changes[0], false);

  // A's unrelated row edit, A's original branch, and B's registration are preserved.
  assert.deepEqual(await read(), prior);
  assert.deepEqual(await read(owner, "original"), originalA);
  await bind(other);
  assert.deepEqual(await read(other), privateB);

  // Switch back to A: verify version-guarded ACK on add_to_pull_request.
  await bind(owner);
  const orders = tableProposal("proposed_orders");
  await device.command("local.data.record", {
    ...scope,
    requestId: postId(),
    baseHash: prior.hash,
    changes: [orders],
  });
  const withOrders = await read();
  const orderChange = withOrders.changes.find((c) => c.op === "structure");
  assert.ok(orderChange);

  // Bump version in SQLite while add_to_pull_request is in flight: ACK for v1 must NOT clear v2.
  onAddStart = async () => {
    device.agents.store.db
      .prepare(
        "UPDATE working_data_changes SET data=json_set(data,'$.version',2) WHERE id=? AND branch=? AND rdb_id=?",
      )
      .run(orderChange.id, branch, rdb);
  };
  const addV1 = await device.command("local.data.upload", {
    ...scope,
    baseHash: withOrders.hash,
    targetIds: [orderChange.targetId],
    destination: "add_to_pull_request",
    pullRequestId: receipt.requestId,
    expectedDataVersion: 1,
  });
  assert.deepEqual(addV1.accepted, [{ id: orderChange.id, version: 1 }]);
  const afterStaleAck = await read();
  const surviving = afterStaleAck.changes.find((c) => c.id === orderChange.id);
  assert.ok(surviving);
  assert.equal(surviving.version, 2);

  // Uploading the current v2 clears only v2 and leaves A's row edit intact.
  const addV2 = await device.command("local.data.upload", {
    ...scope,
    baseHash: afterStaleAck.hash,
    targetIds: [orderChange.targetId],
    destination: "add_to_pull_request",
    pullRequestId: receipt.requestId,
    expectedDataVersion: 2,
  });
  assert.deepEqual(addV2.accepted, [{ id: orderChange.id, version: 2 }]);
  assert.deepEqual(await read(), prior);

  // Lost reply on add_to_pull_request followed by a new local edit recovers via getDataUploadReceipts.
  const invoices = tableProposal("proposed_invoices");
  await device.command("local.data.record", {
    ...scope,
    requestId: postId(),
    baseHash: prior.hash,
    changes: [invoices],
  });
  const withInvoices = await read();
  const invoiceChange = withInvoices.changes.find((c) => c.op === "structure");
  assert.ok(invoiceChange);
  dropNextAdd = true;
  await assert.rejects(
    device.command("local.data.upload", {
      ...scope,
      baseHash: withInvoices.hash,
      targetIds: [invoiceChange.targetId],
      destination: "add_to_pull_request",
      pullRequestId: receipt.requestId,
      expectedDataVersion: 3,
    }),
  );
  // Record another unrelated table so baseHash changes before retrying upload.
  const shipments = tableProposal("proposed_shipments");
  await device.command("local.data.record", {
    ...scope,
    requestId: postId(),
    baseHash: withInvoices.hash,
    changes: [shipments],
  });
  const withShipments = await read();
  const shipmentChange = withShipments.changes.find(
    (c) => c.op === "structure" && c.tableName === "proposed_shipments",
  );
  assert.ok(shipmentChange);
  const recovered = await device.command("local.data.upload", {
    ...scope,
    baseHash: withShipments.hash,
    targetIds: [invoiceChange.targetId],
    destination: "add_to_pull_request",
    pullRequestId: receipt.requestId,
    expectedDataVersion: 3,
  });
  assert.deepEqual(recovered.accepted, [{ id: invoiceChange.id, version: 1 }]);
  const afterRecovery = await read();
  assert.deepEqual(
    afterRecovery.changes.map((c) => c.id),
    [prior.changes[0].id, shipmentChange.id],
  );
  // Discard the extra proposed_shipments table so the rest of the test starts from prior.
  assert.deepEqual(
    await device.command("local.data.discard", {
      ...scope,
      requestId: postId(),
      baseHash: afterRecovery.hash,
      changes: [{ id: shipmentChange.id, version: shipmentChange.version }],
    }),
    { changeCount: 1 },
  );
  assert.deepEqual(await read(), prior);

  // Unsupported stored structure changes must be rejected before calling the server.
  const unsupported = {
    ...created,
    id: postId(),
    targetId: postId(),
    seq: 99,
    before: {},
  };
  device.agents.store.db
    .prepare("INSERT INTO working_data_changes(id,branch,data) VALUES(?,?,?)")
    .run(unsupported.id, branch, JSON.stringify(unsupported));
  const withUnsupported = await read();
  const callsBeforeReject = calls.length;
  await assert.rejects(
    device.command("local.data.upload", {
      ...scope,
      baseHash: withUnsupported.hash,
      targetIds: [unsupported.targetId],
      destination: "create_pull_request",
      body: "Unsupported",
      draft: false,
    }),
    { code: "invalid_input" },
  );
  assert.equal(calls.length, callsBeforeReject);
  // Discard still cleans up the stored structure change.
  assert.deepEqual(
    await device.command("local.data.discard", {
      ...scope,
      requestId: postId(),
      baseHash: withUnsupported.hash,
      changes: [{ id: unsupported.id, version: unsupported.version }],
    }),
    { changeCount: 1 },
  );
  assert.deepEqual(await read(), prior);
});

test("local.data.record HTTP wire accepts official row and new-table payloads while preserving legacy SQLite entries", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "device-new-table-wire-"));
  const previous = process.env.WORK_SYSTEM_LOCAL_DATA_DIR;
  process.env.WORK_SYSTEM_LOCAL_DATA_DIR = dir;
  const rdb = randomUUID();
  const branch = randomUUID();
  const member = randomUUID();
  const webOrigin = "https://work.example.test";
  const device = new Runtime();
  await device.parent({
    type: "bind",
    serverOrigin: webOrigin,
    workspaceId: rdb,
    accountId: member,
    sessionCookie: "test=fixture",
  });
  const local = await listen(webOrigin, (name, body) =>
    device.command(name, body),
  );
  t.after(async () => {
    try {
      await new Promise((resolve) => local.server.close(resolve));
      await device.shutdown();
    } finally {
      if (previous === undefined) delete process.env.WORK_SYSTEM_LOCAL_DATA_DIR;
      else process.env.WORK_SYSTEM_LOCAL_DATA_DIR = previous;
      await rm(dir, { recursive: true, force: true });
    }
  });

  const post = async (name, body) => {
    const res = await fetch(`${local.discovery.baseUrl}/api/commands/${name}`, {
      method: "POST",
      headers: {
        Origin: webOrigin,
        Authorization: `Bearer ${local.discovery.token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(body),
    });
    return { status: res.status, body: await res.json() };
  };

  // Seed legacy row (primaryKey only, no relationOid/rowKey) and legacy structure change with keptValues.
  const legacyRow = {
    op: "insert",
    id: postId(),
    version: 1,
    seq: 1,
    rdbId: rdb,
    targetKind: "table",
    targetId: postId(),
    recordedBy: member,
    recordedAgent: null,
    recordedAt: "2026-12-01T00:00:00.000Z",
    schemaName: "public",
    tableName: "legacy_notes",
    primaryKey: { id: "1" },
    after: { id: "1", note: "legacy" },
  };
  const legacyStructure = {
    op: "structure",
    id: postId(),
    version: 1,
    seq: 2,
    rdbId: rdb,
    targetKind: "table",
    targetId: postId(),
    recordedBy: member,
    recordedAgent: null,
    recordedAt: "2026-12-01T00:00:01.000Z",
    schemaName: "public",
    tableName: "old_archive",
    name: "old_archive",
    before: { name: "old_archive" },
    after: null,
    keptValues: {
      kind: "rows",
      rows: [
        {
          schemaName: "public",
          tableName: "old_archive",
          primaryKey: { id: "1" },
          values: { id: "1" },
        },
      ],
    },
  };
  const insert = device.agents.store.db.prepare(
    "INSERT INTO working_data_changes(id,branch,data) VALUES(?,?,?)",
  );
  insert.run(legacyRow.id, branch, JSON.stringify(legacyRow));
  insert.run(legacyStructure.id, branch, JSON.stringify(legacyStructure));

  const scope = {
    rdb,
    branch,
    expectedMemberId: member,
    expectedWorkspaceId: rdb,
  };
  const initial = await post("local.data.getChanges", scope);
  assert.equal(initial.status, 200);
  assert.deepEqual(initial.body.changes, [legacyRow, legacyStructure]);

  const proposed = {
    op: "structure",
    targetKind: "table",
    rdbId: rdb,
    branch,
    schemaName: "public",
    tableName: "proposed_accounts",
    name: "proposed_accounts",
    structureReadAt: "2026-12-03T01:23:45.678Z",
    before: null,
    after: {
      name: "proposed_accounts",
      description: "Accounts",
      columns: [
        {
          name: "id",
          type: "bigint",
          defaultValue: "generated by default as identity",
          nullable: false,
          primaryKey: true,
          unique: false,
        },
      ],
    },
  };

  // Protocol-level invalid new-table proposal returns HTTP 400 invalid_input without mutating legacy rows.
  const rejected = await post("local.data.record", {
    ...scope,
    requestId: postId(),
    baseHash: initial.body.hash,
    changes: [{ ...proposed, schemaName: "work_system" }],
  });
  assert.equal(rejected.status, 400);
  assert.equal(rejected.body.error.code, "invalid_input");

  // Valid new table records alongside existing legacy rows and preserves them verbatim.
  const recorded = await post("local.data.record", {
    ...scope,
    requestId: postId(),
    baseHash: initial.body.hash,
    changes: [proposed],
  });
  assert.equal(recorded.status, 200);
  assert.deepEqual(recorded.body, { changeCount: 3 });

  const after = await post("local.data.getChanges", scope);
  assert.equal(after.status, 200);
  assert.deepEqual(after.body.changes.slice(0, 2), [
    legacyRow,
    legacyStructure,
  ]);
  assert.equal(after.body.changes[2].op, "structure");
  assert.equal(after.body.changes[2].tableName, "proposed_accounts");
  assert.deepEqual(after.body.changes[2].after, proposed.after);
});
