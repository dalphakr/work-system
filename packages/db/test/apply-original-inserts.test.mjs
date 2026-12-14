import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { sql } from "drizzle-orm";
import { applyOriginalInserts } from "../src/apply-original-inserts.ts";
import { openDatabase } from "../src/connection.ts";
import { members, user, workspaces } from "../src/schema/account.ts";
import { builtinRdbMembers } from "../src/schema/builtin-rdb.ts";

test("approved original inserts commit only with the review transaction", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "original-inserts-"));
  const host = await openDatabase(dir, undefined, { release: "c".repeat(40) });
  t.after(async () => {
    await host.close();
    await rm(dir, { recursive: true, force: true });
  });
  const { db } = host,
    pg = db.$client;
  const workspaceId = randomUUID(),
    memberId = "merger",
    rdbId = workspaceId;
  await db
    .insert(workspaces)
    .values({ id: workspaceId, name: "Data workspace" });
  await db
    .insert(user)
    .values({ id: memberId, name: "Merger", email: "merger@example.test" });
  await db
    .insert(members)
    .values({ id: memberId, workspaceId, role: "member" });
  await db.insert(builtinRdbMembers).values({ memberId });
  await pg.begin(async (tx) => {
    await tx`create table work_system_internal.test_approval (id text primary key,version int not null, approved int not null, changes jsonb not null, applied boolean not null default false)`;
    await tx`create table work_system_internal.test_history (id text primary key)`;
    await tx`set local role ws_sql_writer`;
    await tx`create table public."Review Data"(id bigint generated always as identity primary key, label text unique)`;
    await tx`create table public.unkeyed(label text)`;
    await tx`create table public.explicit_key(id int primary key,label text)`;
  });
  const [oids] =
    await pg`select 'public."Review Data"'::regclass::oid as identity, 'public.unkeyed'::regclass::oid as heap, 'public.explicit_key'::regclass::oid as plain`;
  const cell = (type, text) => ({ type, text });
  function change(table, label, id) {
    const plain = table === "explicit_key",
      keyed = table !== "unkeyed";
    const key = keyed ? cell(plain ? "int4" : "int8", String(id)) : undefined;
    return {
      id: randomUUID(),
      version: 1,
      op: "insert",
      rdbId,
      targetKind: "table",
      targetId: table,
      schemaName: "public",
      tableName: table,
      relationOid: plain ? oids.plain : keyed ? oids.identity : oids.heap,
      after: { ...(key && { id: key }), label: cell("text", label) },
      ...(key && {
        primaryKey: { id: key },
        rowKey: {
          kind: "primary",
          columns: [{ name: "id", type: key.type }],
          newValues: [key],
        },
      }),
    };
  }
  const identity = (label, id) => change("Review Data", label, id);
  async function approval(id, changes) {
    await pg`insert into work_system_internal.test_approval(id,version,approved,changes) values(${id},1,1,${JSON.stringify(changes)}::text::jsonb)`;
  }
  async function merge(id, version = 1, afterInsert) {
    return db.transaction(async (tx) => {
      const [review] = await tx.execute(
        sql`select * from work_system_internal.test_approval where id=${id} for update`,
      );
      assert.equal(review.approved, version);
      assert.equal(review.version, version);
      if (review.applied) return "already-applied";
      await applyOriginalInserts(tx, {
        workspaceId,
        memberId,
        rdbId,
        changes: review.changes,
      });
      if (afterInsert) await afterInsert(tx);
      await tx.execute(
        sql`insert into work_system_internal.test_history values(${id})`,
      );
      await tx.execute(
        sql`update work_system_internal.test_approval set applied=true where id=${id}`,
      );
      return "applied";
    });
  }
  const seq = async () =>
    (
      await pg`select last_value::text as n,is_called as called from public."Review Data_id_seq"`
    )[0];
  const committed = async (id) =>
    (
      await pg`select applied,exists(select from work_system_internal.test_history where id=${id}) as history from work_system_internal.test_approval where id=${id}`
    )[0];
  await approval("rollback", [identity("discard", 8)]);
  const initial = await seq();
  await assert.rejects(
    merge("rollback", 1, () => {
      throw Error("cancel after insert");
    }),
    /cancel after insert/,
  );
  assert.deepEqual(await seq(), initial);
  assert.deepEqual(await committed("rollback"), {
    applied: false,
    history: false,
  });
  assert.equal((await pg`select * from public."Review Data"`).length, 0);
  await approval("first", [
    identity("ahead", 5),
    identity("below", 2),
    change("unkeyed", "same"),
    change("unkeyed", "same"),
    change("explicit_key", "plain", 1),
  ]);
  await assert.rejects(merge("first", 2));
  const results = await Promise.all([merge("first"), merge("first")]);
  assert.deepEqual(results.sort(), ["already-applied", "applied"]);
  assert.equal(await merge("first"), "already-applied");
  assert.deepEqual(await committed("first"), { applied: true, history: true });
  assert.equal((await pg`select * from public.unkeyed`).length, 2);
  assert.deepEqual(
    (await pg`select id::text as id from public."Review Data" order by id`).map(
      (r) => r.id,
    ),
    ["2", "5"],
  );
  assert.equal(
    (
      await pg`insert into public."Review Data"(label) values ('automatic') returning id::text as id`
    )[0].id,
    "6",
  );
  await approval("collision", [identity("discard", 10), identity("wrong", 2)]);
  const before = await seq();
  await assert.rejects(merge("collision"), { code: "conflict" });
  assert.deepEqual(await seq(), before);
  assert.equal(
    (await pg`select label from public."Review Data" where id=2`)[0].label,
    "below",
  );
  assert.deepEqual(await committed("collision"), {
    applied: false,
    history: false,
  });
  let release;
  const hold = new Promise((r) => {
    release = r;
  });
  let notify;
  const reached = new Promise((r) => {
    notify = r;
  });
  await approval("next", [identity("approved", 7)]);
  const inFlight = merge("next", 1, async () => {
    notify();
    await hold;
  });
  await Promise.race([reached, inFlight]);
  const other =
    pg`insert into public."Review Data"(label) values ('concurrent') returning id::text as id`.execute();
  try {
    const deadline = Date.now() + 4000;
    while (
      !(
        await pg`select exists(select from pg_stat_activity where pid<>pg_backend_pid() and wait_event_type='Lock' and query like '%concurrent%' ) as waiting`
      )[0].waiting
    ) {
      assert.ok(Date.now() < deadline, "concurrent DEFAULT did not wait");
      await new Promise((r) => setTimeout(r, 10));
    }
  } finally {
    release();
  }
  await inFlight;
  assert.equal((await other)[0].id, "8");
  // A concurrent refresh can still be reading the reviewed data when the
  // user presses Apply. A long reader must leave no row, history or sequence
  // change. A reader that finishes during the same click must not require a
  // second submission (08 DR-22/23).
  await approval("refresh", [identity("reviewed", 9)]);
  const beforeRefresh = await seq();
  await pg.begin(async (reader) => {
    await reader`select pg_advisory_xact_lock_shared(128006,12)`;
    await assert.rejects(merge("refresh"), { reason: "busy" });
    assert.deepEqual(await committed("refresh"), {
      applied: false,
      history: false,
    });
    assert.deepEqual(await seq(), beforeRefresh);
    assert.equal(
      (await pg`select id from public."Review Data" where id=9`).length,
      0,
    );
  });
  let saving;
  await pg.begin(async (reader) => {
    await reader`select pg_advisory_xact_lock_shared(128006,12)`;
    saving = merge("refresh");
    // Observe the writer's first attempt before releasing the read lock.
    const deadline = Date.now() + 3000;
    while (true) {
      const [other] = await pg`
        select 1 from pg_stat_activity
        where datname = current_database() and pid <> pg_backend_pid()
          and state = 'idle in transaction'
          and query like '%pg_try_advisory_xact_lock(128006,12)%'
      `;
      if (other) break;
      assert.ok(Date.now() < deadline, "identity lock was not attempted");
      await Promise.race([
        saving,
        new Promise((resolve) => setTimeout(resolve, 5)),
      ]);
    }
  });
  assert.equal(await saving, "applied");
  assert.deepEqual(await committed("refresh"), {
    applied: true,
    history: true,
  });
  assert.equal(await merge("refresh"), "already-applied");
  assert.equal(
    (
      await pg`insert into public."Review Data"(label) values ('following') returning id::text`
    )[0].id,
    "10",
  );
  await approval("wrong-target", [
    { ...identity("wrong table", 33), relationOid: oids.heap },
  ]);
  await assert.rejects(merge("wrong-target"), { code: "conflict" });
  await approval("wrong-key", [
    { ...identity("wrong key", 33), primaryKey: { id: cell("int8", "35") } },
  ]);
  await assert.rejects(merge("wrong-key"), { code: "conflict" });
  for (const [table, options, seeds, approved, expected] of [
    ["occupied_up", "start 1 increment 1", [6, 7, 8], 5, 9],
    ["occupied_down", "start -1 increment -2", [-7, -9, -8], -5, -11],
    ["occupied_stride", "start 1 increment 3", [1, 4, 7], 2, 10],
  ]) {
    await pg.begin(async (tx) => {
      await tx`set local role ws_sql_writer`;
      await tx.unsafe(
        `create table public.${table}(id bigint generated always as identity (${options}) primary key,label text)`,
      );
      for (const n of seeds)
        await tx.unsafe(
          `insert into public.${table} overriding system value values ($1,'existing')`,
          [n],
        );
    });
    const [{ oid }] =
      await pg`select to_regclass(${"public." + table})::oid as oid`;
    const target = {
      ...identity("approved", approved),
      tableName: table,
      relationOid: oid,
    };
    await approval(table, [target]);
    const seqState = () =>
      pg.unsafe(
        `select last_value::text,is_called from public.${table}_id_seq`,
      );
    const [initialState] = await seqState();
    await assert.rejects(
      merge(table, 1, () => {
        throw Error("rollback occupied run");
      }),
      /rollback occupied run/,
    );
    assert.deepEqual((await seqState())[0], initialState);
    assert.equal(await merge(table), "applied");
    const [automatic] = await pg.unsafe(
      `insert into public.${table}(label) values ('automatic') returning id::text`,
    );
    assert.equal(automatic.id, String(expected));
    assert.equal(
      (
        await pg.unsafe(
          `select count(*)::int as n from public.${table} where label='existing'`,
        )
      )[0].n,
      seeds.length,
    );
  }
  for (const keyed of [true, false]) {
    const table = keyed ? "indexed_gap" : "heap_gap";
    await pg.begin(async (tx) => {
      await tx`set local role ws_sql_writer`;
      await tx.unsafe(
        `create table public.${table}(id bigint generated always as identity ${keyed ? "primary key" : ""},label text)`,
      );
      await tx.unsafe(
        `insert into public.${table} overriding system value select n,'kept' from generate_series(1,5100) as n where n between 6 and 105 or n>200`,
      );
      if (!keyed)
        await tx.unsafe(
          `insert into public.${table} overriding system value values(6,'duplicate')`,
        );
      await tx.unsafe(`analyze public.${table}`);
    });
    const [{ oid }] =
      await pg`select to_regclass(${"public." + table})::oid as oid`;
    const add = { ...identity("first", 5), tableName: table, relationOid: oid };
    if (!keyed) {
      delete add.primaryKey;
      delete add.rowKey;
    }
    await approval(table, [add]);
    await merge(table, 1, async (tx) => {
      const [stats] = await tx.execute(
        sql`select seq_scan::int as scans from pg_stat_xact_user_tables where relid=${oid}::oid`,
      );
      assert.ok(
        stats.scans <= 2,
        `${table}: ${stats.scans} full scans for one insert`,
      );
    });
    assert.equal(
      (
        await pg.unsafe(
          `insert into public.${table}(label) values('default') returning id::text`,
        )
      )[0].id,
      "106",
    );
  }
  await pg.begin(async (tx) => {
    await tx`set local role ws_sql_writer`;
    await tx`create table public.upper_bound(id bigint generated always as identity (start 9223372036854775805) primary key,label text)`;
    await tx`insert into public.upper_bound overriding system value values(9223372036854775807,'last')`;
  });
  const [upper] = await pg`select 'public.upper_bound'::regclass::oid as oid`;
  await approval("out-of-range", [
    {
      ...identity("approved", "9223372036854775806"),
      tableName: "upper_bound",
      relationOid: upper.oid,
    },
  ]);
  await assert.rejects(merge("out-of-range"), { code: "conflict" });
  assert.deepEqual(await committed("out-of-range"), {
    applied: false,
    history: false,
  });
  assert.equal(
    (
      await pg`insert into public.upper_bound(label) values('rollback') returning id::text`
    )[0].id,
    "9223372036854775805",
  );
  await pg.begin(async (tx) => {
    await tx`set local role ws_sql_writer`;
    await tx`create table public.lower_bound(id bigint generated always as identity (increment -1 start -9223372036854775806) primary key,label text)`;
  });
  const [lower] = await pg`select 'public.lower_bound'::regclass::oid as oid`;
  await approval("last-free", [
    {
      ...identity("approved", "-9223372036854775807"),
      tableName: "lower_bound",
      relationOid: lower.oid,
    },
  ]);
  assert.equal(await merge("last-free"), "applied");
  assert.equal(
    (
      await pg`insert into public.lower_bound(label) values('at-minimum') returning id::text`
    )[0].id,
    "-9223372036854775808",
  );
  // The original belongs to another role. INSERT, SELECT, and sequence
  // SELECT alone do not allow the writer to restart that role's sequence.
  await pg`create table public.foreign_identity(id bigint generated always as identity primary key, label text)`;
  await pg`grant select, insert on public.foreign_identity to ws_sql_reader,ws_sql_writer`;
  await pg`grant select on public.foreign_identity_id_seq to ws_sql_writer`;
  const [foreign] =
    await pg`select 'public.foreign_identity'::regclass::oid as oid`;
  await approval("foreign", [
    {
      ...identity("denied", 1),
      tableName: "foreign_identity",
      relationOid: foreign.oid,
    },
  ]);
  await assert.rejects(merge("foreign"), /sequence must be owned/);
  assert.equal(
    (await pg`select count(*)::integer as n from public.foreign_identity`)[0].n,
    0,
  );
  await pg`alter sequence public."Review Data_id_seq" cache 5`;
  await assert.rejects(merge("rollback"), /definition cannot be verified/);
  await pg`alter sequence public."Review Data_id_seq" cache 1`;
  await approval("wrong-rdb", [
    { ...identity("wrong rdb", 80), rdbId: randomUUID() },
  ]);
  await assert.rejects(merge("wrong-rdb"), { code: "forbidden" });
  await pg`create function public.test_unused_trigger() returns trigger language plpgsql as 'begin raise exception ''unsupported trigger ran''; end'`;
  await pg`create trigger ignored before insert on public.explicit_key for each row execute function public.test_unused_trigger()`;
  await approval("changed-definition", [change("explicit_key", "rejected", 2)]);
  await assert.rejects(
    merge("changed-definition"),
    /definition cannot be verified/,
  );
  assert.equal(
    (await pg`select count(*)::integer as n from public.explicit_key`)[0].n,
    1,
  );
  await pg`delete from work_system_internal.builtin_rdb_members where member_id=${memberId}`;
  await assert.rejects(merge("rollback"), { code: "forbidden" });
});
