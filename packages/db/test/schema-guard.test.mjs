import assert from "node:assert/strict";
import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { sql } from "drizzle-orm";
import postgres from "postgres";
import { openDatabase } from "../src/connection.ts";

const release = "b".repeat(40);
const repoMigrationsDir = fileURLToPath(
  new URL("../migrations", import.meta.url),
);
// Drizzle wraps the PostgreSQL error, so look at its cause as well.
const guarded = (error) =>
  /Schema changes on this database run only from its installed release/.test(
    `${error.message} ${error.cause?.message}`,
  );

test("an installed release's database refuses schema changes from connections without the release setting", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "schema guard "));
  const clients = [];
  let host;
  t.after(async () => {
    try {
      for (const client of clients) await client.end({ timeout: 5 });
      await host?.close();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
  host = await openDatabase(dir, undefined, { release });
  const db = host.db;
  const [server] = await db.execute(sql`select inet_server_port() as port`);
  const password = await readFile(join(dir, "postgres.secret"), "utf8");
  const url = `postgres://work_system:${password}@127.0.0.1:${server.port}/postgres`;
  const connect = (address) => {
    const client = postgres(address, { max: 1, onnotice: () => {} });
    clients.push(client);
    return client;
  };
  const projectColumns = async () =>
    (
      await db.execute(
        sql`select column_name from information_schema.columns where table_schema = 'work_system_internal' and table_name = 'projects' order by 1`,
      )
    ).map((row) => row.column_name);
  const schema = async () => ({
    tables: (
      await db.execute(
        sql`select table_name from information_schema.tables where table_schema = 'work_system_internal' order by 1`,
      )
    ).map((row) => row.table_name),
    publicTables: (
      await db.execute(
        sql`select table_name from information_schema.tables where table_schema = 'public' order by 1`,
      )
    ).map((row) => row.table_name),
    columns: await projectColumns(),
    migrations: Array.from(
      await db.execute(
        sql`select id, checksum, compat from work_system_internal.ws_migrations order by id`,
      ),
    ),
  });

  // The release's own pool runs runtime DDL, temporary tables included.
  await db.transaction(async (tx) => {
    await tx.execute(
      sql`create temp table release_scratch (id int) on commit drop`,
    );
    await tx.execute(sql`insert into release_scratch values (1)`);
  });
  await db.execute(sql`create table public.release_runtime (id int)`);
  await db.execute(
    sql`alter table public.release_runtime add column note text`,
  );
  await db.execute(sql`drop table public.release_runtime`);

  // A plain superuser connection, like psql or an older checkout.
  const before = await schema();
  const plain = connect(url);
  for (const statement of [
    "create table outsider (id int)",
    "alter table work_system_internal.projects add column outsider text",
    "drop table work_system_internal.projects",
    "create index outsider on work_system_internal.projects (id)",
    "create temp table outsider (id int)",
  ])
    await assert.rejects(plain.unsafe(statement), guarded, statement);
  await plain.unsafe("set session_replication_role = replica");
  await assert.rejects(
    plain.unsafe("drop table work_system_internal.projects"),
    guarded,
  );
  // Rows can still be read and written: DML is outside the guard.
  await plain.unsafe("select count(*) from work_system_internal.projects");
  assert.deepEqual(await schema(), before);

  // A checkout of the same commit, as when reading a preserved copy, opens it
  // without any schema change.
  const same = await openDatabase(dir, url);
  await same.close();
  assert.deepEqual(await schema(), before);

  // A checkout without the release setting whose migrations add a column is refused.
  const nextMigrations = join(dir, "next-migrations");
  await cp(repoMigrationsDir, nextMigrations, { recursive: true });
  await writeFile(
    join(nextMigrations, "20261202T1100_guard_extra_col.sql"),
    '-- compat: additive\nALTER TABLE "work_system_internal"."projects" ADD COLUMN "guard_extra_col" text;\n',
  );
  const stale = await schema();
  await assert.rejects(
    openDatabase(dir, url, { migrationsDir: nextMigrations }),
    guarded,
  );
  assert.deepEqual(await schema(), stale);
  assert.equal((await projectColumns()).includes("guard_extra_col"), false);

  // The next start of a release migrates and keeps a single guard.
  const next = await openDatabase(dir, url, {
    release,
    migrationsDir: nextMigrations,
  });
  await next.close();
  assert.equal((await projectColumns()).includes("guard_extra_col"), true);
  const [triggers] = await db.execute(
    sql`select count(*)::int as n, min(evtenabled) as enabled from pg_event_trigger where evtname = 'ws_require_release'`,
  );
  assert.deepEqual({ ...triggers }, { n: 1, enabled: "A" });

  // ws_readonly reads everything and changes nothing.
  const readonlyPassword = await readFile(join(dir, "readonly.secret"), "utf8");
  const readonly = connect(
    `postgres://ws_readonly:${readonlyPassword}@127.0.0.1:${server.port}/postgres`,
  );
  const [count] =
    await readonly`select count(*)::int as n from work_system_internal.ws_migrations`;
  assert.equal(count.n, before.migrations.length + 1);
  const [projCount] =
    await readonly`select count(*)::int as n from work_system_internal.projects`;
  assert.equal(projCount.n, 0);
  await assert.rejects(
    readonly.unsafe("delete from work_system_internal.ws_migrations"),
    /read-only transaction/,
  );
  await assert.rejects(readonly.unsafe("create table outsider (id int)"));
  assert.deepEqual((await schema()).tables, before.tables);
});

test("a database opened without a release has no guard", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "schema guard checkout "));
  let host;
  t.after(async () => {
    try {
      await host?.close();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
  host = await openDatabase(dir);
  const [triggers] = await host.db.execute(
    sql`select count(*)::int as n from pg_event_trigger`,
  );
  assert.equal(triggers.n, 0);
  await assert.rejects(readFile(join(dir, "readonly.secret")), {
    code: "ENOENT",
  });
});
