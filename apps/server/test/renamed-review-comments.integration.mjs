import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openDatabase } from "@work-system/db/connection";
import { trackOriginalTables } from "@work-system/db/original-row-edits";
import { members, models, workspaces } from "@work-system/db/schema/account";
import { builtinRdbSettings } from "@work-system/db/schema/builtin-rdb";
import {
  channelMembers,
  channels,
  threads,
} from "@work-system/db/schema/conversations";
import { dataPullHistory } from "@work-system/db/schema/data-pulls";
import {
  projectIssues,
  projectMembers,
  projects,
} from "@work-system/db/schema/projects";
import {
  tableChannels,
  tableRowAnchors,
} from "@work-system/db/schema/table-comments";
import { openWriteOverlay } from "@work-system/db/write-overlay";
import { and, eq } from "drizzle-orm";
import { execute, makeRegistry } from "../src/commands.ts";
import { QueryRuntime } from "../src/modules/structured-data/query.ts";
import { signup } from "./directory-session.fixture.mjs";

let lastMs = 0;
function postId() {
  const now = Math.max(Date.now(), lastMs + 1);
  lastMs = now;
  const bytes = randomBytes(16);
  const ms = BigInt(now);
  bytes[0] = Number((ms >> 40n) & 0xffn);
  bytes[1] = Number((ms >> 32n) & 0xffn);
  bytes[2] = Number((ms >> 24n) & 0xffn);
  bytes[3] = Number((ms >> 16n) & 0xffn);
  bytes[4] = Number((ms >> 8n) & 0xffn);
  bytes[5] = Number(ms & 0xffn);
  bytes[6] = (bytes[6] & 0x0f) | 0x70;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = bytes.toString("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

async function setupWorkspace(t) {
  const dir = await mkdtemp(join(tmpdir(), "renamed-review-comments-"));
  let host, overlay, runtime;
  t.after(async () => {
    try {
      await runtime?.drainForMaintenance();
      await overlay?.close();
      await host?.close();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
  host = await openDatabase(dir, undefined, { release: "f".repeat(40) });
  overlay = await openWriteOverlay();
  const { db } = host;
  const rdb = randomUUID();
  const projectId = randomUUID();
  const channelId = randomUUID();
  const secret = randomBytes(32).toString("hex");
  await db.insert(workspaces).values({ id: rdb, name: "FinalIntegrationTest" });
  const a = await signup(host, "Author", rdb, secret);
  const b = await signup(host, "Reviewer", rdb, secret);
  await db.update(members).set({ role: "owner" }).where(eq(members.id, a.id));
  await db.update(members).set({ role: "member" }).where(eq(members.id, b.id));
  await db.insert(models).values({
    workspaceId: rdb,
    creatorId: a.id,
    modelId: "fixture",
    alias: "Local",
    baseUrl: "http://localhost",
    secret: "",
    keyLast4: "",
  });
  await db.insert(builtinRdbSettings).values({
    workspaceId: rdb,
    displayName: "Workspace DB",
  });
  await db.insert(projects).values({
    id: projectId,
    workspaceId: rdb,
    name: "Flow",
    identifier: "FLOW",
    lastIssueNumber: 0,
    visibility: "public",
    repository: "test/flow",
    repositoryId: "1",
    defaultBranch: "main",
  });
  await db.insert(channels).values({
    id: channelId,
    workspaceId: rdb,
    creatorId: a.id,
    type: "project",
    projectId,
    name: "General",
  });
  for (const who of [a, b]) {
    await db
      .insert(projectMembers)
      .values({ projectId, userId: who.id, role: "member" });
    await db.insert(channelMembers).values({ channelId, userId: who.id });
  }
  runtime = new QueryRuntime(
    host.userSql,
    rdb,
    "qa",
    new AbortController().signal,
  );
  runtime.activateVerifiedGeneration("qa");
  const registry = makeRegistry(host.userSql.available, runtime, overlay);
  const invoke = (who, command, input) =>
    execute(db, registry, command, input, who.state);
  const pass = await trackOriginalTables(db.$client);
  assert.notEqual(pass.fence, "unavailable");

  // Only A joins initially; B starts as non-joined public reader and joins before approving/merging.
  await invoke(a, "rdb.join", { rdbId: rdb });

  let issueNum = 0;
  async function createIssue(title) {
    const id = postId();
    issueNum += 1;
    await db.insert(threads).values({
      id,
      channelId,
      rootId: id,
      path: [],
      isPrivate: false,
      authorId: a.id,
      type: "issue",
      body: title,
    });
    await db.insert(projectIssues).values({
      threadId: id,
      projectId,
      number: issueNum,
      title,
      branch: `flow-${issueNum}`,
    });
    return id;
  }

  let seq = 0;
  function wrapChange(who, raw, targetId = postId()) {
    const { branch: _branch, primaryKey, ...rest } = raw;
    return {
      ...rest,
      ...(rest.op === "insert" || rest.op === "update" || rest.op === "delete"
        ? { targetKind: "table" }
        : {}),
      ...(primaryKey && {
        primaryKey: Array.isArray(primaryKey)
          ? Object.fromEntries(primaryKey.map((n) => [n, rest.after[n]]))
          : primaryKey,
      }),
      id: randomUUID(),
      targetId,
      seq: ++seq,
      version: 1,
      recordedBy: who.id,
      recordedAgent: null,
      recordedAt: new Date().toISOString(),
    };
  }

  async function createTrackedTableViaProduct(name, columns, rows) {
    await invoke(a, "rdb.update", { rdbId: rdb, require_review: false });
    const targetId = postId();
    const createCalc = await invoke(a, "table.create", {
      rdb,
      branch: "original",
      schema: "public",
      table: name,
      columns,
      local_changes: [],
    });
    const tableChange = wrapChange(a, createCalc.changes[0], targetId);
    const createdTable = {
      id: tableChange.id,
      version: tableChange.version,
      targetId: tableChange.targetId,
    };
    const staged = [tableChange];
    for (const values of rows) {
      const ins = await invoke(a, "row.insert", {
        rdb,
        branch: "original",
        schema: "public",
        table: name,
        createdTable,
        values,
        local_changes: staged,
      });
      staged.push(wrapChange(a, ins.changes[0], targetId));
    }
    const applied = await invoke(a, "data.apply", {
      rdb,
      requestId: postId(),
      dataChanges: staged,
    });
    assert.equal(applied.state, "applied");
    await invoke(a, "rdb.update", { rdbId: rdb, require_review: true });
    const detail = await invoke(a, "table.describe", {
      rdb,
      schema: "public",
      table: name,
    });
    assert.equal(detail.row_editing, "supported");
    return detail;
  }

  return {
    db,
    rdb,
    a,
    b,
    invoke,
    createIssue,
    wrapChange,
    createTrackedTableViaProduct,
  };
}

test("cross-user single PR: table rename + PK rename + commented row edit across A device, non-joined B new URL, unuploaded isolation, Diff, checkData, merge, and History", async (t) => {
  const {
    db,
    rdb,
    a,
    b,
    invoke,
    createIssue,
    wrapChange,
    createTrackedTableViaProduct,
  } = await setupWorkspace(t);

  // 1. Product table creation + tracking + initial 2 rows
  await createTrackedTableViaProduct(
    "rev_items",
    [
      { name: "id", type: "integer", primaryKey: true, nullable: false },
      { name: "label", type: "text", nullable: false },
      { name: "note", type: "text", nullable: true },
    ],
    [
      { id: "1", label: "Alpha", note: "n1" },
      { id: "2", label: "Beta", note: "n2" },
    ],
  );

  // Seed 1 existing row comment on row #1 (row #2 has 0 comments)
  const origRows = await invoke(a, "table.rows", {
    rdb,
    schema: "public",
    table: "rev_items",
    sort: { column: "id", direction: "asc" },
  });
  const seedAnchor = origRows.rows[0].row_anchor;
  assert.deepEqual(seedAnchor, {
    columns: [{ name: "id", type: "int4" }],
    values: ["1"],
  });
  const seedComment = await invoke(a, "thread.create", {
    id: postId(),
    data_channel: { rdb, schema: "public", table: "rev_items" },
    row_anchor: seedAnchor,
    body: "Existing comment on rev_items row #1",
  });

  // 2. Member A on Issue branch: table.rename + PK column.rename + row #1 edit in ONE PR
  const issueId = await createIssue(
    "Rename table and PK column while editing commented row",
  );
  const targetId = postId();
  const tableRenameCalc = await invoke(a, "table.rename", {
    rdb,
    branch: issueId,
    schema: "public",
    table: "rev_items",
    newName: "rev_items_v2",
    local_changes: [],
  });
  const tableRenameChange = wrapChange(a, tableRenameCalc.changes[0], targetId);

  const pkRenameCalc = await invoke(a, "table.alter", {
    rdb,
    branch: issueId,
    schema: "public",
    table: "rev_items_v2",
    column: "id",
    newName: "item_id",
    local_changes: [tableRenameChange],
  });
  const pkRenameChange = wrapChange(a, pkRenameCalc.changes[0], targetId);

  const rowsBeforeEdit = await invoke(a, "table.rows", {
    rdb,
    branch: issueId,
    schema: "public",
    table: "rev_items_v2",
    includeEditSource: true,
    local_changes: [tableRenameChange, pkRenameChange],
    sort: { column: "item_id", direction: "asc" },
  });
  assert.equal(rowsBeforeEdit.rows.length, 2);
  assert.equal(rowsBeforeEdit.rows[0].thread_count, 1);
  assert.equal(rowsBeforeEdit.rows[1].thread_count, 0);
  assert.ok(rowsBeforeEdit.rows[0].editStamp);

  const begin = await invoke(a, "row.beginEdit", {
    rdb,
    branch: issueId,
    schema: "public",
    table: "rev_items_v2",
    relationOid: rowsBeforeEdit.relationOid,
    row_key: rowsBeforeEdit.rows[0].rowKey,
    editStamp: rowsBeforeEdit.rows[0].editStamp,
    local_changes: [tableRenameChange, pkRenameChange],
  });
  const updateCalc = await invoke(a, "row.update", {
    rdb,
    branch: issueId,
    schema: "public",
    table: "rev_items_v2",
    relationOid: rowsBeforeEdit.relationOid,
    row_key: rowsBeforeEdit.rows[0].rowKey,
    originalRowId: begin.originalRowId,
    before: begin.before,
    values: { label: "Alpha-edited" },
    local_changes: [tableRenameChange, pkRenameChange],
  });
  const updateChange = wrapChange(a, updateCalc.changes[0], targetId);
  const prChanges = [tableRenameChange, pkRenameChange, updateChange];

  // Verify A's local device view before upload
  const localA = await invoke(a, "table.rows", {
    rdb,
    branch: issueId,
    schema: "public",
    table: "rev_items_v2",
    local_changes: prChanges,
    sort: { column: "item_id", direction: "asc" },
  });
  assert.equal(localA.rows[0].values.item_id, "1");
  assert.equal(localA.rows[0].values.label, "Alpha-edited");
  assert.equal(localA.rows[0].branch_status, "modified");
  assert.equal(localA.rows[0].thread_count, 1);
  assert.deepEqual(localA.rows[0].row_anchor, seedAnchor);
  assert.equal(localA.rows[1].thread_count, 0);

  // 3. Upload single Data PR
  const prId = postId();
  await invoke(a, "thread.create", {
    id: prId,
    parentThreadId: issueId,
    body: "Table rename + PK rename + row #1 edit",
    pull_request: {
      title: "Rename rev_items -> rev_items_v2, id -> item_id, edit row #1",
      draft: false,
      data_changes: prChanges,
    },
  });

  // Stage an unuploaded local row on A's device AFTER uploading PR v1
  const localOnlyInsertCalc = await invoke(a, "row.insert", {
    rdb,
    branch: issueId,
    schema: "public",
    table: "rev_items_v2",
    values: { item_id: "3", label: "A-local-only", note: "secret-local" },
    local_changes: [],
  });
  const localOnlyChange = wrapChange(
    a,
    localOnlyInsertCalc.changes[0],
    targetId,
  );

  // A sees PR changes + A's unuploaded row
  const aWithUnuploaded = await invoke(a, "table.rows", {
    rdb,
    branch: issueId,
    schema: "public",
    table: "rev_items_v2",
    local_changes: [localOnlyChange],
    sort: { column: "item_id", direction: "asc" },
  });
  assert.equal(aWithUnuploaded.rows.length, 3);
  assert.equal(aWithUnuploaded.rows[0].values.label, "Alpha-edited");
  assert.equal(aWithUnuploaded.rows[0].thread_count, 1);
  assert.equal(aWithUnuploaded.rows[2].values.label, "A-local-only");

  // Non-joined public reader B opens new table name directly -> sees PR v1, NEVER sees A's unuploaded row
  const prViewB = await invoke(b, "table.rows", {
    rdb,
    branch: issueId,
    schema: "public",
    table: "rev_items_v2",
    local_changes: [],
    sort: { column: "item_id", direction: "asc" },
  });
  assert.equal(prViewB.rows.length, 2);
  assert.equal(prViewB.rows[0].values.item_id, "1");
  assert.equal(prViewB.rows[0].values.label, "Alpha-edited");
  assert.equal(prViewB.rows[0].branch_status, "modified");
  assert.equal(prViewB.rows[0].thread_count, 1);
  assert.deepEqual(prViewB.rows[0].row_anchor, seedAnchor);
  assert.equal(prViewB.rows[1].values.label, "Beta");
  assert.equal(prViewB.rows[1].thread_count, 0);
  assert.equal(
    prViewB.rows.some((r) => r.values.label === "A-local-only"),
    false,
  );

  // B reads existing row comment thread via original channel + anchor
  const prThreadsB = await invoke(b, "thread.listInChannel", {
    channelId: seedComment.channelId,
    row_anchor: prViewB.rows[0].row_anchor,
  });
  assert.deepEqual(
    prThreadsB.threads.map((x) => x.id),
    [seedComment.id],
  );
  assert.equal(prThreadsB.threads[0].row_deleted, false);

  // 4. Verify PR Diff & pre-merge conflict check point to the renamed table and row with 0 conflicts
  const diffB = await invoke(b, "dataDiff.get", {
    pullRequestId: prId,
    rdb,
    schema: "public",
    table: "rev_items_v2",
    includeRenames: true,
    includeConflicts: true,
  });
  assert.equal(diffB.conflicts.length, 0);
  assert.ok(
    diffB.changes.some(
      (c) =>
        c.op === "structure" &&
        c.before?.name === "rev_items" &&
        c.after?.name === "rev_items_v2",
    ),
  );
  assert.ok(
    diffB.changes.some(
      (c) =>
        c.op === "structure" &&
        c.before?.name === "id" &&
        c.after?.name === "item_id",
    ),
  );
  assert.ok(
    diffB.changes.some(
      (c) =>
        c.op === "update" &&
        c.tableName === "rev_items_v2" &&
        c.after?.label?.text === "Alpha-edited",
    ),
  );

  // B joins RDB, runs pullRequest.checkData, approves, and merges
  await invoke(b, "rdb.join", { rdbId: rdb });
  const check = await invoke(b, "pullRequest.checkData", {
    pullRequestId: prId,
  });
  assert.notEqual(check.mergeBlock?.code, "conflicts");
  const visibleDb = check.databases.find((d) => d.access === "visible");
  assert.ok(visibleDb);
  assert.equal(visibleDb.targets.length, 1);
  assert.equal(visibleDb.targets[0].schemaName, "public");
  assert.equal(visibleDb.targets[0].name, "rev_items");
  assert.equal(visibleDb.targets[0].changeCount, 3);
  assert.equal(visibleDb.targets[0].structureChanged, true);
  assert.equal(visibleDb.targets[0].rowCounts.modified, 1);
  assert.equal(visibleDb.targets[0].conflictCount, 0);

  await invoke(b, "thread.create", {
    id: postId(),
    parentThreadId: prId,
    body: "Approved",
    review: { data_version: 1, verdict: "approve" },
  });
  const merged = await invoke(b, "pullRequest.merge", {
    pullRequestId: prId,
    expectedDataVersion: 1,
  });
  assert.equal(merged.state, "merged");

  // 5. Post-merge Original at rev_items_v2: data, channel rename, anchor, witness, History
  const mergedRows = await invoke(b, "table.rows", {
    rdb,
    schema: "public",
    table: "rev_items_v2",
    sort: { column: "item_id", direction: "asc" },
  });
  assert.equal(mergedRows.rows.length, 2);
  assert.equal(mergedRows.rows[0].values.item_id, "1");
  assert.equal(mergedRows.rows[0].values.label, "Alpha-edited");
  assert.equal(mergedRows.rows[0].thread_count, 1);
  assert.deepEqual(mergedRows.rows[0].row_anchor, {
    columns: [{ name: "item_id", type: "int4" }],
    values: ["1"],
  });
  assert.equal(mergedRows.rows[1].values.item_id, "2");
  assert.equal(mergedRows.rows[1].values.label, "Beta");
  assert.equal(mergedRows.rows[1].thread_count, 0);

  // Channel followed table rename rev_items -> rev_items_v2
  const channelAfter = await invoke(b, "dataChannel.get", {
    rdb,
    schema: "public",
    table: "rev_items_v2",
  });
  assert.equal(channelAfter.channelId, seedComment.channelId);
  assert.equal(channelAfter.threadCount, 1);

  const mergedThreads = await invoke(b, "thread.listInChannel", {
    channelId: seedComment.channelId,
    row_anchor: mergedRows.rows[0].row_anchor,
  });
  assert.deepEqual(
    mergedThreads.threads.map((x) => x.id),
    [seedComment.id],
  );
  assert.equal(mergedThreads.threads[0].row_deleted, false);
  assert.deepEqual(mergedThreads.threads[0].row_anchor, {
    columns: [{ name: "item_id", type: "int4" }],
    values: ["1"],
  });

  // History points to rev_items -> rev_items_v2, id -> item_id, and row #1 update
  const histDetail = await invoke(b, "dataHistory.get", {
    rdb,
    id: merged.applyId,
  });
  const histTableRename = histDetail.changes.find(
    (c) =>
      c.op === "structure" &&
      c.before?.columnNumber === undefined &&
      c.after?.name === "rev_items_v2",
  );
  const histPkRename = histDetail.changes.find(
    (c) =>
      c.op === "structure" &&
      c.before?.name === "id" &&
      c.after?.name === "item_id",
  );
  const histUpdate = histDetail.changes.find((c) => c.op === "update");
  assert.ok(histTableRename);
  assert.equal(histTableRename.before.name, "rev_items");
  assert.ok(histPkRename);
  assert.equal(histPkRename.tableName, "rev_items_v2");
  assert.ok(histUpdate);
  assert.equal(histUpdate.tableName, "rev_items_v2");
  assert.equal(histUpdate.rowKey.columns[0].name, "item_id");
  assert.equal(histUpdate.after.label.text, "Alpha-edited");

  // Direct DB check: table_row_anchors & original_row_witness both use item_id
  const [anchorRow] = await db
    .select({ anchor: tableRowAnchors.anchor })
    .from(tableRowAnchors)
    .where(eq(tableRowAnchors.threadId, seedComment.id));
  assert.deepEqual(anchorRow.anchor, {
    columns: [{ name: "item_id", type: "int4" }],
    values: ["1"],
  });
  const witnessRows = await db.$client`
    select id, current_key, deleted
    from work_system_internal.original_row_witness
    where workspace_id = ${rdb}::uuid
      and id = ${begin.originalRowId}::uuid`;
  assert.equal(witnessRows.length, 1);
  assert.equal(witnessRows[0].deleted, false);
  assert.deepEqual(witnessRows[0].current_key, { item_id: 1 });
});

test("delete+reinsert same key & value: old edit PR rejects 409 with zero partial apply while DC-08 comment shows Row deleted then reattaches to recreated key", async (t) => {
  const {
    db,
    rdb,
    a,
    b,
    invoke,
    createIssue,
    wrapChange,
    createTrackedTableViaProduct,
  } = await setupWorkspace(t);

  await invoke(b, "rdb.join", { rdbId: rdb });

  await createTrackedTableViaProduct(
    "rev_reinsert",
    [
      { name: "id", type: "integer", primaryKey: true, nullable: false },
      { name: "label", type: "text", nullable: false },
    ],
    [
      { id: "1", label: "Alpha" },
      { id: "2", label: "Beta" },
    ],
  );

  const origRows = await invoke(a, "table.rows", {
    rdb,
    schema: "public",
    table: "rev_reinsert",
    sort: { column: "id", direction: "asc" },
  });
  const seedComment = await invoke(a, "thread.create", {
    id: postId(),
    data_channel: { rdb, schema: "public", table: "rev_reinsert" },
    row_anchor: origRows.rows[0].row_anchor,
    body: "DC-08 comment on rev_reinsert row #1",
  });

  // Open & approve PR with table rename + PK rename + row #1 edit
  const issueId = await createIssue("Reinsert conflict + DC-08 check");
  const targetId = postId();
  const tRename = wrapChange(
    a,
    (
      await invoke(a, "table.rename", {
        rdb,
        branch: issueId,
        schema: "public",
        table: "rev_reinsert",
        newName: "rev_reinsert_v2",
        local_changes: [],
      })
    ).changes[0],
    targetId,
  );
  const pkRename = wrapChange(
    a,
    (
      await invoke(a, "table.alter", {
        rdb,
        branch: issueId,
        schema: "public",
        table: "rev_reinsert_v2",
        column: "id",
        newName: "item_id",
        local_changes: [tRename],
      })
    ).changes[0],
    targetId,
  );
  const rRows = await invoke(a, "table.rows", {
    rdb,
    branch: issueId,
    schema: "public",
    table: "rev_reinsert_v2",
    includeEditSource: true,
    local_changes: [tRename, pkRename],
    sort: { column: "item_id", direction: "asc" },
  });
  const rBegin = await invoke(a, "row.beginEdit", {
    rdb,
    branch: issueId,
    schema: "public",
    table: "rev_reinsert_v2",
    relationOid: rRows.relationOid,
    row_key: rRows.rows[0].rowKey,
    editStamp: rRows.rows[0].editStamp,
    local_changes: [tRename, pkRename],
  });
  const rUpdate = wrapChange(
    a,
    (
      await invoke(a, "row.update", {
        rdb,
        branch: issueId,
        schema: "public",
        table: "rev_reinsert_v2",
        relationOid: rRows.relationOid,
        row_key: rRows.rows[0].rowKey,
        originalRowId: rBegin.originalRowId,
        before: rBegin.before,
        values: { label: "Alpha-edited" },
        local_changes: [tRename, pkRename],
      })
    ).changes[0],
    targetId,
  );
  const prId = postId();
  await invoke(a, "thread.create", {
    id: prId,
    parentThreadId: issueId,
    body: "Rename table + PK + edit row #1",
    pull_request: {
      title: "Rename table + PK + edit row #1",
      draft: false,
      data_changes: [tRename, pkRename, rUpdate],
    },
  });
  await invoke(b, "thread.create", {
    id: postId(),
    parentThreadId: prId,
    body: "Approved",
    review: { data_version: 1, verdict: "approve" },
  });

  // Step A: Delete row #1 -> DC-08 real query confirms row_deleted=true and row absent
  await db.$client`delete from public.rev_reinsert where id = 1`;
  const whileDeletedThreads = await invoke(b, "thread.listInChannel", {
    channelId: seedComment.channelId,
  });
  assert.equal(whileDeletedThreads.threads.length, 1);
  assert.equal(whileDeletedThreads.threads[0].id, seedComment.id);
  assert.equal(whileDeletedThreads.threads[0].row_deleted, true);

  const whileDeletedRows = await invoke(b, "table.rows", {
    rdb,
    schema: "public",
    table: "rev_reinsert",
    sort: { column: "id", direction: "asc" },
  });
  assert.equal(whileDeletedRows.rows.length, 1);
  assert.equal(whileDeletedRows.rows[0].values.id, "2");
  assert.equal(whileDeletedRows.rows[0].thread_count, 0);

  // Step B: Re-insert row #1 with the exact same PK and identical values
  await db.$client`insert into public.rev_reinsert values (1, 'Alpha')`;

  // DC-08 real query: Row deleted clears and original thread reappears on row #1
  const afterReinsertThreads = await invoke(b, "thread.listInChannel", {
    channelId: seedComment.channelId,
  });
  assert.equal(afterReinsertThreads.threads.length, 1);
  assert.equal(afterReinsertThreads.threads[0].id, seedComment.id);
  assert.equal(afterReinsertThreads.threads[0].row_deleted, false);

  const afterReinsertRows = await invoke(b, "table.rows", {
    rdb,
    schema: "public",
    table: "rev_reinsert",
    sort: { column: "id", direction: "asc" },
  });
  assert.equal(afterReinsertRows.rows.length, 2);
  assert.equal(afterReinsertRows.rows[0].values.id, "1");
  assert.equal(afterReinsertRows.rows[0].values.label, "Alpha");
  assert.equal(afterReinsertRows.rows[0].thread_count, 1);

  const afterReinsertFiltered = await invoke(b, "thread.listInChannel", {
    channelId: seedComment.channelId,
    row_anchor: afterReinsertRows.rows[0].row_anchor,
  });
  assert.deepEqual(
    afterReinsertFiltered.threads.map((x) => x.id),
    [seedComment.id],
  );
  assert.equal(afterReinsertFiltered.threads[0].row_deleted, false);

  // Step C: Diff + checkData detect identity_unverified conflict; merge rejects 409 with zero partial apply
  const diffConflict = await invoke(b, "dataDiff.get", {
    pullRequestId: prId,
    rdb,
    schema: "public",
    table: "rev_reinsert_v2",
    includeRenames: true,
    includeConflicts: true,
  });
  assert.ok(
    diffConflict.conflicts.some((c) => c.kind === "identity_unverified"),
  );

  const checkConflict = await invoke(b, "pullRequest.checkData", {
    pullRequestId: prId,
  });
  assert.equal(checkConflict.mergeBlock?.code, "conflicts");
  const conflictDb = checkConflict.databases.find(
    (d) => d.access === "visible",
  );
  assert.ok(conflictDb);
  assert.ok(conflictDb.targets[0].conflictCount >= 1);

  const histCountBefore = (await db.select().from(dataPullHistory)).length;
  await assert.rejects(
    invoke(b, "pullRequest.merge", {
      pullRequestId: prId,
      expectedDataVersion: 1,
    }),
    (err) => err?.status === 409 && err?.code === "not_mergeable",
  );

  // Zero partial reflection: History, schema, table name, row value, anchor, and channel untouched
  assert.equal(
    (await db.select().from(dataPullHistory)).length,
    histCountBefore,
  );
  const descAfter = await invoke(b, "table.describe", {
    rdb,
    schema: "public",
    table: "rev_reinsert",
  });
  assert.deepEqual(
    descAfter.columns.map((c) => c.name),
    ["id", "label"],
  );
  await assert.rejects(
    invoke(b, "table.describe", {
      rdb,
      schema: "public",
      table: "rev_reinsert_v2",
    }),
    (err) => err?.status === 404,
  );
  const rowsAfter409 = await invoke(b, "table.rows", {
    rdb,
    schema: "public",
    table: "rev_reinsert",
    sort: { column: "id", direction: "asc" },
  });
  assert.equal(rowsAfter409.rows[0].values.label, "Alpha");
  assert.equal(rowsAfter409.rows[0].thread_count, 1);

  const [anchorAfter] = await db
    .select({ anchor: tableRowAnchors.anchor })
    .from(tableRowAnchors)
    .where(eq(tableRowAnchors.threadId, seedComment.id));
  assert.deepEqual(anchorAfter.anchor, {
    columns: [{ name: "id", type: "int4" }],
    values: ["1"],
  });
  const [channelRow] = await db
    .select({ tableName: tableChannels.tableName })
    .from(tableChannels)
    .where(
      and(
        eq(tableChannels.workspaceId, rdb),
        eq(tableChannels.channelId, seedComment.channelId),
      ),
    );
  assert.equal(channelRow.tableName, "rev_reinsert");
});
