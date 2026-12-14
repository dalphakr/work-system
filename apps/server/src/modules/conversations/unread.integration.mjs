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
import { threadReads, threads } from "@work-system/db/schema/conversations";
import { and, eq, gt, inArray } from "drizzle-orm";
import { makeRegistry } from "../../commands.js";
import { context } from "../../context.js";

test("muted channel mentions count without suppressing Notifications or reply read markers", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "ws-muted-unread-"));
  const { db, close } = await openDatabase(directory);
  t.after(async () => {
    await close();
    await rm(directory, { recursive: true, force: true });
  });
  const [workspace] = await db
    .insert(workspaces)
    .values({ name: "Unread" })
    .returning();
  const registry = makeRegistry();
  async function member(name) {
    const id = randomUUID();
    await db.insert(user).values({ id, name, email: `${name}@example.test` });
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
  const channel = await reader.run("channel.create", { name: "Updates" });
  const channelId = channel.id;
  await writer.run("channel.join", { channelId });
  const root = await reader.run("thread.create", {
    channelId,
    body: "Followed branch",
  });
  await reader.run("thread.follow", { threadId: root.id });
  const getChannel = () => reader.run("channel.get", { channelId });
  const summary = () => reader.run("unread.getSummary");
  const unreadBranches = () =>
    reader.run("thread.listFollowed", { filter: "unread" });
  const notices = () => reader.run("notification.list", { filter: "unread" });
  const post = (body, parentThreadId) =>
    writer.run("thread.create", { channelId, body, parentThreadId });

  await post("First unmentioned topic");
  assert.equal((await getChannel()).unreadCount, 1);
  assert.equal((await getChannel()).unreadNotifications, 0);
  assert.deepEqual((await summary()).unreadChannelIds, [channelId]);
  const mention = `[@reader](member://${reader.id})`;
  await post(`${mention} first mention`);
  assert.equal((await getChannel()).unreadCount, 2);
  assert.equal((await getChannel()).unreadNotifications, 1);
  assert.equal((await summary()).home, 1);

  await reader.run("channel.setNotificationLevel", {
    channelId,
    level: "muted",
  });
  assert.equal((await getChannel()).unreadNotifications, 1);
  assert.deepEqual((await summary()).channels, [{ channelId, count: 1 }]);
  const [firstMention] = await notices();
  await reader.run("notification.markRead", { ids: [firstMention.id] });

  await post("Second unmentioned topic");
  const reply = await post("Unmentioned follow-up", root.id);
  const muted = await summary();
  assert.equal((await getChannel()).unreadCount, 3);
  assert.equal((await getChannel()).unreadNotifications, 0);
  assert.equal(muted.home, 0);
  assert.equal(muted.threads, 0);
  assert.equal(muted.notifications, 1);
  assert.deepEqual(muted.unreadChannelIds, []);
  assert.deepEqual(muted.unreadThreadIds, [root.id]);
  assert.deepEqual(await unreadBranches(), []);
  assert.deepEqual(
    (await notices()).map(({ thread }) => thread.id),
    [reply.id],
  );
  const privateReply = await writer.run("thread.create", {
    channelId,
    parentThreadId: root.id,
    body: `${mention} hidden`,
    visibility: "private",
  });
  assert.equal((await summary()).notifications, 1);
  assert(!(await summary()).unreadThreadIds.includes(privateReply.id));

  await post(`${mention} second mention`, root.id);
  assert.equal((await getChannel()).unreadNotifications, 1);
  assert.equal((await summary()).home, 1);
  assert.equal((await summary()).threads, 1);
  assert.equal((await unreadBranches()).length, 1);
  assert.equal((await notices()).length, 2);
  assert.equal((await writer.run("unread.getSummary")).notifications, 0);

  await t.test(
    "channel feed reads include mirrored replies and bulk read leaves reply cursors",
    async () => {
      const follower = await member("follower");
      const room = await reader.run("channel.create", {
        name: "Read boundaries",
      });
      for (const person of [writer, follower])
        await person.run("channel.join", { channelId: room.id });
      const topic = await reader.run("thread.create", {
        channelId: room.id,
        body: "Topic",
      });
      await follower.run("thread.follow", { threadId: topic.id });
      await reader.run("thread.markRead", { threadId: topic.id });
      const readPosition = () =>
        db
          .select({ readAt: threadReads.readAt })
          .from(threadReads)
          .where(
            and(
              eq(threadReads.userId, reader.id),
              eq(threadReads.threadId, topic.id),
            ),
          );
      const position = await readPosition();
      assert.equal(position.length, 1);

      const mirrored = await writer.run("thread.create", {
        parentThreadId: topic.id,
        sendToChannel: true,
        body: "On the channel feed and in replies",
      });
      const nested = await writer.run("thread.create", {
        parentThreadId: topic.id,
        body: "In replies only",
      });
      const boundary = { channelId: room.id, threadId: mirrored.id };
      for (const [person, type] of [
        [reader, "reply"],
        [follower, "thread_activity"],
      ]) {
        const postNotices = async () =>
          (await person.run("notification.list", { filter: "unread" })).filter(
            ({ thread }) =>
              thread.id === mirrored.id || thread.id === nested.id,
          );
        assert.deepEqual(
          (await postNotices()).map((note) => note.type),
          [type, type],
        );
        await person.run("channel.markRead", boundary);
        assert.deepEqual(
          (await postNotices()).map(({ thread }) => thread.id),
          [nested.id],
        );
        await person.run("channel.markRead", { ...boundary, unread: true });
        assert.deepEqual(
          new Set((await postNotices()).map(({ thread }) => thread.id)),
          new Set([mirrored.id, nested.id]),
        );
      }

      await reader.run("notification.markAllRead");
      assert.deepEqual(await notices(), []);
      assert.deepEqual(await readPosition(), position);
      assert((await summary()).unreadThreadIds.includes(topic.id));
    },
  );
  await t.test(
    "group DM reply cursors distinguish tied rows and only notify the reader",
    async () => {
      const third = await member("third");
      const room = await reader.run("dm.createGroup", {
        memberIds: [writer.id, third.id],
      });
      const topic = await writer.run("thread.create", {
        channelId: room.id,
        body: "Group topic",
      });
      const send = (body) =>
        writer.run("thread.create", {
          channelId: room.id,
          parentThreadId: topic.id,
          body,
        });
      const replyIds = [
        (await send("First")).id,
        (await send("Second")).id,
      ].sort();
      const timestamp = new Date().toISOString();
      await db
        .update(threads)
        .set({ createdAt: timestamp, publishedAt: timestamp })
        .where(inArray(threads.id, replyIds));
      const detail = () => reader.run("thread.get", { threadId: topic.id });
      const acknowledge = (lastVisibleReplyId) =>
        reader.run("thread.markRead", {
          threadId: topic.id,
          lastVisibleReplyId,
        });
      const unread = async (who) =>
        (await who.run("notification.list", { filter: "unread" }))
          .map((n) => n.thread.id)
          .filter((id) => replyIds.includes(id))
          .sort();
      assert.deepEqual(await unread(third), replyIds);
      assert.equal((await detail()).firstUnreadReplyId, replyIds[0]);
      const [before] = await db
        .select({ sequence: workspaces.sequence })
        .from(workspaces)
        .where(eq(workspaces.id, workspace.id));
      await acknowledge(null);
      assert.deepEqual(await unread(reader), replyIds);
      await acknowledge(replyIds[0]);
      assert.deepEqual(await unread(reader), [replyIds[1]]);
      assert.deepEqual(await unread(third), replyIds);
      assert.equal((await detail()).firstUnreadReplyId, replyIds[1]);
      await Promise.all([acknowledge(replyIds[1]), acknowledge(replyIds[0])]);
      await acknowledge(null);
      assert.equal((await detail()).firstUnreadReplyId, null);
      const changes = await db
        .select({ audience: events.audience })
        .from(events)
        .where(
          and(
            eq(events.workspaceId, workspace.id),
            gt(events.sequence, before.sequence),
            inArray(events.type, ["notification.updated", "read.updated"]),
          ),
        );
      assert(changes.length > 0);
      assert(
        changes.every(
          (e) => e.audience.type === "member" && e.audience.id === reader.id,
        ),
      );
      await db
        .update(threadReads)
        .set({ replyCreatedAt: null, replyId: null })
        .where(
          and(
            eq(threadReads.threadId, topic.id),
            eq(threadReads.userId, reader.id),
          ),
        );
      assert.equal((await detail()).firstUnreadReplyId, null);
      const legacy = await send("Legacy public reply");
      await db
        .update(threads)
        .set({ publishedAt: null })
        .where(eq(threads.id, legacy.id));
      assert.equal((await detail()).firstUnreadReplyId, legacy.id);
      await acknowledge(legacy.id);
      assert.equal((await detail()).firstUnreadReplyId, null);
      const other = await third.run("dm.open", { memberId: writer.id });
      const offscreen = await writer.run("thread.create", {
        channelId: other.id,
        body: "Other direct",
      });
      await assert.rejects(
        reader.run("thread.markRead", {
          threadId: offscreen.id,
          lastVisibleReplyId: null,
        }),
        { code: "not_found" },
      );
    },
  );
});
