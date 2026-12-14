import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openDatabase } from "@work-system/db/connection";
import { members, models, workspaces } from "@work-system/db/schema/account";
import { builtinRdbSettings } from "@work-system/db/schema/builtin-rdb";
import { channelMembers, channels } from "@work-system/db/schema/conversations";
import { eq, inArray } from "drizzle-orm";
import { makeRegistry } from "../src/commands.ts";
import { listenToCommands } from "./command-http.fixture.mjs";
import { signup } from "./directory-session.fixture.mjs";

test("DC-02/03 parent feeds share public roots, preserve private roots and follow current RDB access", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "data-parent-"));
  const host = await openDatabase(dir);
  t.after(async () => {
    await host.close();
    await rm(dir, { recursive: true, force: true });
  });
  const { db } = host;
  const rdb = randomUUID(),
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
  await db.$client`create table public.items(id int primary key)`;
  const { invoke } = await listenToCommands(
    t,
    db,
    makeRegistry(host.userSql.available),
    secret,
  );
  const schema = { rdb, schema: "public" },
    table = { ...schema, table: "items" };
  const get = (who, address) => invoke(who, "dataChannel.get", address);
  const post = (who, data_channel, body, extra = {}) =>
    invoke(who, "thread.create", { data_channel, body, ...extra });
  const page = (who, channelId, subChannels, extra = {}) =>
    invoke(who, "thread.listInChannel", { channelId, subChannels, ...extra });
  const root = (who, id) => invoke(who, "thread.get", { threadId: id });
  const room = (who, id) => invoke(who, "channel.get", { channelId: id });
  for (const addr of [{ rdb }, schema, table])
    assert.equal((await get(b, addr)).channelId, null);
  assert.equal(
    await db.$count(
      channels,
      inArray(channels.type, ["rdb", "schema", "table"]),
    ),
    0,
  );
  await assert.rejects(get(a, { rdb, schema: "work_system_internal" }), {
    status: 404,
  });
  const draft = await post(a, table, "Unpublished", { visibility: "private" });
  assert.deepEqual(
    (await get(a, table)).parents.map((p) => p.channelId),
    [null, null],
  );
  await assert.rejects(root(b, draft.id), { status: 404 });
  const publishId = randomUUID();
  const [publicRoot, replay] = await Promise.all(
    [1, 2].map(() => post(a, table, "Posted from items", { id: publishId })),
  );
  assert.equal(replay.id, publicRoot.id);
  await db.$client`create schema another`;
  await db.$client`create table another.items(id int primary key)`;
  const sibling = await post(
    a,
    { rdb, schema: "another", table: "items" },
    "Other schema",
  );

  const parents = (await get(b, table)).parents;
  const [{ channelId: s }, { channelId: r }] = parents;
  assert.deepEqual(
    parents.map((p) => p.kind),
    ["schema", "rdb"],
  );
  assert.equal((await get(b, schema)).parents[0].channelId, r);
  assert.deepEqual((await get(b, { rdb })).parents, []);
  assert.equal((await room(b, s)).type, "schema");
  assert.equal((await room(b, r)).type, "rdb");
  const schemaRoot = await post(a, schema, "Schema root");
  const rdbRoot = await post(a, { rdb }, "Database root");
  for (const who of [a, b]) {
    for (const parent of [r, s]) {
      const events = await page(who, parent, "events");
      const event = events.events.find((e) => e.threadId === publicRoot.id);
      assert.equal(event.sourceChannelName, "public.items");
      assert.equal(event.sourceChannelId, draft.channelId);
      assert.ok(!events.events.some((e) => e.threadId === draft.id));
      const feed = await page(who, parent, "threads");
      const source = feed.threads.find((t) => t.id === publicRoot.id);
      assert.deepEqual(source.subChannel, {
        name: "public.items",
        type: "table",
        canPost: who === a,
      });
      assert.equal(
        source.channelId,
        (await root(who, source.id)).thread.channelId,
      );
      assert.ok(!feed.threads.some((t) => t.id === draft.id));
      assert.equal(
        feed.threads.some((t) => t.id === sibling.id),
        parent === r,
      );
      assert.equal(
        events.events.some((e) => e.threadId === sibling.id),
        parent === r,
      );
      assert.equal((await room(who, parent)).unreadCount, 0);
    }
    assert.deepEqual(
      (await page(who, r, "hidden")).threads.map((t) => t.id),
      [rdbRoot.id],
    );
    assert.deepEqual(
      (await page(who, s, "hidden")).threads.map((t) => t.id),
      [schemaRoot.id],
    );
    assert.equal(
      (await page(who, r, "threads")).threads.find(
        (t) => t.id === schemaRoot.id,
      ).subChannel.type,
      "schema",
    );
    assert.equal(
      (await invoke(who, "channel.list", {})).some((c) =>
        [r, s, draft.channelId].includes(c.id),
      ),
      false,
    );
  }
  await assert.rejects(post(b, schema, "Not a participant"), { status: 403 });
  const mode = (who, channelId, value) =>
    invoke(who, "channel.setSubChannelDisplay", { channelId, mode: value });
  await assert.rejects(mode(b, r, "hidden"), { status: 403 });
  await mode(a, r, "threads");
  assert.equal((await room(a, r)).subChannelDisplay, "threads");
  assert.equal((await room(b, r)).subChannelDisplay, "events");
  assert.equal((await room(a, s)).subChannelDisplay, "events");
  await invoke(a, "thread.publish", {
    threadId: draft.id,
    scope: "thread_only",
  });
  assert.equal(
    (await page(b, r, "events")).events.filter((e) => e.threadId === draft.id)
      .length,
    1,
  );
  for (let i = 0; i < 10; i++)
    await invoke(a, "thread.create", {
      channelId: draft.channelId,
      parentThreadId: publicRoot.id,
      body: "Public reply " + i,
    });
  for (const channelId of [r, s]) {
    const active = (await page(b, channelId, "events")).events.filter(
      (e) => e.kind === "thread_active",
    );
    assert.deepEqual(
      active.map((e) => [e.threadId, e.replyCount]),
      [[publicRoot.id, 10]],
    );
    assert.equal((await room(b, channelId)).lastReadAt, null);
  }
  const ids = [];
  let before;
  do {
    const batch = await page(b, r, "threads", { limit: 1, before });
    ids.push(...batch.threads.map((row) => row.id));
    before = batch.nextBefore;
  } while (before && ids.length < 8);
  assert.deepEqual(
    ids.sort(),
    [publicRoot.id, schemaRoot.id, rdbRoot.id, draft.id, sibling.id].sort(),
  );
  await invoke(b, "rdb.join", { rdbId: rdb });
  await db
    .insert(builtinRdbSettings)
    .values({ workspaceId: rdb, private: true });
  assert.equal(
    (await page(b, s, "threads")).threads.find((row) => row.id === draft.id)
      .subChannel.canPost,
    true,
  );
  await invoke(b, "rdb.leave", { rdbId: rdb });
  for (const addr of [{ rdb }, schema, table])
    await assert.rejects(get(b, addr), { status: 404 });
  for (const id of [r, s, draft.channelId]) {
    await assert.rejects(room(b, id), { status: 404 });
    for (const mode of ["events", "threads", "hidden"])
      await assert.rejects(page(b, id, mode), { status: 404 });
    assert.equal((await room(a, id)).unreadCount, 0);
  }
  for (const id of ids) await assert.rejects(root(b, id), { status: 404 });
  assert.deepEqual(
    (await page(a, r, "threads")).threads.map((row) => row.id).sort(),
    ids,
  );
  assert.equal(
    await db.$count(
      channelMembers,
      inArray(channelMembers.channelId, [r, s, draft.channelId]),
    ),
    0,
  );
});
