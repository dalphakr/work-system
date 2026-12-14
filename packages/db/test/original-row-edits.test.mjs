import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { cp, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  applyAndIdentifyOriginalInsert,
  applyOriginalInserts,
} from "../src/apply-original-inserts.ts";
import { openDatabase } from "../src/connection.ts";
import { runMigrations } from "../src/migrate.ts";
import {
  applyOriginalRowEdit,
  captureOriginalRow,
  observeInsertConflictTarget,
  prepareOriginalRowTracking,
} from "../src/original-row-edits.ts";
import { members, user, workspaces } from "../src/schema/account.ts";

async function originalWorkspace(t, migrationsDir) {
  const dir = await mkdtemp(join(tmpdir(), "row-witness-"));
  const host = await openDatabase(dir, undefined, {
    release: "e".repeat(40),
    migrationsDir,
  });
  t.after(async () => {
    await host.close();
    await rm(dir, { recursive: true, force: true });
  });
  const { db } = host,
    pg = db.$client;
  const workspaceId = randomUUID(),
    scope = { workspaceId, rdbId: workspaceId, memberId: "owner" };
  await db.insert(workspaces).values({ id: workspaceId, name: "Workspace" });
  for (const [id, role] of [
    ["owner", "owner"],
    ["visitor", "member"],
  ]) {
    await db.insert(user).values({ id, name: id, email: `${id}@example.test` });
    await db.insert(members).values({ id, workspaceId, role });
  }
  return { db, pg, scope, workspaceId };
}

