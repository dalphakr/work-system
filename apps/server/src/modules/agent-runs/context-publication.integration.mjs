import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import test from "node:test";
import { workspaces } from "@work-system/db/schema/account";
import { channelContexts } from "@work-system/db/schema/context";
import { channels, threads } from "@work-system/db/schema/conversations";
import { eq, sql } from "drizzle-orm";
import { postId } from "../../../../local/src/post-id.ts";
import { loadPosts } from "../context/data.ts";
import { version } from "../context/memory-sources.ts";
import { allowed, cloud, fixture } from "./context-access.fixture.mjs";

test("An ordinary Cloud decision stays bound across a repeat read and until publication", async (t) => {
  const f = await fixture(t);
  const agent = await cloud(f);
  const ch = await f.channel("Public decision");
  const root = await f.post(ch, "Choose FREESIA for the display");
  const single = await agent.ask(ch, root.id);
  const repeat = await agent.ask(ch, root.id);
  for (const id of [single, repeat])
    assert.match((await agent.read(id)).context, /FREESIA/);
  await f.call("thread.update", {
    threadId: root.id,
    body: "Updated to MAPLE",
  });
  assert.match((await agent.read(repeat)).context, /MAPLE/);
  const results = [];
  for (const id of [single, repeat])
    results.push(
      await agent.reply(id, "Use FREESIA").then(
        () => "posted",
        (e) => e.code,
      ),
    );
  const fresh = await agent.ask(ch, root.id);
  const current = await agent.read(fresh);
  const other = await f.channel("Another channel");
  const unrelated = await f.post(other, "Separate job");
  await f.call("thread.update", {
    threadId: unrelated.id,
    body: "Unrelated revision",
  });
  const answer = await agent.reply(fresh, "Current choice MAPLE");
  const publicBefore = (await f.denied([answer.id], "public", f.member)).size;
  await f.call("thread.update", {
    threadId: root.id,
    body: "Final choice ASH",
  });
  const later = await f.invoke(f.member, "context.assemble", {
    channelId: ch,
    threadId: root.id,
  });
  const publicAfter = (await f.denied([answer.id], "public", f.member)).size;
  t.diagnostic(
    JSON.stringify({
      results,
      publicBefore,
      publicAfter,
      staleInCurrent: current.context.includes("FREESIA"),
      staleInLater: later.context.includes("MAPLE"),
    }),
  );
  assert.deepEqual(results, ["context_changed", "context_changed"]);
  assert.equal(publicBefore, 0);
  assert.equal(publicAfter, 1);
  assert.doesNotMatch(current.context, /FREESIA/);
  assert.match(later.context, /Final choice ASH/);
  assert.doesNotMatch(later.context, /MAPLE|FREESIA/);
});

test("A Cloud mention covers delivered previews and generated evidence without absorbing later activity", async (t) => {
  const f = await fixture(t);
  const agent = await cloud(f);
  const channelId = await f.channel("Price list");
  const parent = await f.post(channelId, "Which rate applies?");
  const source = await f.post(channelId, "Previewed rate AZURE");
  const preview = await agent.ask(channelId, parent.id);
  const seen = await agent.read(preview);
  assert.match(seen.context, /Previewed rate AZURE/);
  const unrelated = await f.post(
    channelId,
    "Unrelated event that arrived after assembly",
  );
  await f.call("thread.update", { threadId: unrelated.id, body: "Later edit" });
  const accepted = await agent.reply(preview, "Approved AZURE");
  assert.equal((await f.denied([accepted.id], "public", f.member)).size, 0);
  const stale = await agent.ask(channelId, parent.id);
  assert.match((await agent.read(stale)).context, /Previewed rate AZURE/);
  await f.call("thread.update", {
    threadId: source.id,
    body: "Use PEARL for the rate",
  });
  await assert.rejects(agent.reply(stale, "Wrong rate"), {
    code: "context_changed",
  });
  await assert.rejects(agent.reply(preview, "Repeat"), {
    code: "context_changed",
  });
  assert.deepEqual(await f.denied([accepted.id]), new Set([accepted.id]));
  const [{ sequence }] = await f.db.select().from(workspaces);
  const [channel] = await f.db
    .select()
    .from(channels)
    .where(eq(channels.id, channelId));
  const [post] = await f.as(f.owner, (ctx) =>
    loadPosts(ctx, channel, { ids: [source.id] }),
  );
  // Seed a valid automatic projection, covering the earlier event window.
  await f.db.insert(channelContexts).values({
    channelId,
    summary: "Selected decision PEARL",
    sourceIds: [source.id],
    memory: {
      versions: [version(post)],
      facts: [
        {
          id: source.id,
          at: post.createdAt,
          kind: "Decision",
          quote: "Use PEARL for the rate",
        },
      ],
    },
    state: "ready",
    coveredSequence: sequence,
    coveredUntil: new Date(),
  });
  const summarized = await agent.ask(channelId, parent.id);
  const input = await agent.read(summarized);
  assert.match(
    input.context,
    /<channel_context[^>]*>.*?PEARL.*?<\/channel_context>/s,
  );
  assert.doesNotMatch(input.context, /AZURE|Unrelated event/);
  await f.call("thread.update", {
    threadId: source.id,
    body: "Rate withdrawn",
  });
  await assert.rejects(agent.reply(summarized, "Use PEARL"), {
    code: "context_changed",
  });
});

