import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openDatabase } from "@work-system/db/connection";
import {
  events,
  members,
  user,
  workspaces,
} from "@work-system/db/schema/account";
import { channelEvents } from "@work-system/db/schema/channel-events";
import { channels, threads } from "@work-system/db/schema/conversations";
import {
  projectMembers,
  projects,
  repositoryGrants,
} from "@work-system/db/schema/projects";
import { and, eq, inArray } from "drizzle-orm";
import { makeRegistry } from "../../commands.js";
import { context } from "../../context.js";
import { ensureDefaultChannel } from "./channels.ts";

async function fixture(t) {
  const directory = await mkdtemp(join(tmpdir(), "ws-channel-events-"));
  const { db, close } = await openDatabase(directory);
  t.after(async () => {
    await close();
    await rm(directory, { recursive: true, force: true });
  });
  const [workspace] = await db
    .insert(workspaces)
    .values({ name: "Event fixture" })
    .returning();
  const workspaceId = workspace.id;
  const projectId = randomUUID();
  await db.insert(projects).values({
    id: projectId,
    workspaceId,
    name: "Design",
    identifier: "DES",
    repository: "fixture/channel-events",
    repositoryId: "channel-events-fixture",
    defaultBranch: "main",
    visibility: "private",
  });
  const registry = makeRegistry();
  async function member(name, inProject = true) {
    const memberId = randomUUID();
    const actor = { memberId, workspaceId, role: "member" };
    await db
      .insert(user)
      .values({ id: memberId, name, email: `${name}@example.test` });
    await db
      .insert(members)
      .values({ id: memberId, workspaceId, role: actor.role });
    if (inProject) {
      await db
        .insert(projectMembers)
        .values({ projectId, userId: memberId, role: "member" });
      await db
        .insert(repositoryGrants)
        .values({ projectId, memberId, login: name, state: "granted" });
    }
    return {
      id: memberId,
      run: (command, input) =>
        db.transaction((tx) =>
          registry.commands.get(command).run(input, context(tx, actor)),
        ),
      within: (tx, command, input) =>
        registry.commands.get(command).run(input, context(tx, actor)),
    };
  }
  return { db, workspaceId, projectId, member };
}

