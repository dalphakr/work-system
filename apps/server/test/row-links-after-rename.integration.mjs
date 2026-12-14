import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openDatabase } from "@work-system/db/connection";
import { prepareOriginalRowTracking } from "@work-system/db/original-row-edits";
import { members, models, workspaces } from "@work-system/db/schema/account";
import { builtinRdbSettings } from "@work-system/db/schema/builtin-rdb";
import {
  channelMembers,
  channels,
  threads,
} from "@work-system/db/schema/conversations";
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
function uuid7() {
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
const postId = () => uuid7();

async function setupWorkspace(t) {
  const dir = await mkdtemp(join(tmpdir(), "row-links-rename-"));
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
  host = await openDatabase(dir, undefined, { release: "c".repeat(40) });
  overlay = await openWriteOverlay();
  const { db } = host;
  const rdb = randomUUID();
  const projectId = randomUUID();
  const channelId = randomUUID();
  const secret = randomBytes(32).toString("hex");
  await db.insert(workspaces).values({ id: rdb, name: "RenameTest" });
  const a = await signup(host, "Author", rdb, secret);
  const b = await signup(host, "Reader", rdb, secret);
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
  await invoke(a, "rdb.join", { rdbId: rdb });
  await invoke(b, "rdb.join", { rdbId: rdb });

  let issueNum = 0;
  const newBranch = async () => {
    issueNum += 1;
    const branch = randomUUID();
    await db.insert(threads).values({
      id: branch,
      isPrivate: false,
      rootId: branch,
      path: [],
      authorId: a.id,
      channelId,
      body: `Issue ${issueNum}`,
    });
    await db.insert(projectIssues).values({
      threadId: branch,
      projectId,
      number: issueNum,
      title: `Issue ${issueNum}`,
    });
    return branch;
  };
  const track = async (schema, table) => {
    const [row] = await db.$client`
      select c.oid::bigint::float8 as oid
      from pg_catalog.pg_class c
      join pg_catalog.pg_namespace n on n.oid = c.relnamespace
      where n.nspname = ${schema} and c.relname = ${table}`;
    await db.transaction((tx) =>
      prepareOriginalRowTracking(
        tx,
        { workspaceId: rdb, rdbId: rdb, memberId: a.id },
        { schema, table, relationOid: Number(row.oid) },
      ),
    );
  };
  const stampChange = (who, c, seq, targetId = uuid7()) => {
    const { branch: _branch, ...rest } = c;
    return {
      ...rest,
      id: rest.id ?? uuid7(),
      version: rest.version ?? 1,
      seq,
      targetId: rest.targetId ?? targetId,
      recordedBy: who.id,
      recordedAgent: null,
      recordedAt: new Date().toISOString(),
    };
  };
  const uploadPr = async (who, branch, changes, body = "Rename PR") => {
    const seqed = changes.map((c, index) => stampChange(who, c, index + 1));
    const pullRequestId = uuid7();
    await invoke(who, "thread.create", {
      id: pullRequestId,
      parentThreadId: branch,
      body,
      pull_request: { draft: false, title: body, data_changes: seqed },
    });
    return { pullRequestId, dataVersion: 1 };
  };
  const approveAndMerge = async (pullRequestId, dataVersion) => {
    await invoke(b, "thread.create", {
      id: postId(),
      parentThreadId: pullRequestId,
      body: "Approved",
      review: { data_version: dataVersion, verdict: "approve" },
    });
    await invoke(b, "pullRequest.merge", {
      pullRequestId,
      expectedDataVersion: dataVersion,
    });
  };
  return {
    db,
    pg: db.$client,
    rdb,
    a,
    b,
    invoke,
    newBranch,
    track,
    stampChange,
    uploadPr,
    approveAndMerge,
  };
}

test("d3-pk: PK column rename preserves existing row comments across local branch, open PR, merge, direct apply, and already-renamed history while rejecting controls", async (t) => {
  const env = await setupWorkspace(t);
  const {
    db,
    pg,
    rdb,
    a,
    b,
    invoke,
    newBranch,
    track,
    stampChange,
    uploadPr,
    approveAndMerge,
  } = env;

  await pg.begin(async (tx) => {
    await tx`set local role ws_sql_writer`;
    await tx`create table public.cmt_pk (id int primary key, code text not null, name text not null)`;
    await tx`insert into public.cmt_pk values (1, 'c1', 'Alpha'), (2, 'c2', 'Beta')`;
    await tx`create table public.cmt_nonpk (id int primary key, name text not null)`;
    await tx`insert into public.cmt_nonpk values (1, 'Alpha')`;
    await tx`create table public.cmt_legacy (id int primary key, name text not null)`;
    await tx`insert into public.cmt_legacy values (1, 'LegacyOne'), (2, 'LegacyTwo')`;
    await tx`create table public.cmt_controls (id int primary key, name text not null)`;
    await tx`insert into public.cmt_controls values (1, 'CtrlOne'), (2, 'CtrlTwo')`;
  });
  for (const tbl of ["cmt_pk", "cmt_nonpk", "cmt_legacy", "cmt_controls"])
    await track("public", tbl);

  // 1. Existing row comments BEFORE any rename.
  const pkBefore = await invoke(a, "table.rows", {
    rdb,
    schema: "public",
    table: "cmt_pk",
    sort: { column: "id", direction: "asc" },
  });
  const pkComment = await invoke(a, "thread.create", {
    id: postId(),
    data_channel: { rdb, schema: "public", table: "cmt_pk" },
    row_anchor: pkBefore.rows[0].row_anchor,
    body: "Existing PK comment on row 1",
  });
  const nonPkBefore = await invoke(a, "table.rows", {
    rdb,
    schema: "public",
    table: "cmt_nonpk",
  });
  const nonPkComment = await invoke(a, "thread.create", {
    id: postId(),
    data_channel: { rdb, schema: "public", table: "cmt_nonpk" },
    row_anchor: nonPkBefore.rows[0].row_anchor,
    body: "Existing non-PK comment on row 1",
  });

  // 2. Rename PK column id -> item_id on Issue branch, plus non-PK name -> full_name control,
  //    plus same-name column reuse (code -> id) in the same branch!
  const branch1 = await newBranch();
  const targetPk = uuid7();
  const renamePk = (
    await invoke(a, "table.alter", {
      rdb,
      branch: branch1,
      schema: "public",
      table: "cmt_pk",
      local_changes: [],
      column: "id",
      newName: "item_id",
    })
  ).changes.map((c) => stampChange(a, c, 1, targetPk));
  const reuseName = (
    await invoke(a, "table.alter", {
      rdb,
      branch: branch1,
      schema: "public",
      table: "cmt_pk",
      local_changes: renamePk,
      column: "code",
      newName: "id",
    })
  ).changes.map((c) => stampChange(a, c, 2, targetPk));
  const renameNonPk = (
    await invoke(a, "table.alter", {
      rdb,
      branch: branch1,
      schema: "public",
      table: "cmt_nonpk",
      local_changes: [],
      column: "name",
      newName: "full_name",
    })
  ).changes.map((c) => stampChange(a, c, 3));
  const localChanges = [...renamePk, ...reuseName, ...renameNonPk];

  // A (local device): PK renamed id -> item_id and code -> id; row 1 still has thread_count 1 with original anchor {id: 1}.
  const pkLocalA = await invoke(a, "table.rows", {
    rdb,
    branch: branch1,
    schema: "public",
    table: "cmt_pk",
    local_changes: localChanges,
    sort: { column: "item_id", direction: "asc" },
  });
  assert.equal(pkLocalA.rows[0].values.item_id, "1");
  assert.equal(pkLocalA.rows[0].values.id, "c1");
  assert.equal(pkLocalA.rows[0].thread_count, 1);
  assert.equal(pkLocalA.rows[1].thread_count, 0);
  assert.deepEqual(pkLocalA.rows[0].row_anchor, pkBefore.rows[0].row_anchor);

  const nonPkLocalA = await invoke(a, "table.rows", {
    rdb,
    branch: branch1,
    schema: "public",
    table: "cmt_nonpk",
    local_changes: localChanges,
  });
  assert.equal(nonPkLocalA.rows[0].thread_count, 1);

  // Upload to PR -> Member B sees the exact same counts and original anchor before merge.
  const pr1 = await uploadPr(
    a,
    branch1,
    localChanges,
    "Rename PK & reuse name",
  );
  const pkPrB = await invoke(b, "table.rows", {
    rdb,
    branch: branch1,
    schema: "public",
    table: "cmt_pk",
    local_changes: [],
    sort: { column: "item_id", direction: "asc" },
  });
  assert.equal(pkPrB.rows[0].thread_count, 1);
  assert.equal(pkPrB.rows[1].thread_count, 0);
  assert.deepEqual(pkPrB.rows[0].row_anchor, pkBefore.rows[0].row_anchor);

  // Approve + merge PR -> post-merge original preserves comment link on item_id = 1 (NOT non-PK id = 'c1').
  await approveAndMerge(pr1.pullRequestId, pr1.dataVersion);
  const pkMergedB = await invoke(b, "table.rows", {
    rdb,
    schema: "public",
    table: "cmt_pk",
    sort: { column: "item_id", direction: "asc" },
  });
  assert.equal(pkMergedB.rows[0].thread_count, 1);
  assert.equal(pkMergedB.rows[1].thread_count, 0);
  assert.deepEqual(pkMergedB.rows[0].row_anchor, {
    columns: [{ name: "item_id", type: "int4" }],
    values: ["1"],
  });
  const pkChannel = await invoke(b, "dataChannel.get", {
    rdb,
    schema: "public",
    table: "cmt_pk",
  });
  assert.equal(pkChannel.threadCount, 1);
  const pkThreadsAll = await invoke(b, "thread.listInChannel", {
    channelId: pkChannel.channelId,
  });
  assert.equal(pkThreadsAll.threads.length, 1);
  assert.equal(pkThreadsAll.threads[0].id, pkComment.id);
  assert.equal(pkThreadsAll.threads[0].row_deleted, false);
  assert.deepEqual(pkThreadsAll.threads[0].row_anchor, {
    columns: [{ name: "item_id", type: "int4" }],
    values: ["1"],
  });
  const pkThreadsFiltered = await invoke(b, "thread.listInChannel", {
    channelId: pkChannel.channelId,
    row_anchor: pkMergedB.rows[0].row_anchor,
  });
  assert.deepEqual(
    pkThreadsFiltered.threads.map((th) => th.id),
    [pkComment.id],
  );

  // Non-PK rename control remains linked too.
  const nonPkMergedB = await invoke(b, "table.rows", {
    rdb,
    schema: "public",
    table: "cmt_nonpk",
  });
  assert.equal(nonPkMergedB.rows[0].thread_count, 1);
  const nonPkCh = await invoke(b, "dataChannel.get", {
    rdb,
    schema: "public",
    table: "cmt_nonpk",
  });
  const nonPkList = await invoke(b, "thread.listInChannel", {
    channelId: nonPkCh.channelId,
  });
  assert.equal(nonPkList.threads[0].id, nonPkComment.id);
  assert.equal(nonPkList.threads[0].row_deleted, false);

  // 3. Already-renamed historical record recovery (simulates a DB upgraded from 95da342c2513
  //    where data_pull_history recorded `id -> legacy_id` but table_row_anchors still stores `id`).
  const legacyBefore = await invoke(a, "table.rows", {
    rdb,
    schema: "public",
    table: "cmt_legacy",
    sort: { column: "id", direction: "asc" },
  });
  const legacyComment = await invoke(a, "thread.create", {
    id: postId(),
    data_channel: { rdb, schema: "public", table: "cmt_legacy" },
    row_anchor: legacyBefore.rows[0].row_anchor,
    body: "Pre-upgrade legacy PK comment",
  });
  // Also insert a stale anchor with wrong PK type (int8 vs int4) to confirm controls stay Row deleted!
  const staleThreadId = postId();
  await invoke(a, "thread.create", {
    id: staleThreadId,
    channelId: legacyComment.channelId,
    body: "Stale mismatched-type comment",
  });
  await db.insert(tableRowAnchors).values({
    threadId: staleThreadId,
    anchor: { columns: [{ name: "id", type: "int8" }], values: ["1"] },
  });
  const branchLegacy = await newBranch();
  const legacyRename = (
    await invoke(a, "table.alter", {
      rdb,
      branch: branchLegacy,
      schema: "public",
      table: "cmt_legacy",
      local_changes: [],
      column: "id",
      newName: "legacy_id",
    })
  ).changes;
  const prLegacy = await uploadPr(
    a,
    branchLegacy,
    legacyRename,
    "Legacy rename",
  );
  await approveAndMerge(prLegacy.pullRequestId, prLegacy.dataVersion);
  // Revert table_row_anchors back to old pre-upgrade column name `id` to simulate upgrading from old server!
  await db
    .update(tableRowAnchors)
    .set({ anchor: { columns: [{ name: "id", type: "int4" }], values: ["1"] } })
    .where(eq(tableRowAnchors.threadId, legacyComment.id));

  // Before refresh: read paths recover the legacy anchor via data_pull_history, while keeping stale int8 anchor Row deleted!
  const legacyRowsBeforeRefresh = await invoke(b, "table.rows", {
    rdb,
    schema: "public",
    table: "cmt_legacy",
    sort: { column: "legacy_id", direction: "asc" },
  });
  assert.equal(legacyRowsBeforeRefresh.rows[0].thread_count, 1);
  assert.equal(legacyRowsBeforeRefresh.rows[1].thread_count, 0);
  const legacyListBeforeRefresh = await invoke(b, "thread.listInChannel", {
    channelId: legacyComment.channelId,
  });
  const recoveredView = legacyListBeforeRefresh.threads.find(
    (th) => th.id === legacyComment.id,
  );
  const staleView = legacyListBeforeRefresh.threads.find(
    (th) => th.id === staleThreadId,
  );
  assert.equal(recoveredView.row_deleted, false);
  assert.deepEqual(recoveredView.row_anchor, {
    columns: [{ name: "legacy_id", type: "int4" }],
    values: ["1"],
  });
  assert.equal(staleView.row_deleted, true);
  assert.deepEqual(staleView.row_anchor, {
    columns: [{ name: "id", type: "int8" }],
    values: ["1"],
  });
  const legacyFiltered = await invoke(b, "thread.listInChannel", {
    channelId: legacyComment.channelId,
    row_anchor: legacyRowsBeforeRefresh.rows[0].row_anchor,
  });
  assert.deepEqual(
    legacyFiltered.threads.map((th) => th.id),
    [legacyComment.id],
  );

  // After rdb.refreshStructure: table_row_anchors is persistently repaired in DB!
  await invoke(b, "rdb.refreshStructure", { rdbId: rdb });
  const [persisted] = await db
    .select({ anchor: tableRowAnchors.anchor })
    .from(tableRowAnchors)
    .where(eq(tableRowAnchors.threadId, legacyComment.id));
  assert.deepEqual(persisted.anchor, {
    columns: [{ name: "legacy_id", type: "int4" }],
    values: ["1"],
  });

  // 4. Negative controls: deleted row, PK column dropped & re-added (new attnum), PK type change, and table recreated (new OID).
  const ctrlBefore = await invoke(a, "table.rows", {
    rdb,
    schema: "public",
    table: "cmt_controls",
    sort: { column: "id", direction: "asc" },
  });
  const ctrlComment1 = await invoke(a, "thread.create", {
    id: postId(),
    data_channel: { rdb, schema: "public", table: "cmt_controls" },
    row_anchor: ctrlBefore.rows[0].row_anchor,
    body: "Control comment row 1",
  });
  const ctrlComment2 = await invoke(a, "thread.create", {
    id: postId(),
    data_channel: { rdb, schema: "public", table: "cmt_controls" },
    row_anchor: ctrlBefore.rows[1].row_anchor,
    body: "Control comment row 2",
  });
  // Delete row 1 before renaming PK -> row 1 comment stays Row deleted, row 2 stays alive!
  await pg`delete from public.cmt_controls where id = 1`;
  const branchCtrl = await newBranch();
  const ctrlRename = (
    await invoke(a, "table.alter", {
      rdb,
      branch: branchCtrl,
      schema: "public",
      table: "cmt_controls",
      local_changes: [],
      column: "id",
      newName: "ctrl_id",
    })
  ).changes;
  const prCtrl = await uploadPr(a, branchCtrl, ctrlRename, "Rename ctrl PK");
  await approveAndMerge(prCtrl.pullRequestId, prCtrl.dataVersion);

  const ctrlRowsAfterDel = await invoke(b, "table.rows", {
    rdb,
    schema: "public",
    table: "cmt_controls",
  });
  assert.equal(ctrlRowsAfterDel.rows.length, 1);
  assert.equal(ctrlRowsAfterDel.rows[0].values.ctrl_id, "2");
  assert.equal(ctrlRowsAfterDel.rows[0].thread_count, 1);
  const ctrlThreadsAfterDel = await invoke(b, "thread.listInChannel", {
    channelId: ctrlComment1.channelId,
  });
  assert.equal(
    ctrlThreadsAfterDel.threads.find((th) => th.id === ctrlComment1.id)
      .row_deleted,
    true,
  );
  assert.equal(
    ctrlThreadsAfterDel.threads.find((th) => th.id === ctrlComment2.id)
      .row_deleted,
    false,
  );

  // Control: drop PK column & add a brand-new PK column with a new attnum (NOT a rename) -> Row deleted!
  await pg.begin(async (tx) => {
    await tx`alter table public.cmt_controls drop constraint cmt_controls_pkey`;
    await tx`alter table public.cmt_controls drop column ctrl_id`;
    await tx`alter table public.cmt_controls add column fresh_id int not null default 2 primary key`;
  });
  await invoke(b, "rdb.refreshStructure", { rdbId: rdb });
  const ctrlRowsAfterDropAdd = await invoke(b, "table.rows", {
    rdb,
    schema: "public",
    table: "cmt_controls",
  });
  assert.equal(ctrlRowsAfterDropAdd.rows[0].thread_count, 0);
  const ctrlThreadsAfterDropAdd = await invoke(b, "thread.listInChannel", {
    channelId: ctrlComment1.channelId,
  });
  assert.equal(
    ctrlThreadsAfterDropAdd.threads.find((th) => th.id === ctrlComment2.id)
      .row_deleted,
    true,
  );

  // Control: drop table and recreate with a different PK column name (new OID) -> Row deleted!
  await pg.begin(async (tx) => {
    await tx`drop table public.cmt_controls`;
    await tx`set local role ws_sql_writer`;
    await tx`create table public.cmt_controls (reborn_id int primary key, name text not null)`;
    await tx`insert into public.cmt_controls values (2, 'Reborn')`;
  });
  await invoke(b, "rdb.refreshStructure", { rdbId: rdb });
  const ctrlRowsReborn = await invoke(b, "table.rows", {
    rdb,
    schema: "public",
    table: "cmt_controls",
  });
  assert.equal(ctrlRowsReborn.rows[0].thread_count, 0);
  const ctrlThreadsReborn = await invoke(b, "thread.listInChannel", {
    channelId: ctrlComment1.channelId,
  });
  assert.equal(
    ctrlThreadsReborn.threads.find((th) => th.id === ctrlComment2.id)
      .row_deleted,
    true,
  );

  // 5. Composite PK swap (a <-> b) and direct apply (require_review: false)
  await pg.begin(async (tx) => {
    await tx`set local role ws_sql_writer`;
    await tx`create table public.cmt_swap (a int not null, b text not null, note text, primary key (a, b))`;
    await tx`insert into public.cmt_swap values (10, 'left', 'RowA')`;
  });
  await track("public", "cmt_swap");
  const swapBefore = await invoke(a, "table.rows", {
    rdb,
    schema: "public",
    table: "cmt_swap",
  });
  const swapComment = await invoke(a, "thread.create", {
    id: postId(),
    data_channel: { rdb, schema: "public", table: "cmt_swap" },
    row_anchor: swapBefore.rows[0].row_anchor,
    body: "Composite PK swap comment",
  });
  await db
    .update(builtinRdbSettings)
    .set({ requireReview: false })
    .where(eq(builtinRdbSettings.workspaceId, rdb));
  const swapTarget = uuid7();
  const s1 = (
    await invoke(a, "table.alter", {
      rdb,
      branch: "original",
      schema: "public",
      table: "cmt_swap",
      local_changes: [],
      column: "a",
      newName: "tmp_a",
    })
  ).changes.map((c) => stampChange(a, c, 1, swapTarget));
  const s2 = (
    await invoke(a, "table.alter", {
      rdb,
      branch: "original",
      schema: "public",
      table: "cmt_swap",
      local_changes: s1,
      column: "b",
      newName: "a",
    })
  ).changes.map((c) => stampChange(a, c, 2, swapTarget));
  const s3 = (
    await invoke(a, "table.alter", {
      rdb,
      branch: "original",
      schema: "public",
      table: "cmt_swap",
      local_changes: [...s1, ...s2],
      column: "tmp_a",
      newName: "b",
    })
  ).changes.map((c) => stampChange(a, c, 3, swapTarget));
  const swapChanges = [...s1, ...s2, ...s3];
  const swapPreview = await invoke(a, "table.rows", {
    rdb,
    branch: "original",
    schema: "public",
    table: "cmt_swap",
    includeEditSource: true,
    local_changes: swapChanges,
  });
  assert.equal(swapPreview.rows[0].thread_count, 1);
  assert.deepEqual(
    swapPreview.rows[0].row_anchor,
    swapBefore.rows[0].row_anchor,
  );
  const directRes = await invoke(a, "data.apply", {
    rdb,
    requestId: uuid7(),
    dataChanges: swapChanges,
  });
  assert.equal(directRes.state, "applied");
  const swapAfter = await invoke(b, "table.rows", {
    rdb,
    schema: "public",
    table: "cmt_swap",
  });
  assert.equal(swapAfter.rows[0].thread_count, 1);
  assert.deepEqual(swapAfter.rows[0].row_anchor, {
    columns: [
      { name: "b", type: "int4" },
      { name: "a", type: "text" },
    ],
    values: ["10", "left"],
  });
  const swapList = await invoke(b, "thread.listInChannel", {
    channelId: swapComment.channelId,
    row_anchor: swapAfter.rows[0].row_anchor,
  });
  assert.equal(swapList.threads.length, 1);
  assert.equal(swapList.threads[0].id, swapComment.id);
  assert.equal(swapList.threads[0].row_deleted, false);
});

test("d2/d4: table and schema renames preserve row comment counts on branch and follow DC-05 occupied-destination rules on merge", async (t) => {
  const env = await setupWorkspace(t);
  const {
    pg,
    rdb,
    a,
    b,
    invoke,
    newBranch,
    track,
    stampChange,
    uploadPr,
    approveAndMerge,
  } = env;

  await pg.begin(async (tx) => {
    await tx`set local role ws_sql_writer`;
    await tx`create table public.cmt_tbl (id int primary key, name text not null)`;
    await tx`insert into public.cmt_tbl values (1, 'Alpha'), (2, 'Beta')`;
    await tx`create table public.cmt_occupied_src (id int primary key, name text not null)`;
    await tx`insert into public.cmt_occupied_src values (1, 'SrcRow')`;
    await tx`create table public.cmt_occupied_dst (id int primary key, name text not null)`;
    await tx`insert into public.cmt_occupied_dst values (1, 'DstRow')`;
    await tx`create schema s_cmt`;
    await tx`create table s_cmt.orders (id int primary key, name text not null)`;
    await tx`insert into s_cmt.orders values (1, 'OrderAlpha')`;
  });
  for (const [s, tbl] of [
    ["public", "cmt_tbl"],
    ["public", "cmt_occupied_src"],
    ["public", "cmt_occupied_dst"],
    ["s_cmt", "orders"],
  ])
    await track(s, tbl);

  // Create existing row comments on cmt_tbl, cmt_occupied_src, cmt_occupied_dst, and s_cmt.orders
  const tblRow1 = (
    await invoke(a, "table.rows", {
      rdb,
      schema: "public",
      table: "cmt_tbl",
      sort: { column: "id", direction: "asc" },
    })
  ).rows[0].row_anchor;
  const tblComment = await invoke(a, "thread.create", {
    id: postId(),
    data_channel: { rdb, schema: "public", table: "cmt_tbl" },
    row_anchor: tblRow1,
    body: "d2 row 1 comment",
  });

  const occSrcAnchor = (
    await invoke(a, "table.rows", {
      rdb,
      schema: "public",
      table: "cmt_occupied_src",
    })
  ).rows[0].row_anchor;
  const occSrcComment = await invoke(a, "thread.create", {
    id: postId(),
    data_channel: { rdb, schema: "public", table: "cmt_occupied_src" },
    row_anchor: occSrcAnchor,
    body: "occupied source comment",
  });
  const occDstAnchor = (
    await invoke(a, "table.rows", {
      rdb,
      schema: "public",
      table: "cmt_occupied_dst",
    })
  ).rows[0].row_anchor;
  const occDstComment = await invoke(a, "thread.create", {
    id: postId(),
    data_channel: { rdb, schema: "public", table: "cmt_occupied_dst" },
    row_anchor: occDstAnchor,
    body: "occupied destination retained comment",
  });
  // Drop destination table while retaining its discussion channel (DC-05)
  await pg`drop table public.cmt_occupied_dst`;
  await invoke(b, "rdb.refreshStructure", { rdbId: rdb });

  const schemaRow1 = (
    await invoke(a, "table.rows", {
      rdb,
      schema: "s_cmt",
      table: "orders",
    })
  ).rows[0].row_anchor;
  const schemaComment = await invoke(a, "thread.create", {
    id: postId(),
    data_channel: { rdb, schema: "s_cmt", table: "orders" },
    row_anchor: schemaRow1,
    body: "d4 row 1 comment",
  });

  // d2: Table rename (vacant destination) + occupied destination (DC-05)
  const branchD2 = await newBranch();
  const renTbl = (
    await invoke(a, "table.rename", {
      rdb,
      branch: branchD2,
      schema: "public",
      table: "cmt_tbl",
      local_changes: [],
      newName: "cmt_tbl_renamed",
    })
  ).changes.map((c) => stampChange(a, c, 1));
  const renOcc = (
    await invoke(a, "table.rename", {
      rdb,
      branch: branchD2,
      schema: "public",
      table: "cmt_occupied_src",
      local_changes: renTbl,
      newName: "cmt_occupied_dst",
    })
  ).changes.map((c) => stampChange(a, c, 2));
  const d2Changes = [...renTbl, ...renOcc];

  // A (local): both renamed tables show original table's row comment count before merge
  const d2LocalA = await invoke(a, "table.rows", {
    rdb,
    branch: branchD2,
    schema: "public",
    table: "cmt_tbl_renamed",
    local_changes: d2Changes,
    sort: { column: "id", direction: "asc" },
  });
  assert.equal(d2LocalA.rows[0].thread_count, 1);
  assert.equal(d2LocalA.rows[1].thread_count, 0);
  assert.deepEqual(d2LocalA.rows[0].row_anchor, tblRow1);

  const occLocalA = await invoke(a, "table.rows", {
    rdb,
    branch: branchD2,
    schema: "public",
    table: "cmt_occupied_dst",
    local_changes: d2Changes,
  });
  assert.equal(occLocalA.rows[0].thread_count, 1);

  // Upload PR -> B (open PR) sees the same thread_count: 1
  const prD2 = await uploadPr(a, branchD2, d2Changes, "Rename tables");
  const d2PrB = await invoke(b, "table.rows", {
    rdb,
    branch: branchD2,
    schema: "public",
    table: "cmt_tbl_renamed",
    local_changes: [],
    sort: { column: "id", direction: "asc" },
  });
  assert.equal(d2PrB.rows[0].thread_count, 1);
  assert.equal(d2PrB.rows[1].thread_count, 0);

  // Merge -> vacant destination follows channel; occupied destination retains its own channel (DC-05)
  await approveAndMerge(prD2.pullRequestId, prD2.dataVersion);
  const d2MergedB = await invoke(b, "table.rows", {
    rdb,
    schema: "public",
    table: "cmt_tbl_renamed",
    sort: { column: "id", direction: "asc" },
  });
  assert.equal(d2MergedB.rows[0].thread_count, 1);
  const d2Ch = await invoke(b, "dataChannel.get", {
    rdb,
    schema: "public",
    table: "cmt_tbl_renamed",
  });
  assert.equal(d2Ch.channelId, tblComment.channelId);
  const d2List = await invoke(b, "thread.listInChannel", {
    channelId: d2Ch.channelId,
    row_anchor: d2MergedB.rows[0].row_anchor,
  });
  assert.equal(d2List.threads[0].id, tblComment.id);
  assert.equal(d2List.threads[0].row_deleted, false);

  const occDstCh = await invoke(b, "dataChannel.get", {
    rdb,
    schema: "public",
    table: "cmt_occupied_dst",
  });
  assert.equal(occDstCh.channelId, occDstComment.channelId);
  const occDstList = await invoke(b, "thread.listInChannel", {
    channelId: occDstCh.channelId,
  });
  assert.deepEqual(
    occDstList.threads.map((th) => th.id),
    [occDstComment.id],
  );
  const occSrcList = await invoke(b, "thread.listInChannel", {
    channelId: occSrcComment.channelId,
  });
  assert.deepEqual(
    occSrcList.threads.map((th) => th.id),
    [occSrcComment.id],
  );

  // d4: Schema rename (s_cmt -> s_cmt_v2)
  const branchD4 = await newBranch();
  const renSchema = (
    await invoke(a, "schema.rename", {
      rdb,
      branch: branchD4,
      schema: "s_cmt",
      newName: "s_cmt_v2",
      local_changes: [],
    })
  ).changes.map((c) => stampChange(a, c, 1));

  const d4LocalA = await invoke(a, "table.rows", {
    rdb,
    branch: branchD4,
    schema: "s_cmt_v2",
    table: "orders",
    local_changes: renSchema,
  });
  assert.equal(d4LocalA.rows[0].thread_count, 1);
  assert.deepEqual(d4LocalA.rows[0].row_anchor, schemaRow1);

  const prD4 = await uploadPr(a, branchD4, renSchema, "Rename schema");
  const d4PrB = await invoke(b, "table.rows", {
    rdb,
    branch: branchD4,
    schema: "s_cmt_v2",
    table: "orders",
    local_changes: [],
  });
  assert.equal(d4PrB.rows[0].thread_count, 1);

  await approveAndMerge(prD4.pullRequestId, prD4.dataVersion);
  const d4MergedB = await invoke(b, "table.rows", {
    rdb,
    schema: "s_cmt_v2",
    table: "orders",
  });
  assert.equal(d4MergedB.rows[0].thread_count, 1);
  const d4Ch = await invoke(b, "dataChannel.get", {
    rdb,
    schema: "s_cmt_v2",
    table: "orders",
  });
  assert.equal(d4Ch.channelId, schemaComment.channelId);
  const d4List = await invoke(b, "thread.listInChannel", {
    channelId: d4Ch.channelId,
    row_anchor: d4MergedB.rows[0].row_anchor,
  });
  assert.equal(d4List.threads[0].id, schemaComment.id);
  assert.equal(d4List.threads[0].row_deleted, false);
});

test("d1: renamed product FK column preserves reference chips on local branch, open PR, and merge while respecting permissions and same-name reuse", async (t) => {
  const env = await setupWorkspace(t);
  const {
    db,
    pg,
    rdb,
    a,
    b,
    invoke,
    newBranch,
    track,
    stampChange,
    uploadPr,
    approveAndMerge,
  } = env;

  // Create a private project visible only to Author (not Reader) to verify DB-13 permission enforcement after rename.
  const secretProjectId = randomUUID();
  await db.insert(projects).values({
    id: secretProjectId,
    workspaceId: rdb,
    name: "SecretProj",
    identifier: "SEC",
    lastIssueNumber: 0,
    visibility: "private",
    repository: "test/secret",
    repositoryId: "2",
    defaultBranch: "main",
  });
  await db
    .insert(projectMembers)
    .values({ projectId: secretProjectId, userId: a.id, role: "member" });

  await pg.begin(async (tx) => {
    await tx`set local role ws_sql_writer`;
    await tx`create table public.fk_items (
      id int primary key,
      title text not null,
      owner_id text references work_system_ref.members(id) on delete set null,
      proj_id text references work_system_ref.projects(id) on delete set null,
      note text
    )`;
    await tx`insert into public.fk_items values
      (1, 'Task A', ${a.id}, ${secretProjectId}, 'plain text'),
      (2, 'Task B', ${b.id}, null, 'second text')`;
  });
  await track("public", "fk_items");

  const orig = await invoke(a, "table.rows", {
    rdb,
    schema: "public",
    table: "fk_items",
    sort: { column: "id", direction: "asc" },
  });
  assert.equal(orig.rows[0].references?.owner_id?.state, "visible");
  assert.equal(orig.rows[0].references?.owner_id?.label, "Author");
  assert.equal(orig.rows[0].references?.proj_id?.state, "visible");
  assert.equal(orig.rows[0].references?.proj_id?.label, "SecretProj");

  const branch1 = await newBranch();
  const target = uuid7();
  const c1 = (
    await invoke(a, "table.alter", {
      rdb,
      branch: branch1,
      schema: "public",
      table: "fk_items",
      local_changes: [],
      column: "owner_id",
      newName: "assignee_id",
    })
  ).changes.map((c) => stampChange(a, c, 1, target));
  // Reuse the vacated name `owner_id` for a non-FK column `note`!
  const c2 = (
    await invoke(a, "table.alter", {
      rdb,
      branch: branch1,
      schema: "public",
      table: "fk_items",
      local_changes: c1,
      column: "note",
      newName: "owner_id",
    })
  ).changes.map((c) => stampChange(a, c, 2, target));
  const c3 = (
    await invoke(a, "table.alter", {
      rdb,
      branch: branch1,
      schema: "public",
      table: "fk_items",
      local_changes: [...c1, ...c2],
      column: "proj_id",
      newName: "project_ref",
    })
  ).changes.map((c) => stampChange(a, c, 3, target));
  const localChanges = [...c1, ...c2, ...c3];

  // A (local): assignee_id and project_ref carry references; reused non-FK owner_id does NOT!
  const localA = await invoke(a, "table.rows", {
    rdb,
    branch: branch1,
    schema: "public",
    table: "fk_items",
    local_changes: localChanges,
    sort: { column: "id", direction: "asc" },
  });
  assert.equal(localA.rows[0].values.assignee_id, a.id);
  assert.equal(localA.rows[0].values.owner_id, "plain text");
  assert.equal(localA.rows[0].references?.assignee_id?.state, "visible");
  assert.equal(localA.rows[0].references?.assignee_id?.label, "Author");
  assert.equal(localA.rows[0].references?.project_ref?.state, "visible");
  assert.equal(localA.rows[0].references?.project_ref?.label, "SecretProj");
  assert.equal(localA.rows[0].references?.owner_id, undefined);
  assert.equal(localA.rows[1].references?.assignee_id?.label, "Reader");

  // Upload to PR -> Member B sees Author/Reader on assignee_id, and `restricted` on SecretProj project_ref (DB-13)!
  const pr = await uploadPr(a, branch1, localChanges, "Rename product FKs");
  const prB = await invoke(b, "table.rows", {
    rdb,
    branch: branch1,
    schema: "public",
    table: "fk_items",
    local_changes: [],
    sort: { column: "id", direction: "asc" },
  });
  assert.equal(prB.rows[0].references?.assignee_id?.state, "visible");
  assert.equal(prB.rows[0].references?.assignee_id?.label, "Author");
  assert.equal(prB.rows[0].references?.project_ref?.state, "restricted");
  assert.equal(prB.rows[0].references?.owner_id, undefined);
  assert.equal(prB.rows[1].references?.assignee_id?.label, "Reader");

  // Approve & merge -> post-merge original preserves references on assignee_id and project_ref
  await approveAndMerge(pr.pullRequestId, pr.dataVersion);
  const mergedB = await invoke(b, "table.rows", {
    rdb,
    schema: "public",
    table: "fk_items",
    sort: { column: "id", direction: "asc" },
  });
  assert.equal(mergedB.rows[0].references?.assignee_id?.state, "visible");
  assert.equal(mergedB.rows[0].references?.assignee_id?.label, "Author");
  assert.equal(mergedB.rows[0].references?.project_ref?.state, "restricted");
  assert.equal(mergedB.rows[0].references?.owner_id, undefined);
});

test("d5: renamed user FK column and referencing table update entity.list, entity.get, and entityLink Show all across local branch, open PR, and merge", async (t) => {
  const env = await setupWorkspace(t);
  const {
    pg,
    rdb,
    a,
    b,
    invoke,
    newBranch,
    track,
    stampChange,
    uploadPr,
    approveAndMerge,
  } = env;

  await pg.begin(async (tx) => {
    await tx`set local role ws_sql_writer`;
    await tx`create table public.customers (id int primary key, name text not null)`;
    await tx`insert into public.customers values (7, 'Ada'), (8, 'Grace')`;
    await tx`create table public.orders (
      id int primary key,
      customer_id int references public.customers(id),
      note text
    )`;
    await tx`insert into public.orders values (1, 7, 'first'), (2, 8, 'second')`;
    await tx`create schema s_ord`;
    await tx`create table s_ord.invoices (
      id int primary key,
      customer_id int references public.customers(id),
      memo text
    )`;
    await tx`insert into s_ord.invoices values (10, 7, 'inv-1')`;
  });
  for (const [s, tbl] of [
    ["public", "customers"],
    ["public", "orders"],
    ["s_ord", "invoices"],
  ])
    await track(s, tbl);

  // Define and merge Entity `customer` on public.customers(id)
  const branchEnt = await newBranch();
  const saveEnt = (
    await invoke(a, "entity.save", {
      rdb,
      branch: branchEnt,
      local_changes: [],
      name: "customer",
      definition: {
        display_name: "Customer",
        description: "",
        synonyms: [],
        key_schema: "public",
        key_table: "customers",
        key_columns: ["id"],
        label_column: "name",
      },
    })
  ).changes;
  const prEnt = await uploadPr(a, branchEnt, saveEnt, "Define customer entity");
  await approveAndMerge(prEnt.pullRequestId, prEnt.dataVersion);

  const baselineList = await invoke(b, "entity.list", {
    rdb,
    includeManualLinks: true,
  });
  const customerEntity = baselineList.entities.find(
    (e) => e.name === "customer",
  );
  assert.ok(customerEntity);
  assert.deepEqual(
    customerEntity.links.map((l) => [l.schema_name, l.table_name, l.columns]),
    [
      ["public", "orders", ["customer_id"]],
      ["s_ord", "invoices", ["customer_id"]],
    ],
  );

  // On Issue branch:
  // 1) Rename orders.customer_id -> buyer_id
  // 2) Reuse vacated name orders.note -> customer_id (non-FK!)
  // 3) Rename orders -> sales_orders
  // 4) Rename schema s_ord -> s_ord_v2 (referencing table moves schemas)
  const branchD5 = await newBranch();
  const ordersTarget = uuid7();
  const r1 = (
    await invoke(a, "table.alter", {
      rdb,
      branch: branchD5,
      schema: "public",
      table: "orders",
      local_changes: [],
      column: "customer_id",
      newName: "buyer_id",
    })
  ).changes.map((c) => stampChange(a, c, 1, ordersTarget));
  const r2 = (
    await invoke(a, "table.alter", {
      rdb,
      branch: branchD5,
      schema: "public",
      table: "orders",
      local_changes: r1,
      column: "note",
      newName: "customer_id",
    })
  ).changes.map((c) => stampChange(a, c, 2, ordersTarget));
  const r3 = (
    await invoke(a, "table.rename", {
      rdb,
      branch: branchD5,
      schema: "public",
      table: "orders",
      local_changes: [...r1, ...r2],
      newName: "sales_orders",
    })
  ).changes.map((c) => stampChange(a, c, 3, ordersTarget));
  const r4 = (
    await invoke(a, "schema.rename", {
      rdb,
      branch: branchD5,
      schema: "s_ord",
      newName: "s_ord_v2",
      local_changes: [...r1, ...r2, ...r3],
    })
  ).changes.map((c) => stampChange(a, c, 4));
  const localChanges = [...r1, ...r2, ...r3, ...r4];

  const checkBranch = async (who, changes) => {
    const listed = await invoke(who, "entity.list", {
      rdb,
      branch: branchD5,
      local_changes: changes,
      includeManualLinks: true,
    });
    const ent = listed.entities.find((e) => e.name === "customer");
    assert.deepEqual(ent.links, [
      {
        kind: "foreign_key",
        schema_name: "public",
        table_name: "sales_orders",
        columns: ["buyer_id"],
      },
      {
        kind: "foreign_key",
        schema_name: "s_ord_v2",
        table_name: "invoices",
        columns: ["customer_id"],
      },
    ]);

    const detail = await invoke(who, "entity.get", {
      rdb,
      entity: "customer",
      entityId: customerEntity.id,
      key: ["7"],
      branch: branchD5,
      local_changes: changes,
      includeManualLinks: true,
    });
    assert.equal(detail.state, "ready");
    assert.equal(detail.row.values.name, "Ada");
    assert.equal(detail.linked.length, 2);
    assert.equal(detail.linked[0].table_name, "sales_orders");
    assert.deepEqual(detail.linked[0].column_groups, [["buyer_id"]]);
    assert.deepEqual(
      detail.linked[0].rows.map((r) => r.values),
      [{ id: "1", buyer_id: "7", customer_id: "first" }],
    );
    assert.equal(detail.linked[1].schema_name, "s_ord_v2");
    assert.equal(detail.linked[1].table_name, "invoices");
    assert.deepEqual(detail.linked[1].column_groups, [["customer_id"]]);
    assert.equal(detail.linked[1].rows[0].values.id, "10");

    const showAll = await invoke(who, "table.rows", {
      rdb,
      branch: branchD5,
      schema: "public",
      table: "sales_orders",
      local_changes: changes,
      entityLink: {
        entity: "customer",
        entityId: customerEntity.id,
        key: ["7"],
      },
    });
    assert.equal(showAll.rows.length, 1);
    assert.equal(showAll.rows[0].values.buyer_id, "7");
  };

  // A (local device)
  await checkBranch(a, localChanges);

  // Upload to PR -> B (open PR, no local changes)
  const prD5 = await uploadPr(a, branchD5, localChanges, "Rename user FK");
  await checkBranch(b, []);

  // Merge -> post-merge original
  await approveAndMerge(prD5.pullRequestId, prD5.dataVersion);
  const mergedList = await invoke(b, "entity.list", {
    rdb,
    includeManualLinks: true,
  });
  assert.deepEqual(
    mergedList.entities.find((e) => e.name === "customer").links,
    [
      {
        kind: "foreign_key",
        schema_name: "public",
        table_name: "sales_orders",
        columns: ["buyer_id"],
      },
      {
        kind: "foreign_key",
        schema_name: "s_ord_v2",
        table_name: "invoices",
        columns: ["customer_id"],
      },
    ],
  );
  const mergedDetail = await invoke(b, "entity.get", {
    rdb,
    entity: "customer",
    entityId: customerEntity.id,
    key: ["7"],
    branch: "original",
    local_changes: [],
    includeManualLinks: true,
  });
  assert.equal(mergedDetail.state, "ready");
  assert.equal(mergedDetail.linked.length, 2);
  assert.equal(mergedDetail.linked[0].table_name, "sales_orders");
  assert.deepEqual(mergedDetail.linked[0].column_groups, [["buyer_id"]]);
  assert.equal(mergedDetail.linked[0].rows[0].values.buyer_id, "7");
  assert.equal(mergedDetail.linked[1].schema_name, "s_ord_v2");
  assert.equal(mergedDetail.linked[1].table_name, "invoices");
});
