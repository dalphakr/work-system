import assert from "node:assert/strict";
import { postId } from "../../apps/local/src/post-id.ts";
import { prepareOriginalRowTracking } from "../../packages/db/src/original-row-edits.ts";
import { stageCustomerDeals } from "./customer-entity.fixture.mjs";

// DV-05: a new table elsewhere on the Issue leaves existing tables readable.
export async function checkRowsBesideIssueTable(ctx) {
  const { a, b, db, base, invoke, scope, command, snapshot } = ctx;
  const { rdb, branch } = base;
  const [create] = await stageCustomerDeals(ctx);
  await db.$client.begin(async (tx) => {
    await tx`set local role ws_sql_writer`;
    await tx`create table public.orders (id integer primary key, customer_id integer references public.customers(id))`;
    await tx`insert into public.orders values (1,7)`;
  });
  const [entity] = (
    await invoke(a, "entity.save", {
      rdb,
      branch,
      local_changes: (await snapshot()).changes,
      name: "customer",
      definition: {
        display_name: "Customer",
        description: "",
        synonyms: [],
        key_schema: "public",
        key_table: "customers",
        key_columns: ["id"],
        label_column: "name",
      },
    })
  ).changes;
  await command("local.data.record", {
    ...scope,
    requestId: postId(),
    baseHash: (await snapshot()).hash,
    changes: [entity],
  });
  const entityId = entity.after.id;
  const read = async (who, local_changes) => {
    const at = { rdb, branch, local_changes };
    const customers = await invoke(who, "table.rows", {
      ...at,
      schema: "public",
      table: "customers",
    });
    const shown = await invoke(who, "table.rows", {
      ...at,
      schema: "public",
      table: "orders",
      entityLink: { entity: "customer", entityId, key: ["7"] },
    });
    const detail = await invoke(who, "entity.get", {
      ...at,
      entity: "customer",
      entityId,
      key: ["7"],
    });
    assert.deepEqual(
      customers.rows.map((r) => r.values),
      [{ id: "7", name: "Ada" }],
    );
    assert.deepEqual(
      shown.rows.map((r) => r.values),
      [{ id: "1", customer_id: "7" }],
    );
    assert.equal(detail.state, "ready");
    assert.deepEqual(detail.row.values, { id: "7", name: "Ada" });
    assert.deepEqual(
      detail.linked
        .find((t) => t.table_name === "orders")
        ?.rows.map((r) => r.values.id),
      ["1"],
    );
    // DV-01: the deals foreign key proposed on this Issue links the Entity
    // before the PR is merged, and its staged row is the related row.
    const [listed] = (await invoke(who, "entity.list", at)).entities;
    assert.deepEqual(
      listed.links.map((l) => [l.table_name, l.columns]),
      [
        ["orders", ["customer_id"]],
        ["deals", ["customer_id"]],
      ],
    );
    assert.deepEqual(
      detail.linked
        .find((t) => t.table_name === "deals")
        ?.rows.map((r) => r.values),
      [{ id: "1", customer_id: "7" }],
    );
    const showAll = await invoke(who, "table.rows", {
      ...at,
      schema: "public",
      table: "deals",
      entityLink: { entity: "customer", entityId, key: ["7"] },
    });
    assert.deepEqual(
      showAll.rows.map((r) => r.values),
      [{ id: "1", customer_id: "7" }],
    );
  };
  // The device's own unpublished table, then the same table published to a PR.
  await read(a, (await snapshot()).changes);
  const staged = await snapshot();
  const recorded = staged.changes.find((c) => c.name === "customer");
  const upload = await command("local.data.upload", {
    ...scope,
    baseHash: staged.hash,
    targetIds: [create.targetId, recorded.targetId],
    destination: "create_pull_request",
    body: "Add deals and Customer",
    draft: false,
  });
  assert.equal(upload.dataVersion, 1);
  for (const who of [a, b]) await read(who, []);
  assert.equal(
    (await db.$client`select to_regclass('public.deals') as rel`)[0].rel,
    null,
  );
}

