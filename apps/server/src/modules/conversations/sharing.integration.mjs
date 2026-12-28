import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openDatabase } from "@work-system/db/connection";
import { members, user, workspaces } from "@work-system/db/schema/account";
import {
  channels,
  notifications,
  threads,
} from "@work-system/db/schema/conversations";
import {
  projectMembers,
  projects,
  repositoryGrants,
} from "@work-system/db/schema/projects";
import { and, eq } from "drizzle-orm";
import { makeRegistry } from "../../commands.js";
import { context } from "../../context.js";

test("sharing keeps the destination discussion independent of current source project and DM access", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "ws-sharing-"));
  const connection = await openDatabase(directory);
  t.after(async () => {
    await connection.close();
    await rm(directory, { force: true, recursive: true });
  });
  const db = connection.db;
  const [ws] = await db
    .insert(workspaces)
    .values({ name: "Sharing fixture" })
    .returning();
  const registry = makeRegistry();
  async function member(name) {
    const actor = {
      memberId: randomUUID(),
      workspaceId: ws.id,
      role: "member",
    };
    await db
      .insert(user)
      .values({ id: actor.memberId, name, email: `${name}@example.test` });
    await db
      .insert(members)
      .values({ id: actor.memberId, workspaceId: ws.id, role: actor.role });
    return actor;
  }
  const sender = await member("Sender"),
    author = await member("OriginalAuthor"),
    reader = await member("Reader");
  const run = (actor, name, input) =>
    db.transaction((tx) =>
      registry.commands.get(name).run(input, context(tx, actor)),
    );
  await run(sender, "rdb.join", { rdbId: ws.id });
  const room = await run(sender, "channel.create", { name: "Discussion" });
  await run(reader, "channel.join", { channelId: room.id });
  const projectId = randomUUID();
  await db.insert(projects).values({
    id: projectId,
    workspaceId: ws.id,
    name: "Restricted project",
    identifier: "RESTRICTED",
    repository: "fixture/private",
    repositoryId: randomUUID(),
    defaultBranch: "main",
    visibility: "private",
  });
  await db.insert(projectMembers).values(
    [sender, author].map((a) => ({
      projectId,
      userId: a.memberId,
      role: "member",
    })),
  );
  await db.insert(repositoryGrants).values(
    [sender, author].map((a) => ({
      projectId,
      memberId: a.memberId,
      login: a.memberId,
      state: "granted",
    })),
  );
  const publicPost = await run(sender, "thread.create", {
    channelId: room.id,
    body: "Shared discussion",
  });
  for (const type of ["file", "data"]) {
    const channel = await run(sender, "channel.create", {
      name: `Excluded ${type}`,
      projectId,
    });
    await run(sender, "thread.create", {
      channelId: channel.id,
      body: "Existing discussion",
    });
    await db.update(channels).set({ type }).where(eq(channels.id, channel.id));
    const targets = await run(sender, "thread.shareTargets", {
      threadId: publicPost.id,
    });
    assert(!targets.channels.some((item) => item.id === channel.id));
    await assert.rejects(
      run(sender, "thread.share", {
        threadId: publicPost.id,
        channelId: channel.id,
      }),
      (e) => e.code === "invalid_input",
    );
  }
  const restricted = await run(author, "channel.create", {
    name: "Restricted channel",
    projectId,
  });
  const dm = await run(author, "dm.open", { memberId: sender.memberId });
  for (const origin of [restricted, dm]) {
    const original = await run(author, "thread.create", {
      channelId: origin.id,
      body: `source-secret-${randomUUID()}`,
    });
    const targets = await run(sender, "thread.shareTargets", {
      threadId: original.id,
    });
    assert.equal(targets.rdbs[0].has_viewers_without_access, true);
    assert(targets.channels.some((c) => c.id === room.id));
    assert(targets.people.some((p) => p.id === reader.memberId));
    const shared = await run(sender, "thread.share", {
      threadId: original.id,
      channelId: room.id,
      body: "Shared for discussion",
    });
    assert.equal(shared.source.id, original.id);
    const read = await run(reader, "thread.get", { threadId: shared.id });
    assert.equal(read.thread.shared, true);
    assert.equal(read.thread.source, null);
    const reply = await run(reader, "thread.create", {
      parentThreadId: shared.id,
      body: "Reply in target",
    });
    assert.equal(reply.channelId, room.id);
    const surfaces = [
      read,
      await run(reader, "thread.listInChannel", { channelId: room.id }),
      await run(reader, "thread.listReplies", { threadId: shared.id }),
      await run(reader, "notification.list", {}),
      await run(reader, "search.threads", { query: "Shared for discussion" }),
    ];
    for (const secret of [
      original.id,
      original.body,
      origin.id,
      "OriginalAuthor",
      author.memberId,
      "Restricted channel",
      "Restricted project",
    ])
      assert(!JSON.stringify(surfaces).includes(secret));
    if (origin.id === restricted.id) {
      const id = randomUUID();
      const body = `[copy](attachment://${id})`;
      await run(author, "attachment.upload", {
        id,
        name: "restricted.txt",
        data: "YQ==",
        size: 1,
        offset: 0,
      });
      const file = await run(author, "thread.create", {
        channelId: origin.id,
        body,
      });
      const copy = await run(sender, "thread.create", {
        channelId: room.id,
        body,
      });
      const state = async (who) =>
        (await run(who, "thread.get", { threadId: copy.id })).thread
          .attachmentStates;
      assert.deepEqual(await state(sender), [{ id, status: "ready" }]);
      assert.deepEqual(await state(reader), [{ id, status: "unavailable" }]);
      await run(author, "thread.update", {
        threadId: file.id,
        body: "Removed",
      });
      assert.deepEqual(await state(sender), [{ id, status: "deleted" }]);
      assert.deepEqual(await state(reader), [{ id, status: "unavailable" }]);
      await db
        .delete(projectMembers)
        .where(
          and(
            eq(projectMembers.projectId, projectId),
            eq(projectMembers.userId, sender.memberId),
          ),
        );
      assert.deepEqual(await state(sender), [{ id, status: "unavailable" }]);
      assert.deepEqual(await state(author), [{ id, status: "deleted" }]);
      assert.equal(
        (await run(sender, "thread.get", { threadId: shared.id })).thread
          .source,
        null,
      );
    }
  }
  const privatePost = await run(sender, "thread.create", {
    channelId: room.id,
    body: "Private draft",
    visibility: "private",
  });
  assert.deepEqual(
    await run(sender, "thread.shareTargets", { threadId: privatePost.id }),
    { channels: [], people: [], rdbs: [] },
  );
  await assert.rejects(
    run(sender, "thread.share", {
      threadId: privatePost.id,
      memberId: reader.memberId,
    }),
    (e) => e.code === "invalid_input",
  );
  await run(sender, "thread.publish", { threadId: privatePost.id });
  const published = await run(sender, "thread.share", {
    threadId: privatePost.id,
    memberId: reader.memberId,
  });
  assert.equal(
    (await run(reader, "thread.get", { threadId: published.id })).thread.source
      .id,
    privatePost.id,
  );
  const privateReply = await run(reader, "thread.create", {
    parentThreadId: published.id,
    body: "Private reply to the share",
    visibility: "private",
  });
  const shareRef = { threadId: published.id };
  const readerView = (await run(reader, "thread.get", shareRef)).thread;
  const senderView = (await run(sender, "thread.get", shareRef)).thread;
  assert.equal(readerView.replyCount, 1);
  assert.deepEqual(readerView.replyAuthorIds, [reader.memberId]);
  assert.equal(senderView.replyCount, 0);
  assert.deepEqual(senderView.replyAuthorIds, []);
  const phoneShares = () =>
    run(reader, "thread.listShares", {
      threadId: privatePost.id,
      excludePrivateThreads: true,
    });
  const [onPhone] = await phoneShares();
  assert.equal(onPhone.id, published.id);
  assert.equal(onPhone.source.id, privatePost.id);
  assert.equal(onPhone.replyCount, 0);
  assert.deepEqual(onPhone.replyAuthorIds, []);
  await run(reader, "thread.publish", { threadId: privateReply.id });
  assert.equal((await phoneShares())[0].replyCount, 1);
  const publicView = (await run(sender, "thread.get", shareRef)).thread;
  assert.equal(publicView.replyCount, 1);
  assert.deepEqual(publicView.replyAuthorIds, [reader.memberId]);
  await db
    .insert(projectMembers)
    .values({ projectId, userId: sender.memberId, role: "member" });
  const file = { projectId, path: "docs/plan.md" };
  const toFile = await run(sender, "thread.share", {
    threadId: publicPost.id,
    file,
    body: "Context for this file",
  });
  assert(toFile.channelId.startsWith("fc-"));
  assert.equal(toFile.source.id, publicPost.id);
  assert.equal(toFile.parentThreadId, null);
  const again = await run(author, "thread.share", {
    threadId: publicPost.id,
    file,
  });
  assert.equal(again.channelId, toFile.channelId);
  const fileFeed = await run(author, "thread.listInChannel", {
    channelId: toFile.channelId,
  });
  assert.deepEqual(
    fileFeed.threads.map((row) => row.id).sort(),
    [again.id, toFile.id].sort(),
  );
  await assert.rejects(
    run(reader, "thread.share", { threadId: publicPost.id, file }),
    (e) => e.code === "not_found",
  );
  await assert.rejects(
    run(sender, "thread.share", {
      threadId: publicPost.id,
      file,
      channelId: room.id,
    }),
    (e) => e.code === "invalid_input",
  );
  // V-12: resending the same shareId returns the first share and creates
  // the DM, the share and its notification once.
  const newcomer = await member("Newcomer");
  await run(newcomer, "channel.join", { channelId: room.id });
  const topic = await run(newcomer, "thread.create", {
    channelId: room.id,
    body: "Newcomer topic",
  });
  const shareId = randomUUID();
  const resend = () =>
    run(sender, "thread.share", {
      threadId: topic.id,
      shareId,
      memberId: newcomer.memberId,
      body: "Look at this",
    });
  const directCount = async () =>
    (await db.select().from(channels).where(eq(channels.type, "dm"))).length;
  const first = await resend();
  const directsAfterFirst = await directCount();
  const second = await resend();
  assert.equal(first.id, shareId);
  assert.deepEqual(second, first);
  assert.equal(await directCount(), directsAfterFirst);
  assert.equal(
    (await run(sender, "thread.listShares", { threadId: topic.id })).length,
    1,
  );
  assert.equal(
    (
      await db
        .select()
        .from(notifications)
        .where(eq(notifications.userId, newcomer.memberId))
    ).filter((row) => row.threadId === shareId && row.type === "share").length,
    1,
  );
  await assert.rejects(
    run(sender, "thread.share", {
      threadId: publicPost.id,
      shareId,
      memberId: newcomer.memberId,
      body: "Look at this",
    }),
    (e) => e.code === "conflict",
  );

  await t.test("scoped shares check both branches", async () => {
    const draft = await run(sender, "thread.create", {
      channelId: room.id,
      body: "Unpublished branch",
      visibility: "private",
    });
    // Model a stored share whose own flag is public under a private ancestor.
    // The share command normally prevents creating this combination.
    const nested = randomUUID();
    const wrapper = randomUUID();
    const post = {
      channelId: room.id,
      authorId: sender.memberId,
      isPrivate: false,
      publishedAt: new Date().toISOString(),
    };
    await db.insert(threads).values([
      {
        ...post,
        id: nested,
        parentThreadId: draft.id,
        rootId: draft.id,
        path: [draft.id],
        body: "Inside the private branch",
        sourceThreadId: topic.id,
      },
      {
        ...post,
        id: wrapper,
        rootId: wrapper,
        path: [],
        body: "Visible discussion",
        sourceThreadId: nested,
      },
    ]);
    const scoped = { excludePrivateThreads: true };
    const get = async (threadId, filter = {}) =>
      (await run(sender, "thread.get", { threadId, ...filter })).thread;
    const shares = (filter = {}) =>
      run(sender, "thread.listShares", { threadId: topic.id, ...filter });
    assert.equal((await get(wrapper)).source.id, nested);
    assert.equal((await get(topic.id)).shareCount, 2);
    assert.equal((await shares()).length, 2);
    const card = await get(wrapper, scoped);
    assert.equal(card.shared, true);
    assert.equal(card.source, null);
    assert.equal(card.sourceDeleted, false);
    assert.equal((await get(topic.id, scoped)).shareCount, 1);
    const visible = await shares(scoped);
    assert.equal(visible.length, 1);
    assert.equal(visible[0].id, shareId);
  });
});
