import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { contextBindings } from "@work-system/db/schema/agent-context-access";
import { builtinRdbSettings } from "@work-system/db/schema/builtin-rdb";
import {
  channelMembers,
  channels,
  notifications,
  threadFollows,
  threads,
} from "@work-system/db/schema/conversations";
import { projectMembers, projects } from "@work-system/db/schema/projects";
import { and, eq, sql } from "drizzle-orm";
import { makeRegistry } from "../../commands.ts";
import { bind, fixture } from "../agent-runs/context-access.fixture.mjs";

const ids = (rows) => rows.map((row) => row.id);

test("followed branches use visible activity, live grants and counted notices on the post or its replies", async (t) => {
  const f = await fixture(t);
  const { db, call } = f;
  const userId = f.owner.id;
  const workspaceId = await f.as(f.owner, (ctx) => ctx.actor.workspaceId);
  const projectId = randomUUID();
  const channelId = await f.channel("Reviews");
  const dm = await f.channel("Discussion", "group_dm");
  const outside = randomUUID();
  await db.insert(projects).values({
    id: projectId,
    workspaceId,
    identifier: "PR",
    name: "Reviews",
    repository: "fixture/reviews",
    repositoryId: projectId,
    defaultBranch: "main",
    visibility: "private",
  });
  await db.insert(projectMembers).values({ projectId, userId, role: "member" });
  await db
    .update(channels)
    .set({ projectId, type: "project" })
    .where(eq(channels.id, channelId));
  await db.insert(channels).values({
    id: outside,
    workspaceId: randomUUID(),
    name: "Other workspace",
    creatorId: userId,
    type: "workspace",
  });

  const at = (day) => new Date(Date.UTC(2026, 0, day)).toISOString();
  const post = (id, path = [], extra = {}) => ({
    id,
    path,
    rootId: path[0] ?? id,
    parentThreadId: path.at(-1),
    channelId,
    authorId: f.member.id,
    body: id,
    isPrivate: false,
    createdAt: at(1),
    ...extra,
  });
  await db.insert(threads).values([
    post("a", [], { publishedAt: at(5) }),
    post("branch", ["a"]),
    post("nested", ["a", "branch"], { createdAt: at(2) }),
    post("b"),
    post("visible", ["b"], { createdAt: at(5) }),
    post("hidden", ["b"], { isPrivate: true, createdAt: at(9) }),
    // An otherwise public row must still be hidden by its private ancestor.
    post("below", ["b", "hidden"], { createdAt: at(10) }),
    post("deleted", ["b"], { createdAt: at(8), deletedAt: at(11) }),
    post("review"),
    post("comment", ["review"], {
      dataReviewRdbId: workspaceId,
      createdAt: at(6),
    }),
    post("leaf"),
    post("chat", [], { channelId: dm }),
    post("reply", ["chat"], { channelId: dm }),
    post("other", [], { channelId: outside }),
    post("elsewhere", ["other"], { channelId: outside }),
  ]);
  await db
    .insert(threadFollows)
    .values(
      ["a", "branch", "b", "review", "leaf", "chat", "other"].map(
        (threadId) => ({ threadId, userId, following: true }),
      ),
    );
  const notice = (threadId, extra = {}) => ({
    id: randomUUID(),
    threadId,
    userId,
    type: "mention",
    ...extra,
  });
  await db
    .insert(notifications)
    .values([
      notice("a"),
      notice("a"),
      notice("nested", { read: true }),
      notice("hidden"),
      notice("below"),
      notice("deleted"),
      notice("visible", { type: "reaction" }),
      notice("visible", { type: "share" }),
      notice("b", { eventData: { dataTargets: [{ rdbId: workspaceId }] } }),
      notice("comment"),
      notice("leaf"),
      notice("reply"),
      notice("elsewhere"),
    ]);
  const list = async (filter, page) =>
    ids(await call("thread.listFollowed", { filter, ...page }));
  async function check(all, unread = all) {
    assert.deepEqual(await list("all"), all);
    assert.deepEqual(await list("unread"), unread);
    assert.equal((await call("unread.getSummary", {})).threads, unread.length);
  }
  await check(["review", "a", "b", "chat"]);
  assert.deepEqual(await list("unread", { offset: 1, limit: 2 }), ["a", "b"]);
  await db.insert(builtinRdbSettings).values({ workspaceId, private: true });
  await check(["a", "b", "chat"], ["a", "chat"]);
  await call("thread.unfollow", { threadId: "a" });
  await check(["b", "branch", "chat"], ["chat"]);
  await db
    .update(notifications)
    .set({ read: false })
    .where(eq(notifications.threadId, "nested"));
  await check(["b", "branch", "chat"], ["branch", "chat"]);
  await db
    .delete(projectMembers)
    .where(eq(projectMembers.projectId, projectId));
  await check(["chat"]);
  await db
    .delete(channelMembers)
    .where(
      and(eq(channelMembers.channelId, dm), eq(channelMembers.userId, userId)),
    );
  await check([]);
});

