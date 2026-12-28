import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { members, workspaces } from "@work-system/db/schema/account";
import {
  contextAccess,
  contextVersionBlocks,
} from "@work-system/db/schema/agent-context-access";
import {
  channelContexts,
  threadContexts,
} from "@work-system/db/schema/context";
import { channelMembers, channels } from "@work-system/db/schema/conversations";
import { tableChannels } from "@work-system/db/schema/table-comments";
import { and, eq } from "drizzle-orm";
import { loadPosts } from "../context/data.ts";
import { fingerprint } from "../context/memory-sources.ts";
import {
  allowed,
  bind,
  cloud,
  fixture,
  journalRequest,
} from "./context-access.fixture.mjs";
import {
  rememberContextAccess,
  unavailableAnswerIds,
} from "./context-access.ts";

const editSection = (f, id, part, summary) =>
  f.call("context.editThread", {
    threadId: id,
    part,
    ...(summary ? { summary } : { reset: true }),
  });
const editNote = (f, channelId, summary) =>
  f.call("context.editChannel", { channelId, summary });
for (const kind of [
  "preceding",
  "shared note",
  "source-free note",
  "channel link",
  "thread link",
]) {
  test(`Delivery checks reject superseded ${kind} evidence`, async (t) => {
    const f = await fixture(t);
    const channelId = await f.channel("Meeting room");
    const sourceChannel = await f.channel("Studio", "group_dm");
    const source = await f.post(sourceChannel, "Prepare the sign");
    const root = await f.post(channelId, "Send instructions to the printer.");
    let target = await f.post(channelId, "Which color?", root.id);
    const link = kind.endsWith("link");
    if (kind === "shared note")
      target = await f.share(source.id, channelId, "Read the print decision");
    if (kind === "source-free note") target = undefined;
    if (link) {
      const url =
        kind === "channel link"
          ? `channel://${sourceChannel}`
          : `thread://${source.id}`;
      target = await f.post(channelId, `Check [Verified LIME](${url}).`);
    }
    const anchor = { channelId, threadId: target?.id };
    const apply = (value) =>
      kind === "preceding"
        ? editSection(f, target.id, "preceding", value)
        : editNote(
            f,
            kind === "shared note" ? sourceChannel : channelId,
            value,
          );
    if (!link) await apply("Use LIME");
    const first = await f.call("context.assemble", anchor);
    assert.match(first.context, /LIME/);
    const stable = await f.call("context.assemble", {
      ...anchor,
      cursor: first.cursor,
    });
    assert.equal(stable.context, "");
    const wasAllowed = await allowed(f, anchor, stable.cursor);
    const run = target && (await bind(f, channelId, target.id));
    if (link)
      await f.db
        .delete(channelMembers)
        .where(
          and(
            eq(channelMembers.userId, f.owner.id),
            eq(channelMembers.channelId, sourceChannel),
          ),
        );
    else await apply("Use COPPER");
    const stillAllowed = await allowed(f, anchor, stable.cursor);
    const fresh = await f.call("context.assemble", {
      ...anchor,
      cursor: stable.cursor,
    });
    const sameId = fresh.cursor.accessId === stable.cursor.accessId;
    const staleWrite =
      run &&
      (await run
        .update(1, {
          body: "Superseded stale answer",
          state: "completed",
          contextAccessId: stable.cursor.accessId,
        })
        .then(
          () => "accepted",
          (e) => e.code,
        ));
    t.diagnostic(
      JSON.stringify({
        kind,
        wasAllowed,
        stillAllowed,
        sameId,
        staleWrite,
        oldInFresh: fresh.context.includes("LIME"),
        replacement: fresh.context.includes("COPPER"),
      }),
    );
    assert.ok(wasAllowed);
    assert.equal(stillAllowed, false);
    assert.equal(sameId, false);
    assert.doesNotMatch(fresh.context, /LIME/);
    if (!link) assert.match(fresh.context, /COPPER/);
    if (run) assert.equal(staleWrite, "context_changed");
  });
}

