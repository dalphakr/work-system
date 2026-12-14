import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { exerciseRowPreview } from "./row-preview.fixture.mjs";

const nextId = async (db) => (await db.$client`select uuidv7() as id`)[0].id;
const fence = (name, sql) => ["```sql " + name, sql, "```"].join("\n");
const people = fence("people", "select name from public.people order by id");

test("01 I-19, 08 EV-09 an unsent draft runs its named query where it will be posted", async (t) => {
  await exerciseRowPreview(
    t,
    undefined,
    async ({ a, b, db, invoke, channelId }) => {
      const run = async (who, source, block = "people") =>
        invoke(who, "docQuery.run", {
          query_id: await nextId(db),
          block,
          source: { kind: "draft", ...source },
        });
      const lounge = await invoke(a, "channel.create", { name: "lounge" });
      await invoke(b, "channel.join", { channelId: lounge.id });

      // A workspace channel and a project channel both read Original (EV-04).
      for (const place of [lounge.id, channelId]) {
        const result = await run(b, { channelId: place, body: people });
        assert.equal(result.branch, "original");
        assert.equal(result.rows[0][0], "Existing");
        assert.match(result.sql, /from public\.people/);
      }
      // The block is read from the sent body.
      await assert.rejects(
        run(b, { channelId: lounge.id, body: people }, "missing"),
        { code: "conflict" },
      );
      // Shared SQL needs a project channel (EV-05).
      await assert.rejects(
        run(
          b,
          {
            channelId: lounge.id,
            body: fence("shared", 'select * from {{ "/queries/active" }} q'),
          },
          "shared",
        ),
        {
          code: "invalid_input",
          message: "Shared queries are available in project channels.",
        },
      );
      // Writes stay read-only, and nothing changes (EV-03).
      await assert.rejects(
        run(
          b,
          {
            channelId: lounge.id,
            body: fence("wipe", "delete from public.people"),
          },
          "wipe",
        ),
        { code: "read_only", message: "Queries in documents are read-only." },
      );
      assert.equal(
        (await run(b, { channelId: lounge.id, body: people })).rows[0][0],
        "Existing",
      );
      // The row being edited runs where its thread is.
      const post = await invoke(a, "thread.create", {
        channelId: lounge.id,
        body: "Before",
      });
      const edited = await run(a, {
        channelId: lounge.id,
        threadId: post.id,
        body: people,
      });
      assert.equal(edited.branch, "original");
      // A channel the reader can't see is not found.
      await assert.rejects(run(b, { channelId: randomUUID(), body: people }), {
        code: "not_found",
      });
    },
  );
});
