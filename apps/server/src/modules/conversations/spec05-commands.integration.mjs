import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { getRequestListener } from "@hono/node-server";
import { openDatabase } from "@work-system/db/connection";
import { members, models } from "@work-system/db/schema/account";
import { builtinRdbMembers } from "@work-system/db/schema/builtin-rdb";
import { channels, threads } from "@work-system/db/schema/conversations";
import { fileChannels } from "@work-system/db/schema/file-comments";
import { projectMembers, projects } from "@work-system/db/schema/projects";
import { accountCommands } from "@work-system/protocol";
import { eq } from "drizzle-orm";
import { Hono } from "hono";
import { WebSocket } from "ws";
import { registerCommandHttp } from "../../command-http.ts";
import { commandFailure, makeRegistry } from "../../commands.ts";
import { attachEvents } from "../../realtime.ts";

function cookieFrom(response) {
  const values = response.headers.getSetCookie?.() ?? [];
  const token = values.find((v) => v.includes("session_token="))?.split(";")[0];
  assert.ok(token, "Expected session_token cookie");
  return token;
}

test("Spec 05 HTTP+WS commands: edit-mention read protection, deactivated dm.open error code, and setNotificationLevel rejection (DM-03, NS-02, UR-03, UR-11, UR-12)", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "work-system spec05-cmd "));
  let database;
  t.after(async () => {
    try {
      await database?.close();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
  database = await openDatabase(dir);
  const { db } = database;
  const registry = makeRegistry();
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
  registerCommandHttp(app, db, registry, requestState);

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
    registry,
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

  // Create workspace owner (Alice), active member (Bob), and deactivated member (Charlie).
  const ownerRes = await callHttp(null, accountCommands.createOwner.name, {
    workspaceName: "Spec 05 Workspace",
    name: "Alice",
    email: "alice@example.test",
    password: "password-1234",
    client: "desktop",
  });
  assert.equal(ownerRes.ok, true);
  const aliceCookie = cookieFrom(ownerRes.response);
  const aliceSession = ownerRes.json;
  await db.insert(models).values({
    workspaceId: aliceSession.workspace.id,
    creatorId: aliceSession.member.id,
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

  const inviteBob = await invoke(
    aliceCookie,
    accountCommands.createInvite.name,
    {
      email: "bob@example.test",
    },
  );
  const bobRes = await callHttp(null, accountCommands.acceptInvite.name, {
    token: inviteToken(inviteBob),
    name: "Bob",
    password: "password-1234",
    client: "desktop",
  });
  assert.equal(bobRes.ok, true, JSON.stringify(bobRes.json));
  const bobCookie = cookieFrom(bobRes.response);
  const bobSession = bobRes.json;

  const inviteCharlie = await invoke(
    aliceCookie,
    accountCommands.createInvite.name,
    { email: "charlie@example.test" },
  );
  const charlieRes = await callHttp(null, accountCommands.acceptInvite.name, {
    token: inviteToken(inviteCharlie),
    name: "Charlie",
    password: "password-1234",
    client: "desktop",
  });
  assert.equal(charlieRes.ok, true, JSON.stringify(charlieRes.json));
  const charlieId = charlieRes.json.member.id;
  await db
    .update(members)
    .set({ active: false })
    .where(eq(members.id, charlieId));

  // Connect Bob's WebSocket to verify live event delivery.
  const bobWs = new WebSocket(
    `ws://127.0.0.1:${address.port}/ws?after=0&from=latest`,
    { headers: { origin, cookie: bobCookie } },
  );
  t.after(() => bobWs.close());
  const bobEvents = [];
  bobWs.on("message", (raw) => {
    try {
      const parsed = JSON.parse(String(raw));
      if (parsed?.type) bobEvents.push(parsed.type);
    } catch {}
  });
  await once(bobWs, "open");
  async function waitForEvent(name) {
    const deadline = Date.now() + 3000;
    while (Date.now() < deadline) {
      if (bobEvents.includes(name)) return;
      await new Promise((r) => setTimeout(r, 25));
    }
    assert.fail(
      `Timed out waiting for WS event ${name}; got ${JSON.stringify(bobEvents)}`,
    );
  }

  // 1) UR-03 & 4.13: edit-mention on a root & reply must survive channel.markRead
  // and carry event.origin === "edit", clearing only when thread.markRead receives detailNoticeKeys.
  const channel = await invoke(aliceCookie, "channel.create", {
    name: "Updates",
  });
  await invoke(bobCookie, "channel.join", { channelId: channel.id });

  const normalMention = await invoke(aliceCookie, "thread.create", {
    channelId: channel.id,
    body: `Hello [@Bob](member://${bobSession.member.id})`,
  });
  const editedRoot = await invoke(aliceCookie, "thread.create", {
    channelId: channel.id,
    body: "Initial root without mention",
  });
  await invoke(aliceCookie, "thread.update", {
    threadId: editedRoot.id,
    body: `Edited root mentioning [@Bob](member://${bobSession.member.id})`,
  });
  const editedReply = await invoke(aliceCookie, "thread.create", {
    channelId: channel.id,
    parentThreadId: editedRoot.id,
    body: "Initial reply without mention",
  });
  await invoke(aliceCookie, "thread.update", {
    threadId: editedReply.id,
    body: `Edited reply mentioning [@Bob](member://${bobSession.member.id})`,
  });
  await waitForEvent("notification.created");

  const beforeRead = await invoke(bobCookie, "notification.list", {
    filter: "unread",
  });
  const normalNote = beforeRead.find((n) => n.thread.id === normalMention.id);
  const editRootNote = beforeRead.find((n) => n.thread.id === editedRoot.id);
  const editReplyNote = beforeRead.find((n) => n.thread.id === editedReply.id);
  assert.ok(normalNote && editRootNote && editReplyNote);
  assert.equal(normalNote.event?.origin, undefined);
  assert.equal(editRootNote.event?.origin, "edit");
  assert.equal(editReplyNote.event?.origin, "edit");

  // channel.markRead marks the normal mention read, but leaves edit-mentions unread.
  await invoke(bobCookie, "channel.markRead", { channelId: channel.id });
  const afterChannelRead = await invoke(bobCookie, "notification.list", {
    filter: "unread",
  });
  assert.equal(
    afterChannelRead.some((n) => n.id === normalNote.id),
    false,
    "Normal post mention should be marked read by channel.markRead",
  );
  assert.equal(
    afterChannelRead.some((n) => n.id === editRootNote.id),
    true,
    "Edit mention on timeline root must stay unread after channel.markRead (UR-03)",
  );
  assert.equal(
    afterChannelRead.some((n) => n.id === editReplyNote.id),
    true,
    "Edit mention on reply must stay unread after channel.markRead",
  );

  // Opening the edited root's detail and marking it read clears only the edited root's notice.
  const rootDetail = await invoke(bobCookie, "thread.get", {
    threadId: editedRoot.id,
  });
  assert.ok(rootDetail.detailNoticeKeys.length >= 1);
  await invoke(bobCookie, "thread.markRead", {
    threadId: editedRoot.id,
    lastVisibleReplyId: null,
    detailNoticeKeys: rootDetail.detailNoticeKeys,
  });
  await waitForEvent("notification.updated");
  const afterRootDetail = await invoke(bobCookie, "notification.list", {
    filter: "unread",
  });
  assert.equal(
    afterRootDetail.some((n) => n.id === editRootNote.id),
    false,
    "Edited root mention should be marked read after opening its detail",
  );
  assert.equal(
    afterRootDetail.some((n) => n.id === editReplyNote.id),
    true,
    "Edited reply mention should stay unread until the edited reply's own detail opens",
  );

  // Opening the edited reply's own detail clears the edited reply's edit-mention.
  const replyDetail = await invoke(bobCookie, "thread.get", {
    threadId: editedReply.id,
  });
  assert.ok(replyDetail.detailNoticeKeys.length >= 1);
  await invoke(bobCookie, "thread.markRead", {
    threadId: editedReply.id,
    lastVisibleReplyId: null,
    detailNoticeKeys: replyDetail.detailNoticeKeys,
  });
  const afterReplyDetail = await invoke(bobCookie, "notification.list", {
    filter: "unread",
  });
  assert.equal(
    afterReplyDetail.some((n) => n.id === editReplyNote.id),
    false,
  );

  // 2) DM-03: dm.open for a deactivated workspace member with no existing DM -> invalid_input (400).
  const deactivatedDm = await callHttp(aliceCookie, "dm.open", {
    memberId: charlieId,
  });
  assert.equal(deactivatedDm.status, 400);
  assert.equal(deactivatedDm.json.error.code, "invalid_input");

  const missingMemberDm = await callHttp(aliceCookie, "dm.open", {
    memberId: randomUUID(),
  });
  assert.equal(missingMemberDm.status, 404);
  assert.equal(missingMemberDm.json.error.code, "not_found");

  // 3) NS-02, UR-11, UR-12: channel.setNotificationLevel rejects self, file, and data channels.
  const dms = await invoke(aliceCookie, "dm.list", {});
  const selfChat = dms.find((ch) => ch.type === "self");
  assert.ok(selfChat);
  const selfLevel = await callHttp(
    aliceCookie,
    "channel.setNotificationLevel",
    {
      channelId: selfChat.id,
      level: "muted",
    },
  );
  assert.equal(selfLevel.status, 400);
  assert.equal(selfLevel.json.error.code, "invalid_input");

  const workspaceId = aliceSession.workspace.id;
  await db.insert(projects).values({
    id: "proj-1",
    workspaceId,
    repository: "fixture/proj",
    repositoryId: "1",
    identifier: "PRO",
    name: "Project A",
    visibility: "public",
    defaultBranch: "main",
  });
  await db.insert(projectMembers).values({
    projectId: "proj-1",
    userId: aliceSession.member.id,
    role: "owner",
  });
  await db.insert(builtinRdbMembers).values({
    workspaceId,
    memberId: aliceSession.member.id,
    role: "owner",
  });
  await db.insert(channels).values([
    {
      id: "fc-1",
      workspaceId,
      type: "file",
      name: "README.md",
      folderPath: "",
      creatorId: aliceSession.member.id,
      projectId: "proj-1",
    },
    {
      id: "dc-rdb",
      workspaceId,
      type: "rdb",
      name: "Workspace",
      creatorId: aliceSession.member.id,
    },
  ]);
  await db.insert(fileChannels).values({
    channelId: "fc-1",
    projectId: "proj-1",
    path: "README.md",
  });
  await db.insert(threads).values({
    id: "t-fc-1",
    channelId: "fc-1",
    authorId: aliceSession.member.id,
    rootId: "t-fc-1",
    path: [],
    body: "File comment",
    isPrivate: false,
    createdAt: new Date().toISOString(),
    publishedAt: new Date().toISOString(),
  });

  for (const id of ["fc-1", "dc-rdb"]) {
    const res = await callHttp(aliceCookie, "channel.setNotificationLevel", {
      channelId: id,
      level: "muted",
    });
    assert.equal(res.status, 400, `Expected 400 for channel ${id}`);
    assert.equal(res.json.error.code, "invalid_input");
  }
});
