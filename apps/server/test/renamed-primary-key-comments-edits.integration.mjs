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
import { tableRowAnchors } from "@work-system/db/schema/table-comments";
import { openWriteOverlay } from "@work-system/db/write-overlay";
import { eq } from "drizzle-orm";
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
  const dir = await mkdtemp(join(tmpdir(), "pk-comments-edits-"));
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
  host = await openDatabase(dir, undefined, { release: "e".repeat(40) });
  overlay = await openWriteOverlay();
  const { db } = host;
  const rdb = randomUUID();
  const projectId = randomUUID();
  const channelId = randomUUID();
  const secret = randomBytes(32).toString("hex");
  await db.insert(workspaces).values({ id: rdb, name: "CombinedTest" });
  const a = await signup(host, "Author", rdb, secret);
  const b = await signup(host, "Reviewer", rdb, secret);
  const c = await signup(host, "Outsider", rdb, secret);
  await db.update(members).set({ role: "owner" }).where(eq(members.id, a.id));
  await db.update(members).set({ role: "member" }).where(eq(members.id, b.id));
  await db.update(members).set({ role: "member" }).where(eq(members.id, c.id));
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
  for (const who of [a, b, c]) {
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
  // Real product server job: installs global DDL tracking fence.
  const pass = await trackOriginalTables(db.$client);
  assert.notEqual(pass.fence, "unavailable");

  await invoke(a, "rdb.join", { rdbId: rdb });
  await invoke(b, "rdb.join", { rdbId: rdb });
  // c intentionally does NOT join the public RDB to exercise non-member public reads.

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
    // Create table + seed rows via real product commands (table.create + row.insert + approved PR).
    const setupIssue = await createIssue(`Seed ${name}`);
    const targetId = postId();
    const createCalc = await invoke(a, "table.create", {
      rdb,
      branch: setupIssue,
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
        branch: setupIssue,
        schema: "public",
        table: name,
        createdTable,
        values,
        local_changes: staged,
      });
      staged.push(wrapChange(a, ins.changes[0], targetId));
    }
    const prId = postId();
    await invoke(a, "thread.create", {
      id: prId,
      parentThreadId: setupIssue,
      body: `Create ${name} via product path`,
      pull_request: {
        title: `Create ${name}`,
        draft: false,
        data_changes: staged,
      },
    });
    await invoke(b, "thread.create", {
      id: postId(),
      parentThreadId: prId,
      body: "Approved",
      review: { data_version: 1, verdict: "approve" },
    });
    await invoke(b, "pullRequest.merge", {
      pullRequestId: prId,
      expectedDataVersion: 1,
    });
    const detail = await invoke(a, "table.describe", {
      rdb,
      schema: "public",
      table: name,
    });
    assert.equal(detail.row_editing, "supported");
    return detail;
  }

  async function openAndMergeDataPr(issueId, title, changes) {
    const prId = postId();
    await invoke(a, "thread.create", {
      id: prId,
      parentThreadId: issueId,
      body: title,
      pull_request: {
        title,
        draft: false,
        data_changes: changes,
      },
    });
    await invoke(b, "thread.create", {
      id: postId(),
      parentThreadId: prId,
      body: "Approved",
      review: { data_version: 1, verdict: "approve" },
    });
    return {
      prId,
      merge: () =>
        invoke(b, "pullRequest.merge", {
          pullRequestId: prId,
          expectedDataVersion: 1,
        }),
    };
  }

  return {
    db,
    rdb,
    a,
    b,
    c,
    projectId,
    channelId,
    invoke,
    createIssue,
    wrapChange,
    createTrackedTableViaProduct,
    openAndMergeDataPr,
  };
}

