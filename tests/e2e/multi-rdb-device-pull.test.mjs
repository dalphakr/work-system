import assert from "node:assert/strict";
import test from "node:test";
import { withMultiRdbDevicePull } from "./multi-rdb-device-pull.fixture.mjs";

const versions = (rows) =>
  rows
    .map(({ id, version }) => ({ id, version }))
    .sort((a, b) => a.id.localeCompare(b.id));

test("08 12.5 uploads the selected RDB versions and recovers a lost reply without removing new edits", async (t) =>
  withMultiRdbDevicePull(
    t,
    async (ctx) => {
      const {
        a,
        b,
        db,
        invoke,
        restart,
        stageIssue,
        transport,
        workspace,
        external,
        customers,
        warehouse,
      } = ctx;
      const pullRows = async (issueId) =>
        Array.from(
          await db.$client`select thread_id,version from work_system_internal.data_only_pull where issue_id=${issueId}`,
        );
      const originalCustomers = await customers.original();
      const readOrders = async () =>
        Array.from(
          await warehouse.warehouse`select * from sales.orders order by id`,
        );
      const originalOrders = await readOrders();
      const issue = await stageIssue();
      const initialCustomer = await issue.snapshot(workspace);
      const initialOrder = await issue.snapshot(external);
      const plan = await issue.plan();
      const invalid = {
        ...plan,
        selections: plan.selections.map((item) =>
          item.rdb === external ? { ...item, baseHash: "0".repeat(64) } : item,
        ),
      };
      await assert.rejects(issue.submit(invalid), { code: "conflict" });
      assert.deepEqual(await pullRows(issue.issueId), []);
      assert.deepEqual(await issue.snapshot(workspace), initialCustomer);
      assert.deepEqual(await issue.snapshot(external), initialOrder);
      transport.loseNextPostReply();
      await assert.rejects(issue.submit(plan), { code: "unavailable" });
      const [{ thread_id: pullId, version: dataVersion }] = await pullRows(
        issue.issueId,
      );
      assert.equal(dataVersion, 1);
      assert.deepEqual(await issue.snapshot(workspace), initialCustomer);
      assert.deepEqual(await issue.snapshot(external), initialOrder);

      await restart();
      const edited = await issue.updateCustomer("private after upload");
      const sent = [...initialCustomer.changes, ...initialOrder.changes];
      const later = edited.changes.filter(
        (c) => !sent.some((item) => item.id === c.id),
      );
      assert.equal(later.length, 1);
      assert.equal(later[0].after.status.text, "private after upload");
      const upload = await issue.submit({
        ...plan,
        selections: [...plan.selections].reverse(),
      });
      assert.equal(upload.requestId, pullId);
      assert.equal(upload.dataVersion, dataVersion);
      assert.deepEqual(versions(upload.accepted), versions(sent));
      assert.deepEqual(await pullRows(issue.issueId), [
        { thread_id: pullId, version: 1 },
      ]);
      assert.deepEqual((await issue.snapshot(workspace)).changes, later);
      assert.deepEqual((await issue.snapshot(external)).changes, []);
      assert.deepEqual(await issue.submit(plan), upload);
      await issue.approve({ pullId, dataVersion });
      const summary = await invoke(a, "pullRequest.getDataChanges", {
        pullRequestId: pullId,
        includeReviewState: true,
      });
      assert.equal(summary.reviewState.approval, "current");
      assert.equal(summary.dataVersion, dataVersion);
      assert.deepEqual(
        summary.databases.map((database) => database.rdbId).sort(),
        [workspace, external].sort(),
      );
      for (const [rdb, schema, table] of [
        [workspace, "public", "customers"],
        [external, "sales", "orders"],
      ]) {
        const diff = await invoke(b, "dataDiff.get", {
          rdb,
          schema,
          table,
          pullRequestId: pullId,
        });
        assert.equal(diff.dataVersion, dataVersion);
        const expected = sent.filter((c) => c.rdbId === rdb);
        assert.deepEqual(
          diff.changes.map(({ rdbId, id, version, targetId }) => ({
            rdbId,
            id,
            version,
            targetId,
          })),
          expected.map(({ rdbId, id, version, targetId }) => ({
            rdbId,
            id,
            version,
            targetId,
          })),
        );
      }

      const single = await stageIssue({
        title: "Select only Warehouse",
        orderId: "5",
      });
      const untouched = await single.snapshot(workspace);
      const order = await single.snapshot(external);
      const one = await single.submit(await single.plan([external]));
      assert.deepEqual(versions(one.accepted), versions(order.changes));
      assert.deepEqual(await single.snapshot(workspace), untouched);
      assert.deepEqual((await single.snapshot(external)).changes, []);
      const singleSummary = await invoke(b, "pullRequest.getDataChanges", {
        pullRequestId: one.requestId,
      });
      assert.deepEqual(
        singleSummary.databases.map((database) => database.rdbId),
        [external],
      );
      assert.deepEqual(await customers.original(), originalCustomers);
      assert.deepEqual(await readOrders(), originalOrders);
      console.log(
        "Two RDBs in PR %s/v%d: %j; private edit %s preserved after replay; Warehouse-only PR %s",
        pullId,
        dataVersion,
        sent.map(({ rdbId, id, version, targetId }) => ({
          rdbId,
          id,
          version,
          targetId,
        })),
        later[0].id,
        one.requestId,
      );
    },
    { stoppable: false },
  ));
