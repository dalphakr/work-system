import assert from "node:assert/strict";
import { members } from "@work-system/db/schema/account";
import { builtinRdbSettings } from "@work-system/db/schema/builtin-rdb";
import {
  channelContexts,
  contextSegments,
  threadContexts,
} from "@work-system/db/schema/context";
import { threads } from "@work-system/db/schema/conversations";
import { tableChannels } from "@work-system/db/schema/table-comments";
import { eq } from "drizzle-orm";
import { context } from "../../context.ts";
import { assemble } from "./assemble.ts";

export async function projectionCases(
  t,
  {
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
    duringRank,
  },
) {
  const proof = async (channelId, threadId, cursor, who = reader) =>
    (
      await run(who, "agentRun.checkPreparedContext", {
        channelId,
        threadId,
        cursor,
      })
    ).allowed;
  const card = (channelId, source, body) =>
    post(channelId, body, undefined, { sourceThreadId: source.id });
  const update = (thread, body) =>
    run(owner, "thread.update", { threadId: thread.id, body });
  const edit = (threadId, part, summary) =>
    run(owner, "context.editThread", {
      threadId,
      part,
      ...(summary ? { summary } : { reset: true }),
    });
  const channelView = (channelId, who = reader) =>
    run(who, "context.getChannel", { channelId });
  const note = (channelId, summary) =>
    run(owner, "context.editChannel", { channelId, summary });
  const page = async (threadId, sourceThreadId, fields = {}) =>
    (
      await run(reader, "context.getThread", {
        threadId,
        excerpt: { sourceThreadId, limit: 110, ...fields },
      })
    ).excerpt;
  const changed = { code: "context_changed" };

  await t.test(
    "authorized links stay in live text only, before truncation, search, reuse and manual changes",
    async () => {
      const team = await room("Signers", "group_dm");
      const target = await post(team, "A record with a restricted audience.");
      const c = await room("Site survey");
      const ref = `Review [the floor plans][survey] and [the roster](channel://${team}).\n\n[survey]: thread://${target.id} "Access window"`;
      const root = await post(c, ref);
      const ask = await post(c, "Check the survey.", root.id);
      const denied = (value) => {
        const text = JSON.stringify(value);
        for (const word of [
          target.id,
          team,
          "floor plans",
          "the roster",
          "Access window",
        ])
          assert.ok(!text.includes(word), word);
      };
      const original = await read(ask.id, {}, reader);
      assert.ok(original.context.includes(target.id));
      const initial = await view(ask.id, ["preceding"], reader);
      assert.equal(initial.sections.preceding[0].text, ref);
      denied(initial.summaries.preceding);
      const [built] = await db
        .select()
        .from(threadContexts)
        .where(eq(threadContexts.threadId, ask.id));
      denied(built);
      const narrowed = await db.transaction((tx) =>
        assemble(
          context(tx, owner),
          { threadId: ask.id, excludeThreadIds: [] },
          {
            channelContext: true,
            post: (p) => p.public,
            source: async () => false,
          },
        ),
      );
      denied(narrowed);
      const oldPage = await page(root.id, undefined, { query: "floor plans" });
      const idle = await read(ask.id, { cursor: original.cursor }, reader);
      assert.equal(idle.context, "");
      await removeReader(team);
      assert.equal(await proof(c, ask.id, idle.cursor), false);
      const hidden = await read(ask.id, { cursor: idle.cursor }, reader);
      assert.equal(hidden.composition.mode, "rebuild");
      denied(hidden);
      denied(await channelView(c));
      await assert.rejects(
        page(root.id, undefined, { version: oldPage.version }),
        changed,
      );
      assert.equal(
        (await page(root.id, undefined, { query: "floor plans" })).matchOffset,
        null,
      );
      const long = await post(
        c,
        `See [the floor plans ${"x".repeat(5200)}](thread://${target.id})`,
      );
      denied(await read(long.id, { maxCharacters: 4096 }, reader));
      const before = calls.length;
      await run(owner, "context.refresh", { channelId: c });
      assert.ok(calls.length > before);
      denied(calls.slice(before));
      denied(
        await db
          .select()
          .from(channelContexts)
          .where(eq(channelContexts.channelId, c)),
      );
      await edit(ask.id, "preceding", ref);
      await update(root, `Updated conditions. ${ref}`);
      const concealed = await view(ask.id, ["preceding"], reader);
      assert.deepEqual(
        concealed.sections.preceding.map((p) => p.kind),
        ["edited", "change"],
      );
      denied(concealed);
      denied(await read(ask.id, {}, reader));
      await addReader(team);
      const restored = await view(ask.id, ["preceding"], reader);
      assert.equal(restored.summaries.preceding.summary, ref);
      assert.ok(restored.sections.preceding[1].text.includes(target.id));
      const current = await read(ask.id, {}, reader);
      await edit(ask.id, "preceding", "Check the latest instructions.");
      assert.equal(await proof(c, ask.id, current.cursor), false);
      assert.equal(
        (await db.select().from(threads).where(eq(threads.id, root.id)))[0]
          .body,
        `Updated conditions. ${ref}`,
      );
    },
  );

  await t.test(
    "only visible event snippets and intersecting pages bind visible link targets",
    async () => {
      const c = await room("Sign-off");
      const visible = await room("One", "group_dm"),
        hidden = await room("Two", "group_dm");
      const a = await post(visible, "Inspection notes."),
        b = await post(hidden, "Work schedule.");
      const root = await post(c, "Observe the time limit.");
      const ask = await post(c, "How long?", root.id);
      await post(
        c,
        `Read [Inspection form](thread://${a.id}) first.\n\n[Later heading](thread://${b.id})`,
      );
      const preview = await read(ask.id, {}, reader);
      assert.match(preview.context, /Inspection form/);
      assert.doesNotMatch(preview.context, /Later heading/);
      const long = await post(
        await room("Restricted handout"),
        "x".repeat(3300) +
          ` [Later heading](thread://${b.id}) ` +
          "z".repeat(3600),
      );
      const clipped = await read(long.id, { maxCharacters: 4096 }, reader);
      const full = await read(long.id, {}, reader);
      assert.ok(!clipped.context.includes(b.id) && full.context.includes(b.id));
      await removeReader(hidden);
      assert.equal(await proof(c, ask.id, preview.cursor), true);
      assert.equal(await proof(long.channelId, long.id, clipped.cursor), true);
      assert.equal(await proof(long.channelId, long.id, full.cursor), false);
      await removeReader(visible);
      assert.equal(await proof(c, ask.id, preview.cursor), false);
      assert.doesNotMatch(
        JSON.stringify(await channelView(c)),
        /Inspection form|Later heading/,
      );
    },
  );

  await t.test(
    "manual Body and Replies project the current reader and retain only the exact selected revision",
    async () => {
      const c = await room("Planning notes");
      const team = await room("Project members", "group_dm");
      const original = await post(team, "Shipping address.");
      const md = `Ask [the shift lead](thread://${original.id}).`;
      const topic = await post(
        c,
        "Decision: retain the signed docket. " +
          md +
          " " +
          "Check the instructions. ".repeat(570),
      );
      const before = calls.length;
      for (let i = 0; i < 33; i++)
        await post(c, `Shipment ${i}. ${md}`, topic.id);
      const parts = ["body", "following"];
      await view(topic.id, parts);
      const segments = await db
        .select()
        .from(contextSegments)
        .where(eq(contextSegments.rootId, topic.id));
      assert.ok(segments.length);
      const stored = await db
        .select()
        .from(threadContexts)
        .where(eq(threadContexts.threadId, topic.id));
      for (const source of [calls.slice(before), segments, stored]) {
        assert.doesNotMatch(JSON.stringify(source), /shift lead/);
        assert.ok(!JSON.stringify(source).includes(original.id));
      }
      await removeReader(team);
      for (const part of parts) {
        await edit(topic.id, part, md);
        const visible = await read(topic.id);
        const hidden = await view(topic.id, [part], reader);
        assert.match(visible.context, /shift lead/);
        assert.doesNotMatch(JSON.stringify(hidden), /shift lead/);
        assert.ok(!JSON.stringify(hidden).includes(original.id));
        const idle = await read(topic.id, { cursor: visible.cursor });
        assert.equal(idle.context, "");
        await edit(topic.id, part, "The loading slot has changed.");
        assert.equal(await proof(c, topic.id, idle.cursor, owner), false);
        const next = await read(topic.id);
        assert.equal(await proof(c, topic.id, next.cursor, owner), true);
        await edit(topic.id, part);
        assert.equal(await proof(c, topic.id, next.cursor, owner), false);
      }
    },
  );

  await t.test(
    "one projected header for multiple visits to a channel keeps independent facts and exact note proofs",
    async () => {
      const a = await room("Supplier"),
        b = await room("Inspectors", "group_dm"),
        c = await room("Shop");
      const first = await post(a, "Use the west lobby.");
      const leg = await card(b, first, "Call the supervisor.");
      const back = await card(a, leg, "Decision: use the east bay.");
      const later = await post(a, "Inspect the freight lift.", back.id);
      const extra = await post(a, "Do not forget the key.");
      const destination = await card(c, back, "Confirm the delivery.");
      await run(owner, "context.refresh", { channelId: a });
      const once = (text) => {
        for (const p of [first, leg, back, later, extra])
          assert.equal(text.split(p.body).length, 2, p.body);
      };
      const start = await read(destination.id, {}, reader);
      once(start.context);
      once((await read(back.id, {}, reader)).context);
      once((await view(destination.id, ["preceding"], reader)).preceding);
      await removeReader(b);
      assert.equal(await proof(c, destination.id, start.cursor), false);
      assert.ok(
        !(await read(destination.id, {}, reader)).context.includes(leg.body),
      );
      await addReader(b);
      once((await read(destination.id, {}, reader)).context);
      await note(b, "The coordinator is on standby.");
      const changed = await read(destination.id, {}, reader);
      assert.match(changed.context, /coordinator is on standby/);
      await note(b, "The coordinator is unavailable.");
      assert.equal(await proof(c, destination.id, changed.cursor), false);
    },
  );

  await t.test(
    "live location is versioned on empty and shared data channels and displayed consistently in events",
    async () => {
      const rdb = await room("Original registry", "rdb");
      const table = await room("Stored address", "table");
      const c = await room("Mailroom");
      const rename = (displayName) =>
        db
          .update(builtinRdbSettings)
          .set({ displayName })
          .where(eq(builtinRdbSettings.workspaceId, workspace.id));
      await rename("Original registry");
      const empty = await run(owner, "context.assemble", { channelId: rdb });
      assert.equal(await proof(rdb, undefined, empty.cursor, owner), true);
      const first = await post(rdb, "Update the figures.");
      const notice = await post(rdb, "Refresh complete.");
      const forwarded = await card(c, first, "Copy of the report.");
      const live = await read(forwarded.id);
      const other = await post(c, "A separate program.");
      const independent = await post(c, "Check the time.", other.id);
      const separate = await read(independent.id);
      await rename("Live register");
      const now = await read(forwarded.id, { cursor: live.cursor });
      const raw = await channelView(rdb, owner);
      const primary = await read(first.id);
      assert.equal(raw.location.rdbName, "Live register");
      assert.equal(
        raw.events.find((e) => e.threadId === notice.id).channelName,
        "Live register",
      );
      assert.match(primary.context, /in #Live register/);
      assert.match(now.context, /channel="Live register"/);
      assert.ok(
        !JSON.stringify([now, raw, primary]).includes("Original registry"),
      );
      assert.equal(await proof(rdb, undefined, empty.cursor, owner), false);
      assert.equal(await proof(c, forwarded.id, live.cursor, owner), false);
      assert.equal(
        await proof(c, independent.id, separate.cursor, owner),
        true,
      );
      await db.insert(tableChannels).values({
        workspaceId: workspace.id,
        channelId: table,
        schemaName: "warehouse",
        tableName: "pallets",
      });
      const data = await run(owner, "context.assemble", { channelId: table });
      assert.match(data.context, /channel="pallets"/);
      assert.equal(data.location.schema, "warehouse");
      assert.equal(data.location.rdbName, "Live register");
      await db
        .update(tableChannels)
        .set({ schemaName: "stock" })
        .where(eq(tableChannels.channelId, table));
      assert.equal(await proof(table, undefined, data.cursor, owner), false);
    },
  );

  await t.test(
    "recheck the selected branch after ranking without promoting an unrelated edit",
    async () => {
      for (const change of [
        "unrelated",
        "chosen",
        "relevant",
        "role",
        "note",
      ]) {
        const c = await room(`Schedule ${change}`);
        const goal = await post(c, "Confirm the loading times.");
        const task = await post(
          c,
          "Print the amended schedule. " +
            "Allow time to inspect the trolley. ".repeat(390),
          goal.id,
        );
        const sibling = await post(c, "Arrange a bouquet.", goal.id);
        const remote = await post(c, "Check the wrapping.", sibling.id);
        if (change === "note") await note(c, "Ask the driver first.");
        let ran = false;
        const setRole = (role) =>
          db
            .update(members)
            .set({ role })
            .where(eq(members.id, reader.memberId));
        duringRank(async () => {
          if (change === "unrelated")
            await update(remote, "Order the pink ribbon.");
          if (change === "relevant")
            await update(remote, "Correction: do not use the damaged trolley.");
          if (change === "chosen")
            await update(goal, "Do not approve the new schedule.");
          if (change === "role") await setRole("admin");
          if (change === "note")
            await note(c, "Ask the warehouse manager first.");
          ran = true;
        });
        const before = calls.length;
        try {
          if (change === "unrelated") {
            const result = await read(task.id, {}, reader);
            assert.ok(!result.context.includes("ribbon"));
            assert.equal(
              (await read(task.id, { cursor: result.cursor }, reader)).context,
              "",
            );
            assert.equal(await proof(c, task.id, result.cursor), true);
            assert.equal(calls.length - before, 1);
          } else await assert.rejects(read(task.id, {}, reader), changed);
          assert.ok(ran, change);
        } finally {
          if (change === "role") await setRole("member");
        }
      }
    },
  );

  await t.test(
    "the recovery hint follows long forwarding paths, revocation and a separate direct grant",
    async () => {
      const from = await room("Contracts", "group_dm"),
        through = await room("Review", "group_dm");
      const rooms = [await room("Shipping"), await room("Transfers")];
      const original = await post(
        from,
        "Inspect each record. ".repeat(1360) +
          "The cabinet is beside the letterbox. " +
          "Check each label. ".repeat(1500),
      );
      let current = original;
      for (let i = 0; i < 80; i++)
        current = await card(
          i === 28 ? through : rooms[i % rooms.length],
          current,
          `Transfer ${i}`,
        );
      const dest = await post(
        current.channelId,
        "Where is the cabinet?",
        current.id,
      );
      const short = await card(current.channelId, original, "A second route.");
      const direct = await post(
        short.channelId,
        "Read the dispatch instructions.",
        short.id,
      );
      const opts = { maxCharacters: 65536 };
      const long = await read(dest.id, opts, reader);
      assert.ok(
        long.context.includes(
          `threadId="${dest.id}" excerpt.sourceThreadId="${original.id}"`,
        ),
      );
      const parallel = await read(direct.id, opts, reader);
      const fromPage = await page(dest.id, original.id, {
        query: "beside the letterbox",
      });
      assert.match(fromPage.text, /cabinet is beside the letterbox/);
      const resume = () =>
        page(dest.id, original.id, {
          offset: fromPage.nextOffset,
          version: fromPage.version,
        });
      const next = await resume();
      await removeReader(through);
      await assert.rejects(resume(), { code: "not_found" });
      assert.equal(await proof(dest.channelId, dest.id, long.cursor), false);
      assert.equal(
        await proof(direct.channelId, direct.id, parallel.cursor),
        true,
      );
      assert.ok((await page(direct.id, original.id)).text);
      await addReader(through);
      assert.deepEqual(await resume(), next);
    },
  );

  await t.test(
    "a guarded parent ID cannot reappear through a visible child or event",
    async () => {
      const c = await room("Live replies");
      const source = await post(
        await room("Original record", "group_dm"),
        "Review the shipping quote.",
      );
      const forward = await card(c, source, "Read the approved quote.");
      const hidden = await post(c, "Superseded offer.", forward.id, {
        authorAgent: "legacy writer",
      });
      const reply = await post(c, "The crew is on site.", hidden.id);
      const question = await post(
        c,
        `See [a withdrawn quote](thread://${hidden.id})`,
        reply.id,
      );
      await removeReader(source.channelId);
      const live = await read(question.id, {}, reader);
      const cloud = await db.transaction((tx) =>
        assemble(
          context(tx, owner),
          { threadId: question.id, excludeThreadIds: [] },
          {
            channelContext: true,
            post: (p) => p.public,
            source: async () => false,
          },
        ),
      );
      for (const output of [
        live,
        cloud,
        await view(question.id, ["preceding", "body"], reader),
        await channelView(c),
      ]) {
        const text = JSON.stringify(output);
        assert.ok(text.includes(reply.body));
        assert.ok(!text.includes(hidden.id));
        assert.doesNotMatch(text, /Superseded offer|a withdrawn quote/);
      }
    },
  );

  await t.test(
    "pasted addresses and image alt text are projected before both evidence and public ranking",
    async () => {
      const group = await room("Duty manager", "group_dm");
      const source = await post(group, "Shift handoff.");
      const c = await room("Pasted references");
      const shared = `Schedules at thread://${source.id}, <https://example.test/#/channel/${group}> and ![Loading zone](thread://${source.id}).`;
      const holder = await post(c, shared);
      assert.equal(
        (await page(holder.id, undefined, { limit: 4096 })).text,
        shared,
      );
      const start = await read(holder.id, {}, reader);
      await removeReader(group);
      assert.equal(await proof(c, holder.id, start.cursor), false);
      const before = calls.length;
      await run(owner, "context.refresh", { channelId: c });
      for (const output of [
        calls.slice(before),
        await read(holder.id, {}, reader),
        await page(holder.id, undefined, { limit: 4096 }),
      ]) {
        const body = JSON.stringify(output);
        for (const word of [group, source.id, "Loading zone"])
          assert.ok(!body.includes(word), word);
      }
    },
  );
}