test("original row edits follow only observed lifetimes under transactional PG changes", async (t) => {
  const { db, pg, scope, workspaceId } = await originalWorkspace(t);
  await pg.begin(async (c) => {
    await c`set local role ws_sql_writer`;
    await c`create table public.items (a int,b text,label text,note text,primary key(a,b))`;
    await c`create table public.customers (a int,b text,label text, unique nulls not distinct(a,b))`;
    await c`create table public.nullable_keys (a int,b text,label text,unique(a,b))`;
    await c`insert into public.items values (1,'x','before','original'),(2,'x','occupied','other')`;
    await c`insert into public.customers values (1,null,'before')`;
    await c`insert into public.nullable_keys values (1,null,'one'),(1,null,'two'),(1,'x','before')`;
  });
  const target = async (table) => ({
    schema: "public",
    table,
    relationOid: Number(
      (await pg`select to_regclass(${`public.${table}`})::oid as oid`)[0].oid,
    ),
  });
  const items = await target("items"),
    customers = await target("customers"),
    nullable = await target("nullable_keys");
  const cell = (type, text) => ({ type, text });
  const key = (kind, b = "x", a = "1") => ({
    kind,
    columns: [
      { name: "a", type: "int4" },
      { name: "b", type: "text" },
    ],
    oldValues: [cell("int4", a), cell("text", b)],
  });
  const pk = key("primary");
  const capture = (table, k, auth = scope) =>
    db.transaction((tx) => captureOriginalRow(tx, auth, table, k));
  const prepare = (table) =>
    db.transaction((tx) => prepareOriginalRowTracking(tx, scope, table));
  const apply = (table, e) =>
    db.transaction((tx) => applyOriginalRowEdit(tx, scope, table, e));
  const update = (proof, k, after) => ({
    ...proof,
    op: "update",
    after,
    rowKey: {
      ...k,
      newValues: k.columns.map((col, i) => after[col.name] ?? k.oldValues[i]),
    },
  });
  const del = (proof, k) => ({ ...proof, op: "delete", rowKey: k });
  const conflicts = (p) => assert.rejects(p, { code: "conflict" });
  await conflicts(capture(items, pk));
  for (const item of [items, customers, nullable]) await prepare(item);
  await prepare(items);
  await assert.rejects(capture(items, pk, { ...scope, memberId: "visitor" }), {
    code: "forbidden",
  });
  await pg`create table public.other_owner(a int,b text,primary key(a,b))`;
  await pg`grant select on public.other_owner to ws_sql_reader`;
  await pg`grant select,insert,update,delete on public.other_owner to ws_sql_writer`;
  const other = await target("other_owner");
  await assert.rejects(prepare(other), { code: "sql_setup_required" });
  await conflicts(capture(other, pk));
  assert.equal(
    (
      await pg`select count(*)::int as n from pg_trigger where tgrelid='public.other_owner'::regclass`
    )[0].n,
    0,
  );
  const observed = await capture(items, pk);
  const label = (text) => ({ label: cell("text", text) });
  await pg`update public.items set note='external' where a=1`;
  await apply(items, update(observed, pk, label("kept")));
  assert.deepEqual(
    (await pg`select label,note from public.items where a=1`)[0],
    { label: "kept", note: "external" },
  );
  await conflicts(apply(items, update(observed, pk, label("stale"))));
  const before = await capture(items, pk);
  await conflicts(apply(items, update(before, pk, { a: cell("int4", "2") })));
  await apply(items, update(before, pk, { a: cell("int4", "3") }));
  await conflicts(apply(items, del(before, pk)));
  const moved = key("primary", "x", "3");
  const fresh = await capture(items, moved);
  await pg
    .begin(async (c) => {
      await c`delete from public.items where a=3`;
      throw Error("rollback");
    })
    .catch((e) => assert.match(e.message, /rollback/));
  await apply(items, update(fresh, moved, label("next")));
  const original = await capture(items, moved);
  await pg`update public.items set note='different' where a=3`;
  await conflicts(apply(items, del(original, moved)));
  await pg`update public.items set note='external' where a=3`;
  await apply(items, del(original, moved));
  assert.equal(await apply(items, del(original, moved)), "already_deleted");
  await pg`insert into public.items values(3,'x','next','external')`;
  await conflicts(apply(items, del(original, moved)));
  await conflicts(apply(items, update(original, moved, label("wrong"))));
  assert.equal(
    (await pg`select label from public.items where a=3`)[0].label,
    "next",
  );
  const uk = key("unique", null),
    cu = await capture(customers, uk);
  await apply(customers, update(cu, uk, { b: cell("text", "promoted") }));
  const nextKey = key("unique", "promoted");
  const queued = await capture(customers, nextKey);
  await pg`truncate public.customers`;
  assert.equal(await apply(customers, del(queued, nextKey)), "already_deleted");
  await pg`insert into public.customers values(1,'promoted','before')`;
  await conflicts(apply(customers, del(queued, nextKey)));
  await conflicts(capture(nullable, uk));
  const nk = key("unique"),
    n = await capture(nullable, nk);
  await apply(nullable, update(n, nk, { b: cell("text", null) }));
  await conflicts(apply(nullable, del(n, nk)));
  const replaced = await capture(items, moved);
  await pg.begin(async (c) => {
    await c`delete from public.items where a=3`;
    await c`insert into public.items values(3,'x','next','external')`;
  });
  await conflicts(apply(items, del(replaced, moved)));
  await conflicts(apply(items, update(replaced, moved, label("replacement"))));
  const again = await capture(items, moved);
  assert.notEqual(again.originalRowId, replaced.originalRowId);
  const reverseKey = key("primary", "reverse", "3");
  await apply(items, update(again, moved, { b: cell("text", "reverse") }));
  const reversed = await capture(items, reverseKey);
  assert.equal(reversed.originalRowId, again.originalRowId);
  await apply(items, update(reversed, reverseKey, { b: cell("text", "x") }));
  const gap = await capture(items, moved);
  await pg.begin(async (c) => {
    await c`alter table public.items disable trigger ws_original_row_watch`;
    await c`delete from public.items where a=3`;
    await c`insert into public.items values(3,'x','next','external')`;
    await c`alter table public.items enable always trigger ws_original_row_watch`;
  });
  await conflicts(apply(items, del(gap, moved)));
  const pending = await capture(items, moved);
  await pg.begin(async (c) => {
    await c`update public.items set label='concurrent' where a=3`;
    await assert.rejects(apply(items, del(pending, moved)), { reason: "busy" });
  });
  await conflicts(apply(items, del(pending, moved)));
  const lockedRow = await capture(items, moved);
  await pg.begin(async (c) => {
    await c`select from public.items where a=3 for update`;
    await assert.rejects(apply(items, del(lockedRow, moved)), {
      reason: "busy",
    });
  });
  assert.equal(
    (await capture(items, moved)).originalRowId,
    lockedRow.originalRowId,
  );
  await assert.rejects(
    db.transaction(async (tx) => {
      await applyOriginalRowEdit(tx, scope, items, del(lockedRow, moved));
      throw Error("review rollback");
    }),
    /review rollback/,
  );
  assert.equal(
    (await capture(items, moved)).originalRowId,
    lockedRow.originalRowId,
  );
  await conflicts(
    apply(items, del({ ...lockedRow, originalRowId: undefined }, moved)),
  );
  await pg`create function public.test_row_hook() returns trigger language plpgsql as 'begin return new; end'`;
  await pg`create trigger test_extra after update on public.items for each row execute function public.test_row_hook()`;
  await conflicts(capture(items, moved));
  await pg`drop trigger test_extra on public.items`;
  await conflicts(apply(items, del(lockedRow, moved)));
  const restored = await capture(items, moved);
  await pg
    .begin(async (c) => {
      await c`alter table public.items disable trigger ws_original_row_watch`;
      throw Error("reverse DDL");
    })
    .catch((e) => assert.match(e.message, /reverse DDL/));
  assert.equal(
    (await capture(items, moved)).originalRowId,
    restored.originalRowId,
  );
  const add = {
    id: randomUUID(),
    op: "insert",
    targetKind: "table",
    targetId: randomUUID(),
    rdbId: workspaceId,
    schemaName: "public",
    tableName: "items",
    relationOid: items.relationOid,
    after: {
      a: cell("int4", "8"),
      b: cell("text", "key"),
      label: cell("text", "insert"),
      note: cell("text", null),
    },
    primaryKey: { a: cell("int4", "8"), b: cell("text", "key") },
  };
  await db.transaction((tx) =>
    applyOriginalInserts(tx, { ...scope, changes: [add] }),
  );
  assert.equal(
    (await pg`select label from public.items where a=8`)[0].label,
    "insert",
  );
  const [catalog] =
    await pg`select not exists(select from pg_trigger where tgrelid='public.items'::regclass) as old_catalog_accepts`;
  assert.equal(catalog.old_catalog_accepts, false);
  for (const role of ["ws_sql_writer", "ws_sql_reader"]) {
    const [p] =
      await pg`select has_schema_privilege(${role},'work_system_internal','USAGE') as allowed,has_function_privilege(${role},'work_system_internal.follow_original_row()','EXECUTE') as call`;
    assert.deepEqual(p, { allowed: false, call: false });
  }
});