test("A standalone note in an empty channel has its own version", async (t) => {
  const f = await fixture(t);
  const channelId = await f.channel("No posts", "group_dm");
  const anchor = { channelId };
  await editNote(f, channelId, "Follow the original grid");
  const { cursor, context, composition } = await f.call(
    "context.assemble",
    anchor,
  );
  assert.match(context, /original grid/);
  assert.deepEqual(composition.threadIds, []);
  const initial = await allowed(f, anchor, cursor);
  const other = await f.channel("Other empty channel", "group_dm");
  await editNote(f, other, "Completely unrelated.");
  const unrelated = await allowed(f, anchor, cursor);
  await editNote(f, channelId, "Choose another layout");
  const corrected = await allowed(f, anchor, cursor);
  const fresh = await f.call("context.assemble", { ...anchor, cursor });
  t.diagnostic(
    JSON.stringify({
      initial,
      unrelated,
      corrected,
      hadId: !!cursor.accessId,
      oldInFresh: fresh.context.includes("original grid"),
    }),
  );
  assert.equal(initial, true);
  assert.equal(unrelated, true);
  assert.equal(corrected, false);
  assert.match(fresh.context, /another layout/);
  assert.notEqual(cursor.accessId, fresh.cursor.accessId);
});

test("Only the selected Earlier affects the published answer and transitive replay", async (t) => {
  const f = await fixture(t);
  const channelId = await f.channel("Order history");
  const root = await f.post(channelId, "Decide the shade");
  const target = await f.post(channelId, "Which one?", root.id);
  const sibling = await f.post(channelId, "Unrelated archive.", root.id);
  const anchor = { channelId, threadId: target.id };
  await editSection(f, target.id, "preceding", "First choose LIME");
  const first = await f.call("context.assemble", anchor);
  assert.match(first.context, /LIME/);
  const parent = await bind(f, channelId, target.id);
  await parent.update(1, {
    body: "Derived LIME instruction",
    state: "completed",
    contextAccessId: first.cursor.accessId,
  });
  await f.call("thread.publish", {
    threadId: parent.root,
    scope: "with_replies",
  });
  const next = await f.call("context.assemble", {
    ...anchor,
    excludeThreadIds: [parent.root],
    replayAnswerIds: [parent.answerId],
  });
  const child = await bind(f, channelId, target.id, parent.root);
  await child.update(1, {
    body: "Indirect paraphrase",
    state: "completed",
    contextAccessId: next.cursor.accessId,
  });
  const ids = [parent.answerId, child.answerId];
  await editSection(f, sibling.id, "preceding", "Unrelated sibling note");
  const siblingAllowed = await allowed(f, anchor, first.cursor);
  const oldCurrent = (await f.denied(ids)).size;
  const publicExcluded = (await f.denied(ids, "public")).size;
  await editSection(f, target.id, "preceding", "Then choose COPPER");
  const stale = (await f.denied(ids)).size;
  const fresh = await f.invoke(f.member, "context.assemble", anchor);
  const later = await f.call("context.assemble", anchor);
  await editSection(f, target.id, "preceding");
  const afterReset = await allowed(f, anchor, later.cursor);
  const leaked = fresh.context.includes("LIME");
  t.diagnostic(
    JSON.stringify({
      siblingAllowed,
      oldCurrent,
      publicExcluded,
      stale,
      leaked,
      afterReset,
      corrected: fresh.context.includes("COPPER"),
    }),
  );
  assert.equal(siblingAllowed, true);
  assert.equal(oldCurrent, 0);
  assert.equal(publicExcluded, 2);
  assert.equal(stale, 2);
  assert.equal(afterReset, false);
  assert.equal(leaked, false);
  assert.match(fresh.context, /COPPER/);
});

