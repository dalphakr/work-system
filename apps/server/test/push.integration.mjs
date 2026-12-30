import assert from "node:assert/strict";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { openDatabase } from "@work-system/db/connection";
import {
  members,
  models,
  session,
  workspaces,
} from "@work-system/db/schema/account";
import {
  channelMembers,
  notifications,
  threads,
} from "@work-system/db/schema/conversations";
import { pushDeliveries, pushDevices } from "@work-system/db/schema/push";
import { eq } from "drizzle-orm";
import { makeRegistry } from "../src/commands.ts";
import {
  deliverDuePush,
  expirePushBacklog,
  startPushJobs,
} from "../src/modules/push/worker.ts";
import { listenToCommands } from "./command-http.fixture.mjs";
import { signup } from "./directory-session.fixture.mjs";

async function workspace(t) {
  const dir = await mkdtemp(join(tmpdir(), "ws-mobile-delivery-"));
  const host = await openDatabase(join(dir, "db"));
  const { db } = host;
  const secret = randomBytes(32).toString("hex");
  const workspaceId = randomUUID();
  const sent = [];
  let behavior = async () => ({ state: "sent" });
  const transport = {
    status: () => ({ available: true }),
    send: async (alert, signal) => {
      sent.push(alert);
      return behavior(alert, signal);
    },
    close() {},
  };
  const registry = makeRegistry(undefined, undefined, undefined, transport);
  const options = { db, registry, secret, transport };
  let stop;
  t.after(async () => {
    await stop?.();
    await host.close();
    await rm(dir, { recursive: true, force: true });
  });
  await db.insert(workspaces).values({ id: workspaceId, name: "Delivery" });
  const author = await signup(host, "Author", workspaceId, secret);
  const reader = await signup(host, "Reader", workspaceId, secret);
  await db
    .update(members)
    .set({ role: "member" })
    .where(eq(members.id, reader.id));
  await db.insert(models).values({
    workspaceId,
    creatorId: author.id,
    alias: "Test",
    modelId: "test",
    baseUrl: "http://localhost",
    secret: "",
    keyLast4: "",
  });
  const { origin, invoke } = await listenToCommands(t, db, registry, secret);
  const channel = await invoke(author, "dm.open", { memberId: reader.id });
  const prefs = {
    previews: true,
    sound: true,
    pauseUntil: 0,
    quietHours: false,
    quietStart: "22:00",
    quietEnd: "08:00",
    timeZone: "Asia/Seoul",
  };
  const registration = (platform = "iphone") => ({
    workspaceId,
    memberId: reader.id,
    binding: randomUUID(),
    platform,
    environment: "production",
    ...(platform === "android"
      ? { fid: randomBytes(16).toString("base64url") }
      : { token: randomBytes(32).toString("hex") }),
    preferences: prefs,
  });
  const send = (body = "Hello", options = {}) =>
    invoke(author, "thread.create", {
      channelId: channel.id,
      body,
      ...options,
    });
  const deliver = () => deliverDuePush(options, new AbortController().signal);
  const queue = () => db.select().from(pushDeliveries);
  const devices = () => db.select().from(pushDevices);
  return {
    db,
    send,
    author,
    reader,
    channel,
    invoke,
    registration,
    origin,
    sent,
    deliver,
    devices,
    queue,
    behavior(fn) {
      behavior = fn;
    },
    start() {
      stop = startPushJobs(options, host.listen);
    },
    stop: async () => {
      await stop?.();
      stop = undefined;
    },
    retry: () => db.update(pushDeliveries).set({ dueAt: new Date(0) }),
  };
}

