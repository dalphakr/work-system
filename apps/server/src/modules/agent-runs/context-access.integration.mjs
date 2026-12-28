import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import test from "node:test";
import { members, workspaces } from "@work-system/db/schema/account";
import {
  contextAccess,
  contextBindings,
  contextVersionBlocks,
} from "@work-system/db/schema/agent-context-access";
import { agentRuns } from "@work-system/db/schema/agent-runs";
import { channelMembers, threads } from "@work-system/db/schema/conversations";
import { and, eq, inArray, sql } from "drizzle-orm";
import { makeRegistry } from "../../commands.ts";
import {
  bind,
  cloud,
  fixture,
  journalRequest,
} from "./context-access.fixture.mjs";
import {
  rememberContextAccess,
  saveAccess,
  unavailableAnswerIds,
} from "./context-access.ts";
import { rememberExcerptAccess } from "./context-bindings.ts";
import { liveVersions } from "./context-sources.ts";

test("Cloud context excludes earlier quotes after an edit and a cut through a second share", async (t) => {
  const f = await fixture(t);
  const {
    first,
    middle,
    last,
    start,
    decision,
    review,
    evidence,
    destination,
  } = await f.chain();
  const { ask, read, reply } = await cloud(f);
  const askHere = () => ask(last, destination.id);
  const one = await askHere();
  const firstInput = await read(one);
  assert.match(firstInput.context, /OPS-621/);
  assert.match(firstInput.context, /L-04/);
  assert.deepEqual(await read(one), firstInput);
  const [access] = await f.db.select().from(contextAccess);
  assert.equal((await f.db.select().from(contextAccess)).length, 1);
  assert.doesNotMatch(
    JSON.stringify(access),
    /island|field-ops|ferry|7 euros|Owner|L-04/,
  );
  const refs = new Set(access.versions.map(([id]) => id));
  for (const id of [
    start.id,
    decision.id,
    review.id,
    evidence.id,
    destination.id,
  ])
    assert.ok(refs.has(id));
  assert.ok(!JSON.stringify(firstInput).includes(access.id));
  const quote = "Quoted L-04 and the 7-euro deductible. OPS-621.";
  const answer = await reply(one, quote, destination.id);
  assert.equal((await reply(one, quote, destination.id)).id, answer.id);
  assert.ok(!JSON.stringify(answer).includes(access.id));
  assert.ok((await f.denied([answer.id], "public")).has(answer.id));
  assert.equal((await f.denied([answer.id])).size, 0);
  const two = await askHere();
  assert.match((await read(two)).context, /Quoted L-04/);
  const second = await reply(two, "Follow-up paraphrase: transport risk.");
  const pending = await askHere();
  assert.match((await read(pending)).context, /Follow-up paraphrase/);
  await f.call("thread.update", {
    threadId: decision.id,
    body: "OPS-622: take the Wednesday ferry.",
  });
  const edited = await read(pending);
  assert.match(edited.context, /OPS-622/);
  assert.doesNotMatch(
    edited.context,
    /Quoted L-04|OPS-621|Follow-up paraphrase/,
  );
  await assert.rejects(reply(pending, "Stale reply"), {
    code: "context_changed",
  });
  const fresh = await askHere();
  await read(fresh);
  await f.call("thread.delete", { threadId: review.id });
  const cut = await read(fresh);
  for (const marker of [
    "field-ops",
    "review-lab",
    first,
    middle,
    start.id,
    decision.id,
    review.id,
    evidence.id,
    "ferry",
    "OPS-622",
    "deductible",
    "L-04",
    "Follow-up paraphrase",
    answer.id,
    second.id,
  ])
    assert.ok(!JSON.stringify(cut).includes(marker), marker);
  assert.match(cut.context, /Prepare the briefing/);
  await assert.rejects(reply(fresh, "Stale reply"), {
    code: "context_changed",
  });
  await assert.rejects(reply(one, quote), { code: "context_changed" });
  assert.deepEqual(
    await f.denied([answer.id, second.id]),
    new Set([answer.id, second.id]),
  );
  const [published] = await f.db
    .select()
    .from(threads)
    .where(eq(threads.id, answer.id));
  assert.equal(published.body, quote);
  assert.equal(published.deletedAt, null);
  // Reproduce a completed P-249 receipt from before provenance was added.
  await f.db
    .delete(contextBindings)
    .where(eq(contextBindings.answerId, answer.id));
  await assert.rejects(reply(one, quote), { code: "context_changed" });
  t.diagnostic(
    `Cloud loopback: ${refs.size} sources, ${firstInput.context.length} initial characters, ${cut.context.length} after deletion, zero denied markers.`,
  );
});

