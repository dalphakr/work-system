import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { contextBindings } from "@work-system/db/schema/agent-context-access";
import { notifications, threads } from "@work-system/db/schema/conversations";
import { eq } from "drizzle-orm";
import { bind, fixture } from "../agent-runs/context-access.fixture.mjs";

const summary = "unread.getSummary";
const followed = "thread.listFollowed";
const unread = { filter: "unread" };
const ids = (rows) => rows.map((r) => r.id);

async function delegate(f, user, run) {
  const { token } = await f.invoke(user, "auth.delegate", {
    agentId: "reader",
    ...(run && {
      deviceKey: run.binding.deviceKey,
      run: {
        id: run.binding.runId,
        threadId: run.root,
        answerId: run.answerId,
        tools: [],
      },
    }),
  });
  return async (command, input = {}, status = 200) => {
    const response = await fetch(`${f.origin}/api/commands/${command}`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
      },
      body: JSON.stringify(input),
    });
    const value = await response.json();
    assert.equal(response.status, status, `${command} ${value.error?.code}`);
    return value;
  };
}

async function publish(f, channelId, threadId) {
  const { cursor } = await f.call("context.assemble", { channelId, threadId });
  const run = await bind(f, channelId, threadId);
  await run.update(1, {
    state: "completed",
    body: "Protected conclusion",
    contextAccessId: cursor.accessId,
  });
  await f.call("thread.publish", { threadId: run.root, scope: "with_replies" });
  return run;
}

test("A visible reply keeps its own notice without exposing a superseded answer to either delegate", async (t) => {
  const f = await fixture(t);
  const channelId = await f.channel("Decisions");
  const source = await f.post(channelId, "Original decision");
  const reply = await publish(f, channelId, source.id);
  const denied = reply.answerId;
  for (const threadId of [source.id, reply.root])
    await f.call("thread.unfollow", { threadId });
  await f.call("thread.follow", { threadId: denied });
  const child = await f.invoke(f.member, "thread.create", {
    channelId,
    parentThreadId: denied,
    body: "A separate discussion",
  });
  const plain = await delegate(f, f.owner);
  const original = await f.call(summary, {});
  assert.deepEqual(await plain(summary), original);
  assert.equal(original.threads, 1);
  assert.equal(original.notifications, 2);
  assert.ok(original.unreadThreadIds.includes(denied));
  assert.deepEqual(ids(await plain(followed, unread)), [denied]);
  await f.call("thread.update", {
    threadId: source.id,
    body: "Revised decision",
  });
  const room = await f.channel("Other task");
  const task = await f.post(room, "Independent task");
  const active = await bind(f, room, task.id);
  const bound = await delegate(f, f.owner, active);
  const owner = await f.call(summary, {});
  assert.equal(owner.threads, 1);
  assert.equal(owner.notifications, 2);
  assert.deepEqual(ids(await f.call(followed, unread)), [denied]);
  const actual = [];
  for (const read of [plain, bound]) {
    await read("thread.get", { threadId: denied }, 404);
    const counts = await read(summary);
    const page = await read(followed, unread);
    const notes = await read("notification.list", unread);
    assert.deepEqual(ids(page), []);
    assert.deepEqual(
      notes.map((n) => n.thread.id),
      [child.id],
    );
    assert.ok(!JSON.stringify(notes).includes(denied));
    assert.ok(counts.unreadThreadIds.includes(child.id));
    actual.push([
      counts.threads,
      counts.notifications,
      counts.home,
      counts.dock,
      counts.unreadThreadIds.includes(denied),
    ]);
  }
  t.diagnostic(JSON.stringify({ plain: actual[0], bound: actual[1] }));
  assert.deepEqual(actual, [
    [0, 1, 1, 1, false],
    [0, 1, 1, 1, false],
  ]);
  const [binding] = await f.db
    .select()
    .from(contextBindings)
    .where(eq(contextBindings.runId, active.binding.runId));
  const tracked = new Set(binding.toolVersions.map(([id]) => id));
  assert.ok(tracked.has(child.id));
  assert.ok(!tracked.has(denied));
  // The member keeps the direct marker after clearing notices. Delegates still omit the parent.
  await f.call("notification.markAllRead", {});
  assert.ok((await f.call(summary, {})).unreadThreadIds.includes(denied));
  assert.ok(!(await plain(summary)).unreadThreadIds.includes(denied));
  assert.ok(!(await bound(summary)).unreadThreadIds.includes(denied));
});