test("A Cloud mention with only a manual note cannot post a stale answer", async (t) => {
  const f = await fixture(t);
  const channelId = await f.channel("Public newsroom");
  const post = await f.post(channelId, "Check the printing instructions");
  await editNote(f, channelId, "Use LIME in the header");
  const agent = await cloud(f);
  const request = await agent.ask(channelId, post.id);
  const received = await agent.read(request);
  assert.match(received.context, /LIME/);
  await editNote(f, channelId, "Switch to COPPER");
  const result = await agent.reply(request, "Old LIME instruction").then(
    () => "posted",
    (e) => e.code,
  );
  t.diagnostic(JSON.stringify({ result }));
  assert.equal(result, "context_changed");
});

test("The server checks exact saved section text, legacy revisions and independent editor fields", async (t) => {
  const f = await fixture(t);
  const channelId = await f.channel("Public instructions");
  const post = await f.post(channelId, "Original announcement");
  const anchor = { channelId, threadId: post.id };
  const at = new Date();
  const earlier = {
    kind: "preceding",
    id: post.id,
    at: at.toISOString(),
    text: "Authored prefix",
  };
  const body = {
    kind: "body",
    id: post.id,
    at: "",
    text: "Legacy body reminder",
  };
  const following = {
    kind: "following",
    id: post.id,
    at: at.toISOString(),
    text: "Manual decision",
  };
  await f.db.insert(threadContexts).values({
    threadId: post.id,
    precedingUpdatedAt: at,
    preceding: earlier.text,
    precedingEditedBy: f.owner.id,
    followingUpdatedAt: at,
    followingSummary: following.text,
    followingEditedBy: f.owner.id,
    bodySummary: body.text,
    bodyEditedBy: f.owner.id,
    bodyUpdatedAt: null,
  });
  const save = (entries) =>
    f.as(f.owner, (ctx) =>
      rememberContextAccess(ctx, anchor, [], undefined, [], [], entries),
    );
  for (const invalid of [
    { ...earlier, text: "A different snapshot" },
    { ...following, at: new Date(0).toISOString() },
    { ...body, id: randomUUID() },
    { ...body, at: at.toISOString() },
    { kind: "channel", id: randomUUID() },
    { kind: "note", id: channelId, text: "Missing note", at: at.toISOString() },
  ])
    await assert.rejects(save([invalid]), { code: "context_changed" });
  const deliveries = [];
  for (const dep of [earlier, body, following]) {
    const id = await save([dep]);
    assert.equal(await save([dep, dep]), id);
    const run = await bind(f, channelId, post.id);
    await run.update(1, {
      contextAccessId: id,
      state: "completed",
      body: "Dependent passage",
    });
    deliveries.push(run.answerId);
  }
  const raw = JSON.stringify(await f.db.select().from(contextAccess));
  assert.doesNotMatch(
    raw,
    /Authored prefix|Legacy body reminder|Manual decision/,
  );
  assert.equal((await f.denied(deliveries)).size, 0);
  assert.deepEqual(await f.denied(deliveries, "public"), new Set(deliveries));
  // Even an equal timestamp cannot validate text from a different edit.
  await f.db
    .update(threadContexts)
    .set({ preceding: "New prefix", updatedAt: new Date() })
    .where(eq(threadContexts.threadId, post.id));
  assert.deepEqual(await f.denied(deliveries), new Set([deliveries[0]]));
  await editSection(f, post.id, "following");
  assert.deepEqual(
    await f.denied(deliveries),
    new Set([deliveries[0], deliveries[2]]),
  );
  const [untouched] = await f.db
    .select()
    .from(threadContexts)
    .where(eq(threadContexts.threadId, post.id));
  assert.equal(untouched.bodySummary, body.text);
  assert.equal(untouched.bodyUpdatedAt, null);
  await editSection(f, post.id, "body");
  assert.deepEqual(await f.denied(deliveries), new Set(deliveries));
});

