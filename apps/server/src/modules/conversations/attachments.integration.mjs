import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openDatabase } from "@work-system/db/connection";
import { members, user, workspaces } from "@work-system/db/schema/account";
import {
  attachmentParts,
  attachmentRefs,
  attachments,
  channelMembers,
  threads,
} from "@work-system/db/schema/conversations";
import { deletedAttachments } from "@work-system/db/schema/deleted-attachments";
import { conversationThread } from "@work-system/protocol/conversations";
import { and, eq } from "drizzle-orm";
import { makeRegistry } from "../../commands.js";
import { context } from "../../context.js";
import { scopedCommand } from "../plugins/reads.ts";
import { listReadableAttachmentPosts } from "./attachments.ts";

async function setup(t) {
  const directory = await mkdtemp(join(tmpdir(), "ws-agent-attachment-"));
  const connection = await openDatabase(directory);
  t.after(async () => {
    await connection.close();
    await rm(directory, { force: true, recursive: true });
  });
  const { db } = connection;
  const [workspace] = await db
    .insert(workspaces)
    .values({ name: "Attachment fixture" })
    .returning();
  const registry = makeRegistry();
  async function member(name) {
    const memberId = randomUUID();
    await db.insert(user).values({
      id: memberId,
      name,
      email: `${name}@example.test`,
    });
    const actor = { memberId, workspaceId: workspace.id, role: "member" };
    await db.insert(members).values({
      id: memberId,
      workspaceId: workspace.id,
      role: actor.role,
    });
    return {
      memberId,
      view: (threadId, scope) =>
        db.transaction((tx) =>
          scopedCommand(
            registry,
            context(tx, actor),
            { file: false, ...scope },
            "thread.get",
            { threadId },
            [],
          ),
        ),
      posts: (id) =>
        db.transaction((tx) =>
          listReadableAttachmentPosts(context(tx, actor), id),
        ),
      run: (name, input) =>
        db.transaction((tx) =>
          registry.commands.get(name).run(input, context(tx, actor)),
        ),
    };
  }
  const author = await member("Author");
  const guest = await member("Guest");
  const channel = await author.run("channel.create", { name: "Image fixture" });
  await guest.run("channel.join", { channelId: channel.id });
  const data =
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j5gAAAABJRU5ErkJggg==";
  const missing = (attempt) =>
    assert.rejects(attempt, { status: 404, code: "not_found" });

  async function upload() {
    const id = randomUUID();
    const input = {
      id,
      data,
      size: Buffer.from(data, "base64").length,
      offset: 0,
      name: "fixture.png",
    };
    const first = await author.run("attachment.upload", input);
    assert.equal(first.ready, true);
    assert.deepEqual(await author.run("attachment.upload", input), first);
    return { id, body: `![Controlled fixture](attachment://${id})` };
  }
  return { db, author, guest, channel, upload, missing, data };
}

