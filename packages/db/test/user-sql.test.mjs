import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { sql } from "drizzle-orm";
import postgres from "postgres";
import { openDatabase } from "../src/connection.ts";
import { clearStalePostmasterPid } from "../src/stale-postmaster.ts";
import { userSqlPool } from "../src/user-sql.ts";

test("default RDB uses isolated login and roles, rejects live write previews and cleans reused sessions", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "user-sql-"));
  let host;
  t.after(async () => {
    await host?.close();
    await rm(dir, { recursive: true, force: true });
  });
  host = await openDatabase(dir, undefined, { release: "b".repeat(40) });
  const { db, userSql } = host;
  assert.equal(await userSql.available(), true);
  await db.transaction(async (tx) => {
    await tx.execute(sql`set local role ws_sql_writer`);
    await tx.execute(sql`create table public.sample (v integer)`);
    await tx.execute(sql`insert into public.sample values (1)`);
  });
  const first = await userSql.run("read", async (conn) => {
    const [r] =
      await conn`select current_user, session_user, current_setting('transaction_read_only') as ro, current_setting('statement_timeout') as timeout,pg_backend_pid() as pid`;
    assert.equal(r.current_user, "ws_sql_reader");
    assert.equal(r.session_user, "ws_sql_sandbox");
    assert.equal(r.ro, "on");
    assert.equal(r.timeout, "30s");
    assert.deepEqual(Array.from(await conn`select v from public.sample`), [
      { v: 1 },
    ]);
    await conn`select pg_advisory_lock(815)`;
    return r.pid;
  });
  await assert.rejects(
    userSql.run("read", (conn) => conn`insert into public.sample values (2)`),
    (e) => ["25006", "42501"].includes(e.code),
  );
  await assert.rejects(
    userSql.run(
      "read",
      (conn) => conn`select name from work_system_internal.ws_workspace`,
    ),
    (e) => e.code === "42501",
  );
  const [next] = await userSql.run(
    "read",
    (conn) =>
      conn`select pg_backend_pid() as pid,exists(select from pg_locks where pid=pg_backend_pid() and locktype='advisory') as dirty`,
  );
  assert.equal(next.pid, first);
  assert.equal(next.dirty, false);
  // A rolled-back INSERT would still advance this live identity sequence.
  await db.transaction(async (tx) => {
    await tx.execute(sql`set local role ws_sql_writer`);
    await tx.execute(
      sql`create table public.numbered (id integer generated always as identity)`,
    );
  });
  let entered = false;
  await assert.rejects(
    userSql.run("previewWrite", async (conn) => {
      entered = true;
      await conn`insert into public.numbered default values returning id`;
    }),
    /isolated database/,
  );
  assert.equal(entered, false);
  assert.equal(
    (await db.execute(sql`select is_called from public.numbered_id_seq`))[0]
      .is_called,
    false,
  );
  assert.equal(
    (
      await db.execute(
        sql`insert into public.numbered default values returning id`,
      )
    )[0].id,
    1,
  );
});