test("A device answer and a nested side lose and regain access together, without exposing a receipt", async (t) => {
  const f = await fixture(t);
  const { first, last, destination, decision } = await f.chain("group_dm");
  const anchor = { channelId: last, threadId: destination.id };
  const initial = await f.call("context.assemble", anchor);
  const contextAccessId = initial.cursor.accessId;
  assert.ok(contextAccessId);
  const run = await bind(f, last, destination.id);
  const quote = "Derived answer: OPS-621.";
  await run.update(1);
  const other = await f.invoke(f.member, "context.assemble", anchor);
  assert.notEqual(other.cursor.accessId, contextAccessId);
  const otherAnchor = await f.post(last, "Another destination.");
  const wrong = await f.as(f.owner, (ctx) =>
    rememberContextAccess(ctx, { channelId: last, threadId: otherAnchor.id }, [
      decision.id,
    ]),
  );
  for (const invalid of [randomUUID(), other.cursor.accessId, wrong]) {
    await assert.rejects(
      run.update(2, { contextAccessId: invalid, body: quote }),
      { code: "context_changed" },
    );
  }
  const message = {
    seq: 1,
    revision: 1,
    kind: "message",
    method: "item/completed",
    at: new Date().toISOString(),
    itemId: "message",
    detail: { text: "Completed evidence: OPS-621." },
  };
  await run.update(2, {
    contextAccessId,
    body: "Streaming",
    workLog: [message],
  });
  assert.ok((await f.denied([run.answerId])).has(run.answerId));
  assert.equal((await f.denied([run.answerId], "items")).size, 0);
  await assert.rejects(
    run.update(3, { contextAccessId: wrong, body: "Attempt to rebind." }),
    { code: "context_changed" },
  );
  const terminal = { contextAccessId, body: quote, state: "completed" };
  const ack = await run.update(3, terminal);
  assert.deepEqual(await run.update(3, terminal), ack);
  assert.ok(!JSON.stringify(ack).includes(contextAccessId));
  const journal = await f.call("agentRun.get", { answerId: run.answerId });
  assert.ok(!JSON.stringify(journal).includes(contextAccessId));
  const childId = randomUUID();
  await f.call("thread.syncPrivate", {
    channelId: last,
    id: childId,
    kind: "thread",
    parentThreadId: run.answerId,
    revision: 1,
    body: "Discuss this.",
    side: {
      parentAiThreadId: run.root,
      baseRunId: run.binding.runId,
      history: [
        { kind: "item", runId: run.binding.runId, seq: 1, revision: 1 },
        { kind: "post", postId: run.answerId, text: quote },
      ],
    },
  });
  const side = async () =>
    (await f.call("aiThread.getSideHistory", { aiThreadId: childId })).side;
  assert.match(JSON.stringify(await side()), /Derived answer/);
  const replay = () =>
    f.call("context.assemble", {
      ...anchor,
      excludeThreadIds: [run.root, childId],
      excludeBranchIds: [run.root, childId],
      replayAnswerIds: [run.answerId],
    });
  const replayed = await replay();
  assert.deepEqual(replayed.unavailableAnswerIds, []);
  const nested = await bind(f, last, destination.id, childId);
  await nested.update(1, {
    contextAccessId: replayed.cursor.accessId,
    body: "A second paraphrase",
    state: "completed",
  });
  const both = [run.answerId, nested.answerId];
  assert.equal((await f.denied(both)).size, 0);
  assert.deepEqual(await f.denied(both, "public"), new Set(both));
  const membership = { channelId: first, userId: f.owner.id };
  await f.db
    .delete(channelMembers)
    .where(
      and(
        eq(channelMembers.channelId, first),
        eq(channelMembers.userId, f.owner.id),
      ),
    );
  assert.deepEqual(await f.denied(both), new Set(both));
  const withdrawn = await side();
  assert.equal(withdrawn.baseRunId, null);
  assert.doesNotMatch(JSON.stringify(withdrawn), /OPS-621/);
  assert.deepEqual((await replay()).unavailableAnswerIds, [run.answerId]);
  const ordinary = await f.call("context.assemble", anchor);
  assert.doesNotMatch(ordinary.context, /island|OPS-621|second paraphrase/);
  assert.ok(!JSON.stringify(ordinary).includes(first));
  await f.db.insert(channelMembers).values(membership);
  assert.equal((await f.denied(both)).size, 0);
  assert.match(JSON.stringify(await side()), /Derived answer/);
  await f.call("thread.update", {
    threadId: decision.id,
    body: "New current source: OPS-990.",
  });
  assert.deepEqual(await f.denied(both), new Set(both));
  assert.doesNotMatch(JSON.stringify(await side()), /OPS-621/);
  const edited = await f.call("context.assemble", anchor);
  assert.match(edited.context, /OPS-990/);
  assert.doesNotMatch(edited.context, /OPS-621|second paraphrase/);
  t.diagnostic(
    "Device + side: membership revoked, unchanged versions restored after regrant, prior answers denied on edit.",
  );
});

test("A revoked upload cannot finish, even when it omits the ID. A genuine retry uses a fresh snapshot", async (t) => {
  const f = await fixture(t);
  const { last, destination, decision } = await f.chain();
  const anchor = { channelId: last, threadId: destination.id };
  const { cursor } = await f.call("context.assemble", anchor);
  const run = await bind(f, last, destination.id);
  await run.update(1, {
    contextAccessId: cursor.accessId,
    body: "Partial answer",
  });
  await f.call("thread.update", {
    threadId: decision.id,
    body: "Amended policy, OPS-999.",
  });
  await assert.rejects(
    run.update(2, { state: "completed", body: "Stale final answer" }),
    { code: "context_changed" },
  );
  const fresh = await f.call("context.assemble", anchor);
  await assert.rejects(
    run.update(2, {
      contextAccessId: fresh.cursor.accessId,
      state: "completed",
      body: "Relabel old output",
    }),
    { code: "context_changed" },
  );
  await run.update(2, { state: "interrupted" });
  assert.ok((await f.denied([run.answerId])).has(run.answerId));
  const next = {
    runId: randomUUID(),
    deviceKey: randomBytes(32).toString("hex"),
  };
  await f.call("agentRun.retry", {
    ...run.binding,
    newRunId: next.runId,
    newDeviceKey: next.deviceKey,
    requestId: randomUUID(),
    startedAt: new Date().toISOString(),
  });
  assert.ok((await f.denied([run.answerId])).has(run.answerId));
  await f.call("agentRun.update", {
    ...next,
    updateSeq: 1,
    body: "New answer",
    state: "completed",
    contextAccessId: fresh.cursor.accessId,
  });
  assert.equal((await f.denied([run.answerId])).size, 0);
  assert.equal((await f.db.select().from(contextBindings)).length, 2);
});

test("Only a frozen completed item survives streaming and completion of its parent attempt", async (t) => {
  const f = await fixture(t);
  const { last, destination, decision } = await f.chain();
  const parent = await bind(f, last, destination.id);
  const anchor = {
    channelId: last,
    threadId: destination.id,
    excludeThreadIds: [parent.root],
  };
  const initial = await f.call("context.assemble", anchor);
  const item = {
    seq: 1,
    revision: 1,
    kind: "message",
    method: "item/completed",
    at: new Date().toISOString(),
    itemId: "message",
    detail: { text: "Frozen item under OPS-621." },
  };
  const privateLog = {
    seq: 2,
    revision: 1,
    kind: "context",
    method: "context/assembled",
    at: item.at,
    itemId: "context",
    detail: {
      characters: 120,
      eventCount: 1,
      threadIds: [decision.id],
      omitted: ["Restricted identifier"],
    },
  };
  await parent.update(1, {
    contextAccessId: initial.cursor.accessId,
    workLog: [item, privateLog],
  });
  const log = await f.call("agentRun.get", { answerId: parent.answerId });
  assert.ok(!JSON.stringify(log).includes(decision.id));
  assert.ok(!JSON.stringify(log).includes("Restricted identifier"));
  const childId = randomUUID();
  const child = {
    channelId: last,
    id: childId,
    kind: "thread",
    parentThreadId: parent.answerId,
    revision: 1,
    body: "An independent task.",
    side: {
      parentAiThreadId: parent.root,
      baseRunId: null,
      history: [
        { kind: "item", runId: parent.binding.runId, seq: 1, revision: 1 },
      ],
    },
  };
  const input = {
    ...anchor,
    excludeThreadIds: [parent.root, childId],
    excludeBranchIds: [parent.root, childId],
    frozenItemAnswerIds: [parent.answerId],
  };
  const snapshot = () => f.call("context.assemble", input);
  assert.deepEqual((await snapshot()).unavailableAnswerIds, [parent.answerId]);
  await f.call("thread.syncPrivate", child);
  const current = await snapshot();
  assert.deepEqual(current.unavailableAnswerIds, []);
  assert.ok(!current.context.includes("Frozen item"));
  assert.deepEqual(
    (
      await f.call("context.assemble", {
        ...input,
        replayAnswerIds: [parent.answerId],
      })
    ).unavailableAnswerIds,
    [parent.answerId],
  );
  const other = await f.as(f.owner, (ctx) =>
    rememberContextAccess(ctx, anchor, [decision.id]),
  );
  await assert.rejects(
    parent.update(2, { contextAccessId: other, body: "Relabeled" }),
    { code: "context_changed" },
  );
  await parent.update(2, { body: "Unfinished answer" });
  const nested = await bind(f, last, destination.id, childId);
  await nested.update(1, {
    contextAccessId: current.cursor.accessId,
    body: "Independent response",
    state: "completed",
  });
  const denied = () => f.denied([nested.answerId]);
  assert.equal((await denied()).size, 0);
  await parent.update(3, { state: "completed", body: "Parent's final answer" });
  assert.equal((await denied()).size, 0);
  await f.call("thread.update", {
    threadId: decision.id,
    body: "Later decision",
  });
  assert.ok((await denied()).has(nested.answerId));
});