test("remote alerts follow the committed inbox on each signed-in device, even with two workers", async (t) => {
  const w = await workspace(t);
  const { invoke, reader, author, origin, db } = w;
  const pad = await reader.signInAgain(origin);
  const droid = await reader.signInAgain(origin);
  const iphone = w.registration(),
    ipad = w.registration("ipad"),
    android = w.registration("android");
  ipad.preferences = { ...ipad.preferences, previews: false, sound: false };
  assert.deepEqual(
    await invoke(reader, "push.status", {
      platform: "iphone",
      environment: "production",
    }),
    { available: true },
  );
  await assert.rejects(invoke(author, "push.register", iphone), {
    status: 409,
  });
  await assert.rejects(
    invoke(reader, "push.register", { ...iphone, workspaceId: randomUUID() }),
    { status: 409 },
  );
  await assert.rejects(
    invoke(reader, "push.register", { ...iphone, token: "invalid" }),
    { status: 400 },
  );
  await assert.rejects(
    invoke(reader, "push.register", {
      ...iphone,
      preferences: { ...iphone.preferences, timeZone: "Unknown/Zone" },
    }),
    { status: 400 },
  );
  await Promise.all([
    invoke(reader, "push.register", iphone),
    invoke(pad, "push.register", ipad),
    invoke(droid, "push.register", android),
    invoke(reader, "push.register", iphone),
  ]);
  assert.equal((await w.devices()).length, 3);
  await assert.rejects(
    invoke(droid, "push.register", { ...android, token: iphone.token }),
    { status: 400 },
  );
  await assert.rejects(
    invoke(droid, "push.register", { ...android, fid: "bad" }),
    { status: 400 },
  );
  for (const token of [iphone.token, ipad.token, android.fid])
    assert.ok(!JSON.stringify(await w.devices()).includes(token));
  await w.send("No one else can see this.", { visibility: "private" });
  assert.equal((await w.queue()).length, 0);
  const first = await w.send("**Hello** 서울 🥭");
  const [notice] = await invoke(reader, "notification.list", {});
  assert.equal(notice.thread.id, first.id);
  assert.equal((await w.queue()).length, 3);
  assert.ok(!JSON.stringify(await w.queue()).includes("Hello"));
  await Promise.all([w.deliver(), w.deliver()]);
  assert.equal(w.sent.length, 3);
  assert.deepEqual(
    new Set(w.sent.map((n) => n.address)),
    new Set([iphone.token, ipad.token, android.fid]),
  );
  for (const n of w.sent) {
    assert.equal(n.noticeId, notice.id);
    assert.equal(
      n.viewDigest,
      n.platform === "ipad"
        ? undefined
        : createHash("sha256")
            .update(`${notice.id}\nchannel:${w.channel.id}`)
            .digest("hex"),
    );
    assert.equal(
      n.body,
      n.platform === "ipad" ? "You have a new notification." : "Hello 서울 🥭",
    );
    assert.equal(n.title, n.platform === "ipad" ? "Work System" : "Author");
    assert.equal(n.sound, n.platform !== "ipad");
  }
  assert.equal((await w.queue()).length, 0);
  assert.equal(
    (
      await invoke(reader, "notification.get", {
        id: notice.id,
        excludeRunEvents: true,
      })
    ).thread.id,
    first.id,
  );
  await assert.rejects(invoke(author, "notification.get", { id: notice.id }), {
    status: 404,
  });
  const delivered = { ids: [notice.id, randomUUID()], excludeRunEvents: true };
  assert.deepEqual(
    await invoke(pad, "notification.deliveredUnread", delivered),
    { ids: [notice.id] },
  );
  assert.deepEqual(
    await invoke(author, "notification.deliveredUnread", delivered),
    { ids: [] },
  );
  await invoke(reader, "notification.markRead", { ids: [notice.id] });
  assert.deepEqual(
    await invoke(pad, "notification.deliveredUnread", delivered),
    { ids: [] },
  );
  await invoke(pad, "notification.markUnread", { ids: [notice.id] });
  assert.equal((await w.queue()).length, 0);
  const next = await w.send("Read elsewhere");
  const [item] = await invoke(reader, "notification.list", {});
  assert.equal(item.thread.id, next.id);
  await invoke(droid, "notification.markRead", { ids: [item.id] });
  await w.deliver();
  assert.equal(w.sent.length, 3);
  await w.send("Another device changed the banner setting");
  await invoke(reader, "preference.setNotificationBanner", { banner: "off" });
  await w.deliver();
  assert.equal(w.sent.length, 3);
  await invoke(reader, "preference.setNotificationBanner", { banner: "all" });
  await w.send("Delayed by mute");
  await invoke(reader, "channel.setNotificationLevel", {
    channelId: w.channel.id,
    level: "muted",
  });
  await w.deliver();
  assert.equal(w.sent.length, 3);
  await invoke(reader, "channel.setNotificationLevel", {
    channelId: w.channel.id,
    level: "all",
  });
  await w.send("Lost access");
  await db.delete(channelMembers).where(eq(channelMembers.userId, reader.id));
  await w.deliver();
  assert.equal(w.sent.length, 3);
  assert.equal((await w.queue()).length, 0);
});