// DV-08: descriptions, indexes and nullable column additions on the table
// itself keep its rows readable, and an added foreign key links the Entity.
// Editing an added column and then adding another column to the same table
// is still rejected by table.alter, so the two additions use two tables.
export async function checkRowsWithOwnColumnAdds(ctx) {
  const { a, b, db, base, invoke, scope, command, snapshot } = ctx;
  const { rdb, branch } = base;
  await db.$client.begin(async (tx) => {
    await tx`set local role ws_sql_writer`;
    await tx`create table public.customers (id integer primary key, name text not null)`;
    await tx`insert into public.customers values (7,'Ada')`;
    await tx`create table public.orders (id integer primary key)`;
    await tx`insert into public.orders values (1),(2)`;
    await tx`create table public.invoices (id integer primary key)`;
    await tx`insert into public.invoices values (5)`;
    await tx`create table public.regions (code text primary key)`;
    await tx`insert into public.regions values ('eu')`;
  });
  const [orders] =
    await db.$client`select 'public.orders'::regclass::oid::int8::float8 as oid`;
  await ctx.db.transaction((tx) =>
    prepareOriginalRowTracking(
      tx,
      { workspaceId: rdb, rdbId: rdb, memberId: a.id },
      { schema: "public", table: "orders", relationOid: orders.oid },
    ),
  );
  const record = async (changes) =>
    command("local.data.record", {
      ...scope,
      requestId: postId(),
      baseHash: (await snapshot()).hash,
      changes,
    });
  const at = (table) => ({ rdb, branch, schema: "public", table });
  const local = async () => (await snapshot()).changes;
  await record(
    (
      await invoke(a, "comment.set", {
        ...at("customers"),
        local_changes: await local(),
        description: "People who buy",
      })
    ).changes,
  );
  await record(
    (
      await invoke(a, "index.create", {
        ...at("regions"),
        local_changes: await local(),
        index: "regions_code_ix",
        columns: ["code"],
      })
    ).changes,
  );
  await record(
    (
      await invoke(a, "table.alter", {
        ...at("orders"),
        local_changes: await local(),
        addColumn: { name: "note", type: "text" },
      })
    ).changes,
  );
  const filled = await invoke(a, "data.execute", {
    rdb,
    branch,
    query_id: postId(),
    local_changes: await local(),
    sql: "update orders set note='first' where id=1",
  });
  await record(filled.changes);
  await record(
    (
      await invoke(a, "table.alter", {
        ...at("invoices"),
        local_changes: await local(),
        addColumn: {
          name: "customer_id",
          type: "integer",
          references: {
            schema: "public",
            table: "customers",
            column: "id",
            onDelete: "SET NULL",
          },
        },
      })
    ).changes,
  );
  const [entity] = (
    await invoke(a, "entity.save", {
      rdb,
      branch,
      local_changes: await local(),
      name: "customer",
      definition: {
        display_name: "Customer",
        description: "",
        synonyms: [],
        key_schema: "public",
        key_table: "customers",
        key_columns: ["id"],
        label_column: "name",
      },
    })
  ).changes;
  await record([entity]);
  const entityId = entity.after.id;
  const read = async (who, local_changes) => {
    const rows = async (table) =>
      (
        await invoke(who, "table.rows", {
          ...at(table),
          local_changes,
          sort: { column: "id", direction: "asc" },
        })
      ).rows.map((r) => r.values);
    assert.deepEqual(await rows("customers"), [{ id: "7", name: "Ada" }]);
    assert.deepEqual(
      (
        await invoke(who, "table.rows", { ...at("regions"), local_changes })
      ).rows.map((r) => r.values),
      [{ code: "eu" }],
    );
    assert.deepEqual(await rows("orders"), [
      { id: "1", note: "first" },
      { id: "2", note: null },
    ]);
    assert.deepEqual(await rows("invoices"), [{ id: "5", customer_id: null }]);
    const [listed] = (
      await invoke(who, "entity.list", { rdb, branch, local_changes })
    ).entities;
    assert.deepEqual(listed.links, [
      {
        kind: "foreign_key",
        schema_name: "public",
        table_name: "invoices",
        columns: ["customer_id"],
      },
    ]);
    const detail = await invoke(who, "entity.get", {
      rdb,
      branch,
      local_changes,
      entity: "customer",
      entityId,
      key: ["7"],
    });
    assert.equal(detail.state, "ready");
    assert.deepEqual(
      detail.linked.map((t) => [t.table_name, t.rows.length]),
      [["invoices", 0]],
    );
  };
  await read(a, await local());
  const staged = await snapshot();
  const upload = await command("local.data.upload", {
    ...scope,
    baseHash: staged.hash,
    targetIds: [...new Set(staged.changes.map((c) => c.targetId))],
    destination: "create_pull_request",
    body: "Describe customers and extend orders",
    draft: false,
  });
  assert.equal(upload.dataVersion, 1);
  for (const who of [a, b]) await read(who, []);
  assert.deepEqual(
    [
      ...(await db.$client`select column_name from information_schema.columns where table_schema='public' and table_name in ('orders','invoices') order by table_name, ordinal_position`),
    ].map((r) => r.column_name),
    ["id", "id"],
  );
}
// DV-08: column and table renames on the Issue keep the table's rows and the
// row changes recorded before them readable under the new names. A column
// drop (which requires the table's other changes to be resolved first) keeps
// the remaining columns readable.
export async function checkRowsAfterRenamesAndDrop(ctx) {
  const { a, b, db, base, invoke, scope, command, snapshot } = ctx;
  const { rdb, branch } = base;
  await db.$client.begin(async (tx) => {
    await tx`set local role ws_sql_writer`;
    await tx`create table public.customers (id integer primary key, name text not null, note text)`;
    await tx`insert into public.customers values (1,'Ada','x'),(2,'Bo','y'),(4,'Di','w')`;
    await tx`create table public.regions (code text primary key, label text, legacy text)`;
    await tx`insert into public.regions values ('eu','Europe','old'),('us','US','old')`;
  });
  const oids = {};
  for (const table of ["customers", "regions"]) {
    const [row] =
      await db.$client`select to_regclass(${`public.${table}`})::oid::int8::float8 as oid`;
    oids[table] = row.oid;
    await ctx.db.transaction((tx) =>
      prepareOriginalRowTracking(
        tx,
        { workspaceId: rdb, rdbId: rdb, memberId: a.id },
        { schema: "public", table, relationOid: row.oid },
      ),
    );
  }
  const local = async () => (await snapshot()).changes;
  const record = async (changes) =>
    command("local.data.record", {
      ...scope,
      requestId: postId(),
      baseHash: (await snapshot()).hash,
      changes,
    });
  const execute = async (sql) =>
    record(
      (
        await invoke(a, "data.execute", {
          rdb,
          branch,
          query_id: postId(),
          local_changes: await local(),
          sql,
        })
      ).changes,
    );
  const at = (table) => ({ rdb, branch, schema: "public", table });
  const calculate = async (name, table, input) =>
    record(
      (
        await invoke(a, name, {
          ...at(table),
          local_changes: await local(),
          ...input,
        })
      ).changes,
    );
  await execute("update customers set name='Ada L' where id=1");
  await calculate("row.insert", "customers", {
    values: { id: "3", name: "Cy", note: "z" },
  });
  const remove = {
    ...at("customers"),
    relationOid: oids.customers,
    local_changes: await local(),
    row_key: {
      kind: "primary",
      columns: [{ name: "id", type: "int4" }],
      oldValues: [{ type: "int4", text: "4" }],
    },
  };
  const { conflicts: _, ...identity } = await invoke(
    a,
    "row.beginEdit",
    remove,
  );
  await record(
    (await invoke(a, "row.delete", { ...remove, ...identity })).changes,
  );
  await calculate("table.alter", "customers", {
    column: "name",
    newName: "full_name",
  });
  await calculate("table.rename", "customers", { newName: "clients" });
  await execute("update regions set legacy='new' where code='us'");
  await calculate("table.alter", "regions", { dropColumn: "legacy" });
  const read = async (who, local_changes) => {
    const { rows } = await invoke(who, "table.rows", {
      ...at("clients"),
      local_changes,
      sort: { column: "id", direction: "asc" },
    });
    assert.deepEqual(
      rows.filter((r) => r.branch_status !== "deleted").map((r) => r.values),
      [
        { id: "1", full_name: "Ada L", note: "x" },
        { id: "2", full_name: "Bo", note: "y" },
        { id: "3", full_name: "Cy", note: "z" },
      ],
    );
    assert.deepEqual(
      rows.map((r) => [r.values.id, r.branch_status ?? null]),
      [
        ["1", "modified"],
        ["2", null],
        ["3", "added"],
        ["4", "deleted"],
      ],
    );
    assert.deepEqual(rows[0].original_values, { full_name: "Ada" });
    await assert.rejects(
      invoke(who, "table.rows", { ...at("customers"), local_changes }),
      { code: "not_found" },
    );
    const regions = await invoke(who, "table.rows", {
      ...at("regions"),
      local_changes,
      sort: { column: "code", direction: "asc" },
    });
    assert.deepEqual(
      regions.rows.map((r) => [r.values, r.branch_status ?? null]),
      [
        [{ code: "eu", label: "Europe" }, null],
        [{ code: "us", label: "US" }, null],
      ],
    );
  };
  await read(a, await local());
  const staged = await snapshot();
  const upload = await command("local.data.upload", {
    ...scope,
    baseHash: staged.hash,
    targetIds: [...new Set(staged.changes.map((c) => c.targetId))],
    destination: "create_pull_request",
    body: "Rename customers to clients",
    draft: false,
  });
  assert.equal(upload.dataVersion, 1);
  for (const who of [a, b]) await read(who, []);
  assert.deepEqual(
    [
      ...(await db.$client`select table_name, column_name from information_schema.columns where table_schema='public' and table_name in ('customers','regions') order by table_name, ordinal_position`),
    ].map((r) => r.column_name),
    ["id", "name", "note", "code", "label", "legacy"],
  );
}
// DV-08: a second column added after values were written into a first added
// column keeps the earlier values, and both columns stay readable.
export async function checkRowsAfterConsecutiveColumnAdds(ctx) {
  const { a, b, db, base, invoke, scope, command, snapshot } = ctx;
  const { rdb, branch } = base;
  await db.$client.begin(async (tx) => {
    await tx`set local role ws_sql_writer`;
    await tx`create table public.orders (id integer primary key)`;
    await tx`insert into public.orders values (1),(2)`;
  });
  const [orders] =
    await db.$client`select 'public.orders'::regclass::oid::int8::float8 as oid`;
  await ctx.db.transaction((tx) =>
    prepareOriginalRowTracking(
      tx,
      { workspaceId: rdb, rdbId: rdb, memberId: a.id },
      { schema: "public", table: "orders", relationOid: orders.oid },
    ),
  );
  const record = async (changes) =>
    command("local.data.record", {
      ...scope,
      requestId: postId(),
      baseHash: (await snapshot()).hash,
      changes,
    });
  const at = { rdb, branch, schema: "public", table: "orders" };
  const local = async () => (await snapshot()).changes;
  const addColumn = async (name) =>
    record(
      (
        await invoke(a, "table.alter", {
          ...at,
          local_changes: await local(),
          addColumn: { name, type: "text" },
        })
      ).changes,
    );
  const update = async (sql) =>
    record(
      (
        await invoke(a, "data.execute", {
          rdb,
          branch,
          query_id: postId(),
          local_changes: await local(),
          sql,
        })
      ).changes,
    );
  await addColumn("note");
  await update("update orders set note='first' where id=1");
  await addColumn("tag");
  await update("update orders set tag='x' where id=2");
  await addColumn("label");
  const read = async (who, local_changes) =>
    assert.deepEqual(
      (
        await invoke(who, "table.rows", {
          ...at,
          local_changes,
          sort: { column: "id", direction: "asc" },
        })
      ).rows.map((r) => r.values),
      [
        { id: "1", note: "first", tag: null, label: null },
        { id: "2", note: null, tag: "x", label: null },
      ],
    );
  await read(a, await local());
  const staged = await snapshot();
  const upload = await command("local.data.upload", {
    ...scope,
    baseHash: staged.hash,
    targetIds: [...new Set(staged.changes.map((c) => c.targetId))],
    destination: "create_pull_request",
    body: "Extend orders",
    draft: false,
  });
  assert.equal(upload.dataVersion, 1);
  for (const who of [a, b]) await read(who, []);
  assert.deepEqual(
    [
      ...(await db.$client`select column_name from information_schema.columns where table_schema='public' and table_name='orders' order by ordinal_position`),
    ].map((r) => r.column_name),
    ["id"],
  );
}
// DV-08: columns added with a default, NOT NULL, UNIQUE or a foreign key keep
// the table's rows readable, including values written into them and a row
// added before them, and a later column addition still calculates.
export async function checkRowsAfterConstrainedColumnAdds(ctx) {
  const { a, b, db, base, invoke, scope, command, snapshot } = ctx;
  const { rdb, branch } = base;
  await db.$client.begin(async (tx) => {
    await tx`set local role ws_sql_writer`;
    await tx`create table public.customers (id integer primary key)`;
    await tx`insert into public.customers values (7)`;
    await tx`create table public.orders (id integer primary key)`;
    await tx`insert into public.orders values (1),(2)`;
  });
  const [orders] =
    await db.$client`select 'public.orders'::regclass::oid::int8::float8 as oid`;
  await ctx.db.transaction((tx) =>
    prepareOriginalRowTracking(
      tx,
      { workspaceId: rdb, rdbId: rdb, memberId: a.id },
      { schema: "public", table: "orders", relationOid: orders.oid },
    ),
  );
  const record = async (changes) =>
    command("local.data.record", {
      ...scope,
      requestId: postId(),
      baseHash: (await snapshot()).hash,
      changes,
    });
  const at = { rdb, branch, schema: "public", table: "orders" };
  const local = async () => (await snapshot()).changes;
  const calculate = async (name, input) =>
    record(
      (
        await invoke(a, name, {
          ...at,
          local_changes: await local(),
          ...input,
        })
      ).changes,
    );
  const update = async (sql) =>
    record(
      (
        await invoke(a, "data.execute", {
          rdb,
          branch,
          query_id: postId(),
          local_changes: await local(),
          sql,
        })
      ).changes,
    );
  await calculate("row.insert", { values: { id: "3" } });
  await calculate("table.alter", {
    addColumn: {
      name: "status",
      type: "text",
      nullable: false,
      defaultValue: "'new'",
    },
  });
  await update("update orders set status='paid' where id=1");
  await calculate("table.alter", {
    addColumn: { name: "code", type: "text", unique: true },
  });
  await update("update orders set code='B' where id=2");
  await calculate("table.alter", {
    addColumn: {
      name: "customer_id",
      type: "integer",
      references: {
        schema: "public",
        table: "customers",
        column: "id",
        onDelete: "SET NULL",
      },
    },
  });
  await calculate("table.alter", { addColumn: { name: "tag", type: "text" } });
  const read = async (who, local_changes) =>
    assert.deepEqual(
      (
        await invoke(who, "table.rows", {
          ...at,
          local_changes,
          sort: { column: "id", direction: "asc" },
        })
      ).rows.map((r) => r.values),
      [
        { id: "1", status: "paid", code: null, customer_id: null, tag: null },
        { id: "2", status: "new", code: "B", customer_id: null, tag: null },
        { id: "3", status: "new", code: null, customer_id: null, tag: null },
      ],
    );
  await read(a, await local());
  const staged = await snapshot();
  const upload = await command("local.data.upload", {
    ...scope,
    baseHash: staged.hash,
    targetIds: [...new Set(staged.changes.map((c) => c.targetId))],
    destination: "create_pull_request",
    body: "Extend orders with constraints",
    draft: false,
  });
  assert.equal(upload.dataVersion, 1);
  for (const who of [a, b]) await read(who, []);
  assert.deepEqual(
    [
      ...(await db.$client`select column_name from information_schema.columns where table_schema='public' and table_name='orders' order by ordinal_position`),
    ].map((r) => r.column_name),
    ["id"],
  );
  await invoke(b, "thread.create", {
    id: postId(),
    parentThreadId: upload.requestId,
    body: "Approved",
    review: { data_version: 1, verdict: "approve" },
  });
  const checked = await invoke(b, "pullRequest.getDataChanges", {
    pullRequestId: upload.requestId,
    includeReviewState: true,
    includeConflicts: true,
  });
  assert.equal(checked.reviewState.mergeBlockReason, null);
  assert.ok(checked.databases[0].targets.length > 0);
  for (const target of checked.databases[0].targets)
    assert.equal(target.conflictCount, 0);
  const merge = () =>
    invoke(b, "pullRequest.merge", {
      pullRequestId: upload.requestId,
      expectedDataVersion: 1,
    });
  const applied = await merge();
  assert.equal(applied.state, "merged");
  assert.deepEqual(await merge(), applied);
  const rows = await db.$client`select id, status, code, customer_id, tag
    from public.orders order by id`;
  assert.deepEqual(
    [...rows],
    [
      { id: 1, status: "paid", code: null, customer_id: null, tag: null },
      { id: 2, status: "new", code: "B", customer_id: null, tag: null },
      { id: 3, status: "new", code: null, customer_id: null, tag: null },
    ],
  );
  await assert.rejects(
    db.$client`insert into public.orders(id, code) values (4, 'B')`,
    { code: "23505" },
  );
  await assert.rejects(
    db.$client`insert into public.orders(id, customer_id) values (4, -1)`,
    { code: "23503" },
  );
}