test("A Cloud reply rolls back if a selected preview changes during the uncommitted insert", async (t) => {
  const f = await fixture(t);
  const channelId = await f.channel("Decision digest");
  const root = await f.post(channelId, "Prepare the briefing");
  const source = await f.post(channelId, "Pending review by Lia");
  const agent = await cloud(f);
  const request = await agent.ask(channelId, root.id);
  assert.match((await agent.read(request)).context, /Pending review by Lia/);
  // Force deterministic drift after the first guard and before onCreated.
  // Only this test database is affected. The entire write must roll back.
  await f.db.execute(sql`create function work_system_internal.replace_fixture_preview() returns trigger language plpgsql as $$
 begin
   update work_system_internal.threads set body='Late replacement' where channel_id=new.channel_id and body='Pending review by Lia';
   return new;
 end; $$`);
  await f.db.execute(sql`create trigger replace_fixture_preview before insert on work_system_internal.threads
   for each row when (new.author_cloud_agent_id is not null)
   execute function work_system_internal.replace_fixture_preview()`);
  await assert.rejects(agent.reply(request, "The reviewer is Lia"), {
    code: "context_changed",
  });
  const rows = await f.db
    .select({ id: threads.id, body: threads.body })
    .from(threads);
  assert.equal(
    rows.find((r) => r.id === source.id).body,
    "Pending review by Lia",
  );
  assert.ok(!rows.some((r) => r.body === "The reviewer is Lia"));
  await f.db.execute(
    sql`drop trigger replace_fixture_preview on work_system_internal.threads`,
  );
  const reply = await agent.reply(request, "The reviewer is Lia");
  assert.equal(reply.body, "The reviewer is Lia");
});

