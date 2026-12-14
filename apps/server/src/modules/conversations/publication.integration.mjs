import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openDatabase } from "@work-system/db/connection";
import { members, user, workspaces } from "@work-system/db/schema/account";
import { threads } from "@work-system/db/schema/conversations";
import { eq } from "drizzle-orm";
import { makeRegistry } from "../../commands.js";
import { context } from "../../context.js";

test("publishing a local branch replaces its private timestamps across lists and search", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "ws-publication-"));
  const connection = await openDatabase(directory);
  t.after(async () => {
    await connection.close();
    await rm(directory, { force: true, recursive: true });
  });
  const db = connection.db;
  const [workspace] = await db
    .insert(workspaces)
    .values({ name: "Publication fixture" })
    .returning();
  const registry = makeRegistry();
  async function session(name) {
    const memberId = randomUUID();
    await db
      .insert(user)
      .values({ id: memberId, name, email: `${name}@example.test` });
    await db
      .insert(members)
      .values({ id: memberId, workspaceId: workspace.id, role: "member" });
    return (command, input) =>
      db.transaction((tx) =>
        registry.commands.get(command).run(
          input,
          context(tx, {
            memberId,
            workspaceId: workspace.id,
            role: "member",
          }),
        ),
      );
  }

  const author = await session("Author");
  const reader = await session("Reader");
  const { id: channelId } = await author("channel.create", {
    name: "Release notes",
  });
  await reader("channel.join", { channelId });
  const rootId = randomUUID();
  const sync = {
    channelId,
    id: rootId,
    kind: "thread",
    body: "Publication fixture draft",
    revision: 1,
  };
  await author("thread.syncPrivate", sync);
  const saved = { ...sync, body: "Publication fixture final", revision: 2 };
  await author("thread.syncPrivate", saved);
  assert.equal(
    (await author("thread.get", { threadId: rootId })).thread.editedAt,
    null,
  );

  const first = await author("thread.create", {
    parentThreadId: rootId,
    body: "Publication fixture first reply",
    visibility: "private",
  });
  const second = await author("thread.create", {
    parentThreadId: rootId,
    body: "Publication fixture second reply",
    visibility: "private",
  });
  const oldPost = await author("thread.create", {
    channelId,
    body: "Already published",
  });
  const yesterday = Date.now() - 86_400_000;
  const legacyEdit = new Date(yesterday + 3_000).toISOString();
  for (const [offset, id] of [rootId, first.id, second.id].entries()) {
    await db
      .update(threads)
      .set({
        createdAt: new Date(yesterday + offset * 1_000).toISOString(),
        editedAt: legacyEdit,
      })
      .where(eq(threads.id, id));
  }
  assert.equal(
    (await reader("search.threads", { query: "Publication fixture" })).results
      .length,
    0,
  );

  const root = await author("thread.publish", {
    threadId: rootId,
    scope: "with_replies",
  });
  assert(root.publishedAt);
  assert.equal(root.editedAt, null);
  for (const run of [author, reader]) {
    const newest = await run("thread.listInChannel", { channelId, limit: 1 });
    assert.deepEqual(
      newest.threads.map(({ id }) => id),
      [rootId],
    );
    const earlier = await run("thread.listInChannel", {
      channelId,
      before: newest.nextBefore,
      limit: 1,
    });
    assert.deepEqual(
      earlier.threads.map(({ id }) => id),
      [oldPost.id],
    );
    const page = await run("thread.listReplies", {
      threadId: rootId,
      limit: 1,
    });
    assert.equal(page.threads[0].id, second.id);
    const previous = await run("thread.listReplies", {
      threadId: rootId,
      before: page.nextBefore,
      limit: 1,
    });
    assert.equal(previous.threads[0].id, first.id);
    for (const post of [...previous.threads, ...page.threads]) {
      assert.equal(post.publishedAt, root.publishedAt);
      assert.equal(post.createdAt, root.publishedAt);
      assert.equal(post.editedAt, null);
    }
    const { results } = await run("search.threads", {
      query: "Publication fixture",
      sort: "newest",
    });
    assert.equal(results.length, 3);
    assert(results.every((result) => result.publishedAt === root.publishedAt));
  }

  const sent = await author("thread.listSent", { limit: 2 });
  assert.deepEqual(
    sent.map(({ id }) => id),
    [second.id, first.id],
  );
  const boundary = sent[1];
  await author("thread.create", {
    channelId,
    body: "Posted while reading Sent",
  });
  const olderSent = await author("thread.listSent", {
    limit: 2,
    before: {
      id: boundary.id,
      postedAt: boundary.publishedAt,
    },
  });
  assert.deepEqual(
    olderSent.map(({ id }) => id),
    [rootId, oldPost.id],
  );
  assert.deepEqual(await reader("thread.listSent", {}), []);

  assert.deepEqual(await author("thread.syncPrivate", saved), {
    id: rootId,
    revision: 2,
  });
  const unchanged = await author("thread.update", {
    threadId: rootId,
    body: saved.body,
  });
  assert.equal(unchanged.editedAt, null);
  const edited = await author("thread.update", {
    threadId: rootId,
    body: "Publication fixture updated",
  });
  assert(Date.parse(edited.editedAt) > Date.parse(root.publishedAt));
  await author("thread.syncPrivate", saved);
  await assert.rejects(
    author("thread.syncPrivate", { ...saved, revision: 3 }),
    (error) => error.status === 409,
  );
  const after = (await reader("thread.get", { threadId: rootId })).thread;
  assert.equal(after.body, edited.body);
  assert.equal(after.editedAt, edited.editedAt);
  assert.equal(after.publishedAt, root.publishedAt);

  const writing = await author("thread.create", {
    channelId,
    body: "Agent root fixture",
  });
  await db
    .update(threads)
    .set({ body: "", agentPostKind: "thread" })
    .where(eq(threads.id, writing.id));
  const reply = await reader("thread.create", {
    parentThreadId: writing.id,
    body: "Reply while the Agent is writing",
  });
  const sentReply = async () =>
    (await reader("thread.listSent", {})).find((row) => row.id === reply.id);
  const waiting = await sentReply();
  assert.equal(waiting?.parentFirstLine, "");
  assert.equal(waiting?.parentBodyPending, true);

  await author("thread.update", {
    threadId: writing.id,
    body: "Draft written by the Agent",
  });
  const written = await sentReply();
  assert.equal(written?.parentFirstLine, "Draft written by the Agent");
  assert.equal(written?.parentBodyPending, undefined);
});