test("Expired snapshots, caller roles, mentioners and the public summary boundary fail closed", async (t) => {
  const f = await fixture(t);
  const { last, destination, decision } = await f.chain();
  const anchor = { channelId: last, threadId: destination.id };
  const id = (await f.call("context.assemble", anchor)).cursor.accessId;
  const run = await bind(f, last, destination.id);
  await f.db
    .update(members)
    .set({ role: "member" })
    .where(eq(members.id, f.owner.id));
  await assert.rejects(
    run.update(1, { contextAccessId: id, body: "Stale role" }),
    { code: "context_changed" },
  );
  await f.db
    .update(members)
    .set({ role: "admin" })
    .where(eq(members.id, f.owner.id));
  await f.db
    .update(contextAccess)
    .set({ expiresAt: new Date(0) })
    .where(eq(contextAccess.id, id));
  await assert.rejects(
    run.update(1, { contextAccessId: id, body: "Expired" }),
    { code: "context_changed" },
  );
  const agent = await cloud(f);
  const request = await agent.ask(last, destination.id);
  await agent.read(request);
  assert.equal(
    (await f.db.select().from(contextAccess).where(eq(contextAccess.id, id)))
      .length,
    0,
  );
  await f.db
    .update(members)
    .set({ active: false })
    .where(eq(members.id, f.member.id));
  await assert.rejects(agent.reply(request, "Not allowed"), {
    code: "not_found",
  });
  await assert.rejects(agent.read(request), { code: "not_found" });
  await f.db
    .update(members)
    .set({ active: true })
    .where(eq(members.id, f.member.id));
  const [binding] = await f.db
    .select()
    .from(contextBindings)
    .where(eq(contextBindings.requestId, request));
  await f.db
    .update(contextAccess)
    .set({ expiresAt: new Date(0) })
    .where(eq(contextAccess.id, binding.accessId));
  await assert.rejects(agent.reply(request, "Expired pending response"), {
    code: "context_changed",
  });
  await f.as(f.owner, (ctx) =>
    rememberContextAccess(ctx, anchor, [decision.id]),
  );
  const [expired] = await f.db
    .select()
    .from(contextAccess)
    .where(eq(contextAccess.id, binding.accessId));
  assert.deepEqual(expired.versions, []);
  await assert.rejects(
    agent.reply(request, "No authority from an expired request"),
    { code: "context_changed" },
  );
  const other = await agent.ask(last, destination.id);
  await agent.read(other);
  const answer = await agent.reply(other, "Protected but currently authorized");
  assert.equal((await f.denied([answer.id])).size, 0);
  assert.ok(
    (
      await f.denied([answer.id], async (source) => source.id !== decision.id)
    ).has(answer.id),
  );
  assert.ok((await f.denied([answer.id], "public")).has(answer.id));
  await f.db.update(contextAccess).set({ expiresAt: new Date(0) });
  await f.as(f.owner, (ctx) =>
    rememberContextAccess(ctx, anchor, [destination.id]),
  );
  assert.equal((await f.denied([answer.id])).size, 0);
  assert.ok((await f.denied([answer.id], "public")).has(answer.id));
});

test("One batched check covers hundreds of versions; unrelated rows are never retained", async (t) => {
  const f = await fixture(t);
  const { first, last, start, destination } = await f.chain();
  const ids = Array.from({ length: 512 }, () => randomUUID());
  await f.db.insert(threads).values(
    ids.map((id, i) => ({
      id,
      channelId: first,
      authorId: f.owner.id,
      parentThreadId: start.id,
      path: [start.id],
      rootId: start.id,
      isPrivate: false,
      body: `Synthetic policy ${i}`,
    })),
  );
  const anchor = { channelId: last, threadId: destination.id };
  const manifest = await f.as(f.owner, (ctx) =>
    rememberContextAccess(ctx, anchor, [...ids, start.id, destination.id]),
  );
  assert.equal(
    await f.as(f.owner, (ctx) =>
      rememberContextAccess(
        ctx,
        anchor,
        [destination.id, start.id, ...ids.reverse()],
        manifest,
      ),
    ),
    manifest,
  );
  const stored = await f.db.select().from(contextAccess);
  assert.equal(stored.length, 1);
  assert.equal(stored[0].versions.count, 514);
  assert.doesNotMatch(JSON.stringify(stored), /Synthetic policy/);
  const run = await bind(f, last, destination.id);
  await run.update(1, {
    contextAccessId: manifest,
    body: "Versioned.",
    state: "completed",
  });
  let selects = 0;
  const check = () =>
    f.as(f.owner, (ctx) =>
      unavailableAnswerIds(
        {
          ...ctx,
          db: new Proxy(ctx.db, {
            get(target, key) {
              if (key === "select")
                return (...args) => {
                  selects++;
                  return target.select(...args);
                };
              return Reflect.get(target, key);
            },
          }),
        },
        [run.answerId],
      ),
    );
  assert.equal((await check()).size, 0);
  assert.ok(selects < 12);
  t.diagnostic(
    `514 sources in two channels verified with ${selects} select builders; one snapshot for repeated reads.`,
  );
  await f.db
    .update(threads)
    .set({ body: "Same timestamp, changed text" })
    .where(eq(threads.id, ids[42]));
  assert.ok((await check()).has(run.answerId));
});

