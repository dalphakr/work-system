import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { prepareOriginalRowTracking } from "@work-system/db/original-row-edits";
import { builtinRdbSettings } from "@work-system/db/schema/builtin-rdb";
import { exerciseRowPreview } from "./row-preview.fixture.mjs";

test("DE-05 reads only the caller's confirmed row and the conflicting columns", async (t) => {
  await exerciseRowPreview(
    t,
    undefined,
    async ({ a, b, db, rdb, invoke }) => {
      const pg = db.$client;
      const uuid7 = async () => (await pg`select uuidv7()::text as id`)[0].id;
      const targetId = await uuid7();
      await db
        .insert(builtinRdbSettings)
        .values({ workspaceId: rdb, requireReview: false });
      await pg.begin(async (c) => {
        await c`set local role ws_sql_writer`;
        await c`create table public.items(id int primary key, label text, note text)`;
        await c`insert into public.items values(1,'First','unchanged')`;
      });
      const relationOid = Number(
        (await pg`select 'public.items'::regclass::oid as oid`)[0].oid,
      );
      const table = { schema: "public", table: "items", relationOid };
      await db.transaction((tx) =>
        prepareOriginalRowTracking(
          tx,
          { workspaceId: rdb, rdbId: rdb, memberId: a.id },
          table,
        ),
      );
      const selection = {
        ...table,
        rdb,
        branch: "original",
        local_changes: [],
        row_key: {
          kind: "primary",
          columns: [{ name: "id", type: "int4" }],
          oldValues: [{ type: "int4", text: "1" }],
        },
      };
      const seen = await invoke(b, "row.beginEdit", selection);
      async function calculated(command, extra, seq) {
        const {
          changes: [{ branch, ...fields }],
        } = await invoke(b, command, { ...selection, ...seen, ...extra });
        return {
          ...fields,
          id: randomUUID(),
          targetId,
          seq,
          version: 1,
          recordedAt: new Date().toISOString(),
          recordedAgent: null,
          recordedBy: b.id,
          targetKind: "table",
        };
      }
      const update = await calculated(
        "row.update",
        { values: { label: "Mine" } },
        1,
      );
      const deletion = await calculated("row.delete", {}, 2);
      const apply = (input) => invoke(b, "data.apply", input);
      const get = (who, input) => invoke(who, "data.getApplyConflict", input);
      const rejected = { status: 404, code: "not_found" };
      const text = (value) => ({ type: "text", text: value });
      await pg`update public.items set label='Current', note=null where id=1`;
      const input = {
        rdb,
        requestId: await uuid7(),
        dataChanges: [update, deletion],
      };
      const failed = await apply(input);
      assert.deepEqual(
        failed.conflicts.map((c) => c.id),
        [update.id],
      );
      const request = { ...input, changeId: update.id };
      const first = await get(b, request);
      assert.deepEqual(first, {
        kind: "update_update",
        id: update.id,
        version: 1,
        stamp: first.stamp,
        choices: ["keep_original", "keep_mine"],
        columns: [
          {
            name: "label",
            current: text("Current"),
            recorded: text("First"),
            mine: text("Mine"),
          },
        ],
      });
      assert.deepEqual(await get(b, request), first);
      assert.deepEqual(await apply(input), failed);
      await assert.rejects(
        get(b, { ...request, changeId: deletion.id }),
        rejected,
      );
      await assert.rejects(
        get(b, { ...request, dataChanges: [deletion, update] }),
        rejected,
      );
      await assert.rejects(get(b, { ...request, rdb: randomUUID() }), rejected);
      await assert.rejects(get(a, request), rejected);
      const del = { rdb, requestId: await uuid7(), dataChanges: [deletion] };
      assert.equal((await apply(del)).state, "conflicts");
      const deleted = await get(b, { ...del, changeId: deletion.id });
      assert.equal(deleted.kind, "delete_update");
      assert.deepEqual(deleted.columns, [
        {
          name: "label",
          current: text("Current"),
          recorded: text("First"),
          mine: null,
        },
        {
          name: "note",
          current: text(null),
          recorded: text("unchanged"),
          mine: null,
        },
      ]);
      await pg`update public.items set label='Newer' where id=1`;
      const next = await get(b, request);
      assert.notEqual(first.stamp, next.stamp);
      assert.deepEqual(next.columns[0].current, text("Newer"));
      await invoke(b, "rdb.leave", { rdbId: rdb });
      await assert.rejects(get(b, request), { status: 403, code: "forbidden" });
      await invoke(b, "rdb.join", { rdbId: rdb });
      await pg.begin(async (c) => {
        await c`delete from public.items where id=1`;
        await c`insert into public.items values(1,'Newer',null)`;
      });
      const replaced = await get(b, request);
      assert.equal(replaced.kind, "identity_unverified");
      assert.deepEqual(replaced.columns, []);
      assert.deepEqual(replaced.choices, ["keep_original"]);
      assert.deepEqual(
        (await pg`select label from public.items`).map((r) => r.label),
        ["Newer"],
      );
      assert.equal(
        (await invoke(b, "dataHistory.list", { rdb })).items.length,
        0,
      );
    },
    true,
  );
});
