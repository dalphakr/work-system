import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openDatabase } from "@work-system/db/connection";
import { members, models, workspaces } from "@work-system/db/schema/account";
import { builtinRdbSettings } from "@work-system/db/schema/builtin-rdb";
import { eq } from "drizzle-orm";
import { makeRegistry } from "../src/commands.ts";
import { listenToCommands } from "./command-http.fixture.mjs";
import { signup } from "./directory-session.fixture.mjs";

test("DC-05 a table channel follows its OID, survives removal, and reopens by name under current RDB access", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "channel-rename-"));
  const host = await openDatabase(dir, undefined, { release: "a".repeat(40) });
  t.after(async () => {
    await host.close();
    await rm(dir, { recursive: true, force: true });
  });
  const { db } = host,
    pg = db.$client,
    rdb = randomUUID(),
    secret = randomBytes(32).toString("hex");
  await db.insert(workspaces).values({ id: rdb, name: "Data" });
  const a = await signup(host, "Author", rdb, secret),
    b = await signup(host, "Reader", rdb, secret);
  await db.update(members).set({ role: "owner" }).where(eq(members.id, a.id));
  await db.update(members).set({ role: "member" }).where(eq(members.id, b.id));
  await db.insert(models).values({
    workspaceId: rdb,
    creatorId: a.id,
    modelId: "fixture",
    alias: "Test",
    baseUrl: "http://localhost",
    secret: "",
    keyLast4: "",
  });
  await db
    .insert(builtinRdbSettings)
    .values({ workspaceId: rdb, displayName: "Shared records" });
  const { invoke } = await listenToCommands(
    t,
    db,
    makeRegistry(host.userSql.available),
    secret,
  );
  const addr = (table) => ({ rdb, schema: "public", table });
  const refresh = () => invoke(b, "rdb.refreshStructure", { rdbId: rdb });
  const info = (who, name) => invoke(who, "dataChannel.get", addr(name));
  const byId = (who, id) => invoke(who, "channel.get", { channelId: id });
  const post = (name, body) =>
    invoke(a, "thread.create", { data_channel: addr(name), body });
  await pg.begin(async (c) => {
    await c`set local role ws_sql_writer`;
    await c`create table public.original(id int primary key)`;
  });
  await refresh();
  await pg`insert into public.original values(17)`;
  const root = await invoke(a, "thread.create", {
      data_channel: addr("original"),
      body: "original discussion",
      row_anchor: { columns: [{ name: "id", type: "int4" }], values: ["17"] },
    }),
    id = root.channelId;
  const [before] =
    await pg`select 'public.original'::regclass::oid::bigint as oid`;
  await pg`alter table public.original rename to renamed`;
  for (const who of [a, b]) {
    assert.equal((await info(who, "renamed")).channelId, null);
    assert.equal((await byId(who, id)).name, "public.original");
  }
  assert.equal((await refresh()).schema_changed, true);
  const [after] =
    await pg`select 'public.renamed'::regclass::oid::bigint as oid`;
  assert.equal(before.oid, after.oid);
  async function check(exists) {
    for (const who of [a, b]) {
      assert.equal((await info(who, "renamed")).channelId, id);
      const room = await byId(who, id);
      assert.equal(room.name, "public.renamed");
      assert.deepEqual(room.tableTarget, {
        ...addr("renamed"),
        rdbDisplayName: "Shared records",
        exists,
      });
      assert.equal(
        (await invoke(who, "thread.get", { threadId: root.id })).thread
          .channelId,
        id,
      );
      assert.ok(
        (
          await invoke(who, "thread.listInChannel", { channelId: id })
        ).threads.some((row) => row.id === root.id),
      );
    }
  }
  await check(true);
  assert.equal(
    (await invoke(a, "dataChannel.ensure", addr("renamed"))).channelId,
    id,
  );
  assert.equal(
    (await invoke(a, "thread.create", { channelId: id, body: "existing link" }))
      .channelId,
    id,
  );
  for (const who of [a, b]) {
    assert.equal(
      (await invoke(who, "table.rows", addr("renamed"))).rows[0].thread_count,
      1,
    );
    assert.equal(
      (await invoke(who, "table.list", { rdb, schema: "public" })).tables.find(
        (t) => t.name === "renamed",
      ).thread_count,
      2,
    );
  }
  await assert.rejects(info(b, "original"), { status: 404 });
  await pg`create table public.original(id int)`;
  const other = await post("original", "separate table");
  assert.notEqual(other.channelId, id);
  await pg`drop table public.renamed`;
  await refresh();
  await check(false);
  await pg`create table public.renamed(id int primary key)`;
  await refresh();
  const [again] =
    await pg`select 'public.renamed'::regclass::oid::bigint as oid`;
  assert.notEqual(again.oid, before.oid);
  await check(true);
  assert.equal((await post("renamed", "same-name replacement")).channelId, id);
  // FC-09/SD-13: an occupied destination keeps its own discussion.
  await pg`create table public.destination(id int)`;
  const destination = await post(
    "destination",
    "retained destination discussion",
  );
  await pg`drop table public.destination`;
  await refresh();
  assert.equal(
    (await byId(b, destination.channelId)).tableTarget.exists,
    false,
  );
  await pg`alter table public.original rename to destination`;
  for (const who of [a, b]) {
    assert.equal((await info(who, "original")).channelId, other.channelId);
    assert.equal(
      (await info(who, "destination")).channelId,
      destination.channelId,
    );
  }
  await refresh();
  for (const who of [a, b]) {
    for (const [name, row, exists] of [
      ["original", other, false],
      ["destination", destination, true],
    ]) {
      assert.equal((await info(who, name)).channelId, row.channelId);
      assert.deepEqual((await byId(who, row.channelId)).tableTarget, {
        ...addr(name),
        rdbDisplayName: "Shared records",
        exists,
      });
      assert.equal(
        (await invoke(who, "thread.get", { threadId: row.id })).thread
          .channelId,
        row.channelId,
      );
    }
  }
  assert.equal(
    (await invoke(a, "dataChannel.ensure", addr("destination"))).channelId,
    destination.channelId,
  );
  const continued = await post("destination", "current destination discussion");
  assert.equal(continued.channelId, destination.channelId);
  assert.deepEqual(
    (
      await invoke(b, "thread.listInChannel", { channelId: other.channelId })
    ).threads.map((t) => t.id),
    [other.id],
  );
  // Ensure and first post at a previously unregistered destination also
  // resolve a rename that precedes the next scheduled refresh.
  await pg`alter table public.destination rename to ensured`;
  assert.equal(
    (await invoke(a, "dataChannel.ensure", addr("ensured"))).channelId,
    destination.channelId,
  );
  await pg`alter table public.ensured rename to posted`;
  assert.equal(
    (await post("posted", "first post after rename")).channelId,
    destination.channelId,
  );
  for (const who of [a, b])
    assert.equal(
      (await byId(who, destination.channelId)).name,
      "public.posted",
    );
  await pg`alter table public.posted rename to concurrent`;
  const [ensured, posted] = await Promise.all([
    invoke(a, "dataChannel.ensure", addr("concurrent")),
    post("concurrent", "first simultaneous post"),
    refresh(),
  ]);
  assert.equal(ensured.channelId, destination.channelId);
  assert.equal(posted.channelId, destination.channelId);
  assert.equal((await info(b, "concurrent")).threadCount, 4);
  await t.test(
    "a chain follows its OIDs into a free name; a cycle retains its addressed discussions",
    async () => {
      await pg.begin(async (c) => {
        await c`set local role ws_sql_writer`;
        await c`create table public.chain_a(id int primary key)`;
        await c`create table public.chain_b(id int primary key)`;
        await c`insert into public.chain_a values(101)`;
        await c`insert into public.chain_b values(102)`;
      });
      const pinned = (name, value) =>
        invoke(a, "thread.create", {
          data_channel: addr(name),
          body: "discussion " + name,
          row_anchor: {
            columns: [{ name: "id", type: "int4" }],
            values: [String(value)],
          },
        });
      const first = await pinned("chain_a", 101);
      const second = await pinned("chain_b", 102);
      const mappings = async () =>
        (
          await pg`select count(*)::int as n from work_system_internal.table_channels where workspace_id=${rdb}`
        )[0].n;
      const before = await mappings();
      await refresh();
      await pg.begin(async (c) => {
        await c`alter table public.chain_b rename to chain_c`;
        await c`alter table public.chain_a rename to chain_b`;
      });
      const verifyDiscussions = async (firstName, secondName) => {
        for (const who of [a, b]) {
          for (const [name, root] of [
            [firstName, first],
            [secondName, second],
          ]) {
            assert.equal((await info(who, name)).channelId, root.channelId);
            assert.equal(
              (await byId(who, root.channelId)).tableTarget.table,
              name,
            );
            assert.deepEqual(
              (
                await invoke(who, "thread.listInChannel", {
                  channelId: root.channelId,
                })
              ).threads.map((t) => t.id),
              [root.id],
            );
            assert.equal(
              (await invoke(who, "thread.get", { threadId: root.id })).thread
                .channelId,
              root.channelId,
            );
          }
        }
      };
      assert.equal((await refresh()).schema_changed, true);
      await verifyDiscussions("chain_b", "chain_c");
      for (const who of [a, b]) {
        for (const name of ["chain_b", "chain_c"]) {
          const page = await invoke(who, "table.rows", addr(name));
          assert.deepEqual(
            page.rows.map((row) => row.thread_count),
            [1],
          );
        }
      }
      assert.equal(
        (await invoke(a, "dataChannel.ensure", addr("chain_b"))).channelId,
        first.channelId,
      );
      assert.equal(
        (await invoke(a, "dataChannel.ensure", addr("chain_c"))).channelId,
        second.channelId,
      );
      assert.equal(await mappings(), before);
      assert.equal((await refresh()).schema_changed, false);
      await verifyDiscussions("chain_b", "chain_c");
      await assert.rejects(info(b, "chain_a"), { status: 404 });
      await pg.begin(async (c) => {
        await c`alter table public.chain_b rename to chain_a`;
        await c`alter table public.chain_c rename to chain_b`;
      });
      assert.equal((await refresh()).schema_changed, true);
      await verifyDiscussions("chain_a", "chain_b");
      await pg.begin(async (c) => {
        await c`alter table public.chain_a rename to cycle_tmp`;
        await c`alter table public.chain_b rename to chain_a`;
        await c`alter table public.cycle_tmp rename to chain_b`;
      });
      assert.equal((await refresh()).schema_changed, true);
      assert.equal((await refresh()).schema_changed, false);
      await verifyDiscussions("chain_a", "chain_b");
      assert.equal(await mappings(), before);
    },
  );
  await db
    .update(builtinRdbSettings)
    .set({ private: true })
    .where(eq(builtinRdbSettings.workspaceId, rdb));
  await assert.rejects(
    invoke(b, "thread.create", {
      channelId: id,
      body: "revoked",
      row_anchor: { columns: [{ name: "id", type: "int4" }], values: ["17"] },
    }),
    { status: 404 },
  );
  await assert.rejects(byId(b, id), { status: 404 });
  await assert.rejects(info(b, "renamed"), { status: 404 });
  await assert.rejects(invoke(b, "thread.get", { threadId: root.id }), {
    status: 404,
  });
  assert.equal((await byId(a, id)).tableTarget.exists, true);
});