test("sub-channel activity reaches the parent channels as events (01 C-23, C-25, C-26)", async (t) => {
  const { db, workspaceId, projectId, member } = await fixture(t);
  const anna = await member("Anna");
  const ben = await member("Ben");
  const guest = await member("Guest", false);
  const general = await db.transaction((tx) =>
    ensureDefaultChannel(
      context(tx, { memberId: anna.id, workspaceId, role: "member" }),
      projectId,
    ),
  );
  const create = (name, folderPath) =>
    anna.run("channel.create", { projectId, name, folderPath });
  const rootOther = await create("Root talk", "");
  const design = await create("Design notes", "Design");
  const feedback = await create("Design feedback", "Design");
  const deep = await create("Deep work", "Design/Deep");
  assert.equal(design.isMain, true);
  assert.equal(deep.isMain, true);
  await ben.run("channel.join", { channelId: deep.id });

  const post = (who, channelId, body, extra = {}) =>
    who.run("thread.create", { channelId, body, ...extra });
  const reply = (who, parentThreadId, body, extra = {}) =>
    who.run("thread.create", { parentThreadId, body, ...extra });
  const feed = (who, channelId, input = {}) =>
    who.run("thread.listInChannel", {
      channelId,
      subChannels: "events",
      limit: 100,
      ...input,
    });
  const eventsOf = async (who, channelId) =>
    (await feed(who, channelId)).events;
  const stored = (threadId) =>
    db.select().from(channelEvents).where(eq(channelEvents.threadId, threadId));
  const emitted = async (type) =>
    (await db.select().from(events).where(eq(events.type, type))).map(
      ({ payload }) => payload,
    );
  const unreadBefore = await anna.run("channel.get", { channelId: general.id });

  // A new thread in Design/Deep reaches the Design main and the project
  // root main, once each. Channels in the same folder aren't parents.
  const plan = await post(ben, deep.id, "# Launch plan\n\nDetails follow.");
  const [designEvent] = await eventsOf(anna, design.id);
  assert.deepEqual(
    {
      kind: designEvent.kind,
      threadId: designEvent.threadId,
      sourceChannelId: designEvent.sourceChannelId,
      sourceChannelName: designEvent.sourceChannelName,
      authorId: designEvent.authorId,
      authorName: designEvent.authorName,
      replyCount: designEvent.replyCount,
      firstLine: designEvent.firstLine,
      postedAt: designEvent.postedAt,
    },
    {
      kind: "thread_posted",
      threadId: plan.id,
      sourceChannelId: deep.id,
      sourceChannelName: "Deep work",
      authorId: ben.id,
      authorName: "Ben",
      replyCount: null,
      firstLine: "Launch plan",
      postedAt: new Date(plan.publishedAt ?? plan.createdAt).toISOString(),
    },
  );
  assert.equal((await eventsOf(anna, general.id)).length, 1);
  assert.equal((await eventsOf(anna, feedback.id)).length, 0);
  assert.equal((await eventsOf(anna, deep.id)).length, 0);
  assert.equal((await stored(plan.id)).length, 2);

  // Feedback is in the Design folder, so only the root main hears about it.
  const note = await post(anna, feedback.id, "Feedback round");
  assert.deepEqual(
    (await stored(note.id)).map(({ channelId }) => channelId),
    [general.id],
  );
  // A root-folder channel and the root main itself have no parents.
  const rootNote = await post(anna, rootOther.id, "Root note");
  const generalNote = await post(anna, general.id, "General note");
  assert.equal((await stored(rootNote.id)).length, 0);
  assert.equal((await stored(generalNote.id)).length, 0);

  // A private thread waits for its publication (V-08).
  const draft = await post(ben, deep.id, "Draft idea", {
    visibility: "private",
  });
  assert.equal((await stored(draft.id)).length, 0);
  assert(
    !(await eventsOf(ben, design.id)).some((e) => e.threadId === draft.id),
  );
  const published = await ben.run("thread.publish", { threadId: draft.id });
  const [draftEvent] = (await eventsOf(anna, design.id)).filter(
    (e) => e.threadId === draft.id,
  );
  assert.equal(
    draftEvent.postedAt,
    new Date(published.publishedAt).toISOString(),
  );

  // Another project member reads the same events.
  assert.deepEqual(
    (await eventsOf(ben, design.id)).map(({ id }) => id),
    (await eventsOf(anna, design.id)).map(({ id }) => id),
  );

  // Every ten public replies make one thread_active event in each parent.
  const replies = [];
  for (let i = 0; i < 9; i++)
    replies.push(await reply(anna, plan.id, `Reply ${i}`));
  const active = async () =>
    (await stored(plan.id)).filter(({ type }) => type === "thread_active");
  assert.equal((await active()).length, 0);
  // A deleted reply leaves the count, so ten takes two more replies.
  await anna.run("thread.delete", { threadId: replies[0].id });
  await reply(ben, plan.id, "Reply 9");
  assert.equal((await active()).length, 0);
  await reply(ben, plan.id, "Reply 10");
  assert.equal((await active()).length, 2);
  assert.deepEqual(
    (await active()).map(({ replyCount }) => replyCount),
    [10, 10],
  );
  // Private replies count when published, all at once (V-08).
  const branch = await reply(ben, plan.id, "Private branch", {
    visibility: "private",
  });
  for (let i = 0; i < 24; i++)
    await reply(ben, branch.id, `Private reply ${i}`, {
      visibility: "private",
    });
  assert.equal((await active()).length, 2);
  await ben.run("thread.publish", {
    threadId: branch.id,
    scope: "with_replies",
  });
  assert.deepEqual(
    (await active()).map(({ replyCount }) => replyCount).sort(),
    [10, 10, 25, 25],
  );
  const designActive = (await eventsOf(anna, design.id)).filter(
    (e) => e.kind === "thread_active",
  );
  assert.deepEqual(
    designActive.map((e) => [e.replyCount, e.authorId, e.firstLine]),
    [
      [10, null, "Launch plan"],
      [25, null, "Launch plan"],
    ],
  );
  // Replies published together with their new thread belong to it.
  const bundle = await post(ben, deep.id, "Bundle", { visibility: "private" });
  for (let i = 0; i < 12; i++)
    await reply(ben, bundle.id, `Bundled ${i}`, { visibility: "private" });
  await ben.run("thread.publish", {
    threadId: bundle.id,
    scope: "with_replies",
  });
  assert.deepEqual(
    (await stored(bundle.id)).map(({ type }) => type),
    ["thread_posted", "thread_posted"],
  );

  // C-26: a new main takes new events; past rows stay where they were.
  await db
    .update(channels)
    .set({ isMain: false })
    .where(eq(channels.id, design.id));
  await db
    .update(channels)
    .set({ isMain: true })
    .where(eq(channels.id, feedback.id));
  const later = await post(ben, deep.id, "After the main changed");
  assert.deepEqual(
    (await stored(later.id)).map(({ channelId }) => channelId).sort(),
    [feedback.id, general.id].sort(),
  );
  assert.equal(
    (await stored(plan.id)).filter(({ channelId }) => channelId === design.id)
      .length,
    3,
  );

  // C-25: events don't count as unread posts. Ben's one thread does.
  const unreadEvents = await anna.run("channel.get", { channelId: general.id });
  assert.equal(unreadEvents.unreadCount, unreadBefore.unreadCount);
  assert((await eventsOf(anna, general.id)).length >= 6);
  await ben.run("channel.join", { channelId: general.id });
  await post(ben, general.id, "Hello from Ben");
  const unreadAfter = await anna.run("channel.get", { channelId: general.id });
  assert.equal(unreadAfter.unreadCount, unreadBefore.unreadCount + 1);

  // Paging mixes threads and events by time with no gaps or repeats.
  const whole = await feed(anna, general.id);
  const all = [...whole.threads, ...whole.events]
    .map((item) => ({
      id: item.id,
      time: Date.parse(item.postedAt ?? item.publishedAt ?? item.createdAt),
    }))
    .sort((a, b) => a.time - b.time);
  assert(whole.events.length >= 6);
  const pages = [];
  let page = await feed(anna, general.id, { limit: 3 });
  for (;;) {
    pages.unshift(
      ...page.threads.map(({ id }) => id),
      ...page.events.map(({ id }) => id),
    );
    if (!page.nextBefore) break;
    page = await feed(anna, general.id, { before: page.nextBefore, limit: 3 });
  }
  assert.equal(new Set(pages).size, pages.length);
  assert.deepEqual(new Set(pages), new Set(all.map(({ id }) => id)));
  // An event can anchor an around page and an after page.
  const anchor = whole.events[2];
  const around = await feed(anna, general.id, {
    around: { eventId: anchor.id },
    limit: 4,
  });
  assert(around.events.some(({ id }) => id === anchor.id));
  const newer = await feed(anna, general.id, { after: anchor.id, limit: 100 });
  assert(!newer.events.some(({ id }) => id === anchor.id));
  assert.equal(
    newer.threads.length + newer.events.length,
    all.length - 1 - all.findIndex(({ id }) => id === anchor.id),
  );
  // Without subChannels the response is the threads-only timeline.
  const plain = await anna.run("thread.listInChannel", {
    channelId: general.id,
    limit: 100,
  });
  assert.equal("events" in plain, false);
  await assert.rejects(
    anna.run("thread.listInChannel", {
      channelId: general.id,
      around: { eventId: anchor.id },
    }),
    { status: 404 },
  );
  // A thread anchor never names an event.
  await assert.rejects(
    feed(anna, general.id, { around: { threadId: anchor.id } }),
    { status: 404 },
  );
  // A member outside the project can't read the parent channel at all.
  await assert.rejects(feed(guest, general.id), { status: 404 });

  // Deleting the thread takes its events along.
  const planEvents = await stored(plan.id);
  await ben.run("thread.delete", { threadId: plan.id });
  assert.equal((await stored(plan.id)).length, 0);
  assert(
    !(await eventsOf(anna, design.id)).some((e) => e.threadId === plan.id),
  );
  const deleted = await emitted("channelEvent.deleted");
  assert.deepEqual(
    deleted.map(({ eventId }) => eventId).sort(),
    planEvents.map(({ id }) => id).sort(),
  );
  const created = await emitted("channelEvent.created");
  assert(
    created.some(
      ({ channelId, threadId }) =>
        channelId === feedback.id && threadId === later.id,
    ),
  );
  assert.equal(
    (
      await db
        .select()
        .from(channelEvents)
        .where(
          and(
            eq(channelEvents.threadId, later.id),
            inArray(channelEvents.channelId, [design.id]),
          ),
        )
    ).length,
    0,
  );
});

