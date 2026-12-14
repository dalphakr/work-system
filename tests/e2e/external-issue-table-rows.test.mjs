import assert from "node:assert/strict";
import test from "node:test";
import { withMultiRdbDevicePull } from "./multi-rdb-device-pull.fixture.mjs";

test("an external Issue Table shows device inserts to their author, then the published version to both readers", async (t) =>
  withMultiRdbDevicePull(
    t,
    async ({
      a,
      b,
      db,
      projectId,
      invoke,
      orders,
      restart,
      stageIssue,
      external,
      warehouse,
    }) => {
      const description = await invoke(a, "table.describe", orders);
      assert.deepEqual(
        description.columns.map((c) => [c.name, c.type, c.nullable]),
        [
          ["id", "integer", false],
          ["label", "text", true],
        ],
      );
      const issue = await stageIssue();
      const input = { ...orders, branch: issue.issueId };
      const read = (actor, local_changes = [], options = {}) =>
        invoke(actor, "table.rows", { ...input, local_changes, ...options });
      const original = () => invoke(b, "table.rows", orders);
      const ids = (result) => result.rows.map((r) => r.values.id);
      assert.deepEqual(ids(await original()), ["1", "2", "3"]);
      assert.deepEqual(ids(await read(b)), ["1", "2", "3"]);
      await restart();
      const { changes } = await issue.snapshot(external);
      const result = await read(a, changes);
      assert.deepEqual(ids(result), ["1", "2", "3", "4"]);
      assert.equal(result.row_count, 4);
      const added = result.rows[3];
      assert.equal(added.branch_status, "added");
      assert.equal(added.values.label, "reviewed order");
      assert.equal(added.row_anchor, undefined);
      assert.equal(added.editStamp, undefined);
      assert.deepEqual(result.conflicts, []);
      await assert.rejects(read(b, changes), { code: "invalid_input" });
      const sort = { column: "id", direction: "desc" };
      const filtered = {
        sort,
        filters: [{ column: "id", operator: ">", value: "1" }],
        limit: 2,
      };
      const first = await read(a, changes, filtered);
      assert.deepEqual(ids(first), ["4", "3"]);
      assert.equal(first.row_count, 3);
      assert.deepEqual(
        ids(await read(a, changes, { ...filtered, cursor: first.next_cursor })),
        ["2"],
      );
      assert.deepEqual(
        ids(
          await read(a, changes, {
            sort: { column: "label", direction: "asc" },
          }),
        ),
        ["1", "3", "4", "2"],
      );
      await warehouse.warehouse`insert into sales.orders values(4,'independent')`;
      const conflict = await read(a, changes);
      assert.deepEqual(conflict.conflicts, [changes[0].id]);
      assert.equal(conflict.rows[3].values.label, "independent");
      assert.equal(conflict.rows[3].branch_status, null);
      await warehouse.warehouse`delete from sales.orders where id=4`;
      const receipt = await issue.publish();
      assert.ok(
        receipt.accepted.some(
          (c) => c.id === changes[0].id && c.version === changes[0].version,
        ),
      );
      assert.deepEqual(await read(a, changes), await read(b));
      assert.equal((await read(b)).rows[3].branch_status, "added");
      await warehouse.warehouse`revoke insert on sales.orders from qa_writer`;
      assert.equal((await read(b)).rows[3].branch_status, "added");
      const insert = {
        ...input,
        local_changes: [],
        values: { id: "5", label: "another" },
      };
      await assert.rejects(invoke(b, "row.insert", insert), {
        code: "read_only",
      });
      await warehouse.warehouse`grant insert on sales.orders to qa_writer`;
      await issue.approve(receipt);
      const approval = await invoke(a, "pullRequest.getDataChanges", {
        pullRequestId: receipt.pullId,
        includeReviewState: true,
      });
      assert.equal(approval.dataVersion, receipt.dataVersion);
      assert.equal(approval.reviewState.approval, "current");
      assert.deepEqual(ids(await original()), ["1", "2", "3"]);
      await db.$client`update work_system_internal.projects set visibility='private' where id=${projectId}`;
      await db.$client`delete from work_system_internal.project_members where project_id=${projectId} and user_id=${b.id}`;
      await assert.rejects(read(b), { code: "not_found" });
      assert.deepEqual(ids(await original()), ["1", "2", "3"]);
      assert.equal((await read(a)).rows[3].branch_status, "added");
      await invoke(a, "rdb.disconnect", { rdbId: external });
      await assert.rejects(read(a, changes), { code: "not_found" });
      await assert.rejects(original(), { code: "not_found" });
    },
    { stoppable: false },
  ));