test("external default RDB without SQL roles still opens for product commands", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "external-sql-"));
  let host, external, admin, dba, configured, fenced;
  t.after(async () => {
    await fenced?.close();
    await configured?.close();
    await external?.close();
    await dba?.end();
    await admin?.end();
    await host?.close();
    await rm(dir, { recursive: true, force: true });
  });
  host = await openDatabase(dir);
  const [pg] = await host.db.execute(sql`select inet_server_port() as port`);
  const pass = await readFile(join(dir, "postgres.secret"), "utf8");
  const url = new URL(
    `postgres://work_system:${pass}@127.0.0.1:${pg.port}/postgres`,
  );
  admin = postgres(url.href, { max: 1 });
  const productPassword = randomBytes(24).toString("hex");
  await admin.unsafe(
    `create role ext_product login password '${productPassword}'`,
  );
  await admin`create database external_default owner ext_product`;
  url.pathname = "/external_default";
  dba = postgres(url.href, { max: 1 });
  url.username = "ext_product";
  url.password = productPassword;
  // The test cluster contains the embedded roles. Removing the sandbox login
  // also exercises a configured password with a missing external role.
  await admin`drop owned by ws_sql_reader`;
  await admin`drop owned by ws_sql_writer`;
  await admin`drop role ws_sql_sandbox, ws_sql_reader, ws_sql_writer`;
  const options = { release: "b".repeat(40) };
  await assert.rejects(
    openDatabase(dir, url.href, options),
    /install packages.*release-guard/,
  );
  await dba`create schema work_system_internal authorization ext_product`;
  const guard = await readFile(
    new URL("../sql/release-guard.sql", import.meta.url),
    "utf8",
  );
  await dba.begin(async (tx) => {
    await tx`set local work_system.release='dba-install'`;
    await tx.unsafe(guard).simple();
  });
  await assert.rejects(
    dba`create table public.unguarded(id int)`,
    (e) => e.code === "42501",
  );
  await dba`set work_system.release='dba-maintenance'`;
  await dba`alter event trigger ws_require_release disable`;
  await assert.rejects(openDatabase(dir, url.href, options), /release-guard/);
  await dba`alter event trigger ws_require_release enable always`;
  await dba`grant create on schema public to public`;
  await assert.rejects(
    openDatabase(dir, url.href, options),
    /initial baseline/,
  );
  await dba`revoke create on schema public from public`;
  // A stamped standalone image tags product connections for the DBA's guard.
  // This is the first successful migration, using only the limited DB owner.
  external = await openDatabase(dir, url.href, {
    externalProductRelease: options.release,
  });
  const [owner] = await external.db.execute(sql`select current_user as role,
    current_setting('work_system.release') as release, rolsuper, rolcreaterole
    from pg_roles where rolname=current_user`);
  assert.deepEqual(owner, {
    role: "ext_product",
    release: options.release,
    rolsuper: false,
    rolcreaterole: false,
  });
  assert.equal(await external.userSql.available(), false);
  assert.ok(
    (
      await external.db.execute(
        sql`select count(*) from work_system_internal.ws_workspace`,
      )
    )[0],
  );
  configured = userSqlPool(url.href, pass);
  assert.equal(await configured.available(), false);
  await assert.rejects(configured.run("read", (conn) => conn`select 1`));
  const ddl = await readFile(
    new URL("../sql/user-sql-roles.sql", import.meta.url),
    "utf8",
  );
  const sandboxPass = randomBytes(24).toString("hex");
  await dba.begin(async (tx) => {
    await tx.unsafe(ddl).simple();
    await tx.unsafe(`alter role ws_sql_sandbox password '${sandboxPass}'`);
  });
  await configured.close();
  configured = userSqlPool(url.href, sandboxPass);
  assert.equal(await configured.available(), true);
  assert.equal(
    (await configured.run("read", (conn) => conn`select current_user`))[0]
      .current_user,
    "ws_sql_reader",
  );
  fenced = userSqlPool(url.href, sandboxPass, true);
  const readFenced = () => fenced.run("read", (c) => c`select 1 as value`);
  assert.equal((await readFenced())[0].value, 1);
  const pause = await readFile(
    new URL("../sql/external-read-pause.sql", import.meta.url),
    "utf8",
  );
  const resume = await readFile(
    new URL("../sql/external-read-resume.sql", import.meta.url),
    "utf8",
  );
  await dba.unsafe(pause).simple();
  await assert.rejects(readFenced, { reason: "unavailable" });
  await dba.unsafe(resume).simple();
  assert.equal((await readFenced())[0].value, 1);
  const [restricted] = await configured.run(
    "read",
    (conn) =>
      conn`select current_setting('work_system.release', true) as release`,
  );
  assert.ok(!restricted.release);
  await dba`revoke select on work_system.members from ws_sql_reader`;
  assert.equal(await configured.available(), false);
  await dba`grant select on work_system.members to ws_sql_reader`;
  assert.equal(await configured.available(), true);
  await dba`revoke references (id) on work_system_ref.issues from ws_sql_writer`;
  assert.equal(await configured.available(), false);
  await dba`grant references (id) on work_system_ref.issues to ws_sql_writer`;
  assert.equal(await configured.available(), true);
  await dba`revoke usage on schema work_system_ref from ws_sql_writer`;
  assert.equal(await configured.available(), false);
  await dba`grant usage on schema work_system_ref to ws_sql_writer`;
  assert.equal(await configured.available(), true);
  await dba`grant select on work_system_ref.members to ws_sql_writer`;
  assert.equal(await configured.available(), false);
  await dba`revoke select on work_system_ref.members from ws_sql_writer`;
  assert.equal(await configured.available(), true);
  await dba`grant usage on schema work_system_ref to ws_sql_reader`;
  assert.equal(await configured.available(), false);
  await dba`revoke usage on schema work_system_ref from ws_sql_reader`;
  assert.equal(await configured.available(), true);
  await dba`create table public.readiness (id int)`;
  await dba`grant select on public.readiness to ws_sql_reader`;
  await dba`revoke usage on schema public from public`;
  for (const role of ["ws_sql_reader", "ws_sql_writer"]) {
    await dba`revoke usage on schema public from ${dba(role)}`;
    assert.equal(await configured.available(), false);
    let started = false;
    await assert.rejects(
      configured.run("read", async () => {
        started = true;
      }),
    );
    assert.equal(started, false);
    await dba`grant usage on schema public to ${dba(role)}`;
    assert.equal(await configured.available(), true);
    await configured.run(
      "read",
      (conn) => conn`select * from public.readiness`,
    );
  }
  await dba`grant usage on schema work_system_internal to ws_sql_writer`;
  assert.equal(await configured.available(), false);
  let called = false;
  await assert.rejects(
    configured.run("read", async () => {
      called = true;
    }),
  );
  assert.equal(called, false);
});