const delay = (ms) => new Promise((done) => setTimeout(done, ms));

// Reactions and edits on a top-level thread lock it and then emit. A public
// reply doesn't lock that thread at all: if it did after its own first event
// (here a notification to the thread's followers), the reply would wait on the
// thread while the reaction waits on the reply's event, and one of them would
// fail with 40P01 (01 C-23).
test("a reply and a reaction on its top-level thread don't deadlock (01 C-23)", async (t) => {
  const { db, projectId, member } = await fixture(t);
  const anna = await member("Anna");
  const ben = await member("Ben");
  await anna.run("channel.create", {
    projectId,
    name: "Design notes",
    folderPath: "Design",
  });
  const deep = await anna.run("channel.create", {
    projectId,
    name: "Deep work",
    folderPath: "Design/Deep",
  });
  await ben.run("channel.join", { channelId: deep.id });
  const root = await anna.run("thread.create", {
    channelId: deep.id,
    body: "Launch plan",
  });
  const parent = await anna.run("thread.create", {
    parentThreadId: root.id,
    body: "First step",
  });

  // Three replies, then a private reply published later (V-08). The first
  // publication loads its modules, so the timed one reaches its events in time.
  const early = await ben.run("thread.create", {
    parentThreadId: parent.id,
    body: "Early draft",
    visibility: "private",
  });
  assert.equal(early.isPrivate, true);
  await ben.run("thread.publish", { threadId: early.id, scope: "thread_only" });
  const draft = await ben.run("thread.create", {
    parentThreadId: parent.id,
    body: "Draft",
    visibility: "private",
  });
  assert.equal(draft.isPrivate, true);
  const writes = [0, 1, 2].map(
    (round) => () =>
      ben.run("thread.create", {
        parentThreadId: parent.id,
        body: "Reply " + round,
      }),
  );
  writes.push(() =>
    ben.run("thread.publish", { threadId: draft.id, scope: "thread_only" }),
  );
  for (const [round, write] of writes.entries()) {
    let ready;
    const held = new Promise((done) => {
      ready = done;
    });
    const reacting = db.transaction(async (tx) => {
      await tx
        .select({ id: threads.id })
        .from(threads)
        .where(eq(threads.id, root.id))
        .for("update");
      ready();
      await delay(400);
      return ben.within(tx, round % 2 ? "reaction.remove" : "reaction.add", {
        threadId: root.id,
        emoji: "👍",
      });
    });
    await held;
    const results = await Promise.allSettled([reacting, write()]);
    for (const result of results)
      assert.equal(
        result.status,
        "fulfilled",
        "round " +
          round +
          ": " +
          (result.reason?.cause?.message ?? result.reason?.message),
      );
  }
});