test("Concurrent reads and deliveries are idempotent. Legacy untracked replies cannot bypass a share cut", async (t) => {
  const f = await fixture(t);
  const { last, destination, review } = await f.chain();
  const anchor = { channelId: last, threadId: destination.id };
  const [first, second] = await Promise.all([
    f.call("context.assemble", anchor),
    f.call("context.assemble", anchor),
  ]);
  assert.equal(first.cursor.accessId, second.cursor.accessId);
  const run = await bind(f, last, destination.id);
  const payload = {
    state: "completed",
    body: "Bound answer",
    contextAccessId: first.cursor.accessId,
  };
  const [posted, replayed] = await Promise.all([
    run.update(1, payload),
    run.update(1, payload),
  ]);
  assert.deepEqual(replayed, posted);
  assert.equal((await f.db.select().from(contextBindings)).length, 1);
  // Replaying just the answer must carry every hop, even without explicitly
  // reassembling the share path in a second delivery.
  const replayId = await f.as(f.owner, (ctx) =>
    rememberContextAccess(ctx, anchor, [run.answerId]),
  );
  const [inherited] = await f.db
    .select()
    .from(contextAccess)
    .where(eq(contextAccess.id, replayId));
  const coverage = new Set(inherited.versions.map(([id]) => id));
  assert.ok(coverage.has(review.id));
  assert.ok(coverage.has(run.answerId));
  assert.ok(coverage.has(destination.id));
  const old = await bind(f, last, destination.id);
  await old.update(1, { state: "completed", body: "Legacy L-04 copy" });
  const unrelated = await f.post(last, "An unrelated discussion.");
  const safe = await bind(f, last, unrelated.id);
  await safe.update(1, { state: "completed", body: "Safe historical answer." });
  assert.equal((await f.denied([safe.answerId])).size, 0);
  assert.ok((await f.denied([old.answerId])).has(old.answerId));
  assert.ok((await f.denied([old.answerId], "public")).has(old.answerId));
  await f.call("thread.delete", { threadId: review.id });
  const after = await f.call("context.assemble", anchor);
  assert.doesNotMatch(after.context, /Bound answer|Legacy L-04/);
  assert.deepEqual(
    await f.denied([old.answerId, run.answerId]),
    new Set([old.answerId, run.answerId]),
  );
});

const checkResult = (allowed) => ({
  run: null,
  items: [],
  nextCursor: 0,
  hasMore: false,
  contextAccessAllowed: allowed,
});

test("An explicit owner journal check is read-only, private, specific to the earlier delivery and reversible on regrant", async (t) => {
  const f = await fixture(t);
  const { first, last, destination, decision } = await f.chain("group_dm");
  const anchor = { channelId: last, threadId: destination.id };
  const initial = await f.call("context.assemble", anchor);
  const run = await bind(f, last, destination.id);
  const request = journalRequest(run, anchor, initial.cursor.accessId);
  const get = (who = f.owner, input = request) =>
    f.invoke(who, "agentRun.get", input);
  assert.deepEqual(await get(), checkResult(false));
  await run.update(1, {
    body: "Private journal answer",
    state: "completed",
    contextAccessId: initial.cursor.accessId,
  });
  assert.deepEqual(await get(), checkResult(true));
  assert.deepEqual(await get(f.member), checkResult(false));
  assert.deepEqual(
    await get(f.owner, { ...request, answerId: randomUUID() }),
    checkResult(false),
  );
  for (const patch of [
    { channelId: first },
    { accessId: randomUUID() },
    { runId: randomUUID() },
    { threadId: undefined },
    { threadId: decision.id },
  ])
    assert.deepEqual(
      await get(f.owner, {
        ...request,
        checkContextAccess: { ...request.checkContextAccess, ...patch },
      }),
      checkResult(false),
    );
  const normal = await f.call("agentRun.get", { answerId: run.answerId });
  assert.ok(!("contextAccessAllowed" in normal));
  assert.ok(!JSON.stringify(normal).includes(initial.cursor.accessId));
  const before = await f.db.select().from(contextAccess);
  const [workspace] = await f.db.select().from(workspaces);
  // Count real SQL statements without logging parameter values.
  const statements = [];
  await f.as(f.owner, async (ctx) => {
    const prior = ctx.db.session.logger;
    ctx.db.session.logger = {
      logQuery(query) {
        statements.push(query);
      },
    };
    try {
      const check = makeRegistry().commands.get("agentRun.get");
      assert.deepEqual(await check.run(request, ctx), checkResult(true));
      assert.deepEqual(
        await check.run(request, {
          ...ctx,
          actor: { ...ctx.actor, agentId: "untrusted" },
        }),
        checkResult(false),
      );
    } finally {
      ctx.db.session.logger = prior;
    }
  });
  assert.ok(statements.length > 0 && statements.length < 12);
  assert.ok(
    statements.every(
      (s) =>
        /^select /i.test(s) &&
        !/ws_agent_run_item|ws_thread_context|ws_channel_context|ws_event|ws_model|for update/i.test(
          s,
        ),
    ),
  );
  t.diagnostic(
    `Expanded owner log checked in ${statements.length} SQL reads. No log, event, summary, model or mutation query.`,
  );
  assert.deepEqual(
    (await f.db.select().from(workspaces))[0].sequence,
    workspace.sequence,
  );
  assert.deepEqual(await f.db.select().from(contextAccess), before);
  await f.db
    .delete(channelMembers)
    .where(
      and(
        eq(channelMembers.channelId, first),
        eq(channelMembers.userId, f.owner.id),
      ),
    );
  assert.deepEqual(await get(), checkResult(false));
  await f.db
    .insert(channelMembers)
    .values({ channelId: first, userId: f.owner.id });
  assert.deepEqual(await get(), checkResult(true));
  await f.call("thread.update", {
    threadId: decision.id,
    body: "Revised source",
  });
  assert.deepEqual(await get(), checkResult(false));
  const fresh = await f.call("context.assemble", {
    ...anchor,
    excludeThreadIds: [run.root],
  });
  assert.deepEqual(
    await get(f.owner, journalRequest(run, anchor, fresh.cursor.accessId)),
    checkResult(false),
  );
  const later = await bind(f, last, destination.id, run.root);
  await later.update(1, {
    body: "Fresh answer",
    state: "completed",
    contextAccessId: fresh.cursor.accessId,
  });
  const current = journalRequest(later, anchor, fresh.cursor.accessId);
  assert.deepEqual(await get(f.owner, current), checkResult(true));
  assert.deepEqual(await get(), checkResult(false));
  await f.db
    .update(members)
    .set({ active: false })
    .where(eq(members.id, f.owner.id));
  assert.deepEqual(
    await f.as(f.owner, (ctx) =>
      makeRegistry().commands.get("agentRun.get").run(current, ctx),
    ),
    checkResult(false),
  );
});

