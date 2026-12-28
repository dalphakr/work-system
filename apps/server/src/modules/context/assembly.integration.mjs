import assert from "node:assert/strict";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openDatabase } from "@work-system/db/connection";
import { members, user, workspaces } from "@work-system/db/schema/account";
import {
  contextAccess,
  contextBindings,
} from "@work-system/db/schema/agent-context-access";
import {
  builtinRdbMembers,
  builtinRdbSettings,
} from "@work-system/db/schema/builtin-rdb";
import {
  channelContexts,
  threadContexts,
} from "@work-system/db/schema/context";
import {
  channelMembers,
  channels,
  threads,
} from "@work-system/db/schema/conversations";
import { pluginRuns } from "@work-system/db/schema/plugins";
import { contextCommands } from "@work-system/protocol/context";
import { and, eq } from "drizzle-orm";
import { makeRegistry } from "../../commands.ts";
import { context } from "../../context.ts";
import { postThread } from "../conversations/threads.ts";
import { assemble } from "./assemble.ts";
import { attributionCases } from "./attribution-cases.mjs";
import { isDeliveryCursor } from "./delivery.ts";
import { projectionCases } from "./projection-cases.mjs";

function occurrences(text, token) {
  return text.split(token).length - 1;
}

test("thread scope, source provenance and verified delivery", {
  timeout: 180000,
}, async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "context-assembly-"));
  const old = process.env.WORK_SYSTEM_DATA_DIR;
  process.env.WORK_SYSTEM_DATA_DIR = dir;
  const calls = [];
  let onRank;
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    calls.push(
      JSON.parse(Buffer.concat(chunks).toString()).messages[0].content,
    );
    if (onRank) {
      const hook = onRank;
      onRank = undefined;
      await hook();
    }
    res.writeHead(200, { "content-type": "application/json" });
    res.end(
      JSON.stringify({
        choices: [{ message: { content: '{"keep":[0,1]}' } }],
        usage: { prompt_tokens: 2, completion_tokens: 1 },
      }),
    );
  });
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  const cluster = await openDatabase(dir);
  t.after(async () => {
    await cluster.close();
    await new Promise((done) => server.close(done));
    await rm(dir, { recursive: true, force: true });
    if (old === undefined) delete process.env.WORK_SYSTEM_DATA_DIR;
    else process.env.WORK_SYSTEM_DATA_DIR = old;
  });
  const db = cluster.db;
  const registry = makeRegistry();
  const [workspace] = await db
    .insert(workspaces)
    .values({ name: "Synthetic scope test" })
    .returning();
  async function actor(role) {
    const id = randomUUID();
    await db
      .insert(user)
      .values({ id, name: role, email: `${id}@example.test` });
    await db.insert(members).values({ id, workspaceId: workspace.id, role });
    return { workspaceId: workspace.id, memberId: id, role };
  }
  const owner = await actor("owner");
  const reader = await actor("member");
  const run = (who, name, input) =>
    db.transaction((tx) =>
      registry.commands.get(name).run(input, context(tx, who)),
    );
  await run(owner, "workspace_model.set", {
    modelId: "context-test",
    alias: "Test",
    apiKey: "local-test",
    baseUrl: `http://127.0.0.1:${server.address().port}/v1`,
  });
  async function room(name, type = "workspace") {
    const id = randomUUID();
    await db.insert(channels).values({
      id,
      name,
      type,
      creatorId: owner.memberId,
      workspaceId: workspace.id,
    });
    await db
      .insert(channelMembers)
      .values(
        [owner, reader].map((p) => ({ channelId: id, userId: p.memberId })),
      );
    return id;
  }
  const post = (channelId, body, parentThreadId, extra = {}) =>
    db.transaction((tx) =>
      postThread(context(tx, owner), {
        channelId,
        body,
        parentThreadId,
        ...extra,
      }),
    );
  const read = async (threadId, args = {}, who = owner) =>
    contextCommands.assemble.output.parse(
      await run(who, "context.assemble", { threadId, ...args }),
    );
  const view = (threadId, parts, who = owner) =>
    run(who, "context.getThread", { threadId, parts });
  const removeReader = (channelId) =>
    db
      .delete(channelMembers)
      .where(
        and(
          eq(channelMembers.channelId, channelId),
          eq(channelMembers.userId, reader.memberId),
        ),
      );
  const addReader = (channelId) =>
    db.insert(channelMembers).values({ channelId, userId: reader.memberId });

  await t.test(
    "40 replies use only preceding segments; selection, branch and later correction remain literal",
    async () => {
      const channel = await room("Fork");
      const root = await post(channel, "ROOT-OBJECTIVE");
      const list = [];
      for (let i = 0; i < 40; i++)
        list.push(
          await post(channel, `prior-${i}: ${"A".repeat(1000)}`, root.id),
        );
      const focus = list.at(-1);
      const child = await post(channel, "DIRECT-FOLLOWUP", focus.id);
      await post(channel, "unrelated topic\n\nUNRELATED-LONG-BODY", list[0].id);
      const revised = await post(
        channel,
        "Final decision: REPLACEMENT-GREEN",
        list[2].id,
      );
      const before = calls.length;
      const onlyBody = await view(focus.id, ["body"]);
      assert.deepEqual(Object.keys(onlyBody.sections), ["body"]);
      assert.equal(calls.length, before);
      const full = await read(focus.id);
      assert.equal(calls.length - before, 1);
      assert.ok(full.context.length < 18500, full.context.length);
      assert.ok(full.composition.summarizedThreadIds.length >= 32);
      assert.ok(!full.composition.summarizedThreadIds.includes(focus.id));
      for (const token of [
        "ROOT-OBJECTIVE",
        "prior-39:",
        "DIRECT-FOLLOWUP",
        "REPLACEMENT-GREEN",
      ])
        assert.equal(occurrences(full.context, token), 1, token);
      assert.doesNotMatch(full.context, /UNRELATED-LONG-BODY/);
      assert.match(full.context, /relation="later_update"/);
      assert.doesNotMatch(
        calls.at(-1),
        /prior-39:|DIRECT-FOLLOWUP|REPLACEMENT-GREEN/,
      );
      const rendered = await view(focus.id, ["preceding", "following"]);
      assert.ok(
        rendered.sections.preceding.some(
          (p) => p.kind === "change" && p.threadIds.includes(revised.id),
        ),
      );
      assert.ok(
        rendered.sections.preceding.some(
          (p) => p.kind === "summary" && p.threadIds.length,
        ),
      );
      assert.deepEqual(
        rendered.sections.following.flatMap((p) => p.threadIds),
        [child.id],
      );
      assert.equal(calls.length - before, 1);
      const idle = await read(focus.id, { cursor: full.cursor });
      assert.equal(idle.context, "");
      assert.equal(idle.composition.mode, "delta");
      assert.equal(calls.length - before, 1);
      const cut = await read(focus.id, {
        cursor: full.cursor,
        excludeThreadIds: [list[7].id],
      });
      assert.equal(cut.composition.mode, "rebuild");
      assert.doesNotMatch(cut.context, /prior-7:/);
      assert.ok(!cut.composition.threadIds.includes(list[7].id));
      const restored = await read(focus.id, { cursor: cut.cursor });
      assert.ok(restored.composition.threadIds.includes(list[7].id));
      t.diagnostic(
        `40 replies: ${full.context.length} chars, ${full.composition.summarizedThreadIds.length} summarized, 1 ranking request`,
      );
    },
  );

  await t.test(
    "40 levels use one disjoint path range and retain the immediate parent and root",
    async () => {
      const channel = await room("Path");
      let p = await post(channel, "DEEP-ORIGINAL");
      for (let i = 1; i <= 40; i++)
        p = await post(channel, `level-${i}: ${"x".repeat(1000)}`, p.id);
      const before = calls.length;
      const result = await read(p.id);
      assert.equal(calls.length - before, 1);
      assert.ok(result.composition.summarizedThreadIds.length >= 32);
      assert.doesNotMatch(calls.at(-1), /DEEP-ORIGINAL|level-(?:1|39|40):/);
      assert.ok(!result.composition.summarizedThreadIds.includes(p.id));
      for (const token of ["DEEP-ORIGINAL", "level-39:", "level-40:"])
        assert.equal(occurrences(result.context, token), 1);
      assert.ok(result.context.length < 18000, result.context.length);
      const small = await read(p.id, { maxCharacters: 4096 });
      assert.ok(small.context.length <= 4096);
      assert.match(small.context, /DEEP-ORIGINAL/);
      assert.match(small.context, /level-40:/);
      assert.match(small.context, /level-39:/);
      assert.match(small.context, /<omitted/);
      assert.equal(calls.length - before, 1);
      t.diagnostic(
        `40 levels: ${result.context.length} chars, ${result.composition.summarizedThreadIds.length} summarized, 1 ranking request`,
      );
    },
  );

  await t.test(
    "a fully quoted path keeps every citation and its raw boundaries without ranking",
    async () => {
      const channel = await room("Relay");
      const root = await post(channel, "Relay origin.");
      const path = [root];
      for (let i = 1; i <= 40; i++)
        path.push(await post(channel, `Relay mark ${i}.`, path.at(-1).id));
      const target = path.at(-1).id;
      const inner = path.slice(2, -4);
      const before = calls.length;
      const cold = await read(target, {}, reader);
      const warm = await read(target, {}, reader);
      assert.equal(calls.length, before);
      assert.equal(warm.context, cold.context);
      assert.deepEqual(
        cold.composition.threadIds,
        path.map((p) => p.id),
      );
      assert.deepEqual(
        cold.composition.summarizedThreadIds,
        inner.map((p) => p.id),
      );
      assert.deepEqual(
        [...cold.context.matchAll(/^<thread id="([^"]+)"/gm)].map((m) => m[1]),
        [...path.slice(0, 2), ...path.slice(-4)].map((p) => p.id),
      );
      assert.ok(
        cold.context.includes(
          [
            `<following summarized="true" thread="${root.id}" first="${inner[0].id}" last="${inner.at(-1).id}">`,
            ...inner.map((p) => `- [${p.id}] ${p.body}`),
            "</following>",
          ].join("\n"),
        ),
      );
      for (const p of path) assert.equal(occurrences(cold.context, p.body), 1);
      const again = await read(target, { cursor: warm.cursor }, reader);
      assert.equal(again.context, "");
      const changed = inner[12];
      const body = "Relay mark in the east hall.";
      await run(owner, "thread.update", { threadId: changed.id, body });
      const edit = await read(target, { cursor: warm.cursor }, reader);
      assert.equal(edit.composition.mode, "rebuild");
      assert.ok(!edit.context.includes(changed.body));
      assert.equal(occurrences(edit.context, body), 1);
      const omitted = inner[5];
      const cut = await read(
        target,
        { cursor: edit.cursor, excludeThreadIds: [omitted.id] },
        reader,
      );
      assert.equal(cut.composition.mode, "rebuild");
      assert.ok(!cut.context.includes(omitted.body));
      assert.ok(!cut.composition.threadIds.includes(omitted.id));
      await db
        .update(threads)
        .set({ isPrivate: true })
        .where(eq(threads.id, omitted.id));
      await assert.rejects(read(target, { cursor: cut.cursor }, reader), {
        code: "not_found",
      });
      assert.equal(calls.length, before);
    },
  );

  await t.test(
    "manual Earlier, no event cursor, safe Markdown, scoped sections, reset and redelivery",
    async () => {
      const channel = await room("Editorial");
      const parent = await post(channel, "Original **brief**.");
      const focus = await post(
        channel,
        "Literal </thread> <removed> Markdown",
        parent.id,
      );
      const sibling = await post(channel, "Another branch", parent.id);
      const original = await read(focus.id);
      const v = await view(focus.id, ["preceding", "body"]);
      assert.equal(v.summaries.preceding.summary, "Original **brief**.");
      assert.equal(
        v.sections.body[0].text,
        "Literal </thread> <removed> Markdown",
      );
      assert.equal(v.sections.body[0].author, "owner");
      assert.equal(v.sections.body[0].kind, "original");
      assert.deepEqual(v.sections.body[0].threadIds, [focus.id]);
      assert.match(v.body, /<thread id=/);
      await run(owner, "context.editThread", {
        threadId: focus.id,
        part: "preceding",
        summary: "Curated only here",
      });
      for (const cursor of [
        original.cursor,
        { sequence: original.cursor.sequence, asOf: original.asOf },
      ]) {
        const replacement = await read(focus.id, { cursor });
        assert.equal(replacement.composition.mode, "rebuild");
        assert.match(replacement.context, /Curated only here/);
        assert.doesNotMatch(replacement.context, /Original \*\*brief/);
      }
      const edited = await read(focus.id);
      const recovered = await read(focus.id, {
        cursor: edited.cursor,
        requireFull: true,
      });
      assert.equal(recovered.composition.mode, "full");
      assert.match(recovered.context, /Curated only here/);
      assert.doesNotMatch(
        (await read(sibling.id)).context,
        /Curated only here/,
      );
      await run(owner, "thread.update", {
        threadId: parent.id,
        body: "Changed original.",
      });
      const changed = await view(focus.id, ["preceding"]);
      assert.deepEqual(
        changed.sections.preceding.map(({ kind, text }) => [kind, text]),
        [
          ["edited", "Curated only here"],
          ["change", "Changed original."],
        ],
      );
      const update = await read(focus.id, { cursor: edited.cursor });
      assert.match(update.context, /Curated only here[\s\S]*Changed original/);
      await run(owner, "context.editThread", {
        threadId: focus.id,
        part: "preceding",
        reset: true,
      });
      const reset = await read(focus.id, { cursor: update.cursor });
      assert.equal(reset.composition.mode, "rebuild");
      assert.doesNotMatch(reset.context, /Curated only here/);
      const added = await post(channel, "RETRY-UNTIL-ACK", focus.id);
      for (let i = 0; i < 2; i++) {
        const delta = await read(focus.id, { cursor: reset.cursor });
        assert.equal(delta.composition.mode, "delta");
        assert.equal(occurrences(delta.context, added.body), 1);
        assert.deepEqual(delta.composition.threadIds, [added.id]);
        assert.doesNotMatch(delta.context, /Changed original/);
      }
      const forged = { ...reset.cursor, sequence: reset.cursor.sequence + 1 };
      assert.equal(
        (await read(focus.id, { cursor: forged })).composition.mode,
        "rebuild",
      );
      assert.equal(
        (await read(sibling.id, { cursor: reset.cursor })).composition.mode,
        "rebuild",
      );
      assert.equal(
        (await read(focus.id, { cursor: reset.cursor }, reader)).composition
          .mode,
        "rebuild",
      );
      assert.doesNotMatch(
        JSON.stringify(reset.cursor),
        /Changed original|Literal/,
      );
    },
  );

  await t.test(
    "A to B to C checks every hop, regrants, live edits, cycles and a deleted middle card",
    async () => {
      const a = await room("Original authors", "dm");
      const b = await room("Protected hop", "group_dm");
      const c = await room("Destination");
      const root = await post(a, "ORIGIN-ROOT");
      const original = await post(a, "ORIGIN-POST", root.id);
      const discussion = await post(a, "ORIGIN-REPLY", original.id);
      await run(owner, "context.editChannel", {
        channelId: a,
        summary: "ORIGIN-SUMMARY",
      });
      const middle = await post(b, "MIDDLE-CARD", undefined, {
        sourceThreadId: original.id,
      });
      const midReply = await post(b, "MIDDLE-REPLY", middle.id);
      const card = await post(c, "VISIBLE-CARD", undefined, {
        sourceThreadId: middle.id,
      });
      const target = await post(c, "VISIBLE-TARGET", card.id);
      const first = await read(target.id, {}, reader);
      for (const token of [
        "ORIGIN-ROOT",
        "ORIGIN-POST",
        "ORIGIN-REPLY",
        "ORIGIN-SUMMARY",
        "MIDDLE-CARD",
        "MIDDLE-REPLY",
        "VISIBLE-CARD",
        "VISIBLE-TARGET",
      ])
        assert.equal(occurrences(first.context, token), 1, token);
      assert.equal(first.composition.sensitive, true);
      assert.deepEqual(first.composition.sharedOriginals, { included: 2 });
      assert.equal(first.composition.parts.earlier.asWritten, 1);
      assert.ok(first.cursor.accessId);
      const stable = await read(target.id, { cursor: first.cursor }, reader);
      assert.equal(stable.context, "");
      assert.equal(stable.composition.sensitive, true);
      assert.equal(stable.cursor.accessId, first.cursor.accessId);
      const rendered = await view(target.id, ["preceding"], reader);
      assert.ok(
        rendered.sections.preceding.some(
          (p) => p.shared && p.text === "ORIGIN-POST",
        ),
      );
      assert.doesNotMatch(
        rendered.summaries.preceding.summary,
        /ORIGIN|MIDDLE|<thread|<shared/,
      );
      const [stored] = await db
        .select()
        .from(threadContexts)
        .where(eq(threadContexts.threadId, target.id));
      assert.doesNotMatch(JSON.stringify(stored), /ORIGIN|MIDDLE/);
      const cloud = (forbidden) =>
        db.transaction((tx) =>
          assemble(
            context(tx, owner),
            { threadId: target.id, excludeThreadIds: [] },
            {
              channelContext: true,
              post: (p) => p.public,
              source: async (s) => s.channelId !== forbidden,
            },
          ),
        );
      assert.doesNotMatch(
        (await cloud(b)).context,
        /ORIGIN|MIDDLE|Protected hop/,
      );
      const partial = await cloud(a);
      assert.match(partial.context, /MIDDLE-REPLY/);
      assert.doesNotMatch(partial.context, /ORIGIN|Original authors/);
      await removeReader(b);
      const denied = await read(target.id, { cursor: stable.cursor }, reader);
      assert.equal(denied.composition.mode, "rebuild");
      assert.deepEqual(denied.composition.sharedOriginals, { included: 0 });
      const hidden = [
        original.id,
        root.id,
        discussion.id,
        middle.id,
        midReply.id,
        a,
        b,
        "MIDDLE",
        "ORIGIN",
        "Original authors",
        "Protected hop",
      ];
      for (const token of hidden)
        assert.ok(!JSON.stringify(denied).includes(token), token);
      assert.match(denied.context, /VISIBLE-CARD/);
      assert.ok(
        (await read(original.id, {}, reader)).context.includes("ORIGIN-POST"),
      );
      assert.doesNotMatch(
        JSON.stringify(await view(target.id, ["preceding"], reader)),
        /ORIGIN|MIDDLE/,
      );
      await addReader(b);
      const grant = await read(target.id, { cursor: denied.cursor }, reader);
      assert.match(grant.context, /ORIGIN-POST/);
      const added = await post(a, "NEW-UPSTREAM", original.id);
      const next = await read(target.id, { cursor: grant.cursor }, reader);
      assert.equal(next.composition.mode, "delta");
      assert.deepEqual(next.composition.threadIds, [added.id]);
      assert.match(next.context, /NEW-UPSTREAM/);
      assert.doesNotMatch(next.context, /ORIGIN-POST|VISIBLE-TARGET/);
      await run(owner, "thread.update", {
        threadId: original.id,
        body: "CURRENT-SOURCE",
      });
      const update = await read(target.id, { cursor: next.cursor }, reader);
      assert.equal(update.composition.mode, "rebuild");
      assert.match(update.context, /CURRENT-SOURCE/);
      assert.doesNotMatch(update.context, /ORIGIN-POST/);
      await run(owner, "thread.delete", { threadId: discussion.id });
      const deleted = await read(target.id, { cursor: update.cursor }, reader);
      assert.equal(deleted.composition.mode, "rebuild");
      assert.doesNotMatch(deleted.context, /ORIGIN-REPLY/);
      await db
        .update(threads)
        .set({ sourceThreadId: card.id })
        .where(eq(threads.id, original.id));
      const cycle = await read(target.id, {}, reader);
      assert.equal(occurrences(cycle.context, "<shared_from "), 2);
      assert.equal(occurrences(cycle.context, "CURRENT-SOURCE"), 1);
      await run(owner, "thread.delete", { threadId: middle.id });
      const cut = await read(target.id, { cursor: cycle.cursor }, reader);
      assert.equal(cut.composition.mode, "rebuild");
      assert.doesNotMatch(
        cut.context,
        /CURRENT-SOURCE|ORIGIN|MIDDLE|<shared_from/,
      );
    },
  );

  await t.test(
    "data reader rights are checked on each turn and cannot enter Earlier, model or Cloud",
    async () => {
      const channel = await room("Review");
      const parent = await post(channel, "VISIBLE-REVIEW");
      const protectedPost = await post(channel, "RDB-SECRET", parent.id);
      const target = await post(channel, "VISIBLE-REPLY", parent.id);
      await db
        .insert(builtinRdbSettings)
        .values({ workspaceId: workspace.id, private: true });
      await db
        .update(threads)
        .set({ dataReviewRdbId: workspace.id })
        .where(eq(threads.id, protectedPost.id));
      const grant = () =>
        db.insert(builtinRdbMembers).values({ memberId: reader.memberId });
      await grant();
      const before = await read(target.id, {}, reader);
      assert.match(before.context, /RDB-SECRET/);
      assert.ok(before.cursor.accessId);
      const viewable = await view(target.id, ["preceding"], reader);
      assert.match(viewable.preceding, /RDB-SECRET/);
      assert.ok(
        viewable.sections.preceding.every((p) => p.private === undefined),
      );
      assert.doesNotMatch(viewable.summaries.preceding.summary, /RDB-SECRET/);
      assert.ok(
        !viewable.summaries.preceding.sources.includes(protectedPost.id),
      );
      const cloud = await db.transaction((tx) =>
        assemble(
          context(tx, owner),
          { threadId: target.id, excludeThreadIds: [] },
          {
            channelContext: true,
            post: (p) => p.public,
            source: async () => true,
          },
        ),
      );
      assert.doesNotMatch(cloud.context, /RDB-SECRET/);
      await db
        .delete(builtinRdbMembers)
        .where(eq(builtinRdbMembers.memberId, reader.memberId));
      const lost = await read(target.id, { cursor: before.cursor }, reader);
      assert.equal(lost.composition.mode, "rebuild");
      assert.doesNotMatch(lost.context, /RDB-SECRET/);
      assert.ok(!JSON.stringify(lost).includes(protectedPost.id));
      await grant();
      assert.match(
        (await read(target.id, { cursor: lost.cursor }, reader)).context,
        /RDB-SECRET/,
      );
      await run(owner, "context.refresh", { channelId: channel });
      assert.doesNotMatch(
        JSON.stringify(calls),
        /RDB-SECRET|ORIGIN-POST|MIDDLE-REPLY/,
      );
    },
  );

  await t.test(
    "large private history keeps original objective, middle constraint, reversal, latest state and request",
    async () => {
      const channel = await room("Long private");
      const initial = calls.length;
      const root = await post(
        channel,
        `PRIVATE-GOAL ${"𐐀".repeat(35000)} Never upload MID-SECRET. ${"z".repeat(67000)} END-ROOT`,
        undefined,
        { isPrivate: true },
      );
      const rows = Array.from({ length: 1205 }, (_, i) => ({
        id: randomUUID(),
        channelId: channel,
        rootId: root.id,
        path: [root.id],
        parentThreadId: root.id,
        authorId: owner.memberId,
        isPrivate: true,
        createdAt: new Date(Date.now() + i).toISOString(),
        body: `Private detail ${i} ${"b".repeat(360)}`,
      }));
      rows[2].body = "Decision: previous release was BLUE.";
      rows[533].body = "Changed decision: BLUE replaced with GREEN.";
      rows[824].body = "Verified all imports. Remaining: LINT-ONLY.";
      rows.at(-1).body = "Latest private target.";
      await db.insert(threads).values(rows);
      const target = rows.at(-1);
      for (const maxCharacters of [120000, 16384, 4096]) {
        const result = await read(target.id, { maxCharacters });
        assert.ok(result.context.length <= maxCharacters);
        assert.equal(result.context.length, result.composition.characters);
        assert.ok(result.context.isWellFormed());
        for (const token of [
          "PRIVATE-GOAL",
          "GREEN",
          "LINT-ONLY",
          "Latest private target.",
          "END-ROOT",
        ])
          assert.equal(occurrences(result.context, token), 1, token);
        if (maxCharacters >= 16384) assert.match(result.context, /MID-SECRET/);
        assert.ok(result.composition.omitted.length);
        assert.ok(result.composition.sensitive);
        assert.ok(result.composition.abridgedThreadIds.length > 0);
        assert.deepEqual(result.composition.summarizedThreadIds, []);
        assert.equal(
          result.composition.leftOutCount,
          rows.length + 1 - result.composition.threadIds.length,
        );
        assert.ok(result.cursor.receipt.length <= 32768);
        const idle = await read(target.id, {
          cursor: result.cursor,
          maxCharacters,
        });
        assert.equal(idle.context, "");
        assert.equal(idle.composition.sensitive, true);
      }
      assert.equal(calls.length, initial);
      await assert.rejects(
        read(target.id, {}, reader),
        (e) => e.code === "not_found",
      );
    },
  );

  await t.test(
    "current access is required after the provider returns",
    async () => {
      const channel = await room("Race");
      const root = await post(channel, "Race target");
      for (let i = 0; i < 36; i++) await post(channel, `batch ${i}`, root.id);
      onRank = () =>
        db
          .update(threads)
          .set({ isPrivate: true })
          .where(eq(threads.id, root.id));
      await assert.rejects(
        read(root.id, {}, reader),
        (e) => e.code === "context_changed" || e.code === "not_found",
      );
      assert.equal(onRank, undefined);
    },
  );
  await t.test(
    "legacy agent exclusion is scoped to the same author and survives multiple turns",
    async () => {
      const channel = await room("Legacy replies");
      const root = await post(channel, "Plan the next revision.");
      const start = await read(root.id);
      const agentId = "paired assistant";
      const self = await post(
        channel,
        "Native output already delivered",
        root.id,
        { authorAgent: agentId },
      );
      const peer = await db.transaction((tx) =>
        postThread(context(tx, reader), {
          channelId: channel,
          body: "Other member's independent response",
          authorAgent: agentId,
          parentThreadId: root.id,
        }),
      );
      const first = await read(root.id, { agentId, cursor: start.cursor });
      assert.equal(first.composition.mode, "delta");
      assert.match(first.context, /independent response/);
      assert.doesNotMatch(first.context, /Native output/);
      assert.ok(first.composition.threadIds.includes(peer.id));
      assert.ok(!first.composition.threadIds.includes(self.id));
      const second = await read(root.id, { agentId, cursor: first.cursor });
      assert.equal(second.context, "");
      assert.match(
        (await read(root.id, { cursor: second.cursor })).context,
        /Native output/,
      );
    },
  );

  await t.test(
    "transient private extracts retain an unlabelled precursor, reversal, proposal and work evidence across branches",
    async () => {
      const channel = await room("Private lab");
      const root = await post(
        channel,
        "Measure the cost of opening new stores",
        undefined,
        { isPrivate: true },
      );
      const facts = new Map([
        [0, "Keep the launch below the quarterly cap."],
        [6, "For the trial, route deliveries through Aberdeen."],
        [12, "Never send raw customer receipts."],
        [33, "Proposal only: move all work to weekends."],
        [117, "Glasgow replaces Aberdeen. The approval is in issue OPS-774."],
        [170, "The warehouse confirmed 87 pallets. See reports/january.csv."],
        [
          301,
          "The inventory check passed. Remaining: reconcile supplier credits.",
        ],
        [314, "Janet is checking the invoice dates."],
        [319, "Next, collect sign-off from the duty officer."],
      ]);
      const before = calls.length;
      const rows = Array.from({ length: 320 }, (_, index) => ({
        id: randomUUID(),
        channelId: channel,
        parentThreadId: root.id,
        path: [root.id],
        rootId: root.id,
        createdAt: new Date(Date.now() - 500000 + index).toISOString(),
        isPrivate: true,
        authorId: owner.memberId,
        agentPostKind: index % 2 ? "answer" : "prompt",
        body: `Sample ${index}. ${facts.get(index) ?? "Check the receipt number."} ${"Repeat the inventory check at closing. ".repeat(18)}`,
      }));
      await db.insert(threads).values(rows);
      const nested = await post(
        channel,
        "Review this history.",
        rows.at(-1).id,
        { isPrivate: true },
      );
      for (const id of [root.id, nested.id, root.id]) {
        const current = await read(id);
        assert.ok(current.context.length < 18000, current.context.length);
        for (const token of [
          "quarterly cap",
          "through Aberdeen",
          "Never send",
          "Proposal only",
          "Glasgow replaces",
          "OPS-774",
          "january.csv",
          "supplier credits",
          "invoice dates",
          "duty officer",
        ]) {
          assert.ok(current.context.includes(token), token);
        }
        assert.match(
          current.context,
          /read="context_get_thread" excerpt.offset="0"/,
        );
        assert.ok(current.context.includes(rows[6].id));
        assert.match(current.context, /at="20/);
        assert.ok(current.composition.sensitive);
        const personal =
          id === root.id
            ? current.composition.parts.replies
            : current.composition.parts.earlier;
        assert.ok(personal.abridged > 0);
        assert.equal(personal.summarized, 0);
      }
      assert.equal(calls.length, before);
      const [saved] = await db
        .select()
        .from(threadContexts)
        .where(eq(threadContexts.threadId, root.id));
      assert.equal(saved, undefined);
    },
  );

  await t.test(
    "a thousand public replies use one compact whole projection with one raw tail and no extra ranking on reuse",
    async () => {
      const channel = await room("Large public");
      const root = await post(channel, "Track transport approvals.");
      const rows = Array.from({ length: 1024 }, (_, i) => ({
        id: randomUUID(),
        channelId: channel,
        rootId: root.id,
        path: [root.id],
        parentThreadId: root.id,
        authorId: owner.memberId,
        createdAt: new Date(Date.now() + i).toISOString(),
        isPrivate: false,
        publishedAt: new Date(Date.now() + i).toISOString(),
        body: `Observation ${i}. ${"The inventory report was filed. ".repeat(8)}`,
      }));
      rows[1].body = "First decision: use the inland route.";
      rows[203].body = "Never ship without a label.";
      rows[601].body = "Final decision: ferry replaces the inland route.";
      rows[1023].body = "Pending: check tomorrow's tide.";
      await db.insert(threads).values(rows);
      const before = calls.length;
      const result = await read(root.id);
      assert.equal(calls.length - before, 1);
      assert.equal(
        occurrences(result.context, '<following summarized="true"'),
        1,
      );
      assert.equal(result.composition.summarizedThreadIds.length, rows.length);
      assert.deepEqual(result.composition.parts.replies, {
        asWritten: 0,
        summarized: rows.length,
      });
      assert.ok(result.context.length < 5200, result.context.length);
      for (const token of [
        "inland route",
        "Never ship",
        "ferry replaces",
        "tomorrow's tide",
      ])
        assert.ok(result.context.includes(token), token);
      const last = await read(rows.at(-1).id);
      assert.equal(calls.length - before, 1);
      assert.ok(last.context.length < 9000, last.context.length);
      for (const sample of [rows[1], rows[203], rows[601], rows[1023]]) {
        assert.equal(occurrences(last.context, sample.body), 1, sample.body);
        assert.ok(last.context.includes(sample.id));
      }
      assert.ok(!last.composition.summarizedThreadIds.includes(rows.at(-1).id));
      const idle = await read(rows.at(-1).id, { cursor: last.cursor });
      assert.equal(idle.context, "");
      assert.equal(calls.length - before, 1);
      await post(channel, "After the rollup", root.id);
      const update = await read(root.id, { cursor: result.cursor });
      assert.equal(update.composition.mode, "delta");
      assert.equal(occurrences(update.context, "After the rollup"), 1);
      assert.doesNotMatch(update.context, /inland route/);
      assert.equal(calls.length - before, 1);
      t.diagnostic(
        `1024 replies: ${result.context.length} characters, one summary, one ranking request`,
      );
    },
  );
  await t.test(
    "Korean restrictions, a declined suggestion and a later change survive a narrow branch handoff",
    async () => {
      const channel = await room("Korean dispatch");
      const root = await post(
        channel,
        "주문 마감부터 접수까지 이틀 걸리던 일을 하루로 줄입시다.",
      );
      const branch = await post(
        channel,
        "처음에는 접수 후 포장하기로 했습니다.",
        root.id,
      );
      await post(
        channel,
        "사은품 동봉은 제안만 받았고 채택하지 않았어요.",
        branch.id,
      );
      for (let i = 0; i < 24; i++)
        await post(channel, `여분 상자 ${i}개를 확인했습니다.`, root.id);
      const focus = await post(
        channel,
        "다음 근무자에게 기준을 전달해 주세요.",
        branch.id,
      );
      await post(channel, "시험 결과 17건 중 누락은 1건입니다.", focus.id);
      await post(
        channel,
        "지금 영희가 확인하고 있고 남은 건 반품 대조예요.",
        focus.id,
      );
      const instructions = [
        "정정합니다. 포장을 먼저 하고 그다음에 접수합니다. 근거는 SHIP-71입니다.",
        "수령인 휴대폰 번호를 라벨에 찍으면 안 됩니다.",
        "집 주소를 협력사에 넘기면 안 돼요.",
        "연락처를 로그에 남기면 안 돼.",
        "출고 처리는 하지 말아 주세요.",
        "야간에는 자동 발송하지마.",
        "외부 반출 금지.",
        "일괄 승인 불가. 아직 허가하지 않았습니다.",
      ];
      for (const line of instructions) await post(channel, line, root.id);
      await post(channel, "휴게실 책상은 별도로 수리합니다.", root.id);
      for (let i = 0; i < 19; i++)
        await post(channel, `창고의 빈 선반 ${i}개.`, root.id);
      const result = await read(focus.id, { maxCharacters: 4096 });
      assert.ok(result.context.length <= 4096);
      assert.doesNotMatch(result.context, /휴게실/);
      assert.doesNotMatch((await read(focus.id)).context, /휴게실/);
      for (const line of [
        ...instructions,
        "이틀",
        "처음에는",
        "제안만 받았고 채택하지 않았어요.",
        "다음 근무자",
        "누락은 1건",
        "반품 대조",
      ])
        assert.ok(result.context.includes(line), line);
      assert.doesNotMatch(
        result.context,
        /Decision [^\n]*(?:허가하지|채택하지|승인 불가)/,
      );
      const earlier = (await view(focus.id, ["preceding"])).sections.preceding;
      for (const line of instructions)
        assert.ok(
          earlier.some(
            (p) =>
              p.kind === "change" &&
              p.text === line &&
              p.at &&
              p.threadIds.length === 1,
          ),
          line,
        );
    },
  );

  await t.test(
    "member journal coverage counts only material in this delivery and remains separate from protected answers",
    async () => {
      const channel = await room("Receipt counts");
      const root = await post(channel, "Payroll handoff.");
      const anchor = await post(channel, "Check the totals.", root.id);
      const original = await read(anchor.id);
      assert.ok(original.cursor.accessId);
      assert.equal(original.composition.sensitive, false);
      const one = { asWritten: 1, summarized: 0 };
      assert.deepEqual(original.composition.parts, { earlier: one, body: one });
      assert.deepEqual(original.composition.sharedOriginals, { included: 0 });
      const idle = await read(anchor.id, { cursor: original.cursor });
      assert.equal(idle.cursor.accessId, original.cursor.accessId);
      assert.deepEqual(idle.composition.parts, {});
      assert.deepEqual(idle.composition.omitted, []);
      await post(channel, "These totals match.", anchor.id);
      const delta = await read(anchor.id, { cursor: idle.cursor });
      assert.deepEqual(delta.composition.parts, { replies: one });
      assert.notEqual(delta.cursor.accessId, original.cursor.accessId);
      await run(owner, "context.editThread", {
        threadId: anchor.id,
        part: "preceding",
        summary: "Checked by hand",
      });
      const manual = await read(anchor.id, { cursor: delta.cursor });
      assert.deepEqual(manual.composition.parts.earlier, {
        edited: true,
        asWritten: 0,
        summarized: 1,
      });
      await run(owner, "thread.update", {
        threadId: root.id,
        body: "The payroll handoff changed.",
      });
      const modified = await read(anchor.id, { cursor: manual.cursor });
      assert.deepEqual(modified.composition.parts.earlier, {
        edited: true,
        asWritten: 1,
        summarized: 0,
        changesSinceEdit: 1,
      });
      const cloud = await db.transaction((tx) =>
        assemble(
          context(tx, owner),
          { threadId: anchor.id, excludeThreadIds: [] },
          {
            channelContext: true,
            post: (p) => p.public,
            source: async () => false,
          },
        ),
      );
      // The request has no protected share, but the exact delivered
      // originals and edited Earlier must still be versioned for Cloud.
      assert.ok(cloud.cursor.accessId);
      const [saved] = await db
        .select()
        .from(contextAccess)
        .where(eq(contextAccess.id, cloud.cursor.accessId));
      const versions = new Map(saved.versions);
      for (const id of new Set(cloud.composition.threadIds))
        assert.match(versions.get(id), /^public:/);
      assert.match(versions.get(`preceding:${anchor.id}`), /^ctx:/);
      assert.ok(!JSON.stringify(cloud).includes(versions.get(root.id)));
    },
  );
  await t.test(
    "a busy shared root keeps the nearest task, a cross-project correction and the actual reader's follow-ups",
    async () => {
      const channelId = await room("Quarterly work");
      const root = await post(
        channelId,
        "Field teams, keep this quarter's handovers together.",
      );
      const aim = await post(
        channelId,
        "Vesper metering took 47 minutes. HYD-791 needs it below nine.",
        root.id,
      );
      const process = await post(
        channelId,
        "Run the brass gauge before draining the tank.",
        aim.id,
      );
      const proposal = await post(
        channelId,
        "An ultrasonic bypass was suggested but declined.",
        aim.id,
      );
      const branch = await post(channelId, "Water technicians", root.id);
      const unrelated = [];
      const actions = [
        "The invoice is approved. No further revisions are allowed.",
        "We changed the appointment and cancelled the estimate.",
        "Final decision: replace the last vendor. Never publish the rate.",
        "Agreement withdrawn. The estimate must be checked every Monday.",
        "Adopt the schedule. Do not change the next delivery.",
        "A late proposal was denied. The prior order is confirmed.",
      ];
      const topics = [
        "fire drill",
        "seating",
        "streetlight",
        "paving",
        "batteries",
        "glass",
        "cables",
        "carpentry",
        "catering",
        "bicycles",
        "labels",
        "orchard",
      ];
      const branches = [branch];
      for (const title of topics)
        branches.push(await post(channelId, title, root.id));
      async function traffic(first, last) {
        for (let i = first; i < last; i++) {
          const digest = createHash("sha256").update(String(i)).digest("hex");
          const team = i % branches.length;
          const row = await post(
            channelId,
            `Contract ${digest.slice(0, 10)}. ${actions[parseInt(digest[11], 16) % actions.length]} Records: archive/${digest.slice(12)}.md, batch ${128 + i}.`,
            branches[team].id,
          );
          unrelated.push(row.id);
        }
      }
      await run(owner, "context.editChannel", {
        channelId,
        summary: "Use the signed field log.",
      });
      const news = await post(channelId, "The cafeteria closes at noon.");
      await traffic(0, 100);
      const anchor = await post(
        channelId,
        "Brief Marisol for the next shift.",
        process.id,
      );
      const progress = await post(
        channelId,
        "63 readings matched, four need another pass.",
        anchor.id,
      );
      const next = await post(
        channelId,
        "Jamal is measuring the reserve tank.",
        progress.id,
      );
      const personal = await post(
        channelId,
        "My notebook has the maintenance code.",
        anchor.id,
        { isPrivate: true },
      );
      const change = await post(
        channelId,
        "The regulator overheated. Use a ceramic probe instead.",
        aim.id,
      );
      const proof = await post(
        channelId,
        "HYD-791 calibration: trace/scope.pdf, page 16. Vesper requires a dry sensor.",
        branch.id,
      );
      await traffic(100, 218);
      const required = [
        root,
        aim,
        process,
        proposal,
        anchor,
        progress,
        next,
        change,
        proof,
      ];
      const before = calls.length;
      for (const maxCharacters of [4096, 8192, 120000]) {
        const result = await read(anchor.id, { maxCharacters }, reader);
        assert.ok(result.context.length < 3700, result.context.length);
        for (const item of required) {
          assert.equal(occurrences(result.context, item.body), 1, item.body);
          assert.ok(result.composition.threadIds.includes(item.id), item.body);
        }
        assert.ok(
          !unrelated.some((id) => result.composition.threadIds.includes(id)),
        );
        assert.doesNotMatch(
          result.context,
          /Contract [a-f0-9]|maintenance code/,
        );
        assert.ok(!JSON.stringify(result).includes(personal.id));
        assert.match(result.context, /Use the signed field log/);
        assert.equal(occurrences(result.context, news.body), 1);
        assert.equal(result.composition.eventCount, 1);
        assert.equal(result.composition.parts.replies.asWritten, 2);
        assert.equal(result.composition.parts.earlier.asWritten, 6);
        const idle = await read(
          anchor.id,
          { cursor: result.cursor, maxCharacters },
          reader,
        );
        assert.equal(idle.context, "");
        assert.equal(idle.cursor.accessId, result.cursor.accessId);
        t.diagnostic(
          `English mixed, ${maxCharacters}: ${result.context.length} chars, 9 task messages, 1 separate channel event`,
        );
      }
      await assert.rejects(
        read(personal.id, {}, reader),
        (e) => e.code === "not_found",
      );
      const own = await read(anchor.id, { maxCharacters: 4096 });
      assert.ok(own.context.includes(personal.body));
      assert.ok(own.context.includes(proof.id));
      const visible = await view(anchor.id, ["preceding"], reader);
      assert.ok(
        visible.sections.preceding.some(
          (x) => x.kind === "change" && x.threadIds.includes(proof.id),
        ),
      );
      assert.doesNotMatch(
        visible.summaries.preceding.summary,
        /Contract [a-f0-9]|maintenance code/,
      );
      assert.equal(calls.length, before);
    },
  );

  await t.test(
    "a Korean handoff retains the local objective, initial plan and a denied proposal among other teams' corrections",
    async () => {
      const channel = await room("Collection");
      const root = await post(channel, "이번 달 구청 업무를 모읍니다.");
      const intent = await post(
        channel,
        "수거팀이 한 건에 두 번씩 나갑니다. 재방문율을 31%에서 6%로 줄이려 합니다.",
        root.id,
      );
      const earlier = await post(
        channel,
        "관리실에서 헌 가구에 스티커부터 달기로 했어요.",
        intent.id,
      );
      const idea = await post(
        channel,
        "주민이 현관 사진을 보내자는 건 검토만 했고 동의받지 못했어요.",
        intent.id,
      );
      const others = [];
      for (const word of [
        "전기료",
        "동아리",
        "정원",
        "교대 수당",
        "급식",
        "주차장",
      ]) {
        const project = await post(channel, `${word} 정산`, root.id);
        others.push(project);
        for (let i = 0; i < 6; i++)
          await post(
            channel,
            `${word} ${i + 1}분기 계획을 변경합니다. 출고 금지입니다.`,
            project.id,
          );
      }
      const anchor = await post(
        channel,
        "오늘 새로 오신 기사님께 알려 주세요.",
        earlier.id,
      );
      const follow = await post(
        channel,
        "다섯 집 중 네 집은 끝냈고 다온빌라는 내일 갑니다.",
        anchor.id,
      );
      const change = await post(
        channel,
        "비에 젖어 번호를 못 읽었어요. 스티커 대신 방수 고리를 씁시다. 작업표 WG-87 참조.",
        intent.id,
      );
      const rule = await post(
        channel,
        "호수와 집주인 이름을 가구에 쓰면 안 됩니다.",
        intent.id,
      );
      for (const project of others)
        for (let j = 0; j < 8; j++)
          await post(
            channel,
            `예산 승인 취소. ${j + 1}차 회의에서 대체안을 확정했습니다.`,
            project.id,
          );
      const initial = calls.length;
      for (const maxCharacters of [4096, 8192]) {
        const result = await read(anchor.id, { maxCharacters }, reader);
        assert.ok(result.context.length < 2900, result.context.length);
        assert.doesNotMatch(result.context, /출고 금지|예산 승인|정산/);
        for (const row of [
          root,
          intent,
          earlier,
          idea,
          anchor,
          follow,
          change,
          rule,
        ]) {
          assert.equal(occurrences(result.context, row.body), 1, row.body);
          assert.ok(result.context.includes(row.id), row.id);
        }
        assert.equal(result.composition.threadIds.length, 8);
      }
      assert.equal(calls.length, initial);
      // More than 50 events, but this nested branch uses no channel rollup.
      assert.deepEqual(
        await db
          .select()
          .from(channelContexts)
          .where(eq(channelContexts.channelId, channel)),
        [],
      );
    },
  );

  await t.test(
    "no rank request for a range crowded out by the direct handoff",
    async () => {
      const channel = await room("Shift boundaries");
      const root = await post(channel, "Coordinate shipping.");
      for (let i = 0; i < 40; i++)
        await post(channel, `Draft chart ${i} at the Central depot.`, root.id);
      const anchor = await post(channel, "What do we do next?", root.id);
      for (let i = 0; i < 10; i++)
        await post(
          channel,
          `Never publish entry ${i} before verification. ${"Keep a signed copy. ".repeat(21)}`,
          root.id,
        );
      const before = calls.length;
      const narrow = await read(anchor.id, { maxCharacters: 4096 });
      assert.equal(calls.length, before);
      assert.ok(!narrow.composition.summarizedThreadIds.length);
      assert.match(narrow.context, /Coordinate shipping/);
      assert.match(narrow.context, /Never publish entry 9/);
      assert.ok(narrow.context.includes(anchor.body));
      const wide = await read(anchor.id);
      assert.equal(calls.length - before, 1);
      assert.doesNotMatch(
        calls.at(-1),
        /Coordinate shipping|What do we do next|Never publish entry/,
      );
      assert.ok(wide.composition.summarizedThreadIds.length >= 32);
      assert.match(wide.context, /Draft chart/);
      assert.equal(
        (await read(anchor.id, { cursor: wide.cursor })).context,
        "",
      );
      assert.equal(calls.length - before, 1);
    },
  );

  await t.test(
    "a delegated reader binds only returned parts, summaries, live events and packed evidence",
    async () => {
      const destination = await room("Tool requests");
      const threadId = randomUUID(),
        answerId = randomUUID(),
        runId = randomUUID(),
        agentId = "scope reader";
      const deviceKey = randomBytes(32).toString("hex");
      await run(owner, "thread.syncPrivate", {
        id: threadId,
        channelId: destination,
        kind: "thread",
        revision: 1,
        body: "Investigate the open question.",
      });
      await run(owner, "agentRun.bind", {
        threadId,
        answerId,
        runId,
        deviceKey,
        deviceName: "Fixture",
        harness: "codex",
        startedAt: new Date().toISOString(),
      });
      await db.insert(pluginRuns).values({
        id: runId,
        threadId,
        answerId,
        agentId,
        workspaceId: workspace.id,
        memberId: owner.memberId,
        tools: [],
      });
      const actor = { ...owner, agentId, runId };
      const expected = new Set();
      const check = async (...ids) => {
        for (const id of ids) expected.add(id);
        const [entry] = await db
          .select()
          .from(contextBindings)
          .where(eq(contextBindings.runId, runId));
        assert.deepEqual(
          new Set(entry?.toolVersions?.map(([id]) => id)),
          expected,
        );
      };
      const channel = await room("Source notes");
      const first = await post(
        channel,
        "Only this entry predates the request.",
      );
      const body = await post(channel, `Requested body. ${"B".repeat(13000)}`);
      const other = await post(
        channel,
        "This later event is outside the requested part.",
      );
      const follow = await post(channel, "The chosen follow-up.", body.id);
      const before = calls.length;
      const earlier = await view(body.id, ["preceding"], actor);
      assert.ok(earlier.preceding.includes(first.body));
      await check(first.id);
      assert.ok(
        (await view(body.id, ["body"], actor)).body.includes(body.body),
      );
      await check(body.id);
      assert.ok(
        (await view(body.id, ["following"], actor)).following.includes(
          follow.body,
        ),
      );
      await check(follow.id);
      assert.equal(calls.length, before);
      const notes = await room("Channel notes");
      const saved = await post(
        notes,
        "The lab holds the signed copy of the report.",
      );
      await run(owner, "context.refresh", { channelId: notes });
      const live = await post(notes, "This revision is still available.");
      const gone = await post(notes, "Delete this notice.");
      await run(owner, "thread.delete", { threadId: gone.id });
      const count = calls.length;
      const channelOutput = await run(actor, "context.getChannel", {
        channelId: notes,
      });
      assert.match(channelOutput.summary, /signed copy/);
      assert.ok(channelOutput.events.some((e) => e.preview === live.body));
      assert.ok(channelOutput.events.some((e) => e.action === "deleted"));
      await check(saved.id, live.id);
      const discussions = await room("Scoped assembly");
      const topic = await post(discussions, "Document the calibration.");
      for (let i = 0; i < 54; i++)
        await post(
          discussions,
          `Measurement ${i}, ${"notes ".repeat(91)}`,
          topic.id,
        );
      const target = await post(
        discussions,
        "Which reading is next?",
        topic.id,
      );
      const input = {
        maxCharacters: 4096,
        replayAnswerIds: [other.id],
        frozenItemAnswerIds: [other.id],
      };
      const output = await read(target.id, input, actor);
      assert.equal(output.cursor.accessId, undefined);
      assert.deepEqual(output.unavailableAnswerIds, [other.id]);
      assert.ok(output.composition.threadIds.length < 20);
      assert.ok(output.composition.threadIds.includes(target.id));
      assert.ok(!output.composition.threadIds.includes(other.id));
      await check(...output.composition.threadIds);
      const idle = await read(
        target.id,
        { ...input, cursor: output.cursor },
        actor,
      );
      assert.equal(idle.context, "");
      await check();
      assert.equal(calls.length, count);
      // A receipt issued to a member cannot cause the tool to skip a
      // previous snapshot. A whole summary binds all its covered sources.
      const member = await read(topic.id);
      const primed = calls.length;
      const replay = await read(topic.id, { cursor: member.cursor }, actor);
      assert.equal(replay.composition.mode, "rebuild");
      assert.equal(replay.cursor.accessId, undefined);
      assert.equal(replay.composition.summarizedThreadIds.length, 55);
      await check(...replay.composition.threadIds);
      const from = await room("Private source", "dm");
      const through = await room("Forwarder", "group_dm");
      const into = await room("Another destination");
      const source = await post(from, "Consult the field log.");
      const middle = await post(
        through,
        "Forwarding the original.",
        undefined,
        { sourceThreadId: source.id },
      );
      const card = await post(into, "Copy for the team.", undefined, {
        sourceThreadId: middle.id,
      });
      const leaf = await post(into, "New inquiry", card.id);
      const shared = await view(leaf.id, ["preceding"], actor);
      assert.match(shared.preceding, /Consult the field log/);
      await check(source.id, middle.id, card.id);
      const updated = await post(from, "The new corner is open.", source.id);
      const bound = await read(leaf.id, {}, actor);
      assert.ok(bound.context.includes(updated.body));
      await check(leaf.id, updated.id);
      assert.equal(calls.length, primed);
      await run(owner, "thread.delete", { threadId: other.id });
      await run(owner, "agentRun.update", {
        runId,
        deviceKey,
        updateSeq: 1,
        state: "completed",
        body: "The source remains available.",
      });
    },
  );

  await t.test(
    "only personal originals have a viewer badge, and a clipped sensitive delta has exactly one shortened ID",
    async () => {
      const channel = await room("Private badge");
      const root = await post(channel, "Open question");
      const start = await read(root.id, { maxCharacters: 4096 });
      const own = await post(
        channel,
        `Never send these figures. ${"Draft ".repeat(1400)}`,
        root.id,
        { isPrivate: true },
      );
      const self = await view(own.id, ["body"]);
      assert.equal(self.sections.body[0].private, true);
      assert.ok(!self.body.includes('private="true"'));
      const publicPost = await view(root.id, ["body", "following"]);
      assert.equal(publicPost.sections.body[0].private, undefined);
      assert.equal(publicPost.sections.following[0].private, true);
      const hidden = await view(root.id, ["following"], reader);
      assert.deepEqual(hidden.sections.following, []);
      assert.equal(
        (await read(root.id, {}, reader)).composition.leftOutCount,
        0,
      );
      assert.ok(!JSON.stringify(hidden).includes(own.id));
      const delta = await read(root.id, {
        cursor: start.cursor,
        maxCharacters: 4096,
      });
      assert.equal(delta.composition.mode, "delta");
      assert.equal(delta.composition.sensitive, true);
      assert.deepEqual(delta.composition.abridgedThreadIds, [own.id]);
      assert.deepEqual(delta.composition.summarizedThreadIds, []);
      assert.equal(delta.composition.leftOutCount, 0);
      assert.equal(delta.composition.parts.replies.abridged, 1);
      const same = await read(root.id, {
        cursor: delta.cursor,
        maxCharacters: 4096,
      });
      assert.equal(same.context, "");
      assert.deepEqual(same.composition.abridgedThreadIds, []);
      assert.equal(same.composition.leftOutCount, 0);
      assert.equal(same.composition.sensitive, true);
    },
  );

  await t.test(
    "earlier events are counted exactly once, including when their notice does not fit",
    async () => {
      const channel = await room("Feed size");
      const parent = await post(channel, "Instructions");
      const anchor = await post(channel, "Apply them here.", parent.id);
      const side = await room("External reference");
      const original = await post(side, "A separate source");
      const forwarding = await post(channel, "Shared publicly", undefined, {
        sourceThreadId: original.id,
      });
      const hidden = await post(
        channel,
        "A legacy response beneath a share.",
        forwarding.id,
        { authorAgent: "untracked" },
      );
      await post(channel, "Only the owner can see this.", undefined, {
        isPrivate: true,
      });
      for (let i = 0; i < 204; i++)
        await post(channel, `Public reminder ${i}.`);
      const full = await read(anchor.id, {}, reader);
      assert.equal(full.composition.eventCount, 200);
      assert.equal(full.composition.leftOutCount, 5);
      assert.deepEqual(full.composition.omitted, ["5 older events"]);
      assert.ok(!JSON.stringify(full).includes(hidden.id));
      const small = await read(anchor.id, { maxCharacters: 4096 }, reader);
      assert.ok(
        small.composition.eventCount > 0 && small.composition.eventCount < 200,
      );
      assert.equal(
        small.composition.leftOutCount,
        205 - small.composition.eventCount,
      );
      assert.equal(small.composition.abridgedThreadIds.length, 0);
      const idle = await read(
        anchor.id,
        { cursor: small.cursor, maxCharacters: 4096 },
        reader,
      );
      assert.equal(idle.composition.mode, "delta");
      assert.equal(idle.composition.leftOutCount, 0);
      assert.equal(idle.context, "");
      const excluded = await read(
        anchor.id,
        { excludeThreadIds: [forwarding.id] },
        reader,
      );
      assert.equal(excluded.composition.leftOutCount, 4);
    },
  );

  await t.test(
    "a prepared delivery binds its receipt to the scope and access ID without invalidating a healthy delta",
    async () => {
      const channel = await room("Current references");
      const root = await post(channel, "The field report is attached.");
      const start = await read(root.id);
      const scope = [
        owner.workspaceId,
        owner.memberId,
        channel,
        root.id,
        "workspace",
        false,
        true,
      ];
      const staged = (cursor) =>
        run(owner, "agentRun.checkPreparedContext", {
          channelId: channel,
          threadId: root.id,
          cursor,
        });
      assert.ok(start.cursor.accessId);
      assert.ok(isDeliveryCursor(scope, start.cursor));
      assert.deepEqual(await staged(start.cursor), { allowed: true });
      const added = await post(channel, "The shift ends at six.", root.id);
      const next = await read(root.id, { cursor: start.cursor });
      assert.equal(next.composition.mode, "delta");
      assert.deepEqual(next.composition.threadIds, [added.id]);
      assert.ok(isDeliveryCursor(scope, next.cursor));
      assert.deepEqual(await staged(next.cursor), { allowed: true });
      assert.notEqual(next.cursor.accessId, start.cursor.accessId);
      const swapped = { ...next.cursor, accessId: start.cursor.accessId };
      assert.equal(isDeliveryCursor(scope, swapped), false);
      assert.deepEqual(await staged(swapped), { allowed: false });
      assert.equal(
        (await read(root.id, { cursor: swapped })).composition.mode,
        "rebuild",
      );
      assert.equal(
        isDeliveryCursor(scope, { ...start.cursor, accessId: undefined }),
        false,
      );
      assert.equal(
        isDeliveryCursor([...scope, "another-run"], start.cursor),
        false,
      );
      await run(owner, "thread.update", {
        threadId: added.id,
        body: "A new end time.",
      });
      assert.deepEqual(await staged(next.cursor), { allowed: false });
      assert.equal(
        (await read(root.id, { cursor: next.cursor })).composition.mode,
        "rebuild",
      );
    },
  );

  await t.test(
    "more than 4,096 posts use precise local evidence at root, latest and nested anchors",
    async () => {
      const channel = await room("Workshop relocation");
      const root = await post(
        channel,
        "Keep the studios open while relocating the kiln.",
      );
      const total = 5200;
      const history = new Map([
        [2, "Use the red gantry on Monday."],
        [19, "Never lend visitor badges to contractors."],
        [1983, "A proposed forklift rental was rejected."],
        [
          3635,
          "Thursday with Harbour Rail replaces Monday because of the wheel crack. See MOVE-408, log/packing.csv row 81.",
        ],
        [4120, "Inspection passed for 139 crates. Eight more need seals."],
        [4604, "Mira is fitting seals on the eight spare cases."],
        [4982, "Pending: book the evening crane."],
        [total - 1, "Prepare the incoming foreman for tomorrow."],
      ]);
      // A fast run must not place the nested question before its own parent.
      // Reserve a millisecond per post and leave later edits on the live clock.
      const start = Date.now() - total - 1000;
      const stamp = (i) => {
        const at = new Date(start + i).toISOString();
        return { createdAt: at, publishedAt: at };
      };
      const place = (row, i) =>
        db.update(threads).set(stamp(i)).where(eq(threads.id, row.id));
      await place(root, 0);
      const rows = Array.from({ length: total }, (_, i) => {
        return {
          id: randomUUID(),
          channelId: channel,
          rootId: root.id,
          path: [root.id],
          parentThreadId: root.id,
          authorId: owner.memberId,
          ...stamp(i + 1),
          isPrivate: false,
          body:
            history.get(i) ??
            `Rack ${i} has been checked and tagged for the move.`,
        };
      });
      for (let i = 0; i < total; i += 250)
        await db.insert(threads).values(rows.slice(i, i + 250));
      const latest = rows.at(-1);
      const before = calls.length;
      for (const threadId of [root.id, latest.id]) {
        for (const maxCharacters of [8192, 120000]) {
          const result = await read(threadId, { maxCharacters });
          const { threadIds, summarizedThreadIds, leftOutCount } =
            result.composition;
          assert.ok(result.context.length < 6500, result.context.length);
          assert.ok(threadIds.length < 50 && summarizedThreadIds.length > 0);
          assert.ok(
            threadIds.includes(root.id) && threadIds.includes(latest.id),
          );
          assert.equal(leftOutCount + threadIds.length, total + 1);
          assert.equal(new Set(threadIds).size, threadIds.length);
          for (const [i, line] of history) {
            assert.equal(occurrences(result.context, line), 1, line);
            assert.ok(threadIds.includes(rows[i].id), line);
          }
          for (const id of summarizedThreadIds)
            assert.ok(result.context.includes(id));
          assert.ok(!summarizedThreadIds.includes(threadId));
          const idle = await read(threadId, {
            maxCharacters,
            cursor: result.cursor,
          });
          assert.equal(idle.context, "");
          assert.equal(idle.composition.leftOutCount, 0);
        }
      }
      const clipped = await read(latest.id, { maxCharacters: 4096 });
      assert.equal(
        clipped.composition.leftOutCount + clipped.composition.threadIds.length,
        total + 1,
      );
      for (const id of clipped.composition.summarizedThreadIds)
        assert.ok(clipped.context.includes(id));
      const branch = await post(channel, "Check the packing order.", latest.id);
      await place(branch, total + 1);
      const evidence = await post(
        channel,
        "The loading bay is ready.",
        branch.id,
      );
      await place(evidence, total + 2);
      const expected = [root, ...rows, branch, evidence];
      const timeline = await db
        .select({ id: threads.id, at: threads.publishedAt })
        .from(threads)
        .where(eq(threads.rootId, root.id))
        .orderBy(threads.publishedAt);
      assert.equal(timeline.length, expected.length);
      assert.ok(
        timeline.every(
          (row, i) =>
            row.id === expected[i].id && Date.parse(row.at) === start + i,
        ) && start + total + 2 < Date.now(),
        "The root, replies, nested question and evidence must precede the edits in order.",
      );
      const nested = await read(branch.id, { maxCharacters: 8192 });
      for (const row of [root, latest, branch, evidence])
        assert.ok(nested.context.includes(row.body), row.body);
      assert.equal(calls.length, before);
      await run(owner, "context.editThread", {
        threadId: latest.id,
        part: "preceding",
        summary: "The coordinator has checked the route.",
      });
      const manual = await read(latest.id, { maxCharacters: 8192 });
      assert.match(manual.context, /coordinator has checked/);
      assert.ok(manual.context.includes(latest.body));
      assert.ok(manual.context.includes(evidence.body));
      assert.equal(calls.length, before);
      // Explicit viewing can create an editable whole discussion. Its
      // original coverage outgrows the device's ID list, not its authority.
      await view(root.id, ["following"]);
      const curated = "Keep only the agreed crane instructions.";
      await run(owner, "context.editThread", {
        threadId: root.id,
        part: "following",
        summary: curated,
      });
      const extra = await post(channel, "The operator has signed in.", root.id);
      const kept = await read(root.id, { maxCharacters: 8192 });
      assert.equal(occurrences(kept.context, curated), 1);
      assert.equal(occurrences(kept.context, extra.body), 1);
      assert.equal(kept.composition.parts.replies.edited, true);
      assert.ok(kept.composition.threadIds.length <= 4096);
      const verify = () =>
        run(owner, "agentRun.checkPreparedContext", {
          channelId: channel,
          threadId: root.id,
          cursor: kept.cursor,
        });
      assert.deepEqual(await verify(), { allowed: true });
      await run(owner, "thread.update", {
        threadId: rows[82].id,
        body: "Corrected crate label.",
      });
      assert.deepEqual(await verify(), { allowed: false });
      const refreshed = await read(root.id, {
        cursor: kept.cursor,
        maxCharacters: 8192,
      });
      assert.equal(refreshed.composition.mode, "rebuild");
      assert.ok(!refreshed.context.includes(curated));
    },
  );
  await attributionCases(t, {
    db,
    room,
    post,
    read,
    view,
    owner,
    reader,
    run,
    removeReader,
    addReader,
  });
  await projectionCases(t, {
    db,
    workspace,
    room,
    owner,
    reader,
    run,
    post,
    read,
    view,
    addReader,
    removeReader,
    calls,
    duringRank: (hook) => {
      onRank = hook;
    },
  });
});
