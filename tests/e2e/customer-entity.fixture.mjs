import assert from "node:assert/strict";
import { postId } from "../../apps/local/src/post-id.ts";

export async function stageCustomerDeals({
  a,
  db,
  base,
  invoke,
  scope,
  command,
  snapshot,
}) {
  await db.$client.begin(async (tx) => {
    await tx`set local role ws_sql_writer`;
    await tx`create table public.customers (id integer primary key, name text not null)`;
    await tx`insert into public.customers values (7,'Ada')`;
  });
  const table = { ...base, table: "deals" };
  const record = async (changes) =>
    command("local.data.record", {
      ...scope,
      requestId: postId(),
      baseHash: (await snapshot()).hash,
      changes,
    });
  await record(
    (
      await invoke(a, "table.create", {
        ...table,
        local_changes: [],
        columns: [
          { name: "id", type: "integer", primaryKey: true },
          {
            name: "customer_id",
            type: "integer",
            references: {
              schema: "public",
              table: "customers",
              column: "id",
              onDelete: "RESTRICT",
            },
          },
        ],
      })
    ).changes,
  );
  const [create] = (await snapshot()).changes;
  const { id, version, targetId } = create;
  await record(
    (
      await invoke(a, "row.insert", {
        ...table,
        local_changes: [create],
        createdTable: { id, version, targetId },
        values: { id: "1", customer_id: "7" },
      })
    ).changes,
  );
  return (await snapshot()).changes;
}