test("Linked channels and source-free notes are batched through blocks with live reader and role checks", async (t) => {
  const f = await fixture(t, "admin");
  const channelId = await f.channel("Print instructions");
  const post = await f.post(channelId, "Get the printing info");
  const anchor = { channelId, threadId: post.id };
  const [{ id: workspaceId }] = await f.db.select().from(workspaces);
  const at = new Date();
  const ids = Array.from({ length: 150 }, () => randomUUID());
  await f.db.insert(channels).values(
    ids.map((id, i) => ({
      id,
      workspaceId,
      type: "group_dm",
      name: `Studio ${i}`,
      creatorId: f.owner.id,
    })),
  );
  await f.db.insert(channelMembers).values(
    ids.flatMap((id) =>
      [f.owner, f.member].map((person) => ({
        channelId: id,
        userId: person.id,
      })),
    ),
  );
  await f.db.insert(channelContexts).values(
    ids.map((id, i) => ({
      channelId: id,
      editedBy: f.owner.id,
      summary: `Method ${i}`,
      updatedAt: at,
      state: "ready",
    })),
  );
  const deps = ids.flatMap((id, i) => [
    { id, kind: "channel" },
    { id, kind: "note", at: at.toISOString(), text: `Method ${i}` },
  ]);
  const saved = await f.as(f.owner, (ctx) =>
    rememberContextAccess(ctx, anchor, [], undefined, [], [], deps),
  );
  const [record] = await f.db
    .select()
    .from(contextAccess)
    .where(eq(contextAccess.id, saved));
  assert.equal(record.versions.count, 300);
  assert.doesNotMatch(
    JSON.stringify(await f.db.select().from(contextVersionBlocks)),
    /Method|Studio/,
  );
  const run = await bind(f, channelId, post.id);
  await run.update(1, {
    contextAccessId: saved,
    state: "completed",
    body: "A protected note",
  });
  await f.call("thread.publish", { threadId: run.root, scope: "with_replies" });
  const check = (user) => f.denied([run.answerId], undefined, user);
  const statements = await f.as(f.member, async (ctx) => {
    let count = 0;
    const logger = ctx.db.session.logger;
    ctx.db.session.logger = {
      logQuery() {
        count++;
      },
    };
    try {
      assert.equal((await unavailableAnswerIds(ctx, [run.answerId])).size, 0);
      return count;
    } finally {
      ctx.db.session.logger = logger;
    }
  });
  t.diagnostic(
    `150 independent linked groups plus 150 notes used ${statements} SQL reads.`,
  );
  assert.ok(statements > 0 && statements < 10);
  await f.db
    .delete(channelMembers)
    .where(
      and(
        eq(channelMembers.channelId, ids[112]),
        eq(channelMembers.userId, f.member.id),
      ),
    );
  assert.equal((await check(f.owner)).size, 0);
  assert.deepEqual(await check(f.member), new Set([run.answerId]));
  await f.db
    .insert(channelMembers)
    .values({ channelId: ids[112], userId: f.member.id });
  assert.equal((await check(f.member)).size, 0);
  await f.db
    .update(channelContexts)
    .set({ summary: "Changed without advancing the clock" })
    .where(eq(channelContexts.channelId, ids[112]));
  assert.equal((await check(f.member)).size, 1);
  assert.equal((await check(f.owner)).size, 1);
});

