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
import { channelContexts } from "@work-system/db/schema/context";
import {
  channelMembers,
  threadFollows,
  threadMentions,
  threads,
} from "@work-system/db/schema/conversations";
import { and, eq, gt, inArray } from "drizzle-orm";
import { makeRegistry } from "../../commands.js";
import { context } from "../../context.js";

test("group DMs are named, extended and left by their participants (05 DM-04~DM-19)", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "ws-group-dm-"));
  const { db, close } = await openDatabase(directory);
  t.after(async () => {
    await close();
    await rm(directory, { recursive: true, force: true });
  });
  const [workspace] = await db
    .insert(workspaces)
    .values({ name: "Group DM" })
    .returning();
  const registry = makeRegistry();
  async function member(name) {
    const id = randomUUID();
    await db.insert(user).values({
      id,
      name,
      email: `${name.replace(" ", ".").toLowerCase()}@example.test`,
    });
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
  const fails = (promise, code) =>
    assert.rejects(promise, (error) => error.code === code);
  const sequence = async () =>
    (
      await db
        .select({ sequence: workspaces.sequence })
        .from(workspaces)
        .where(eq(workspaces.id, workspace.id))
    )[0].sequence;
  const eventsSince = (after, types) =>
    db
      .select({ type: events.type, audience: events.audience })
      .from(events)
      .where(
        and(
          eq(events.workspaceId, workspace.id),
          gt(events.sequence, after),
          inArray(events.type, types),
        ),
      );

  const jinsu = await member("Jinsu Choi");
  const anna = await member("Anna");
  const james = await member("James");
  const outsider = await member("Outsider");
  const gone = await member("Gone");
  await db
    .update(members)
    .set({ active: false })
    .where(eq(members.id, gone.id));

  // DM-04: a client-chosen ID, two or more active people, an optional name.
  await fails(
    jinsu.run("dm.createGroup", { memberIds: [anna.id, gone.id] }),
    "invalid_input",
  );
  await fails(
    jinsu.run("dm.createGroup", { memberIds: [anna.id, jinsu.id] }),
    "invalid_input",
  );
  const roomId = randomUUID();
  const before = await sequence();
  const room = await jinsu.run("dm.createGroup", {
    channelId: roomId,
    memberIds: [anna.id, james.id],
  });
  assert.equal(room.id, roomId);
  assert.equal(room.type, "group_dm");
  assert.equal(room.name, "Anna, James");
  assert.equal(room.groupName, "");
  const retried = await jinsu.run("dm.createGroup", {
    channelId: roomId,
    memberIds: [anna.id, james.id],
  });
  assert.equal(retried.id, roomId);
  assert.deepEqual(
    (await eventsSince(before, ["dm.opened"])).map((e) => e.audience),
    [{ type: "member", id: jinsu.id }],
  );
  await fails(
    anna.run("dm.createGroup", {
      channelId: roomId,
      memberIds: [jinsu.id, james.id],
    }),
    "conflict",
  );
  // The same participants always make a new group DM, and Existing conversations finds both.
  const launch = await anna.run("dm.createGroup", {
    memberIds: [jinsu.id, james.id],
    name: "Launch",
  });
  assert.notEqual(launch.id, roomId);
  assert.equal(launch.name, "Launch");
  assert.deepEqual(
    (await anna.run("dm.list", { memberIds: [james.id, jinsu.id] }))
      .map((c) => c.id)
      .sort(),
    [roomId, launch.id].sort(),
  );
  assert.deepEqual(await anna.run("dm.list", { memberIds: [james.id] }), []);
  assert.equal(
    (await anna.run("channel.get", { channelId: roomId })).name,
    "James, Jinsu Choi",
  );

  // DM-06: non-participants get not_found.
  await fails(outsider.run("channel.get", { channelId: roomId }), "not_found");
  await fails(
    outsider.run("channel.update", { channelId: roomId, name: "Mine" }),
    "not_found",
  );

  // DM-15: any participant renames, with no name collision check.
  await jinsu.run("channel.update", { channelId: roomId, name: "Design sync" });
  for (const who of [jinsu, anna, james])
    assert.equal(
      (await who.run("channel.get", { channelId: roomId })).name,
      "Design sync",
    );
  await james.run("channel.update", { channelId: roomId, name: "" });
  assert.equal(
    (await james.run("channel.get", { channelId: roomId })).name,
    "Anna, Jinsu Choi",
  );
  const renamed = await james.run("channel.update", {
    channelId: roomId,
    name: "Launch",
    description: "Weekly launch",
  });
  assert.equal(renamed.name, "Launch");
  assert.equal(renamed.description, "Weekly launch");
  // SR-09: people search finds a group DM by its name, shown by that name.
  const named = await anna.run("search.members", { query: "launch" });
  assert.deepEqual(
    named.groups.map((g) => [g.id, g.name]).sort(),
    [
      [roomId, "Launch"],
      [launch.id, "Launch"],
    ].sort(),
  );
  // SR-04: words split across the name and the people still match.
  assert(
    (await anna.run("search.members", { query: "launch james" })).groups.some(
      (g) => g.id === roomId,
    ),
  );

  // DM-07: a closed group DM from Existing conversations reopens by its ID.
  await anna.run("dm.close", { channelId: launch.id });
  assert(!(await anna.run("dm.list")).some((c) => c.id === launch.id));
  const beforeReopen = await sequence();
  assert.equal(
    (await anna.run("dm.open", { channelId: launch.id })).id,
    launch.id,
  );
  assert((await anna.run("dm.list")).some((c) => c.id === launch.id));
  assert.deepEqual(
    (await eventsSince(beforeReopen, ["dm.opened"])).map((e) => e.audience),
    [{ type: "member", id: anna.id }],
  );
  await fails(outsider.run("dm.open", { channelId: launch.id }), "not_found");
  await fails(jinsu.run("dm.open", {}), "invalid_input");
  await fails(
    jinsu.run("dm.open", { memberId: anna.id, channelId: launch.id }),
    "invalid_input",
  );

  // DM-18: the three commands don't apply to 1:1 DMs and the self chat.
  const pair = await jinsu.run("dm.open", { memberId: anna.id });
  const self = await jinsu.run("dm.open", { memberId: jinsu.id });
  for (const channelId of [pair.id, self.id]) {
    await fails(
      jinsu.run("channel.update", { channelId, name: "Pair" }),
      "invalid_input",
    );
    await fails(
      jinsu.run("channel.addMembers", {
        channelId,
        memberIds: [james.id],
        share_history: true,
      }),
      "invalid_input",
    );
    await fails(jinsu.run("channel.leave", { channelId }), "invalid_input");
  }

  const post = (who, body, extra = {}) =>
    who.run("thread.create", { channelId: roomId, body, ...extra });
  const early = await post(jinsu, "Early topic");
  const byJames = await post(james, "James wrote this");
  await james.run("later.save", { threadId: early.id });
  assert(
    (await james.run("notification.list")).some(
      (n) => n.thread.id === early.id,
    ),
  );

  // DM-17, DM-19: leaving clears the leaver's state and records a line.
  const beforeLeave = await sequence();
  await james.run("channel.leave", { channelId: roomId });
  await fails(james.run("channel.get", { channelId: roomId }), "not_found");
  await fails(james.run("thread.get", { threadId: early.id }), "not_found");
  assert.deepEqual(await james.run("later.list"), []);
  assert(
    !(await james.run("notification.list")).some(
      (n) => n.thread.id === early.id,
    ),
  );
  assert(!(await james.run("dm.list")).some((c) => c.id === roomId));
  const left = await eventsSince(beforeLeave, ["channel.memberLeft"]);
  assert.deepEqual(
    left.map((e) => e.audience),
    [
      { type: "channel", id: roomId },
      { type: "member", id: james.id },
    ],
  );
  const feed = async (who) =>
    (await who.run("thread.listInChannel", { channelId: roomId })).threads;
  const afterLeave = await feed(jinsu);
  assert(afterLeave.some((row) => row.id === byJames.id));
  const leftRow = afterLeave.at(-1);
  assert.equal(leftRow.type, "activity");
  assert.equal(leftRow.body, "James left");
  assert.deepEqual(leftRow.activity, { type: "left" });
  assert.equal(leftRow.authorId, james.id);
  const annaView = await anna.run("channel.get", { channelId: roomId });
  assert.equal(annaView.memberCount, 2);
  assert.equal(annaView.unreadCount, 2);

  // DM-16: existing and inactive participants cannot be added.
  const away = await post(jinsu, "Written while James was away");
  const hidden = await post(jinsu, "Private draft", { visibility: "private" });
  await fails(
    jinsu.run("channel.addMembers", {
      channelId: roomId,
      memberIds: [anna.id],
      share_history: true,
    }),
    "member_unavailable",
  );
  await fails(
    jinsu.run("channel.addMembers", {
      channelId: roomId,
      memberIds: [gone.id],
      share_history: true,
    }),
    "member_unavailable",
  );
  const beforeAdd = await sequence();
  await jinsu.run("channel.addMembers", {
    channelId: roomId,
    memberIds: [james.id],
    share_history: true,
  });
  const added = await eventsSince(beforeAdd, [
    "dm.opened",
    "channel.memberJoined",
  ]);
  assert.deepEqual(added.map((e) => [e.type, e.audience]).sort(), [
    ["channel.memberJoined", { type: "channel", id: roomId }],
    ["dm.opened", { type: "member", id: james.id }],
  ]);
  const sharedView = await james.run("channel.get", { channelId: roomId });
  assert.equal(sharedView.unreadCount, 0);
  assert((await james.run("dm.list")).some((c) => c.id === roomId));
  const sharedFeed = await feed(james);
  for (const visible of [early, byJames, away])
    assert(sharedFeed.some((row) => row.id === visible.id));
  assert(!sharedFeed.some((row) => row.id === hidden.id));
  assert.equal(sharedFeed.at(-1).body, "Jinsu Choi added James");
  assert.deepEqual(sharedFeed.at(-1).activity, {
    type: "added",
    addedIds: [james.id],
    history: "conversation-so-far",
    sharedByDefault: true,
  });

  // A legacy activity keeps its historical text and metadata.
  await db
    .update(threads)
    .set({
      activity: {
        type: "added",
        addedIds: [james.id],
        history: "new-messages-only",
      },
      body: "Jinsu Choi added James and shared only new messages",
    })
    .where(eq(threads.id, sharedFeed.at(-1).id));
  // Old clients can still send false; current clients omit the flag.
  await james.run("channel.leave", { channelId: roomId });
  const old = await post(jinsu, "Old topic before rejoining");
  await anna.run("channel.addMembers", {
    channelId: roomId,
    memberIds: [james.id],
    share_history: false,
  });
  assert.equal(
    (await james.run("thread.get", { threadId: old.id })).thread.id,
    old.id,
  );
  await james.run("channel.leave", { channelId: roomId });
  await anna.run("channel.addMembers", {
    channelId: roomId,
    memberIds: [james.id],
  });
  // Existing installation: a member added under the old cutoff policy.
  await db
    .update(channelMembers)
    .set({ historyVisibleFrom: new Date().toISOString() })
    .where(
      and(
        eq(channelMembers.channelId, roomId),
        eq(channelMembers.userId, james.id),
      ),
    );
  const legacy = (await feed(james)).find(
    (row) => row.id === sharedFeed.at(-1).id,
  );
  assert.equal(
    legacy.body,
    "Jinsu Choi added James and shared only new messages",
  );
  assert.equal(legacy.activity.history, "new-messages-only");
  const fresh = await post(jinsu, "Fresh topic after rejoining");
  // Replies to older public posts reach current participants.
  await james.run("dm.close", { channelId: roomId });
  const beforeOldReply = await sequence();
  const oldReply = await jinsu.run("thread.create", {
    channelId: roomId,
    parentThreadId: old.id,
    body: `[@James](member://${james.id}) a reply in the old topic`,
  });
  assert((await james.run("dm.list")).some((c) => c.id === roomId));
  assert.deepEqual(
    (await eventsSince(beforeOldReply, ["dm.opened"])).map((e) => e.audience),
    [{ type: "member", id: james.id }],
  );
  assert.deepEqual(
    (await eventsSince(beforeOldReply, ["thread.created"])).map(
      (e) => e.audience,
    ),
    [{ type: "thread", id: oldReply.id }],
  );
  const recorded = async (table) =>
    (
      await db
        .select({ userId: table.userId })
        .from(table)
        .where(inArray(table.threadId, [old.id, oldReply.id]))
    ).map((row) => row.userId);
  assert((await recorded(threadMentions)).includes(james.id));
  assert((await recorded(threadFollows)).includes(james.id));
  // Context activity of the room lists that thread for both Anna and James.
  const contextThreads = async (who) =>
    (await who.run("context.getChannel", { channelId: roomId })).events.map(
      (e) => e.threadId,
    );
  assert((await contextThreads(anna)).includes(oldReply.id));
  const jamesContext = await contextThreads(james);
  assert(jamesContext.includes(old.id));
  assert(jamesContext.includes(oldReply.id));
  assert(!jamesContext.includes(hidden.id));
  const summary = "Shared summary citing the old topic";
  await james.run("dm.close", { channelId: roomId });
  const cachedRow = {
    summary,
    coveredSequence: await sequence(),
    coveredUntil: new Date(),
    sourceIds: [old.id],
    state: "ready",
  };
  await db
    .insert(channelContexts)
    .values({ channelId: roomId, ...cachedRow })
    .onConflictDoUpdate({ target: channelContexts.channelId, set: cachedRow });
  assert.equal(
    (await anna.run("context.getChannel", { channelId: roomId })).summary,
    summary,
  );
  const jamesInfo = await james.run("context.getChannel", {
    channelId: roomId,
  });
  assert.equal(jamesInfo.summary, summary);
  assert.equal(jamesInfo.state, "ready");
  const assembled = await james.run("context.assemble", { threadId: fresh.id });
  assert(assembled.context.includes(summary));
  assert(!assembled.context.includes(hidden.body));
  await james.run("context.editChannel", {
    channelId: roomId,
    summary: "James's rewrite",
  });
  assert.equal(
    (await anna.run("context.getChannel", { channelId: roomId })).summary,
    "James's rewrite",
  );
  await db.transaction(async (tx) => {
    const reads = registry.visibility.get("thread");
    const actor = (memberId) => ({
      workspaceId: workspace.id,
      memberId,
      role: "member",
    });
    for (const threadId of [old.id, oldReply.id])
      assert.equal(await reads(tx, actor(james.id), threadId), true);
    assert.equal(await reads(tx, actor(james.id), fresh.id), true);
    assert.equal(await reads(tx, actor(anna.id), oldReply.id), true);
    assert.equal(await reads(tx, actor(outsider.id), fresh.id), false);
  });
  for (const threadId of [old.id, oldReply.id, early.id])
    assert.equal(
      (await james.run("thread.get", { threadId })).thread.id,
      threadId,
    );
  await fails(james.run("thread.get", { threadId: hidden.id }), "not_found");
  assert(
    (await james.run("notification.list")).some(
      (n) => n.thread.id === oldReply.id,
    ),
  );
  const mentionIds = async (threadId) =>
    (
      await jinsu.run("channel.mentionable", { channelId: roomId, threadId })
    ).map((p) => p.id);
  assert((await mentionIds(old.id)).includes(james.id));
  assert((await mentionIds(fresh.id)).includes(james.id));
  const found = async (who) =>
    (await who.run("search.threads", { query: "rejoining" })).results.map(
      (r) => r.id,
    );
  assert((await found(jinsu)).includes(old.id));
  assert.deepEqual(await found(james), await found(jinsu));
  // DM-15: search shows the group DM's name as the location.
  assert.equal(
    (await james.run("search.threads", { query: "rejoining" })).results[0]
      .location,
    "Launch",
  );
  // A post James can see reopens the closed DM for him.
  const beforeFreshReply = await sequence();
  await anna.run("thread.create", {
    channelId: roomId,
    parentThreadId: fresh.id,
    body: "A reply James can read",
  });
  assert((await james.run("dm.list")).some((c) => c.id === roomId));
  assert.deepEqual(
    (await eventsSince(beforeFreshReply, ["dm.opened"])).map((e) => e.audience),
    [{ type: "member", id: james.id }],
  );

  // An older shared original is accessible to the rejoined member (DM-13).
  const room2 = await jinsu.run("channel.create", { name: "Launch room" });
  await james.run("channel.join", { channelId: room2.id });
  const card = await jinsu.run("thread.share", {
    threadId: old.id,
    channelId: room2.id,
  });
  const seen = (
    await james.run("thread.listInChannel", { channelId: room2.id })
  ).threads.find((row) => row.id === card.id);
  assert.equal(seen.source.id, old.id);
  const seenByAuthor = (
    await jinsu.run("thread.listInChannel", { channelId: room2.id })
  ).threads.find((row) => row.id === card.id);
  assert.equal(seenByAuthor.source.id, old.id);
  // Sharing a thread James can read into another channel includes the shared channel summary.
  const freshCard = await jinsu.run("thread.share", {
    threadId: fresh.id,
    channelId: room2.id,
  });
  const sharedContext = async (who) =>
    (await who.run("context.assemble", { threadId: freshCard.id })).context;
  const jamesShared = await sharedContext(james);
  assert(jamesShared.includes("Fresh topic after rejoining"));
  assert(jamesShared.includes("James's rewrite"));
  assert((await sharedContext(jinsu)).includes("James's rewrite"));

  // The last leaver leaves the group DM in place, readable by nobody.
  // DM-18: alone in an unnamed group DM, its name is Only you.
  const alone = await jinsu.run("dm.createGroup", {
    memberIds: [anna.id, james.id],
  });
  for (const who of [anna, james])
    await who.run("channel.leave", { channelId: alone.id });
  assert.equal(
    (await jinsu.run("search.members", { query: "jinsu" })).groups.find(
      (g) => g.id === alone.id,
    )?.name,
    "Only you",
  );
  for (const who of [jinsu, anna, james])
    await who.run("channel.leave", { channelId: roomId });
  for (const who of [jinsu, anna, james])
    await fails(who.run("channel.get", { channelId: roomId }), "not_found");
});