test("DR-14 validates only the explicitly selected collision target and its confirmed lifetime", async (t) => {
  const { db, pg, scope } = await originalWorkspace(t);
  await pg.begin(async (c) => {
    await c`set local role ws_sql_writer`;
    await c`create table public.contacts(id int primary key, email text unique, note text)`;
    await c`insert into public.contacts values(1,'first','A'),(2,'second','B'),(3,null,'C')`;
  });
  const table = {
    schema: "public",
    table: "contacts",
    relationOid: Number(
      (await pg`select 'public.contacts'::regclass::oid as oid`)[0].oid,
    ),
  };
  await db.transaction((tx) => prepareOriginalRowTracking(tx, scope, table));
  const id = (n) => ({ type: "int4", text: String(n) });
  const text = (v) => ({ type: "text", text: v });
  const key = (n) => ({
    kind: "primary",
    columns: [{ name: "id", type: "int4" }],
    oldValues: [id(n)],
  });
  const after = { id: id(1), email: text("second"), note: text("proposed") };
  const select = (n, expected, insert = after, caller = scope) =>
    db.transaction((tx) =>
      observeInsertConflictTarget(tx, caller, table, key(n), insert, expected),
    );
  const conflict = (work) => assert.rejects(work, { code: "conflict" });
  await assert.rejects(
    pg`insert into public.contacts values(1,'second','proposed')`,
    { code: "23505" },
  );
  await assert.rejects(
    pg`insert into public.contacts values(4,'second','proposed')`,
    { code: "23505" },
  );
  const pk = await select(1),
    unique = await select(2);
  assert.notEqual(pk.originalRowId, unique.originalRowId);
  assert.deepEqual(pk.before, {
    id: id(1),
    email: text("first"),
    note: text("A"),
  });
  assert.deepEqual(unique.before, {
    id: id(2),
    email: text("second"),
    note: text("B"),
  });
  assert.deepEqual(await select(2, unique), unique);
  assert.deepEqual(await select(2, unique, { ...after, id: id(4) }), unique);
  await conflict(select(1, undefined, { ...after, id: id(4) }));
  // Selecting the PK row does not resolve a separate UNIQUE collision.
  await conflict(
    db.transaction((tx) =>
      applyOriginalRowEdit(tx, scope, table, {
        ...pk,
        op: "update",
        rowKey: { ...key(1), newValues: [id(1)] },
        after: { email: after.email },
      }),
    ),
  );
  await conflict(select(1, unique));
  await conflict(select(3));
  await conflict(select(3, undefined, { ...after, email: text(null) }));
  await assert.rejects(
    select(2, unique, after, { ...scope, memberId: "visitor" }),
    { code: "forbidden" },
  );
  await pg`update public.contacts set note='changed' where id=2`;
  await conflict(select(2, unique));
  await pg.begin(async (c) => {
    await c`delete from public.contacts where id=2`;
    await c`insert into public.contacts values(2,'second','B')`;
  });
  await conflict(select(2, unique));
  await conflict(
    db.transaction((tx) =>
      applyOriginalRowEdit(tx, scope, table, {
        ...unique,
        op: "update",
        rowKey: { ...key(2), newValues: [id(2)] },
        after: { note: text("stale") },
      }),
    ),
  );
  const fresh = await select(2);
  assert.notEqual(fresh.originalRowId, unique.originalRowId);
  assert.deepEqual(fresh.before, unique.before);
  assert.deepEqual(await select(1, pk), pk);
  assert.deepEqual(
    Array.from(
      await pg`select note from public.contacts order by id`,
      (r) => r.note,
    ),
    ["A", "B", "C"],
  );
});

