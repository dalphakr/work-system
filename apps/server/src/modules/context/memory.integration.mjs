import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openDatabase } from "@work-system/db/connection";
import {
  members,
  modelUsage,
  user,
  workspaces,
} from "@work-system/db/schema/account";
import { contextBindings } from "@work-system/db/schema/agent-context-access";
import {
  channelContexts,
  contextSegments,
  threadContexts,
} from "@work-system/db/schema/context";
import {
  channelMembers,
  channels,
  threads,
} from "@work-system/db/schema/conversations";
import { eq, sql } from "drizzle-orm";
import { makeRegistry } from "../../commands.js";
import { context } from "../../context.js";
import { rememberContextAccess } from "../agent-runs/context-access.ts";
import { postThread } from "../conversations/threads.js";
import { cachedChannel, loadPosts } from "./data.js";
import { candidates } from "./grounded-memory.js";
import { refreshPending } from "./jobs.js";
import { version } from "./memory-sources.js";
import { segmentSummaries } from "./segments.js";
import { bodySummary, covered, threadSummaries } from "./summaries.js";

test("versioned public context memory", { timeout: 180000 }, async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "ws memory "));
  const old = process.env.WORK_SYSTEM_DATA_DIR;
  process.env.WORK_SYSTEM_DATA_DIR = dir;
  const prompts = [];
  let onRequest, hookError;
  let failure = false;
  let plain = false;
  const provider = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const prompt = JSON.parse(Buffer.concat(chunks).toString()).messages[0]
      .content;
    prompts.push(prompt);
    const hook = onRequest;
    onRequest = undefined;
    try {
      await hook?.();
    } catch (error) {
      hookError = error;
    }
    res.writeHead(failure ? 503 : 200, { "content-type": "application/json" });
    res.end(
      JSON.stringify({
        choices: [
          {
            message: {
              content: plain
                ? "An unsupported decision invented by the provider."
                : JSON.stringify({
                    keep: [1, 0, 98765432],
                    text: "Unsupported fabricated claim.",
                  }),
            },
          },
        ],
        usage: { prompt_tokens: 5, completion_tokens: 2 },
      }),
    );
  });
  let connection;
  t.after(async () => {
    await connection?.close();
    await new Promise((done) => provider.close(done));
    await rm(dir, { recursive: true, force: true });
    if (old === undefined) delete process.env.WORK_SYSTEM_DATA_DIR;
    else process.env.WORK_SYSTEM_DATA_DIR = old;
  });
  await new Promise((done) => provider.listen(0, "127.0.0.1", done));
  connection = await openDatabase(dir);
  const db = connection.db;
  const reg = makeRegistry();
  const [workspace] = await db
    .insert(workspaces)
    .values({ name: "Synthetic memory" })
    .returning();
  const actor = {
    workspaceId: workspace.id,
    memberId: randomUUID(),
    role: "owner",
  };
  await db.insert(user).values({
    id: actor.memberId,
    name: "Example",
    email: "fixture@example.test",
  });
  await db.insert(members).values({
    id: actor.memberId,
    workspaceId: workspace.id,
    role: actor.role,
  });
  const run = (fn) => db.transaction((tx) => fn(context(tx, actor)));
  const call = (name, input) =>
    run((ctx) => reg.commands.get(name).run(input, ctx));
  const make = async (type = "workspace") => {
    const [channel] = await db
      .insert(channels)
      .values({
        id: randomUUID(),
        name: randomUUID(),
        workspaceId: workspace.id,
        creatorId: actor.memberId,
        type,
      })
      .returning();
    await db
      .insert(channelMembers)
      .values({ channelId: channel.id, userId: actor.memberId });
    return channel;
  };
  const post = (channel, body, extra = {}) =>
    run((ctx) => postThread(ctx, { channelId: channel.id, body, ...extra }));
  const replies = async (parent, count, body) => {
    const start = Date.now();
    await db.insert(threads).values(
      Array.from({ length: count }, (_, i) => {
        const at = new Date(start + i).toISOString();
        return {
          id: randomUUID(),
          channelId: parent.channelId,
          rootId: parent.id,
          parentThreadId: parent.id,
          path: [parent.id],
          authorId: actor.memberId,
          isPrivate: false,
          createdAt: at,
          publishedAt: at,
          body: body(i),
        };
      }),
    );
  };
  const load = (ch, id) =>
    run((ctx) => loadPosts(ctx, ch, { rootIds: [id], publicOnly: true }));
  const summarize = (rows, plan) =>
    run(async (ctx) => {
      const root = rows.find((p) => p.parentId === null);
      return (
        await threadSummaries(ctx, rows, [root], Date.now() + 20000, plan)
      ).get(root.id);
    });
  const ranges = (anchor, posts, deadline = Date.now() + 20000) =>
    run((ctx) => segmentSummaries(ctx, anchor, posts, deadline));
  const saved = async (id) =>
    (
      await db
        .select()
        .from(threadContexts)
        .where(eq(threadContexts.threadId, id))
    )[0];
  const stored = async (id) =>
    (
      await db
        .select()
        .from(channelContexts)
        .where(eq(channelContexts.channelId, id))
    )[0];
  await call("workspace_model.set", {
    modelId: "fixture",
    alias: "Memory",
    apiKey: "synthetic-memory",
    baseUrl: `http://127.0.0.1:${provider.address().port}/v1`,
  });

  await t.test(
    "one bounded call for 1,008 replies, exact reusable ranges and revision-local work",
    async () => {
      const ch = await make();
      const root = await post(ch, "Anchor");
      await replies(
        root,
        1008,
        (i) =>
          [
            "Goal: publish a catalogue.",
            "Never upload the signing key.",
            "Decision: choose amber.",
            "Proposal: choose green.",
          ][i] ??
          (i === 900
            ? "Changed from amber to violet."
            : i === 1007
              ? "Pending: confirm the cover."
              : `Line ${i} ${"x".repeat(512)}`),
      );
      const rows = await load(ch, root.id);
      const anchor = rows.find((p) => p.id === root.id);
      const subset = rows.filter((p) => p.id !== root.id);
      const start = prompts.length;
      await summarize(rows, { bodyIds: new Set(), followingIds: new Set() });
      assert.equal(prompts.length, start);
      const first = await summarize(rows);
      assert.equal(prompts.length, start + 1);
      assert.ok(prompts.at(-1).length < 48000);
      assert.equal(first.coveredIds.length, 1008);
      assert.equal(first.followingMemory.versions.length, 1008);
      assert.ok(first.followingSummary.length <= 3000);
      for (const quote of [
        "publish a catalogue",
        "Never upload",
        "choose amber",
        "Proposal: choose green",
        "amber to violet",
        "confirm the cover",
      ])
        assert.ok(first.followingSummary.includes(quote), quote);
      assert.doesNotMatch(first.followingSummary, /Unsupported fabricated/);
      assert.ok(covered(first, subset));
      assert.equal(covered(first, subset.slice(1)), false);
      const leaves = await db
        .select()
        .from(contextSegments)
        .where(eq(contextSegments.rootId, root.id));
      assert.equal(leaves.length, 42);
      assert.equal(leaves.flatMap((l) => l.ids).length, 1008);
      const byId = new Map(subset.map((p) => [p.id, p]));
      for (const leaf of leaves) {
        assert.deepEqual(
          leaf.memory.versions,
          leaf.ids.map((id) => version(byId.get(id))),
        );
        assert.ok(leaf.memory.facts.every((f) => leaf.ids.includes(f.id)));
      }
      const chosen = subset.slice(24, 96);
      const reused = await ranges(anchor, chosen);
      assert.deepEqual(
        reused.flatMap((r) => r.ids),
        chosen.map((p) => p.id),
      );
      assert.equal(prompts.length, start + 1);
      assert.doesNotMatch(JSON.stringify(reused), /signing key|catalogue/);
      const revised = chosen[30];
      await db
        .update(threads)
        .set({ syncRevision: 2 })
        .where(eq(threads.id, revised.id));
      const current = await load(ch, root.id);
      assert.ok(!covered(first, current));
      assert.deepEqual(await ranges(anchor, chosen), []);
      assert.equal(prompts.length, start + 1);
      const rebuilt = await summarize(current);
      assert.equal(prompts.length, start + 2);
      assert.notEqual(rebuilt.followingHash, first.followingHash);
      assert.ok(prompts.at(-1).includes(revised.id));
      assert.ok(!prompts.at(-1).includes(chosen[0].id));
      const omitted = chosen[1];
      const narrow = chosen.slice(0, 24).filter((p) => p.id !== omitted.id);
      const partial = await ranges(anchor, narrow);
      assert.ok(partial.length);
      assert.ok(!JSON.stringify(partial).includes(omitted.id));
      assert.ok(!prompts.at(-1).includes(omitted.id));
      await db
        .update(contextSegments)
        .set({ createdAt: new Date(0) })
        .where(eq(contextSegments.rootId, root.id));
      assert.deepEqual(await ranges(anchor, narrow, 0), []);
      const beforeExpiry = prompts.length;
      await ranges(anchor, narrow);
      assert.equal(prompts.length, beforeExpiry + 1);
      t.diagnostic(
        `1,008 replies, 42 ranges, first provider input ${prompts[start].length} characters. One initial call, zero for a subrange hit, one after revision.`,
      );
    },
  );

  await t.test(
    "body, Earlier and incremental discussion edits survive model refresh and concurrent user saves",
    async () => {
      const ch = await make();
      const root = await post(
        ch,
        `Goal: compare reader behavior.\n${"p".repeat(96000)}\nNever publish the draft.`,
      );
      const threadId = root.id;
      await replies(root, 32, (i) =>
        i === 0 ? "Decision: bind with linen." : `Reply ${i}`,
      );
      const initial = await load(ch, threadId);
      const start = prompts.length;
      const body = await summarize(initial, { followingIds: new Set() });
      assert.equal(prompts.length, start + 1);
      assert.equal(body.followingSummary, null);
      assert.match(body.bodySummary, /reader behavior/);
      assert.match(body.bodySummary, /Never publish/);
      assert.ok(body.bodySummary.length <= 2000);
      const before = await summarize(initial);
      assert.equal(prompts.length, start + 2);
      assert.match(before.followingSummary, /linen/);
      const edit = (part, summary) =>
        call("context.editThread", { threadId, part, summary });
      const note = "Manual body, keep the proof page.";
      const manual = "Manual discussion, preserve labels.";
      await edit("body", note);
      await edit("following", manual);
      await edit("preceding", "Manual Earlier.");
      await replies(root, 20, (i) => `Tail ${i}`);
      const unchanged = await summarize(await load(ch, threadId));
      assert.equal(unchanged.followingSummary, manual);
      assert.equal(prompts.length, start + 2);
      await post(ch, "Never overwrite the original plates.", {
        parentThreadId: threadId,
      });
      const merged = await summarize(await load(ch, threadId));
      assert.equal(merged.coveredIds.length, 53);
      assert.equal(merged.followingManual.text, manual);
      assert.ok(merged.followingSummary.startsWith(manual));
      assert.match(merged.followingSummary, /original plates/);
      assert.equal(merged.followingEditedBy, actor.memberId);
      assert.doesNotMatch(prompts.at(-1), /Manual|bind with linen/);
      await replies(root, 21, (i) => `More ${i}`);
      onRequest = () => edit("following", "A concurrent explicit correction.");
      const latest = await summarize(await load(ch, threadId));
      assert.ifError(hookError);
      assert.equal(
        latest.followingSummary,
        "A concurrent explicit correction.",
      );
      assert.equal(
        (await saved(threadId)).followingManual.text,
        latest.followingSummary,
      );
      await call("thread.update", {
        threadId,
        body: "Revised public source. ".repeat(610),
      });
      const changed = await load(ch, threadId);
      assert.equal(
        bodySummary(
          latest,
          changed.find((p) => p.id === threadId),
        ),
        null,
      );
      const after = await summarize(changed);
      assert.equal(after.bodyManual.text, note);
      assert.equal(after.bodyEditedBy, null);
      assert.doesNotMatch(after.bodySummary, /proof page|compare reader/);
      assert.match(after.bodySummary, /Revised public/);
      assert.equal(after.preceding, "Manual Earlier.");
      assert.doesNotMatch(
        prompts.join(" "),
        /Manual Earlier|Manual body|Manual discussion|concurrent explicit/,
      );
      await call("context.editThread", { threadId, part: "body", reset: true });
      const reset = await saved(threadId);
      assert.equal(reset.bodyManual, null);
      assert.equal(reset.bodyMemory, null);
      assert.equal(reset.preceding, "Manual Earlier.");
    },
  );

  await t.test(
    "channel versions, edits, access checks, device export and an in-flight source revision",
    async () => {
      const ch = await make();
      const channelId = ch.id;
      const root = await post(ch, "Goal: pick an archival medium.");
      const old = await post(ch, "Approved: slate.");
      const refresh = () => call("context.refresh", { channelId });
      const read = () => run((ctx) => cachedChannel(ctx, [ch]));
      const exported = () =>
        call("cache.exportChannel", { channelId, limit: 10 });
      assert.equal((await refresh()).state, "ready");
      const initial = await stored(channelId);
      assert.deepEqual(new Set(initial.sourceIds), new Set([root.id, old.id]));
      assert.equal(initial.memory.versions.length, 2);
      assert.match((await read()).summary, /slate/);
      const cursor = (await exported()).cursor;
      await call("thread.update", {
        threadId: old.id,
        body: "Changed to quartz.",
      });
      assert.equal(await read(), null);
      assert.equal((await exported()).context, null);
      const changes = await call("cache.listChanges", {
        channelIds: [channelId],
        cursor,
      });
      assert.ok(
        changes.contexts.some(
          (c) => c.channelId === channelId && c.context === null,
        ),
      );
      await refreshPending(db, new Date());
      const revised = await read();
      assert.match(revised.summary, /quartz/);
      assert.doesNotMatch(revised.summary, /slate/);
      assert.notDeepEqual(initial.memory.versions, revised.memory.versions);
      const manual = "Human context. Keep exactly.";
      await call("context.editChannel", { channelId, summary: manual });
      await post(ch, "Pending: verify labels.");
      await refresh();
      const edited = await stored(channelId);
      assert.equal(edited.manual.text, manual);
      assert.equal(edited.editedBy, actor.memberId);
      assert.ok(edited.summary.startsWith(manual));
      assert.match(edited.summary, /verify labels/);
      const incoming = await post(ch, "Interim color coral.");
      onRequest = () =>
        call("thread.update", {
          threadId: incoming.id,
          body: "Changed to teal.",
        });
      await refresh();
      assert.ifError(hookError);
      const raced = await stored(channelId);
      assert.equal(raced.coveredSequence, edited.coveredSequence);
      assert.doesNotMatch(raced.summary, /coral/);
      await refresh();
      assert.match((await read()).summary, /teal/);
      await call("thread.delete", { threadId: old.id });
      assert.equal(await read(), null);
      await refresh();
      const afterDelete = await read();
      assert.doesNotMatch(afterDelete.summary, /quartz|slate|Human context/);
      assert.equal(afterDelete.manual, null);
      assert.equal((await stored(channelId)).manual.text, manual);
      assert.ok(!afterDelete.sourceIds.includes(old.id));
      assert.doesNotMatch(prompts.at(-1), /quartz|slate|Human context/);
    },
  );

  await t.test(
    "a new dependency invalidates even a previously public answer and its ancestor caches",
    async () => {
      const ch = await make();
      const original = await post(ch, "Original public note.");
      const answer = await post(
        ch,
        "<details><summary>Work summary</summary>\n\nSECRET_TRACE\n\n</details>\n\nAnswer with external evidence.",
        {
          parentThreadId: original.id,
          agentPostKind: "answer",
          authorAgent: "Example",
        },
      );
      await replies(original, 42, (i) => `History ${i}`);
      const posts = await load(ch, original.id);
      const old = await summarize(posts);
      await call("context.refresh", { channelId: ch.id });
      assert.ok((await stored(ch.id)).sourceIds.includes(answer.id));
      assert.ok(old.coveredIds.includes(answer.id));
      assert.ok(!prompts.join("").includes("SECRET_TRACE"));
      const external = await make();
      const outside = await post(external, "Protected source, never include.");
      const accessId = await run((ctx) =>
        rememberContextAccess(ctx, { channelId: ch.id }, [outside.id]),
      );
      assert.ok(accessId);
      await db
        .insert(contextBindings)
        .values({ answerId: answer.id, accessId });
      const count = prompts.length;
      assert.equal(await run((ctx) => cachedChannel(ctx, [ch])), null);
      const current = await load(ch, original.id);
      assert.ok(!current.some((row) => row.id === answer.id));
      assert.ok(!covered(old, current));
      const anchor = posts.find((p) => p.id === original.id);
      assert.deepEqual(
        await ranges(
          anchor,
          posts.filter((p) => p.id !== anchor.id),
        ),
        [],
      );
      await call("context.refresh", { channelId: ch.id });
      const next = await run((ctx) => cachedChannel(ctx, [ch]));
      assert.ok(!next.sourceIds.includes(answer.id));
      assert.doesNotMatch(next.summary, /external evidence|Protected source/);
      assert.doesNotMatch(
        prompts.slice(count).join(""),
        /external evidence|Protected source/,
      );
    },
  );

  await t.test(
    "incremental rollups retain original evidence alongside later decisions and proposals",
    async () => {
      const ch = await make();
      const root = await post(ch, "Index design");
      const goal = await post(ch, "Original goal: reduce shipping damage.", {
        parentThreadId: root.id,
      });
      const rule = await post(ch, "Never send documents to the printer.", {
        parentThreadId: root.id,
      });
      await replies(root, 32, (i) =>
        i === 3 ? "Approved: pine shelves." : `Discussion ${i}`,
      );
      let row = await summarize(await load(ch, root.id));
      const start = prompts.length;
      for (let round = 0; round < 3; round++) {
        await replies(root, 21, (i) =>
          i === 10
            ? [
                "Proposal: use spruce.",
                "Changed from pine to cedar.",
                "Pending: test shelf seven.",
              ][round]
            : `Notes ${round} ${i}`,
        );
        row = await summarize(await load(ch, root.id));
        assert.ok(row.followingSummary.includes(goal.id));
        assert.ok(row.followingSummary.includes(rule.id));
        assert.ok(row.followingSummary.length <= 3000);
      }
      assert.equal(prompts.length, start + 3);
      assert.doesNotMatch(
        prompts.slice(start).join(""),
        /shipping damage|documents to the printer/,
      );
      assert.match(row.followingSummary, /pine shelves/);
      assert.match(row.followingSummary, /Proposal.*spruce/);
      assert.match(row.followingSummary, /Change.*cedar/);
      assert.match(row.followingSummary, /Open.*shelf seven/);
    },
  );

  await t.test(
    "public-only policy, deadline, deletion, failure and revocation fail closed",
    async () => {
      const start = prompts.length;
      for (const type of ["dm", "group_dm", "self"]) {
        const channel = await make(type);
        const id = randomUUID();
        await db.insert(threads).values({
          id,
          channelId: channel.id,
          rootId: id,
          path: [],
          authorId: actor.memberId,
          isPrivate: false,
          body: "Direct-only text. ".repeat(800),
        });
        await summarize(await load(channel, id));
        await call("context.refresh", { channelId: channel.id });
      }
      assert.equal(prompts.length, start);
      const ch = await make();
      const anchor = await post(ch, "Root");
      await post(ch, "Never send private body.", {
        isPrivate: true,
        parentThreadId: anchor.id,
      });
      await replies(anchor, 36, (i) => `Public excerpt ${i}`);
      const original = await load(ch, anchor.id);
      const root = original.find((p) => p.id === anchor.id);
      const subset = original.filter((p) => p.id !== root.id);
      assert.deepEqual(await ranges(root, subset, Date.now() - 1), []);
      assert.deepEqual(
        await ranges(root, [...subset, { ...root, public: false }]),
        [],
      );
      assert.equal(prompts.length, start);
      failure = true;
      try {
        assert.deepEqual(await ranges(root, subset), []);
      } finally {
        failure = false;
      }
      const changed = subset[8];
      onRequest = () =>
        db
          .update(threads)
          .set({ isPrivate: true })
          .where(eq(threads.id, changed.id));
      assert.deepEqual(await ranges(root, subset), []);
      assert.ifError(hookError);
      assert.equal(
        (
          await db
            .select()
            .from(contextSegments)
            .where(eq(contextSegments.rootId, root.id))
        ).length,
        0,
      );
      const updated = await load(ch, root.id);
      assert.ok(!updated.some((p) => p.id === changed.id));
      await summarize(updated);
      assert.doesNotMatch(prompts.at(-1), new RegExp(changed.id));
      await call("context.refresh", { channelId: ch.id });
      assert.doesNotMatch(
        prompts.join(" "),
        /Never send private|Direct-only text/,
      );
      const before = await saved(root.id);
      await db
        .update(threads)
        .set({ syncRevision: sql`${threads.syncRevision}+1` })
        .where(eq(threads.id, subset[2].id));
      assert.ok(!covered(before, await load(ch, root.id)));
      assert.equal(await run((ctx) => cachedChannel(ctx, [ch])), null);
      const usage = await db.select().from(modelUsage);
      assert.ok(usage.length > 0);
      assert.ok(
        usage.every((row) => row.inputTokens === 5 && row.outputTokens === 2),
      );
    },
  );
  for (const format of ["json", "plain"]) {
    await t.test(
      `bounded full and partial reuse with ${format} responses at 40 and 1,024 replies`,
      async () => {
        plain = format === "plain";
        try {
          for (const count of [40, 1024]) {
            const channel = await make();
            const root = await post(channel, "Improve the repair queue.");
            await replies(root, count, (i) => {
              const signals = new Map([
                [2, "Choose the low rack."],
                [3, "Atypical: the eastern gate has a broken latch."],
                [6, "Never copy customer numbers."],
                [12, "The team proposed a fourth aisle. It was not approved."],
                [
                  17,
                  "We reversed the routing rule. Use the upper rack instead.",
                ],
                [count - 10, "Check the spare bins. All seventeen passed."],
                [count - 5, "Luis is reviewing the returns."],
                [count - 3, "Pending: collect the warehouse permit."],
                [count - 1, "Prepare a handover for the site lead."],
              ]);
              const entry = signals.get(i) ?? `Rack ${i} inspected.`;
              return (
                entry + "\n" + "Daily intake log for dry storage. ".repeat(18)
              );
            });
            const rows = await load(channel, root.id);
            const target = rows.at(-1);
            const start = prompts.length;
            const first = await call("context.assemble", {
              threadId: root.id,
              maxCharacters: 4096,
            });
            const same = await call("context.assemble", {
              threadId: root.id,
              maxCharacters: 4096,
            });
            assert.equal(first.context, same.context);
            assert.equal(first.composition.summarizedThreadIds.length, count);
            assert.ok(first.context.length <= 4096);
            for (const phrase of [
              "low rack",
              "broken latch",
              "Never copy",
              "not approved",
              "upper rack",
              "spare bins",
              "seventeen passed",
              "Luis",
              "warehouse permit",
              "site lead",
            ])
              assert.ok(
                first.context.includes(phrase),
                `${format} ${count}: ${phrase}`,
              );
            assert.doesNotMatch(
              first.context,
              /invented by the provider|Unsupported fabricated/,
            );
            const partial = await call("context.assemble", {
              threadId: target.id,
            });
            assert.ok(partial.context.includes("broken latch"));
            assert.ok(partial.context.includes("low rack"));
            assert.equal(
              (partial.context.match(/<following summarized=/g) ?? []).length,
              1,
            );
            assert.ok(
              !partial.composition.summarizedThreadIds.includes(target.id),
            );
            assert.ok(partial.context.length < 8000);
            const selection = rows.slice(1, -3);
            const rangesOnly = await ranges(rows[0], selection);
            assert.equal(rangesOnly.length, 1);
            assert.deepEqual(
              rangesOnly[0].ids,
              selection.map((row) => row.id),
            );
            assert.ok(rangesOnly[0].text.length <= 3000);
            assert.ok(!rangesOnly[0].text.includes(target.id));
            assert.equal(prompts.length, start + 1);
            t.diagnostic(
              `${format} ${count} replies: full ${first.context.length}, selected ${partial.context.length}, prompt ${prompts[start].length} characters, one initial ranking request and zero on repeat or subset.`,
            );
          }
        } finally {
          plain = false;
        }
      },
    );
  }

  await t.test(
    "legacy automatic summaries without evidence stay unavailable when a DM audience changes, even without events",
    async () => {
      const peer = {
        workspaceId: actor.workspaceId,
        memberId: randomUUID(),
        role: "member",
      };
      await db.insert(user).values({
        id: peer.memberId,
        name: "Second reader",
        email: "reader@example.test",
      });
      await db.insert(members).values({
        id: peer.memberId,
        workspaceId: workspace.id,
        role: peer.role,
      });
      const asPeer = (name, input) =>
        db.transaction((tx) =>
          reg.commands.get(name).run(input, context(tx, peer)),
        );
      for (const kind of ["group_dm", "dm", "self", "workspace"]) {
        const ch = await make(kind);
        const channelId = ch.id;
        const count = prompts.length;
        await db.insert(channelContexts).values({
          channelId,
          state: "ready",
          summary: "Unverified former discussion.",
        });
        assert.equal(await run((ctx) => cachedChannel(ctx, [ch])), null);
        const exported = await call("cache.exportChannel", {
          channelId,
          limit: 5,
        });
        assert.equal(exported.context, null);
        const changes = await call("cache.listChanges", {
          channelIds: [channelId],
          cursor: exported.cursor,
        });
        assert.equal(changes.cursor, exported.cursor);
        assert.deepEqual(changes.contexts, [{ channelId, context: null }]);
        if (kind === "group_dm") {
          const join = () =>
            db
              .insert(channelMembers)
              .values({ channelId, userId: peer.memberId });
          await join();
          const read = () => asPeer("context.getChannel", { channelId });
          assert.equal((await read()).summary, "");
          assert.equal(
            (await asPeer("cache.exportChannel", { channelId, limit: 5 }))
              .context,
            null,
          );
          await call("context.editChannel", {
            channelId,
            summary: "Authored for the current room.",
          });
          assert.equal(
            (await read()).summary,
            "Authored for the current room.",
          );
          await db
            .delete(channelMembers)
            .where(eq(channelMembers.userId, peer.memberId));
          await assert.rejects(read(), (e) => e.code === "not_found");
          const denied = await asPeer("cache.listChanges", {
            channelIds: [channelId],
            cursor: exported.cursor,
          });
          assert.deepEqual(denied.revokedChannelIds, [channelId]);
          assert.deepEqual(denied.contexts, []);
          await join();
          assert.equal(
            (await read()).summary,
            "Authored for the current room.",
          );
        }
        assert.equal(prompts.length, count);
      }
    },
  );

  await t.test(
    "source revision or reclassification removes stale summaries without an event",
    async () => {
      const ch = await make();
      const channelId = ch.id;
      const input = { channelId, limit: 10 };
      const postId = (await post(ch, "The receipt arrived in March.")).id;
      await call("context.refresh", { channelId });
      const initial = await call("cache.exportChannel", input);
      assert.ok(initial.context.summary.includes("March"));
      await db
        .update(threads)
        .set({ body: "The receipt arrived in April." })
        .where(eq(threads.id, postId));
      const poll = await call("cache.listChanges", {
        channelIds: [channelId],
        cursor: initial.cursor,
      });
      assert.equal(poll.cursor, initial.cursor);
      assert.deepEqual(poll.contexts, [{ channelId, context: null }]);
      await call("context.refresh", { channelId });
      const updated = await call("cache.exportChannel", input);
      assert.match(updated.context.summary, /April/);
      assert.doesNotMatch(updated.context.summary, /March/);
      await db
        .update(threads)
        .set({ dataReviewRdbId: workspace.id })
        .where(eq(threads.id, postId));
      assert.equal((await call("cache.exportChannel", input)).context, null);
      const before = prompts.length;
      await call("context.refresh", { channelId });
      assert.doesNotMatch(prompts.slice(before).join(""), /April|March/);
    },
  );
  await t.test(
    "Korean and English denials stay distinct from acceptance and completed work",
    async () => {
      const examples = [
        ["Constraint", "조회 결과를 외장 드라이브에 옮기면 안 됩니다."],
        ["Constraint", "주소록을 이쪽에 첨부해선 안 돼요."],
        ["Constraint", "개인 번호를 공유해서는 안 됩니다."],
        ["Constraint", "검수가 끝나기 전에는 서버를 재시작하지 마세요."],
        ["Constraint", "발송 대상자 명단은 외부 반출 불가입니다."],
        ["Constraint", "You must not send client records."],
        ["Constraint", "Access is not permitted without permission."],
        ["Proposal", "전면 취소안은 검토만 했고 채택하지 않았습니다."],
        ["Proposal", "색상 변경을 제안했지만 승인되지 않았습니다."],
        ["Proposal", "If approved, we could switch to the other plan."],
        ["Unconfirmed", "배포 요청은 승인되지 않았습니다."],
        ["Unconfirmed", "주소 변경은 확정한 것이 아닙니다."],
        ["Unconfirmed", "아직 결정된 건 없습니다."],
        ["Unconfirmed", "품질 검증을 완료하지 못했습니다."],
        ["Unconfirmed", "It was never approved."],
        ["Unconfirmed", "The change has not yet been approved."],
        ["Unconfirmed", "The invoice wasn't verified."],
        ["Unconfirmed", "No decision has been made."],
        ["Unconfirmed", "The board declined the change."],
        ["Decision", "보관 위치는 지하 창고로 정했어요."],
        ["Decision", "심의 결과 예산을 확정했습니다."],
        ["Action", "Adopt a smaller archive box."],
      ];
      const channel = await make();
      const root = await post(channel, "Language review");
      await replies(root, examples.length, (i) => examples[i][1]);
      const posts = await load(channel, root.id);
      const facts = candidates(posts);
      for (const [kind, text] of examples)
        assert.equal(facts.find((f) => f.quote === text)?.kind, kind, text);
    },
  );

  await t.test(
    "narrow Korean handoff includes the prohibition, rejected suggestion and evidence after repeated replies",
    async () => {
      const channel = await make();
      const root = await post(
        channel,
        "자료 신청부터 배달까지 대기 시간을 이틀에서 하루로 줄입시다.",
      );
      const rule = "받는 분의 개인 연락처를 우편물에 인쇄하면 안 됩니다.";
      const proposal = "취소안은 검토만 했고 채택하지 않았습니다.";
      const result = "새 분류기를 시험했습니다. 18건 중 17건이 통과했습니다.";
      const texts = new Map([
        [3, rule],
        [8, proposal],
        [22, "접수처는 연구소로 정했어요."],
        [33, "변경 확정. 연구소 대신 지점 창구에서 접수합니다."],
        [67, result],
      ]);
      await replies(
        root,
        76,
        (i) => texts.get(i) ?? `보관함 ${i}번을 확인했습니다. 이상 없음.`,
      );
      const assembled = await call("context.assemble", {
        threadId: root.id,
        maxCharacters: 4096,
      });
      assert.ok(assembled.context.length <= 4096);
      assert.match(assembled.context, /Constraint .*인쇄하면 안 됩니다/);
      for (const phrase of texts.values())
        assert.ok(assembled.context.includes(phrase), phrase);
      assert.doesNotMatch(
        assembled.context,
        /Decision [^\n]*(?:취소안|채택하지|인쇄하면 안 됩니다)/,
      );
      const row = await saved(root.id);
      assert.equal(
        row.followingMemory.facts.find((f) => f.quote === rule).kind,
        "Constraint",
      );
      assert.equal(
        row.followingMemory.facts.find((f) => f.quote === proposal).kind,
        "Proposal",
      );
      const previous = await load(channel, root.id);
      const changed = previous.find((p) => p.body === rule);
      await call("thread.update", {
        threadId: changed.id,
        body: "개인 전화번호는 우편물과 발송 목록에 모두 기재하면 안 돼요.",
      });
      const fresh = await call("context.assemble", {
        threadId: root.id,
        maxCharacters: 4096,
        cursor: assembled.cursor,
      });
      assert.equal(fresh.composition.mode, "rebuild");
      assert.match(fresh.context, /기재하면 안 돼요/);
      assert.ok(!fresh.context.includes(rule));
    },
  );
  await t.test(
    "a channel ranking is reused for its branch without copying a linked private label",
    async () => {
      const channel = await make();
      const target = await post(channel, "Unpublished itinerary.", {
        isPrivate: true,
      });
      const root = await post(channel, "Publish only the route map.");
      await post(
        channel,
        `Use the atlas [Never include this link label](thread://${target.id})`,
        { parentThreadId: root.id },
      );
      for (let i = 0; i < 50; i++)
        await post(channel, `Map revision ${i} archived.`, {
          parentThreadId: root.id,
        });
      const from = prompts.length;
      await call("context.refresh", { channelId: channel.id });
      assert.equal(prompts.length, from + 1);
      const result = await call("context.assemble", { threadId: root.id });
      const cache = await stored(channel.id);
      const full = await saved(root.id);
      assert.equal(full.coveredIds.length, 51);
      assert.equal(cache.sourceIds.length, 52);
      assert.ok(result.context.includes("Use the atlas"));
      assert.equal(prompts.length, from + 1);
      for (const text of [
        prompts[from],
        cache.summary,
        full.followingSummary,
      ]) {
        assert.ok(!text.includes(target.id));
        assert.doesNotMatch(
          text,
          /Unpublished itinerary|Never include this link label/,
        );
      }
    },
  );
});
