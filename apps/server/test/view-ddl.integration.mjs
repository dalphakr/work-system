import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { exerciseRowPreview } from "./row-preview.fixture.mjs";

// 08 DE-09, DE-14, DH-03: CREATE, ALTER and DROP VIEW record view changes
// that Original applies, History keeps and Revert puts back.
test("DE-09 records view DDL and DE-14 applies it on Original", async (t) => {
  await exerciseRowPreview(t, undefined, async ({ a, b, db, invoke, rdb }) => {
    const pg = db.$client;
    const uuid7 = async () => (await pg`select uuidv7()::text as id`)[0].id;
    let seq = 0;
    const record = async ({ branch: _branch, ...change }) => ({
      ...change,
      id: randomUUID(),
      targetId: await uuid7(),
      seq: ++seq,
      version: 1,
      recordedBy: a.id,
      recordedAgent: null,
      recordedAt: new Date().toISOString(),
    });
    const base = { rdb, branch: "original", local_changes: [] };
    const view = (sql, local_changes = []) =>
      invoke(a, "view.execute", { ...base, local_changes, sql });
    const apply = async (...dataChanges) =>
      invoke(a, "data.apply", { rdb, requestId: await uuid7(), dataChanges });
    const definition = async (name) =>
      (await pg`select pg_get_viewdef(to_regclass(${name})) as q`)[0].q;
    await invoke(a, "rdb.update", { rdbId: rdb, require_review: false });

    const created = await view(
      "create view people_names as select id, name from people where name <> ''",
    );
    assert.equal(created.changes.length, 1);
    const [create] = created.changes;
    assert.equal(create.before, null);
    assert.equal(create.after.schema, "public");
    assert.equal(create.after.name, "people_names");
    assert.deepEqual(
      create.after.columns.map((c) => [c.name, c.type]),
      [
        ["id", "bigint"],
        ["name", "text"],
      ],
    );
    // Calculation leaves the original untouched.
    assert.equal(await definition("public.people_names"), null);
    const recordedCreate = await record(create);
    // A second view reads the new view on the same branch (DV-20 order).
    const [nested] = (
      await view(
        "create view people_upper as select id, upper(name) as name from people_names",
        [recordedCreate],
      )
    ).changes;
    const recordedNested = await record(nested);
    assert.equal(
      (await apply(recordedCreate, recordedNested)).state,
      "applied",
    );
    assert.match(await definition("public.people_upper"), /people_names/);
    assert.deepEqual(
      (
        await invoke(b, "data.query", {
          rdb,
          query_id: await uuid7(),
          sql: "select name from people_upper order by id",
        })
      ).rows,
      [["EXISTING"]],
    );

    // Replace, rename and comment are each one change against the applied view.
    const [replace] = (
      await view(
        "create or replace view people_names as select id, name, length(name) as size from people",
      )
    ).changes;
    assert.equal(replace.before.name, "people_names");
    assert.equal(replace.after.columns.length, 3);
    const [rename] = (
      await view("alter view people_upper rename to people_shout")
    ).changes;
    assert.equal(rename.after.name, "people_shout");
    const [comment] = (
      await view("comment on view people_names is 'Named people'")
    ).changes;
    assert.equal(comment.after.description, "Named people");
    assert.equal((await apply(await record(replace))).state, "applied");
    // The recorded previous definition no longer matches: a conflict.
    assert.equal((await apply(await record(comment))).state, "conflicts");
    assert.equal((await apply(await record(rename))).state, "applied");
    assert.equal(await definition("public.people_upper"), null);
    assert.match(await definition("public.people_shout"), /upper/);
    // WITH CHECK OPTION is kept as the check_option option and applied again.
    const [checked] = (
      await view(
        "create view named_ids as select id, name from people where id > 0 with local check option",
      )
    ).changes;
    assert.deepEqual(checked.after.options, ["check_option=local"]);
    assert.equal((await apply(await record(checked))).state, "applied");
    assert.deepEqual(
      (
        await pg`select reloptions from pg_class where oid = to_regclass('public.named_ids')`
      )[0].reloptions,
      ["check_option=local"],
    );
    // Options other than the check option are refused like WITH (...).
    await assert.rejects(
      view("alter view named_ids set (security_barrier = true)"),
      { code: "invalid_input" },
    );

    // DROP without CASCADE fails like PostgreSQL; with CASCADE it removes the
    // dependent view first.
    await assert.rejects(view("drop view people_names"), {
      code: "sql_error",
    });
    const dropped = (await view("drop view people_names cascade")).changes;
    assert.deepEqual(
      dropped.map((c) => [c.before.name, c.after]),
      [
        ["people_shout", null],
        ["people_names", null],
      ],
    );
    const drops = await Promise.all(dropped.map(record));
    assert.equal((await apply(...drops)).state, "applied");
    assert.equal(await definition("public.people_names"), null);

    // History lists the removal and Revert recreates both views.
    const [item] = (await invoke(b, "dataHistory.list", { rdb })).items;
    assert.deepEqual(
      item.changes.map((c) => c.id),
      drops.map((c) => c.id),
    );
    const reverted = await invoke(a, "dataHistory.revert", {
      id: item.id,
      branch: "original",
      local_changes: [],
      includeViews: true,
    });
    assert.deepEqual(reverted.conflicts, []);
    assert.deepEqual(
      reverted.changes.map((c) => [c.after.name, c.before]),
      [
        ["people_names", null],
        ["people_shout", null],
      ],
    );
    const restores = [];
    for (const c of reverted.changes) restores.push(await record(c));
    assert.equal((await apply(...restores)).state, "applied");
    assert.match(await definition("public.people_shout"), /upper/);

    // DQ-12 still applies inside view definitions.
    await assert.rejects(
      view("create view settings as select set_config('role', 'x', false)"),
      { code: "invalid_input" },
    );
  });
});
