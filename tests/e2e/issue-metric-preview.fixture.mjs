import assert from "node:assert/strict";
import { mock } from "node:test";
import { postId } from "../../apps/local/src/post-id.ts";
import { prepareSalesDeals, salesYaml } from "./issue-metric.fixture.mjs";

export async function checkIssueMetricPreview({
  a,
  b,
  base,
  invoke,
  command,
  scope,
  snapshot,
  db,
  overlay,
}) {
  const { rdb, branch } = base;
  const input = { rdb, branch, name: "sales" };
  const yaml =
    "base: public.deals\ndate: ordered_at\ndimensions:\n  category: category\nmetrics:\n  revenue:\n    sql: sum(amount)\n    label: Revenue";
  const query = async (who, local_changes, overrides = {}) =>
    invoke(who, "metricView.preview", {
      ...input,
      yaml,
      metrics: ["revenue"],
      date_grain: "month",
      query_id: postId(),
      local_changes,
      ...overrides,
    });
  const record = async (changes) =>
    command("local.data.record", {
      ...scope,
      requestId: postId(),
      baseHash: (await snapshot()).hash,
      changes,
    });
  const table = { ...base, table: "deals" };
  await record(
    (
      await invoke(a, "table.create", {
        ...table,
        local_changes: [],
        columns: [
          { name: "id", type: "integer", primaryKey: true },
          { name: "ordered_at", type: "date" },
          { name: "amount", type: "integer" },
          { name: "category", type: "text" },
        ],
      })
    ).changes,
  );
  const [{ id, version, targetId }] = (await snapshot()).changes;
  async function insert(values) {
    await record(
      (
        await invoke(a, "row.insert", {
          ...table,
          local_changes: (await snapshot()).changes,
          createdTable: { id, version, targetId },
          values,
        })
      ).changes,
    );
  }
  await insert({
    id: "1",
    ordered_at: "2026-12-01",
    amount: "7",
    category: "books",
  });
  await insert({
    id: "2",
    ordered_at: "2026-11-03",
    amount: "2",
    category: "tools",
  });
  const initial = await snapshot();
  const read = await query(a, initial.changes);
  assert.deepEqual(
    read.columns.map((c) => c.name),
    ["date", "revenue"],
  );
  assert.deepEqual(read.rows, [
    ["2026-11-01 00:00:00", "2"],
    ["2026-12-01 00:00:00", "7"],
  ]);
  assert.match(read.sql, /sum\(amount\)/);
  assert.equal((await snapshot()).hash, initial.hash);
  await assert.rejects(query(b, initial.changes), { code: "invalid_input" });
  await assert.rejects(query(b, []), { code: "invalid_input" });
  await insert({
    id: "3",
    ordered_at: "2026-11-30",
    amount: "8",
    category: "tools",
  });
  const local = await snapshot();
  const mine = await query(a, local.changes, { dimensions: ["category"] });
  assert.deepEqual(mine.rows, [
    ["2026-11-01 00:00:00", "tools", "10"],
    ["2026-12-01 00:00:00", "books", "7"],
  ]);
  await assert.rejects(query(b, []), { code: "invalid_input" });
  await assert.rejects(query(a, [], { branch: "original" }), {
    code: "review_required",
  });
  await assert.rejects(
    query(a, local.changes, {
      yaml: yaml.replace("sum(amount)", "sum(missing)"),
    }),
    (e) =>
      e.code === "invalid_input" &&
      e.details.validationErrors.some((msg) =>
        msg.startsWith("metrics.revenue.sql:"),
      ),
  );
  await assert.rejects(
    query(a, local.changes, {
      yaml: yaml.replace("sum(amount)", "(SELECT count(*) FROM public.people)"),
    }),
    { code: "invalid_input" },
  );
  const revised = yaml.replace("label: Revenue", "label: Monthly revenue");
  const save = await invoke(a, "metricView.save", {
    ...input,
    yaml: revised,
    local_changes: local.changes,
  });
  assert.deepEqual(save.changes[0].after, { yaml: revised });
  assert.equal((await snapshot()).hash, local.hash);
  await record(save.changes);
  const stagedMetric = await snapshot();
  const recorded = stagedMetric.changes;
  const metricTarget = recorded.find((c) => c.op === "metric_view").targetId;
  const get = await invoke(a, "metricView.get", {
    ...input,
    local_changes: recorded,
  });
  assert.equal(get.validation, "valid");
  assert.equal(get.definition.metrics[0].label, "Monthly revenue");
  const stored = await invoke(a, "metric.query", {
    rdb,
    branch,
    query_id: postId(),
    metrics: ["revenue"],
    dimensions: ["category"],
    date_grain: "month",
    local_changes: recorded,
  });
  assert.deepEqual(stored.rows, mine.rows);
  await assert.rejects(
    invoke(b, "metricView.get", { ...input, local_changes: [] }),
    { code: "not_found" },
  );
  const { requestId: pullId } = await command("local.data.upload", {
    ...scope,
    baseHash: stagedMetric.hash,
    targetIds: [targetId, metricTarget],
    destination: "create_pull_request",
    body: '{% big_value metric="revenue" /%}',
    draft: false,
  });
  assert.deepEqual(
    (await query(b, [], { dimensions: ["category"] })).rows,
    mine.rows,
  );
  assert.deepEqual((await snapshot()).changes, []);
  const changedYaml = revised.replace("sum(amount)", "max(amount)");
  const next = await invoke(a, "metricView.save", {
    ...input,
    yaml: changedYaml,
    includeTargetId: true,
    local_changes: [],
  });
  await record(next.changes);
  const nextVersion = await snapshot();
  const readCard = (fresh = false) =>
    invoke(b, "docQuery.runMetric", {
      source: { kind: "thread", threadId: pullId },
      metric: "revenue",
      query_id: postId(),
      fresh,
    });
  let aggregates = 0;
  let afterRead;
  const preview = overlay.preview.bind(overlay);
  const instrument = mock.method(overlay, "preview", (work) =>
    preview(async (conn) => {
      const unsafe = conn.unsafe.bind(conn);
      const probe = mock.method(conn, "unsafe", (sql, ...args) => {
        if (
          sql.startsWith('SELECT sum(amount) AS "revenue"') &&
          args[1]?.simple === false
        )
          aggregates++;
        return unsafe(sql, ...args);
      });
      try {
        const result = await work(conn);
        await afterRead?.();
        return result;
      } finally {
        probe.mock.restore();
      }
    }),
  );
  try {
    const first = await readCard();
    assert.equal(first.value, "17");
    assert.equal(aggregates, 1);
    const hit = await readCard();
    assert.equal(
      aggregates,
      1,
      "a second read of the same published revision must reuse its aggregate",
    );
    assert.equal(hit.resultAt, first.resultAt);
    const refreshed = await readCard(true);
    assert.equal(aggregates, 2);
    assert.notEqual(refreshed.resultAt, first.resultAt);
    assert.deepEqual(await readCard(), refreshed);
    assert.equal(aggregates, 2);
    for (let i = 0; i < 2; i++) {
      const draft = await query(b, [], { date_grain: undefined });
      assert.deepEqual(draft.rows, [["17"]]);
    }
    assert.equal(aggregates, 4, "editor previews always execute");
    afterRead = () =>
      invoke(a, "thread.update", {
        threadId: pullId,
        body: "Declaration removed",
      });
    await assert.rejects(readCard(true), { code: "conflict" });
    assert.equal(aggregates, 5);
    afterRead = undefined;
    await assert.rejects(readCard(), { code: "conflict" });
    await invoke(a, "thread.update", {
      threadId: pullId,
      body: '{% big_value metric="revenue" /%}',
    });
    assert.equal((await readCard()).value, "17");
    afterRead = () =>
      command("local.data.upload", {
        ...scope,
        baseHash: nextVersion.hash,
        targetIds: [metricTarget],
        destination: "add_to_pull_request",
        pullRequestId: pullId,
        expectedDataVersion: 1,
      });
    await assert.rejects(readCard(true), { code: "conflict" });
    afterRead = undefined;
    assert.equal((await readCard()).value, "8");
    assert.deepEqual((await snapshot()).changes, []);
  } finally {
    instrument.mock.restore();
  }
  await db.$client`update work_system_internal.projects set visibility='private'`;
  await db.$client`delete from work_system_internal.project_members where user_id=${b.id}`;
  await assert.rejects(readCard(), { code: "not_found" });
  await assert.rejects(query(b, []), { code: "not_found" });
  assert.equal(
    (await db.$client`select to_regclass('public.deals') as rel`)[0].rel,
    null,
  );
}