export async function checkCustomerEntity(ctx, approve, checkDetail) {
  const {
    a,
    b,
    db,
    base,
    invoke,
    scope,
    command,
    snapshot,
    restart,
    transport,
  } = ctx;
  const { rdb, branch } = base;
  const [create] = await stageCustomerDeals(ctx);
  const { id, version, targetId } = create;
  await assert.rejects(
    invoke(a, "row.insert", {
      ...base,
      table: "deals",
      local_changes: [create],
      createdTable: { id, version, targetId },
      values: { id: "1", customer_id: "8" },
    }),
    { code: "sql_error" },
  );

  const record = async (changes) =>
    command("local.data.record", {
      ...scope,
      requestId: postId(),
      baseHash: (await snapshot()).hash,
      changes,
    });
  const definition = {
    display_name: "Customer",
    description: "Customer directory",
    synonyms: ["client"],
    key_schema: "public",
    key_table: "customers",
    key_columns: ["id"],
    label_column: "name",
  };
  const save = async (overrides, name = "customer") =>
    invoke(a, "entity.save", {
      rdb,
      branch,
      local_changes: (await snapshot()).changes,
      name,
      definition: { ...definition, ...overrides },
    });
  await assert.rejects(save({ key_columns: ["name"] }), {
    code: "invalid_input",
  });
  const [compound] = (
    await save(
      {
        key_table: "compound_pk",
        key_columns: ["code", "ordinal"],
        label_column: null,
      },
      "compound_customer",
    )
  ).changes;
  assert.deepEqual(compound.after.keyAttnums, [1, 2]);
  assert.equal(compound.after.labelAttnum, null);
  const [unique] = (
    await save({
      key_table: "compound_unique",
      key_columns: ["ordinal", "code"],
      label_column: null,
    })
  ).changes;
  assert.deepEqual(unique.after.keyAttnums, [2, 1]);
  assert.equal(unique.after.labelAttnum, null);
  await assert.rejects(
    save({
      key_table: "compound_pk",
      key_columns: ["code", "ordinal", "note"],
      label_column: null,
    }),
    { code: "invalid_input" },
  );
  await record([compound]);
  const [calculated] = (await save({})).changes;
  assert.equal(calculated.branch, branch);
  assert.equal(calculated.before, null);
  await record([calculated]);
  const staged = await snapshot();
  await restart();
  assert.deepEqual(await snapshot(), staged);
  const change = staged.changes.find((c) => c.name === "customer");
  const unselected = staged.changes.find((c) => c.name === "compound_customer");
  assert.deepEqual(change.after, calculated.after);
  assert.equal(change.before, null);
  assert.equal(change.version, 1);
  assert.match(change.id, /^[\da-f]{8}-[\da-f]{4}-7/);
  assert.match(change.targetId, /^[\da-f]{8}-[\da-f]{4}-7/);
  assert.notEqual(change.targetId, targetId);
  assert.notEqual(unselected.targetId, change.targetId);
  assert.deepEqual(unselected.after, compound.after);
  assert.deepEqual((await save({})).changes, []);

  const upload = {
    ...scope,
    baseHash: staged.hash,
    targetIds: [targetId, change.targetId],
    destination: "create_pull_request",
    body: "Add deals and Customer",
    draft: false,
  };
  transport.loseNextPostReply();
  await assert.rejects(command("local.data.upload", upload), {
    code: "unavailable",
  });
  await restart();
  assert.deepEqual(await snapshot(), staged);
  const description = "Reviewed customer directory";
  const [revision] = (await save({ description })).changes;
  assert.deepEqual(revision.before, change.after);
  assert.equal(revision.after.id, change.after.id);
  await record([revision]);
  const later = (await snapshot()).changes.at(-1);
  assert.notEqual(later.id, change.id);
  assert.equal(later.targetId, change.targetId);
  assert.deepEqual(later.after, revision.after);
  const first = await command("local.data.upload", upload);
  assert.equal(first.dataVersion, 1);
  assert.deepEqual(
    first.accepted,
    staged.changes
      .filter((c) => upload.targetIds.includes(c.targetId))
      .map(({ id, version }) => ({ id, version })),
  );
  const pullRequestId = first.requestId;
  await restart();
  assert.deepEqual((await snapshot()).changes, [unselected, later]);
  assert.deepEqual(await command("local.data.upload", upload), first);
  const list = (who) => invoke(who, "entity.list", { rdb });
  const readDiff = () =>
    invoke(b, "dataDiff.get", {
      rdb,
      schema: "public",
      entity: "customer",
      pullRequestId,
    });
  const diff = await readDiff();
  assert.deepEqual(diff.changes, [change]);
  const rowDiff = await invoke(b, "dataDiff.get", {
    rdb,
    schema: "public",
    table: "deals",
    pullRequestId,
    includeTableCreates: true,
    includeCreatedTableRefs: true,
  });
  assert.deepEqual(
    rowDiff.changes
      .filter((c) => c.op === "insert")
      .map((c) => c.after.customer_id.text),
    ["7"],
  );
  assert.match(diff.changes[0].after.yaml, /label_column: name/);
  assert.deepEqual((await list(a)).entities, []);
  assert.deepEqual((await list(b)).entities, []);
  assert.equal(
    (await db.$client`select to_regclass('public.deals') as rel`)[0].rel,
    null,
  );
  const check = await invoke(b, "pullRequest.getDataChanges", {
    pullRequestId,
  });
  const entityTarget = check.databases
    .flatMap((r) => r.targets)
    .find((c) => c.targetKind === "entity");
  assert.equal(entityTarget.targetId, change.targetId);
  assert.equal(entityTarget.schemaName, "public");
  assert.equal(entityTarget.name, "customer");
  await assert.rejects(
    invoke(b, "pullRequest.merge", { pullRequestId, expectedDataVersion: 1 }),
    { code: "not_mergeable" },
  );
  await approve(ctx, pullRequestId, 1);
  const add = {
    ...scope,
    baseHash: (await snapshot()).hash,
    targetIds: [later.targetId],
    destination: "add_to_pull_request",
    pullRequestId,
    expectedDataVersion: 1,
  };
  const second = await command("local.data.upload", add);
  assert.equal(second.dataVersion, 2);
  assert.deepEqual(second.accepted, [{ id: later.id, version: later.version }]);
  assert.deepEqual(await command("local.data.upload", add), second);
  assert.deepEqual((await snapshot()).changes, [unselected]);
  const latest = await readDiff();
  assert.equal(latest.dataVersion, 2);
  assert.deepEqual(
    latest.changes.map((c) => c.targetId),
    [change.targetId, change.targetId],
  );
  assert.deepEqual(latest.changes[1].before, change.after);
  assert.deepEqual(latest.changes[1].after, later.after);
  const merge = () =>
    invoke(b, "pullRequest.merge", { pullRequestId, expectedDataVersion: 2 });
  await assert.rejects(merge(), { code: "not_mergeable" });
  await approve(ctx, pullRequestId, 2);
  const result = await merge();
  assert.deepEqual(await merge(), result);
  for (const who of [a, b])
    assert.deepEqual((await list(who)).entities, [
      {
        ...definition,
        description,
        name: "customer",
        id: calculated.after.id,
        rdb_id: rdb,
        broken: false,
        links: [
          {
            kind: "foreign_key",
            schema_name: "public",
            table_name: "deals",
            columns: ["customer_id"],
          },
        ],
      },
    ]);
  assert.deepEqual(
    [...(await db.$client`select customer_id from public.deals`)],
    [{ customer_id: 7 }],
  );
  const leave = () => invoke(b, "rdb.leave", { rdbId: rdb });
  const revoke = checkDetail
    ? await checkDetail(ctx, change.after.id, leave)
    : leave;
  const original = {
    rdb,
    branch: "original",
    local_changes: [],
    name: "customer",
    definition: { ...definition, description, label_column: null },
  };
  await assert.rejects(invoke(a, "entity.save", original), {
    code: "review_required",
  });
  await invoke(a, "rdb.update", { rdbId: rdb, require_review: false });
  const duplicate = await invoke(a, "data.apply", {
    rdb,
    requestId: postId(),
    dataChanges: [
      { ...change, id: postId(), after: { ...change.after, id: postId() } },
    ],
  });
  assert.equal(duplicate.state, "conflicts");
  assert.deepEqual(
    (await list(a)).entities.map((e) => e.id),
    [change.after.id],
  );
  const [edit] = (await invoke(a, "entity.save", original)).changes;
  assert.equal(edit.after.id, change.after.id);
  const { branch: originalBranch, ...calculation } = edit;
  assert.equal(originalBranch, "original");
  const editRequest = {
    requestId: postId(),
    rdb,
    dataChanges: [{ ...change, ...calculation, id: postId() }],
  };
  const receipt = await invoke(a, "data.apply", editRequest);
  assert.equal(receipt.state, "applied");
  assert.deepEqual(await invoke(a, "data.apply", editRequest), receipt);
  assert.equal((await list(b)).entities[0].label_column, null);
  await db.$client`update work_system_internal.builtin_rdb_settings set private=true where workspace_id=${rdb}`;
  await revoke();
  await assert.rejects(list(b), { code: "not_found" });
  await assert.rejects(
    invoke(b, "dataDiff.get", {
      rdb,
      schema: "public",
      entity: "customer",
      pullRequestId,
    }),
    { code: "not_found" },
  );
  await db.$client.begin(async (tx) => {
    await tx`set local role ws_sql_writer`;
    await tx`alter table public.customers rename to old_customers`;
    await tx`create table public.customers(id integer primary key,name text)`;
  });
  const [broken] = (await list(a)).entities;
  assert.equal(broken.id, change.after.id);
  assert.equal(broken.broken, true);
  assert.deepEqual(broken.links, []);
  if (checkDetail) {
    const input = {
      rdb,
      entity: "customer",
      entityId: change.after.id,
      key: ["7"],
    };
    await assert.rejects(invoke(b, "entity.get", input), { code: "not_found" });
    assert.equal((await invoke(a, "entity.get", input)).state, "broken");
  }
}
