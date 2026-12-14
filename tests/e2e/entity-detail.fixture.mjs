import assert from "node:assert/strict";
import { postId } from "../../apps/local/src/post-id.ts";

export async function checkEntityDetail(ctx, entityId, leave) {
  const {
    a,
    b,
    invoke,
    db,
    base: { rdb },
  } = ctx;
  const input = {
    rdb,
    entity: "customer",
    entityId,
    key: ["7"],
    branch: "original",
    local_changes: [],
  };
  const detail = (who, extra = {}) =>
    invoke(who, "entity.get", { ...input, ...extra });
  const address = { rdb, schema: "public", table: "customers" };
  const [customer] = (await invoke(a, "table.rows", address)).rows;
  const post = (visibility, body) =>
    invoke(a, "thread.create", {
      id: postId(),
      data_channel: address,
      row_anchor: customer.row_anchor,
      visibility,
      body,
    });
  const shared = await post("public", "Call Ada\nLater");
  const privatePost = await post("private", "Private note");
  await db.$client.begin(async (tx) => {
    await tx`set local role ws_sql_writer`;
    await tx`insert into public.customers values(8,'Second')`;
    await tx`alter table public.deals add column alternate integer references public.customers(id)`;
    await tx`update public.deals set alternate=7 where id=1`;
    await tx`insert into public.deals(id,customer_id,alternate) select i,case when i=22 then 8 else 7 end,case when i=22 then 7 else null end from generate_series(2,22) i`;
    await tx`insert into public.deals values(23,8,null)`;
  });
  for (const who of [a, b]) {
    const found = await detail(who);
    assert.equal(found.entity.id, entityId);
    assert.equal(found.state, "ready");
    assert.deepEqual(found.row.values, { id: "7", name: "Ada" });
    const [deals] = found.linked;
    assert.equal(found.linked.length, 1);
    assert.equal(deals.table_name, "deals");
    assert.equal(deals.row_count, 22);
    assert.equal(deals.rows.length, 20);
    assert.deepEqual(deals.column_groups.map((cols) => cols[0]).sort(), [
      "alternate",
      "customer_id",
    ]);
    assert.deepEqual(
      found.threads.map((t) => t.id).sort(),
      (who === a ? [privatePost.id, shared.id] : [shared.id]).sort(),
    );
    assert.equal(
      found.threads.find((t) => t.id === shared.id).firstLine,
      "Call Ada",
    );
  }
  const entityLink = { entity: input.entity, entityId, key: input.key };
  const related = (who, extra = {}) =>
    invoke(who, "table.rows", {
      rdb,
      schema: "public",
      table: "deals",
      entityLink,
      ...extra,
    });
  const ids = (page) => page.rows.map((row) => Number(row.values.id));
  for (const who of [a, b]) {
    const first = await related(who, { limit: 20 });
    assert.equal(first.row_count, 22);
    assert.deepEqual(
      ids(first),
      Array.from({ length: 20 }, (_, i) => i + 1),
    );
    const last = await related(who, { limit: 20, cursor: first.next_cursor });
    assert.deepEqual(ids(last), [21, 22]);
    assert.equal(last.next_cursor, null);
    assert.deepEqual(
      ids(
        await related(who, {
          sort: { column: "id", direction: "desc" },
          filters: [{ column: "id", operator: ">", value: "20" }],
        }),
      ),
      [22, 21],
    );
    await assert.rejects(
      related(who, {
        entityLink: { ...entityLink, key: ["8"] },
        cursor: first.next_cursor,
      }),
      { code: "invalid_input" },
    );
    await assert.rejects(
      related(who, { entityLink: { ...entityLink, entityId: postId() } }),
      { code: "not_found" },
    );
    await assert.rejects(related(who, { table: "people" }), {
      code: "not_found",
    });
    await assert.rejects(
      related(who, { entityLink: { ...entityLink, key: ["99"] } }),
      { code: "not_found" },
    );
  }
  // The same key order applies to an unpublished definition and a composite FK.
  await db.$client.begin(async (tx) => {
    await tx`set local role ws_sql_writer`;
    await tx`insert into public.compound_unique values ('west',7),('west',8)`;
    await tx`create table public.regions (id integer primary key, zone text, n bigint, foreign key(n,zone) references public.compound_unique(ordinal,code))`;
    await tx`insert into public.regions values (1,'west',7),(2,'west',8)`;
  });
  const branch = ctx.base.branch;
  async function proposedEntity(name, table, columns, label_column) {
    const [proposal] = (
      await invoke(a, "entity.save", {
        rdb,
        branch,
        local_changes: [],
        name,
        definition: {
          display_name: name,
          description: "",
          synonyms: [],
          key_schema: "public",
          key_table: table,
          key_columns: columns,
          label_column,
        },
      })
    ).changes;
    const { branch: recordedBranch, ...c } = proposal;
    assert.equal(recordedBranch, branch);
    return {
      ...c,
      id: postId(),
      targetId: postId(),
      seq: 1,
      version: 1,
      recordedBy: a.id,
      recordedAgent: null,
      recordedAt: new Date().toISOString(),
    };
  }
  const composite = await proposedEntity(
    "zone",
    "compound_unique",
    ["code", "ordinal"],
    null,
  );
  const zone = await invoke(a, "entity.get", {
    rdb,
    branch,
    entity: "zone",
    key: ["west", "7"],
    local_changes: [composite],
  });
  assert.equal(zone.entity.id, composite.after.id);
  assert.deepEqual(zone.row.values, { code: "west", ordinal: "7" });
  assert.deepEqual(zone.linked[0].column_groups, [["zone", "n"]]);
  assert.deepEqual(
    zone.linked[0].rows.map((r) => r.values.id),
    ["1"],
  );
  const linkedRegion = {
    rdb,
    branch,
    schema: "public",
    table: "regions",
    entityLink: {
      entity: "zone",
      entityId: composite.after.id,
      key: ["west", "7"],
    },
    local_changes: [composite],
  };
  assert.deepEqual(ids(await invoke(a, "table.rows", linkedRegion)), [1]);
  await assert.rejects(invoke(b, "table.rows", linkedRegion), {
    code: "invalid_input",
  });
  await db.$client`alter table public.regions drop constraint regions_n_zone_fkey`;
  await assert.rejects(invoke(a, "table.rows", linkedRegion), {
    code: "not_found",
  });
  const people = await proposedEntity("person", "people", ["id"], "name");
  const [insert] = (
    await invoke(a, "row.insert", {
      ...ctx.base,
      local_changes: [],
      values: { name: "Pending" },
    })
  ).changes;
  await ctx.command("local.data.record", {
    ...ctx.scope,
    requestId: postId(),
    baseHash: (await ctx.snapshot()).hash,
    changes: [insert],
  });
  const rowChange = (await ctx.snapshot()).changes.find(
    (c) => c.op === "insert" && c.tableName === "people",
  );
  assert.ok(rowChange);
  const person = {
    rdb,
    branch,
    entity: "person",
    entityId: people.after.id,
    key: [rowChange.after.id.text],
    local_changes: [people, rowChange],
  };
  assert.equal(
    (await invoke(a, "entity.get", person)).row.values.name,
    "Pending",
  );
  assert.equal(
    (await invoke(a, "entity.get", { ...person, local_changes: [people] }))
      .state,
    "missing_row",
  );
  await assert.rejects(invoke(b, "entity.get", person), {
    code: "invalid_input",
  });
  await ctx.edit("1");
  const deleted = (await ctx.snapshot()).changes.find(
    (c) => c.op === "delete" && c.tableName === "people",
  );
  assert.ok(deleted);
  assert.equal(
    (
      await invoke(a, "entity.get", {
        ...person,
        key: ["1"],
        local_changes: [people, deleted],
      })
    ).state,
    "missing_row",
  );
  const absent = await detail(a, { key: ["99"] });
  assert.equal(absent.state, "missing_row");
  assert.deepEqual(absent.linked, []);
  assert.deepEqual(absent.threads, []);
  await assert.rejects(detail(a, { entityId: postId() }), {
    code: "not_found",
  });
  await assert.rejects(detail(a, { key: ["7", "8"] }), {
    code: "invalid_input",
  });
  // Run after the private-RDB transition in the shared two-member fixture.
  return async () => {
    let response, linkedResponse;
    await db.$client.begin(async (tx) => {
      await tx`lock table public.deals in access exclusive mode`;
      response = detail(b).then(
        (result) => ({ result }),
        (error) => ({ code: error.code }),
      );
      linkedResponse = related(b).then(
        (result) => ({ result }),
        (error) => ({ code: error.code }),
      );
      for (let tries = 0; ; tries++) {
        const [state] =
          await db.$client`select count(*)>=2 as waiting from pg_locks where relation='public.deals'::regclass and not granted`;
        if (state.waiting) break;
        assert.ok(tries < 300, "reader reached the linked table");
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      await leave();
    });
    assert.deepEqual(await response, { code: "not_found" });
    assert.deepEqual(await linkedResponse, { code: "not_found" });
  };
}