test("Public journals retain a revision without granting publication of restricted answers", async (t) => {
  const f = await fixture(t);
  const channelId = await f.channel("Public");
  const source = await f.post(channelId, "Current public text");
  const anchor = { channelId, threadId: source.id };
  const { cursor } = await f.call("context.assemble", anchor);
  assert.ok(cursor.accessId);
  const run = await bind(f, channelId, source.id);
  await run.update(1, {
    state: "completed",
    body: "This is public evidence.",
    contextAccessId: cursor.accessId,
  });
  await f.call("thread.publish", { threadId: run.root, scope: "with_replies" });
  const check = () =>
    f.call("agentRun.get", journalRequest(run, anchor, cursor.accessId));
  assert.deepEqual(await check(), checkResult(true));
  assert.equal((await f.denied([run.answerId], "public", f.member)).size, 0);
  await f.call("thread.update", {
    threadId: source.id,
    body: "Changed public text",
  });
  assert.deepEqual(await check(), checkResult(false));
  assert.ok(
    (await f.denied([run.answerId], "public", f.member)).has(run.answerId),
  );
});

test("A run-bound MCP excerpt outside initial delivery invalidates only its own answer on loss of a forwarding hop", async (t) => {
  const f = await fixture(t);
  const { decision, destination, review } = await f.chain("group_dm");
  const channelId = await f.channel("Other room");
  const root = await f.post(channelId, "Summarize the requested page.");
  const anchor = { channelId, threadId: root.id };
  const { cursor } = await f.call("context.assemble", anchor);
  const scoped = await bind(f, channelId, root.id);
  const peer = await bind(f, channelId, root.id);
  await scoped.update(1, { contextAccessId: cursor.accessId });
  await peer.update(1, {
    contextAccessId: cursor.accessId,
    state: "completed",
    body: "Independent answer",
  });
  const { token } = await f.call("auth.delegate", {
    agentId: "agent-test",
    deviceKey: scoped.binding.deviceKey,
    run: {
      id: scoped.binding.runId,
      threadId: scoped.root,
      answerId: scoped.answerId,
      tools: [],
    },
  });
  const getPage = async () => {
    const resp = await fetch(`${f.origin}/mcp`, {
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
        params: {
          name: "context_get_thread",
          arguments: {
            threadId: destination.id,
            excerpt: { sourceThreadId: decision.id, query: "ferry" },
          },
        },
      }),
    });
    assert.equal(resp.status, 200);
    const { result } = await resp.json();
    assert.ok(!result.isError, JSON.stringify(result.content));
    return JSON.parse(result.content[0].text);
  };
  const prior = (await f.db.select().from(contextAccess)).length;
  const page = await getPage();
  assert.match(page.excerpt.text, /OPS-621/);
  assert.ok(!JSON.stringify(page).includes(cursor.accessId));
  assert.deepEqual(await getPage(), page);
  assert.equal((await f.db.select().from(contextAccess)).length, prior);
  const [link] = await f.db
    .select()
    .from(contextBindings)
    .where(eq(contextBindings.runId, scoped.binding.runId));
  assert.equal(link.accessId, cursor.accessId);
  assert.ok(link.toolVersions.some(([id]) => id === review.id));
  assert.doesNotMatch(JSON.stringify(link), /ferry|OPS-621/);
  await scoped.update(2, {
    contextAccessId: cursor.accessId,
    state: "completed",
    body: "Excerpt quote OPS-621",
  });
  const check = (run) =>
    f.call("agentRun.get", journalRequest(run, anchor, cursor.accessId));
  assert.deepEqual(await check(scoped), checkResult(true));
  assert.deepEqual(await check(peer), checkResult(true));
  assert.equal((await f.denied([scoped.answerId])).size, 0);
  await f.call("thread.delete", { threadId: review.id });
  assert.deepEqual(await check(scoped), checkResult(false));
  assert.deepEqual(await check(peer), checkResult(true));
  const replay = await f.call("context.assemble", {
    ...anchor,
    excludeThreadIds: [scoped.root, peer.root],
    replayAnswerIds: [scoped.answerId, peer.answerId],
  });
  assert.deepEqual(replay.unavailableAnswerIds, [scoped.answerId]);
  assert.doesNotMatch(JSON.stringify(replay), /OPS-621/);
});

test("An excerpt before dispatch confirmation follows answer-before-journal locking and retains both manifests", {
  timeout: 30000,
}, async (t) => {
  const f = await fixture(t);
  const channelId = await f.channel("Independent work");
  const external = await f.channel("Outside the original delivery");
  const source = await f.post(external, "Extra retrieved decision");
  const local = await f.post(channelId, "Initial reference");
  const anchor = { channelId, threadId: local.id };
  const { cursor } = await f.call("context.assemble", anchor);
  const run = await bind(f, channelId, local.id);
  const { runId, deviceKey } = run.binding;
  const agentId = "crossing-reads";
  await f.call("auth.delegate", {
    agentId,
    deviceKey,
    run: { id: runId, answerId: run.answerId, threadId: run.root, tools: [] },
  });
  let pending;
  await f.db.transaction(async (tx) => {
    await tx
      .select({ id: threads.id })
      .from(threads)
      .where(eq(threads.id, run.answerId))
      .for("update");
    const { promise, resolve } = Promise.withResolvers();
    pending = f.as(f.owner, async (ctx) => {
      const [worker] = await ctx.db.execute(
        sql`select pg_backend_pid() as pid`,
      );
      resolve(worker.pid);
      await rememberExcerptAccess(
        { ...ctx, actor: { ...ctx.actor, agentId, runId } },
        [source.id],
      );
    });
    const worker = await promise;
    let blocked;
    for (let i = 0; i < 100; i++) {
      [blocked] = await tx.execute(
        sql`select 1 where pg_backend_pid()=any(pg_blocking_pids(${worker}))`,
      );
      if (blocked) break;
      await new Promise((done) => setTimeout(done, 20));
    }
    assert.ok(blocked, "excerpt must wait on the answer");
    await tx
      .select({ id: agentRuns.id })
      .from(agentRuns)
      .where(eq(agentRuns.id, runId))
      .for("update", { noWait: true });
  });
  await pending;
  await run.update(1, {
    state: "completed",
    body: "Tool-assisted answer",
    contextAccessId: cursor.accessId,
  });
  const check = () =>
    f.call("agentRun.get", journalRequest(run, anchor, cursor.accessId));
  assert.deepEqual(await check(), checkResult(true));
  await f.call("thread.update", {
    threadId: source.id,
    body: "Current evidence",
  });
  assert.deepEqual(await check(), checkResult(false));
  assert.ok((await f.denied([run.answerId])).has(run.answerId));
});

