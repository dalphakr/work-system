import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { members, workspaces } from "@work-system/db/schema/account";
import {
  contextAccess,
  contextBindings,
} from "@work-system/db/schema/agent-context-access";
import {
  channelMembers,
  channels,
  threads,
} from "@work-system/db/schema/conversations";
import { and, eq } from "drizzle-orm";
import { makeRegistry } from "../../commands.ts";
import { bind, fixture, journalRequest } from "./context-access.fixture.mjs";
import { rememberContextAccess, sourceVersions } from "./context-access.ts";

const decision = (contextAccessAllowed) => ({
  run: null,
  items: [],
  nextCursor: 0,
  hasMore: false,
  contextAccessAllowed,
});

async function complete(f, anchor, accessId, ids) {
  const run = await bind(f, anchor.channelId, anchor.threadId);
  await run.update(1, {
    state: "completed",
    body: "Run complete",
    contextAccessId: accessId,
  });
  const proof = journalRequest(run, anchor, accessId);
  const request = {
    ...proof,
    checkContextAccess: { ...proof.checkContextAccess, sourceThreadIds: ids },
  };
  return { run, proof, request };
}

function measured(f, request) {
  return f.as(f.owner, async (ctx) => {
    const statements = [];
    const prior = ctx.db.session.logger;
    ctx.db.session.logger = { logQuery: (query) => statements.push(query) };
    try {
      const result = await makeRegistry()
        .commands.get("agentRun.get")
        .run(request, ctx);
      assert.ok(
        statements.every(
          (s) =>
            /^select /i.test(s) && !/for update|ws_model|ws_event/i.test(s),
        ),
      );
      return {
        result,
        reads: statements.length,
        projections: statements.filter((s) => /left\(.*"body"/i.test(s)).length,
      };
    } finally {
      ctx.db.session.logger = prior;
    }
  });
}

test("Only the owner can expand the exact delivery, including a private reply and a forwarded source", async (t) => {
  const f = await fixture(t);
  const {
    first,
    last,
    decision: origin,
    destination,
  } = await f.chain("group_dm");
  const anchor = { channelId: last, threadId: destination.id };
  const reply = await f.call("thread.create", {
    channelId: last,
    parentThreadId: destination.id,
    visibility: "private",
    body: "# **Start** at four.\nSecond line must not appear.",
  });
  const { composition, cursor } = await f.call("context.assemble", anchor);
  const ids = composition.threadIds;
  assert.ok(ids.includes(origin.id) && ids.includes(reply.id));
  const { run, request, proof } = await complete(
    f,
    anchor,
    cursor.accessId,
    ids,
  );
  const read = () => f.call("agentRun.get", request);
  const allow = await read();
  assert.equal(allow.contextAccessAllowed, true);
  assert.deepEqual(
    allow.contextSources.map((s) => s.threadId),
    ids,
  );
  assert.deepEqual(
    allow.contextSources.find((s) => s.threadId === reply.id),
    {
      threadId: reply.id,
      author: "Owner",
      preview: "Start at four.",
      private: true,
    },
  );
  assert.doesNotMatch(
    JSON.stringify(allow),
    /Second line|accessId|channelId|contextText/,
  );
  assert.deepEqual(await f.call("agentRun.get", proof), decision(true));
  assert.equal((await measured(f, proof)).projections, 0);
  assert.deepEqual(
    await f.invoke(f.member, "agentRun.get", request),
    decision(false),
  );
  for (const patch of [
    { channelId: first },
    { runId: randomUUID() },
    { accessId: randomUUID() },
    { threadId: origin.id },
  ]) {
    const bad = {
      ...request,
      checkContextAccess: { ...request.checkContextAccess, ...patch },
    };
    assert.deepEqual(await f.call("agentRun.get", bad), decision(false));
    assert.equal((await measured(f, bad)).projections, 0);
  }
  assert.deepEqual(
    await f.call("agentRun.get", { ...request, answerId: randomUUID() }),
    decision(false),
  );
  await f.call("thread.publish", { threadId: run.root, scope: "with_replies" });
  for (const who of [f.owner, f.member]) {
    const ordinary = await f.invoke(who, "agentRun.get", {
      answerId: run.answerId,
    });
    assert.doesNotMatch(
      JSON.stringify(ordinary),
      /contextSources|contextAccessAllowed|accessId|Start at four|ferry/,
    );
  }
  assert.deepEqual(
    await f.invoke(f.member, "agentRun.get", request),
    decision(false),
  );
  await f.db
    .delete(channelMembers)
    .where(
      and(
        eq(channelMembers.channelId, first),
        eq(channelMembers.userId, f.owner.id),
      ),
    );
  assert.deepEqual(await read(), decision(false));
  assert.equal((await measured(f, request)).projections, 0);
  await f.db
    .insert(channelMembers)
    .values({ channelId: first, userId: f.owner.id });
  assert.deepEqual(await read(), allow);
  await f.call("thread.delete", { threadId: origin.id });
  assert.deepEqual(await read(), decision(false));
  assert.equal((await measured(f, request)).projections, 0);
});

test("Masked links, shortened input and edited evidence use only the current post, never notes or tool dependencies", async (t) => {
  const f = await fixture(t);
  const channelId = await f.channel("Planning");
  const other = await f.channel("Restricted", "group_dm");
  const hidden = await f.post(other, "Protected material");
  await f.db
    .delete(channelMembers)
    .where(
      and(
        eq(channelMembers.channelId, other),
        eq(channelMembers.userId, f.owner.id),
      ),
    );
  const target = await f.post(
    channelId,
    "Compare [Silk](channel://" +
      other +
      ") and [Linen][h].\n\n[h]: thread://" +
      hidden.id,
  );
  const reply = await f.post(
    channelId,
    "Inspect [Secret][q]\n\n" +
      "X".repeat(700) +
      "\n\n[q]: thread://" +
      hidden.id,
    target.id,
  );
  const anchor = { channelId, threadId: target.id };
  const edit = (summary) =>
    f.call("context.editThread", {
      threadId: target.id,
      part: "preceding",
      summary,
    });
  await edit("Edited body instruction");
  const { composition, cursor } = await f.call("context.assemble", anchor);
  const outsider = await f.post(channelId, "Not delivered");
  const { request, run } = await complete(
    f,
    anchor,
    cursor.accessId,
    composition.threadIds,
  );
  const versions = await f.as(f.owner, (ctx) =>
    sourceVersions(ctx, [outsider.id]),
  );
  await f.db
    .update(contextBindings)
    .set({ toolVersions: [...versions] })
    .where(eq(contextBindings.runId, run.binding.runId));
  request.checkContextAccess.sourceThreadIds = [
    reply.id,
    hidden.id,
    outsider.id,
    randomUUID(),
    `preceding:${target.id}`,
    target.id,
    reply.id,
  ];
  const read = () => f.call("agentRun.get", request);
  const allowed = await read();
  assert.equal(allowed.contextAccessAllowed, true);
  assert.deepEqual(
    allowed.contextSources.map((p) => p.threadId),
    [reply.id, target.id],
  );
  assert.equal(
    allowed.contextSources[1].preview,
    "Compare Private conversation and Private conversation.",
  );
  assert.doesNotMatch(
    JSON.stringify(allowed),
    /Silk|Linen|Secret|Edited body|Not delivered|Protected material/,
  );
  assert.ok(!JSON.stringify(allowed).includes(hidden.id));
  await edit("Replacement body instruction");
  assert.deepEqual(await read(), decision(false));
  assert.equal((await measured(f, request)).projections, 0);
});

test("One bounded projection for 1, 100 and 4096 distinct posts across direct channels", async (t) => {
  const f = await fixture(t);
  const [workspace] = await f.db.select().from(workspaces);
  const channelId = await f.channel("Archive");
  const root = await f.post(channelId, "Check the archive");
  const anchor = { channelId, threadId: root.id };
  const groups = Array.from({ length: 100 }, () => randomUUID());
  await f.db.insert(channels).values(
    groups.map((id) => ({
      id,
      workspaceId: workspace.id,
      creatorId: f.owner.id,
      name: "Room",
      type: "group_dm",
    })),
  );
  await f.db
    .insert(channelMembers)
    .values(groups.map((id) => ({ channelId: id, userId: f.owner.id })));
  const ids = Array.from({ length: 4096 }, (_, i) =>
    i ? randomUUID() : "legacy-archived-post",
  );
  for (let i = 0; i < ids.length; i += 256) {
    await f.db.insert(threads).values(
      ids.slice(i, i + 256).map((id, j) => ({
        id,
        rootId: id,
        path: [],
        authorId: f.member.id,
        isPrivate: false,
        publishedAt: new Date().toISOString(),
        channelId: groups[(i + j) % groups.length],
        body: `Archive ${i + j}\n${"long ".repeat(i + j < 100 ? 2000 : 4)}`,
      })),
    );
  }
  const records = [];
  for (const n of [1, 100, 4096]) {
    const list = ids.slice(0, n).reverse();
    const accessId = await f.as(f.owner, (ctx) =>
      rememberContextAccess(ctx, anchor, list),
    );
    const { request } = await complete(f, anchor, accessId, list);
    const before = await f.db.select().from(contextAccess);
    const started = performance.now();
    const result = await f.call("agentRun.get", request);
    const ms = Math.round(performance.now() - started);
    assert.deepEqual(
      result.contextSources.map((s) => s.threadId),
      list,
    );
    for (const [i, p] of result.contextSources.entries()) {
      assert.equal(p.author, "Member");
      assert.equal(p.private, false);
      assert.equal(p.preview, `Archive ${n - i - 1}`);
    }
    const { reads, projections } = await measured(f, request);
    assert.equal(projections, 1);
    assert.deepEqual(await f.db.select().from(contextAccess), before);
    records.push({
      n,
      ms,
      reads,
      projections,
      bytes: Buffer.byteLength(JSON.stringify(result)),
    });
    if (n === 4096) {
      await assert.rejects(
        f.call("agentRun.get", {
          ...request,
          checkContextAccess: {
            ...request.checkContextAccess,
            sourceThreadIds: [...list, randomUUID()],
          },
        }),
        { code: "invalid_input" },
      );
      await f.db
        .update(threads)
        .set({ body: "Revised material" })
        .where(eq(threads.id, ids[7]));
      assert.deepEqual(await f.call("agentRun.get", request), decision(false));
      assert.equal((await measured(f, request)).projections, 0);
      await f.db
        .update(members)
        .set({ active: false })
        .where(eq(members.id, f.owner.id));
      assert.deepEqual((await measured(f, request)).result, decision(false));
    }
  }
  t.diagnostic(JSON.stringify(records));
  assert.equal(records[0].reads, records[1].reads);
  assert.ok(records[2].reads <= records[0].reads + 2);
});