test("Body and replies have independent versions through edit and reset", async (t) => {
  const f = await fixture(t);
  const channelId = await f.channel("Print desk");
  const root = await f.post(channelId, "Specify trim and margins.");
  const reply = await f.post(channelId, "Use the print template.", root.id);
  const anchor = { channelId, threadId: root.id };
  const [channel] = await f.db
    .select()
    .from(channels)
    .where(eq(channels.id, channelId));
  const posts = await f.as(f.owner, (ctx) =>
    loadPosts(ctx, channel, { rootIds: [root.id], publicOnly: true }),
  );
  const bodyHash = fingerprint(posts.filter((p) => p.id === root.id));
  const followingHash = fingerprint(posts.filter((p) => p.id === reply.id));
  await f.db.insert(threadContexts).values({
    threadId: root.id,
    bodySummary: "Body preview",
    followingSummary: "Reply preview",
    bodyHash,
    followingHash,
    coveredIds: [reply.id],
  });
  await editSection(f, root.id, "body", "Body LIME");
  await editSection(f, root.id, "following", "Reply ORCHID");
  const first = await f.call("context.assemble", anchor);
  assert.match(first.context, /Body LIME/);
  assert.match(first.context, /Reply ORCHID/);
  const latest = (cursor) => f.call("context.assemble", { ...anchor, cursor });
  assert.equal(await allowed(f, anchor, first.cursor), true);
  await editSection(f, root.id, "body", "Body COPPER");
  assert.equal(await allowed(f, anchor, first.cursor), false);
  const second = await latest(first.cursor);
  assert.match(second.context, /Body COPPER/);
  assert.doesNotMatch(second.context, /LIME/);
  assert.equal(await allowed(f, anchor, second.cursor), true);
  await editSection(f, root.id, "following", "Reply STONE");
  assert.equal(await allowed(f, anchor, second.cursor), false);
  const third = await latest(second.cursor);
  assert.match(third.context, /Reply STONE/);
  await editSection(f, root.id, "body");
  assert.equal(await allowed(f, anchor, third.cursor), false);
  const fourth = await latest(third.cursor);
  assert.doesNotMatch(fourth.context, /Body COPPER/);
  assert.match(fourth.context, /Reply STONE/);
  await editSection(f, root.id, "following");
  assert.equal(await allowed(f, anchor, fourth.cursor), false);
  assert.doesNotMatch((await latest(fourth.cursor)).context, /Reply STONE/);
});

async function delegatedContextRead(f, run, name, input) {
  const { token } = await f.call("auth.delegate", {
    agentId: "guard-qa",
    deviceKey: run.binding.deviceKey,
    run: {
      id: run.binding.runId,
      threadId: run.root,
      answerId: run.answerId,
      tools: [],
    },
  });
  const response = await fetch(`${f.origin}/mcp`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${token}`,
      accept: "application/json, text/event-stream",
      "content-type": "application/json",
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name, arguments: input },
    }),
  });
  assert.equal(response.status, 200);
  const { result } = await response.json();
  assert.ok(!result.isError, JSON.stringify(result.content));
  return JSON.parse(result.content[0].text);
}

test("Only the selected delegated note, Earlier and in-page channel link govern each completed answer", async (t) => {
  const f = await fixture(t);
  const channelId = await f.channel("Other request");
  const target = await f.post(channelId, "Receive supporting material");
  const anchor = { channelId, threadId: target.id };
  const { cursor } = await f.call("context.assemble", anchor);
  const external = await f.channel("External note", "group_dm");
  await editNote(f, external, "Use ORCHID");
  const earlierChannel = await f.channel("Earlier instructions");
  const parent = await f.post(earlierChannel, "Design a product");
  const leaf = await f.post(earlierChannel, "Prepare handoff", parent.id);
  await editSection(f, leaf.id, "preceding", "Use LIME");
  const linked = await f.channel("Other reference", "group_dm");
  const link = await f.post(
    earlierChannel,
    `Check [Label only](channel://${linked}).`,
  );
  const reads = [
    ["context_get_channel", { channelId: external }, /ORCHID/],
    ["context_get_thread", { threadId: leaf.id, parts: ["preceding"] }, /LIME/],
    [
      "context_get_thread",
      { threadId: link.id, excerpt: { limit: 250 } },
      /Label only/,
    ],
    [
      "context_assemble",
      { threadId: leaf.id, channelId: earlierChannel },
      /LIME/,
    ],
  ];
  const runs = [];
  for (const [name, input, marker] of reads) {
    const run = await bind(f, channelId, target.id);
    await run.update(1, { contextAccessId: cursor.accessId });
    const response = await delegatedContextRead(f, run, name, input);
    assert.match(JSON.stringify(response), marker);
    await run.update(2, {
      state: "completed",
      body: "Private tool-backed advice",
    });
    runs.push(run);
  }
  const checks = () =>
    Promise.all(
      runs.map(
        async (run) =>
          (
            await f.call(
              "agentRun.get",
              journalRequest(run, anchor, cursor.accessId),
            )
          ).contextAccessAllowed,
      ),
    );
  assert.deepEqual(await checks(), [true, true, true, true]);
  await editNote(f, external, "Only STONE");
  assert.deepEqual(await checks(), [false, true, true, true]);
  await editSection(f, leaf.id, "preceding");
  assert.deepEqual(await checks(), [false, false, true, false]);
  await f.db
    .delete(channelMembers)
    .where(
      and(
        eq(channelMembers.userId, f.owner.id),
        eq(channelMembers.channelId, linked),
      ),
    );
  assert.deepEqual(await checks(), [false, false, false, false]);
  const replay = await f.call("context.assemble", {
    ...anchor,
    excludeThreadIds: runs.map((r) => r.root),
    replayAnswerIds: runs.map((r) => r.answerId),
  });
  assert.deepEqual(
    new Set(replay.unavailableAnswerIds),
    new Set(runs.map((r) => r.answerId)),
  );
});