test("embedded restart reapplies login secrets to roles restored from a snapshot", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "restored-roles-"));
  let host;
  t.after(async () => {
    await host?.close();
    await rm(dir, { recursive: true, force: true });
  });
  const options = { release: "b".repeat(40), referenceCleanup: true };
  host = await openDatabase(dir, undefined, options);
  assert.equal(await host.userSql.available(), true);
  await host.close();
  host = undefined;
  // A snapshot restore keeps the cluster roles but brings new secret files.
  for (const name of ["sql-sandbox.secret", "anchor-cleanup.secret"])
    await writeFile(join(dir, name), randomBytes(32).toString("hex"));
  host = await openDatabase(dir, undefined, options);
  assert.equal(await host.userSql.available(), true);
  assert.equal(await host.cleanupNextReferenceAnchor(), "empty");
});

test("embedded start clears postmaster.pid of a stopped PostgreSQL and refuses a running one", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "stale-postmaster-"));
  const database = join(dir, "postgres");
  const pidFile = join(database, "postmaster.pid");
  let host;
  const other = spawn("sleep", ["60"]);
  t.after(async () => {
    other.kill();
    await host?.close();
    await rm(dir, { recursive: true, force: true });
  });
  host = await openDatabase(dir);
  const running = await readFile(pidFile, "utf8");
  await assert.rejects(clearStalePostmasterPid(database), /still runs/);
  await host.close();
  host = undefined;
  // After a power loss the recorded PID may name an unrelated live process.
  const [, ...rest] = running.split("\n");
  await writeFile(pidFile, [String(other.pid), ...rest].join("\n"));
  host = await openDatabase(dir);
  const [row] = await host.db.execute(sql`select 1 as one`);
  assert.equal(row.one, 1);
});
