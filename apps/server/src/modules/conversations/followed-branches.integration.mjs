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
  const registry = makeRegistry();
  const root = (i) => `root-${String(i).padStart(31, "0")}`;
  const run = async (ctx, name, input = {}) => {
    // Both commands also read other parts of the inbox. Measure only the
    // branch SELECT, using its actual parameters and the same transaction.
    const session = ctx.db.session;
    const previous = session.logger;
    const statements = [];
    session.logger = {
      logQuery(query, params) {
        if (query.includes('"thread_follows"') && query.includes('"threads"'))
          statements.push({ query, params });
      },
    };
    try {
      const result = await registry.commands.get(name).run(input, ctx);
      assert.equal(statements.length, 1);
      const [{ query, params }] = statements;
      assert.match(query, /^select /i);
      const [row] = await session.client.unsafe(
        `explain (analyze, buffers, timing off, format json) ${query}`,
        params,
      );
      const plan = row["QUERY PLAN"][0].Plan;
      const blocks = plan["Shared Hit Blocks"] + plan["Shared Read Blocks"];
      // Allow multiple passes and indexed lookups without depending on a
      // particular join strategy, cache warmth or elapsed time.
      assert.ok(
        blocks > 0 && blocks < 64 * size,
        `${name} accessed ${blocks} blocks`,
      );
      t.diagnostic(
        `${name} (${input.filter ?? "counts"}) accessed ${blocks} blocks`,
      );
      return result;
    } finally {
      session.logger = previous;
    }
  };
  const check = async (ctx) => {
    assert.equal((await run(ctx, "unread.getSummary")).threads, size);
    for (const filter of ["all", "unread"]) {
      const limit = filter === "all" ? 7 : 20;
      assert.deepEqual(
        ids(await run(ctx, "thread.listFollowed", { filter, limit })),
        Array.from({ length: limit }, (_, i) => root(i + 1)),
      );
    }
  };
  // Seed both authors' automatic follows. Keep the burst uncommitted until
  // both commands finish so auto-analyze cannot see this batch mid-check.
  await f.as(f.owner, async (ctx) => {
    await ctx.db.execute(sql`
      insert into ${threads} (id, root_id, channel_id, author_id, is_private, body, path)
      select 'root-' || lpad(i::text, 31, '0'), 'root-' || lpad(i::text, 31, '0'),
        ${channel}, ${f.owner.id}, false, 'Independent topic ' || i, '{}'
      from generate_series(1, ${size}::int) i
    `);
    await ctx.db.execute(sql`
      insert into ${threads} (id, root_id, channel_id, author_id, is_private, body, parent_thread_id, path)
      select gen_random_uuid()::text, id, channel_id, ${f.member.id}, false, 'Response to topic ' || id, id, array[id]
      from ${threads}
    `);
    await ctx.db.execute(sql`
      insert into ${threadFollows} (user_id, thread_id, following)
      select ${f.owner.id}, id, true from ${threads}
      where parent_thread_id is null
      union all
      select ${f.member.id}, id, true from ${threads}
    `);
    await ctx.db.execute(sql`
      insert into ${notifications} (id, user_id, thread_id, type)
      select gen_random_uuid()::text, ${f.owner.id}, id, 'reply' from ${threads}
      where parent_thread_id is not null
    `);
    await check(ctx);
  });
  await db.execute(
    sql`analyze ${threads}, ${threadFollows}, ${notifications}, ${channelMembers}`,
  );
  await f.as(f.owner, check);

  // Burst under an existing follow, before refreshing statistics. The reader
  // automatically follows each authored post but still has one badge per root.
  await db.execute(sql`
    with replies as (
      insert into ${threads} (id, root_id, channel_id, author_id, is_private, body, parent_thread_id, path)
      select 'own-' || i, ${root(1)}, ${channel}, ${f.owner.id}, false, 'Mine', ${root(1)}, array[${root(1)}::text]
      from generate_series(1, ${size}::int) i returning id
    )
    insert into ${threadFollows} (user_id, thread_id, following)
    select ${f.owner.id}, id, true from replies
  `);
  await f.as(f.owner, check);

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
  const memberPage = await f.call(feed, { filter: "unread" });
  assert.ok(ids(memberPage).includes(generated.answerId));
  assert.ok(!ids(await read(feed)).includes(generated.answerId));
  assert.deepEqual(ids(await read(feed, { filter: "unread" })), [live.id]);
  assert.equal(
    (await f.call("unread.getSummary", {})).threads,
    memberPage.length,
  );
  const summary = await read("unread.getSummary");
  assert.equal(summary.threads, 1);
  assert.ok(summary.unreadThreadIds.includes(live.id));
  assert.ok(!summary.unreadThreadIds.includes(generated.answerId));
  const [binding] = await f.db
    .select()
    .from(contextBindings)
    .where(eq(contextBindings.runId, run.binding.runId));
  const tracked = new Set(binding.toolVersions.map(([id]) => id));
  assert.ok(tracked.has(live.id));
  assert.ok(!tracked.has(generated.answerId));
});
