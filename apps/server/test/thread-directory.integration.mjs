import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openDatabase } from "@work-system/db/connection";
import { members, models, workspaces } from "@work-system/db/schema/account";
import {
  channelMembers,
  channels,
  threads,
} from "@work-system/db/schema/conversations";
import { eq } from "drizzle-orm";
import { execute, makeRegistry } from "../src/commands.ts";
import { principal } from "../src/modules/account/auth.ts";
import { QueryRuntime } from "../src/modules/structured-data/query.ts";
import { backfillThreadBodies } from "../src/thread-body-parts.ts";
import { signup } from "./directory-session.fixture.mjs";

test("DB-05 and SD-34 apply live thread visibility and Markdown labels before member SQL", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "thread-directory-"));
  const host = await openDatabase(dir, undefined, { release: "a".repeat(40) });
  const { db, userSql } = host;
  const ws = randomUUID(),
    otherWs = randomUUID(),
    secret = randomBytes(32).toString("hex");
  const runtime = new QueryRuntime(
    userSql,
    ws,
    "test-generation",
    new AbortController().signal,
  );
  runtime.activateVerifiedGeneration("test-generation");
  t.after(async () => {
    await runtime.drainForMaintenance();
    await host.close();
    await rm(dir, { recursive: true, force: true });
  });
  await db.insert(workspaces).values([
    { id: ws, name: "One" },
    { id: otherWs, name: "Two", singleton: false },
  ]);
  const a = await signup(host, "Alice", ws, secret),
    b = await signup(host, "Bob", ws, secret),
    c = await signup(host, "Other", otherWs, secret);
  await db.update(members).set({ role: "member" }).where(eq(members.id, b.id));
  await db.insert(models).values({
    workspaceId: ws,
    creatorId: a.id,
    modelId: "fixture",
    alias: "Test",
    baseUrl: "http://localhost",
    secret: "",
    keyLast4: "",
  });
  const registry = makeRegistry(userSql.available, runtime);
  const cmd = (who, name, input) =>
    execute(db, registry, name, input, who.state);
  const query = async (who, sql) =>
    (
      await cmd(who, "data.query", {
        rdb: "workspace",
        query_id: (await db.$client`select uuidv7() as id`)[0].id,
        sql,
      })
    ).rows;
  const channelId = randomUUID(),
    dm = randomUUID(),
    hiddenThread = randomUUID(),
    post = randomUUID(),
    missing = randomUUID();
  await db.insert(channels).values([
    {
      id: channelId,
      name: "General",
      type: "workspace",
      workspaceId: ws,
      creatorId: a.id,
    },
    { id: dm, name: "", type: "self", workspaceId: ws, creatorId: a.id },
  ]);
  await db.insert(channelMembers).values([
    { channelId, userId: a.id },
    { channelId, userId: b.id },
    { channelId: dm, userId: a.id },
  ]);
  const thread = (who, id) =>
    cmd(who, "thread.get", { threadId: id }).then((x) => x.thread);
  await cmd(a, "thread.create", {
    id: hiddenThread,
    channelId,
    visibility: "private",
    body: "classified thread",
  });
  await cmd(a, "thread.create", {
    id: post,
    channelId,
    visibility: "private",
    body: "draft",
  });
  const original = `😀 [SecretTitle](thread://${hiddenThread}) | [SelfTitle][ref] | [Absent](thread://${missing})\n\n[ref]: /#/channel/${dm}`;
  await cmd(a, "thread.update", { threadId: post, body: original });
  const byId = (id) =>
    `select body,visibility,posted_at,updated_at from work_system.threads where id='${id}'`;
  assert.equal((await query(a, byId(post)))[0][1], "private");
  assert.deepEqual(await query(b, byId(post)), []);
  await assert.rejects(thread(b, post), { code: "not_found" });
  const published = await cmd(a, "thread.publish", { threadId: post });
  const [alice] = await query(a, byId(post)),
    [bob] = await query(b, byId(post));
  assert.equal(bob[1], "public");
  assert.equal(bob[3], null);
  assert.equal(Date.parse(bob[2]), Date.parse(published.publishedAt));
  assert.match(alice[0], /SecretTitle/);
  assert.match(alice[0], /SelfTitle/);
  assert.doesNotMatch(alice[0], /Absent/);
  assert.doesNotMatch(bob[0], /SecretTitle|SelfTitle|Absent/);
  assert.equal(bob[0].match(/Private conversation/g).length, 3);
  assert.ok(bob[0].startsWith("😀 [Private conversation]"));
  assert.equal((await thread(b, post)).body, original);
  const hits = (s) =>
    `select count(*) from work_system.threads where id='${post}' and lower(body) like '%${s}%'`;
  assert.deepEqual(await query(a, hits("secrettitle")), [["1"]]);
  assert.deepEqual(await query(b, hits("secrettitle")), [["0"]]);
  assert.deepEqual(await query(b, hits("private conversation")), [["1"]]);
  const edited = await cmd(a, "thread.update", {
    threadId: post,
    body: original + "!",
  });
  assert.equal(
    Date.parse((await query(b, byId(post)))[0][3]),
    Date.parse(edited.editedAt),
  );
  assert.deepEqual(await query(b, byId(hiddenThread)), []);
  await cmd(a, "thread.publish", { threadId: hiddenThread });
  assert.match((await query(b, byId(post)))[0][0], /SecretTitle/);
  await cmd(a, "thread.delete", { threadId: hiddenThread });
  assert.deepEqual(await query(a, byId(hiddenThread)), []);
  await assert.rejects(thread(a, hiddenThread), { code: "not_found" });
  assert.doesNotMatch((await query(a, byId(post)))[0][0], /SecretTitle/);

  // A legacy post did not go through this server's write-side parser.
  const legacy = randomUUID();
  await db.insert(threads).values({
    id: legacy,
    rootId: legacy,
    path: [],
    channelId,
    authorId: a.id,
    isPrivate: false,
    body: original,
  });
  assert.equal((await query(b, byId(legacy)))[0][0], "Private conversation");
  await backfillThreadBodies(db);
  assert.match((await query(a, byId(legacy)))[0][0], /SelfTitle/);
  assert.doesNotMatch((await query(b, byId(legacy)))[0][0], /SelfTitle/);
  assert.equal(
    (await db.select().from(threads).where(eq(threads.id, legacy)))[0].body,
    original,
  );
  // An older writer can change the body without producing offsets.
  // Its transaction must invalidate the old offsets before it commits.
  const changed = "A later revision: " + original;
  await db.update(threads).set({ body: changed }).where(eq(threads.id, legacy));
  assert.equal((await query(b, byId(legacy)))[0][0], "Private conversation");
  await backfillThreadBodies(db);
  assert.ok(
    (await query(b, byId(legacy)))[0][0].startsWith("A later revision: 😀"),
  );
  assert.equal((await thread(b, legacy)).body, changed);
  // The same reader gains earlier public group messages on entry, then
  // loses both the old post and its link caption on leaving.
  const groupId = randomUUID(),
    oldId = randomUUID(),
    draftId = randomUUID(),
    replyId = randomUUID();
  await db
    .insert(channels)
    .values({
      id: groupId,
      name: "History",
      type: "group_dm",
      workspaceId: ws,
      creatorId: a.id,
    });
  await db.insert(channelMembers).values({ channelId: groupId, userId: a.id });
  const groupPost = (id, body, extra = {}) =>
    cmd(a, "thread.create", { id, channelId: groupId, body, ...extra });
  await groupPost(oldId, "Before joining");
  await groupPost(draftId, "Before joining private", { visibility: "private" });
  await groupPost(replyId, "Reply", { parentThreadId: oldId });
  await db
    .update(threads)
    .set({ authorAgent: "Writer" })
    .where(eq(threads.id, replyId));
  const groupLink = `[GroupCaption](thread://${oldId})`;
  await cmd(a, "thread.update", { threadId: post, body: groupLink });
  assert.deepEqual(await query(b, byId(oldId)), []);
  await assert.rejects(thread(b, oldId), { code: "not_found" });
  assert.doesNotMatch((await query(b, byId(post)))[0][0], /GroupCaption/);
  await cmd(a, "channel.addMembers", { channelId: groupId, memberIds: [b.id] });
  assert.equal(
    (await query(b, byId(oldId)))[0][0],
    (await thread(b, oldId)).body,
  );
  assert.deepEqual(await query(b, byId(draftId)), []);
  await assert.rejects(thread(b, draftId), { code: "not_found" });
  const ref = await thread(b, replyId);
  assert.deepEqual(
    await query(
      b,
      `select id,channel_id,parent_id,author_member_id,author_agent from work_system.threads where id='${replyId}'`,
    ),
    [
      [
        ref.id,
        ref.channelId,
        ref.parentThreadId,
        ref.authorId,
        ref.authorAgent,
      ],
    ],
  );
  assert.equal((await query(b, byId(post)))[0][0], groupLink);
  await cmd(b, "channel.leave", { channelId: groupId });
  assert.deepEqual(await query(b, byId(oldId)), []);
  await assert.rejects(thread(b, oldId), { code: "not_found" });
  assert.doesNotMatch((await query(b, byId(post)))[0][0], /GroupCaption/);
  const ids = (conn) => conn`select id from work_system.threads`;
  assert.equal((await userSql.run("read", ids)).length, 0);
  for (const [who, source] of [
    [a, "plugin"],
    [c, "member"],
  ]) {
    const rows = await db.transaction(async (tx) => {
      const identity = await principal(tx, who.state);
      return userSql.withProductViewer({ db: tx, ...identity }, source, ids);
    });
    assert.equal(rows.length, 0);
  }
  t.diagnostic(
    "Author-visible label hits 1, other reader 0; same stored Markdown, 3 hidden labels; scope-free/plugin/foreign 0.",
  );
});
