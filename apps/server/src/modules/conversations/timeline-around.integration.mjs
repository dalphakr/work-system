import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openDatabase } from "@work-system/db/connection";
import { members, user, workspaces } from "@work-system/db/schema/account";
import { channels, threads } from "@work-system/db/schema/conversations";
import { fileThreadActivity } from "@work-system/db/schema/file-activity";
import { fileChannels } from "@work-system/db/schema/file-comments";
import { projectMembers, projects } from "@work-system/db/schema/projects";
import { eq } from "drizzle-orm";
import { makeRegistry } from "../../commands.js";
import { context } from "../../context.js";
import { ensureDefaultChannel } from "./channels.ts";

const day = (i, hours = 0) =>
  new Date(Date.UTC(2026, 0, 1 + i, hours)).toISOString();

test("a channel timeline opens around a time or an item and pages both ways (01 R-04, C-14)", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "ws-timeline-around-"));
  const { db, close } = await openDatabase(directory);
  t.after(async () => {
    await close();
    await rm(directory, { recursive: true, force: true });
  });
  const [workspace] = await db
    .insert(workspaces)
    .values({ name: "Around" })
    .returning();
  const registry = makeRegistry();
  async function member(name) {
    const id = randomUUID();
    await db.insert(user).values({ id, name, email: name + "@example.test" });
    await db
      .insert(members)
      .values({ id, workspaceId: workspace.id, role: "member" });
    return {
      id,
      run: (command, input = {}) =>
        db.transaction((tx) =>
          registry.commands.get(command).run(
            input,
            context(tx, {
              workspaceId: workspace.id,
              memberId: id,
              role: "member",
            }),
          ),
        ),
    };
  }
  const reader = await member("reader");
  const writer = await member("writer");
  const channel = await reader.run("channel.create", { name: "Daily" });
  const channelId = channel.id;
  await writer.run("channel.join", { channelId });

  // One post a day at midnight UTC for 60 days.
  const posts = [];
  for (let i = 0; i < 60; i++) {
    const post = await reader.run("thread.create", {
      channelId,
      body: "Day " + i,
    });
    await db
      .update(threads)
      .set({ createdAt: day(i), publishedAt: day(i) })
      .where(eq(threads.id, post.id));
    posts.push(post.id);
  }
  // The writer's private post sits in the middle of the window.
  const secret = await writer.run("thread.create", {
    channelId,
    body: "Private note",
    visibility: "private",
  });
  await db
    .update(threads)
    .set({ createdAt: day(30, 6) })
    .where(eq(threads.id, secret.id));

  const list = (actor, input) =>
    actor.run("thread.listInChannel", { channelId, ...input });
  const ids = (page) => page.threads.map(({ id }) => id);
  const days = (from, to) => posts.slice(from, to + 1);

  // A time with items: the first item at or after it leads the newer half.
  const jump = await list(reader, { around: { at: day(30) }, limit: 20 });
  assert.deepEqual(ids(jump), days(20, 49));
  assert.equal(jump.nextBefore, posts[20]);
  assert.equal(jump.nextAfter, posts[49]);

  // Newer pages continue from nextAfter and keep a cursor for older pages.
  const newer = await list(reader, { after: jump.nextAfter, limit: 20 });
  assert.deepEqual(ids(newer), days(50, 59));
  assert.equal(newer.nextAfter, null);
  assert.equal(newer.nextBefore, posts[50]);
  const older = await list(reader, { before: jump.nextBefore, limit: 20 });
  assert.deepEqual(ids(older), days(0, 19));
  assert.equal(older.nextBefore, null);
  assert.equal("nextAfter" in older, false);

  // No item on that date: the next item after it is the first newer one.
  const gap = await list(reader, { around: { at: day(30, 12) }, limit: 20 });
  assert.deepEqual(ids(gap), days(21, 50));
  assert.equal(gap.threads[10].id, posts[31]);

  // Nothing at or after the time: the page is the newest page.
  const latest = await list(reader, { limit: 20 });
  const past = await list(reader, { around: { at: day(100) }, limit: 20 });
  assert.deepEqual(ids(past), ids(latest));
  assert.equal(past.nextBefore, latest.nextBefore);
  assert.equal(past.nextAfter, null);
  assert.equal("nextAfter" in latest, false);

  // The very beginning has nothing older.
  const start = await list(reader, {
    around: { at: new Date(0).toISOString() },
    limit: 20,
  });
  assert.deepEqual(ids(start), days(0, 19));
  assert.equal(start.nextBefore, null);
  assert.equal(start.nextAfter, posts[19]);

  // R-04 opens at the reader's last read time with the default page size.
  const unread = await list(reader, { around: { at: day(5, 1) } });
  assert.deepEqual(ids(unread), days(0, 55));
  assert.equal(unread.threads[6].id, posts[6]);
  assert.equal(unread.nextAfter, posts[55]);

  // An item anchor starts at that item.
  const item = await list(reader, {
    around: { threadId: posts[40] },
    limit: 20,
  });
  assert.deepEqual(ids(item), days(30, 59));
  assert.equal(item.nextAfter, null);

  // Private posts stay with their author.
  const writerJump = await list(writer, {
    around: { at: day(30) },
    limit: 20,
  });
  assert.equal(ids(writerJump).includes(secret.id), true);
  assert.equal(ids(jump).includes(secret.id), false);
  await assert.rejects(
    list(reader, { around: { threadId: secret.id }, limit: 20 }),
    { code: "not_found" },
  );

  // An item from another channel isn't an anchor here.
  const other = await reader.run("channel.create", { name: "Other" });
  const elsewhere = await reader.run("thread.create", {
    channelId: other.id,
    body: "Elsewhere",
  });
  await assert.rejects(list(reader, { around: { threadId: elsewhere.id } }), {
    code: "not_found",
  });
  await assert.rejects(
    list(reader, { before: posts[10], around: { at: day(1) } }),
  );
});