test("combined (c)+(d): PK column rename + existing row edit + existing row comment in one PR via product creation & tracking path", async (t) => {
  const {
    db,
    rdb,
    a,
    b,
    c,
    invoke,
    createIssue,
    wrapChange,
    createTrackedTableViaProduct,
  } = await setupWorkspace(t);

  // 1. Product table creation + tracking + initial 2 rows
  await createTrackedTableViaProduct(
    "pk_both",
    [
      { name: "id", type: "integer", primaryKey: true, nullable: false },
      { name: "label", type: "text", nullable: false },
    ],
    [
      { id: "1", label: "Alpha" },
      { id: "2", label: "Beta" },
    ],
  );

  // Seed 1 existing row comment on row #1 (row #2 has 0 comments)
  const origRows = await invoke(a, "table.rows", {
    rdb,
    schema: "public",
    table: "pk_both",
    sort: { column: "id", direction: "asc" },
  });
  assert.equal(origRows.rows.length, 2);
  const seedAnchor = origRows.rows[0].row_anchor;
  assert.deepEqual(seedAnchor, {
    columns: [{ name: "id", type: "int4" }],
    values: ["1"],
  });
  const seedComment = await invoke(a, "thread.create", {
    id: postId(),
    data_channel: { rdb, schema: "public", table: "pk_both" },
    row_anchor: seedAnchor,
    body: "Existing row comment on pk_both row #1",
  });

  // 2. Issue branch: rename PK id -> item_id AND edit row #1 label -> Alpha-edited
  const issueId = await createIssue("Rename PK and edit row #1");
  const targetId = postId();
  const renameCalc = await invoke(a, "table.alter", {
    rdb,
    branch: issueId,
    schema: "public",
    table: "pk_both",
    column: "id",
    newName: "item_id",
    local_changes: [],
  });
  const renameChange = wrapChange(a, renameCalc.changes[0], targetId);

  const afterRenameA = await invoke(a, "table.rows", {
    rdb,
    branch: issueId,
    schema: "public",
    table: "pk_both",
    includeEditSource: true,
    local_changes: [renameChange],
    sort: { column: "item_id", direction: "asc" },
  });
  assert.equal(afterRenameA.rows.length, 2);
  assert.equal(afterRenameA.rows[0].thread_count, 1);
  assert.equal(afterRenameA.rows[1].thread_count, 0);
  assert.ok(afterRenameA.rows[0].editStamp);
  assert.ok(afterRenameA.relationOid);

  const begin = await invoke(a, "row.beginEdit", {
    rdb,
    branch: issueId,
    schema: "public",
    table: "pk_both",
    relationOid: afterRenameA.relationOid,
    row_key: afterRenameA.rows[0].rowKey,
    editStamp: afterRenameA.rows[0].editStamp,
    local_changes: [renameChange],
  });
  const updateCalc = await invoke(a, "row.update", {
    rdb,
    branch: issueId,
    schema: "public",
    table: "pk_both",
    relationOid: afterRenameA.relationOid,
    row_key: afterRenameA.rows[0].rowKey,
    originalRowId: begin.originalRowId,
    before: begin.before,
    values: { label: "Alpha-edited" },
    local_changes: [renameChange],
  });
  const updateChange = wrapChange(a, updateCalc.changes[0], targetId);
  const localChanges = [renameChange, updateChange];

  // Verify A's local view before PR upload
  const localA = await invoke(a, "table.rows", {
    rdb,
    branch: issueId,
    schema: "public",
    table: "pk_both",
    local_changes: localChanges,
    sort: { column: "item_id", direction: "asc" },
  });
  assert.equal(localA.rows.length, 2);
  assert.equal(localA.rows[0].values.item_id, "1");
  assert.equal(localA.rows[0].values.label, "Alpha-edited");
  assert.equal(localA.rows[0].branch_status, "modified");
  assert.deepEqual(localA.rows[0].original_values, { label: "Alpha" });
  assert.equal(localA.rows[0].thread_count, 1);
  assert.deepEqual(localA.rows[0].row_anchor, seedAnchor);
  assert.equal(localA.rows[1].values.item_id, "2");
  assert.equal(localA.rows[1].values.label, "Beta");
  assert.equal(localA.rows[1].thread_count, 0);

  // 3. Upload both changes in ONE Data PR -> verify B (joined) and C (non-joined public reader)
  const prId = postId();
  await invoke(a, "thread.create", {
    id: prId,
    parentThreadId: issueId,
    body: "PK rename + row #1 label edit",
    pull_request: {
      title: "PK rename + row #1 label edit",
      draft: false,
      data_changes: localChanges,
    },
  });

  for (const viewer of [b, c]) {
    const prView = await invoke(viewer, "table.rows", {
      rdb,
      branch: issueId,
      schema: "public",
      table: "pk_both",
      local_changes: [],
      sort: { column: "item_id", direction: "asc" },
    });
    assert.equal(prView.rows.length, 2);
    assert.equal(prView.rows[0].values.item_id, "1");
    assert.equal(prView.rows[0].values.label, "Alpha-edited");
    assert.equal(prView.rows[0].branch_status, "modified");
    assert.equal(prView.rows[0].thread_count, 1);
    assert.deepEqual(prView.rows[0].row_anchor, seedAnchor);
    assert.equal(prView.rows[1].thread_count, 0);

    const listInCh = await invoke(viewer, "thread.listInChannel", {
      channelId: seedComment.channelId,
      row_anchor: prView.rows[0].row_anchor,
    });
    assert.deepEqual(
      listInCh.threads.map((x) => x.id),
      [seedComment.id],
    );
    assert.equal(listInCh.threads[0].row_deleted, false);
  }

  // 4. B approves and merges PR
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

  // 5. Verify post-merge Original rows, threads, History, anchor DB row, and witness DB row
  const mergedB = await invoke(b, "table.rows", {
    rdb,
    schema: "public",
    table: "pk_both",
    sort: { column: "item_id", direction: "asc" },
  });
  assert.equal(mergedB.rows.length, 2);
  assert.equal(mergedB.rows[0].values.item_id, "1");
  assert.equal(mergedB.rows[0].values.label, "Alpha-edited");
  assert.equal(mergedB.rows[0].thread_count, 1);
  assert.deepEqual(mergedB.rows[0].row_anchor, {
    columns: [{ name: "item_id", type: "int4" }],
    values: ["1"],
  });
  assert.equal(mergedB.rows[1].values.item_id, "2");
  assert.equal(mergedB.rows[1].values.label, "Beta");
  assert.equal(mergedB.rows[1].thread_count, 0);

  const mergedThreads = await invoke(b, "thread.listInChannel", {
    channelId: seedComment.channelId,
  });
  assert.equal(mergedThreads.threads.length, 1);
  assert.equal(mergedThreads.threads[0].id, seedComment.id);
  assert.equal(mergedThreads.threads[0].row_deleted, false);
  assert.deepEqual(mergedThreads.threads[0].row_anchor, {
    columns: [{ name: "item_id", type: "int4" }],
    values: ["1"],
  });

  const mergedFiltered = await invoke(b, "thread.listInChannel", {
    channelId: seedComment.channelId,
    row_anchor: mergedB.rows[0].row_anchor,
  });
  assert.deepEqual(
    mergedFiltered.threads.map((x) => x.id),
    [seedComment.id],
  );

  // History uses new PK column name item_id
  const histDetail = await invoke(b, "dataHistory.get", {
    rdb,
    id: merged.applyId,
  });
  const histRename = histDetail.changes.find((x) => x.op === "structure");
  const histUpdate = histDetail.changes.find((x) => x.op === "update");
  assert.equal(histRename.before.name, "id");
  assert.equal(histRename.after.name, "item_id");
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

test("combined controls: delete+reinsert conflict, same-name replacement OID conflict, and access revocation", async (t) => {
  const {
    db,
    rdb,
    a,
    b,
    c,
    invoke,
    createIssue,
    wrapChange,
    createTrackedTableViaProduct,
    openAndMergeDataPr,
  } = await setupWorkspace(t);

  // ---- Control A: delete + re-insert with same PK and identical values ----
  await createTrackedTableViaProduct(
    "pk_reinsert",
    [
      { name: "id", type: "integer", primaryKey: true, nullable: false },
      { name: "label", type: "text", nullable: false },
    ],
    [
      { id: "1", label: "Alpha" },
      { id: "2", label: "Beta" },
    ],
  );
  const reinsertOrig = await invoke(a, "table.rows", {
    rdb,
    schema: "public",
    table: "pk_reinsert",
    sort: { column: "id", direction: "asc" },
  });
  const reinsertComment = await invoke(a, "thread.create", {
    id: postId(),
    data_channel: { rdb, schema: "public", table: "pk_reinsert" },
    row_anchor: reinsertOrig.rows[0].row_anchor,
    body: "Comment on pk_reinsert row #1",
  });
  const reinsertIssue = await createIssue("Reinsert conflict control");
  const reinsertTarget = postId();
  const rRename = wrapChange(
    a,
    (
      await invoke(a, "table.alter", {
        rdb,
        branch: reinsertIssue,
        schema: "public",
        table: "pk_reinsert",
        column: "id",
        newName: "item_id",
        local_changes: [],
      })
    ).changes[0],
    reinsertTarget,
  );
  const rRows = await invoke(a, "table.rows", {
    rdb,
    branch: reinsertIssue,
    schema: "public",
    table: "pk_reinsert",
    includeEditSource: true,
    local_changes: [rRename],
    sort: { column: "item_id", direction: "asc" },
  });
  const rBegin = await invoke(a, "row.beginEdit", {
    rdb,
    branch: reinsertIssue,
    schema: "public",
    table: "pk_reinsert",
    relationOid: rRows.relationOid,
    row_key: rRows.rows[0].rowKey,
    editStamp: rRows.rows[0].editStamp,
    local_changes: [rRename],
  });
  const rUpdate = wrapChange(
    a,
    (
      await invoke(a, "row.update", {
        rdb,
        branch: reinsertIssue,
        schema: "public",
        table: "pk_reinsert",
        relationOid: rRows.relationOid,
        row_key: rRows.rows[0].rowKey,
        originalRowId: rBegin.originalRowId,
        before: rBegin.before,
        values: { label: "Alpha-edited" },
        local_changes: [rRename],
      })
    ).changes[0],
    reinsertTarget,
  );
  const reinsertPr = await openAndMergeDataPr(
    reinsertIssue,
    "Reinsert conflict PR",
    [rRename, rUpdate],
  );

  // Delete row #1 first -> check row_deleted is true while deleted
  await db.$client`delete from public.pk_reinsert where id = 1`;
  const whileDeleted = await invoke(b, "thread.listInChannel", {
    channelId: reinsertComment.channelId,
  });
  assert.equal(whileDeleted.threads[0].row_deleted, true);
  // Re-insert identical key & value
  await db.$client`insert into public.pk_reinsert values (1, 'Alpha')`;

  const histCountBeforeReinsert = (await db.select().from(dataPullHistory))
    .length;
  await assert.rejects(
    reinsertPr.merge(),
    (err) => err?.status === 409 && err?.code === "not_mergeable",
  );
  // Atomic rollback check: original table, History, and table_row_anchors untouched!
  const histCountAfterReinsert = (await db.select().from(dataPullHistory))
    .length;
  assert.equal(histCountAfterReinsert, histCountBeforeReinsert);
  const descAfterReinsert = await invoke(b, "table.describe", {
    rdb,
    schema: "public",
    table: "pk_reinsert",
  });
  assert.deepEqual(
    descAfterReinsert.columns.map((col) => col.name),
    ["id", "label"],
  );
  const rowsAfterReinsert = await invoke(b, "table.rows", {
    rdb,
    schema: "public",
    table: "pk_reinsert",
    sort: { column: "id", direction: "asc" },
  });
  assert.equal(rowsAfterReinsert.rows[0].values.label, "Alpha");
  const [anchorAfterReinsert] = await db
    .select({ anchor: tableRowAnchors.anchor })
    .from(tableRowAnchors)
    .where(eq(tableRowAnchors.threadId, reinsertComment.id));
  assert.deepEqual(anchorAfterReinsert.anchor, {
    columns: [{ name: "id", type: "int4" }],
    values: ["1"],
  });

  // ---- Control B: drop + recreate same-name table with different OID ----
  await createTrackedTableViaProduct(
    "pk_recreate",
    [
      { name: "id", type: "integer", primaryKey: true, nullable: false },
      { name: "label", type: "text", nullable: false },
    ],
    [
      { id: "1", label: "Orig1" },
      { id: "2", label: "Orig2" },
    ],
  );
  const recOrig = await invoke(a, "table.rows", {
    rdb,
    schema: "public",
    table: "pk_recreate",
    sort: { column: "id", direction: "asc" },
  });
  const recComment = await invoke(a, "thread.create", {
    id: postId(),
    data_channel: { rdb, schema: "public", table: "pk_recreate" },
    row_anchor: recOrig.rows[0].row_anchor,
    body: "Comment on pk_recreate row #1",
  });
  const recIssue = await createIssue("Recreate OID conflict control");
  const recTarget = postId();
  const recRename = wrapChange(
    a,
    (
      await invoke(a, "table.alter", {
        rdb,
        branch: recIssue,
        schema: "public",
        table: "pk_recreate",
        column: "id",
        newName: "item_id",
        local_changes: [],
      })
    ).changes[0],
    recTarget,
  );
  const recRows = await invoke(a, "table.rows", {
    rdb,
    branch: recIssue,
    schema: "public",
    table: "pk_recreate",
    includeEditSource: true,
    local_changes: [recRename],
    sort: { column: "item_id", direction: "asc" },
  });
  const recBegin = await invoke(a, "row.beginEdit", {
    rdb,
    branch: recIssue,
    schema: "public",
    table: "pk_recreate",
    relationOid: recRows.relationOid,
    row_key: recRows.rows[0].rowKey,
    editStamp: recRows.rows[0].editStamp,
    local_changes: [recRename],
  });
  const recUpdate = wrapChange(
    a,
    (
      await invoke(a, "row.update", {
        rdb,
        branch: recIssue,
        schema: "public",
        table: "pk_recreate",
        relationOid: recRows.relationOid,
        row_key: recRows.rows[0].rowKey,
        originalRowId: recBegin.originalRowId,
        before: recBegin.before,
        values: { label: "Orig1-edited" },
        local_changes: [recRename],
      })
    ).changes[0],
    recTarget,
  );
  const recPr = await openAndMergeDataPr(recIssue, "Recreate OID conflict PR", [
    recRename,
    recUpdate,
  ]);

  // Drop and recreate with a NEW OID (and different PK column name pk_id to verify no false attachment)
  await db.$client.begin(async (tx) => {
    await tx`set local role ws_sql_writer`;
    await tx`drop table public.pk_recreate`;
    await tx`create table public.pk_recreate (pk_id int primary key, label text not null)`;
    await tx`insert into public.pk_recreate values (1, 'Fresh1'), (2, 'Fresh2')`;
  });
  const histBeforeRec = (await db.select().from(dataPullHistory)).length;
  await assert.rejects(
    recPr.merge(),
    (err) => err?.status === 409 && err?.code === "not_mergeable",
  );
  assert.equal((await db.select().from(dataPullHistory)).length, histBeforeRec);
  const freshRows = await invoke(b, "table.rows", {
    rdb,
    schema: "public",
    table: "pk_recreate",
    sort: { column: "pk_id", direction: "asc" },
  });
  assert.equal(freshRows.rows[0].values.label, "Fresh1");
  assert.equal(freshRows.rows[0].thread_count, 0);
  const recThreads = await invoke(b, "thread.listInChannel", {
    channelId: recComment.channelId,
  });
  assert.equal(recThreads.threads[0].row_deleted, true);
  const [anchorAfterRec] = await db
    .select({ anchor: tableRowAnchors.anchor })
    .from(tableRowAnchors)
    .where(eq(tableRowAnchors.threadId, recComment.id));
  assert.deepEqual(anchorAfterRec.anchor, {
    columns: [{ name: "id", type: "int4" }],
    values: ["1"],
  });

  // ---- Control C: private RDB access revocation blocks outsider C ----
  // While public, non-joined outsider C could read pk_reinsert and its comments
  const publicC = await invoke(c, "table.rows", {
    rdb,
    schema: "public",
    table: "pk_reinsert",
  });
  assert.equal(publicC.rows.length, 2);
  // Switch RDB visibility to private -> outsider C loses access to rows & comments
  await db
    .update(builtinRdbSettings)
    .set({ private: true })
    .where(eq(builtinRdbSettings.workspaceId, rdb));
  await assert.rejects(
    invoke(c, "table.rows", {
      rdb,
      schema: "public",
      table: "pk_reinsert",
    }),
    (err) => err?.status === 403 || err?.status === 404,
  );
  await assert.rejects(
    invoke(c, "thread.listInChannel", {
      channelId: reinsertComment.channelId,
    }),
    (err) => err?.status === 403 || err?.status === 404,
  );
});
