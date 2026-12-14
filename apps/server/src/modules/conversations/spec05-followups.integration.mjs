import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { getRequestListener } from "@hono/node-server";
import { openDatabase } from "@work-system/db/connection";
import { models } from "@work-system/db/schema/account";
import {
  channelMembers,
  channelReads,
  threads,
} from "@work-system/db/schema/conversations";
import {
  projectMembers,
  projects,
  repositoryGrants,
} from "@work-system/db/schema/projects";
import { accountCommands } from "@work-system/protocol";
import { and, eq, inArray, sql } from "drizzle-orm";
import { Hono } from "hono";
import { WebSocket } from "ws";
import { registerCommandHttp } from "../../command-http.ts";
import { commandFailure, makeRegistry } from "../../commands.ts";
import { attachEvents } from "../../realtime.ts";
import { QueryRuntime } from "../structured-data/query.ts";

function cookieFrom(response) {
  const values = response.headers.getSetCookie?.() ?? [];
  const token = values.find((v) => v.includes("session_token="))?.split(";")[0];
  assert.ok(token, "Expected session_token cookie");
  return token;
}

async function setupServer(t, label) {
  const dir = await mkdtemp(join(tmpdir(), `work-system ${label} `));
  let database;
  t.after(async () => {
    try {
      await database?.close();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
  database = await openDatabase(dir, undefined, { release: "a".repeat(40) });
  const { db } = database;
  const setupRegistry = makeRegistry(database.userSql.available);
  let activeRegistry = setupRegistry;
  const secret = randomBytes(32).toString("hex");

  const app = new Hono();
  app.onError((error) => {
    const e = commandFailure(error);
    return Response.json(
      { error: { code: e.code, message: e.message } },
      { status: e.status },
    );
  });
  const requestState = (req, address) => ({
    address,
    origin: new URL(req.url).origin,
    headers: req.headers,
    responseHeaders: new Headers(),
    secret,
    setupCode: "",
  });
  // Route through activeRegistry so once the workspace exists we attach QueryRuntime.
  const dynamicRegistry = new Proxy(
    {},
    {
      get(_target, prop) {
        return Reflect.get(activeRegistry, prop, activeRegistry);
      },
    },
  );
  registerCommandHttp(app, db, dynamicRegistry, requestState);

  const server = createServer(getRequestListener(app.fetch));
  await new Promise((resolve, reject) =>
    server.once("error", reject).listen(0, "127.0.0.1", resolve),
  );
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const origin = `http://127.0.0.1:${address.port}`;
  const closeSockets = attachEvents(
    server,
    db,
    dynamicRegistry,
    secret,
    database.listen,
  );
  t.after(async () => {
    closeSockets();
    await new Promise((resolve) => server.close(() => resolve()));
  });

  async function callHttp(cookie, name, body = {}) {
    const response = await fetch(`${origin}/api/commands/${name}`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Origin: origin,
        ...(cookie ? { Cookie: cookie } : {}),
      },
      body: JSON.stringify(body),
    });
    const json = await response.json();
    return { status: response.status, ok: response.ok, json, response };
  }

  async function invoke(cookie, name, body = {}) {
    const res = await callHttp(cookie, name, body);
    assert.equal(
      res.ok,
      true,
      `${name} failed (${res.status}): ${JSON.stringify(res.json)}`,
    );
    return res.json;
  }

  async function connectWs(cookie) {
    const ws = new WebSocket(`${origin.replace(/^http/, "ws")}/api/events`, {
      headers: { Cookie: cookie, Origin: origin },
    });
    const events = [];
    ws.on("message", (raw) => {
      events.push(JSON.parse(raw.toString("utf8")));
    });
    await once(ws, "open");
    t.after(() => ws.close());
    return {
      events,
      async waitFor(predicate, timeoutMs = 4000) {
        const start = Date.now();
        while (Date.now() - start < timeoutMs) {
          const hit = events.find(predicate);
          if (hit) return hit;
          await new Promise((r) => setTimeout(r, 25));
        }
        throw new Error(
          `Timed out waiting for WS event. Seen: ${JSON.stringify(events)}`,
        );
      },
    };
  }

  const ownerRes = await callHttp(null, accountCommands.createOwner.name, {
    workspaceName: "Spec 05 Followups",
    name: "Alice",
    email: "alice@example.test",
    password: "password-1234",
    client: "desktop",
  });
  assert.equal(ownerRes.ok, true);
  const aliceCookie = cookieFrom(ownerRes.response);
  const alice = ownerRes.json;
  const runtimeAbort = new AbortController();
  const runtime = new QueryRuntime(
    database.userSql,
    alice.workspace.id,
    "spec05-test-generation",
    runtimeAbort.signal,
  );
  runtime.activateVerifiedGeneration("spec05-test-generation");
  t.after(async () => {
    runtimeAbort.abort();
    await runtime.drainForMaintenance();
  });
  activeRegistry = makeRegistry(database.userSql.available, runtime);
  await db.insert(models).values({
    workspaceId: alice.workspace.id,
    creatorId: alice.member.id,
    modelId: "fixture-model",
    alias: "Fixture",
    baseUrl: "http://127.0.0.1:1",
    secret: "fixture",
    keyLast4: "0000",
    scope: "workspace",
  });

  const inviteToken = (invite) => {
    const url = new URL(invite.link);
    return (
      url.searchParams.get("token") ??
      url.searchParams.get("invite") ??
      url.pathname.split("/").filter(Boolean).at(-1)
    );
  };

  async function joinMember(name, email) {
    const invite = await invoke(
      aliceCookie,
      accountCommands.createInvite.name,
      {
        email,
      },
    );
    const res = await callHttp(null, accountCommands.acceptInvite.name, {
      token: inviteToken(invite),
      name,
      password: "password-1234",
      client: "desktop",
    });
    assert.equal(res.ok, true);
    return { cookie: cookieFrom(res.response), session: res.json };
  }

  const bob = await joinMember("Bob", "bob@example.test");
  const carol = await joinMember("Carol", "carol@example.test");
  const dave = await joinMember("Dave", "dave@example.test");

  return {
    db,
    database,
    origin,
    callHttp,
    invoke,
    connectWs,
    alice: { cookie: aliceCookie, session: alice },
    bob,
    carol,
    dave,
  };
}

test("NS-02: DM and group DM default/unmute notification_level is 'all', legacy 'mentions' reads as 'all', and unfollowed sendToChannel reply doesn't emit channel_thread", async (t) => {
  const { db, invoke, connectWs, alice, bob, carol, dave } = await setupServer(
    t,
    "spec05-ns02",
  );
  const bobWs = await connectWs(bob.cookie);

  // 1:1 DM creation stores notification_level = 'all' for both participants.
  const dm = await invoke(alice.cookie, "dm.open", {
    memberId: bob.session.member.id,
  });
  assert.equal(dm.notificationLevel, "all");
  const dmMembers = await db
    .select({
      userId: channelMembers.userId,
      level: channelMembers.notificationLevel,
    })
    .from(channelMembers)
    .where(eq(channelMembers.channelId, dm.id));
  assert.equal(dmMembers.length, 2);
  for (const row of dmMembers) {
    assert.equal(row.level, "all");
  }

  // Group DM creation and addMembers store notification_level = 'all'.
  const group = await invoke(alice.cookie, "dm.createGroup", {
    memberIds: [bob.session.member.id, carol.session.member.id],
    name: "Launch sync",
  });
  assert.equal(group.notificationLevel, "all");
  await invoke(alice.cookie, "channel.addMembers", {
    channelId: group.id,
    memberIds: [dave.session.member.id],
  });
  const groupMembers = await db
    .select({
      userId: channelMembers.userId,
      level: channelMembers.notificationLevel,
    })
    .from(channelMembers)
    .where(eq(channelMembers.channelId, group.id));
  assert.equal(groupMembers.length, 4);
  for (const row of groupMembers) {
    assert.equal(row.level, "all");
  }

  // Mute and unmute via setNotificationLevel.
  await invoke(bob.cookie, "channel.setNotificationLevel", {
    channelId: dm.id,
    level: "muted",
  });
  await bobWs.waitFor((e) => e.type === "channel.memberUpdated");
  const mutedView = await invoke(bob.cookie, "channel.get", {
    channelId: dm.id,
  });
  assert.equal(mutedView.notificationLevel, "muted");

  await invoke(bob.cookie, "channel.setNotificationLevel", {
    channelId: dm.id,
    level: "all",
  });
  const unmutedView = await invoke(bob.cookie, "channel.get", {
    channelId: dm.id,
  });
  assert.equal(unmutedView.notificationLevel, "all");

  // Legacy 'mentions' value in DB still resolves as 'all' on read.
  await db
    .update(channelMembers)
    .set({ notificationLevel: "mentions" })
    .where(
      and(
        eq(channelMembers.channelId, dm.id),
        eq(channelMembers.userId, bob.session.member.id),
      ),
    );
  const legacyView = await invoke(bob.cookie, "channel.get", {
    channelId: dm.id,
  });
  assert.equal(legacyView.notificationLevel, "all");

  // Unmuting with legacy 'mentions' normalizes to 'all' in DB.
  await invoke(bob.cookie, "channel.setNotificationLevel", {
    channelId: dm.id,
    level: "mentions",
  });
  const [storedAfterNormalize] = await db
    .select({ level: channelMembers.notificationLevel })
    .from(channelMembers)
    .where(
      and(
        eq(channelMembers.channelId, dm.id),
        eq(channelMembers.userId, bob.session.member.id),
      ),
    );
  assert.equal(storedAfterNormalize.level, "all");

  // Unfollowed thread in a DM must not emit a channel_thread notice on sendToChannel reply.
  const root = await invoke(alice.cookie, "thread.create", {
    channelId: dm.id,
    body: "DM topic",
  });
  await invoke(bob.cookie, "thread.unfollow", { threadId: root.id });
  await invoke(alice.cookie, "thread.create", {
    parentThreadId: root.id,
    body: "Follow-up sent to channel",
    sendToChannel: true,
  });
  const bobNotes = await invoke(bob.cookie, "notification.list", {
    filter: "unread",
  });
  assert.equal(
    bobNotes.some((n) => n.type === "channel_thread"),
    false,
    "DM sendToChannel reply must not emit channel_thread notification",
  );
});

test("UR-01 & UR-04: channel_members read cursor distinguishes same-millisecond posts and Mark as unread keeps earlier same-ms posts read", async (t) => {
  const { db, invoke, connectWs, alice, bob } = await setupServer(
    t,
    "spec05-ur01-ur04",
  );
  const bobWs = await connectWs(bob.cookie);

  const channel = await invoke(alice.cookie, "channel.create", {
    name: "same-ms-feed",
  });
  await invoke(bob.cookie, "channel.join", { channelId: channel.id });
  await invoke(bob.cookie, "channel.setNotificationLevel", {
    channelId: channel.id,
    level: "all",
  });

  // Create a parent for a Send to channel reply and two timeline posts sharing the exact same ms.
  const seed = await invoke(alice.cookie, "thread.create", {
    channelId: channel.id,
    body: "Seed thread",
  });
  await invoke(bob.cookie, "channel.markRead", {
    channelId: channel.id,
    threadId: seed.id,
  });

  const postA = await invoke(alice.cookie, "thread.create", {
    id: "00000000-0000-4000-8000-000000000001",
    channelId: channel.id,
    body: `First same-ms post for [@Bob](member://${bob.session.member.id})`,
  });
  const postB = await invoke(alice.cookie, "thread.create", {
    id: "00000000-0000-4000-8000-000000000002",
    parentThreadId: seed.id,
    sendToChannel: true,
    body: `Second same-ms Send to channel reply for [@Bob](member://${bob.session.member.id})`,
  });

  // Pin both timeline posts to the exact same millisecond (published_at and created_at).
  const sameMs = new Date(Date.now() + 5000).toISOString();
  await db
    .update(threads)
    .set({ createdAt: sameMs, publishedAt: sameMs })
    .where(inArray(threads.id, [postA.id, postB.id]));

  const beforeRead = await invoke(bob.cookie, "channel.get", {
    channelId: channel.id,
  });
  assert.equal(beforeRead.unreadCount, 2);

  // UR-01: Reading up to postA must leave postB unread even though published_at is identical.
  await invoke(bob.cookie, "channel.markRead", {
    channelId: channel.id,
    threadId: postA.id,
  });
  await bobWs.waitFor((e) => e.type === "read.updated");

  const afterA = await invoke(bob.cookie, "channel.get", {
    channelId: channel.id,
  });
  assert.equal(
    afterA.unreadCount,
    1,
    "postB in same millisecond must remain unread after reading postA",
  );
  assert.equal(afterA.lastReadId, postA.id);
  assert.equal(afterA.lastReadExclusive, false);

  const notesAfterA = await invoke(bob.cookie, "notification.list", {
    filter: "unread",
  });
  assert.deepEqual(
    notesAfterA
      .filter((n) => n.thread.id === postA.id || n.thread.id === postB.id)
      .map((n) => n.thread.id),
    [postB.id],
    "postA notification must be read while postB notification stays unread",
  );

  // Reading up to postB clears unread count and notifications.
  await invoke(bob.cookie, "channel.markRead", {
    channelId: channel.id,
    threadId: postB.id,
  });
  const afterB = await invoke(bob.cookie, "channel.get", {
    channelId: channel.id,
  });
  assert.equal(afterB.unreadCount, 0);
  assert.equal(afterB.lastReadId, postB.id);

  // UR-04 & 5.9: Mark as unread on postB must mark ONLY postB unread and keep postA read.
  await invoke(bob.cookie, "channel.markRead", {
    channelId: channel.id,
    threadId: postB.id,
    unread: true,
  });
  const afterUnreadB = await invoke(bob.cookie, "channel.get", {
    channelId: channel.id,
  });
  assert.equal(
    afterUnreadB.unreadCount,
    1,
    "Mark as unread on postB must NOT mark earlier same-ms postA unread",
  );
  assert.equal(afterUnreadB.lastReadId, postB.id);
  assert.equal(afterUnreadB.lastReadExclusive, true);

  const notesAfterUnreadB = await invoke(bob.cookie, "notification.list", {
    filter: "unread",
  });
  assert.deepEqual(
    notesAfterUnreadB
      .filter((n) => n.thread.id === postA.id || n.thread.id === postB.id)
      .map((n) => n.thread.id),
    [postB.id],
    "Mark as unread on postB must restore only postB's notification",
  );

  // A stale read at postA must not cancel Mark as unread on postB.
  await invoke(bob.cookie, "channel.markRead", {
    channelId: channel.id,
    threadId: postA.id,
  });
  const afterStaleA = await invoke(bob.cookie, "channel.get", {
    channelId: channel.id,
  });
  assert.equal(afterStaleA.unreadCount, 1);
  assert.equal(afterStaleA.lastReadId, postB.id);
  assert.equal(afterStaleA.lastReadExclusive, true);

  // Re-reading postB advances past the exclusive boundary cleanly.
  await invoke(bob.cookie, "channel.markRead", {
    channelId: channel.id,
    threadId: postB.id,
  });
  const finalView = await invoke(bob.cookie, "channel.get", {
    channelId: channel.id,
  });
  assert.equal(finalView.unreadCount, 0);
  assert.equal(finalView.lastReadExclusive, false);
});

test("UR-11 & 8.14: file comment read positions are stored separately from channel_members and work for non-member public project readers", async (t) => {
  const { db, invoke, alice, bob } = await setupServer(t, "spec05-ur11");

  // Create a public project directly owned by Alice; Bob is NOT a project member.
  const projectId = crypto.randomUUID();
  await db.insert(projects).values({
    id: projectId,
    workspaceId: alice.session.workspace.id,
    name: "Public Docs",
    identifier: "PUB",
    repository: "org/pub-docs",
    repositoryId: "repo-pub-docs",
    defaultBranch: "main",
    visibility: "public",
  });
  // Add Alice as project owner with granted repo access (not Bob).
  await db.insert(projectMembers).values({
    projectId,
    userId: alice.session.member.id,
    role: "owner",
  });
  await db.insert(repositoryGrants).values({
    projectId,
    memberId: alice.session.member.id,
    login: "alice",
    state: "granted",
  });

  const file = { projectId, path: "docs/spec.md" };
  const ensured = await invoke(alice.cookie, "fileChannel.ensure", file);
  const comment = await invoke(alice.cookie, "thread.create", {
    channelId: ensured.channelId,
    file,
    body: `Please review this spec [@Bob](member://${bob.session.member.id})`,
  });

  // Before opening the comment pane, Bob has 1 unread mention notification.
  const notesBefore = await invoke(bob.cookie, "notification.list", {
    filter: "unread",
  });
  assert.equal(
    notesBefore.some((n) => n.thread.id === comment.id),
    true,
  );

  // Bob can see the unread boundary before his first visit without a channel badge.
  const fileViewBefore = await invoke(bob.cookie, "channel.get", {
    channelId: ensured.channelId,
  });
  assert.equal(fileViewBefore.joined, false);
  assert.equal(fileViewBefore.unread, true);
  assert.equal(fileViewBefore.unreadCount, 0);
  assert.equal(fileViewBefore.lastReadAt, null);

  // UR-11: File comment channel must NOT appear in unread.getSummary channel badges.
  const summaryBefore = await invoke(bob.cookie, "unread.getSummary", {});
  assert.equal(
    summaryBefore.unreadChannelIds.includes(ensured.channelId),
    false,
  );
  assert.equal(
    summaryBefore.channels.some((ch) => ch.channelId === ensured.channelId),
    false,
  );

  // Bob reads the comment pane via channel.markRead.
  await invoke(bob.cookie, "channel.markRead", {
    channelId: ensured.channelId,
    threadId: comment.id,
  });

  // No row was inserted into channel_members for the file channel!
  const fileMembershipRows = await db
    .select()
    .from(channelMembers)
    .where(eq(channelMembers.channelId, ensured.channelId));
  assert.equal(
    fileMembershipRows.length,
    0,
    "Reading file comments must NOT create any channel_members rows (UR-11)",
  );

  // Read position is stored in channel_reads instead!
  const fileReadRows = await db
    .select()
    .from(channelReads)
    .where(
      and(
        eq(channelReads.channelId, ensured.channelId),
        eq(channelReads.userId, bob.session.member.id),
      ),
    );
  assert.equal(fileReadRows.length, 1);
  assert.equal(fileReadRows[0].lastReadId, comment.id);

  // The notification and the file comment are now read.
  const notesAfter = await invoke(bob.cookie, "notification.list", {
    filter: "unread",
  });
  assert.equal(
    notesAfter.some((n) => n.thread.id === comment.id),
    false,
  );
  const fileViewAfter = await invoke(bob.cookie, "channel.get", {
    channelId: ensured.channelId,
  });
  assert.equal(fileViewAfter.unreadCount, 0);
  assert.equal(fileViewAfter.unread, false);
  assert.equal(fileViewAfter.lastReadId, comment.id);

  // Mark as unread on file comment updates channel_reads without touching channel_members.
  await invoke(bob.cookie, "channel.markRead", {
    channelId: ensured.channelId,
    threadId: comment.id,
    unread: true,
  });
  const fileViewUnread = await invoke(bob.cookie, "channel.get", {
    channelId: ensured.channelId,
  });
  assert.equal(fileViewUnread.unreadCount, 0);
  assert.equal(fileViewUnread.unread, true);
  assert.equal(fileViewUnread.lastReadExclusive, true);
  assert.equal(
    (
      await db
        .select()
        .from(channelMembers)
        .where(eq(channelMembers.channelId, ensured.channelId))
    ).length,
    0,
  );
});

test("SR-07 & 8.14 & 8.17: search.threads returns row_anchor/row_deleted and structured file/data locationTarget", async (t) => {
  const { db, invoke, alice, bob } = await setupServer(t, "spec05-sr07");
  const projectId = crypto.randomUUID();
  await db.insert(projects).values({
    id: projectId,
    workspaceId: alice.session.workspace.id,
    name: "Docs Repo",
    identifier: "DOC",
    repository: "org/docs-repo",
    repositoryId: "repo-docs",
    defaultBranch: "main",
    visibility: "public",
  });
  await db.insert(projectMembers).values({
    projectId,
    userId: alice.session.member.id,
    role: "owner",
  });
  await db.insert(repositoryGrants).values({
    projectId,
    memberId: alice.session.member.id,
    login: "alice",
    state: "granted",
  });

  // 1) File comment search result includes file locationTarget.
  const file = { projectId, path: "guides/deleted-spec.md" };
  const fileEnsured = await invoke(alice.cookie, "fileChannel.ensure", file);
  const fileComment = await invoke(alice.cookie, "thread.create", {
    channelId: fileEnsured.channelId,
    file,
    body: "UniqueFileSearchNeedle on deleted file",
  });

  const fileSearch = await invoke(bob.cookie, "search.threads", {
    query: "UniqueFileSearchNeedle",
  });
  assert.equal(fileSearch.results.length, 1);
  assert.equal(fileSearch.results[0].id, fileComment.id);
  assert.deepEqual(fileSearch.results[0].locationTarget, {
    kind: "file",
    projectId,
    path: "guides/deleted-spec.md",
  });

  // 2) Table row-anchored comment search result includes row_anchor, row_deleted, and table locationTarget.
  await db.$client.begin(async (c) => {
    await c`set local role ws_sql_writer`;
    await c`create table public.sr07_orders (id integer primary key, note text)`;
    await c`insert into public.sr07_orders (id, note) values (42, 'launch order')`;
  });
  await invoke(alice.cookie, "rdb.refreshStructure", {
    rdbId: alice.session.workspace.id,
  });
  const anchor = {
    columns: [{ name: "id", type: "int4" }],
    values: ["42"],
  };
  const tableComment = await invoke(alice.cookie, "thread.create", {
    data_channel: {
      rdb: alice.session.workspace.id,
      schema: "public",
      table: "sr07_orders",
    },
    row_anchor: anchor,
    body: `UniqueRowAnchorNeedle for [@Bob](member://${bob.session.member.id})`,
  });

  const rowSearchLive = await invoke(bob.cookie, "search.threads", {
    query: "UniqueRowAnchorNeedle",
  });
  assert.equal(rowSearchLive.results.length, 1);
  assert.equal(rowSearchLive.results[0].id, tableComment.id);
  assert.deepEqual(rowSearchLive.results[0].row_anchor, anchor);
  assert.equal(rowSearchLive.results[0].row_deleted, false);
  assert.deepEqual(rowSearchLive.results[0].locationTarget, {
    kind: "table",
    rdb: alice.session.workspace.id,
    databaseSlug: "workspace",
    schema: "public",
    table: "sr07_orders",
    exists: true,
  });

  // Delete the anchored row and re-search: comment remains with row_deleted: true (8.17).
  await db.execute(sql`delete from public.sr07_orders where id = 42`);
  const rowSearchDeleted = await invoke(bob.cookie, "search.threads", {
    query: "UniqueRowAnchorNeedle",
  });
  assert.equal(rowSearchDeleted.results.length, 1);
  assert.deepEqual(rowSearchDeleted.results[0].row_anchor, anchor);
  assert.equal(rowSearchDeleted.results[0].row_deleted, true);
});