test("parent channel file activity opens around a time and pages newer (01 C-14, C-23; 06 FC-07)", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "ws-activity-around-"));
  const { db, close } = await openDatabase(directory);
  t.after(async () => {
    await close();
    await rm(directory, { recursive: true, force: true });
  });
  const [workspace] = await db
    .insert(workspaces)
    .values({ name: "Activity" })
    .returning();
  const projectId = randomUUID();
  await db.insert(projects).values({
    id: projectId,
    workspaceId: workspace.id,
    name: "Core",
    identifier: "COR",
    repository: "fixture/core",
    repositoryId: "core-fixture",
    defaultBranch: "main",
    visibility: "private",
  });
  const memberId = randomUUID();
  const actor = { memberId, workspaceId: workspace.id, role: "owner" };
  await db
    .insert(user)
    .values({ id: memberId, name: "owner", email: "owner@example.test" });
  await db
    .insert(members)
    .values({ id: memberId, workspaceId: workspace.id, role: "owner" });
  await db
    .insert(projectMembers)
    .values({ projectId, userId: memberId, role: "owner" });
  const registry = makeRegistry();
  const run = (command, input) =>
    db.transaction((tx) =>
      registry.commands.get(command).run(input, context(tx, actor)),
    );
  const parent = await db.transaction((tx) =>
    ensureDefaultChannel(context(tx, actor), projectId),
  );
  const fileChannelId = randomUUID();
  await db.insert(channels).values({
    id: fileChannelId,
    workspaceId: workspace.id,
    type: "file",
    name: "notes.md",
    projectId,
    creatorId: memberId,
  });
  await db
    .insert(fileChannels)
    .values({ channelId: fileChannelId, projectId, path: "docs/notes.md" });
  const posted = [];
  for (let i = 0; i < 30; i++) {
    const id = randomUUID();
    await db.insert(threads).values({
      id,
      channelId: fileChannelId,
      rootId: id,
      path: [],
      authorId: memberId,
      body: "Comment " + i,
      isPrivate: false,
      createdAt: day(i),
      publishedAt: day(i),
    });
    await db.insert(fileThreadActivity).values({
      threadId: id,
      channelId: parent.id,
      postedAt: new Date(day(i)),
    });
    posted.push(id);
  }
  const list = (input) =>
    run("fileChannel.listActivity", { channelId: parent.id, ...input });
  // Items stay newest first, as before.
  const ids = (page) => page.items.map(({ threadId }) => threadId).reverse();

  const jump = await list({ around: day(15), limit: 10 });
  assert.deepEqual(ids(jump), posted.slice(5, 25));
  assert.deepEqual(jump.nextBefore, { postedAt: day(5), threadId: posted[5] });
  assert.deepEqual(jump.nextAfter, {
    postedAt: day(24),
    threadId: posted[24],
  });
  const newer = await list({ after: jump.nextAfter, limit: 10 });
  assert.deepEqual(ids(newer), posted.slice(25));
  assert.equal(newer.nextAfter, null);

  const latest = await list({ limit: 10 });
  const past = await list({ around: day(100), limit: 10 });
  assert.deepEqual(ids(past), ids(latest));
  assert.equal(past.nextAfter, null);
  assert.equal("nextAfter" in latest, false);
  await assert.rejects(
    list({ before: latest.nextBefore, around: day(1), limit: 10 }),
  );
});