test("Private Agent mirror and real prompt keep one original with independent current access", async (t) => {
  const { db, author, guest, channel, upload, missing, data } = await setup(t);
  function sync(input) {
    return author.run("thread.syncPrivate", {
      channelId: channel.id,
      revision: 1,
      ...input,
    });
  }
  async function meta(id) {
    const [file] = await db
      .select()
      .from(attachments)
      .where(eq(attachments.id, id));
    return file;
  }

  const first = await upload();
  const origin = (actor, fromPostId) =>
    actor.run("attachment.getOrigin", { id: first.id, fromPostId });
  await missing(origin(author));
  const root = randomUUID();
  const prompt = randomUUID();
  await sync({ id: root, body: first.body, kind: "thread" });
  await sync({
    id: prompt,
    parentThreadId: root,
    body: first.body,
    kind: "prompt",
  });
  await sync({
    id: prompt,
    parentThreadId: root,
    body: first.body,
    kind: "prompt",
  });
  assert.equal((await meta(first.id)).threadId, root);
  assert.deepEqual(await origin(author), { threadId: root });
  assert.deepEqual(await origin(author, prompt), { threadId: prompt });
  await missing(origin(guest, prompt));
  await missing(origin(author, randomUUID()));
  assert.deepEqual(
    (await author.posts(first.id)).map(({ id }) => id).sort(),
    [root, prompt].sort(),
  );
  assert.deepEqual(await guest.posts(first.id), []);
  await missing(guest.run("attachment.get", { id: first.id }));

  await sync({ id: root, revision: 2, body: "Agent reply", kind: "thread" });
  assert.equal((await meta(first.id)).threadId, prompt);
  assert.deepEqual(await db.select().from(deletedAttachments), []);
  await missing(origin(author, root));
  assert.deepEqual(await origin(author), { threadId: prompt });
  const chunks = await db
    .select()
    .from(attachmentParts)
    .where(eq(attachmentParts.attachmentId, first.id));
  assert.equal(chunks.length, 1);
  assert.equal(
    (await author.run("attachment.read", { id: first.id, offset: 0 })).data,
    data,
  );

  const unrelated = randomUUID();
  await sync({ id: unrelated, body: first.body, kind: "thread" });
  await author.run("thread.publish", { threadId: unrelated });
  await author.run("thread.publish", { threadId: root, scope: "thread_only" });
  await missing(guest.run("attachment.get", { id: first.id }));
  assert.deepEqual(
    (await author.posts(first.id)).map(({ id }) => id),
    [prompt],
  );
  await author.run("thread.publish", { threadId: prompt });
  assert.deepEqual(await origin(guest), { threadId: prompt });
  assert.deepEqual(
    (await guest.posts(first.id)).map(({ id }) => id),
    [prompt],
  );
  assert.equal(
    (await guest.run("attachment.read", { id: first.id, offset: 0 })).data,
    data,
  );
  await author.run("thread.delete", { threadId: prompt });
  await missing(author.run("attachment.get", { id: first.id }));
  await missing(guest.run("attachment.get", { id: first.id }));

  const late = await upload();
  const lateRoot = randomUUID();
  const latePrompt = randomUUID();
  await sync({ id: lateRoot, body: late.body, kind: "thread" });
  await sync({
    id: lateRoot,
    revision: 2,
    body: "Mirror changed first",
    kind: "thread",
  });
  await missing(author.run("attachment.get", { id: late.id }));
  await sync({
    id: latePrompt,
    parentThreadId: lateRoot,
    body: late.body,
    kind: "prompt",
  });
  assert.equal((await meta(late.id)).threadId, latePrompt);
  await sync({ id: lateRoot, revision: 3, body: late.body, kind: "thread" });
  assert.deepEqual(
    (
      await db
        .select()
        .from(attachmentRefs)
        .where(eq(attachmentRefs.attachmentId, late.id))
    ).map(({ postId }) => postId),
    [lateRoot],
  );
  await author.run("thread.delete", { threadId: lateRoot });
  assert.equal(
    (await author.run("attachment.read", { id: late.id, offset: 0 })).data,
    data,
  );
  assert.deepEqual(
    (await author.posts(late.id)).map(({ id }) => id),
    [latePrompt],
  );
});

test("T-63/64: stale edits and copied references follow the original's live visibility, never the destination", async (t) => {
  const { db, author, guest, channel, upload, missing, data } = await setup(t);
  const { id, body } = await upload();
  const origin = await author.run("thread.create", {
    channelId: channel.id,
    visibility: "private",
    body,
  });
  const unknown = randomUUID();
  const copied = await guest.run("thread.create", {
    channelId: channel.id,
    body: `[Copy](attachment://${id}#page=2) ![Unknown](attachment://${unknown})`,
  });
  async function states(who, post = copied) {
    const { thread } = await who.run("thread.get", { threadId: post.id });
    return conversationThread.parse(thread).attachmentStates;
  }
  const expected = (status) =>
    [
      { id, status },
      { id: unknown, status: "unavailable" },
    ].sort((a, b) => a.id.localeCompare(b.id));
  assert.deepEqual(await states(guest), expected("unavailable"));
  assert.deepEqual(await states(author), expected("ready"));
  assert.deepEqual(
    (await author.view(copied.id)).thread.attachmentStates,
    expected("unavailable"),
  );
  await missing(guest.run("attachment.get", { id }));
  const edit = (body) =>
    author.run("thread.update", { threadId: origin.id, body });
  await edit("Removed");
  const stale = await edit(body);
  assert.deepEqual(stale.attachmentStates, [{ id, status: "deleted" }]);
  assert.deepEqual(await states(guest), expected("unavailable"));
  assert.deepEqual(await states(author), expected("deleted"));
  assert.deepEqual(
    (await author.view(copied.id)).thread.attachmentStates,
    expected("unavailable"),
  );
  assert.deepEqual(
    (
      await author.view(copied.id, {
        threadId: origin.id,
        channelId: channel.id,
      })
    ).thread.attachmentStates,
    expected("deleted"),
  );
  assert.deepEqual(await db.select().from(deletedAttachments), [
    { attachmentId: id, threadId: origin.id },
  ]);
  for (const table of [attachments, attachmentParts, attachmentRefs])
    assert.deepEqual(await db.select().from(table), []);
  for (const who of [author, guest]) {
    for (const ref of [id, unknown]) {
      await missing(who.run("attachment.get", { id: ref }));
      await missing(who.run("attachment.read", { id: ref, offset: 0 }));
      await missing(who.run("attachment.getOrigin", { id: ref }));
    }
    await missing(
      who.run("attachment.upload", {
        id,
        offset: 0,
        name: "retry.png",
        data,
        size: Buffer.from(data, "base64").length,
      }),
    );
  }
  await missing(
    guest.run("attachment.upload", {
      id: id.toUpperCase(),
      offset: 0,
      name: "case.png",
      data,
      size: Buffer.from(data, "base64").length,
    }),
  );
  await author.run("thread.publish", { threadId: origin.id });
  assert.deepEqual(await states(guest), expected("deleted"));
  const shared = await guest.run("thread.share", {
    threadId: origin.id,
    memberId: author.memberId,
  });
  assert.deepEqual(shared.source.attachmentStates, [{ id, status: "deleted" }]);
  const feed = await guest.run("thread.listInChannel", {
    channelId: channel.id,
  });
  assert.deepEqual(
    feed.threads.find((item) => item.id === copied.id).attachmentStates,
    expected("deleted"),
  );
  await db
    .update(members)
    .set({ active: false })
    .where(eq(members.id, guest.memberId));
  assert.deepEqual(await states(guest), expected("unavailable"));
  await db
    .update(members)
    .set({ active: true })
    .where(eq(members.id, guest.memberId));
  await author.run("thread.delete", { threadId: origin.id });
  assert.deepEqual(await db.select().from(deletedAttachments), [
    { attachmentId: id, threadId: null },
  ]);
  assert.deepEqual(await states(author), expected("unavailable"));
  assert.deepEqual(await states(guest), expected("unavailable"));
});