test("Membership loss removes a sole generated descendant and its branch badge until regrant", async (t) => {
  const f = await fixture(t);
  const guest = await f.joinReader();
  const origin = (
    await f.call("dm.createGroup", {
      memberIds: [f.member.id, guest.id],
      name: "Drafts",
    })
  ).id;
  const channelId = await f.channel("Updates");
  const source = await f.post(origin, "Working draft");
  const card = await f.share(source.id, channelId, "Review this draft");
  const run = await publish(f, channelId, card.id);
  const member = (name, args = {}) => f.invoke(f.member, name, args);
  await member("notification.markAllRead");
  await member("thread.follow", { threadId: run.root });
  await f.db.insert(notifications).values({
    id: randomUUID(),
    userId: f.member.id,
    threadId: run.answerId,
    type: "mention",
  });
  const plain = await delegate(f, f.member);
  const other = await f.channel("Separate work");
  const task = await member("thread.create", {
    channelId: other,
    body: "Read notices",
  });
  const pending = await bind({ call: member }, other, task.id);
  for (const threadId of [task.id, pending.root])
    await member("thread.unfollow", { threadId });
  const bound = await delegate(f, f.member, pending);
  const check = async (read, allowed) => {
    const counts = await read(summary);
    const notices = await read("notification.list", unread);
    const all = ids(await read(followed));
    const page = ids(await read(followed, unread));
    const current = await member(summary);
    t.diagnostic(
      JSON.stringify({
        reader: read === plain ? "plain" : "run",
        allowed,
        member: current.threads,
        all: all.length,
        page: page.length,
        threads: counts.threads,
        notices: notices.length,
        notifications: counts.notifications,
      }),
    );
    assert.ok(current.unreadThreadIds.includes(run.answerId));
    assert.equal(current.threads, 1);
    assert.deepEqual(all, allowed ? [run.root] : []);
    assert.deepEqual(page, all);
    assert.equal(counts.threads, page.length);
    assert.equal(counts.notifications, notices.length);
    assert.equal(counts.home, Number(allowed));
    assert.equal(counts.dock, Number(allowed));
    assert.equal(counts.unreadThreadIds.includes(run.answerId), allowed);
    assert.equal(counts.unreadThreadIds.includes(run.root), allowed);
  };
  for (const read of [plain, bound]) await check(read, true);
  await member("channel.leave", { channelId: origin });
  for (const read of [plain, bound]) await check(read, false);
  await f.call("channel.addMembers", {
    channelId: origin,
    memberIds: [f.member.id],
  });
  for (const read of [plain, bound]) await check(read, true);
});