test("An RDB rename invalidates only deliveries that used its location, including delegated notes and an empty channel", async (t) => {
  const f = await fixture(t);
  await f.db
    .update(members)
    .set({ role: "owner" })
    .where(eq(members.id, f.owner.id));
  const [{ id: rdbId }] = await f.db.select().from(workspaces);
  const rename = (display_name) =>
    f.call("rdb.update", { rdbId, display_name, visibility: "private" });
  await rename("Register Orca");
  const add = () =>
    f.call("rdb.addMembers", { rdbId, memberIds: [f.member.id] });
  await add();
  const source = await f.post(await f.channel("Drawing"), "Check the drawing.");
  const middle = await f.call("thread.share", {
    threadId: source.id,
    data_channel: { rdb: rdbId },
    body: "Ledger appendix.",
  });
  const channelId = await f.channel("Handover");
  const target = await f.share(middle.id, channelId, "Review the ledger.");
  const independent = await f.share(
    source.id,
    channelId,
    "Review only the drawing.",
  );
  const via = { channelId, threadId: target.id };
  const direct = { channelId, threadId: independent.id };
  const schema = { channelId: await f.channel("roster", "schema") };
  const empty = await f.call("context.assemble", schema);
  assert.deepEqual(empty.composition.threadIds, []);
  assert.equal(empty.location.schema, "roster");
  assert.ok(empty.cursor.accessId);
  const initial = await f.call("context.assemble", via);
  assert.match(initial.context, /Register Orca/);
  const stable = await f.call("context.assemble", {
    ...via,
    cursor: initial.cursor,
  });
  assert.equal(stable.context, "");
  const other = await f.call("context.assemble", direct);
  assert.doesNotMatch(other.context, /Register Orca/);
  const prior = await bind(f, channelId, target.id);
  await prior.update(1, {
    contextAccessId: stable.cursor.accessId,
    state: "completed",
    body: "Previously used the old register",
  });
  const tool = await bind(f, channelId, independent.id);
  await tool.update(1, { contextAccessId: other.cursor.accessId });
  const result = await delegatedContextRead(
    f,
    tool,
    "context_get_channel",
    schema,
  );
  assert.equal(result.location.rdbName, "Register Orca");
  await tool.update(2, { state: "completed", body: "A derived schema note." });
  const pending = await bind(f, channelId, target.id);
  const valid = () =>
    Promise.all(
      [
        [via, stable],
        [direct, other],
        [schema, empty],
      ].map(([a, d]) => allowed(f, a, d.cursor)),
    );
  assert.deepEqual(await valid(), [true, true, true]);
  const ids = [prior.answerId, tool.answerId];
  assert.equal((await f.denied(ids)).size, 0);
  await rename("Register Coral");
  assert.deepEqual(await valid(), [false, true, false]);
  await assert.rejects(
    pending.update(1, {
      contextAccessId: stable.cursor.accessId,
      body: "Superseded answer",
      state: "completed",
    }),
    { code: "context_changed" },
  );
  assert.deepEqual(await f.denied(ids), new Set(ids));
  const fresh = await f.call("context.assemble", {
    ...via,
    cursor: stable.cursor,
  });
  assert.match(fresh.context, /Register Coral/);
  assert.doesNotMatch(
    fresh.context,
    /Register Orca|Previously used the old register/,
  );
  assert.notEqual(fresh.cursor.accessId, stable.cursor.accessId);
  const reader = await f.invoke(f.member, "context.assemble", via);
  const check = async () =>
    (
      await f.invoke(f.member, "agentRun.checkPreparedContext", {
        ...via,
        cursor: reader.cursor,
      })
    ).allowed;
  assert.equal(await check(), true);
  await f.call("rdb.removeMember", { rdbId, memberId: f.member.id });
  assert.equal(await check(), false);
  await add();
  assert.equal(await check(), true);
  const [stored] = await f.db
    .select()
    .from(contextAccess)
    .where(eq(contextAccess.id, empty.cursor.accessId));
  assert.doesNotMatch(JSON.stringify(stored), /Register Orca|roster/);
});

