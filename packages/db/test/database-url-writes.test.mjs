import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { access, mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { sql } from "drizzle-orm";
import postgres from "postgres";
import { applyOriginalTableCreate } from "../src/apply-original-table-create.ts";
import { openDatabase } from "../src/connection.ts";
import { OrdinaryDdlGuardError } from "../src/ordinary-ddl-read.ts";
import {
  originalRowEditing,
  RowTrackingMissing,
  trackOriginalTables,
} from "../src/original-row-edits.ts";
import {
  OriginalInsertError,
  withOriginalWriter,
} from "../src/original-writer.ts";
import { members, user, workspaces } from "../src/schema/account.ts";
import { generationWriteOverlay } from "../src/write-overlay.ts";

const sqlDir = new URL("../sql/", import.meta.url);
const readSql = (name) => readFile(new URL(name, sqlDir), "utf8");

test("generationWriteOverlay opens lazily on first preview and cleans up on close", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "ws-gen-overlay-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const overlay = generationWriteOverlay(dir);
  assert.deepEqual(await readdir(dir), []);
  const result = await overlay.preview(async (conn) => {
    const [row] = await conn`select current_user as role, 1 + 1 as two`;
    return row;
  });
  assert.equal(result.role, "ws_sql_writer");
  assert.equal(result.two, 2);
  const created = await readdir(dir);
  assert.equal(created.length, 1);
  assert.match(created[0], /^ws-overlay-/);
  await overlay.close();
  assert.deepEqual(await readdir(dir), []);
  await assert.rejects(
    overlay.preview(async (conn) => conn`select 1`),
    /Overlay generation is closed/,
  );
  // Closing an unused generation leaves nothing behind.
  const unused = generationWriteOverlay(dir);
  await unused.close();
  assert.deepEqual(await readdir(dir), []);
});