test("Channel and direct reply badges count eligible posts and respect muted notices", async (t) => {
  const f = await fixture(t);
  const channelId = await f.channel("Notice routing");
  const source = await f.post(channelId, "Original source");
  const run = await publish(f, channelId, source.id);
  const member = (name, input = {}) => f.invoke(f.member, name, input);
  const plain = await delegate(f, f.member);
  // Simulate a published answer also present in the channel timeline.
  await f.db
    .update(threads)
    .set({ sendToChannel: true })
    .where(eq(threads.id, run.answerId));
  await member("thread.markRead", {
    threadId: run.root,
    lastVisibleReplyId: null,
  });
  await member("channel.markRead", {
    channelId,
    threadId: run.answerId,
    unread: true,
  });
  const channelCount = (value) =>
    value.channels.find((row) => row.channelId === channelId).count;
  // The batched channel directory and a single-channel read must use the
  // same approved answers, including when the mobile filters are applied.
  async function checkBadges(unreadCount, unreadNotifications) {
    const list = await plain("channel.list", { joinedOnly: true });
    const one = await plain("channel.get", { channelId });
    for (const row of [one, list.find((item) => item.id === channelId)]) {
      assert.equal(row.unreadCount, unreadCount);
      assert.equal(row.unreadNotifications, unreadNotifications);
    }
    const filtered = await plain(summary, {
      excludePrivateThreads: true,
      excludeRunEvents: true,
    });
    assert.equal(channelCount(filtered), unreadCount);
  }
  const prior = await member(summary);
  assert.equal(channelCount(prior), 1);
  await checkBadges(1, 0);
  assert.ok(prior.unreadThreadIds.includes(run.root));
  assert.deepEqual(await plain(summary), prior);
  await f.call("thread.update", { threadId: source.id, body: "New decision" });
  const after = await plain(summary);
  assert.ok(!after.unreadThreadIds.includes(run.root));
  assert.ok(!after.unreadChannelIds.includes(channelId));
  assert.equal(channelCount(after), 0);
  await checkBadges(0, 0);
  assert.deepEqual(await member(summary), prior);
  await member("channel.setNotificationLevel", { channelId, level: "muted" });
  await f.db.insert(notifications).values({
    id: randomUUID(),
    threadId: run.answerId,
    userId: f.member.id,
    type: "mention",
  });
  const visible = await f.post(channelId, "Another reply", run.root);
  await f.db.insert(notifications).values({
    id: randomUUID(),
    threadId: visible.id,
    userId: f.member.id,
    type: "reaction",
  });
  const muted = await plain(summary);
  assert.equal(muted.notifications, 1);
  assert.equal(muted.dock, 0);
  assert.equal(channelCount(muted), 0);
  await checkBadges(0, 0);
  assert.ok(muted.unreadThreadIds.includes(run.root));
  assert.ok(!muted.unreadThreadIds.includes(run.answerId));
  assert.equal((await member(summary)).dock, 1);
});
test("Only eligible activity orders pages, including when a newer sibling is behind a private ancestor", async (t) => {
  const f = await fixture(t);
  const channelId = await f.channel("Ordering");
  const source = await f.post(channelId, "Existing plan");
  const run = await publish(f, channelId, source.id);
  await f.call("thread.unfollow", { threadId: source.id });
  await f.call("thread.follow", { threadId: run.root });
  const byMember = (body, parentThreadId, visibility = "public") =>
    f.invoke(f.member, "thread.create", {
      body,
      channelId,
      parentThreadId,
      visibility,
    });
  const first = await byMember("Early", run.root);
  const second = await f.post(channelId, "Independent follow");
  const secondChild = await byMember("Later", second.id);
  const privateParent = await byMember("Only the author", run.root, "private");
  const hidden = randomUUID();
  // A public-looking row below a private parent remains outside the feed.
  await f.db.insert(threads).values({
    id: hidden,
    channelId,
    rootId: source.id,
    parentThreadId: privateParent.id,
    path: [source.id, run.root, privateParent.id],
    authorId: f.member.id,
    isPrivate: false,
    body: "Private descendant",
  });
  await f.db.insert(notifications).values({
    id: randomUUID(),
    threadId: hidden,
    userId: f.owner.id,
    type: "mention",
  });
  // Force deterministic activity order even on coarse clocks.
  for (const [i, id] of [
    first.id,
    secondChild.id,
    run.answerId,
    hidden,
  ].entries()) {
    await f.db
      .update(threads)
      .set({ publishedAt: new Date(Date.UTC(2100, 0, i + 1)).toISOString() })
      .where(eq(threads.id, id));
  }
  const plain = await delegate(f, f.owner);
  const page = async (read, filter, offset) =>
    read(followed, { filter, limit: 1, offset });
  for (const filter of ["all", "unread"])
    assert.deepEqual(ids(await page(plain, filter, 0)), [run.root]);
  await f.call("thread.update", { threadId: source.id, body: "New plan" });
  for (const filter of ["all", "unread"]) {
    assert.deepEqual(ids(await page(f.call, filter, 0)), [run.root]);
    const pages = [
      ...(await page(plain, filter, 0)),
      ...(await page(plain, filter, 1)),
    ];
    assert.deepEqual(ids(pages), [second.id, run.root]);
    assert.deepEqual(
      pages.map((r) => r.unread),
      [true, true],
    );
    assert.deepEqual(await page(plain, filter, 2), []);
  }
  const current = await plain(summary);
  assert.equal(current.threads, 2);
  assert.equal(current.notifications, 2);
  assert.equal(current.home, 2);
  const raw = JSON.stringify([
    current,
    await plain("notification.list", unread),
  ]);
  for (const forbidden of [
    hidden,
    privateParent.id,
    run.answerId,
    "Private descendant",
    "Protected conclusion",
  ])
    assert.ok(!raw.includes(forbidden));
});