// A reply deleted before it counts and the tenth reply both change the
// thread's uncounted replies. Both take the workspace row (the row every event
// locks) before those rows, so they take turns. Here the tenth reply's
// transaction already holds it through an earlier event when the deletion
// starts; deleting the uncounted row first and then waiting for the event
// failed with 40P01 (01 C-23).
test("a deleted reply and the tenth reply don't deadlock (01 C-23)", async (t) => {
  const { db, projectId, member } = await fixture(t);
  const anna = await member("Anna");
  const ben = await member("Ben");
  await anna.run("channel.create", {
    projectId,
    name: "Design notes",
    folderPath: "Design",
  });
  const deep = await anna.run("channel.create", {
    projectId,
    name: "Deep work",
    folderPath: "Design/Deep",
  });
  await ben.run("channel.join", { channelId: deep.id });
  const root = await anna.run("thread.create", {
    channelId: deep.id,
    body: "Launch plan",
  });
  const side = await anna.run("thread.create", {
    channelId: deep.id,
    body: "Side note",
  });
  const replies = [];
  for (let i = 0; i < 9; i++)
    replies.push(
      await ben.run("thread.create", {
        parentThreadId: root.id,
        body: "Reply " + i,
      }),
    );
  let ready;
  const held = new Promise((done) => {
    ready = done;
  });
  const tenth = db.transaction(async (tx) => {
    await ben.within(tx, "reaction.add", { threadId: side.id, emoji: "👍" });
    ready();
    await delay(400);
    return ben.within(tx, "thread.create", {
      parentThreadId: root.id,
      body: "Reply 9",
    });
  });
  await held;
  const results = await Promise.allSettled([
    tenth,
    ben.run("thread.delete", { threadId: replies[0].id }),
  ]);
  for (const result of results)
    assert.equal(
      result.status,
      "fulfilled",
      String(result.reason?.cause?.code ?? result.reason?.code),
    );
  // The tenth reply went first and counted the reply that was still there;
  // the deletion then found it already counted.
  const active = await db
    .select()
    .from(channelEvents)
    .where(
      and(
        eq(channelEvents.threadId, root.id),
        eq(channelEvents.type, "thread_active"),
      ),
    );
  assert.deepEqual(
    active.map(({ replyCount }) => replyCount),
    [10],
  );
});

