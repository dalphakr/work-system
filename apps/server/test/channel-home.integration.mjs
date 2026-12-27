import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openDatabase } from "@work-system/db/connection";
import { models, workspaces } from "@work-system/db/schema/account";
import { builtinRdbSettings } from "@work-system/db/schema/builtin-rdb";
import {
  channelMembers,
  channels,
  notifications,
  threads,
} from "@work-system/db/schema/conversations";
import {
  projectMembers,
  projects,
  repositoryGrants,
} from "@work-system/db/schema/projects";
import { conversationChannel } from "@work-system/protocol/conversations";
import { and, eq } from "drizzle-orm";
import { makeRegistry } from "../src/commands.ts";
import { listenToCommands } from "./command-http.fixture.mjs";
import { signup } from "./directory-session.fixture.mjs";

test("channel lists and inbox counts agree with individual channel reads", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "ws-channel-home-"));
  const host = await openDatabase(dir);
  t.after(async () => {
    await host.close();
    await rm(dir, { recursive: true, force: true });
  });
  const db = host.db;
  const workspaceId = randomUUID();
  const secret = randomBytes(32).toString("hex");
  await db.insert(workspaces).values({ id: workspaceId, name: "Home" });
  const me = await signup(host, "Reader", workspaceId, secret);
  const peer = await signup(host, "Peer", workspaceId, secret);
  await db.insert(models).values({
    workspaceId,
    creatorId: me.id,
    modelId: "fixture",
    alias: "Fixture",
    baseUrl: "http://localhost",
    secret: "",
    keyLast4: "",
  });
  const { invoke } = await listenToCommands(t, db, makeRegistry(), secret);
  const call = (name, body = {}) => invoke(me, name, body);
  const get = (channelId) => call("channel.get", { channelId });
  const projectId = randomUUID();
  await db.insert(projects).values({
    id: projectId,
    workspaceId,
    name: "Team",
    identifier: "TEAM",
    repository: "fixture/team",
    repositoryId: projectId,
    defaultBranch: "main",
    visibility: "private",
  });
  await db
    .insert(projectMembers)
    .values({ projectId, userId: me.id, role: "member" });
  await db.insert(repositoryGrants).values({
    projectId,
    memberId: me.id,
    login: "reader",
    state: "granted",
  });

  const at = "2026-10-12T00:00:00.123Z";
  const later = "2026-10-12T00:00:00.124Z";
  async function room(name, extra = {}, membership = {}) {
    const id = randomUUID();
    await db.insert(channels).values({
      id,
      name,
      workspaceId,
      creatorId: peer.id,
      type: "workspace",
      ...extra,
    });
    if (membership)
      await db.insert(channelMembers).values({
        channelId: id,
        userId: me.id,
        lastReadAt: at,
        ...membership,
      });
    return id;
  }
  async function post(channelId, extra = {}) {
    const id = extra.id ?? randomUUID();
    await db.insert(threads).values({
      id,
      channelId,
      rootId: id,
      path: [],
      authorId: peer.id,
      body: "Update",
      isPrivate: false,
      publishedAt: later,
      createdAt: at,
      ...extra,
    });
    return id;
  }
  const note = (threadId, type = "mention") =>
    db.insert(notifications).values({
      id: randomUUID(),
      userId: me.id,
      actorId: peer.id,
      threadId,
      type,
    });
  const cursor = {
    lastReadCreatedAt: at,
    lastReadId: "b",
    subChannelDisplay: "hidden",
  };
  const feed = await room("Updates", {}, cursor);
  await db.insert(channelMembers).values({ channelId: feed, userId: peer.id });
  for (const id of ["a", "b", "c"]) await post(feed, { id, publishedAt: at });
  await post(feed, { publishedAt: at, createdAt: later });
  await post(feed, { publishedAt: null });
  await post(feed, { type: "activity" });
  await post(feed, { authorId: me.id });
  await post(feed, { deletedAt: later });
  await post(feed, { parentThreadId: "b", rootId: "b", path: ["b"] });
  await post(feed, {
    parentThreadId: "b",
    rootId: "b",
    path: ["b"],
    sendToChannel: true,
  });
  const hidden = await post(feed, { isPrivate: true });
  await note(hidden);
  await note(
    await post(feed, {
      parentThreadId: hidden,
      rootId: hidden,
      path: [hidden],
      sendToChannel: true,
    }),
  );
  const review = await post(feed, { dataReviewRdbId: workspaceId });
  await note(review);
  await note("c", "channel_thread");
  await note("c", "reaction");
  await note("c", "share");
  await note("c", "agent_run");
  const muted = await room(
    "Quiet",
    { archived: true },
    { notificationLevel: "muted" },
  );
  await note(await post(muted));
  await note(await post(muted), "reply");
  const project = { type: "project", projectId, folderPath: "Design" };
  const main = await room("Main", { ...project, isMain: true }, null);
  const secondary = await room("Follow up", project);
  await post(secondary, { publishedAt: at });
  await note(await post(secondary));
  const dm = await room("Direct", { type: "dm" }, { isOpen: false });
  const group = await room(
    "Group",
    { type: "group_dm" },
    { notificationLevel: "muted" },
  );
  await db
    .insert(channelMembers)
    .values([dm, group].map((channelId) => ({ channelId, userId: peer.id })));
  await note(await post(dm, { publishedAt: at }), "dm");
  await note(await post(group), "dm");
  const self = await room("Notes", { type: "self" });
  await post(self, { authorId: me.id });
  const other = await room("Other", { type: "dm" }, null);
  await note(await post(other), "dm");
  const file = await room("notes.md", { type: "file", projectId }, null);
  const data = await room(
    "Workspace",
    { type: "rdb", rdbId: workspaceId },
    null,
  );
  await note(await post(file));
  await note(await post(data));

  async function checkList(expected) {
    const rows = [];
    for (const id of expected) {
      rows.push(
        conversationChannel.parse({ ...(await get(id)), participants: [] }),
      );
    }
    for (const archived of [false, true]) {
      for (const joinedOnly of [false, true]) {
        const listed = await call("channel.list", { joinedOnly, archived });
        assert.deepEqual(
          listed,
          rows.filter(
            (r) => (archived || !r.archived) && (!joinedOnly || r.joined),
          ),
        );
      }
    }
  }
  const ordered = async () =>
    (
      await db
        .select()
        .from(channels)
        .where(eq(channels.workspaceId, workspaceId))
        .orderBy(channels.folderPath, channels.createdAt, channels.id)
    )
      .filter((row) => row.type === "workspace" || row.type === "project")
      .map((row) => row.id);
  const all = await ordered();
  await checkList(all);
  assert.equal((await get(main)).isMain, true);
  assert.equal((await get(secondary)).isMain, false);
  assert.equal((await get(secondary)).canPost, true);
  assert.equal((await get(secondary)).unreadCount, 1);
  assert.equal((await get(feed)).unreadCount, 4);
  assert.equal((await get(feed)).unreadNotifications, 1);
  assert.equal((await get(muted)).unreadCount, 2);
  assert.equal((await get(group)).unreadCount, 1);
  assert.equal((await get(dm)).unreadCount, 0);
  for (const id of [file, data]) {
    const view = await get(id);
    assert.equal(view.unread, true);
    assert.equal(view.unreadCount, 0);
  }

  // Preserve the order of the accessible channels, even when aggregations
  // return different orders. A muted direct still lights up on a new post.
  async function checkSummary(counts, home, scoped = false) {
    const summary = await call(
      "unread.getSummary",
      scoped ? { excludePrivateThreads: true, excludeRunEvents: true } : {},
    );
    const ids = (
      await db
        .select()
        .from(channels)
        .where(eq(channels.workspaceId, workspaceId))
    )
      .map((c) => c.id)
      .filter((id) => counts.has(id));
    assert.deepEqual(
      summary.channels,
      ids.map((channelId) => ({ channelId, count: counts.get(channelId) })),
    );
    assert.deepEqual(
      summary.unreadChannelIds,
      ids.filter((id) => id !== self),
    );
    assert.equal(summary.dm, 1);
    assert.equal(summary.home, home);
    assert.equal(summary.dock, home + 1);
    assert.equal(summary.notifications, home + 5);
    assert.ok(!summary.unreadThreadIds.includes(hidden));
    return summary;
  }
  const counts = new Map([
    [feed, 4],
    [muted, 1],
    [secondary, 1],
    [dm, 0],
    [group, 0],
    [self, 0],
  ]);
  await checkSummary(counts, 7);
  await checkSummary(counts, 6, true);

  await db
    .update(channelMembers)
    .set({ lastReadExclusive: true })
    .where(
      and(eq(channelMembers.userId, me.id), eq(channelMembers.channelId, feed)),
    );
  assert.equal((await get(feed)).unreadCount, 5);
  counts.set(feed, 5);
  await checkSummary(counts, 7);
  await db
    .update(projects)
    .set({ archived: true })
    .where(eq(projects.id, projectId));
  await checkList(all);
  assert.equal((await get(secondary)).canPost, false);

  // Leave the channel membership in place when project and database access disappear.
  await db.delete(projectMembers).where(eq(projectMembers.userId, me.id));
  await db.insert(builtinRdbSettings).values({ workspaceId, private: true });
  for (const id of [main, secondary, file, data, other]) {
    await assert.rejects(get(id), { code: "not_found" });
  }
  await checkList(all.filter((id) => id !== main && id !== secondary));
  assert.equal((await get(feed)).unreadCount, 4);
  assert.equal((await get(feed)).unreadNotifications, 0);
  counts.set(feed, 4);
  counts.delete(secondary);
  const revoked = await checkSummary(counts, 3);
  assert.ok(!revoked.unreadThreadIds.includes(review));
  await checkSummary(counts, 2, true);
});