test("external DATABASE_URL enforces DB-15 fence on writes, supports non-superuser DBA setup and P-279 row tracking", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "ws-ext-writes-"));
  let host, ext, superExt, admin, dba, superDba;
  t.after(async () => {
    await superExt?.close();
    await ext?.close();
    await superDba?.end({ timeout: 5 });
    await dba?.end({ timeout: 5 });
    await admin?.end({ timeout: 5 });
    await host?.close();
    await rm(dir, { recursive: true, force: true });
  });

  // Use an embedded PG cluster strictly as an external Postgres server.
  host = await openDatabase(dir);
  const [pg] = await host.db.execute(sql`select inet_server_port() as port`);
  const superPass = await readFile(join(dir, "postgres.secret"), "utf8");
  const baseUrl = `postgres://work_system:${superPass}@127.0.0.1:${pg.port}`;
  admin = postgres(`${baseUrl}/postgres`, { max: 1, onnotice: () => {} });
  await admin`drop owned by ws_sql_reader`;
  await admin`drop owned by ws_sql_writer`;
  await admin`drop role ws_sql_sandbox, ws_sql_reader, ws_sql_writer`;

  const productPass = randomBytes(24).toString("hex");
  const sandboxPass = randomBytes(24).toString("hex");
  await admin.unsafe(`create role ext_owner login password '${productPass}'`);
  await admin`create database ext_nonsuper owner ext_owner`;
  await admin`create database ext_super`;

  const guardSql = await readSql("release-guard.sql");
  const rolesSql = await readSql("user-sql-roles.sql");
  const pauseSql = await readSql("external-read-pause.sql");
  const resumeSql = await readSql("external-read-resume.sql");
  const trackingSql = await readSql("original-row-tracking.sql");

  // 1. Non-superuser external DB with DBA release-guard before first boot.
  dba = postgres(`${baseUrl}/ext_nonsuper`, { max: 3, onnotice: () => {} });
  await dba`create schema work_system_internal authorization ext_owner`;
  await dba`revoke create on schema public from public`;
  await dba`grant create on schema public to ext_owner`;
  await dba.begin(async (tx) => {
    await tx`set local work_system.release = 'dba-install'`;
    await tx.unsafe(guardSql).simple();
  });

  const prevSandbox = process.env.WORK_SYSTEM_SQL_SANDBOX_PASSWORD;
  process.env.WORK_SYSTEM_SQL_SANDBOX_PASSWORD = sandboxPass;
  t.after(() => {
    if (prevSandbox === undefined)
      delete process.env.WORK_SYSTEM_SQL_SANDBOX_PASSWORD;
    else process.env.WORK_SYSTEM_SQL_SANDBOX_PASSWORD = prevSandbox;
  });

  const extUrl = `postgres://ext_owner:${productPass}@127.0.0.1:${pg.port}/ext_nonsuper`;
  const releaseSha = "c".repeat(40);
  ext = await openDatabase(dir, extUrl, { externalProductRelease: releaseSha });
  assert.equal(ext.userSql.externalReads, true);
  assert.equal(await ext.userSql.available(), false);
  const [owner] = await ext.db.execute(sql`select current_user as role,
    current_setting('work_system.release') as release, rolsuper, rolcreaterole
    from pg_roles where rolname = current_user`);
  assert.deepEqual(owner, {
    role: "ext_owner",
    release: releaseSha,
    rolsuper: false,
    rolcreaterole: false,
  });

  const wsId = randomUUID();
  const ownerId = randomUUID();
  await ext.db.insert(workspaces).values({ id: wsId, name: "ExtNonSuper" });
  await ext.db.insert(user).values({
    id: ownerId,
    name: "Owner",
    email: "owner@ext.test",
    emailVerified: true,
    createdAt: new Date(),
    updatedAt: new Date(),
  });
  await ext.db.insert(members).values({
    id: ownerId,
    workspaceId: wsId,
    role: "owner",
    active: true,
  });
  const scope = { workspaceId: wsId, memberId: ownerId, rdbId: wsId };

  // Before DBA installs user-sql-roles.sql -> sql_setup_required on both read and write.
  await assert.rejects(
    ext.userSql.run("read", (c) => c`select 1`),
    (e) => e.code === "sql_setup_required",
  );
  await assert.rejects(
    ext.db.transaction((tx) =>
      withOriginalWriter(tx, scope, [], (c) => c`select 1`),
    ),
    (e) => e instanceof OriginalInsertError && e.code === "sql_setup_required",
  );

  // DBA installs user-sql-roles.sql and sets sandbox password.
  await dba.begin(async (tx) => {
    await tx`set local work_system.release = 'dba-install'`;
    await tx.unsafe(rolesSql).simple();
    await tx.unsafe(`alter role ws_sql_sandbox password '${sandboxPass}'`);
  });
  assert.equal(await ext.userSql.available(), true);
  const [restricted] = await ext.userSql.run(
    "read",
    (c) => c`select current_setting('work_system.release', true) as release`,
  );
  assert.ok(!restricted.release);

  // Verify release-guard allows ws_sql_writer DDL (CREATE TABLE) from non-superuser product pool!
  const oid = await ext.db.transaction((tx) =>
    applyOriginalTableCreate(tx, scope, {
      schema: "public",
      definition: {
        name: "orders",
        description: "Customer orders",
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
            name: "title",
            type: "text",
            defaultValue: "",
            nullable: false,
            primaryKey: false,
            unique: false,
          },
        ],
      },
    }),
  );
  assert.ok(oid > 0);

  // P-279 on non-superuser DB BEFORE DBA runs original-row-tracking.sql:
  const passBefore = await trackOriginalTables(ext.db.$client);
  assert.equal(passBefore.fence, "unavailable");
  assert.equal(passBefore.tracked, 0);
  const editingBefore = await ext.db.transaction((tx) =>
    originalRowEditing(tx, scope, {
      schema: "public",
      table: "orders",
      relationOid: oid,
    }),
  );
  assert.equal(editingBefore, "unavailable");

  // DBA runs original-row-tracking.sql (creates ws_original_row_ddl).
  await dba.unsafe(trackingSql).simple();
  const editingPending = await ext.db.transaction((tx) =>
    originalRowEditing(tx, scope, {
      schema: "public",
      table: "orders",
      relationOid: oid,
    }),
  );
  assert.equal(editingPending, "pending");

  // Now non-superuser trackOriginalTables attaches triggers cleanly!
  const passAfter = await trackOriginalTables(ext.db.$client);
  assert.equal(passAfter.fence, "present");
  assert.equal(passAfter.tracked, 1);
  const editingSupported = await ext.db.transaction((tx) =>
    originalRowEditing(tx, scope, {
      schema: "public",
      table: "orders",
      relationOid: oid,
    }),
  );
  assert.equal(editingSupported, "supported");

  // New tables created after original-row-tracking.sql get row triggers in the same tx!
  const oid2 = await ext.db.transaction((tx) =>
    applyOriginalTableCreate(tx, scope, {
      schema: "public",
      definition: {
        name: "invoices",
        description: "",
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
    }),
  );
  assert.equal(
    await ext.db.transaction((tx) =>
      originalRowEditing(tx, scope, {
        schema: "public",
        table: "invoices",
        relationOid: oid2,
      }),
    ),
    "supported",
  );

  // DB-15 Pause fence: in-flight writer completes while pause waits, new writers/readers are rejected.
  let enteredWriter;
  let releaseWriter;
  const writerReady = new Promise((r) => {
    enteredWriter = r;
  });
  const writerGate = new Promise((r) => {
    releaseWriter = r;
  });
  const inFlight = ext.db.transaction((tx) =>
    withOriginalWriter(tx, scope, [oid], async (c) => {
      enteredWriter();
      await writerGate;
      await c`insert into public.orders (title) values ('in-flight')`;
      return "committed";
    }),
  );
  await writerReady;
  let pauseFinished = false;
  const pausing = dba
    .unsafe(pauseSql)
    .simple()
    .then(() => {
      pauseFinished = true;
    });
  // Wait until DBA holds exclusive lock (128006, 14).
  for (let i = 0; i < 60; i++) {
    const [held] = await dba`select exists(
      select from pg_locks where locktype='advisory' and classid=128006 and objid=14 and granted
    ) as ok`;
    if (held.ok) break;
    await new Promise((r) => setTimeout(r, 50));
  }
  assert.equal(pauseFinished, false);
  // New writes and reads are immediately rejected with OrdinaryDdlGuardError("unavailable").
  await assert.rejects(
    ext.db.transaction((tx) =>
      withOriginalWriter(tx, scope, [], (c) => c`select 1`),
    ),
    (e) => e instanceof OrdinaryDdlGuardError && e.reason === "unavailable",
  );
  await assert.rejects(
    ext.userSql.run("read", (c) => c`select 1`),
    (e) => e instanceof OrdinaryDdlGuardError && e.reason === "unavailable",
  );
  // Release in-flight writer -> commits cleanly -> pause completes.
  releaseWriter();
  assert.equal(await inFlight, "committed");
  await pausing;
  assert.equal(pauseFinished, true);

  // Still blocked after pause commits (comment is NULL).
  await assert.rejects(
    ext.db.transaction((tx) =>
      withOriginalWriter(tx, scope, [], (c) => c`select 1`),
    ),
    (e) => e instanceof OrdinaryDdlGuardError && e.reason === "unavailable",
  );
  // trackOriginalTables skips cleanly while paused.
  const pausedPass = await trackOriginalTables(ext.db.$client);
  assert.equal(pausedPass.fence, "unavailable");

  // DBA resumes -> writes and reads immediately work again.
  await dba.unsafe(resumeSql).simple();
  const [resumed] = await ext.db.transaction((tx) =>
    withOriginalWriter(tx, scope, [oid], async (c) => {
      await c`insert into public.orders (title) values ('after-resume')`;
      return c`select count(*)::int as n from public.orders`;
    }),
  );
  assert.equal(resumed.n, 2);

  // Stale stamp (e.g. primary failover/restart without resume) blocks writes & reads.
  await dba.begin(async (tx) => {
    await tx`set local work_system.release = 'dba-maintenance'`;
    await tx`comment on schema work_system_external_read_control is 'ws-read-v1/0/0/00000000/stale'`;
  });
  await assert.rejects(
    ext.db.transaction((tx) =>
      withOriginalWriter(tx, scope, [], (c) => c`select 1`),
    ),
    (e) => e instanceof OrdinaryDdlGuardError && e.reason === "unavailable",
  );
  await dba.unsafe(resumeSql).simple();

  // 2. Superuser external DB: trackOriginalTables automatically creates ws_original_row_ddl (P-279).
  superDba = postgres(`${baseUrl}/ext_super`, { max: 2, onnotice: () => {} });
  await superDba.begin(async (tx) => {
    await tx`set local work_system.release = 'dba-install'`;
    await tx.unsafe(guardSql).simple();
  });
  superExt = await openDatabase(dir, `${baseUrl}/ext_super`, {
    externalProductRelease: releaseSha,
  });
  // Roles exist cluster-wide; grant DB-local privileges on ext_super.
  await superDba.begin(async (tx) => {
    await tx`set local work_system.release = 'dba-install'`;
    await tx`grant usage on schema public to ws_sql_reader`;
    await tx`grant usage, create on schema public to ws_sql_writer`;
    await tx`grant create on database ext_super to ws_sql_writer`;
    await tx`alter default privileges for role ws_sql_writer grant select on tables to ws_sql_reader`;
    await tx`alter default privileges for role ws_sql_writer grant usage on schemas to ws_sql_reader`;
    await tx`grant usage on schema work_system_ref to ws_sql_writer`;
    await tx`grant references (id) on work_system_ref.members, work_system_ref.projects, work_system_ref.channels, work_system_ref.threads, work_system_ref.issues to ws_sql_writer`;
    await tx`grant usage on schema work_system to ws_sql_reader, ws_sql_writer`;
    await tx`grant select on work_system.members, work_system.projects, work_system.project_members, work_system.channels, work_system.threads, work_system.issues, work_system.pull_requests to ws_sql_reader, ws_sql_writer`;
  });
  const superWsId = randomUUID();
  const superOwnerId = randomUUID();
  await superExt.db
    .insert(workspaces)
    .values({ id: superWsId, name: "ExtSuper" });
  await superExt.db.insert(user).values({
    id: superOwnerId,
    name: "SuperOwner",
    email: "super@ext.test",
    emailVerified: true,
    createdAt: new Date(),
    updatedAt: new Date(),
  });
  await superExt.db.insert(members).values({
    id: superOwnerId,
    workspaceId: superWsId,
    role: "owner",
    active: true,
  });
  const superPassResult = await trackOriginalTables(superExt.db.$client);
  assert.equal(superPassResult.fence, "created");
  const superOid = await superExt.db.transaction((tx) =>
    applyOriginalTableCreate(
      tx,
      { workspaceId: superWsId, memberId: superOwnerId, rdbId: superWsId },
      {
        schema: "public",
        definition: {
          name: "super_items",
          description: "",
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
      },
    ),
  );
  assert.equal(
    await superExt.db.transaction((tx) =>
      originalRowEditing(
        tx,
        { workspaceId: superWsId, memberId: superOwnerId, rdbId: superWsId },
        { schema: "public", table: "super_items", relationOid: superOid },
      ),
    ),
    "supported",
  );
  assert.ok(RowTrackingMissing);
  assert.ok(access);
});