test("large followed feeds avoid a full scan per branch", async (t) => {
  const f = await fixture(t);
  const { db } = f;
  const channel = await f.channel("History");
  const size = 1024;
  await db.execute(sql`
    insert into ${threads} (id, root_id, channel_id, author_id, is_private, body, path)
    select 'root-' || i, 'root-' || i, ${channel}, ${f.member.id}, false, 'Topic', '{}'
    from generate_series(1, ${size}::int) i
  `);
  await db.execute(sql`
    insert into ${threads} (id, root_id, channel_id, author_id, is_private, body, parent_thread_id, path)
    select 'reply-' || id, id, channel_id, author_id, false, 'Reply', id, array[id]
    from ${threads}
  `);
  await db.execute(sql`
    insert into ${threadFollows} (user_id, thread_id, following)
    select ${f.owner.id}, id, true from ${threads}
    where parent_thread_id is null
  `);
  await db.execute(sql`
    insert into ${notifications} (id, user_id, thread_id, type)
    select 'note-' || id, ${f.owner.id}, id, 'reply' from ${threads}
    where parent_thread_id is not null
  `);
  await db.execute(
    sql`analyze ${threads}, ${threadFollows}, ${notifications}, ${channelMembers}`,
  );
  const registry = makeRegistry();
  const run = (name, input = {}) =>
    f.as(f.owner, async (ctx) => {
      // Measure the delta on the same connection. A backend can also have
      // pending table statistics from earlier setup and command transactions.
      const visits = async () => {
        const [row] = await ctx.db.execute(sql`
          select sum(seq_tup_read + idx_tup_fetch)::int as total
          from pg_stat_xact_user_tables
          where schemaname = 'work_system_internal'
            and relname in ('threads', 'conversation_notifications', 'thread_follows')
        `);
        return row.total;
      };
      const before = await visits();
      const result = await registry.commands.get(name).run(input, ctx);
      const visited = (await visits()) - before;
      // Budget several passes and indexed lookups, never one pass per follow.
      assert.ok(
        visited > 0 && visited < 64 * size,
        `${name} visited ${visited} rows`,
      );
      t.diagnostic(
        `${name} (${input.filter ?? "counts"}) visited ${visited} rows`,
      );
      return result;
    });
  assert.equal((await run("unread.getSummary")).threads, size);
  for (const filter of ["all", "unread"])
    assert.deepEqual(
      ids(await run("thread.listFollowed", { filter, limit: 3 })),
      ["root-1", "root-10", "root-100"],
    );

  // Burst under an existing follow, before refreshing statistics. The reader
  // automatically follows each authored post but still has one badge per root.
  await db.execute(sql`
    with replies as (
      insert into ${threads} (id, root_id, channel_id, author_id, is_private, body, parent_thread_id, path)
      select 'own-' || i, 'root-1', ${channel}, ${f.owner.id}, false, 'Mine', 'root-1', array['root-1']
      from generate_series(1, ${size}::int) i returning id
    )
    insert into ${threadFollows} (user_id, thread_id, following)
    select ${f.owner.id}, id, true from replies
  `);
  assert.equal((await run("unread.getSummary")).threads, size);
  assert.deepEqual(
    ids(await run("thread.listFollowed", { filter: "unread", limit: 1 })),
    ["root-1"],
  );

  // A single deep follow in the same channel should still see the last reply.
  await db.delete(threadFollows);
  await db.delete(notifications);
  const chain = Array.from({ length: 128 }, (_, i) => `level-${i}`);
  await db.insert(threads).values(
    chain.map((id, i) => ({
      id,
      channelId: channel,
      rootId: chain[0],
      parentThreadId: chain[i - 1],
      path: chain.slice(0, i),
      authorId: f.member.id,
      isPrivate: false,
      body: id,
    })),
  );
  await f.call("thread.follow", { threadId: chain[70] });
  await db.insert(notifications).values({
    id: randomUUID(),
    userId: f.owner.id,
    threadId: chain.at(-1),
    type: "reply",
  });
  assert.equal((await f.call("unread.getSummary", {})).threads, 1);
  assert.deepEqual(
    ids(await f.call("thread.listFollowed", { filter: "unread" })),
    [chain[70]],
  );
});

