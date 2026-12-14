import assert from "node:assert/strict";
import test from "node:test";
import { postId } from "../../apps/local/src/post-id.ts";
import { withMultiRdbDevicePull } from "./multi-rdb-device-pull.fixture.mjs";

// Reading a branch over this table's own structure changes arrives with the
// external structure work. Until then a row edit after a column rename is
// calculated before the rename and names the renamed column.
function namedAfterRename(change, from, to) {
  const rename = (cells) =>
    Object.fromEntries(
      Object.entries(cells).map(([name, cell]) => [
        name === from ? to : name,
        cell,
      ]),
    );
  return {
    ...change,
    before: rename(change.before),
    after: rename(change.after),
  };
}

test("08 DV-20 / DR-15 an external PR merges row and structure changes in their recorded order", async (t) =>
  withMultiRdbDevicePull(
    t,
    async ({
      a,
      b,
      db,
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
      const original = async () =>
        (
          await warehouse.warehouse`select row_to_json(o)::text j from sales.orders o order by id`
        ).map((r) => JSON.parse(r.j));
      assert.deepEqual(await original(), [
        { id: 1, label: "first" },
        { id: 2, label: null },
        { id: 3, label: "last" },
      ]);

      async function record(issue, calculate) {
        const view = await issue.snapshot(external);
        const changes = await calculate(view.changes);
        await command("local.data.record", {
          ...issue.scopeFor(external),
          requestId: postId(),
          baseHash: view.hash,
          changes,
        });
      }
      async function update(issue, local_changes, id, values) {
        const selection = {
          ...orders,
          branch: issue.issueId,
          relationOid,
          local_changes,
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
        return (
          await invoke(a, "row.update", { ...selection, ...observed, values })
        ).changes;
      }
      async function merge(issue) {
        const upload = await issue.submit(await issue.plan([external]));
        await issue.approve({
          pullId: upload.requestId,
          dataVersion: upload.dataVersion,
        });
        const merged = await invoke(b, "pullRequest.merge", {
          pullRequestId: upload.requestId,
          expectedDataVersion: upload.dataVersion,
        });
        const history = await db.$client`
          select changes from work_system_internal.data_pull_history
          where pull_id=${upload.requestId}`;
        assert.equal(history.length, 1);
        return { merged, changes: history[0].changes };
      }

      // A row edit, then the rename of its column, then an edit of the renamed column.
      const renaming = await stageIssue({
        title: "Rename the order label",
        stageOrder: false,
      });
      await record(renaming, (local) =>
        update(renaming, local, "1", { label: "edited" }),
      );
      await record(
        renaming,
        async (local_changes) =>
          (
            await invoke(a, "table.alter", {
              ...orders,
              branch: renaming.issueId,
              local_changes,
              column: "label",
              newName: "note",
            })
          ).changes,
      );
      const later = await update(renaming, [], "3", { label: "later" });
      await record(renaming, async () =>
        later.map((c) => namedAfterRename(c, "label", "note")),
      );
      assert.deepEqual(
        (await renaming.snapshot(external)).changes.map((c) => c.op),
        ["update", "structure", "update"],
      );
      const renamed = await merge(renaming);
      assert.deepEqual(
        renamed.changes.map((c) => c.op),
        ["update", "structure", "update"],
      );
      assert.deepEqual(await original(), [
        { id: 1, note: "edited" },
        { id: 2, note: null },
        { id: 3, note: "later" },
      ]);

      // A row edit of a column the same Issue then drops leaves the drop alone,
      // and the drop keeps the original values (DV-20).
      const dropping = await stageIssue({
        title: "Drop the order note",
        stageOrder: false,
      });
      await record(dropping, (local) =>
        update(dropping, local, "1", { note: "dropped soon" }),
      );
      await record(
        dropping,
        async (local_changes) =>
          (
            await invoke(a, "table.alter", {
              ...orders,
              branch: dropping.issueId,
              local_changes,
              dropColumn: "note",
            })
          ).changes,
      );
      assert.deepEqual(
        (await dropping.snapshot(external)).changes.map((c) => c.op),
        ["structure"],
      );
      const dropped = await merge(dropping);
      assert.deepEqual(await original(), [{ id: 1 }, { id: 2 }, { id: 3 }]);
      assert.deepEqual(
        dropped.changes[0].keptValues.rows.map((r) => [
          r.primaryKey.id,
          r.values.note,
        ]),
        [
          ["1", "edited"],
          ["2", null],
          ["3", "later"],
        ],
      );
    },
    { stoppable: false },
  ));