// Archiving a folder's main channel holds its row until its events are
// written. A post in a sub-channel records an event to that parent, and the
// event's foreign-key check locks the parent row "for key share". Archiving
// takes the row "for no key update", so a post whose transaction already holds
// the workspace's event row doesn't wait on the archive while the archive
// waits on that event row; "for update" failed with 40P01 (01 C-10, C-23).
test("posting in a sub-channel while its parent is archived doesn't deadlock (01 C-10, C-23)", async (t) => {
  const { db, projectId, member } = await fixture(t);
  const anna = await member("Anna");
  const parent = await anna.run("channel.create", {
    projectId,
    name: "Design notes",
    folderPath: "Design",
  });
  const deep = await anna.run("channel.create", {
    projectId,
    name: "Deep work",
    folderPath: "Design/Deep",
  });
  const topic = await anna.run("thread.create", {
    channelId: deep.id,
    body: "Topic",
  });
  let ready;
  const held = new Promise((done) => {
    ready = done;
  });
  const posting = db.transaction(async (tx) => {
    await anna.within(tx, "reaction.add", { threadId: topic.id, emoji: "👍" });
    ready();
    await delay(400);
    return anna.within(tx, "thread.create", {
      channelId: deep.id,
      body: "Last word",
    });
  });
  await held;
  const results = await Promise.allSettled([
    posting,
    anna.run("channel.archive", { channelId: parent.id }),
  ]);
  for (const result of results)
    assert.equal(
      result.status,
      "fulfilled",
      String(result.reason?.cause?.code ?? result.reason?.code),
    );
  assert.equal(
    (await anna.run("channel.get", { channelId: parent.id })).archived,
    true,
  );
  // The post went first and its event reached the parent before the archive.
  const posted = await db
    .select({ id: channelEvents.id })
    .from(channelEvents)
    .where(
      and(
        eq(channelEvents.channelId, parent.id),
        eq(channelEvents.threadId, results[0].value.id),
      ),
    );
  assert.equal(posted.length, 1);
});

test("channel event firstLine hides duplicate-definition private links and shortcut/collapsed references (01 D-45)", async (t) => {
  const { projectId, member } = await fixture(t);
  const anna = await member("Anna");
  const ben = await member("Ben");
  const design = await anna.run("channel.create", {
    projectId,
    name: "Design notes",
    folderPath: "Design",
  });
  const deep = await anna.run("channel.create", {
    projectId,
    name: "Deep work",
    folderPath: "Design/Deep",
  });
  await ben.run("channel.join", { channelId: deep.id });
  const secret = await ben.run("thread.create", {
    channelId: deep.id,
    body: "Ben private thread",
    visibility: "private",
  });
  const visible = await ben.run("thread.create", {
    channelId: deep.id,
    body: "Visible target",
  });
  const linked = await ben.run("thread.create", {
    channelId: deep.id,
    body: [
      `[dup]: thread://${secret.id}`,
      `[dup]: thread://${visible.id}`,
      `[ShortSecret]: thread://${secret.id}`,
      `[CollapsedSecret]: thread://${secret.id}`,
      "",
      `[# Release notes](thread://${visible.id}) [DupSecret][dup] [ShortSecret] [CollapsedSecret][]`,
    ].join("\n"),
  });
  const lineFor = async (who) =>
    (
      await who.run("thread.listInChannel", {
        channelId: design.id,
        subChannels: "events",
        limit: 50,
      })
    ).events.find((e) => e.threadId === linked.id)?.firstLine;
  assert.equal(
    await lineFor(anna),
    "# Release notes Private conversation Private conversation Private conversation",
  );
  assert.equal(
    await lineFor(ben),
    "# Release notes DupSecret ShortSecret CollapsedSecret",
  );
});