test("a run-bound followed page binds the returned post and excludes answers with stale sources", async (t) => {
  const f = await fixture(t);
  const channelId = await f.channel("Work");
  const source = await f.post(channelId, "Decision");
  const { cursor } = await f.call("context.assemble", {
    channelId,
    threadId: source.id,
  });
  const generated = await bind(f, channelId, source.id);
  await generated.update(1, {
    state: "completed",
    body: "Prior decision",
    contextAccessId: cursor.accessId,
  });
  await f.call("thread.publish", {
    threadId: generated.root,
    scope: "with_replies",
  });
  await f.post(channelId, "Discuss the answer", generated.answerId);
  for (const threadId of [source.id, generated.root])
    await f.call("thread.unfollow", { threadId });
  await f.call("thread.follow", { threadId: generated.answerId });
  await f.call("thread.update", {
    threadId: source.id,
    body: "Revised decision",
  });
  const live = await f.post(channelId, "Current discussion");
  await f.invoke(f.member, "thread.create", {
    channelId,
    parentThreadId: live.id,
    body: "New reply",
  });
  const other = await f.channel("Task");
  const task = await f.post(other, "Read followed discussions");
  const run = await bind(f, other, task.id);
  const { token } = await f.call("auth.delegate", {
    agentId: "reader",
    deviceKey: run.binding.deviceKey,
    run: {
      id: run.binding.runId,
      threadId: run.root,
      answerId: run.answerId,
      tools: [],
    },
  });
  async function read(command, input = {}) {
    const response = await fetch(`${f.origin}/api/commands/${command}`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
      },
      body: JSON.stringify(input),
    });
    assert.equal(response.status, 200);
    return response.json();
  }
  const feed = "thread.listFollowed";
  // Only raw reads apply the additional answer-dependency check. The summary
  // still counts the member's run notice as well as the new reply.
  const memberPage = await f.call(feed, { filter: "unread" });
  assert.ok(ids(memberPage).includes(generated.answerId));
  assert.ok(!ids(await read(feed)).includes(generated.answerId));
  assert.deepEqual(ids(await read(feed, { filter: "unread" })), [live.id]);
  assert.equal((await read("unread.getSummary")).threads, memberPage.length);
  const [binding] = await f.db
    .select()
    .from(contextBindings)
    .where(eq(contextBindings.runId, run.binding.runId));
  const tracked = new Set(binding.toolVersions.map(([id]) => id));
  assert.ok(tracked.has(live.id));
  assert.ok(!tracked.has(generated.answerId));
});
