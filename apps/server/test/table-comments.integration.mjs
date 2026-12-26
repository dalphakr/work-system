import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openDatabase } from "@work-system/db/connection";
import {
  applyOriginalRowEdit,
  captureOriginalRow,
  prepareOriginalRowTracking,
} from "@work-system/db/original-row-edits";
import {
  events,
  members,
  models,
  workspaces,
} from "@work-system/db/schema/account";
import { builtinRdbSettings } from "@work-system/db/schema/builtin-rdb";
import { notifications } from "@work-system/db/schema/conversations";
import { tableChannels } from "@work-system/db/schema/table-comments";
import { and, eq } from "drizzle-orm";
import { execute, makeRegistry } from "../src/commands.ts";
import { signup } from "./directory-session.fixture.mjs";

test("DC-01/03/06/08 table and row comments follow the current reader and original primary key", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "table-comments-"));
  const host = await openDatabase(dir, undefined, { release: "a".repeat(40) });
  t.after(async () => {
    try {
      await host.close();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
  const { db } = host,
    pg = db.$client;
  const rdb = randomUUID(),
    secret = randomBytes(32).toString("hex");
  await db.insert(workspaces).values({ id: rdb, name: "Data" });
  const a = await signup(host, "Owner", rdb, secret),
    b = await signup(host, "Reader", rdb, secret);
  await db.update(members).set({ role: "owner" }).where(eq(members.id, a.id));
  await db.update(members).set({ role: "member" }).where(eq(members.id, b.id));
  await pg.begin(async (c) => {
    await c`set local role ws_sql_writer`;
    await c`create table public.items(code text,part int,primary key(part,code))`;
    await c`insert into public.items values ('x',1),('x',2)`;
    await c`create table public.no_key(id int)`;
    await c`create table public.only_unique(id int unique)`;
  });
  await db.insert(models).values({
    workspaceId: rdb,
    creatorId: a.id,
    modelId: "fixture",
    alias: "Fixture",
    baseUrl: "http://localhost",
    secret: "",
    keyLast4: "",
  });
  const reg = makeRegistry(host.userSql.available);
  const cmd = (who, name, input) => execute(db, reg, name, input, who.state);
  const addr = { rdb, schema: "public", table: "items" };
  const anchor = {
    columns: [
      { name: "part", type: "int4" },
      { name: "code", type: "text" },
    ],
    values: ["1", "x"],
  };
  const info = (who) => cmd(who, "dataChannel.get", addr);
  const post = (who, extra) =>
    cmd(who, "thread.create", {
      data_channel: addr,
      body: "catalog note",
      ...extra,
    });
  const rows = (who) => cmd(who, "table.rows", addr);
  const counts = async (who, scope = {}) => [
    (await cmd(who, "dataChannel.get", { ...addr, ...scope })).threadCount,
    (
      await cmd(who, "table.list", { rdb, schema: "public", ...scope })
    ).tables.find((r) => r.name === "items").thread_count,
    ...(await cmd(who, "table.rows", { ...addr, ...scope })).rows.map(
      (r) => r.thread_count,
    ),
  ];
  const created = () =>
    db.$count(events, eq(events.type, "dataChannel.created"));
  assert.equal((await info(b)).channelId, null);
  assert.equal((await info(b)).canPost, false);
  await assert.rejects(cmd(b, "dataChannel.ensure", addr), {
    code: "forbidden",
  });
  await assert.rejects(
    post(a, { row_anchor: { ...anchor, values: ["9", "absent"] } }),
    { code: "invalid_input" },
  );
  assert.equal(await db.$count(tableChannels), 0);
  assert.equal(await created(), 0);
  const id = randomUUID();
  const root = await post(a, { id, row_anchor: anchor });
  const { channelId } = root;
  assert.deepEqual(root.row_anchor, anchor);
  assert.equal(root.row_deleted, false);
  assert.equal((await post(a, { id, row_anchor: anchor })).id, id);
  assert.equal(await created(), 3);
  await assert.rejects(
    post(a, { id, row_anchor: { ...anchor, values: ["2", "x"] } }),
    { code: "conflict" },
  );
  await assert.rejects(post(b, {}), { code: "forbidden" });
  await assert.rejects(cmd(b, "channel.join", { channelId }), {
    code: "forbidden",
  });
  assert.equal((await cmd(a, "channel.get", { channelId })).unreadCount, 0);
  assert.ok(
    !(await cmd(a, "channel.list", {})).some((c) => c.id === channelId),
  );
  const mentionable = async () =>
    (await cmd(a, "channel.mentionable", { channelId })).map((p) => p.id);
  const mention = async () =>
    (
      await cmd(a, "thread.create", {
        channelId,
        parentThreadId: id,
        body: `[@Reader](member://${b.id})`,
      })
    ).id;
  const noticesFor = (threadId) =>
    db.$count(
      notifications,
      and(
        eq(notifications.threadId, threadId),
        eq(notifications.userId, b.id),
        eq(notifications.type, "mention"),
      ),
    );
  assert.ok((await mentionable()).includes(b.id));
  assert.equal(await noticesFor(await mention()), 1);
  await cmd(b, "rdb.join", { rdbId: rdb });
  await Promise.all([
    cmd(a, "dataChannel.ensure", addr),
    cmd(b, "dataChannel.ensure", addr),
  ]);
  const privatePost = await post(a, {
    row_anchor: anchor,
    visibility: "private",
  });
  await assert.rejects(cmd(b, "thread.get", { threadId: privatePost.id }), {
    code: "not_found",
  });
  await post(b, {});
  await cmd(b, "thread.create", {
    channelId,
    parentThreadId: id,
    body: "reply",
  });
  await assert.rejects(post(b, { parentThreadId: id, row_anchor: anchor }), {
    code: "invalid_input",
  });
  assert.deepEqual(await counts(a), [3, 3, 2, 0]);
  assert.deepEqual(await counts(b), [2, 2, 1, 0]);
  assert.deepEqual(
    await counts(a, { excludePrivateThreads: true }),
    [2, 2, 1, 0],
  );
  const filtered = (who) =>
    cmd(who, "thread.listInChannel", { channelId, row_anchor: anchor });
  assert.equal((await filtered(a)).threads.length, 2);
  assert.deepEqual(
    (await filtered(b)).threads.map((t) => t.id),
    [id],
  );
  const state = async () =>
    (await cmd(a, "thread.get", { threadId: id })).thread;
  const scope = { workspaceId: rdb, rdbId: rdb, memberId: a.id };
  const [{ oid }] = await pg`select 'public.items'::regclass::oid::int as oid`;
  const target = { schema: addr.schema, table: addr.table, relationOid: oid };
  await db.transaction((tx) => prepareOriginalRowTracking(tx, scope, target));
  async function move(from, to, rollback = false) {
    const oldKey = {
      kind: "primary",
      columns: anchor.columns,
      oldValues: [
        { type: "int4", text: from },
        { type: "text", text: "x" },
      ],
    };
    const proof = await db.transaction((tx) =>
      captureOriginalRow(tx, scope, target, oldKey),
    );
    const change = db.transaction(async (tx) => {
      const next = { type: "int4", text: to };
      assert.equal(
        await applyOriginalRowEdit(tx, scope, target, {
          ...proof,
          op: "update",
          rowKey: { ...oldKey, newValues: [next, oldKey.oldValues[1]] },
          after: { part: next },
        }),
        "applied",
      );
      const [saved] = await tx._.session
        .client`select anchor from work_system_internal.table_row_anchors where thread_id=${id}`;
      assert.deepEqual(saved.anchor, { ...anchor, values: [to, "x"] });
      if (rollback) throw new Error("rollback table comments fixture");
    });
    if (rollback)
      await assert.rejects(change, /rollback table comments fixture/);
    else await change;
  }
  await move("1", "3");
  assert.deepEqual((await state()).row_anchor, {
    ...anchor,
    values: ["3", "x"],
  });
  assert.deepEqual(await counts(a), [3, 3, 0, 2]);
  assert.deepEqual(await counts(b), [2, 2, 0, 1]);
  await move("3", "4", true);
  assert.deepEqual((await state()).row_anchor, {
    ...anchor,
    values: ["3", "x"],
  });
  assert.deepEqual(await counts(b), [2, 2, 0, 1]);
  await move("3", "1");
  await pg`delete from public.items where part=1`;
  assert.equal((await state()).row_deleted, true);
  await pg`insert into public.items values ('x',1)`;
  assert.equal((await state()).row_deleted, false);
  await pg`alter table public.items drop constraint items_pkey, add primary key(code,part)`;
  assert.equal((await state()).row_deleted, true);
  assert.deepEqual(await counts(a), [3, 3, 0, 0]);
  await pg`alter table public.items drop constraint items_pkey, alter column part type bigint, add primary key(part,code)`;
  assert.equal((await state()).row_deleted, true);
  assert.deepEqual(await counts(b), [2, 2, 0, 0]);
  for (const table of ["only_unique", "no_key"])
    await assert.rejects(
      post(a, { data_channel: { ...addr, table }, row_anchor: anchor }),
      { code: "invalid_input" },
    );
  await pg`drop table public.items`;
  assert.equal((await state()).row_deleted, true);
  assert.equal((await info(a)).threadCount, 3);
  const other = { ...addr, table: "no_key" };
  const ensured = await Promise.all([
    cmd(a, "dataChannel.ensure", other),
    cmd(b, "dataChannel.ensure", other),
  ]);
  assert.deepEqual(ensured[0], ensured[1]);
  assert.equal(await created(), 4);
  assert.equal((await cmd(b, "dataChannel.get", other)).threadCount, 0);
  assert.equal(
    (await cmd(b, "dataChannel.get", other)).channelId,
    ensured[0].channelId,
  );
  await pg`create table public.items(code text,part int,primary key(part,code))`;
  await pg`insert into public.items values ('x',1)`;
  assert.equal((await state()).row_deleted, false);
  assert.deepEqual(await counts(b), [2, 2, 1]);
  const search = (who) => cmd(who, "search.threads", { query: "catalog note" });
  assert.ok((await search(b)).results.some((t) => t.id === id));
  await cmd(b, "later.save", { threadId: id });
  assert.equal((await cmd(b, "later.savedCount", {})).count, 1);
  await db
    .insert(builtinRdbSettings)
    .values({ workspaceId: rdb, private: true });
  await cmd(b, "rdb.leave", { rdbId: rdb });
  assert.ok(!(await mentionable()).includes(b.id));
  assert.equal(await noticesFor(await mention()), 0);
  for (const read of [
    () => info(b),
    () => filtered(b),
    () => cmd(b, "thread.get", { threadId: id }),
    () => rows(b),
    () => cmd(b, "channel.get", { channelId }),
  ])
    await assert.rejects(read(), { code: "not_found" });
  assert.equal((await search(b)).count, 0);
  assert.equal((await cmd(b, "later.savedCount", {})).count, 0);
  assert.equal((await info(a)).threadCount, 3);
  assert.ok((await search(a)).results.some((t) => t.id === id));
  assert.deepEqual(await counts(a), [3, 3, 2]);
  await t.test(
    "committed deferrable PKs anchor comments independently of editable keys",
    async () => {
      const address = { ...addr, table: "deferred_items" };
      await pg`create table public.deferred_items(code text,part int,note text,
      primary key(part,code) deferrable initially deferred)`;
      await pg`insert into public.deferred_items values ('x',1,'one'),('x',2,'two')`;
      const page = () => cmd(a, "table.rows", address);
      const [first] = (await page()).rows;
      assert.equal(first.rowKey, null);
      assert.deepEqual(first.row_anchor, anchor);
      const pinned = await post(a, {
        data_channel: address,
        row_anchor: first.row_anchor,
      });
      const items = (await page()).rows;
      assert.deepEqual(
        items.map((r) => r.thread_count),
        [1, 0],
      );
      assert.deepEqual(items[0].row_anchor, anchor);
      const filter = await cmd(a, "thread.listInChannel", {
        channelId: pinned.channelId,
        row_anchor: items[0].row_anchor,
      });
      assert.deepEqual(
        filter.threads.map((t) => t.id),
        [pinned.id],
      );
      const reopened = (await cmd(a, "thread.get", { threadId: pinned.id }))
        .thread;
      assert.deepEqual(reopened.row_anchor, anchor);
      assert.equal(reopened.row_deleted, false);
      await pg`alter table public.deferred_items add unique(note)`;
      const fallback = (await page()).rows[0];
      assert.equal(fallback.rowKey.kind, "unique");
      assert.deepEqual(fallback.rowKey.columns, [
        { name: "note", type: "text" },
      ]);
      assert.deepEqual(fallback.row_anchor, anchor);
      assert.equal(fallback.thread_count, 1);
      for (const table of ["no_key", "only_unique"]) {
        const address = { ...addr, table };
        await pg`insert into public.${pg(table)} values (1)`;
        const [row] = (await cmd(a, "table.rows", address)).rows;
        assert.equal(row.row_anchor, undefined);
        assert.equal(
          row.rowKey?.kind ?? null,
          table === "only_unique" ? "unique" : null,
        );
        await assert.rejects(
          post(a, {
            data_channel: address,
            row_anchor: {
              columns: [{ name: "id", type: "int4" }],
              values: ["1"],
            },
          }),
          { code: "invalid_input" },
        );
      }
    },
  );
});
