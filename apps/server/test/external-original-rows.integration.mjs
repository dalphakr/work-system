import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { supersededByColumnDrop } from "@work-system/protocol/table-column-drop";
import { openExternalRdbFixture } from "./external-rdb.fixture.mjs";
import { exerciseRowPreview } from "./row-preview.fixture.mjs";

// Apply request IDs are UUIDv7.
function applyRequestId() {
  const id = randomUUID();
  return id.slice(0, 14) + "7" + id.slice(15);
}

// A device stamps a calculated change before it records it (08 DV-08): one
// target for the table and the primary key as values.
const tableTarget = "01900000-0000-7000-8000-000000000001";
function stamped(change, member, seq) {
  const { branch: _branch, primaryKey: keyColumns, ...recorded } = change;
  const values = change.op === "insert" ? change.after : change.before;
  return {
    ...recorded,
    targetKind: "table",
    ...(keyColumns?.length && {
      primaryKey: Object.fromEntries(keyColumns.map((n) => [n, values[n]])),
    }),
    id: randomUUID(),
    version: 1,
    seq,
    targetId: tableTarget,
    recordedBy: member,
    recordedAgent: null,
    recordedAt: new Date().toISOString(),
  };
}

const key = (id) => ({
  kind: "primary",
  columns: [{ name: "id", type: "int4" }],
  oldValues: [{ type: "int4", text: id }],
});

test("08 DE-13 / DX-05 external Original row edits apply once with Require review off", async (t) => {
  await exerciseRowPreview(
    t,
    undefined,
    async ({ host, databaseDir, invoke, a, b }) => {
      const { writer, warehouse, close } = await openExternalRdbFixture({
        host,
        dir: databaseDir,
      });
      try {
        const { rdbId: rdb } = await invoke(a, "rdb.connect", {
          name: "warehouse",
          display_name: "Warehouse",
          connection: writer,
          visibility: "public",
          included_schemas: ["sales"],
        });
        await invoke(b, "rdb.join", { rdbId: rdb });
        const { tables } = await invoke(b, "table.list", {
          rdb,
          schema: "sales",
        });
        const relationOid = tables.find((t) => t.name === "orders").oid;
        const target = { rdb, schema: "sales", table: "orders" };
        const original = { ...target, branch: "original" };
        const rows = async () =>
          (
            await warehouse`select id::text, label from sales.orders order by orders.id`
          ).map((r) => [r.id, r.label]);
        const initial = [
          ["1", "first"],
          ["2", null],
          ["3", "last"],
        ];

        // Require review keeps Original read-only.
        await assert.rejects(
          invoke(b, "row.insert", {
            ...original,
            local_changes: [],
            values: { id: "10", label: "new" },
          }),
          { code: "review_required" },
        );
        await invoke(a, "rdb.update", { rdbId: rdb, require_review: false });

        const recorded = [];
        const {
          changes: [inserted],
        } = await invoke(b, "row.insert", {
          ...original,
          local_changes: [],
          values: { id: "10", label: "new" },
        });
        recorded.push(stamped(inserted, b.id, 1));
        async function edit(op, id, values) {
          const selection = {
            ...original,
            relationOid,
            local_changes: [...recorded],
            row_key: key(id),
          };
          const { conflicts, ...observed } = await invoke(
            b,
            "row.beginEdit",
            selection,
          );
          assert.deepEqual(conflicts ?? [], []);
          assert.ok(observed.originalRowId);
          const { changes } = await invoke(b, `row.${op}`, {
            ...selection,
            ...observed,
            ...(values && { values }),
          });
          assert.equal(changes.length, 1);
          recorded.push(stamped(changes[0], b.id, recorded.length + 1));
        }
        await edit("update", "1", { label: "edited" });
        await edit("delete", "2");
        assert.deepEqual(
          recorded.map((c) => c.op),
          ["insert", "update", "delete"],
        );

        // Original shows this device's changes before Apply; the original is unchanged.
        const page = await invoke(b, "table.rows", {
          ...original,
          includeEditSource: true,
          local_changes: recorded,
        });
        assert.equal(page.relationOid, relationOid);
        const status = Object.fromEntries(
          page.rows.map((r) => [r.values.id, r.branch_status ?? null]),
        );
        assert.equal(status["1"], "modified");
        assert.equal(status["10"], "added");
        assert.equal(status["2"] ?? "deleted", "deleted");
        assert.deepEqual(await rows(), initial);
        const other = await invoke(a, "table.rows", original);
        assert.deepEqual(
          other.rows.map((r) => r.values.id),
          ["1", "2", "3"],
        );

        const history = async () =>
          (await invoke(b, "dataHistory.list", { rdb })).items;
        const before = (await history()).length;

        // A row that changed since the calculation leaves every change unapplied.
        await warehouse`update sales.orders set label='outside' where id=1`;
        const conflicted = await invoke(b, "data.apply", {
          rdb,
          requestId: applyRequestId(),
          dataChanges: recorded,
        });
        assert.equal(conflicted.state, "conflicts");
        assert.deepEqual(
          conflicted.conflicts.map((c) => c.id),
          [recorded[1].id],
        );
        assert.deepEqual(await rows(), [
          ["1", "outside"],
          ["2", null],
          ["3", "last"],
        ]);
        assert.equal((await history()).length, before);
        await warehouse`update sales.orders set label='first' where id=1`;

        const requestId = applyRequestId();
        const applied = await invoke(b, "data.apply", {
          rdb,
          requestId,
          dataChanges: recorded,
        });
        assert.equal(applied.state, "applied");
        const after = [
          ["1", "edited"],
          ["3", "last"],
          ["10", "new"],
        ];
        assert.deepEqual(await rows(), after);
        const again = await invoke(b, "data.apply", {
          rdb,
          requestId,
          dataChanges: recorded,
        });
        assert.equal(again.history.id, applied.history.id);
        assert.deepEqual(await rows(), after);
        assert.equal((await history()).length, before + 1);
        const entry = await invoke(b, "dataHistory.get", {
          rdb,
          id: applied.history.id,
        });
        assert.deepEqual(
          entry.changes.map((c) => c.op),
          ["insert", "update", "delete"],
        );

        // 08 DV-20 on Original: the reversal is recorded and applied the same way.
        const plan = await invoke(b, "dataHistory.revert", {
          id: applied.history.id,
          branch: "original",
          local_changes: [],
        });
        assert.deepEqual(plan.conflicts, []);
        assert.equal(plan.changes.length, 3);
        const reverted = await invoke(b, "data.apply", {
          rdb,
          requestId: applyRequestId(),
          dataChanges: plan.changes.map((c, i) => stamped(c, b.id, i + 1)),
        });
        assert.equal(reverted.state, "applied");
        assert.deepEqual(await rows(), initial);
        assert.equal((await history()).length, before + 2);

        // Turning Require review back on closes Original edits and Apply.
        await invoke(a, "rdb.update", { rdbId: rdb, require_review: true });
        await assert.rejects(
          invoke(b, "row.beginEdit", {
            ...original,
            relationOid,
            local_changes: [],
            row_key: key("1"),
          }),
          { code: "review_required" },
        );
        await assert.rejects(
          invoke(b, "data.apply", {
            rdb,
            requestId: applyRequestId(),
            dataChanges: recorded,
          }),
          { code: "review_required" },
        );
      } finally {
        await close();
      }
    },
    true,
  );
});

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

