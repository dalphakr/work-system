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
import { attachments, threads } from "@work-system/db/schema/conversations";
import { and, eq, gt } from "drizzle-orm";
import { makeRegistry } from "../../commands.js";
import { context } from "../../context.js";

test("DM rows show each viewer's latest public post (05 DM-09, DM-23~DM-26)", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "ws-dm-latest-"));
  const { db, close } = await openDatabase(directory);
  t.after(async () => {
    await close();
    await rm(directory, { recursive: true, force: true });
  });
  const [workspace] = await db
    .insert(workspaces)
    .values({ name: "DM latest" })
    .returning();
  const registry = makeRegistry();
  function runner(actor) {
    return (command, input = {}) =>
      db.transaction((tx) =>
        registry.commands
          .get(command)
          .run(input, context(tx, { workspaceId: workspace.id, ...actor })),
      );
  }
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
      run: runner({ memberId: id, role: "member" }),
      agent: runner({ memberId: id, role: "member", agentId: "codex" }),
    };
  }
  const sequence = async () =>
    (
      await db
        .select({ sequence: workspaces.sequence })
        .from(workspaces)
        .where(eq(workspaces.id, workspace.id))
    )[0].sequence;
  const updates = async (after) =>
    (
      await db
        .select({ payload: events.payload, audience: events.audience })
        .from(events)
        .where(
          and(
            eq(events.workspaceId, workspace.id),
            gt(events.sequence, after),
            eq(events.type, "dm.updated"),
          ),
        )
        .orderBy(events.sequence)
    ).map((e) => ({
      to: e.audience.id,
      channelId: e.payload.channelId,
      id: e.payload.latestPost?.id ?? null,
      preview: e.payload.latestPost?.preview ?? null,
    }));
  const row = async (who, channelId) =>
    (await who.run("dm.list")).find((c) => c.id === channelId);
  const latest = async (who, channelId) =>
    (await row(who, channelId)).latestPost;

  const jinsu = await member("Jinsu Choi");
  const anna = await member("Anna");
  const james = await member("James");

  // DM-23: a new DM without posts has no latest post.
  const pair = await jinsu.run("dm.open", { memberId: anna.id });
  assert.equal(await latest(jinsu, pair.id), null);

  // DM-25·DM-26: the first post reaches both participants as their own view.
  let mark = await sequence();
  const hello = await jinsu.run("thread.create", {
    channelId: pair.id,
    body: "Hello Anna",
  });
  const mine = await latest(jinsu, pair.id);
  assert.equal(mine.id, hello.id);
  assert.equal(mine.mine, true);
  assert.equal(mine.authorId, jinsu.id);
  assert.equal(mine.authorName, "Jinsu Choi");
  assert.equal(mine.preview, "Hello Anna");
  assert.equal((await latest(anna, pair.id)).mine, false);
  assert.deepEqual(
    (await updates(mark)).map((u) => [u.to, u.id]).sort(),
    [
      [anna.id, hello.id],
      [jinsu.id, hello.id],
    ].sort(),
  );

  // A reply at any depth becomes the latest post for both.
  mark = await sequence();
  const reply = await anna.run("thread.create", {
    parentThreadId: hello.id,
    body: "Hi **there**",
  });
  for (const who of [jinsu, anna]) {
    const post = await latest(who, pair.id);
    assert.equal(post.id, reply.id);
    assert.equal(post.preview, "Hi there");
  }
  assert.equal((await latest(jinsu, pair.id)).mine, false);
  assert.equal((await updates(mark)).length, 2);

  // DM-24·DM-26: a Private post changes nothing and sends no update.
  mark = await sequence();
  const draft = await jinsu.run("thread.create", {
    channelId: pair.id,
    body: "Private plan",
    visibility: "private",
  });
  await jinsu.run("thread.update", { threadId: draft.id, body: "Edited plan" });
  assert.equal((await latest(jinsu, pair.id)).id, reply.id);
  assert.equal((await latest(anna, pair.id)).id, reply.id);
  assert.deepEqual(await updates(mark), []);

  // Publishing counts it at the publishing time.
  mark = await sequence();
  await jinsu.run("thread.publish", { threadId: draft.id });
  const published = await latest(anna, pair.id);
  assert.equal(published.id, draft.id);
  assert.equal(published.preview, "Edited plan");
  assert.ok(Date.parse(published.postedAt) >= Date.parse(reply.createdAt));
  assert.equal((await updates(mark)).length, 2);

  // An edit keeps the time and changes the preview.
  mark = await sequence();
  await jinsu.run("thread.update", { threadId: draft.id, body: "Final plan" });
  const edited = await latest(anna, pair.id);
  assert.equal(edited.preview, "Final plan");
  assert.equal(edited.postedAt, published.postedAt);
  assert.deepEqual(
    (await updates(mark)).map((u) => u.preview),
    ["Final plan", "Final plan"],
  );

  // Deleting the latest post goes back to the one before it.
  mark = await sequence();
  await jinsu.run("thread.delete", { threadId: draft.id });
  assert.equal((await latest(anna, pair.id)).id, reply.id);
  assert.deepEqual(
    (await updates(mark)).map((u) => u.id),
    [reply.id, reply.id],
  );

  // DM-25: mentions, line breaks, Image, file names and the 200-character cut.
  await jinsu.run("thread.create", {
    channelId: pair.id,
    body: `[@Anna](member://${anna.id}) look\n\nat this`,
  });
  assert.equal((await latest(anna, pair.id)).preview, "@Anna look at this");
  await jinsu.run("thread.create", {
    channelId: pair.id,
    body: "![](https://example.test/a.png)",
  });
  assert.equal((await latest(anna, pair.id)).preview, "Image");
  const fileId = randomUUID();
  await db.insert(attachments).values({
    id: fileId,
    workspaceId: workspace.id,
    uploaderId: jinsu.id,
    name: "plan.pdf",
    size: 3,
    received: 3,
    ready: true,
  });
  await jinsu.run("thread.create", {
    channelId: pair.id,
    body: `[plan.pdf](attachment://${fileId})`,
  });
  assert.equal((await latest(anna, pair.id)).preview, "plan.pdf");
  await jinsu.run("thread.create", {
    channelId: pair.id,
    body: "a".repeat(250),
  });
  assert.equal((await latest(anna, pair.id)).preview, "a".repeat(200));

  // 01 T-10·D-45: a conversation link the viewer can't see is relabeled.
  const secret = await jinsu.run("dm.open", { memberId: james.id });
  const secretPost = await jinsu.run("thread.create", {
    channelId: secret.id,
    body: "Between us",
  });
  await jinsu.run("thread.create", {
    channelId: pair.id,
    body:
      "See [the James talk](thread://" +
      secretPost.id +
      ") and [gone](thread://" +
      randomUUID() +
      ")",
  });
  assert.equal(
    (await latest(anna, pair.id)).preview,
    "See Private conversation and Private conversation",
  );
  assert.equal(
    (await latest(jinsu, pair.id)).preview,
    "See the James talk and Private conversation",
  );
  // CommonMark first-definition precedence, leading definitions,
  // shortcut/collapsed reference links, and visible labels starting with `# `.
  const visiblePost = await jinsu.run("thread.create", {
    channelId: pair.id,
    body: "Visible pair post",
  });
  await jinsu.run("thread.create", {
    channelId: pair.id,
    body: [
      `[dup]: thread://${secretPost.id}`,
      `[dup]: thread://${visiblePost.id}`,
      "",
      "Check [Dup secret][dup], [Short secret], and [Collapsed secret][]",
      "",
      `[Short secret]: thread://${secretPost.id}`,
      `[Short secret]: thread://${visiblePost.id}`,
      `[Collapsed secret]: thread://${secretPost.id}`,
    ].join("\n"),
  });
  assert.equal(
    (await latest(anna, pair.id)).preview,
    "Check Private conversation, Private conversation, and Private conversation",
  );
  assert.equal(
    (await latest(jinsu, pair.id)).preview,
    "Check Dup secret, Short secret, and Collapsed secret",
  );
  await jinsu.run("thread.create", {
    channelId: pair.id,
    body: `[# Release notes](thread://${visiblePost.id})`,
  });
  assert.equal((await latest(anna, pair.id)).preview, "# Release notes");

  // DM-24: a local Agent's public post counts and is not the viewer's. The
  // answer row is written the way agent runs store it.
  const byAgent = await jinsu.run("thread.create", {
    channelId: pair.id,
    body: "Agent summary",
  });
  await db
    .update(threads)
    .set({ authorAgent: "codex" })
    .where(eq(threads.id, byAgent.id));
  const agentPost = await latest(jinsu, pair.id);
  assert.equal(agentPost.id, byAgent.id);
  assert.equal(agentPost.authorAgent, "codex");
  assert.equal(agentPost.mine, false);
  assert.equal(
    (await jinsu.agent("dm.list")).find((c) => c.id === pair.id).latestPost.id,
    byAgent.id,
  );

  // Self chat shows my latest public post as mine.
  const self = await jinsu.run("dm.open", { memberId: jinsu.id });
  await jinsu.run("thread.create", {
    channelId: self.id,
    body: "Note to self",
  });
  const note = await latest(jinsu, self.id);
  assert.equal(note.mine, true);
  assert.equal(note.preview, "Note to self");

  // DM-13·DM-24: a share without words shows the original only to its readers.
  mark = await sequence();
  const card = await jinsu.run("thread.share", {
    threadId: secretPost.id,
    memberId: anna.id,
  });
  assert.equal((await latest(anna, pair.id)).id, card.id);
  assert.equal((await latest(anna, pair.id)).preview, "Shared a thread");
  assert.equal((await latest(jinsu, pair.id)).preview, "Between us");
  // Only the destination DM changes. The share count on the original changes
  // nothing its own DM shows.
  assert.deepEqual(
    (await updates(mark)).map((u) => [u.to, u.channelId]).sort(),
    [
      [anna.id, pair.id],
      [jinsu.id, pair.id],
    ].sort(),
  );
  // Editing the original updates the card for its readers.
  mark = await sequence();
  await jinsu.run("thread.update", {
    threadId: secretPost.id,
    body: "Between us two",
  });
  assert.equal((await latest(jinsu, pair.id)).preview, "Between us two");
  assert.ok(
    (await updates(mark)).some(
      (u) =>
        u.to === jinsu.id &&
        u.channelId === pair.id &&
        u.preview === "Between us two",
    ),
  );
  assert.ok(
    !(await updates(mark)).some(
      (u) => u.to === anna.id && u.channelId === pair.id,
    ),
  );
  // A share of that share shows the first original with words.
  await jinsu.run("thread.share", { threadId: card.id, channelId: self.id });
  assert.equal((await latest(jinsu, self.id)).preview, "Between us two");
  // Deleting the original turns both cards into `Shared a thread`.
  mark = await sequence();
  await jinsu.run("thread.delete", { threadId: secretPost.id });
  assert.equal((await latest(jinsu, pair.id)).preview, "Shared a thread");
  assert.equal((await latest(jinsu, self.id)).preview, "Shared a thread");
  const afterDelete = await updates(mark);
  for (const channelId of [pair.id, self.id])
    assert.ok(
      afterDelete.some(
        (u) =>
          u.to === jinsu.id &&
          u.channelId === channelId &&
          u.preview === "Shared a thread",
      ),
    );

  // Group DM: activity lines don't count, and a member added with only new
  // messages sees their own latest post.
  const room = await jinsu.run("dm.createGroup", {
    memberIds: [anna.id, james.id],
  });
  assert.equal(await latest(jinsu, room.id), null);
  const before = await anna.run("thread.create", {
    channelId: room.id,
    body: "Before James left",
  });
  // Leaving and joining add activity lines only, so no row changes.
  mark = await sequence();
  await james.run("channel.leave", { channelId: room.id });
  await anna.run("channel.addMembers", {
    channelId: room.id,
    memberIds: [james.id],
    share_history: false,
  });
  assert.deepEqual(await updates(mark), []);
  assert.equal((await latest(anna, room.id)).id, before.id);
  assert.equal((await latest(james, room.id)).id, before.id);
  const after = await jinsu.run("thread.create", {
    channelId: room.id,
    body: "Welcome back",
  });
  assert.equal((await latest(james, room.id)).id, after.id);
  mark = await sequence();
  await jinsu.run("thread.delete", { threadId: after.id });
  assert.equal((await latest(james, room.id)).id, before.id);
  assert.equal((await latest(anna, room.id)).id, before.id);
  assert.deepEqual(
    (await updates(mark)).map((u) => [u.to, u.id]).sort(),
    [
      [anna.id, before.id],
      [james.id, before.id],
      [jinsu.id, before.id],
    ].sort(),
  );

  // DM-09: self chat first, then the latest post time; a DM without posts
  // uses its creation time, and a Private post doesn't move a row.
  const quiet = await anna.run("dm.open", { memberId: james.id });
  const order = async () => {
    const rows = await anna.run("dm.list");
    assert.equal(rows[0].type, "self");
    return rows.slice(1).map((c) => c.id);
  };
  assert.deepEqual(await order(), [quiet.id, room.id, pair.id]);
  await anna.run("thread.create", {
    channelId: pair.id,
    body: "Private note",
    visibility: "private",
  });
  assert.deepEqual(await order(), [quiet.id, room.id, pair.id]);
  await jinsu.run("thread.create", { channelId: pair.id, body: "Back on top" });
  assert.deepEqual(await order(), [pair.id, quiet.id, room.id]);
});
