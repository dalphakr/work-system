import assert from "node:assert/strict";
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { generateDrizzleJson } from "drizzle-kit/api";
import { sql } from "drizzle-orm";
import { openDatabase } from "../src/connection.ts";
import * as schema from "../src/schema/legacy-baseline.ts";

const refused = /This checkout's schema differs from the installed database/;
const repoMigrationsDir = fileURLToPath(
  new URL("../migrations", import.meta.url),
);

test("opening without migration refuses a database whose schema differs and changes nothing", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "open without migrate "));
  let host;
  t.after(async () => {
    try {
      await host?.close();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
  host = await openDatabase(dir);
  const db = host.db;
  const [server] = await db.execute(sql`select inet_server_port() as port`);
  const password = await readFile(join(dir, "postgres.secret"), "utf8");
  const url = `postgres://work_system:${password}@127.0.0.1:${server.port}/postgres`;
  const tables = async () =>
    (
      await db.execute(
        sql`select table_name from information_schema.tables where table_schema = 'work_system_internal' order by 1`,
      )
    ).map((row) => row.table_name);
  const migrations = async () => {
    const [exists] = await db.execute(
      sql`select exists (select 1 from information_schema.tables where table_schema = 'work_system_internal' and table_name = 'ws_migrations') as present`,
    );
    if (!exists.present) return null;
    return Array.from(
      await db.execute(
        sql`select id, checksum, compat from work_system_internal.ws_migrations order by id`,
      ),
    );
  };
  const expectRefusal = async (options = {}) => {
    const before = {
      tables: await tables(),
      migrations: await migrations(),
    };
    await assert.rejects(
      openDatabase(dir, url, { migrate: false, ...options }),
      refused,
    );
    assert.deepEqual(
      {
        tables: await tables(),
        migrations: await migrations(),
      },
      before,
    );
  };

  const same = await openDatabase(dir, url, { migrate: false });
  const [count] = await same.db.execute(
    sql`select count(*)::int as n from work_system_internal.projects`,
  );
  assert.equal(count.n, 0);
  await same.close();

  // A database created by a newer release with an unknown breaking migration is refused.
  await db.execute(
    sql`insert into work_system_internal.ws_migrations (id, checksum, compat) values ('20261202T1900_breaking_change', 'deadbeef', 'breaking')`,
  );
  await expectRefusal();
  await db.execute(
    sql`delete from work_system_internal.ws_migrations where id = '20261202T1900_breaking_change'`,
  );

  // A database created by a newer release with only unknown additive migrations is allowed.
  await db.execute(
    sql`insert into work_system_internal.ws_migrations (id, checksum, compat) values ('20261202T1901_additive_change', 'cafebabe', 'additive')`,
  );
  const additive = await openDatabase(dir, url, { migrate: false });
  await additive.close();
  await db.execute(
    sql`delete from work_system_internal.ws_migrations where id = '20261202T1901_additive_change'`,
  );

  // A database created by an older release lacks a migration this checkout expects.
  const aheadDir = join(dir, "migrations-ahead");
  await cp(repoMigrationsDir, aheadDir, { recursive: true });
  await writeFile(
    join(aheadDir, "20261202T1902_pending.sql"),
    '-- compat: additive\nALTER TABLE "work_system_internal"."projects" ADD COLUMN pending_note text;\n',
  );
  await expectRefusal({ migrationsDir: aheadDir });

  // A tampered checksum is refused.
  const [{ checksum: originalChecksum }] = await db.execute(
    sql`select checksum from work_system_internal.ws_migrations where id = '0000_baseline'`,
  );
  await db.execute(
    sql`update work_system_internal.ws_migrations set checksum = 'tampered' where id = '0000_baseline'`,
  );
  await expectRefusal();
  await db.execute(
    sql`update work_system_internal.ws_migrations set checksum = ${originalChecksum} where id = '0000_baseline'`,
  );

  // Without ws_migrations, a legacy ws_schema_version database is refused by this
  // checkout because the internal-schema migration is still pending, while a
  // baseline-only checkout accepts a matching legacy snapshot read-only.
  await db.execute(sql`drop table work_system_internal.ws_migrations`);
  await expectRefusal();
  assert.equal(await migrations(), null);

  const baselineOnlyDir = join(dir, "migrations-baseline-only");
  await mkdir(baselineOnlyDir, { recursive: true });
  await cp(
    join(repoMigrationsDir, "0000_baseline.sql"),
    join(baselineOnlyDir, "0000_baseline.sql"),
  );
  await db.execute(
    sql`create table public.ws_schema_version (singleton boolean primary key check (singleton), definition jsonb not null, private_prompt_clock_repaired boolean not null default false, web_sessions_ended boolean not null default false)`,
  );
  const internalSnapshot = generateDrizzleJson(schema);
  const legacyPublicSnapshot = structuredClone(internalSnapshot);
  legacyPublicSnapshot.schemas = {};
  legacyPublicSnapshot.tables = {};
  for (const [, orig] of Object.entries(internalSnapshot.tables)) {
    const table = structuredClone(orig);
    table.schema = "";
    for (const fk of Object.values(table.foreignKeys ?? {})) {
      if (fk.schemaTo === "work_system_internal") delete fk.schemaTo;
    }
    const qualifiedRef = `"work_system_internal"."${table.name}".`;
    const unqualifiedRef = `"${table.name}".`;
    for (const idx of Object.values(table.indexes ?? {})) {
      if (idx.where)
        idx.where = idx.where.replaceAll(qualifiedRef, unqualifiedRef);
    }
    for (const chk of Object.values(table.checkConstraints ?? {})) {
      if (chk.value)
        chk.value = chk.value.replaceAll(qualifiedRef, unqualifiedRef);
    }
    legacyPublicSnapshot.tables[`public.${table.name}`] = table;
  }
  await db.execute(
    sql`insert into public.ws_schema_version (singleton, definition, private_prompt_clock_repaired, web_sessions_ended) values (true, ${JSON.stringify(legacyPublicSnapshot)}::jsonb, false, true)`,
  );
  await expectRefusal({ migrationsDir: baselineOnlyDir });
  await db.execute(
    sql`update public.ws_schema_version set private_prompt_clock_repaired = true, web_sessions_ended = false`,
  );
  await expectRefusal({ migrationsDir: baselineOnlyDir });
  await db.execute(
    sql`update public.ws_schema_version set web_sessions_ended = true`,
  );
  // Full repo migrations still refuse read-only open because internal-schema migration is unapplied.
  await expectRefusal();
  const legacyOk = await openDatabase(dir, url, {
    migrate: false,
    migrationsDir: baselineOnlyDir,
  });
  await legacyOk.close();
  assert.equal(await migrations(), null);

  await db.execute(
    sql`alter table public.ws_schema_version drop column web_sessions_ended`,
  );
  await expectRefusal({ migrationsDir: baselineOnlyDir });
  await db.execute(sql`drop table public.ws_schema_version`);
  await expectRefusal({ migrationsDir: baselineOnlyDir });
  assert.equal(await migrations(), null);
});

test("opening without migration does not create a database", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "open without migrate empty "));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await assert.rejects(
    openDatabase(dir, undefined, { migrate: false }),
    /No database in/,
  );
  await assert.rejects(readFile(join(dir, "postgres", "PG_VERSION")), {
    code: "ENOENT",
  });
});