test("Scoped location versions recheck canonical table, schema and metric names without touching other channels", async (t) => {
  const f = await fixture(t);
  const [{ id: workspaceId }] = await f.db.select().from(workspaces);
  const table = await f.channel("sheet", "table");
  const metric = await f.channel("income", "metric_view");
  const schema = await f.channel("accounts", "schema");
  await f.db.insert(tableChannels).values({
    channelId: table,
    workspaceId,
    schemaName: "accounts",
    tableName: "receipts",
  });
  const ids = [table, metric, schema];
  const read = (id) => f.call("context.assemble", { channelId: id });
  const data = await Promise.all(ids.map(read));
  assert.equal(data[0].location.table, "receipts");
  assert.equal(data[0].location.schema, "accounts");
  assert.equal(data[1].location.metricView, "income");
  assert.equal(data[2].location.schema, "accounts");
  const check = () =>
    Promise.all(
      ids.map((channelId, i) => allowed(f, { channelId }, data[i].cursor)),
    );
  assert.deepEqual(await check(), [true, true, true]);
  const bindAddress = (location) =>
    f.as(f.owner, (ctx) =>
      rememberContextAccess(
        ctx,
        { channelId: table },
        [],
        undefined,
        [],
        [],
        [{ kind: "location", id: table, location }],
      ),
    );
  await assert.rejects(
    bindAddress({ ...data[0].location, table: "unexpected" }),
    { code: "context_changed" },
  );
  await assert.rejects(bindAddress(data[1].location), {
    code: "context_changed",
  });
  await f.db
    .update(tableChannels)
    .set({ tableName: "payments" })
    .where(eq(tableChannels.channelId, table));
  assert.deepEqual(await check(), [false, true, true]);
  const updated = await read(table);
  assert.equal(updated.location.table, "payments");
  await f.db
    .update(tableChannels)
    .set({ schemaName: "finance" })
    .where(eq(tableChannels.channelId, table));
  assert.equal(await allowed(f, { channelId: table }, updated.cursor), false);
  await f.db
    .update(channels)
    .set({ name: "volume" })
    .where(eq(channels.id, metric));
  assert.deepEqual(await check(), [false, false, true]);
  await f.db
    .update(channels)
    .set({ name: "finance" })
    .where(eq(channels.id, schema));
  assert.deepEqual(await check(), [false, false, false]);
});