test("recover interrupted delivery, invalidate only the right token and drop stale logins", async (t) => {
  const w = await workspace(t);
  const { reader, invoke, db } = w;
  const first = w.registration();
  await invoke(reader, "push.register", first);
  await w.send("Retry");
  w.behavior(async () => ({ state: "retry", afterMs: 5000 }));
  await w.deliver();
  const [queued] = await w.queue();
  assert.equal(queued.attempts, 1);
  assert.ok(queued.dueAt.getTime() >= queued.enqueuedAt.getTime() + 5000);
  const rotated = { ...first, token: randomBytes(32).toString("hex") };
  w.behavior(async () => {
    await invoke(reader, "push.register", rotated);
    return { state: "invalid" };
  });
  await w.retry();
  await w.deliver();
  assert.equal((await w.devices()).length, 1);
  w.behavior(async () => ({ state: "sent" }));
  await w.retry();
  await w.deliver();
  assert.equal(w.sent.at(-1).address, rotated.token);
  assert.equal((await w.queue()).length, 0);
  await w.send("Only for the original account");
  const other = await w.author.signInAgain(w.origin);
  const replacement = { ...rotated, binding: randomUUID(), memberId: other.id };
  await invoke(other, "push.register", replacement);
  assert.equal((await w.queue()).length, 0);
  await assert.rejects(invoke(reader, "push.register", rotated), {
    status: 409,
  });
  const { workspaceId, binding, memberId } = rotated;
  assert.deepEqual(
    await invoke(reader, "push.unregister", { workspaceId, binding, memberId }),
    { removed: false },
  );
  assert.equal((await w.devices()).length, 1);
  await invoke(other, "auth.signOut", {});
  assert.equal((await w.devices()).length, 0);
  await invoke(reader, "push.register", first);
  await w.send("Expired token");
  w.behavior(async () => ({ state: "invalid" }));
  await w.deliver();
  assert.equal((await w.devices()).length, 0);
  await invoke(reader, "push.register", first);
  await w.send("Expired session");
  await db
    .update(session)
    .set({ expiresAt: new Date(0) })
    .where(eq(session.userId, reader.id));
  await w.deliver();
  assert.equal(w.sent.length, 4);
  assert.equal((await w.queue()).length, 0);
});

test("deferred alerts cannot regain previews, sound or permissions that were off at arrival", async (t) => {
  const w = await workspace(t);
  const { reader, invoke, db } = w;
  const registration = w.registration("ipad");
  const configure = (change = {}) =>
    invoke(reader, "push.register", {
      ...registration,
      preferences: { ...registration.preferences, ...change },
    });
  await configure({ previews: false, sound: false });
  await w.send("Private while the app was away");
  await configure();
  await w.deliver();
  assert.equal(w.sent.length, 1);
  assert.equal(w.sent[0].sound, false);
  assert.equal(w.sent[0].body, "You have a new notification.");
  await configure({ pauseUntil: Date.now() + 60_000 });
  await w.send("Paused");
  await configure();
  await invoke(reader, "preference.setNotificationBanner", { banner: "off" });
  await w.send("Banners off");
  await invoke(reader, "preference.setNotificationBanner", { banner: "all" });
  await w.deliver();
  assert.equal(w.sent.length, 1);
  await w.send("An expired job with push disabled");
  await db
    .update(pushDeliveries)
    .set({ enqueuedAt: new Date(0), dueAt: new Date(0) });
  await w.send("Still eligible on the other replica");
  const stop = await expirePushBacklog(db);
  await stop();
  assert.equal((await w.queue()).length, 1);
  await w.deliver();
  assert.equal(w.sent.at(-1).body, "Still eligible on the other replica");
});

test("a server worker resumes pending alerts, suppresses withdrawn ones and wakes for new commits", async (t) => {
  const w = await workspace(t);
  const register = w.registration();
  await w.invoke(w.reader, "push.register", register);
  const row = await w.send("Private draft", { visibility: "private" });
  await assert.rejects(
    w.db.transaction(async (tx) => {
      await tx.insert(notifications).values({
        id: randomUUID(),
        threadId: row.id,
        userId: w.reader.id,
        type: "mention",
      });
      assert.equal((await tx.select().from(pushDeliveries)).length, 1);
      throw new Error("rollback");
    }),
    /rollback/,
  );
  assert.equal((await w.queue()).length, 0);
  const withdrawn = await w.send("Not needed");
  await w.db
    .update(threads)
    .set({ deletedAt: new Date().toISOString() })
    .where(eq(threads.id, withdrawn.id));
  await w.send("Arrived during restart");
  const wait = async (count) => {
    for (let i = 0; i < 100; i++) {
      if (w.sent.length >= count && !(await w.queue()).length) return;
      await delay(50);
    }
    assert.fail("worker did not drain the queue");
  };
  w.start();
  await wait(1);
  assert.deepEqual(
    w.sent.map((n) => n.body),
    ["Arrived during restart"],
  );
  await w.send("Live");
  await wait(2);
  await w.stop();
  assert.equal(w.sent.at(-1).body, "Live");
});