// Seed authentic immutable delivery snapshots without executing the entire
// application or model loop hundreds of times. Each answer carries every
// prior answer and the same private discussion, through an existing share.
test("Overlapping history: 512 turns, 500 source posts and a single revoked group grant", {
  timeout: 180000,
}, async (t) => {
  // Same workspace and role. Only the principals differ.
  const f = await fixture(t, "admin");
  const [{ id: workspaceId }] = await f.db.select().from(workspaces);
  const first = await f.channel("Restricted material", "group_dm");
  const channelId = await f.channel("Recipient");
  const start = await f.post(first, "Internal decision.");
  const card = await f.share(start.id, channelId, "A shared discussion.");
  const anchor = { channelId, threadId: card.id };
  const answers = Array.from({ length: 512 }, () => randomUUID());
  const runs = answers.map(() => randomUUID());
  const originals = Array.from({ length: 499 }, () => randomUUID());
  const stamp = new Date().toISOString();
  const post = (id, parent) => ({
    id,
    channelId: parent.channelId,
    rootId: parent.id,
    path: [parent.id],
    parentThreadId: parent.id,
    authorId: f.owner.id,
    isPrivate: false,
    publishedAt: stamp,
  });
  await f.db
    .insert(threads)
    .values(
      originals.map((id, i) => ({ ...post(id, start), body: `Decision ${i}` })),
    );
  await f.db.insert(threads).values(
    answers.map((id, i) => ({
      ...post(id, card),
      body: `Summary ${i}`,
      agentPostKind: "answer",
      authorAgent: "Fixture",
    })),
  );
  await f.db.insert(agentRuns).values(
    runs.map((id, i) => ({
      id,
      workspaceId,
      threadId: card.id,
      ownerId: f.owner.id,
      answerId: answers[i],
      deviceName: "Synthetic",
      deviceHash: "test",
      state: "completed",
      startedAt: stamp,
      finishedAt: stamp,
      harness: "codex",
    })),
  );
  const shared = [start.id, card.id, ...originals];
  const versions = await f.as(f.owner, (ctx) =>
    liveVersions(ctx, [...shared, ...answers]),
  );
  const evidence = new Map(shared.map((id) => [id, versions.get(id).version]));
  const measure = async (label, fn) => {
    global.gc?.();
    const before = process.memoryUsage();
    let peak = before.heapUsed;
    const sample = () => {
      peak = Math.max(peak, process.memoryUsage().heapUsed);
    };
    const timer = setInterval(sample, 10);
    const started = performance.now();
    try {
      const value = await fn();
      sample();
      const ms = performance.now() - started;
      t.diagnostic(
        JSON.stringify({
          label,
          ms: +ms.toFixed(1),
          heapGrowthMiB: +((peak - before.heapUsed) / 2 ** 20).toFixed(1),
          rssMiB: +(process.memoryUsage().rss / 2 ** 20).toFixed(1),
          gc: !!global.gc,
        }),
      );
      return value;
    } finally {
      clearInterval(timer);
    }
  };
  const seed = await measure("seed", () =>
    f.as(f.owner, async (ctx) => {
      const rows = [];
      for (const [i, answerId] of answers.entries()) {
        const accessId = await saveAccess(ctx, anchor, evidence);
        rows.push({ runId: runs[i], answerId, accessId });
        const attempt = versions.get(answerId).answer;
        assert.ok(attempt);
        evidence.set(answerId, attempt);
      }
      await ctx.db.insert(contextBindings).values(rows);
      return rows;
    }),
  );
  const storage =
    await f.db.execute(sql`select count(*)::int as manifests,sum(pg_column_size(a))::bigint::text as bytes,
    (pg_total_relation_size('work_system_internal.ws_context_access') + pg_total_relation_size('work_system_internal.ws_context_version_block'))::text as disk_bytes,
    (select count(*)::int from work_system_internal.ws_context_version_block) as block_count,
    (select sum(jsonb_array_length(versions))::int from work_system_internal.ws_context_version_block) as pairs
    from work_system_internal.ws_context_access a`);
  t.diagnostic(JSON.stringify({ label: "storage", ...storage[0] }));
  assert.equal(storage[0].manifests, 512);
  // The unshared representation would persist 387,328 pairs. Assert a
  // structural bound, not an environment-dependent time threshold.
  assert.ok(storage[0].block_count <= 32 + 511);
  assert.ok(storage[0].pairs < 512 * 64);
  const check = async (n, principal = f.owner) =>
    f.denied(answers.slice(0, n), undefined, principal);
  for (const n of [1, 64, 256, 512])
    assert.equal((await measure(`read-${n}`, () => check(n))).size, 0);
  const next = () =>
    f.as(f.owner, (ctx) =>
      rememberContextAccess(ctx, anchor, [...shared, ...answers]),
    );
  const fresh = await measure("write-new", next);
  assert.ok(fresh && !seed.some((row) => row.accessId === fresh));
  await measure("repeat-3", async () => {
    for (let i = 0; i < 3; i++) {
      assert.equal((await check(512)).size, 0);
      assert.equal(await next(), fresh);
    }
  });
  const queryCount = async (n) =>
    f.as(f.owner, async (ctx) => {
      let count = 0;
      const logger = ctx.db.session.logger;
      ctx.db.session.logger = {
        logQuery() {
          count++;
        },
      };
      try {
        await unavailableAnswerIds(ctx, answers.slice(0, n));
        return count;
      } finally {
        ctx.db.session.logger = logger;
      }
    });
  const single = await queryCount(1);
  const many = await queryCount(512);
  assert.equal(single, many);
  assert.ok(single > 0 && single < 12);
  t.diagnostic(JSON.stringify({ label: "read-queries", single, many }));
  const manifests = await f.db.select().from(contextAccess);
  assert.equal(manifests.length, 513);
  const freshBlocks = manifests.find((row) => row.id === fresh).versions.blocks;
  const other = await f.as(f.member, (ctx) =>
    rememberContextAccess(ctx, anchor, [...shared, ...answers]),
  );
  assert.notEqual(other, fresh);
  const [second] = await f.db
    .select()
    .from(contextAccess)
    .where(eq(contextAccess.id, other));
  const secondBlocks = second.versions.blocks;
  assert.ok(secondBlocks.every((key) => !freshBlocks.includes(key)));
  assert.equal(second.versions.count, shared.length + answers.length);
  assert.deepEqual(await f.denied(answers, "public"), new Set(answers));
  assert.equal((await check(512, f.member)).size, 0);
  await f.db
    .delete(channelMembers)
    .where(
      and(
        eq(channelMembers.channelId, first),
        eq(channelMembers.userId, f.member.id),
      ),
    );
  const blocked = await measure("revoked", () => check(512, f.member));
  assert.deepEqual(blocked, new Set(answers));
  assert.equal((await check(512)).size, 0);
  await assert.rejects(
    f.as(f.member, (ctx) =>
      rememberContextAccess(ctx, anchor, [answers.at(-1)], other),
    ),
    { code: "context_changed" },
  );
  await f.db
    .insert(channelMembers)
    .values({ channelId: first, userId: f.member.id });
  assert.equal((await check(512, f.member)).size, 0);
  await f.db
    .update(threads)
    .set({ body: "Revised prior answer" })
    .where(eq(threads.id, answers[255]));
  assert.deepEqual(await check(512), new Set(answers.slice(256)));
  // Only unreferenced blocks should be collected, even when both
  // principals delivered the same versions. Preserve the first member.
  await f.db
    .update(contextAccess)
    .set({ expiresAt: new Date(0) })
    .where(eq(contextAccess.id, other));
  const old = [...freshBlocks, ...secondBlocks];
  await f.db
    .update(contextVersionBlocks)
    .set({ checkedAt: new Date(0) })
    .where(inArray(contextVersionBlocks.key, old));
  await f.as(f.owner, (ctx) => rememberContextAccess(ctx, anchor, [card.id]));
  const retained = await f.db
    .select({ key: contextVersionBlocks.key })
    .from(contextVersionBlocks)
    .where(inArray(contextVersionBlocks.key, old));
  assert.deepEqual(
    new Set(retained.map((row) => row.key)),
    new Set(freshBlocks),
  );
  assert.equal((await check(255)).size, 0);
  t.diagnostic(
    "Regrant restored 512 replies. One edit excluded exactly the 256 descendants. Cleanup kept only referenced groups.",
  );
});