test("08 DV-20 / DE-14 external Original Apply runs row and structure changes in their recorded order", async (t) => {
  await exerciseRowPreview(
    t,
    undefined,
    async ({ host, databaseDir, invoke, a, b }) => {
      const { writer, warehouse, close } = await openExternalRdbFixture({
        host,
        dir: databaseDir,
      });
      try {
        const { rdbId: rdb } = await invoke(a, "rdb.connect", {
          name: "warehouse",
          display_name: "Warehouse",
          connection: writer,
          visibility: "public",
          included_schemas: ["sales"],
        });
        await invoke(b, "rdb.join", { rdbId: rdb });
        await invoke(a, "rdb.update", { rdbId: rdb, require_review: false });
        const { tables } = await invoke(b, "table.list", {
          rdb,
          schema: "sales",
        });
        const relationOid = tables.find((t) => t.name === "orders").oid;
        const original = {
          rdb,
          schema: "sales",
          table: "orders",
          branch: "original",
        };
        const rows = async () =>
          (
            await warehouse`select row_to_json(o)::text j from sales.orders o order by id`
          ).map((r) => JSON.parse(r.j));
        async function update(local_changes, id, values) {
          const selection = {
            ...original,
            relationOid,
            local_changes,
            row_key: key(id),
          };
          const { conflicts, ...observed } = await invoke(
            b,
            "row.beginEdit",
            selection,
          );
          assert.deepEqual(conflicts ?? [], []);
          return (
            await invoke(b, "row.update", { ...selection, ...observed, values })
          ).changes;
        }
        const alter = async (local_changes, edit) =>
          (
            await invoke(b, "table.alter", {
              ...original,
              local_changes,
              ...edit,
            })
          ).changes;
        const apply = (dataChanges) =>
          invoke(b, "data.apply", {
            rdb,
            requestId: applyRequestId(),
            dataChanges,
          });

        // A row edit, then the rename of its column, then an edit of the renamed column.
        const renaming = [];
        const append = (changes) =>
          renaming.push(
            ...changes.map((c) => stamped(c, b.id, renaming.length + 1)),
          );
        append(await update([], "1", { label: "edited" }));
        append(await alter(renaming, { column: "label", newName: "note" }));
        append(
          (await update([], "3", { label: "later" })).map((c) =>
            namedAfterRename(c, "label", "note"),
          ),
        );
        assert.deepEqual(
          renaming.map((c) => c.op),
          ["update", "structure", "update"],
        );
        const renamed = await apply(renaming);
        assert.equal(renamed.state, "applied");
        assert.deepEqual(await rows(), [
          { id: 1, note: "edited" },
          { id: 2, note: null },
          { id: 3, note: "later" },
        ]);

        // The device drops an earlier edit of a column it then drops, and the
        // drop keeps the original values (DV-20).
        const edit = stamped(
          (await update([], "1", { note: "dropped soon" }))[0],
          b.id,
          1,
        );
        const [drop] = await alter([edit], { dropColumn: "note" });
        assert.ok(
          supersededByColumnDrop(edit, {
            ...drop,
            relationOid: drop.before.relationOid,
            column: drop.before.column.name,
          }),
        );
        const dropped = await apply([stamped(drop, b.id, 2)]);
        assert.equal(dropped.state, "applied");
        assert.deepEqual(await rows(), [{ id: 1 }, { id: 2 }, { id: 3 }]);
        assert.deepEqual(
          dropped.history.changes[0].keptValues.rows.map((r) => [
            r.primaryKey.id,
            r.values.note,
          ]),
          [
            ["1", "edited"],
            ["2", null],
            ["3", "later"],
          ],
        );
      } finally {
        await close();
      }
    },
    true,
  );
});
