import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openDatabase } from "@work-system/db/connection";
import { members, user, workspaces } from "@work-system/db/schema/account";
import { threads } from "@work-system/db/schema/conversations";
import {
  projectMembers,
  projects,
  repositoryGrants,
} from "@work-system/db/schema/projects";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { makeRegistry } from "../../commands.js";
import { context } from "../../context.js";

const isoDateTime = z.iso.datetime({ offset: true });

test("thread, search and file comment responses agree on ISO instants reusable by the server", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "ws-thread-timestamps-"));
  const { db, close } = await openDatabase(directory);
  t.after(async () => {
    await close();
    await rm(directory, { recursive: true, force: true });
  });

  const [workspace] = await db
    .insert(workspaces)
    .values({ name: "Thread Timestamps" })
    .returning();
  const workspaceId = workspace.id;
  const registry = makeRegistry();
  const memberId = randomUUID();
  const actor = { memberId, workspaceId, role: "member" };
  await db.insert(user).values({
    id: memberId,
    name: "Ava",
    email: "ava@example.test",
  });
  await db
    .insert(members)
    .values({ id: memberId, workspaceId, role: "member" });
  const run = (command, input = {}) =>
    db.transaction((tx) =>
      registry.commands.get(command).run(input, context(tx, actor)),
    );

  const channel = await run("channel.create", { name: "engineering" });
  const wholeSecond = "2026-12-02T03:01:02.000Z";
  const subSecond = "2026-12-02T03:01:02.123Z";
  const privateTime = "2026-12-02T03:01:03.000Z";

  const createdRoot = await run("thread.create", {
    channelId: channel.id,
    body: "Whole second root timestamp sweep fixture",
  });
  const createdReply = await run("thread.create", {
    parentThreadId: createdRoot.id,
    body: "Sub-second reply timestamp sweep fixture",
  });
  const createdPrivate = await run("thread.create", {
    channelId: channel.id,
    body: "Private post timestamp sweep fixture",
    visibility: "private",
  });

  await db
    .update(threads)
    .set({ createdAt: wholeSecond, publishedAt: wholeSecond })
    .where(eq(threads.id, createdRoot.id));
  await db
    .update(threads)
    .set({ createdAt: subSecond, publishedAt: subSecond })
    .where(eq(threads.id, createdReply.id));
  await db
    .update(threads)
    .set({ createdAt: privateTime })
    .where(eq(threads.id, createdPrivate.id));

  const { thread: root } = await run("thread.get", {
    threadId: createdRoot.id,
  });
  const replies = await run("thread.listReplies", {
    threadId: createdRoot.id,
  });
  const reply = replies.threads[0];
  const { thread: privatePost } = await run("thread.get", {
    threadId: createdPrivate.id,
  });

  assert.ok(
    isoDateTime.safeParse(root.createdAt).success,
    `root createdAt ${root.createdAt} is an ISO date-time`,
  );
  assert.equal(root.createdAt, wholeSecond);
  assert.equal(root.publishedAt, wholeSecond);
  assert.ok(
    isoDateTime.safeParse(reply.createdAt).success,
    `reply createdAt ${reply.createdAt} is an ISO date-time`,
  );
  assert.equal(reply.createdAt, subSecond);
  assert.equal(reply.publishedAt, subSecond);
  assert.equal(privatePost.createdAt, privateTime);
  assert.equal(privatePost.publishedAt, null);

  // The returned timestamp can be sent directly back as an around cursor.
  const around = await run("thread.listInChannel", {
    channelId: channel.id,
    around: { at: root.createdAt },
  });
  assert.ok(around.threads.some((post) => post.id === root.id));
  await db
    .update(threads)
    .set({ editedAt: subSecond })
    .where(eq(threads.id, root.id));
  const { thread: edited } = await run("thread.get", { threadId: root.id });
  assert.equal(edited.editedAt, subSecond);
  assert.equal(edited.createdAt, wholeSecond);

  const destination = await run("channel.create", { name: "shared" });
  const shared = await run("thread.share", {
    threadId: root.id,
    channelId: destination.id,
  });
  assert.equal(shared.source.postedAt, wholeSecond);

  // search.threads keeps publishedAt and createdAt aligned with thread views.
  const search = await run("search.threads", {
    query: "Whole second root timestamp sweep fixture",
  });
  const hit = search.results.find((item) => item.id === root.id);
  assert.ok(hit, "search returns the root thread");
  assert.equal(hit.createdAt, root.createdAt);
  assert.equal(hit.publishedAt, root.publishedAt);

  // fileChannel.get anchors[].postedAt stays aligned with thread.listInChannel.
  const projectId = randomUUID();
  await db.insert(projects).values({
    id: projectId,
    workspaceId,
    name: "Docs",
    identifier: "DOC",
    repository: "org/docs",
    repositoryId: "999",
    defaultBranch: "main",
    visibility: "private",
  });
  await db
    .insert(projectMembers)
    .values({ projectId, userId: memberId, role: "owner" });
  await db.insert(repositoryGrants).values({
    projectId,
    memberId,
    login: "ava",
    state: "granted",
  });
  const file = { projectId, path: "README.md" };
  const { channelId: fileChannelId } = await run("fileChannel.ensure", file);
  const comment = await run("thread.create", {
    channelId: fileChannelId,
    file,
    fileAnchor: { quote: "Hello", prefix: "", suffix: "", line: 1 },
    body: "Anchored comment",
  });
  await db
    .update(threads)
    .set({ createdAt: wholeSecond, publishedAt: wholeSecond })
    .where(eq(threads.id, comment.id));
  const fileInfo = await run("fileChannel.get", file);
  const fileTimeline = await run("thread.listInChannel", {
    channelId: fileChannelId,
  });
  assert.equal(fileInfo.anchors.length, 1);
  assert.equal(fileInfo.anchors[0].postedAt, wholeSecond);
  assert.equal(fileInfo.anchors[0].postedAt, fileTimeline.threads[0].createdAt);
});
