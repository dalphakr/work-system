import assert from "node:assert/strict";
import { postId } from "../../apps/local/src/post-id.ts";
import { stageCustomerDeals } from "./customer-entity.fixture.mjs";

// Starts from stageCustomerDeals after the Customer/deals PR is merged.
export async function stageManualDealRows({ db }) {
  await db.$client.begin(async (tx) => {
    await tx`set local role ws_sql_writer`;
    await tx`insert into public.customers values(8,'Other')`;
    await tx`alter table public.deals add column buyer_id integer`;
    await tx`update public.deals set buyer_id=7 where id=1`;
    await tx`insert into public.deals(id,customer_id,buyer_id) values(2,8,7)`;
  });
}
export async function checkManualEntityLinks(ctx, approve) {
  const { a, b, db, invoke, command } = ctx;
  const { rdb } = ctx.base;
  await stageCustomerDeals(ctx);
  await db.$client.begin(async (tx) => {
    await tx`set local role ws_sql_writer`;
    await tx`create table public.imported_orders(id integer primary key, customer_number integer, wrong text)`;
    await tx`insert into public.imported_orders values(9,7,'7'),(10,8,'8')`;
  });
  let scope = ctx.scope;
  const snapshot = () => command("local.data.getChanges", scope);
  const branchInput = async () => ({
    rdb,
    branch: scope.branch,
    local_changes: (await snapshot()).changes,
  });
  async function record({ changes }) {
    assert.equal(changes.length, 1);
    await command("local.data.record", {
      ...scope,
      requestId: postId(),
      baseHash: (await snapshot()).hash,
      changes,
    });
  }
  async function upload(entity = "customer", includeEntityDeletes) {
    const current = await snapshot();
    const { requestId: pullRequestId } = await command("local.data.upload", {
      ...scope,
      baseHash: current.hash,
      targetIds: [...new Set(current.changes.map((c) => c.targetId))],
      destination: "create_pull_request",
      draft: false,
      body: "Review Customer links",
    });
    const diff = await invoke(b, "dataDiff.get", {
      pullRequestId,
      rdb,
      schema: "public",
      entity,
      ...(includeEntityDeletes && { includeEntityDeletes }),
    });
    await approve(ctx, pullRequestId, 1);
    return {
      diff,
      pullRequestId,
      merge: () =>
        invoke(b, "pullRequest.merge", {
          pullRequestId,
          expectedDataVersion: 1,
        }),
    };
  }
  const definition = {
    display_name: "Customer",
    description: "Imported orders",
    synonyms: [],
    key_schema: "public",
    key_table: "customers",
    key_columns: ["id"],
    label_column: "name",
  };
  const saved = await invoke(a, "entity.save", {
    ...(await branchInput()),
    name: "customer",
    definition,
  });
  const entityId = saved.changes[0].after.id;
  await record(saved);
  const address = {
    schema_name: "public",
    table_name: "imported_orders",
    columns: ["customer_number"],
  };
  const calculate = async (who, name, overrides = {}) =>
    invoke(who, name, {
      ...(await branchInput()),
      name: "customer",
      entityId,
      ...address,
      ...overrides,
    });
  await assert.rejects(calculate(a, "entity.link", { columns: ["wrong"] }), {
    code: "invalid_input",
  });
  await assert.rejects(calculate(a, "entity.link", { entityId: postId() }), {
    code: "not_found",
  });
  const proposal = await calculate(a, "entity.link");
  await record(proposal);
  assert.deepEqual((await calculate(a, "entity.link")).changes, []);
  const proposed = await snapshot();
  await ctx.restart();
  assert.deepEqual(await snapshot(), proposed);
  const list = async (who, extra = { includeManualLinks: true }) =>
    (await invoke(who, "entity.list", { rdb, ...extra })).entities;
  const detail = async (who, extra = {}) =>
    invoke(who, "entity.get", {
      rdb,
      entity: "customer",
      entityId,
      key: ["7"],
      includeManualLinks: true,
      ...extra,
    });
  const auto = {
    kind: "foreign_key",
    schema_name: "public",
    table_name: "deals",
    columns: ["customer_id"],
  };
  const manual = { kind: "manual", ...address };
  assert.deepEqual(await list(b), []);
  // 08 DV-01/DV-05: the Issue branch shows its unmerged definition and links,
  // including the foreign key of deals, which is still a new table here.
  const onBranch = async (who) =>
    list(who, { includeManualLinks: true, ...(await branchInput()) });
  assert.deepEqual(
    (await onBranch(a)).map((e) => [e.name, e.links]),
    [["customer", [auto, manual]]],
  );
  const first = await upload();
  const last = first.diff.changes.at(-1);
  assert.equal(last.after.id, entityId);
  assert.match(last.after.yaml, /manual_links:/);
  assert.deepEqual(last.after, proposal.changes[0].after);
  assert.deepEqual(await list(b), []);
  assert.deepEqual((await snapshot()).changes, []);
  assert.deepEqual((await onBranch(b))[0].links, [auto, manual]);
  const receipt = await first.merge();
  assert.deepEqual(await first.merge(), receipt);
  const history = await invoke(a, "dataHistory.get", {
    rdb,
    id: receipt.applyId,
  });
  assert.deepEqual(
    history.changes.find((c) => c.id === last.id),
    last,
  );
  for (const who of [a, b]) {
    assert.deepEqual((await list(who))[0].links, [auto, manual]);
    assert.deepEqual((await list(who, {}))[0].links, [auto]);
    const found = await detail(who);
    assert.equal(found.row.values.name, "Ada");
    assert.deepEqual(
      found.linked
        .find((t) => t.table_name === "imported_orders")
        .rows.map((r) => r.values.id),
      ["9"],
    );
  }
  const { threadId: branch } = await invoke(a, "projects.issue.create", {
    channelId: ctx.channelId,
    title: "Unlink imported orders",
    body: "Keep the automatic deals link.",
  });
  scope = { ...scope, branch };
  await invoke(b, "rdb.leave", { rdbId: rdb });
  await assert.rejects(calculate(b, "entity.link"), { code: "forbidden" });
  await assert.rejects(calculate(b, "entity.unlink"), { code: "forbidden" });
  await invoke(b, "rdb.join", { rdbId: rdb });
  assert.deepEqual(
    (
      await calculate(a, "entity.unlink", {
        table_name: "deals",
        columns: ["customer_id"],
      })
    ).changes,
    [],
  );
  await record(await calculate(a, "entity.unlink"));
  const staged = await detail(a, await branchInput());
  assert.deepEqual(staged.entity.links, [auto]);
  assert.deepEqual((await onBranch(a))[0].links, [auto]);
  assert.deepEqual((await list(b))[0].links, [auto, manual]);
  const second = await upload();
  assert.equal(second.diff.changes.length, 1);
  assert.match(second.diff.changes[0].before.yaml, /manual_links:/);
  assert.doesNotMatch(second.diff.changes[0].after.yaml, /manual_links:/);
  const undone = await second.merge();
  assert.deepEqual(
    (await invoke(b, "dataHistory.get", { rdb, id: undone.applyId })).changes,
    second.diff.changes,
  );
  assert.deepEqual((await list(b))[0].links, [auto]);
  assert.deepEqual(
    (await detail(b)).linked.map((t) => t.table_name),
    ["deals"],
  );
  assert.equal(
    (await db.$client`select count(*)::int as n from public.imported_orders`)[0]
      .n,
    2,
  );
  await stageManualDealRows(ctx);
  const onDeals = { table_name: "deals", columns: ["buyer_id"] };
  const issue = async (title) =>
    (
      await invoke(a, "projects.issue.create", {
        channelId: ctx.channelId,
        title,
        body: title,
      })
    ).threadId;
  scope = { ...scope, branch: await issue("Link the buyer on deals") };
  await record(await calculate(a, "entity.link", onDeals));
  const linkedDeals = await upload();
  await linkedDeals.merge();
  const ids = async () =>
    (await detail(b)).linked
      .find((t) => t.table_name === "deals")
      .rows.map((r) => r.values.id)
      .sort();
  const showAll = async (who) =>
    (
      await invoke(who, "table.rows", {
        rdb,
        schema: "public",
        table: "deals",
        entityLink: { entity: "customer", entityId, key: ["7"] },
      })
    ).rows
      .map((r) => r.values.id)
      .sort();
  assert.deepEqual(await ids(), ["1", "2"]);
  for (const who of [a, b]) assert.deepEqual(await showAll(who), ["1", "2"]);
  const [{ links }] = await list(a);
  assert.deepEqual(links, [
    auto,
    { kind: "manual", schema_name: "public", ...onDeals },
  ]);
  scope = { ...scope, branch: await issue("Unlink the buyer on deals") };
  await record(await calculate(a, "entity.unlink", onDeals));
  const unlinkedDeals = await upload();
  assert.deepEqual(await ids(), ["1", "2"]);
  await unlinkedDeals.merge();
  assert.deepEqual(await ids(), ["1"]);
  for (const who of [a, b]) assert.deepEqual(await showAll(who), ["1"]);
  scope = { ...scope, branch: "original" };
  await assert.rejects(calculate(a, "entity.link"), {
    code: "review_required",
  });
  await invoke(a, "rdb.update", { rdbId: rdb, require_review: false });
  await record(await calculate(a, "entity.link"));
  const pending = await snapshot();
  const apply = (snap) =>
    command("local.data.apply", {
      ...scope,
      requestId: postId(),
      baseHash: snap.hash,
      targetIds: snap.changes.map((c) => c.targetId),
    });
  assert.equal((await apply(pending)).state, "applied");
  const edit = {
    ...(await branchInput()),
    name: "customer",
    definition: { ...definition, description: "Updated description" },
  };
  await assert.rejects(invoke(a, "entity.save", edit), { code: "conflict" });
  const preserving = (
    await invoke(a, "entity.save", { ...edit, includeManualLinks: true })
  ).changes[0];
  assert.deepEqual(preserving.before.manualLinks, preserving.after.manualLinks);
  // A concurrently added FK takes precedence over an identical manual mapping.
  await db.$client.begin(async (tx) => {
    await tx`set local role ws_sql_writer`;
    await tx`alter table public.imported_orders add constraint customer_ref foreign key(customer_number) references public.customers(id)`;
  });
  assert.deepEqual(
    (await list(a))[0].links.map((l) => l.kind),
    ["foreign_key", "foreign_key"],
  );
  await record(await calculate(a, "entity.unlink"));
  assert.equal((await apply(await snapshot())).state, "applied");
  assert.equal(
    (await detail(b)).linked.find((l) => l.table_name === "imported_orders")
      .row_count,
    1,
  );
  await db.$client.begin(async (tx) => {
    await tx`set local role ws_sql_writer`;
    await tx`alter table public.imported_orders drop constraint customer_ref`;
  });
  await record(await calculate(a, "entity.link"));
  await db.$client.begin(async (tx) => {
    await tx`set local role ws_sql_writer`;
    await tx`alter table public.imported_orders rename to retired_orders`;
    await tx`create table public.imported_orders (id integer primary key, customer_number integer)`;
  });
  const stale = await snapshot();
  assert.equal((await apply(stale)).state, "conflicts");
  assert.deepEqual((await snapshot()).changes, stale.changes);
  assert.deepEqual((await list(a))[0].links, [auto]);
  scope = { ...scope, branch: await issue("Link an ordered composite key") };
  const pair = await invoke(a, "entity.save", {
    ...(await branchInput()),
    name: "pair",
    definition: {
      ...definition,
      key_table: "compound_pk",
      key_columns: ["ordinal", "code"],
      label_column: null,
    },
  });
  await record(pair);
  const composite = {
    name: "pair",
    entityId: pair.changes[0].after.id,
    table_name: "compound_unique",
  };
  await assert.rejects(
    calculate(a, "entity.link", { ...composite, columns: ["code", "ordinal"] }),
    { code: "invalid_input" },
  );
  const mapped = await calculate(a, "entity.link", {
    ...composite,
    columns: ["ordinal", "code"],
  });
  assert.deepEqual(mapped.changes[0].after.manualLinks[0].attnums, [2, 1]);
  await record(mapped);
  await (await upload("pair")).merge();
  await db.$client.begin(async (tx) => {
    await tx`set local role ws_sql_writer`;
    await tx`alter table public.compound_pk rename to archived_pair`;
    await tx`create table public.compound_pk(code text,ordinal bigint,primary key(code,ordinal))`;
  });
  scope = { ...scope, branch: await issue("Remove a stale link") };
  await record(
    await calculate(a, "entity.unlink", {
      ...composite,
      columns: ["ordinal", "code"],
    }),
  );
  await (await upload("pair")).merge();
  const broken = (await list(b)).find((e) => e.name === "pair");
  assert.equal(broken.id, composite.entityId);
  assert.equal(broken.broken, true);
  assert.deepEqual(broken.links, []);

  scope = { ...scope, branch: await issue("Delete Customer") };
  await record(await calculate(a, "entity.link"));
  await (await upload()).merge();
  const deletionInput = () =>
    branchInput().then((input) => ({
      ...input,
      name: "customer",
      entityId,
    }));
  await invoke(a, "rdb.update", { rdbId: rdb, require_review: true });
  await assert.rejects(
    invoke(a, "entity.delete", {
      ...(await deletionInput()),
      branch: "original",
    }),
    { code: "review_required" },
  );
  await assert.rejects(
    invoke(a, "entity.delete", {
      ...(await deletionInput()),
      entityId: postId(),
    }),
    { code: "not_found" },
  );
  scope = { ...scope, branch: await issue("Review Customer deletion") };
  const deletion = await invoke(a, "entity.delete", await deletionInput());
  assert.equal(deletion.changes[0].after, null);
  assert.match(deletion.changes[0].before.yaml, /manual_links:/);
  await record(deletion);
  const recorded = await snapshot();
  await ctx.restart();
  assert.deepEqual(await snapshot(), recorded);
  assert.deepEqual(
    (await onBranch(a)).map((e) => e.name),
    ["pair"],
  );
  assert.deepEqual((await detail(b)).entity.links, [auto, manual]);
  const removed = await upload("customer", true);
  assert.deepEqual(removed.diff.changes, recorded.changes);
  assert.deepEqual(
    (
      await invoke(b, "dataDiff.get", {
        rdb,
        schema: "public",
        entity: "customer",
        pullRequestId: removed.pullRequestId,
      })
    ).changes,
    [],
  );
  assert.deepEqual((await detail(b)).entity.links, [auto, manual]);
  const deletionReceipt = await removed.merge();
  assert.deepEqual(await removed.merge(), deletionReceipt);
  assert.deepEqual(
    (
      await invoke(b, "dataHistory.get", {
        rdb,
        id: deletionReceipt.applyId,
      })
    ).changes,
    recorded.changes,
  );
  assert.deepEqual(
    (await list(b)).map((e) => e.name),
    ["pair"],
  );
  await invoke(a, "rdb.update", { rdbId: rdb, require_review: false });
  scope = { ...scope, branch: "original" };
  const originalBefore = await snapshot();
  const direct = await invoke(a, "entity.delete", {
    ...(await branchInput()),
    name: "pair",
    entityId: composite.entityId,
  });
  await record(direct);
  const directSnapshot = await snapshot();
  const directChange = directSnapshot.changes.find((c) => c.name === "pair");
  assert.equal(directChange.after, null);
  const directRequest = {
    ...scope,
    requestId: postId(),
    baseHash: directSnapshot.hash,
    targetIds: [directChange.targetId],
  };
  assert.deepEqual(
    (await list(b)).map((e) => e.name),
    ["pair"],
  );
  const directReceipt = await command("local.data.apply", directRequest);
  assert.equal(directReceipt.state, "applied");
  assert.deepEqual(
    await command("local.data.apply", directRequest),
    directReceipt,
  );
  assert.deepEqual(await list(b), []);
  assert.deepEqual((await snapshot()).changes, originalBefore.changes);
  const matchingHistory = (
    await invoke(b, "dataHistory.list", { rdb })
  ).items.filter((entry) =>
    entry.changes.some((change) => change.id === directChange.id),
  );
  assert.equal(matchingHistory.length, 1);
  assert.equal(matchingHistory[0].source, "apply");
  assert.deepEqual(matchingHistory[0].changes, [directChange]);
  assert.deepEqual(
    [
      ...(await db.$client`select id, customer_id from public.deals order by id`),
    ],
    [
      { id: 1, customer_id: 7 },
      { id: 2, customer_id: 8 },
    ],
  );
}