test("moving a reviewed identity key preserves the next DEFAULT on commit and rollback", async (t) => {
  const { db, pg, scope } = await originalWorkspace(t);
  await pg.begin(async (c) => {
    await c`set local role ws_sql_writer`;
    await c`create table public.items (id int generated by default as identity primary key)`;
  });
  const target = {
    schema: "public",
    table: "items",
    relationOid: Number(
      (await pg`select 'public.items'::regclass::oid as oid`)[0].oid,
    ),
  };
  const insertDefault = async () =>
    (await pg`insert into public.items default values returning id`)[0].id;
  assert.equal(await insertDefault(), 1);
  await db.transaction((tx) => prepareOriginalRowTracking(tx, scope, target));
  const cell = (id) => ({ type: "int4", text: String(id) });
  const key = (id) => ({
    kind: "primary",
    columns: [{ name: "id", type: "int4" }],
    oldValues: [cell(id)],
  });
  const capture = (id) =>
    db.transaction((tx) => captureOriginalRow(tx, scope, target, key(id)));
  const threadId = randomUUID(),
    channelId = randomUUID();
  const anchor = (id) => ({
    columns: [{ name: "id", type: "int4" }],
    values: [String(id)],
  });
  await pg`insert into work_system_internal.channels(id, workspace_id, type, name, creator_id)
    values (${channelId}, ${scope.workspaceId}, 'table', 'public.items', ${scope.memberId})`;
  await pg`insert into work_system_internal.table_channels(channel_id, workspace_id, schema_name, table_name)
    values (${channelId}, ${scope.workspaceId}, 'public', 'items')`;
  await pg`insert into work_system_internal.threads(id, channel_id, root_id, path, author_id, body, is_private)
    values (${threadId}, ${channelId}, ${threadId}, '{}', ${scope.memberId}, 'Pinned comment', false)`;
  await pg`insert into work_system_internal.table_row_anchors(thread_id, anchor)
    values (${threadId}, ${JSON.stringify(anchor(1))}::text::jsonb)`;
  const pinned = async (conn = pg) =>
    (
      await conn`select anchor from work_system_internal.table_row_anchors where thread_id=${threadId}`
    )[0].anchor;
  const first = await capture(1);
  const move = (tx, from, to, proof) =>
    applyOriginalRowEdit(tx, scope, target, {
      ...proof,
      op: "update",
      rowKey: { ...key(from), newValues: [cell(to)] },
      after: { id: cell(to) },
    });
  assert.equal(await db.transaction((tx) => move(tx, 1, 2, first)), "applied");
  assert.deepEqual(await pinned(), anchor(2));
  assert.equal(await insertDefault(), 3);
  const second = await capture(2);
  assert.equal(second.originalRowId, first.originalRowId);
  const sequence = async () =>
    (await pg`select last_value::text,is_called from public.items_id_seq`)[0];
  const prior = await sequence();
  await assert.rejects(
    db.transaction(async (tx) => {
      assert.equal(await move(tx, 2, 4, second), "applied");
      assert.deepEqual(await pinned(tx._.session.client), anchor(4));
      throw Error("rollback reviewed move");
    }),
    /rollback reviewed move/,
  );
  assert.deepEqual(await pinned(), anchor(2));
  assert.deepEqual(await sequence(), prior);
  assert.equal((await capture(2)).originalRowId, first.originalRowId);
  assert.equal(await insertDefault(), 4);
  assert.deepEqual(
    (await pg`select id from public.items order by id`).map((r) => r.id),
    [2, 3, 4],
  );
});

