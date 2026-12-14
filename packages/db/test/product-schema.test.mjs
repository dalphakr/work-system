import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { cp, mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { eq, sql } from "drizzle-orm";
import { openDatabase } from "../src/connection.ts";
import { workspaces } from "../src/schema/account.ts";
import { channels, threads } from "../src/schema/conversations.ts";
import { projects } from "../src/schema/projects.ts";
import { sidePostVersions } from "../src/schema/side-history.ts";

const repoMigrationsDir = fileURLToPath(
  new URL("../migrations", import.meta.url),
);
const internalSchemaMigrationId = "20261202T0345_internal_product_schema";

async function serverUrl(db, dir) {
  const [server] = await db.execute(sql`select inet_server_port() as port`);
  const password = await readFile(join(dir, "postgres.secret"), "utf8");
  return `postgres://work_system:${password}@127.0.0.1:${server.port}/postgres`;
}

test("baseline-to-internal migration preserves rows, OIDs, FKs, side-post trigger, and cooperates with DDL guard and migrate:false", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "product schema migrate "));
  const baselineOnlyDir = join(dir, "baseline-only");
  let host;
  t.after(async () => {
    try {
      await host?.close();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  await mkdir(baselineOnlyDir, { recursive: true });
  await cp(
    join(repoMigrationsDir, "0000_baseline.sql"),
    join(baselineOnlyDir, "0000_baseline.sql"),
  );

  // 1. Start from a pre-relocation baseline database (all 98 tables in public) with #1380 DDL guard enabled.
  const release = "a".repeat(40);
  host = await openDatabase(dir, undefined, {
    migrationsDir: baselineOnlyDir,
    release,
  });
  const db = host.db;
  const url = await serverUrl(db, dir);

  // Simulate pre-#1465/#1380 trigger function living in public before relocation.
  await db.execute(
    sql`alter function work_system_internal.ws_require_release() set schema public`,
  );

  // Seed representative data in public product tables and a user-owned table in public with FK.
  const workspaceId = randomUUID();
  await db.execute(
    sql`insert into public.ws_workspace (id, singleton, name, sequence) values (${workspaceId}::uuid, true, 'Acme', 42)`,
  );
  await db.execute(
    sql`insert into public.ws_user (id, name, email) values ('u1', 'Owner', 'owner@example.test')`,
  );
  await db.execute(
    sql`insert into public.ws_member (id, workspace_id, role) values ('u1', ${workspaceId}::uuid, 'owner')`,
  );
  await db.execute(
    sql`insert into public.channels (id, workspace_id, name, type, is_default, creator_id) values ('ch1', ${workspaceId}, 'general', 'workspace', true, 'u1')`,
  );
  await db.execute(
    sql`insert into public.threads (id, channel_id, root_id, path, author_id, body, is_private, agent_post_kind, sync_revision)
        values ('th1', 'ch1', 'th1', '{}', 'u1', 'Original side thread body', false, 'thread', 1)`,
  );
  await db.execute(
    sql`insert into public.projects (id, workspace_id, name, identifier, repository, repository_id, default_branch, visibility)
        values ('p1', ${workspaceId}, 'Core', 'COR', 'org/core', 'repo-1', 'main', 'private')`,
  );
  await db.execute(
    sql`create table public.user_notes (workspace uuid references public.ws_workspace(id), label text)`,
  );
  await db.execute(
    sql`insert into public.user_notes values (${workspaceId}::uuid, 'untouched')`,
  );

  const tableOidsBefore = Array.from(
    await db.execute(
      sql`select c.relname as name, c.oid::text as oid
          from pg_catalog.pg_class c
          join pg_catalog.pg_namespace n on n.oid = c.relnamespace
          where n.nspname = 'public' and c.relkind = 'r' and c.relname <> 'user_notes'
          order by c.relname`,
    ),
  );
  assert.equal(tableOidsBefore.length, 98);

  const userFkBefore = Array.from(
    await db.execute(
      sql`select cl.oid::text as oid, fk.oid::text as fk
          from pg_catalog.pg_constraint fk
          join pg_catalog.pg_class cl on cl.oid = fk.confrelid
          where fk.conrelid = 'public.user_notes'::regclass and fk.contype = 'f'`,
    ),
  );
  assert.equal(userFkBefore.length, 1);

  // 2. #1368 migrate:false refuses unmigrated baseline DB and changes nothing.
  await assert.rejects(
    openDatabase(dir, url, { migrate: false }),
    /This checkout's schema differs from the installed database/,
  );

  // 3. #1380 DDL guard refuses migration from a non-release connection and leaves all tables in public.
  await assert.rejects(
    openDatabase(dir, url),
    /Schema changes on this database run only from its installed release/,
  );
  const stillPublic = await db.execute(
    sql`select count(*)::int as n from information_schema.tables where table_schema = 'public' and table_type = 'BASE TABLE'`,
  );
  assert.equal(stillPublic[0].n, 99);

  // 4. Destination collision inside work_system_internal rolls back the entire migration atomically.
  await db.execute(
    sql`create table work_system_internal.projects (sentinel text)`,
  );
  await assert.rejects(
    openDatabase(dir, url, { release }),
    /already exists in schema "work_system_internal"/,
  );
  const afterRollback = await db.execute(
    sql`select to_regclass('public.ws_workspace') is not null as present`,
  );
  assert.equal(afterRollback[0].present, true);
  await db.execute(sql`drop table work_system_internal.projects`);

  // 5. Release connection applies 20261202T0345_internal_product_schema cleanly.
  const upgraded = await openDatabase(dir, url, { release });
  await upgraded.close();

  // Verify all 98 table OIDs and user FK OID match exactly, and only user_notes remains in public.
  const publicAfter = (
    await db.execute(
      sql`select table_name from information_schema.tables where table_schema = 'public' and table_type = 'BASE TABLE' order by 1`,
    )
  ).map((row) => row.table_name);
  assert.deepEqual(publicAfter, ["user_notes"]);

  const tableOidsAfter = Array.from(
    await db.execute(
      sql`select c.relname as name, c.oid::text as oid
          from pg_catalog.pg_class c
          join pg_catalog.pg_namespace n on n.oid = c.relnamespace
          where n.nspname = 'work_system_internal' and c.relkind = 'r' and c.relname::text in (
            select jsonb_array_elements_text(${JSON.stringify(tableOidsBefore.map(({ name }) => name))}::jsonb)
          )
          order by c.relname`,
    ),
  );
  assert.deepEqual(tableOidsAfter, tableOidsBefore);

  const userFkAfter = Array.from(
    await db.execute(
      sql`select cl.oid::text as oid, fk.oid::text as fk
          from pg_catalog.pg_constraint fk
          join pg_catalog.pg_class cl on cl.oid = fk.confrelid
          where fk.conrelid = 'public.user_notes'::regclass and fk.contype = 'f'`,
    ),
  );
  assert.deepEqual(userFkAfter, userFkBefore);

  // Verify guard trigger function moved to work_system_internal and still guards.
  const [guardFn] = await db.execute(
    sql`select n.nspname as schema_name
        from pg_event_trigger et
        join pg_proc p on p.oid = et.evtfoid
        join pg_namespace n on n.oid = p.pronamespace
        where et.evtname = 'ws_require_release'`,
  );
  assert.equal(guardFn.schema_name, "work_system_internal");

  // 6. #1368 migrate:false succeeds on the migrated DB and reads preserved rows.
  const readonlyOpen = await openDatabase(dir, url, { migrate: false });
  const [ws] = await readonlyOpen.db.select().from(workspaces);
  const [ch] = await readonlyOpen.db.select().from(channels);
  const [th] = await readonlyOpen.db.select().from(threads);
  const [pr] = await readonlyOpen.db.select().from(projects);
  assert.equal(ws.name, "Acme");
  assert.equal(ws.sequence, 42);
  assert.equal(ch.name, "general");
  assert.equal(th.body, "Original side thread body");
  assert.equal(pr.identifier, "COR");
  await readonlyOpen.close();

  // 7. Older baseline-only checkout refuses the migrated DB because relocation is breaking.
  await assert.rejects(
    openDatabase(dir, url, { migrationsDir: baselineOnlyDir }),
    new RegExp(internalSchemaMigrationId),
  );
  await assert.rejects(
    openDatabase(dir, url, {
      migrate: false,
      migrationsDir: baselineOnlyDir,
    }),
    /This checkout's schema differs from the installed database/,
  );

  // 8. Decoy same-named tables in public and search_path=public,pg_catalog do not hijack Drizzle or the side-post trigger.
  await db.execute(
    sql`create table public.threads (id text primary key, body text)`,
  );
  await db.execute(
    sql`create table public.ws_side_post_version (post_id text primary key)`,
  );
  await db.execute(
    sql`insert into public.threads values ('decoy', 'decoy-body')`,
  );

  await db.transaction(async (tx) => {
    await tx.execute(sql`set local search_path = public, pg_catalog`);
    await tx
      .update(threads)
      .set({ body: "Edited side thread body", syncRevision: 2 })
      .where(eq(threads.id, "th1"));
  });

  const versions = await db.select().from(sidePostVersions);
  assert.equal(versions.length, 1);
  assert.equal(versions[0].postId, "th1");
  const decoyVersions = await db.execute(
    sql`select count(*)::int as n from public.ws_side_post_version`,
  );
  assert.equal(decoyVersions[0].n, 0);
  const decoyNotes = await db.execute(sql`select label from public.user_notes`);
  assert.equal(decoyNotes[0].label, "untouched");
});
