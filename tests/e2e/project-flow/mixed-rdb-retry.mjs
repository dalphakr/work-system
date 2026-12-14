import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { postId } from "../../../apps/local/src/post-id.ts";
import { openExternalRdbFixture } from "../../../apps/server/test/external-rdb.fixture.mjs";
import { interruptInsertCommit } from "../external-commit-reply.fixture.mjs";

export async function checkMixedRdbRecovery(
  ctx,
  { id, headSha, initial, gh, info, repo, hook, hookKey, git, createHmac },
) {
  const { a, b, db, databaseDir, invoke, scope, base, command } = ctx;
  // A distinct database is sufficient here. The separate postmaster outage is
  // covered by per-rdb-apply.test.mjs. Only the Git + external ACK boundary differs.
  const warehouse = await openExternalRdbFixture({
    host: { db },
    dir: databaseDir,
  });
  const relay = await interruptInsertCommit(warehouse.writer.port);
  try {
    const { rdbId } = await invoke(a, "rdb.connect", {
      name: "warehouse",
      display_name: "Warehouse",
      connection: { ...warehouse.writer, port: relay.port },
      visibility: "public",
      included_schemas: ["sales"],
    });
    await invoke(b, "rdb.join", { rdbId });
    const target = { ...scope, rdb: rdbId };
    const device = await command("local.data.getChanges", target);
    const { changes } = await invoke(a, "row.insert", {
      rdb: rdbId,
      branch: base.branch,
      schema: "sales",
      table: "orders",
      values: { id: "4", label: "mixed" },
      local_changes: [],
    });
    await command("local.data.record", {
      ...target,
      baseHash: device.hash,
      requestId: postId(),
      changes,
    });
    const proposal = await command("local.data.getChanges", target);
    const { dataVersion } = await invoke(a, "pullRequest.addDataChanges", {
      pullRequestId: id,
      expectedDataVersion: 1,
      requestId: postId(),
      dataChanges: proposal.changes,
    });
    await invoke(b, "projects.review.submit", {
      id: postId(),
      pullId: id,
      headSha,
      expectedDataVersion: dataVersion,
      verdict: "approve",
      body: "Review both databases and the file",
    });
    relay.arm();
    const partial = await invoke(b, "projects.pull.merge", {
      pullId: id,
      headSha,
      expectedDataVersion: dataVersion,
      method: "squash",
    });
    assert.equal(relay.dropped, 1);
    assert.equal(partial.state, "files_merged");
    assert.equal(
      (await git(repo.bare, "show", "main:mixed.md")).trim(),
      "approved file",
    );
    const calls = gh.mergeCalls;
    const webhookBody = JSON.stringify({
      action: "closed",
      installation: { id: 702 },
      repository: { id: 703 },
      number: initial.number,
    });
    const deliverMergeWebhook = async (deliveryId) => {
      const response = await hook.request("http://localhost/webhook", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-github-event": "pull_request",
          "x-github-delivery": deliveryId,
          "x-hub-signature-256":
            "sha256=" +
            createHmac("sha256", hookKey).update(webhookBody).digest("hex"),
        },
        body: webhookBody,
      });
      assert.equal(response.status, 204);
    };
    const state = async () => ({
      mainSha: await repo.ref("main"),
      file: (await git(repo.bare, "show", "main:mixed.md")).trim(),
      issue: (
        await db.$client`select status from work_system_internal.project_issues where thread_id=${base.branch}`
      )[0].status,
      histories: Array.from(
        await db.$client`select id::text,rdb_id::text,version,created_at::text from work_system_internal.data_pull_history where pull_id=${id} order by rdb_id`,
      ),
      activities: Array.from(
        await db.$client`select kind,count(*)::int as count from work_system_internal.project_pull_activities where pull_id=${id} and kind in ('files_merged','merged') group by kind order by kind`,
      ),
      workspaceRow: (
        await db.$client`select xmin::text xid,ctid::text tid,name from public.people where id=1`
      )[0],
      workspaceCount: (
        await db.$client`select count(*)::int as count from public.people`
      )[0].count,
      row: (
        await warehouse.warehouse`select xmin::text xid,ctid::text tid,label from sales.orders where id=4`
      )[0],
      warehouseCount: (
        await warehouse.warehouse`select count(*)::int as count from sales.orders`
      )[0].count,
    });
    const before = await state();
    assert.equal(before.file, "approved file");
    assert.notEqual(before.issue, "completed");
    assert.equal(before.histories.length, 1);
    assert.equal(before.histories[0].rdb_id, base.rdb);
    assert.deepEqual(before.activities, [{ kind: "files_merged", count: 1 }]);
    assert.equal(before.workspaceRow.name, "Approved data");
    assert.equal(before.row.label, "mixed");

    // Duplicate merge webhooks (exact redelivery and a fresh delivery ID for the same merge)
    // must keep files_merged, incomplete Issue, per-DB rows, History and activities unchanged.
    const firstDelivery = randomUUID();
    await deliverMergeWebhook(firstDelivery);
    await deliverMergeWebhook(firstDelivery);
    await deliverMergeWebhook(randomUUID());
    await invoke(b, "projects.pull.refresh", { pullId: id });
    assert.equal((await info()).state, "files_merged");
    assert.deepEqual(await state(), before);
    assert.equal(gh.mergeCalls, calls);

    const input = {
      pullRequestId: id,
      requestId: postId(),
      expectedDataVersion: dataVersion,
    };
    const applied = await invoke(b, "pullRequest.applyData", input);
    assert.equal(applied.state, "merged");
    assert.deepEqual(await invoke(b, "pullRequest.applyData", input), applied);
    const final = await state();
    assert.equal(final.mainSha, before.mainSha);
    assert.equal(final.file, "approved file");
    assert.equal(final.issue, "completed");
    assert.equal(gh.mergeCalls, calls);
    assert.deepEqual(final.workspaceRow, before.workspaceRow);
    assert.equal(final.workspaceCount, before.workspaceCount);
    assert.deepEqual(final.row, before.row);
    assert.equal(final.warehouseCount, before.warehouseCount);
    assert.equal(final.histories.length, 2);
    assert.deepEqual(
      final.histories.find((r) => r.rdb_id === base.rdb),
      before.histories[0],
    );
    assert.deepEqual(final.activities, [
      { kind: "files_merged", count: 1 },
      { kind: "merged", count: 1 },
    ]);
    for (const targetRdb of [base.rdb, rdbId]) {
      const listed = (await invoke(b, "dataHistory.list", { rdb: targetRdb }))
        .items;
      assert.equal(
        listed.filter((entry) => entry.pullRequest?.id === id).length,
        1,
      );
    }

    // Duplicate merge webhooks after Apply data changes must not alter files,
    // per-DB rows, History, activities or Issue completion.
    await deliverMergeWebhook(firstDelivery);
    await deliverMergeWebhook(randomUUID());
    await invoke(b, "projects.pull.refresh", { pullId: id });
    assert.equal((await info()).state, "merged");
    assert.deepEqual(await state(), final);
    assert.equal(gh.mergeCalls, calls);
    assert.deepEqual(await invoke(b, "pullRequest.applyData", input), applied);
  } finally {
    await relay.close();
    await warehouse.close();
  }
}