// DV-08: default, NULL and type changes to this table keep its rows readable.
export async function checkRowsAfterColumnAlterations(ctx) {
  const { a, b, db, base, invoke, scope, command, snapshot } = ctx;
  const { rdb, branch } = base;
  await db.$client.begin(async (tx) => {
    await tx`set local role ws_sql_writer`;
    await tx`create table public.orders (id integer primary key, qty integer, note text)`;
    await tx`insert into public.orders values (1, 5, 'a'), (2, null, 'b')`;
    await tx`create table public.customers (id integer primary key, name text)`;
  });
  const [orders] =
    await db.$client`select 'public.orders'::regclass::oid::int8::float8 as oid`;
  await ctx.db.transaction((tx) =>
    prepareOriginalRowTracking(
      tx,
      { workspaceId: rdb, rdbId: rdb, memberId: a.id },
      { schema: "public", table: "orders", relationOid: orders.oid },
    ),
  );
  const record = async (changes) =>
    command("local.data.record", {
      ...scope,
      requestId: postId(),
      baseHash: (await snapshot()).hash,
      changes,
    });
  const at = { rdb, branch, schema: "public", table: "orders" };
  const local = async () => (await snapshot()).changes;
  const calculate = async (name, input) =>
    record(
      (
        await invoke(a, name, {
          ...at,
          local_changes: await local(),
          ...input,
        })
      ).changes,
    );
  // DV-05: a structure change to another table leaves row edits here open.
  await calculate("table.alter", {
    table: "customers",
    column: "name",
    alterColumn: { nullable: false },
  });
  await calculate("row.insert", { values: { id: "3", note: "c" } });
  await record(
    (
      await invoke(a, "data.execute", {
        rdb,
        branch,
        query_id: postId(),
        local_changes: await local(),
        sql: "update orders set qty=9 where id=1",
      })
    ).changes,
  );
  await calculate("table.alter", {
    column: "note",
    alterColumn: { defaultValue: "'x'", nullable: false },
  });
  await calculate("table.alter", {
    column: "qty",
    alterColumn: { type: "bigint" },
  });
  const read = async (who, local_changes) =>
    assert.deepEqual(
      (
        await invoke(who, "table.rows", {
          ...at,
          local_changes,
          sort: { column: "id", direction: "asc" },
        })
      ).rows.map((r) => r.values),
      [
        { id: "1", qty: "9", note: "a" },
        { id: "2", qty: null, note: "b" },
        { id: "3", qty: null, note: "c" },
      ],
    );
  await read(a, await local());
  const staged = await snapshot();
  const upload = await command("local.data.upload", {
    ...scope,
    baseHash: staged.hash,
    targetIds: [...new Set(staged.changes.map((c) => c.targetId))],
    destination: "create_pull_request",
    body: "Tighten orders",
    draft: false,
  });
  assert.equal(upload.dataVersion, 1);
  for (const who of [a, b]) await read(who, []);
  assert.deepEqual(
    [
      ...(await db.$client`select id, qty, note from public.orders order by id`),
    ].map((r) => ({ ...r })),
    [
      { id: 1, qty: 5, note: "a" },
      { id: 2, qty: null, note: "b" },
    ],
  );
}
