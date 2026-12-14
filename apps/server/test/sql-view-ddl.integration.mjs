import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { exerciseRowPreview } from "./row-preview.fixture.mjs";

// 08 DE-09, DV-20: the SQL editor sends view DDL through view.execute in
// statement order, so a view reads a column the same batch adds, and a write
// on a branch holding a view change still reaches data.execute.
test("DE-09 SQL editor batches route view DDL in order", async (t) => {
  await exerciseRowPreview(t, undefined, async ({ a, invoke, rdb, branch, db }) => {
    const uuid7 = async () =>
      (await db.$client`select uuidv7()::text as id`)[0].id;
    const execute = async (sql, local_changes = []) =>
      invoke(a, "data.execute", {
        rdb,
        branch,
        query_id: await uuid7(),
        sql,
        local_changes,
      });
    const batch = await execute(
      "alter table public.people add column tier text;\ncreate view public.tier_view as select id, tier from public.people;",
    );
    assert.deepEqual(
      batch.changes.map((c) => [c.tableName, c.after?.kind ?? null]),
      [
        ["people", null],
        ["tier_view", "view"],
      ],
    );
    assert.deepEqual(
      batch.changes[1].after.columns.map((c) => c.name),
      ["id", "tier"],
    );

    const [created] = (
      await execute("create view public.names as select id from public.people")
    ).changes;
    const targetId = await uuid7();
    const { branch: _branch, ...fields } = created;
    const local = [
      {
        ...fields,
        id: randomUUID(),
        targetId,
        seq: 1,
        version: 1,
        recordedBy: a.id,
        recordedAgent: null,
        recordedAt: new Date().toISOString(),
      },
    ];
    const read = await invoke(a, "data.query", {
      rdb, branch, query_id: await uuid7(), sql: "select id from public.names order by id", local_changes: local,
    });
    const original = await invoke(a, "data.query", {
      rdb, query_id: await uuid7(), sql: "select id from public.people order by id",
    });
    assert.deepEqual(read.rows, original.rows);
    const later = await execute(
      "alter view public.names rename to people_ids;\ncomment on view public.people_ids is 'Ids';\ndrop view public.people_ids;",
      local,
    );
    assert.deepEqual(
      later.changes.map((c) => [c.before?.name, c.after?.name ?? null]),
      [
        ["names", "people_ids"],
        ["people_ids", "people_ids"],
        ["people_ids", null],
      ],
    );
    await assert.rejects(execute("select 1;\ndrop view public.missing;"), {
      code: "sql_error",
    });
    // The editor's read attempt classifies the write first.
    await assert.rejects(
      invoke(a, "data.query", {
        rdb,
        branch,
        query_id: await uuid7(),
        sql: "comment on view public.names is 'x'",
        local_changes: local,
      }),
      { code: "read_only" },
    );
  });
});