test("revoking DM access, removing a post or recycling its ID cannot authorize a pasted deletion", async (t) => {
  const { db, author, guest, channel, upload } = await setup(t);
  const { id, body } = await upload();
  const dm = await author.run("dm.open", { memberId: guest.memberId });
  const source = await author.run("thread.create", { channelId: dm.id, body });
  const copy = await author.run("thread.create", {
    channelId: channel.id,
    body,
  });
  await author.run("thread.update", { threadId: source.id, body: "Removed" });
  const check = async (who, status) => {
    const { thread } = await who.run("thread.get", { threadId: copy.id });
    assert.deepEqual(thread.attachmentStates, [{ id, status }]);
  };
  await check(guest, "deleted");
  await db
    .delete(channelMembers)
    .where(
      and(
        eq(channelMembers.channelId, dm.id),
        eq(channelMembers.userId, guest.memberId),
      ),
    );
  await check(guest, "unavailable");
  await check(author, "deleted");
  await db.delete(threads).where(eq(threads.id, source.id));
  assert.deepEqual(await db.select().from(deletedAttachments), [
    { attachmentId: id, threadId: null },
  ]);
  await author.run("thread.create", {
    id: source.id,
    channelId: channel.id,
    body: "Unrelated",
  });
  await check(author, "unavailable");
  await check(guest, "unavailable");
});

test("T-64: deleting a post erases the original even with a surviving reply or a cascading delete", async (t) => {
  const { db, author, guest, channel, upload, missing } = await setup(t);
  for (const cascade of [false, true]) {
    const { id, body } = await upload();
    const post = await author.run("thread.create", {
      channelId: channel.id,
      body,
    });
    const ref = await guest.run("thread.create", {
      channelId: channel.id,
      body,
    });
    const states = async () =>
      (await guest.run("thread.get", { threadId: ref.id })).thread
        .attachmentStates;
    assert.deepEqual(await states(), [{ id, status: "ready" }]);
    assert.equal((await guest.run("attachment.get", { id })).ready, true);
    await db
      .update(members)
      .set({ active: false })
      .where(eq(members.id, guest.memberId));
    await missing(guest.run("attachment.get", { id }));
    await missing(guest.run("attachment.read", { id, offset: 0 }));
    assert.deepEqual(await states(), [{ id, status: "unavailable" }]);
    await db
      .update(members)
      .set({ active: true })
      .where(eq(members.id, guest.memberId));
    if (cascade) await db.delete(threads).where(eq(threads.id, post.id));
    else {
      await guest.run("thread.create", {
        parentThreadId: post.id,
        body: "Surviving reply",
      });
      await author.run("thread.delete", { threadId: post.id });
    }
    assert.deepEqual(await states(), [{ id, status: "unavailable" }]);
    await missing(author.run("attachment.get", { id }));
    assert.deepEqual(
      await db
        .select()
        .from(deletedAttachments)
        .where(eq(deletedAttachments.attachmentId, id)),
      [{ attachmentId: id, threadId: null }],
    );
    assert.deepEqual(await db.select().from(attachmentParts), []);
  }
});
