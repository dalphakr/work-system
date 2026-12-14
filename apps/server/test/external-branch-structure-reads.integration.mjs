import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { openExternalRdbFixture } from "./external-rdb.fixture.mjs";
import { exerciseRowPreview } from "./row-preview.fixture.mjs";

// A device stamps a calculated change before it records it (08 DV-08).
function stamped(change, member, seq) {
  const { branch: _branch, ...recorded } = change;
  return {
    ...recorded,
    id: randomUUID(),
    version: 1,
    seq,
    targetId: change.targetId ?? `01900000-0000-7000-8000-00000000000${seq}`,
    recordedBy: member,
    recordedAgent: null,
    recordedAt: new Date().toISOString(),
  };
}

test("structure reads of an external database on an Issue branch show its structure changes (08 DA-05, DX-05)", async (t) => {
  await exerciseRowPreview(
    t,
    undefined,
    async ({ host, databaseDir, invoke, a, b, branch }) => {
      const { writer, close } = await openExternalRdbFixture({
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
        const target = { rdb, schema: "sales", table: "orders", branch };
        const {
          changes: [added],
        } = await invoke(b, "table.alter", {
          ...target,
          local_changes: [],
          addColumn: { name: "status", type: "text", nullable: true },
          includeTargetId: true,
        });
        const {
          changes: [created],
        } = await invoke(b, "table.create", {
          rdb,
          branch,
          local_changes: [],
          schema: "sales",
          table: "refunds",
          description: "Refunds",
          columns: [
            { name: "id", type: "int", primaryKey: true, nullable: false },
          ],
        });
        const local_changes = [
          stamped(added, b.id, 1),
          stamped(created, b.id, 2),
        ];
        const onBranch = { rdb, branch, local_changes };

        const original = await invoke(b, "table.list", {
          rdb,
          schema: "sales",
        });
        assert.deepEqual(
          original.tables.map((row) => row.name),
          ["orders"],
        );

        const { schemas } = await invoke(b, "schema.list", onBranch);
        assert.equal(schemas.find((s) => s.name === "sales").table_count, 2);
        const { tables } = await invoke(b, "table.list", {
          ...onBranch,
          schema: "sales",
        });
        assert.deepEqual(
          tables.map((row) => [row.name, row.branch_status]),
          [
            ["orders", null],
            ["refunds", "added"],
          ],
        );
        const orders = await invoke(b, "table.describe", {
          ...onBranch,
          schema: "sales",
          table: "orders",
        });
        assert.deepEqual(
          orders.columns.map((c) => c.name),
          ["id", "label", "status"],
        );
        const refunds = await invoke(b, "table.describe", {
          ...onBranch,
          schema: "sales",
          table: "refunds",
        });
        assert.deepEqual(
          refunds.columns.map((c) => c.name),
          ["id"],
        );

        // The original and another member's read of the branch stay as they
        // were: the changes are only on B's device.
        const plain = await invoke(b, "table.describe", {
          rdb,
          schema: "sales",
          table: "orders",
        });
        assert.deepEqual(
          plain.columns.map((c) => c.name),
          ["id", "label"],
        );
        const other = await invoke(a, "table.list", {
          rdb,
          branch,
          local_changes: [],
          schema: "sales",
        });
        assert.deepEqual(
          other.tables.map((row) => row.name),
          ["orders"],
        );
        await assert.rejects(
          invoke(a, "table.describe", {
            rdb,
            branch,
            local_changes: [],
            schema: "sales",
            table: "refunds",
          }),
          { code: "not_found" },
        );
        await invoke(b, "rdb.leave", { rdbId: rdb });
        await assert.rejects(
          invoke(b, "table.list", { ...onBranch, schema: "sales" }),
          { code: "forbidden" },
        );
      } finally {
        await close();
      }
    },
  );
});