test("DE-14 captures the inserted compound UNIQUE key and rolls its witness back with the row", async (t) => {
  const { db, pg, scope } = await originalWorkspace(t);
  await pg.begin(async (c) => {
    await c`set local role ws_sql_writer`;
    await c`create table public.entries (k bigint, part text, unique nulls not distinct(k,part))`;
    await c`create table public.notes (note text)`;
  });
  const target = async (table) => ({
    schema: "public",
    table,
    relationOid: Number(
      (await pg`select to_regclass(${"public." + table})::oid as oid`)[0].oid,
    ),
  });
  const entries = await target("entries"),
    notes = await target("notes");
  const base = (t) => ({
    id: randomUUID(),
    op: "insert",
    rdbId: scope.rdbId,
    targetId: randomUUID(),
    targetKind: "table",
    schemaName: t.schema,
    tableName: t.table,
    relationOid: t.relationOid,
  });
  const entry = (value) => {
    const after = {
      k: { type: "int8", text: value },
      part: { type: "text", text: null },
    };
    return {
      ...base(entries),
      after,
      rowKey: {
        kind: "unique",
        columns: [
          { name: "k", type: "int8" },
          { name: "part", type: "text" },
        ],
        newValues: [after.k, after.part],
      },
    };
  };
  await db.transaction((tx) => prepareOriginalRowTracking(tx, scope, entries));
  const change = entry("9007199254740993");
  const id = await db.transaction((tx) =>
    applyAndIdentifyOriginalInsert(tx, scope, change),
  );
  assert.equal(typeof id, "string");
  const key = {
    kind: "unique",
    columns: change.rowKey.columns,
    oldValues: change.rowKey.newValues,
  };
  const observed = await db.transaction((tx) =>
    captureOriginalRow(tx, scope, entries, key, id),
  );
  assert.equal(observed.originalRowId, id);
  assert.equal(observed.before.k.text, "9007199254740993");

  let aborted;
  await assert.rejects(
    db.transaction(async (tx) => {
      aborted = await applyAndIdentifyOriginalInsert(
        tx,
        scope,
        entry("9007199254740994"),
      );
      assert.equal(typeof aborted, "string");
      throw Error("cancel insert");
    }),
    /cancel insert/,
  );
  assert.equal(
    (
      await pg`select 1 from work_system_internal.original_row_witness where id=${aborted}`
    ).length,
    0,
  );
  assert.equal(
    (await pg`select 1 from public.entries where k=9007199254740994`).length,
    0,
  );

  const withoutKey = {
    ...base(notes),
    after: { note: { type: "text", text: "saved" } },
  };
  assert.equal(
    await db.transaction((tx) =>
      applyAndIdentifyOriginalInsert(tx, scope, withoutKey),
    ),
    undefined,
  );
  assert.deepEqual(
    (await pg`select note from public.notes`).map((r) => r.note),
    ["saved"],
  );
  assert.equal(
    (await pg`select 1 from pg_trigger where tgrelid='public.notes'::regclass`)
      .length,
    0,
  );
});

test("1440 preserves the existing row witness across the forward migration", async (t) => {
  const older = await mkdtemp(join(tmpdir(), "before-timestamp-witness-"));
  t.after(() => rm(older, { recursive: true, force: true }));
  await cp(new URL("../migrations/", import.meta.url), older, {
    recursive: true,
    filter: (source) =>
      !source.endsWith(".sql") || source.split("/").at(-1) < "20261202T1440",
  });
  const { db, pg, scope } = await originalWorkspace(t, older);
  await pg.begin(async (c) => {
    await c`set local role ws_sql_writer`;
    await c`create table public.legacy_items(id bigint primary key,name text)`;
    await c`insert into public.legacy_items values (2,'legacy')`;
  });
  const [row] =
    await pg`select 'public.legacy_items'::regclass::oid::int as oid`;
  const target = {
    schema: "public",
    table: "legacy_items",
    relationOid: row.oid,
  };
  const key = {
    kind: "primary",
    columns: [{ name: "id", type: "int8" }],
    oldValues: [{ type: "int8", text: "2" }],
  };
  await db.transaction((tx) => prepareOriginalRowTracking(tx, scope, target));
  const capture = (expected) =>
    db.transaction((tx) =>
      captureOriginalRow(tx, scope, target, key, expected),
    );
  const before = await capture();
  await runMigrations(pg);
  assert.deepEqual(await capture(before.originalRowId), before);
  const [security] = await pg`select prosecdef,proconfig,
    not exists(select from aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) acl where acl.grantee=0 and acl.privilege_type='EXECUTE') as private,
    has_function_privilege('ws_sql_writer',p.oid,'EXECUTE') as writer_executes,
    has_function_privilege('ws_sql_reader',p.oid,'EXECUTE') as reader_executes
    from pg_proc p where p.oid='work_system_internal.follow_original_row_v2()'::regprocedure`;
  assert.deepEqual(security, {
    prosecdef: true,
    proconfig: ["search_path=pg_catalog, pg_temp"],
    private: true,
    writer_executes: false,
    reader_executes: false,
  });
});