test("A3 rechecks a signed pending cursor after startup without an answer, assembly or model call", async (t) => {
  const f = await fixture(t);
  const { first, last, destination, review, decision } =
    await f.chain("group_dm");
  const anchor = { channelId: last, threadId: destination.id };
  const { cursor } = await f.call("context.assemble", anchor);
  const prepared = { ...anchor, cursor };
  const name = "agentRun.checkPreparedContext";
  const check = (input = prepared, who = f.owner) => f.invoke(who, name, input);
  const before = await f.db.select().from(contextAccess);
  const [{ sequence }] = await f.db.select().from(workspaces);
  const pass = { allowed: true },
    fail = { allowed: false };
  assert.deepEqual(await check(), pass);
  assert.deepEqual(await check(prepared, f.member), fail);
  for (const input of [
    { ...prepared, threadId: undefined },
    { ...prepared, threadId: review.id },
    { ...prepared, channelId: first },
    ...[
      { receipt: undefined },
      { receipt: `${cursor.receipt}A` },
      { accessId: undefined },
      { accessId: randomUUID() },
      { sequence: cursor.sequence + 1 },
      { asOf: new Date(0).toISOString() },
    ].map((patch) => ({ ...prepared, cursor: { ...cursor, ...patch } })),
  ])
    assert.deepEqual(await check(input), fail);
  const statements = [];
  await f.as(f.owner, async (ctx) => {
    const prev = ctx.db.session.logger;
    ctx.db.session.logger = {
      logQuery(query) {
        statements.push(query);
      },
    };
    try {
      const command = makeRegistry().commands.get(name);
      assert.deepEqual(await command.run(prepared, ctx), pass);
      assert.deepEqual(
        await command.run(prepared, {
          ...ctx,
          actor: { ...ctx.actor, agentId: "untrusted" },
        }),
        fail,
      );
    } finally {
      ctx.db.session.logger = prev;
    }
  });
  assert.ok(statements.length > 0 && statements.length < 12);
  // The version query joins prior runs to catch retired or incomplete
  // evidence. It must never fetch a journal, a model or a cached summary.
  assert.ok(
    statements.every(
      (s) =>
        /^select /i.test(s) &&
        !/ws_agent_run_item|ws_thread_context|ws_channel_context|ws_event|ws_model|for update/i.test(
          s,
        ),
    ),
  );
  assert.deepEqual(await f.db.select().from(contextAccess), before);
  assert.equal((await f.db.select().from(workspaces))[0].sequence, sequence);
  assert.equal((await f.db.select().from(contextBindings)).length, 0);
  const start = Promise.withResolvers();
  const dispatch = start.promise.then(() => check());
  await f.db
    .delete(channelMembers)
    .where(
      and(
        eq(channelMembers.channelId, first),
        eq(channelMembers.userId, f.owner.id),
      ),
    );
  start.resolve();
  assert.deepEqual(await dispatch, fail);
  await f.db
    .insert(channelMembers)
    .values({ channelId: first, userId: f.owner.id });
  assert.deepEqual(await check(), pass);
  await f.call("thread.update", {
    threadId: decision.id,
    body: "The replacement.",
  });
  const fresh = await f.call("context.assemble", anchor);
  assert.deepEqual(await check(), fail);
  assert.deepEqual(await check({ ...anchor, cursor: fresh.cursor }), pass);
  // Pairing a valid but different access ID with the older seal cannot
  // certify the original payload.
  assert.deepEqual(
    await check({
      ...prepared,
      cursor: { ...cursor, accessId: fresh.cursor.accessId },
    }),
    fail,
  );
  const ch = await f.call("context.assemble", { channelId: last });
  assert.deepEqual(await check({ channelId: last, cursor: ch.cursor }), pass);
  await f.db
    .update(contextAccess)
    .set({ expiresAt: new Date(0) })
    .where(eq(contextAccess.id, ch.cursor.accessId));
  assert.deepEqual(await check({ channelId: last, cursor: ch.cursor }), fail);
  await f.call("thread.delete", { threadId: review.id });
  assert.deepEqual(await check({ ...anchor, cursor: fresh.cursor }), fail);
  t.diagnostic(
    `A3 pre-dispatch verification used ${statements.length} SQL reads with no run binding, zero mutations and no provider or cache access.`,
  );
});

// Recreate the original large inline format independently of the current
// writer. These fixtures are ordinary posts without Issue, PR or run data.
async function priorInlineVersions(f, ids) {
  const rows =
    await f.db.execute(sql`select t.id,encode(sha256(convert_to(jsonb_build_array(
      t.channel_id,t.parent_thread_id,t.root_id,t.path,t.source_thread_id,
      t.data_review_rdb_id,t.author_id,u.name,t.author_agent,t.author_cloud_agent_id,
      t.agent_post_kind,t.type,t.created_at,t.edited_at,t.body_edited_at,t.sync_revision,
      t.is_private,t.published_at,null,c.name,c.project_id,c.type,c.rdb_id,
      null,null,null,null,null,null,encode(sha256(convert_to(t.body,'UTF8')),'hex')
    )::text,'UTF8')),'hex') as version
    from work_system_internal.threads t
    join work_system_internal.ws_user u on t.author_id=u.id
    join work_system_internal.channels c on c.id=t.channel_id
    where t.id=any(array(select jsonb_array_elements_text(${JSON.stringify(ids)}::jsonb))) order by t.id`);
  assert.equal(rows.length, ids.length);
  return rows.map(({ id, version }) => [id, version]);
}

async function additionalPosts(f, start) {
  const ids = Array.from({ length: 153 }, () => randomUUID());
  await f.db.insert(threads).values(
    ids.map((id, i) => ({
      id,
      channelId: start.channelId,
      authorId: f.owner.id,
      path: [start.id],
      rootId: start.id,
      parentThreadId: start.id,
      isPrivate: false,
      body: `Evidence ${i}`,
    })),
  );
  return ids;
}