export async function checkOriginalDealsPreview({
  a,
  b,
  base,
  invoke,
  scope,
  command,
  snapshot,
  db,
}) {
  const { rdb, branch } = base;
  await prepareSalesDeals({ db });
  const options = {
    name: "sales",
    yaml: salesYaml,
    branch,
    rdb,
    date_grain: "month",
    metrics: ["revenue"],
  };
  const read = (who, local_changes, overrides = {}) =>
    invoke(who, "metricView.preview", {
      ...options,
      query_id: postId(),
      local_changes,
      ...overrides,
    });
  const original = [
    ["2026-01-01 00:00:00", "30"],
    ["2026-02-01 00:00:00", "40"],
  ];
  assert.deepEqual((await read(a, [])).rows, original);
  const add = await invoke(a, "row.insert", {
    ...base,
    table: "deals",
    local_changes: [],
    values: {
      id: "4",
      amount: "2.25",
      ordered_at: "2026-02-25",
      category: "B",
    },
  });
  await command("local.data.record", {
    ...scope,
    requestId: postId(),
    baseHash: (await snapshot()).hash,
    changes: add.changes,
  });
  const local = await snapshot();
  assert.deepEqual((await read(a, local.changes)).rows, [
    original[0],
    ["2026-02-01 00:00:00", "42.25"],
  ]);
  assert.deepEqual((await read(b, [])).rows, original);
  assert.equal((await snapshot()).hash, local.hash);
  await command("local.data.upload", {
    ...scope,
    baseHash: local.hash,
    targetIds: [local.changes[0].targetId],
    destination: "create_pull_request",
    body: "February deals",
    draft: false,
  });
  const pending = await invoke(a, "row.insert", {
    ...base,
    table: "deals",
    local_changes: [],
    values: {
      id: "5",
      ordered_at: "2026-01-31",
      amount: "1.50",
      category: "A",
    },
  });
  await command("local.data.record", {
    ...scope,
    requestId: postId(),
    baseHash: (await snapshot()).hash,
    changes: pending.changes,
  });
  const own = (await snapshot()).changes;
  assert.deepEqual((await read(a, own)).rows, [
    ["2026-01-01 00:00:00", "31.50"],
    ["2026-02-01 00:00:00", "42.25"],
  ]);
  assert.deepEqual((await read(b, [])).rows, [
    original[0],
    ["2026-02-01 00:00:00", "42.25"],
  ]);
  assert.deepEqual((await invoke(b, "metric.list", { rdb })).metrics, []);
  assert.equal(
    (await db.$client`select count(*)::int as n from public.deals`)[0].n,
    3,
  );
}
