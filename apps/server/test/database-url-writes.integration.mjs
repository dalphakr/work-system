import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openDatabase } from "@work-system/db/connection";
import { trackOriginalTables } from "@work-system/db/original-row-edits";
import { members, models, workspaces } from "@work-system/db/schema/account";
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
import { generationWriteOverlay } from "@work-system/db/write-overlay";
import { eq, sql } from "drizzle-orm";
import { makeRegistry } from "../src/commands.ts";
import { QueryRuntime } from "../src/modules/structured-data/query.ts";
import { listenToCommands } from "./command-http.fixture.mjs";
import { signup } from "./directory-session.fixture.mjs";

const postgresMod = createRequire(
  new URL("../../../packages/db/package.json", import.meta.url),
)("postgres");
const postgres = postgresMod.default ?? postgresMod;

const dbSqlDir = new URL("../../../packages/db/sql/", import.meta.url);
const readDbSql = (name) => readFile(new URL(name, dbSqlDir), "utf8");

function uuid7() {
  const hex = randomUUID().replaceAll("-", "");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-7${hex.slice(13, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

function recorded(change, memberId, targetId, seq) {
  const { branch: _, ...rest } = change;
  return {
    ...rest,
    id: uuid7(),
    version: 1,
    seq,
    targetId,
    recordedBy: memberId,
    recordedAgent: null,
    recordedAt: new Date().toISOString(),
  };
}

function recordedRow(change, memberId, targetId, seq) {
  const { branch: _, primaryKey: pkNames, ...rest } = change;
  const source = change.op === "insert" ? change.after : change.before;
  const primaryKey =
    Array.isArray(pkNames) && pkNames.length
      ? Object.fromEntries(pkNames.map((k) => [k, source[k]]))
      : change.rowKey
        ? Object.fromEntries(
            change.rowKey.columns.map((c, i) => [
              c.name,
              (change.op === "insert"
                ? change.rowKey.newValues
                : change.rowKey.oldValues)[i],
            ]),
          )
        : undefined;
  const newPrimaryKey =
    change.op === "update" && change.rowKey
      ? Object.fromEntries(
          change.rowKey.columns.map((c, i) => [
            c.name,
            change.rowKey.newValues[i],
          ]),
        )
      : undefined;
  return {
    targetKind: "table",
    ...rest,
    ...(primaryKey ? { primaryKey } : {}),
    ...(newPrimaryKey ? { newPrimaryKey } : {}),
    id: uuid7(),
    version: 1,
    seq,
    targetId,
    recordedBy: memberId,
    recordedAgent: null,
    recordedAt: new Date().toISOString(),
  };
}

test("DATABASE_URL mode supports two-member HTTP table create, row CRUD, structure preview, PR merge, original apply, history revert, P-279 tracking and DB-15 pause/resume", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "ws-srv-dburl-"));
  const overlayDir = await mkdtemp(join(tmpdir(), "ws-srv-dburl-ov-"));
  let pgHost, ext, runtime, overlay, admin, dba;
  const lifetime = new AbortController();
  const prevSandbox = process.env.WORK_SYSTEM_SQL_SANDBOX_PASSWORD;
  t.after(async () => {
    if (prevSandbox === undefined)
      delete process.env.WORK_SYSTEM_SQL_SANDBOX_PASSWORD;
    else process.env.WORK_SYSTEM_SQL_SANDBOX_PASSWORD = prevSandbox;
    lifetime.abort();
    await runtime?.drainForMaintenance();
    await overlay?.close();
    await ext?.close();
    await dba?.end({ timeout: 5 });
    await admin?.end({ timeout: 5 });
    await pgHost?.close();
    await rm(overlayDir, { recursive: true, force: true });
    await rm(dir, { recursive: true, force: true });
  });

  // Boot an isolated PostgreSQL 18 cluster as an external Postgres database.
  pgHost = await openDatabase(dir);
  const [pg] = await pgHost.db.execute(sql`select inet_server_port() as port`);
  const superPass = await readFile(join(dir, "postgres.secret"), "utf8");
  const baseUrl = `postgres://work_system:${superPass}@127.0.0.1:${pg.port}`;
  admin = postgres(`${baseUrl}/postgres`, { max: 1, onnotice: () => {} });
  await admin`drop owned by ws_sql_reader`;
  await admin`drop owned by ws_sql_writer`;
  await admin`drop role ws_sql_sandbox, ws_sql_reader, ws_sql_writer`;

  const productPass = randomBytes(24).toString("hex");
  const sandboxPass = randomBytes(24).toString("hex");
  await admin.unsafe(`create role ext_product login password '${productPass}'`);
  await admin`create database ext_app owner ext_product`;
  dba = postgres(`${baseUrl}/ext_app`, { max: 3, onnotice: () => {} });

  const guardSql = await readDbSql("release-guard.sql");
  const rolesSql = await readDbSql("user-sql-roles.sql");
  const pauseSql = await readDbSql("external-read-pause.sql");
  const resumeSql = await readDbSql("external-read-resume.sql");
  const trackingSql = await readDbSql("original-row-tracking.sql");

  await dba`create schema work_system_internal authorization ext_product`;
  await dba`revoke create on schema public from public`;
  await dba`grant create on schema public to ext_product`;
  await dba.begin(async (tx) => {
    await tx`set local work_system.release = 'dba-install'`;
    await tx.unsafe(guardSql).simple();
  });

  process.env.WORK_SYSTEM_SQL_SANDBOX_PASSWORD = sandboxPass;
  const extUrl = `postgres://ext_product:${productPass}@127.0.0.1:${pg.port}/ext_app`;
  ext = await openDatabase(dir, extUrl, {
    externalProductRelease: "a".repeat(40),
  });
  assert.equal(ext.userSql.externalReads, true);

  // Start with empty workspaceId to exercise dynamic binding after workspace creation!
  runtime = new QueryRuntime(
    ext.userSql,
    "",
    { externalReads: true },
    lifetime.signal,
  );
  overlay = generationWriteOverlay(overlayDir);
  const secret = randomBytes(32).toString("hex");
  const registry = makeRegistry(ext.userSql.available, runtime, overlay);
  const { invoke } = await listenToCommands(t, ext.db, registry, secret);

  const wsId = randomUUID();
  const projectId = randomUUID();
  const channelId = randomUUID();
  const issue1 = randomUUID();
  const issue2 = randomUUID();
  await ext.db.insert(workspaces).values({ id: wsId, name: "External App" });
  const a = await signup(ext, "OwnerA", wsId, secret);
  const b = await signup(ext, "ReviewerB", wsId, secret);
  await ext.db
    .update(members)
    .set({ role: "owner" })
    .where(eq(members.id, a.id));
  await ext.db.insert(models).values({
    workspaceId: wsId,
    creatorId: a.id,
    modelId: "fixture",
    alias: "Local",
    baseUrl: "http://localhost",
    secret: "",
    keyLast4: "",
  });
  await ext.db.insert(projects).values({
    id: projectId,
    workspaceId: wsId,
    name: "Core",
    identifier: "CORE",
    lastIssueNumber: 2,
    visibility: "public",
    repository: "test/core",
    repositoryId: "1",
    defaultBranch: "main",
  });
  await ext.db.insert(channels).values({
    id: channelId,
    workspaceId: wsId,
    creatorId: a.id,
    type: "project",
    projectId,
    name: "General",
  });
  for (const [id, num, title] of [
    [issue1, 1, "Create items table"],
    [issue2, 2, "Edit items rows and schema"],
  ]) {
    await ext.db.insert(threads).values({
      id,
      isPrivate: false,
      rootId: id,
      path: [],
      authorId: a.id,
      channelId,
      body: title,
    });
    await ext.db
      .insert(projectIssues)
      .values({ threadId: id, projectId, number: num, title });
  }
  await ext.db.insert(projectMembers).values([
    { projectId, userId: a.id, role: "owner" },
    { projectId, userId: b.id, role: "member" },
  ]);
  await ext.db.insert(channelMembers).values([
    { channelId, userId: a.id },
    { channelId, userId: b.id },
  ]);
  await invoke(b, "rdb.join", { rdbId: wsId });

  // 1. Before DBA runs user-sql-roles.sql -> 503 sql_setup_required.
  const refreshBefore = await invoke(a, "rdb.refreshStructure", {
    rdbId: wsId,
  });
  assert.equal(refreshBefore.sql_setup_required, true);
  await assert.rejects(
    invoke(a, "data.query", {
      rdb: "workspace",
      query_id: uuid7(),
      sql: "select 1",
      branch: "original",
    }),
    { code: "sql_setup_required", status: 503 },
  );
  await assert.rejects(
    invoke(a, "table.create", {
      rdb: "workspace",
      schema: "public",
      table: "items",
      branch: issue1,
      local_changes: [],
      description: "",
      columns: [
        {
          name: "id",
          type: "bigint",
          defaultValue: "generated by default as identity",
          nullable: false,
          primaryKey: true,
        },
        { name: "name", type: "text", nullable: false },
      ],
    }),
    { code: "sql_setup_required", status: 503 },
  );

  // 2. DBA runs user-sql-roles.sql + sets sandbox password.
  await dba.begin(async (tx) => {
    await tx`set local work_system.release = 'dba-install'`;
    await tx.unsafe(rolesSql).simple();
    await tx.unsafe(`alter role ws_sql_sandbox password '${sandboxPass}'`);
  });
  const refreshAfter = await invoke(a, "rdb.refreshStructure", { rdbId: wsId });
  assert.equal(refreshAfter.sql_setup_required, false);
  const q1 = await invoke(a, "data.query", {
    rdb: "workspace",
    query_id: uuid7(),
    sql: "select 1 as n",
    branch: "original",
  });
  assert.deepEqual(q1.rows, [["1"]]);

  // 3. Table create -> row insert on new table -> Issue preview -> PR approve & merge (two members).
  const tableTargetId = uuid7();
  const tc = await invoke(a, "table.create", {
    rdb: "workspace",
    schema: "public",
    table: "items",
    branch: issue1,
    local_changes: [],
    description: "Tracked items",
    columns: [
      {
        name: "id",
        type: "bigint",
        defaultValue: "generated by default as identity",
        nullable: false,
        primaryKey: true,
      },
      { name: "name", type: "text", nullable: false },
    ],
  });
  const createChange = recorded(tc.changes[0], a.id, tableTargetId, 1);
  const createdTable = {
    id: createChange.id,
    version: createChange.version,
    targetId: tableTargetId,
  };
  const ins1 = await invoke(a, "row.insert", {
    rdb: "workspace",
    schema: "public",
    table: "items",
    branch: issue1,
    local_changes: [createChange],
    createdTable,
    values: { name: "alpha" },
  });
  const ins1Change = recordedRow(ins1.changes[0], a.id, tableTargetId, 2);
  const ins2 = await invoke(a, "row.insert", {
    rdb: "workspace",
    schema: "public",
    table: "items",
    branch: issue1,
    local_changes: [createChange, ins1Change],
    createdTable,
    values: { name: "beta" },
  });
  const ins2Change = recordedRow(ins2.changes[0], a.id, tableTargetId, 3);

  // Issue table.rows preview of the staged new table + 2 rows.
  const previewNew = await invoke(a, "table.rows", {
    rdb: "workspace",
    schema: "public",
    table: "items",
    branch: issue1,
    createdTable,
    local_changes: [createChange, ins1Change, ins2Change],
  });
  assert.equal(previewNew.rows.length, 2);
  assert.deepEqual(
    previewNew.rows.map((r) => r.values.name),
    ["alpha", "beta"],
  );

  // Create data PR, Member B approves, Owner A merges.
  const pr1 = uuid7();
  await invoke(a, "thread.create", {
    id: pr1,
    parentThreadId: issue1,
    body: "Create items table with initial rows",
    pull_request: {
      draft: false,
      title: "Add items table",
      data_changes: [createChange, ins1Change, ins2Change],
    },
  });
  await invoke(b, "thread.create", {
    id: uuid7(),
    parentThreadId: pr1,
    body: "LGTM",
    review: { verdict: "approve", data_version: 1 },
  });
  const merged1 = await invoke(a, "pullRequest.merge", {
    pullRequestId: pr1,
    expectedDataVersion: 1,
  });
  assert.ok(merged1.applyId);

  // 4. Non-superuser P-279 check BEFORE DBA runs original-row-tracking.sql:
  // row_editing is "unavailable" and row.beginEdit returns DE-13 5-2 message.
  const descBeforeTrack = await invoke(a, "table.describe", {
    rdb: "workspace",
    schema: "public",
    table: "items",
  });
  assert.equal(descBeforeTrack.row_editing, "unavailable");
  const [itemMeta] = await dba`select c.oid::int as oid from pg_class c
    join pg_namespace n on n.oid=c.relnamespace where n.nspname='public' and c.relname='items'`;
  await assert.rejects(
    invoke(a, "row.beginEdit", {
      rdb: "workspace",
      schema: "public",
      table: "items",
      relationOid: itemMeta.oid,
      branch: issue2,
      local_changes: [],
      row_key: {
        kind: "primary",
        columns: [{ name: "id", type: "int8" }],
        oldValues: [{ type: "int8", text: "1" }],
      },
    }),
    (e) =>
      e.status === 409 &&
      e.message ===
        "Existing rows in this table can't be edited or deleted. Ask a database administrator to let Work System track changes to it.",
  );

  // DBA runs original-row-tracking.sql -> pending -> trackOriginalTables -> supported!
  await dba.unsafe(trackingSql).simple();
  const descPending = await invoke(a, "table.describe", {
    rdb: "workspace",
    schema: "public",
    table: "items",
  });
  assert.equal(descPending.row_editing, "pending");
  const trackPass = await trackOriginalTables(ext.db.$client);
  assert.equal(trackPass.tracked, 1);
  const descSupported = await invoke(a, "table.describe", {
    rdb: "workspace",
    schema: "public",
    table: "items",
  });
  assert.equal(descSupported.row_editing, "supported");

  // 4b. Non-public DBA schema without ws_sql_writer privileges must not 500 (42501),
  // reports DE-13 5-2 ("unavailable") / 5-1 ("unsupported"), and transitions
  // pending -> supported once DBA grants schema/table access and writer ownership.
  await dba.begin(async (tx) => {
    await tx`set local work_system.release = 'dba-install'`;
    await tx`create schema sales`;
    await tx`create table sales.customers (id int primary key, name text)`;
    await tx`insert into sales.customers values (1, 'Northwind')`;
    await tx`create table sales.deferred_items (id int primary key deferrable initially deferred, note text)`;
  });
  await invoke(a, "rdb.refreshStructure", { rdbId: wsId });
  for (const actor of [a, b]) {
    const salesUnavailable = await invoke(actor, "table.describe", {
      rdb: "workspace",
      schema: "sales",
      table: "customers",
    });
    assert.equal(salesUnavailable.row_editing, "unavailable");
    const salesUnsupported = await invoke(actor, "table.describe", {
      rdb: "workspace",
      schema: "sales",
      table: "deferred_items",
    });
    assert.equal(salesUnsupported.row_editing, "unsupported");
  }
  const [salesMeta] = await dba`select c.oid::int as oid from pg_class c
    join pg_namespace n on n.oid=c.relnamespace where n.nspname='sales' and c.relname='customers'`;
  await assert.rejects(
    invoke(a, "row.beginEdit", {
      rdb: "workspace",
      schema: "sales",
      table: "customers",
      relationOid: salesMeta.oid,
      branch: issue2,
      local_changes: [],
      row_key: {
        kind: "primary",
        columns: [{ name: "id", type: "int4" }],
        oldValues: [{ type: "int4", text: "1" }],
      },
    }),
    (e) =>
      e.status === 409 &&
      e.message ===
        "Existing rows in this table can't be edited or deleted. Ask a database administrator to let Work System track changes to it.",
  );
  const salesSkipped = await trackOriginalTables(ext.db.$client);
  assert.equal(salesSkipped.tracked, 0);
  assert.deepEqual(salesSkipped.skipped, {
    busy: 0,
    unsupported: 0,
    failed: 0,
  });
  await dba.begin(async (tx) => {
    await tx`set local work_system.release = 'dba-install'`;
    await tx`grant usage on schema sales to ws_sql_writer, ws_sql_reader`;
    await tx`alter table sales.customers owner to ws_sql_writer`;
    await tx`grant select on sales.customers to ws_sql_reader`;
  });
  for (const actor of [a, b]) {
    const salesPending = await invoke(actor, "table.describe", {
      rdb: "workspace",
      schema: "sales",
      table: "customers",
    });
    assert.equal(salesPending.row_editing, "pending");
  }
  const salesTracked = await trackOriginalTables(ext.db.$client);
  assert.equal(salesTracked.tracked, 1);
  assert.deepEqual(salesTracked.skipped, {
    busy: 0,
    unsupported: 0,
    failed: 0,
  });
  for (const actor of [a, b]) {
    const salesSupported = await invoke(actor, "table.describe", {
      rdb: "workspace",
      schema: "sales",
      table: "customers",
    });
    assert.equal(salesSupported.row_editing, "supported");
  }

  // 5. Issue row update + row delete + structure change (addColumn) + Issue preview -> PR approve & merge.
  const editTargetId = uuid7();
  const begin1 = await invoke(a, "row.beginEdit", {
    rdb: "workspace",
    schema: "public",
    table: "items",
    relationOid: itemMeta.oid,
    branch: issue2,
    local_changes: [],
    row_key: {
      kind: "primary",
      columns: [{ name: "id", type: "int8" }],
      oldValues: [{ type: "int8", text: "1" }],
    },
  });
  const upd1 = await invoke(a, "row.update", {
    rdb: "workspace",
    schema: "public",
    table: "items",
    relationOid: itemMeta.oid,
    branch: issue2,
    local_changes: [],
    row_key: {
      kind: "primary",
      columns: [{ name: "id", type: "int8" }],
      oldValues: [{ type: "int8", text: "1" }],
    },
    originalRowId: begin1.originalRowId,
    before: begin1.before,
    values: { name: "alpha-v2" },
  });
  const upd1Change = recordedRow(upd1.changes[0], a.id, editTargetId, 1);

  const begin2 = await invoke(a, "row.beginEdit", {
    rdb: "workspace",
    schema: "public",
    table: "items",
    relationOid: itemMeta.oid,
    branch: issue2,
    local_changes: [upd1Change],
    row_key: {
      kind: "primary",
      columns: [{ name: "id", type: "int8" }],
      oldValues: [{ type: "int8", text: "2" }],
    },
  });
  const del2 = await invoke(a, "row.delete", {
    rdb: "workspace",
    schema: "public",
    table: "items",
    relationOid: itemMeta.oid,
    branch: issue2,
    local_changes: [upd1Change],
    row_key: {
      kind: "primary",
      columns: [{ name: "id", type: "int8" }],
      oldValues: [{ type: "int8", text: "2" }],
    },
    originalRowId: begin2.originalRowId,
    before: begin2.before,
  });
  const del2Change = recordedRow(del2.changes[0], a.id, editTargetId, 2);

  const colAdd = await invoke(a, "table.alter", {
    rdb: "workspace",
    schema: "public",
    table: "items",
    branch: issue2,
    local_changes: [upd1Change, del2Change],
    addColumn: {
      name: "note",
      type: "text",
      nullable: true,
    },
  });
  const colAddChange = recorded(colAdd.changes[0], a.id, editTargetId, 3);

  // Issue table.rows preview shows the added column + updated row + deleted row!
  const previewEdit = await invoke(a, "table.rows", {
    rdb: "workspace",
    schema: "public",
    table: "items",
    branch: issue2,
    local_changes: [upd1Change, del2Change, colAddChange],
  });
  assert.ok("note" in previewEdit.rows[0].values);
  assert.equal(
    previewEdit.rows.find((r) => r.values.id === "1")?.values.name,
    "alpha-v2",
  );
  assert.equal(
    previewEdit.rows.find((r) => r.values.id === "2")?.branch_status,
    "deleted",
  );

  const pr2 = uuid7();
  await invoke(a, "thread.create", {
    id: pr2,
    parentThreadId: issue2,
    body: "Update alpha, delete beta, add note column",
    pull_request: {
      draft: false,
      title: "Items row + column update",
      data_changes: [upd1Change, del2Change, colAddChange],
    },
  });
  await invoke(b, "thread.create", {
    id: uuid7(),
    parentThreadId: pr2,
    body: "Approved",
    review: { verdict: "approve", data_version: 1 },
  });
  const merged2 = await invoke(a, "pullRequest.merge", {
    pullRequestId: pr2,
    expectedDataVersion: 1,
  });
  assert.ok(merged2.applyId);

  const origRowsAfterPr2 = await invoke(a, "table.rows", {
    rdb: "workspace",
    schema: "public",
    table: "items",
    branch: "original",
  });
  assert.equal(origRowsAfterPr2.rows.length, 1);
  assert.equal(origRowsAfterPr2.rows[0].values.name, "alpha-v2");
  assert.ok("note" in origRowsAfterPr2.rows[0].values);

  // 6. Require review OFF -> Original Apply (data.apply) -> History -> Revert!
  await invoke(a, "rdb.update", { rdbId: wsId, require_review: false });
  const origTargetId = uuid7();
  const ins3 = await invoke(a, "row.insert", {
    rdb: "workspace",
    schema: "public",
    table: "items",
    branch: "original",
    local_changes: [],
    values: { name: "gamma", note: "direct" },
  });
  const ins3Change = recordedRow(ins3.changes[0], a.id, origTargetId, 1);
  const applied = await invoke(a, "data.apply", {
    requestId: uuid7(),
    rdb: "workspace",
    dataChanges: [ins3Change],
  });
  assert.equal(applied.state, "applied");
  assert.equal(applied.accepted.length, 1);
  assert.ok(applied.accepted[0].originalRowId);

  const histList = await invoke(a, "dataHistory.list", {
    rdb: "workspace",
    schema: "public",
    table: "items",
  });
  assert.ok(histList.items.some((e) => e.id === applied.history.id));
  const histDetail = await invoke(a, "dataHistory.get", {
    rdb: "workspace",
    id: applied.history.id,
  });
  assert.equal(histDetail.id, applied.history.id);

  const reverted = await invoke(a, "dataHistory.revert", {
    id: applied.history.id,
    branch: "original",
    local_changes: [],
  });
  assert.deepEqual(reverted.conflicts, []);
  assert.equal(reverted.changes.length, 1);
  assert.equal(reverted.changes[0].op, "delete");
  const revertChange = recordedRow(reverted.changes[0], a.id, uuid7(), 1);
  const appliedRevert = await invoke(a, "data.apply", {
    requestId: uuid7(),
    rdb: "workspace",
    dataChanges: [revertChange],
  });
  assert.equal(appliedRevert.state, "applied");
  const afterRevert = await invoke(a, "table.rows", {
    rdb: "workspace",
    schema: "public",
    table: "items",
    branch: "original",
  });
  assert.equal(afterRevert.rows.length, 1);
  assert.equal(afterRevert.rows[0].values.name, "alpha-v2");

  // 7. DB-15 Maintenance fence: pause blocks new writes & reads -> resume restores them.
  const prePauseInsert = await invoke(a, "row.insert", {
    rdb: "workspace",
    schema: "public",
    table: "items",
    branch: "original",
    local_changes: [],
    values: { name: "delta", note: "post-resume" },
  });
  const prePauseChange = recordedRow(
    prePauseInsert.changes[0],
    a.id,
    uuid7(),
    1,
  );

  await dba.unsafe(pauseSql).simple();
  await assert.rejects(
    invoke(a, "data.query", {
      rdb: "workspace",
      query_id: uuid7(),
      sql: "select 1",
      branch: "original",
    }),
    { code: "rdb_unavailable", status: 503 },
  );
  await assert.rejects(
    invoke(a, "row.insert", {
      rdb: "workspace",
      schema: "public",
      table: "items",
      branch: "original",
      local_changes: [],
      values: { name: "blocked" },
    }),
    { code: "rdb_unavailable", status: 503 },
  );
  await assert.rejects(
    invoke(a, "data.apply", {
      requestId: uuid7(),
      rdb: "workspace",
      dataChanges: [prePauseChange],
    }),
    { code: "rdb_unavailable", status: 503 },
  );

  await dba.unsafe(resumeSql).simple();
  const postResumeApply = await invoke(a, "data.apply", {
    requestId: uuid7(),
    rdb: "workspace",
    dataChanges: [prePauseChange],
  });
  assert.equal(postResumeApply.state, "applied");
  const finalRows = await invoke(a, "table.rows", {
    rdb: "workspace",
    schema: "public",
    table: "items",
    branch: "original",
  });
  assert.deepEqual(
    finalRows.rows.map((r) => r.values.name),
    ["alpha-v2", "delta"],
  );
});
