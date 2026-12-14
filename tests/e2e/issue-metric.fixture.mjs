import assert from "node:assert/strict";
import { postId } from "../../apps/local/src/post-id.ts";

// Shared physical source for the Issue editor, device upload and approved PR.
export const salesYaml = `base: public.deals
date: ordered_at
default_date_grain: month
dimensions:
  category: category
metrics:
  revenue:
    sql: sum(amount)
    label: Revenue
`;

export async function prepareSalesDeals({ db }) {
  await db.$client.begin(async (tx) => {
    await tx`set local role ws_sql_writer`;
    await tx`create table public.deals(id integer primary key, amount numeric not null, ordered_at date not null, category text not null)`;
    await tx`insert into public.deals values (1, 10, '2026-01-04', 'A'), (2, 20, '2026-01-18', 'B'), (3, 40, '2026-02-01', 'A')`;
  });
}

export async function checkSalesMetricPull(ctx, approve) {
  const {
    a,
    b,
    base: { rdb, branch },
    invoke,
    db,
  } = ctx;
  await prepareSalesDeals(ctx);
  const targetId = postId(),
    pullRequestId = postId(),
    name = "sales";
  const save = (yaml, options = {}) =>
    invoke(a, "metricView.save", {
      rdb,
      branch,
      local_changes: [],
      name,
      yaml,
      ...options,
    });
  function stamp({ branch: calculatedBranch, ...change }, seq) {
    assert.equal(calculatedBranch, branch);
    return {
      ...change,
      id: postId(),
      version: 1,
      seq,
      targetId,
      recordedBy: a.id,
      recordedAgent: null,
      recordedAt: new Date().toISOString(),
    };
  }
  const [first] = (await save(salesYaml, { includeTargetId: true })).changes;
  assert.equal(first.targetId, undefined);
  const one = stamp(first, 1);
  const create = {
    id: pullRequestId,
    parentThreadId: branch,
    visibility: "public",
    body: "Review sales",
    pull_request: { draft: false, data_changes: [one] },
  };
  const send = () => invoke(a, "pullRequest.createData", create);
  const receipt = (await send()).dataUpload;
  assert.equal(receipt.dataVersion, 1);
  assert.deepEqual((await send()).dataUpload, receipt);
  const summary = () =>
    invoke(b, "pullRequest.getDataChanges", {
      pullRequestId,
      includeReviewState: true,
      includeConflicts: true,
    });
  const targets = (await summary()).databases[0].targets;
  assert.deepEqual(
    targets.map((t) => [t.name, t.targetKind, t.targetId, t.changeCount]),
    [[name, "metric_view", targetId, 1]],
  );
  const diff = () =>
    invoke(b, "dataDiff.get", { pullRequestId, rdb, metric_view: name });
  assert.deepEqual((await diff()).changes, [one]);
  const original = () =>
    invoke(b, "metricView.get", {
      rdb,
      branch: "original",
      local_changes: [],
      name,
    });
  await assert.rejects(original(), { code: "not_found" });
  const reviewOne = {
    id: postId(),
    parentThreadId: pullRequestId,
    body: "Reviewed sales YAML v1",
    review: { data_version: 1, verdict: "approve" },
  };
  await invoke(b, "thread.create", reviewOne);
  await invoke(b, "thread.create", reviewOne);
  assert.equal((await summary()).reviewState.approval, "current");
  const nextYaml = salesYaml.replace(
    "label: Revenue",
    "label: Reviewed revenue",
  );
  const [legacy] = (await save(nextYaml)).changes;
  assert.equal(legacy.targetId, undefined);
  const [second] = (await save(nextYaml, { includeTargetId: true })).changes;
  assert.equal(second.targetId, targetId);
  assert.deepEqual(second.before, one.after);
  const two = stamp(second, 2);
  const add = {
    requestId: postId(),
    pullRequestId,
    expectedDataVersion: 1,
    dataChanges: [two],
  };
  const upload = () => invoke(a, "pullRequest.addDataChanges", add);
  const v2 = await upload();
  assert.equal(v2.dataVersion, 2);
  assert.deepEqual(v2.accepted, [{ id: two.id, version: 1 }]);
  assert.deepEqual(await upload(), v2);
  await assert.rejects(
    invoke(a, "pullRequest.addDataChanges", {
      ...add,
      dataChanges: [
        {
          ...two,
          after: {
            yaml: nextYaml.replace("Reviewed revenue", "Another label"),
          },
        },
      ],
    }),
    { code: "pull_request_changed" },
  );
  assert.deepEqual((await diff()).changes, [one, two]);
  await invoke(b, "thread.create", reviewOne);
  assert.equal((await summary()).reviewState.approval, "stale");
  const merge = (expectedDataVersion) =>
    invoke(b, "pullRequest.merge", { pullRequestId, expectedDataVersion });
  await assert.rejects(merge(1), { code: "pull_request_changed" });
  await assert.rejects(merge(2), { code: "not_mergeable" });
  await assert.rejects(original(), { code: "not_found" });
  await approve(ctx, pullRequestId, 2);
  // A second definition reserves the metric after approval. A rejected merge
  // must roll back even the new view row created before its name is claimed.
  await invoke(a, "rdb.update", { rdbId: rdb, require_review: false });
  const competing = {
    rdb,
    branch: "original",
    local_changes: [],
    name: "other_sales",
  };
  const reservationTarget = postId();
  async function applyReservation(command, extra) {
    const {
      changes: [{ branch: where, ...c }],
    } = await invoke(a, command, { ...competing, ...extra });
    assert.equal(where, "original");
    const { state } = await invoke(a, "data.apply", {
      rdb,
      requestId: postId(),
      dataChanges: [
        { ...one, ...c, id: postId(), targetId: reservationTarget },
      ],
    });
    assert.equal(state, "applied");
  }
  await applyReservation("metricView.save", { yaml: salesYaml });
  assert.equal((await summary()).databases[0].targets[0].conflictCount, 2);
  await assert.rejects(merge(2), { code: "not_mergeable" });
  await assert.rejects(original(), { code: "not_found" });
  const empty =
    await db.$client`select id from work_system_internal.data_pull_history where pull_id=${pullRequestId}`;
  assert.equal(empty.length, 0);
  await applyReservation("metricView.delete", {});
  assert.equal((await summary()).databases[0].targets[0].conflictCount, 0);
  const [applied, retry] = await Promise.all([merge(2), merge(2)]);
  assert.deepEqual(retry, applied);
  assert.equal((await original()).yaml, nextYaml);
  const history = await invoke(b, "dataHistory.get", {
    rdb,
    id: applied.applyId,
  });
  assert.deepEqual(history.changes, [one, two]);
  assert.equal(history.pullRequest.id, pullRequestId);
  assert.equal(history.actor.id, b.id);
  const [counts] = await db.$client`select
    (select count(*)::int from work_system_internal.data_pull_history where pull_id=${pullRequestId}) histories,
    (select count(*)::int from work_system_internal.ws_event where type='metricView.updated' and payload->>'name'='sales') events`;
  assert.equal(counts.histories, 1);
  assert.equal(counts.events, 1);
  const result = await invoke(b, "metric.query", {
    rdb,
    branch: "original",
    local_changes: [],
    query_id: postId(),
    metrics: ["revenue"],
    date_grain: "month",
  });
  const monthly = result.rows.toSorted(([a], [b]) => a.localeCompare(b));
  assert.deepEqual(monthly, [
    ["2026-01-01 00:00:00", "30"],
    ["2026-02-01 00:00:00", "40"],
  ]);
  await db.$client`update work_system_internal.builtin_rdb_settings set private=true where workspace_id=${rdb}`;
  await invoke(b, "rdb.leave", { rdbId: rdb });
  await assert.rejects(diff(), { code: "not_found" });
  await assert.rejects(
    invoke(b, "dataHistory.get", { rdb, id: applied.applyId }),
    { code: "not_found" },
  );
  const hidden = await invoke(b, "pullRequest.getDataChanges", {
    pullRequestId,
    updateActivity: {},
  });
  assert.deepEqual(hidden.databases, [{ access: "restricted" }]);
  assert.equal(hidden.updateActivity.entries.length, 1);
  console.log(
    JSON.stringify({
      pullRequestId,
      accepted: v2.accepted,
      targetId,
      dataVersion: v2.dataVersion,
      applyId: applied.applyId,
      histories: counts.histories,
      events: counts.events,
      monthly,
    }),
  );
  assert.ok(
    hidden.updateActivity.entries.every((e) => !e.message.includes(name)),
  );
}
