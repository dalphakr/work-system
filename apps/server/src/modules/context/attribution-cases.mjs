import assert from "node:assert/strict";
import { threads } from "@work-system/db/schema/conversations";
import { contextCommands } from "@work-system/protocol/context";
import { eq } from "drizzle-orm";
import { context } from "../../context.ts";
import { assemble } from "./assemble.ts";

export async function attributionCases(
  t,
  { db, room, post, read, view, owner, reader, run, removeReader, addReader },
) {
  const share = (channel, source, body, parent) =>
    post(channel, body, parent?.id, { sourceThreadId: source.id });
  const update = (source, body) =>
    run(owner, "thread.update", { threadId: source.id, body });
  const inspect = async (thread, parts = ["preceding"]) =>
    contextCommands.getThread.output.parse(
      await view(thread.id, parts, reader),
    );
  const narrow = (id, excluded) =>
    db.transaction((tx) =>
      assemble(
        context(tx, owner),
        { threadId: id, excludeThreadIds: [] },
        {
          channelContext: true,
          post: (p) => p.public,
          source: async (s) => s.channelId !== excluded,
        },
      ),
    );
  const headers = (text) =>
    text.split("\n").filter((line) => line.startsWith("<shared_from "));
  const direct = (id, card) =>
    `<shared_from thread="${id}" shared_into="current" via="${card}">`;
  const upstream = (id, next) =>
    `<shared_from thread="${id}" role="upstream_discussion" shared_into="${next}">`;
  const forwarding = (id, card) =>
    `<shared_from thread="${id}" role="forwarding_discussion" shared_into="current" via="${card}">`;

  await t.test(
    "each visible discussion identifies its actual receiving card across cuts and delta replies",
    async () => {
      const a = await room("Exhibit makers", "group_dm"),
        b = await room("Gallery crew", "group_dm"),
        c = await room("Opening night");
      const source = await post(a, "A paper model was tested.");
      const detail = await post(a, "The model held six books.", source.id);
      const bridge = await share(b, source, "Arrange an exhibit.");
      const addition = await post(
        b,
        "Installation starts before dawn.",
        bridge.id,
      );
      const card = await share(c, bridge, "Check the hall.");
      const target = await post(c, "Summarize each handoff.", card.id);
      const expected = [
        upstream(source.id, bridge.id),
        forwarding(bridge.id, card.id),
      ];
      const full = await read(target.id, {}, reader);
      for (const text of [
        full.context,
        (await inspect(target)).preceding,
        (await narrow(target.id)).context,
      ]) {
        assert.deepEqual(headers(text), expected);
        const [first, second] = text.split("</shared_from>");
        assert.ok(
          first.includes(detail.body) && !first.includes(addition.body),
        );
        assert.ok(
          second.includes(addition.body) && !second.includes(detail.body),
        );
      }
      assert.equal(
        (await read(target.id, { cursor: full.cursor }, reader)).context,
        "",
      );
      const newSource = await post(a, "One panel bent.", source.id);
      const firstDelta = await read(target.id, { cursor: full.cursor }, reader);
      assert.equal(firstDelta.composition.mode, "delta");
      assert.deepEqual(headers(firstDelta.context), [expected[0]]);
      assert.deepEqual(firstDelta.composition.threadIds, [newSource.id]);
      const newReply = await post(
        b,
        "Close the gallery until Tuesday.",
        bridge.id,
      );
      const secondDelta = await read(
        target.id,
        { cursor: firstDelta.cursor },
        reader,
      );
      assert.equal(secondDelta.composition.mode, "delta");
      assert.deepEqual(headers(secondDelta.context), [expected[1]]);
      assert.deepEqual(secondDelta.composition.threadIds, [newReply.id]);

      await removeReader(a);
      const cut = await read(target.id, { cursor: secondDelta.cursor }, reader);
      assert.equal(cut.composition.mode, "rebuild");
      for (const text of [
        cut.context,
        (await narrow(target.id, a)).context,
        (await inspect(target)).preceding,
      ]) {
        assert.deepEqual(headers(text), [direct(bridge.id, card.id)]);
        for (const excluded of [
          source.id,
          detail.id,
          source.body,
          "Exhibit makers",
          "upstream_discussion",
          "forwarding_discussion",
        ])
          assert.ok(!text.includes(excluded));
      }
      await addReader(a);
      const restored = await read(target.id, { cursor: cut.cursor }, reader);
      assert.equal(restored.composition.mode, "rebuild");
      assert.deepEqual(headers(restored.context), expected);
      await removeReader(b);
      const hidden = await read(target.id, { cursor: restored.cursor }, reader);
      for (const response of [
        hidden,
        await narrow(target.id, b),
        await inspect(target),
      ]) {
        for (const excluded of [
          "<shared_from",
          source.id,
          bridge.id,
          addition.id,
          "Gallery crew",
          "Exhibit makers",
          "shared_into=",
          "forwarding_discussion",
        ])
          assert.ok(!JSON.stringify(response).includes(excluded));
      }
      await addReader(b);
      await db
        .update(threads)
        .set({ sourceThreadId: card.id })
        .where(eq(threads.id, source.id));
      assert.deepEqual(
        headers((await read(target.id, {}, reader)).context),
        expected,
      );
    },
  );

  await t.test(
    "parallel cards, a forwarded reply and an overlapping path cannot invent a chain",
    async () => {
      const a = await room("Acoustics"),
        b = await room("Seating"),
        c = await room("Lighting"),
        d = await room("Box office");
      const left = await post(a, "Curtains absorb sound.");
      const separate = await post(c, "Lamps are on a timer.");
      const bridge = await share(b, left, "Book the rehearsal.");
      const reply = await post(b, "Four rows will stay empty.", bridge.id);
      const first = await share(d, reply, "Schedule a tour.");
      const parallel = await share(d, separate, "Check the lamp timer.", first);
      const question = await post(d, "What is still open?", parallel.id);
      const graph = (await read(question.id, {}, reader)).context;
      assert.deepEqual(
        new Set(headers(graph)),
        new Set([
          `<shared_from thread="${left.id}" role="upstream_discussion" shared_into="${reply.id}" via="${bridge.id}">`,
          forwarding(reply.id, first.id),
          direct(separate.id, parallel.id),
        ]),
      );
      const overlap = await share(d, left, "Ask about both topics.", parallel);
      const target = await post(d, "Combine the instructions.", overlap.id);
      const combined = (await read(target.id, {}, reader)).context;
      assert.equal(combined.split(left.body).length, 2);
      assert.deepEqual(
        new Set(headers(combined)),
        new Set([
          direct(left.id, overlap.id),
          direct(reply.id, first.id),
          direct(separate.id, parallel.id),
        ]),
      );
      assert.doesNotMatch(
        combined,
        /upstream_discussion|forwarding_discussion/,
      );
    },
  );

  await t.test(
    "only the selected Earlier's own comparison proves changes and removals",
    async () => {
      const c = await room("Delivery calendar"),
        d = await room("Outside calendar");
      const original = await post(c, "We are opening on Friday.");
      const ask = await post(c, "Which day should we advertise?", original.id);
      const later = await post(c, "Correction: use Saturday.", original.id);
      const normal = await inspect(ask);
      assert.ok(normal.sections.preceding.some((row) => row.kind === "change"));
      assert.ok(
        normal.sections.preceding.every(
          (row) => !Object.hasOwn(row, "afterEdit"),
        ),
      );
      await run(owner, "context.editThread", {
        threadId: ask.id,
        part: "preceding",
        summary: "Use the date in the signed letter.",
      });
      const clean = await inspect(ask);
      assert.equal(clean.summaries.preceding.changesSinceEdit, 0);
      assert.ok(
        clean.sections.preceding.every(
          (row) => !Object.hasOwn(row, "afterEdit"),
        ),
      );
      await update(original, "The exhibition opens at noon.");
      await update(later, "A note from the front desk.");
      const selected = await inspect(ask, ["preceding", "body", "following"]);
      const proven = selected.sections.preceding.filter((e) => e.afterEdit);
      assert.deepEqual(
        proven.map((e) => [e.kind, e.threadIds]),
        [
          ["change", [original.id]],
          ["removed", [later.id]],
        ],
      );
      assert.equal(
        proven.length,
        selected.summaries.preceding.changesSinceEdit,
      );
      assert.equal(
        Object.values(selected.sections)
          .flat()
          .filter((e) => e.afterEdit).length,
        2,
      );
      assert.ok(!selected.preceding.includes("afterEdit"));
      assert.ok(
        !(await read(ask.id, {}, reader)).context.includes("afterEdit"),
      );
      const child = await post(c, "Confirm the opening time.", ask.id);
      const card = await share(d, ask, "Confirm the published date.");
      const inherited = await inspect(child),
        shared = await inspect(card);
      for (const output of [inherited, shared]) {
        assert.ok(output.sections.preceding.some((e) => e.kind === "change"));
        assert.ok(
          output.sections.preceding.every(
            (e) => !Object.hasOwn(e, "afterEdit"),
          ),
        );
        assert.equal(output.summaries.preceding.changesSinceEdit, 0);
      }
      assert.ok(
        shared.sections.preceding.some((e) => e.kind === "removed" && e.shared),
      );
      await run(owner, "context.editThread", {
        threadId: ask.id,
        part: "preceding",
        reset: true,
      });
      const gone = await post(c, "Withdraw this announcement.", original.id);
      await post(c, "Keep this separate reply.", gone.id);
      await run(owner, "thread.delete", { threadId: gone.id });
      const tombstone = await inspect(original, ["following"]);
      assert.ok(tombstone.sections.following.some((e) => e.kind === "removed"));
      assert.ok(
        tombstone.sections.following.every(
          (e) => !Object.hasOwn(e, "afterEdit"),
        ),
      );
    },
  );
}
