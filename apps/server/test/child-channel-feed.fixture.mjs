import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { installationSecret, openDatabase } from "@work-system/db/connection";
import { models, workspaces } from "@work-system/db/schema/account";
import { threads } from "@work-system/db/schema/conversations";
import {
  projectMembers,
  projects,
  repositoryGrants,
} from "@work-system/db/schema/projects";
import { and, eq, inArray } from "drizzle-orm";
import { signup } from "./directory-session.fixture.mjs";

export async function exerciseChildChannelFeed(t, launch) {
  const dir = await mkdtemp(join(tmpdir(), "ws-child-feed-"));
  const host = await openDatabase(dir);
  let server;
  t.after(async () => {
    try {
      await server?.stop();
    } finally {
      try {
        await host.close();
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    }
  });
  const { db } = host;
  const [{ id: workspaceId }] = await db
    .insert(workspaces)
    .values({ name: "Show threads" })
    .returning();
  const authSecret = await installationSecret(dir, "auth.secret");
  const alice = await signup(host, "Alice", workspaceId, authSecret);
  const ben = await signup(host, "Ben", workspaceId, authSecret);
  await db.insert(models).values({
    workspaceId,
    creatorId: alice.id,
    alias: "Fixture",
    modelId: "fixture",
    baseUrl: "http://localhost",
    secret: "",
    keyLast4: "",
  });
  const projectId = randomUUID();
  await db
    .insert(projects)
    .values({
      id: projectId,
      workspaceId,
      name: "Docs",
      identifier: "DOCS",
      repository: "fixture/child-feed",
      repositoryId: projectId,
      defaultBranch: "main",
      visibility: "private",
    });
  for (const [person, role] of [
    [alice, "owner"],
    [ben, "member"],
  ]) {
    await db
      .insert(projectMembers)
      .values({ projectId, userId: person.id, role });
    await db
      .insert(repositoryGrants)
      .values({
        projectId,
        memberId: person.id,
        login: person.id,
        state: "granted",
      });
  }
  const port = (
    await readFile(join(dir, "postgres", "postmaster.pid"), "utf8")
  ).split("\n")[3];
  const password = await readFile(join(dir, "postgres.secret"), "utf8");
  server = await launch(
    dir,
    `postgres://work_system:${password}@127.0.0.1:${port}/postgres`,
  );
  function client(person) {
    return {
      id: person.id,
      async run(name, input) {
        const res = await fetch(server.origin + "/api/commands/" + name, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            cookie: person.state.headers.get("cookie"),
          },
          body: JSON.stringify(input),
        });
        const value = await res.json();
        if (!res.ok)
          throw Object.assign(new Error(name + " " + value.error.message), {
            code: value.error.code,
            status: res.status,
          });
        return value;
      },
    };
  }
  const a = client(alice),
    b = client(ben);
  const create = (name, folderPath) =>
    a.run("channel.create", { projectId, name, folderPath });
  const parent = await create("Docs main", "Docs");
  const sibling = await create("Docs other", "Docs");
  const child = await create("API", "Docs/API/v1");
  const unrelated = await create("Not Docs", "Docs2");
  await b.run("channel.join", { channelId: parent.id });
  const feed = (who, extra = {}, channelId = parent.id) =>
    who.run("thread.listInChannel", {
      channelId,
      subChannels: "threads",
      ...extra,
    });
  const post = (channelId, body, extra = {}) =>
    a.run("thread.create", { channelId, body, ...extra });
  const ids = (page) => page.threads.map((row) => row.id);
  const root = await post(parent.id, "Parent");
  const tie = new Date(Date.now() + 60_000).toISOString();
  await db
    .update(threads)
    .set({ publishedAt: tie, createdAt: tie })
    .where(eq(threads.id, root.id));
  const unread = () =>
    b.run("channel.get", { channelId: parent.id }).then((r) => r.unreadCount);
  const before = await unread();
  assert.equal(before, 1);
  const secret = await post(child.id, "Private child", {
    visibility: "private",
  });
  const nested = await post(child.id, "API root");
  const reply = await post(child.id, "Also in original channel", {
    parentThreadId: nested.id,
    sendToChannel: true,
  });
  const elsewhere = await post(unrelated.id, "Prefix is not a folder");
  const peer = await post(sibling.id, "Peer channel");
  const deleted = await post(child.id, "Deleted");
  await a.run("thread.delete", { threadId: deleted.id });
  const file = { projectId, path: "Docs/notes.md" };
  const { channelId: fileId } = await a.run("fileChannel.ensure", file);
  const comment = await post(fileId, "File root", { file });
  // Make ID the decisive tie breaker even across source channels.
  await db
    .update(threads)
    .set({ publishedAt: tie, createdAt: tie })
    .where(inArray(threads.id, [nested.id, comment.id]));
  const ordered = [root.id, nested.id, comment.id].sort();
  const page = await feed(b);
  assert.deepEqual(ids(page), ordered);
  assert.equal("events" in page, false);
  const row = (page, id) => page.threads.find((r) => r.id === id);
  assert.equal(row(page, root.id).subChannel, undefined);
  assert.equal(row(page, nested.id).channelId, child.id);
  assert.deepEqual(row(page, nested.id).subChannel, {
    name: "API",
    type: "project",
    canPost: false,
  });
  assert.deepEqual(row(page, comment.id).subChannel, {
    name: file.path,
    type: "file",
    canPost: true,
  });
  assert.deepEqual(ids(await feed(a)), ordered);
  assert.equal(row(await feed(a), nested.id).subChannel.canPost, true);
  assert.deepEqual(ids(await feed(b, {}, sibling.id)), [peer.id]);
  assert.deepEqual(ids(await feed(b, { subChannels: "hidden" })), [root.id]);
  for (const id of [reply.id, peer.id, elsewhere.id, deleted.id, secret.id]) {
    await assert.rejects(feed(a, { around: { threadId: id } }), {
      code: "not_found",
      status: 404,
    });
  }
  await assert.rejects(feed(b, { before: secret.id }), {
    code: "not_found",
    status: 404,
  });
  const eventsPage = await feed(b, { subChannels: "events" });
  assert.deepEqual(ids(eventsPage), [root.id]);
  const event = eventsPage.events.find((e) => e.threadId === nested.id);
  assert.ok(event);
  await assert.rejects(feed(b, { around: { eventId: event.id } }), {
    code: "not_found",
    status: 404,
  });
  assert.deepEqual(ids(await feed(b, { around: { at: tie } })), ordered);
  const last = await feed(b, { limit: 1 });
  assert.deepEqual(ids(last), [ordered[2]]);
  const mid = await feed(b, { limit: 1, before: last.nextBefore });
  assert.deepEqual(ids(mid), [ordered[1]]);
  assert.deepEqual(ids(await feed(b, { limit: 1, before: mid.nextBefore })), [
    ordered[0],
  ]);
  const oldest = await feed(b, { limit: 1, around: { threadId: ordered[0] } });
  const newer = await feed(b, { limit: 1, after: oldest.nextAfter });
  assert.deepEqual(ids(newer), [ordered[1]]);
  assert.deepEqual(ids(await feed(b, { limit: 1, after: newer.nextAfter })), [
    ordered[2],
  ]);
  assert.equal(await unread(), before);
  const published = await a.run("thread.publish", {
    threadId: secret.id,
    scope: "thread_only",
  });
  const reopened = await feed(b, { around: { at: published.publishedAt } });
  assert.equal(row(reopened, secret.id).publishedAt, published.publishedAt);
  assert.equal(row(reopened, secret.id).subChannel.name, "API");
  const replyToChild = () =>
    b.run("thread.create", { parentThreadId: nested.id, body: "Reply" });
  const react = () =>
    b.run("reaction.add", { threadId: nested.id, emoji: "👍" });
  await assert.rejects(replyToChild(), { code: "forbidden", status: 403 });
  await assert.rejects(react(), { code: "forbidden", status: 403 });
  await b.run("channel.join", { channelId: child.id });
  assert.equal(row(await feed(b), nested.id).subChannel.canPost, true);
  await replyToChild();
  await react();
  assert.equal(await unread(), before);
  await a.run("channel.setMain", { channelId: sibling.id });
  assert.deepEqual(ids(await feed(b)), [root.id]);
  assert.ok(ids(await feed(b, {}, sibling.id)).includes(nested.id));
  await db
    .delete(projectMembers)
    .where(
      and(
        eq(projectMembers.projectId, projectId),
        eq(projectMembers.userId, b.id),
      ),
    );
  await assert.rejects(feed(b, {}, sibling.id), {
    code: "not_found",
    status: 404,
  });
}
