import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { prepareOriginalRowTracking } from "@work-system/db/original-row-edits";
import { builtinRdbSettings } from "@work-system/db/schema/builtin-rdb";
import { exerciseRowPreview } from "./row-preview.fixture.mjs";

test("DR-14 classifies only an occupied destination of the witnessed identifying key", async (t) => {
  await exerciseRowPreview(
    t,
    undefined,
    async ({ a, b, db, rdb, invoke }) => {
      const pg = db.$client;
      await db
        .insert(builtinRdbSettings)
        .values({ workspaceId: rdb, requireReview: false });
      await pg.begin(async (c) => {
        await c`set local role ws_sql_writer`;
        await c`create table public.labels (code text, part int, note text, unique nulls not distinct(code,part))`;
        await c`insert into public.labels values ('a',1,'original'),('b',2,'private payload')`;
        await c`insert into public.people(id,name) values(4,'Other')`;
      });
      const uuid7 = async () => (await pg`select uuidv7() as id`)[0].id;
      const cell = (type, text) => ({ type, text });
      async function prepare(table, kind, columns, oldValues, values) {
        const relationOid = Number(
          (await pg`select to_regclass(${"public." + table})::oid as oid`)[0]
            .oid,
        );
        const target = { schema: "public", table, relationOid };
        await db.transaction((tx) =>
          prepareOriginalRowTracking(
            tx,
            { workspaceId: rdb, rdbId: rdb, memberId: a.id },
            target,
          ),
        );
        const input = {
          ...target,
          rdb,
          branch: "original",
          local_changes: [],
          row_key: { kind, columns, oldValues },
        };
        const observed = await invoke(b, "row.beginEdit", input);
        const {
          changes: [{ branch, ...calculated }],
        } = await invoke(b, "row.update", { ...input, ...observed, values });
        const change = {
          ...calculated,
          id: randomUUID(),
          version: 1,
          seq: 1,
          targetKind: "table",
          targetId: await uuid7(),
          recordedAt: new Date().toISOString(),
          recordedBy: b.id,
          recordedAgent: null,
        };
        return { rdb, requestId: await uuid7(), dataChanges: [change] };
      }
      const pk = await prepare(
        "people",
        "primary",
        [{ name: "id", type: "int8" }],
        [cell("int8", "1")],
        { id: "2" },
      );
      const uk = await prepare(
        "labels",
        "unique",
        [
          { name: "code", type: "text" },
          { name: "part", type: "int4" },
        ],
        [cell("text", "a"), cell("int4", "1")],
        { code: "b", part: null },
      );
      const other = await prepare(
        "people",
        "primary",
        [{ name: "id", type: "int8" }],
        [cell("int8", "1")],
        { id: "3", name: "Occupied" },
      );
      await pg`update public.people set id=2,name='Occupied' where id=4`;
      await pg`update public.labels set part=null where code='b'`;
      const get = (input, person = b, options = { includeKeyConflict: true }) =>
        invoke(person, "data.getApplyConflict", {
          ...input,
          changeId: input.dataChanges[0].id,
          ...options,
        });
      for (const input of [pk, uk, other]) {
        const result = await invoke(b, "data.apply", input);
        assert.equal(result.state, "conflicts");
        assert.equal(result.conflicts[0].id, input.dataChanges[0].id);
      }
      for (const input of [pk, uk]) {
        const detail = await get(input);
        assert.deepEqual(detail, {
          kind: "key_occupied",
          choices: ["keep_original"],
          columns: [],
          id: input.dataChanges[0].id,
          version: 1,
          stamp: detail.stamp,
        });
        assert.equal((await get(input, b, {})).kind, "unclassified");
      }
      assert.equal((await get(other)).kind, "unclassified");
      await assert.rejects(get(pk, a), { status: 404, code: "not_found" });
      await invoke(b, "rdb.leave", { rdbId: rdb });
      await assert.rejects(get(uk), { status: 403, code: "forbidden" });
      await invoke(b, "rdb.join", { rdbId: rdb });
      await pg`update public.people set id=4,name='Other' where id=2`;
      assert.equal((await get(pk)).kind, "unclassified");
      await pg`update public.labels set part=2 where code='b'`;
      assert.equal((await get(uk)).kind, "unclassified");
      await pg`update public.labels set part=null where code='b'`;
      assert.equal((await get(uk)).kind, "key_occupied");
      await pg.begin(async (c) => {
        await c`delete from public.labels where code='a'`;
        await c`insert into public.labels values('a',1,'original')`;
      });
      assert.equal((await get(uk)).kind, "identity_unverified");
      assert.equal(
        (await invoke(b, "data.apply", { ...pk, requestId: await uuid7() }))
          .state,
        "applied",
      );
      await pg`update public.people set id=1 where id=2`;
      // A CHECK added after the edit changes the supported definition. Its
      // rejection at apply time cannot prove that the requested key is taken.
      await pg`alter table public.people add check (id <> 3)`;
      const withCheck = { ...other, requestId: await uuid7() };
      assert.equal(
        (await invoke(b, "data.apply", withCheck)).state,
        "conflicts",
      );
      const unsupported = await get(withCheck);
      assert.notEqual(unsupported.kind, "key_occupied");
      assert.deepEqual(unsupported.columns, []);
      assert.deepEqual(
        (await pg`select name from public.people order by id`).map(
          (r) => r.name,
        ),
        ["Existing", "Other"],
      );
      assert.equal(
        (await invoke(b, "dataHistory.list", { rdb })).items.length,
        1,
      );
    },
    true,
  );
});
