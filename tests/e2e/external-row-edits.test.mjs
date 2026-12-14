import assert from "node:assert/strict";
import test from "node:test";
import { postId } from "../../apps/local/src/post-id.ts";
import { withMultiRdbDevicePull } from "./multi-rdb-device-pull.fixture.mjs";

test("08 DX-05 external Issue row updates and deletes reach the original through review, History and Revert", async (t) =>
  withMultiRdbDevicePull(
    t,
    async ({
      a,
      b,
      invoke,
      command,
      orders,
      external,
      warehouse,
      stageIssue,
    }) => {
      const { tables } = await invoke(a, "table.list", {
        rdb: external,
        schema: "sales",
      });
      const relationOid = tables.find((table) => table.name === "orders").oid;
      const originalRows = async () =>
        (
          await warehouse.warehouse`select id::text, label from sales.orders order by id`
        ).map((r) => [r.id, r.label]);
      const initial = [
        ["1", "first"],
        ["2", null],
        ["3", "last"],
      ];
      assert.deepEqual(await originalRows(), initial);

      async function edit(issue, op, id, values) {
        const view = await issue.snapshot(external);
        const selection = {
          ...orders,
          branch: issue.issueId,
          relationOid,
          local_changes: view.changes,
          row_key: {
            kind: "primary",
            columns: [{ name: "id", type: "int4" }],
            oldValues: [{ type: "int4", text: id }],
          },
        };
        const { conflicts, ...observed } = await invoke(
          a,
          "row.beginEdit",
          selection,
        );
        assert.deepEqual(conflicts ?? [], []);
        const { changes } = await invoke(a, `row.${op}`, {
          ...selection,
          ...observed,
          ...(values && { values }),
        });
        await command("local.data.record", {
          ...issue.scopeFor(external),
          requestId: postId(),
          baseHash: view.hash,
          changes,
        });
        return { observed, selection, changes };
      }
      async function publish(issue) {
        const upload = await issue.submit(await issue.plan([external]));
        await issue.approve({
          pullId: upload.requestId,
          dataVersion: upload.dataVersion,
        });
        return {
          pullRequestId: upload.requestId,
          expectedDataVersion: upload.dataVersion,
        };
      }

      const issue = await stageIssue({ stageOrder: false });
      const first = await edit(issue, "update", "1", { label: "edited" });
      assert.ok(first.observed.originalRowId);
      const moved = await edit(issue, "update", "3", { id: "30" });
      const again = await edit(issue, "update", "30", { label: "moved" });
      assert.equal(again.observed.originalRowId, moved.observed.originalRowId);
      assert.notEqual(
        again.observed.originalRowId,
        first.observed.originalRowId,
      );
      await edit(issue, "delete", "2");

      const { changes } = await issue.snapshot(external);
      assert.deepEqual(
        changes.map((c) => c.op),
        ["update", "update", "delete"],
      );
      // The second edit of the moved row is version 2 of the same change.
      const movedChange = changes.find(
        (c) => c.originalRowId === moved.observed.originalRowId,
      );
      assert.equal(movedChange.version, 2);
      assert.equal(movedChange.before.id.text, "3");
      assert.deepEqual(
        [movedChange.after.id.text, movedChange.after.label.text],
        ["30", "moved"],
      );
      const branchRows = await invoke(a, "table.rows", {
        ...orders,
        branch: issue.issueId,
        local_changes: changes,
      });
      // The page names its relation and each row's key, which the web sends back to edit it.
      assert.equal(branchRows.relationOid, relationOid);
      assert.ok(
        branchRows.rows
          .filter((r) => r.branch_status !== "deleted")
          .every((r) => r.rowKey?.kind === "primary"),
      );
      assert.equal(
        (await invoke(b, "table.rows", orders)).relationOid,
        relationOid,
      );
      const status = Object.fromEntries(
        branchRows.rows.map((r) => [
          r.values.id,
          [r.values.label, r.branch_status],
        ]),
      );
      assert.deepEqual(status["1"], ["edited", "modified"]);
      assert.deepEqual(status["30"], ["moved", "modified"]);
      assert.equal(status["3"], undefined);
      assert.equal(status["2"]?.[1] ?? "deleted", "deleted");

      // A key that another row already holds is refused before recording.
      const view = await issue.snapshot(external);
      const duplicate = {
        ...orders,
        branch: issue.issueId,
        relationOid,
        local_changes: view.changes,
        row_key: {
          kind: "primary",
          columns: [{ name: "id", type: "int4" }],
          oldValues: [{ type: "int4", text: "1" }],
        },
      };
      const { conflicts: _c, ...observedOne } = await invoke(
        a,
        "row.beginEdit",
        duplicate,
      );
      await assert.rejects(
        invoke(a, "row.update", {
          ...duplicate,
          ...observedOne,
          values: { id: "30" },
        }),
        { code: "conflict" },
      );

      // A connection that can't update the table is read-only for this edit.
      await warehouse.warehouse`revoke update on sales.orders from qa_writer`;
      await assert.rejects(
        invoke(a, "row.update", {
          ...duplicate,
          ...observedOne,
          values: { label: "denied" },
        }),
        { code: "read_only" },
      );
      await warehouse.warehouse`grant update on sales.orders to qa_writer`;

      const pull = await publish(issue);
      assert.deepEqual(await originalRows(), initial);
      const diff = await invoke(b, "pullRequest.getDataChanges", {
        pullRequestId: pull.pullRequestId,
      });
      assert.ok(diff);

      // The original changed after the calculation: nothing is applied.
      await warehouse.warehouse`update sales.orders set label='outside' where id=1`;
      await assert.rejects(invoke(b, "pullRequest.merge", pull), {
        code: "not_mergeable",
      });
      assert.deepEqual(await originalRows(), [
        ["1", "outside"],
        ["2", null],
        ["3", "last"],
      ]);
      const historyItems = async () =>
        (await invoke(b, "dataHistory.list", { rdb: external })).items;
      assert.equal((await historyItems()).length, 0);
      await warehouse.warehouse`update sales.orders set label='first' where id=1`;

      const merged = await invoke(b, "pullRequest.merge", pull);
      assert.ok(merged.applyId);
      const applied = [
        ["1", "edited"],
        ["30", "moved"],
      ];
      assert.deepEqual(await originalRows(), applied);
      assert.deepEqual(
        (await historyItems()).map((h) => h.id),
        [merged.applyId],
      );
      const entry = await invoke(b, "dataHistory.get", {
        rdb: external,
        id: merged.applyId,
      });
      assert.deepEqual(
        entry.changes.map((c) => c.op),
        ["update", "update", "delete"],
      );

      // 08 DV-20: the reversal conflicts while the original differs, then applies.
      const revertIssue = await stageIssue({
        title: "Revert orders",
        stageOrder: false,
      });
      const revert = () =>
        invoke(a, "dataHistory.revert", {
          id: merged.applyId,
          branch: revertIssue.issueId,
          local_changes: [],
        });
      await warehouse.warehouse`update sales.orders set label='other' where id=30`;
      assert.ok((await revert()).conflicts.length > 0);
      await warehouse.warehouse`update sales.orders set label='moved' where id=30`;
      const plan = await revert();
      assert.deepEqual(plan.conflicts, []);
      assert.equal(plan.changes.length, 3);
      const revertView = await revertIssue.snapshot(external);
      await command("local.data.record", {
        ...revertIssue.scopeFor(external),
        requestId: postId(),
        baseHash: revertView.hash,
        changes: plan.changes,
      });
      const revertPull = await publish(revertIssue);
      assert.deepEqual(await originalRows(), applied);
      await invoke(b, "pullRequest.merge", revertPull);
      assert.deepEqual(await originalRows(), initial);
      assert.equal((await historyItems()).length, 2);
    },
    { stoppable: false },
  ));
