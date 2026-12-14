import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openDatabase } from "@work-system/db/connection";
import {
  members,
  models,
  user,
  workspaces,
} from "@work-system/db/schema/account";
import { builtinRdbSettings } from "@work-system/db/schema/builtin-rdb";
import { channels, notifications } from "@work-system/db/schema/conversations";
import { tableChannels } from "@work-system/db/schema/table-comments";
import { eq, inArray } from "drizzle-orm";
import { makeRegistry } from "../src/commands.ts";
import { listenToCommands } from "./command-http.fixture.mjs";
import { signup } from "./directory-session.fixture.mjs";

test("DC-10 discovers joined RDBs without channels, shares once and masks a revoked source", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "share-to-data-"));
  const host = await openDatabase(dir, undefined, { release: "a".repeat(40) });
  t.after(async () => {
    await host.close();
    await rm(dir, { recursive: true, force: true });
  });
  const db = host.db;
  const rdb = randomUUID();
  const secret = randomBytes(32).toString("hex");
  await db.insert(workspaces).values({ id: rdb, name: "Workspace" });
  const a = await signup(host, "Owner", rdb, secret);
  const b = await signup(host, "Member", rdb, secret);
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
    .values({ workspaceId: rdb, displayName: "Records" });
  await db.$client`create schema shared`;
  await db.$client`create table shared.items(id int primary key)`;
  const { invoke } = await listenToCommands(
    t,
    db,
    makeRegistry(host.userSql.available),
    secret,
  );
  const room = await invoke(a, "channel.create", { name: "Discussion" });
  await invoke(b, "channel.join", { channelId: room.id });
  const source = await invoke(a, "thread.create", {
    channelId: room.id,
    body: "Public origin",
  });
  const targets = (who, id) =>
    invoke(who, "thread.shareTargets", { threadId: id });
  const root = {
    id: rdb,
    display_name: "Records",
    has_viewers_without_access: false,
  };
  const address = { rdb, schema: "shared", table: "items" };
  const shareId = randomUUID();
  const request = {
    shareId,
    threadId: source.id,
    body: "Read this",
    data_channel: address,
  };
  assert.deepEqual((await targets(a, source.id)).rdbs, [root]);
  // Warm the sender's self DM before measuring identical HTTP reads.
  async function measuredPublicTargets() {
    let statements = 0;
    const options = db.$client.options;
    const original = options.debug;
    options.debug = () => {
      statements++;
    };
    try {
      const result = await targets(a, source.id);
      assert.deepEqual(result.rdbs, [root]);
      assert(statements > 0);
      return { statements, readers: result.people.length + 1 };
    } finally {
      options.debug = original;
    }
  }
  const small = await measuredPublicTargets();
  const extras = Array.from({ length: 24 }, (_, i) => ({
    id: randomUUID(),
    name: `Reader ${i}`,
    email: `reader-${i}@example.test`,
  }));
  await db.insert(user).values(extras);
  await db
    .insert(members)
    .values(extras.map(({ id }) => ({ id, workspaceId: rdb, role: "member" })));
  const large = await measuredPublicTargets();
  assert.equal(small.readers, 2);
  assert.equal(large.readers, 26);
  t.diagnostic(
    `Public thread.shareTargets: ${small.readers} readers / ${small.statements} SQL statements; ${large.readers} readers / ${large.statements} SQL statements.`,
  );
  assert.equal(large.statements, small.statements);
  assert.deepEqual((await targets(b, source.id)).rdbs, []);
  await assert.rejects(invoke(b, "thread.share", request), { status: 403 });
  const self = await invoke(a, "dm.open", { memberId: a.id });
  const personal = await invoke(a, "thread.create", {
    channelId: self.id,
    body: "Only the sender can see this",
  });
  assert.deepEqual((await targets(a, personal.id)).rdbs, [
    { ...root, has_viewers_without_access: true },
  ]);
  await invoke(b, "rdb.join", { rdbId: rdb });
  for (const who of [a, b]) {
    assert.deepEqual((await targets(who, source.id)).rdbs, [root]);
    assert(
      (await invoke(who, "schema.list", { rdb })).schemas.some(
        (s) => s.name === address.schema,
      ),
    );
    assert(
      (
        await invoke(who, "table.list", { rdb, schema: address.schema })
      ).tables.some((t) => t.name === address.table),
    );
    assert.equal(
      (await invoke(who, "dataChannel.get", address)).channelId,
      null,
    );
  }
  const channelCount = () =>
    db.$count(channels, inArray(channels.type, ["rdb", "schema", "table"]));
  assert.equal(await channelCount(), 0);
  await assert.rejects(
    invoke(b, "thread.share", { ...request, channelId: room.id }),
    { status: 400 },
  );
  const [first, retry] = await Promise.all(
    [1, 2].map(() => invoke(b, "thread.share", request)),
  );
  assert.equal(first.id, shareId);
  assert.deepEqual(retry, first);
  assert.deepEqual(await invoke(b, "thread.share", request), first);
  assert.equal(first.source.id, source.id);
  assert.equal(
    (await invoke(a, "dataChannel.get", address)).channelId,
    first.channelId,
  );
  assert.equal(await db.$count(tableChannels), 1);
  assert.equal((await invoke(a, "dataChannel.get", address)).threadCount, 1);
  assert.equal(
    (await invoke(a, "thread.listShares", { threadId: source.id })).length,
    1,
  );
  assert.equal(
    (
      await db
        .select()
        .from(notifications)
        .where(eq(notifications.threadId, shareId))
    ).filter((n) => n.type === "share").length,
    1,
  );
  await assert.rejects(
    invoke(b, "thread.share", { ...request, body: "Different" }),
    { status: 409 },
  );
  // A rejected UUID reuse rolls back even the newly created schema channel.
  await db.$client`create schema other_destination`;
  await assert.rejects(
    invoke(b, "thread.share", {
      ...request,
      data_channel: { rdb, schema: "other_destination" },
    }),
    { status: 409 },
  );
  assert.equal(
    (await invoke(a, "dataChannel.get", { rdb, schema: "other_destination" }))
      .channelId,
    null,
  );
  for (const dest of [{ rdb }, { rdb, schema: "shared" }]) {
    const shared = await invoke(b, "thread.share", {
      threadId: source.id,
      shareId: randomUUID(),
      data_channel: dest,
    });
    assert.equal(
      shared.channelId,
      (await invoke(a, "dataChannel.get", dest)).channelId,
    );
  }
  // Keep the destination readable while revoking only the source.
  await db
    .update(builtinRdbSettings)
    .set({ private: true })
    .where(eq(builtinRdbSettings.workspaceId, rdb));
  const inside = await invoke(a, "thread.create", {
    data_channel: address,
    body: "Confidential original",
  });
  const outside = await invoke(a, "thread.share", {
    threadId: inside.id,
    shareId: randomUUID(),
    channelId: room.id,
    body: "Shared discussion",
  });
  const card = async (who) =>
    (await invoke(who, "thread.get", { threadId: outside.id })).thread;
  assert.equal((await card(b)).source.id, inside.id);
  const reply = await invoke(b, "thread.create", {
    parentThreadId: outside.id,
    body: "Still readable",
  });
  await invoke(b, "rdb.leave", { rdbId: rdb });
  assert.deepEqual((await targets(b, source.id)).rdbs, []);
  assert.deepEqual((await targets(a, personal.id)).rdbs, [root]);
  await assert.rejects(invoke(b, "thread.get", { threadId: inside.id }), {
    status: 404,
  });
  await assert.rejects(invoke(b, "thread.share", request), { status: 404 });
  const masked = await card(b);
  assert.equal(masked.shared, true);
  assert.equal(masked.source, null);
  for (const secret of [inside.id, inside.body, inside.channelId])
    assert(!JSON.stringify(masked).includes(secret));
  assert.equal(
    (await invoke(b, "thread.listReplies", { threadId: outside.id })).threads[0]
      .id,
    reply.id,
  );
  assert.equal((await card(a)).source.id, inside.id);
});