for (const restricted of [false, true]) {
  test(`Publishing three turns preserves unchanged answers with ${restricted ? "group-DM evidence" : "ordinary workspace evidence"}`, async (t) => {
    const f = await fixture(t);
    const guest = await f.joinReader();
    const { id: channelId } = await f.call("channel.create", {
      name: "Program proofs",
    });
    await f.call("channel.addMembers", {
      channelId,
      memberIds: [f.member.id, guest.id],
    });
    const from = restricted
      ? (
          await f.call("dm.createGroup", {
            memberIds: [f.member.id, guest.id],
            name: "Proofreaders",
          })
        ).id
      : channelId;
    const original = await f.post(
      from,
      "The theatre programme still needs approval.",
    );
    const base = restricted
      ? await f.share(original.id, channelId, "Check the programme locally.")
      : original;
    const anchor = { channelId, threadId: base.id };
    const root = postId();
    const prompts = [
      "Choose the first size.",
      "Consider the correction.",
      "Name the final reviewer.",
    ];
    const replies = [
      "First suggestion Folio.",
      "Corrected to Quarto.",
      "Hold printing for Ina.",
    ];
    let cursor;
    const answers = [];
    const read = (threadId, who = f.owner, options = {}) =>
      f.invoke(who, "context.assemble", { threadId, ...options });
    const next = () =>
      read(base.id, f.owner, {
        cursor,
        excludeThreadIds: [root],
        replayAnswerIds: [...answers],
      });
    for (const [i, body] of prompts.entries()) {
      await f.call("thread.syncPrivate", {
        id: i ? postId() : root,
        revision: 1,
        channelId,
        kind: i ? "prompt" : "thread",
        parentThreadId: i ? root : base.id,
        ...(i && { aiThreadId: root }),
        body,
      });
      const staged = await next();
      assert.deepEqual(staged.unavailableAnswerIds, []);
      assert.equal(staged.composition.mode, i ? "delta" : "full");
      cursor = staged.cursor;
      assert.equal(await allowed(f, anchor, cursor), true);
      const keys = {
        runId: postId(),
        deviceKey: randomBytes(32).toString("hex"),
      };
      const answerId = postId();
      await f.call("agentRun.bind", {
        ...keys,
        answerId,
        threadId: root,
        harness: "codex",
        agentName: "Reviewer",
        deviceName: "Test",
        startedAt: new Date().toISOString(),
      });
      await f.call("agentRun.update", {
        ...keys,
        contextAccessId: cursor.accessId,
        updateSeq: 1,
      });
      await f.call("agentRun.update", {
        ...keys,
        contextAccessId: cursor.accessId,
        updateSeq: 2,
        body: replies[i],
        state: "completed",
      });
      answers.push(answerId);
    }
    const hits = (text) => replies.filter((r) => text.includes(r));
    const visible = async (id, who, options) =>
      hits((await read(id, who, options)).context);
    assert.deepEqual(await visible(root), replies);
    await assert.rejects(read(root, f.member), { code: "not_found" });
    const prior = await read(base.id, f.member);
    await f.call("thread.publish", {
      threadId: root,
      scope: "with_replies",
      includeWorkLogs: false,
    });
    const messages = (
      await f.invoke(f.member, "thread.listReplies", { threadId: root })
    ).threads;
    assert.deepEqual(
      messages.map((m) => m.body),
      [replies[0], prompts[1], replies[1], prompts[2], replies[2]],
    );
    const replay = await next();
    const owner = await visible(root);
    const reader = await visible(root, f.member);
    const delta = await visible(base.id, f.member, { cursor: prior.cursor });
    const child = await f.post(channelId, "Who reviews the proof?", root);
    const descendant = await visible(child.id, f.member);
    const forwarded = await f.share(
      root,
      await f.channel("Repeat"),
      "Check the decision.",
    );
    const reshare = await visible(forwarded.id, f.member);
    const dot = await cloud(f);
    const bot = hits((await dot.read(await dot.ask(channelId, root))).context);
    t.diagnostic(
      JSON.stringify({
        restricted,
        owner,
        reader,
        delta,
        descendant,
        reshare,
        bot,
        denied: replay.unavailableAnswerIds.length,
      }),
    );
    assert.deepEqual(replay.unavailableAnswerIds, []);
    assert.equal(await allowed(f, anchor, cursor), true);
    for (const route of [owner, reader, delta, descendant, reshare])
      assert.deepEqual(route, replies);
    assert.deepEqual(bot, restricted ? [] : replies);
    for (const [i, id] of answers.entries()) {
      const page = await f.invoke(f.member, "context.getThread", {
        threadId: id,
        excerpt: { limit: 250 },
      });
      assert.equal(page.excerpt.text, replies[i]);
    }
    if (restricted) {
      await f.invoke(f.member, "channel.leave", { channelId: from });
      assert.deepEqual(await visible(root, f.member), []);
      assert.deepEqual(await visible(root, guest), replies);
      assert.deepEqual(await visible(root), replies);
      await f.call("channel.addMembers", {
        channelId: from,
        memberIds: [f.member.id],
      });
      assert.deepEqual(await visible(root, f.member), replies);
    } else {
      await f.call("thread.update", {
        threadId: answers[0],
        body: "First answer revised after release.",
      });
      assert.deepEqual(await f.denied(answers), new Set(answers.slice(1)));
      assert.equal(await allowed(f, anchor, cursor), false);
      assert.deepEqual(await visible(root, f.member), []);
    }
    await f.call("thread.update", {
      threadId: original.id,
      body: "Programme withdrawn.",
    });
    assert.deepEqual(await f.denied(answers), new Set(answers));
    assert.deepEqual(await visible(root, f.member), []);
  });
}