for (const layout of ["prior inline", "block"]) {
  test(`Independent ${layout} delivery rejects both a removed share and an updated forwarding card`, async (t) => {
    const f = await fixture(t);
    const { start, review, destination, middle, last } =
      await f.chain("group_dm");
    const other = await f.share(start.id, middle, "Second review.");
    const forwarded = await f.share(other.id, last, "Independent destination.");
    const extra = await additionalPosts(f, start);
    async function delivered(card, bridge) {
      const anchor = { channelId: last, threadId: card.id };
      const ids = [card.id, bridge.id, start.id, ...extra];
      const expected = await priorInlineVersions(f, ids);
      const id = await f.as(f.owner, (ctx) =>
        rememberContextAccess(ctx, anchor, ids),
      );
      const [row] = await f.db
        .select()
        .from(contextAccess)
        .where(eq(contextAccess.id, id));
      assert.equal(row.versions.count, ids.length);
      if (layout === "prior inline") {
        await f.db
          .update(contextAccess)
          .set({ versions: expected })
          .where(eq(contextAccess.id, id));
        await f.db.delete(contextVersionBlocks);
      } else {
        const parts = await f.db
          .select()
          .from(contextVersionBlocks)
          .where(inArray(contextVersionBlocks.key, row.versions.blocks));
        assert.deepEqual(
          new Map(parts.flatMap((p) => p.versions)),
          new Map(expected),
        );
      }
      const run = await bind(f, last, card.id);
      await run.update(1, {
        contextAccessId: id,
        body: "Previously authorized evidence",
        state: "completed",
      });
      return {
        run,
        check: () => f.call("agentRun.get", journalRequest(run, anchor, id)),
      };
    }
    const one = await delivered(destination, review);
    const two = await delivered(forwarded, other);
    const answers = [one.run.answerId, two.run.answerId];
    const denied = () => f.denied(answers);
    assert.equal((await denied()).size, 0);
    assert.deepEqual(await one.check(), checkResult(true));
    assert.deepEqual(await two.check(), checkResult(true));
    assert.deepEqual(await f.denied(answers, "public"), new Set(answers));
    await f.call("thread.delete", { threadId: review.id });
    assert.deepEqual(await denied(), new Set([one.run.answerId]));
    assert.deepEqual(await one.check(), checkResult(false));
    assert.deepEqual(await two.check(), checkResult(true));
    await f.call("thread.update", {
      threadId: other.id,
      body: "Revised transfer.",
    });
    assert.deepEqual(await denied(), new Set(answers));
    assert.deepEqual(await two.check(), checkResult(false));
    const fresh = await f.call("context.assemble", { threadId: forwarded.id });
    assert.match(fresh.context, /Revised transfer/);
    assert.doesNotMatch(
      fresh.context,
      /Previously authorized evidence|Second review/,
    );
  });
}

test("GC retains blocks referenced only by a tool after the dispatch receipt is replaced", async (t) => {
  const f = await fixture(t);
  const { start, review, destination } = await f.chain("group_dm");
  const ids = [
    start.id,
    review.id,
    destination.id,
    ...(await additionalPosts(f, start)),
  ];
  const channelId = await f.channel("Separate target");
  const target = await f.post(channelId, "Read a separate source.");
  const anchor = { channelId, threadId: target.id };
  const initial = await f.call("context.assemble", anchor);
  const run = await bind(f, channelId, target.id);
  const { runId, deviceKey } = run.binding;
  const agentId = "transfer-reader";
  await f.call("auth.delegate", {
    agentId,
    deviceKey,
    run: { id: runId, threadId: run.root, answerId: run.answerId, tools: [] },
  });
  await f.as(f.owner, (ctx) =>
    rememberExcerptAccess(
      { ...ctx, actor: { ...ctx.actor, agentId, runId } },
      ids,
    ),
  );
  const [early] = await f.db
    .select()
    .from(contextBindings)
    .where(eq(contextBindings.runId, runId));
  assert.ok(early.toolVersions.blocks.length);
  await run.update(1, {
    contextAccessId: initial.cursor.accessId,
    body: "Transferred answer",
    state: "completed",
  });
  const check = () =>
    f.call(
      "agentRun.get",
      journalRequest(run, anchor, initial.cursor.accessId),
    );
  assert.deepEqual(await check(), checkResult(true));
  await f.db
    .update(contextAccess)
    .set({ expiresAt: new Date(0) })
    .where(eq(contextAccess.id, early.accessId));
  await f.db.update(contextVersionBlocks).set({ checkedAt: new Date(0) });
  await f.as(f.owner, (ctx) => rememberContextAccess(ctx, anchor, [start.id]));
  const old = await f.db
    .select()
    .from(contextAccess)
    .where(eq(contextAccess.id, early.accessId));
  assert.equal(old.length, 0);
  const blocks = await f.db.select().from(contextVersionBlocks);
  assert.deepEqual(
    new Set(blocks.map((p) => p.key)),
    new Set(early.toolVersions.blocks),
  );
  assert.deepEqual(await check(), checkResult(true));
  // A new native turn must inherit the tool-only material. The signed
  // pending check has no new run ID, even after a large prior tool read.
  const replay = await f.call("context.assemble", {
    ...anchor,
    excludeThreadIds: [run.root],
    replayAnswerIds: [run.answerId],
  });
  assert.deepEqual(replay.unavailableAnswerIds, []);
  const [pending] = await f.db
    .select()
    .from(contextAccess)
    .where(eq(contextAccess.id, replay.cursor.accessId));
  assert.ok(pending.versions.count > ids.length);
  const preflight = () =>
    f.call("agentRun.checkPreparedContext", {
      ...anchor,
      cursor: replay.cursor,
    });
  assert.deepEqual(await preflight(), { allowed: true });
  // Simulate a missing group without letting a damaged reference turn
  // either private boolean into an error with details.
  const sharedBlock = blocks.find((b) =>
    pending.versions.blocks.includes(b.key),
  );
  assert.ok(sharedBlock);
  await f.db
    .delete(contextVersionBlocks)
    .where(eq(contextVersionBlocks.key, sharedBlock.key));
  assert.deepEqual(await check(), checkResult(false));
  assert.deepEqual(await preflight(), { allowed: false });
  await f.db.insert(contextVersionBlocks).values(sharedBlock);
  assert.deepEqual(await check(), checkResult(true));
  assert.deepEqual(await preflight(), { allowed: true });
  await f.call("thread.delete", { threadId: review.id });
  assert.deepEqual(await check(), checkResult(false));
  assert.deepEqual(await preflight(), { allowed: false });
  assert.deepEqual(await f.denied([run.answerId]), new Set([run.answerId]));
});
