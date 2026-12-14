import assert from "node:assert/strict";
import { postId } from "../../apps/local/src/post-id.ts";
import { prepareSalesDeals, salesYaml } from "./issue-metric.fixture.mjs";

export async function checkDeviceMetricView(ctx, approve) {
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
  await prepareSalesDeals({ db });
  await ctx.edit("1", { name: "Unselected edit" });
  const [unselected] = (await snapshot()).changes;
  const address = { rdb, branch, name: "sales" };
  const calculate = async (yaml, local_changes) =>
    invoke(a, "metricView.save", {
      ...address,
      yaml,
      local_changes,
      includeTargetId: true,
    });
  async function save(yaml) {
    const current = await snapshot();
    const result = await calculate(yaml, current.changes);
    if (result.changes.length)
      await command("local.data.record", {
        ...scope,
        requestId: postId(),
        baseHash: current.hash,
        changes: result.changes,
      });
    return result.changes[0];
  }

  const draftYaml = salesYaml.replace("label: Revenue", "label: Draft");
  const created = await save(draftYaml);
  assert.equal(created.before, null);
  assert.deepEqual(created.after, { yaml: draftYaml });
  const draft = (await snapshot()).changes.at(-1);
  const calculated = await save(salesYaml);
  assert.deepEqual(calculated.before, draft.after);
  const staged = await snapshot();
  const change = staged.changes.find((c) => c.op === "metric_view");
  assert.equal(staged.changes.length, 2);
  assert.equal(change.id, draft.id);
  assert.equal(change.targetId, draft.targetId);
  assert.equal(change.before, null);
  assert.deepEqual(change.after, calculated.after);
  assert.equal(change.version, 2);
  assert.match(change.id, /^[\da-f]{8}-[\da-f]{4}-7/);
  assert.match(change.targetId, /^[\da-f]{8}-[\da-f]{4}-7/);
  assert.notEqual(change.targetId, unselected.targetId);
  await restart();
  assert.deepEqual(await snapshot(), staged);
  assert.equal(await save(salesYaml), undefined);
  const readMetric = (member, local_changes) =>
    invoke(member, "metric.query", {
      rdb,
      branch,
      local_changes,
      query_id: postId(),
      metrics: ["revenue"],
      date_grain: "month",
      dimensions: [],
    });
  const months = [
    ["2026-01-01 00:00:00", "30"],
    ["2026-02-01 00:00:00", "40"],
  ];
  const { rows } = await readMetric(a, staged.changes);
  assert.deepEqual(
    rows.toSorted(([a], [b]) => a.localeCompare(b)),
    months,
  );
  await assert.rejects(
    invoke(b, "metricView.get", { ...address, local_changes: [] }),
    { code: "not_found" },
  );

  const targets = { ...scope, targetIds: [change.targetId] };
  const firstRequest = {
    ...targets,
    baseHash: staged.hash,
    destination: "create_pull_request",
    body: "Review sales revenue",
    draft: false,
  };
  const first = await command("local.data.upload", firstRequest);
  assert.equal(first.dataVersion, 1);
  assert.deepEqual(first.accepted, [
    { id: change.id, version: change.version },
  ]);
  assert.deepEqual((await snapshot()).changes, [unselected]);

  const pullRequestId = first.requestId;
  const diff = () =>
    invoke(b, "dataDiff.get", {
      rdb,
      pullRequestId,
      metric_view: address.name,
    });
  const versions = (rows) =>
    rows.map(({ id, version, targetId, before, after }) => ({
      id,
      version,
      targetId,
      before,
      after,
    }));
  const firstDiff = await diff();
  assert.equal(firstDiff.dataVersion, 1);
  assert.deepEqual(versions(firstDiff.changes), versions([change]));
  await approve(ctx, pullRequestId, 1);
  await restart();
  const reviewedYaml = salesYaml.replace(
    "label: Revenue",
    "label: Monthly revenue",
  );
  const edited = await save(reviewedYaml);
  assert.deepEqual(edited.before, change.after);
  assert.equal(edited.targetId, change.targetId);
  const editedState = await snapshot();
  const revision = editedState.changes.find((c) => c.op === "metric_view");
  assert.equal(revision.targetId, change.targetId);
  const secondRequest = {
    ...targets,
    baseHash: editedState.hash,
    destination: "add_to_pull_request",
    pullRequestId,
    expectedDataVersion: 1,
  };
  transport.loseNextPostReply();
  await assert.rejects(command("local.data.upload", secondRequest), {
    code: "unavailable",
  });
  await restart();
  assert.deepEqual(await snapshot(), editedState);
  const laterYaml = reviewedYaml.replace("Monthly revenue", "Private draft");
  const laterCalculation = await save(laterYaml);
  assert.deepEqual(laterCalculation.before, revision.after);
  const later = (await snapshot()).changes.at(-1);
  assert.notEqual(later.id, revision.id);
  assert.equal(later.targetId, change.targetId);
  const second = await command("local.data.upload", secondRequest);
  assert.equal(second.dataVersion, 2);
  assert.deepEqual(second.accepted, [
    { id: revision.id, version: revision.version },
  ]);
  await restart();
  assert.deepEqual((await snapshot()).changes, [unselected, later]);
  assert.deepEqual(await command("local.data.upload", secondRequest), second);
  const secondDiff = await diff();
  assert.equal(secondDiff.dataVersion, 2);
  assert.deepEqual(versions(secondDiff.changes), versions([change, revision]));

  const merge = () =>
    invoke(b, "pullRequest.merge", { pullRequestId, expectedDataVersion: 2 });
  await assert.rejects(merge(), { code: "not_mergeable" });
  const original = () =>
    invoke(b, "metricView.get", {
      ...address,
      branch: "original",
      local_changes: [],
    });
  await assert.rejects(original(), { code: "not_found" });
  await approve(ctx, pullRequestId, 2);
  await merge();
  assert.equal((await original()).yaml, reviewedYaml);
  assert.deepEqual((await snapshot()).changes, [unselected, later]);
}
