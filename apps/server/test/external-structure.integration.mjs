import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { openExternalRdbFixture } from "./external-rdb.fixture.mjs";
import { exerciseRowPreview } from "./row-preview.fixture.mjs";

// A device stamps a calculated change before it records it (08 DV-08).
// Apply request IDs are UUIDv7.
function applyRequestId() {
  const id = randomUUID();
  return id.slice(0, 14) + "7" + id.slice(15);
}

function stamped(change, member, seq) {
  const { branch: _branch, ...recorded } = change;
  return {
    ...recorded,
    id: randomUUID(),
    version: 1,
    seq,
    targetId: change.targetId ?? "01900000-0000-7000-8000-00000000000" + seq,
    recordedBy: member,
    recordedAgent: null,
    recordedAt: new Date().toISOString(),
  };
}

test("external structure changes are calculated in the Warehouse and rolled back", async (t) => {
  await exerciseRowPreview(
    t,
    undefined,
    async ({ host, databaseDir, invoke, a, b, branch }) => {
      const { writer, reader, warehouse, close } = await openExternalRdbFixture(
        {
          host,
          dir: databaseDir,
        },
      );
      try {
        const { rdbId: rdb } = await invoke(a, "rdb.connect", {
          name: "warehouse",
          display_name: "Warehouse",
          connection: writer,
          visibility: "public",
          included_schemas: ["sales"],
        });
        const target = { rdb, schema: "sales", table: "orders", branch };
        const addColumn = {
          name: "status",
          type: "varchar(20)",
          defaultValue: "'open'",
          nullable: false,
        };
        await assert.rejects(
          invoke(b, "table.alter", { ...target, local_changes: [], addColumn }),
          { code: "forbidden" },
        );
        await invoke(b, "rdb.join", { rdbId: rdb });
        const {
          changes: [added],
        } = await invoke(b, "table.alter", {
          ...target,
          local_changes: [],
          addColumn,
          includeTargetId: true,
        });
        assert.equal(added.rdbId, rdb);
        assert.equal(added.before.column, null);
        assert.equal(added.after.column.type, "character varying(20)");
        assert.equal(
          added.after.column.defaultValue,
          "'open'::character varying",
        );
        const columns = async () =>
          (
            await warehouse`select column_name from information_schema.columns
              where table_schema='sales' and table_name='orders' order by ordinal_position`
          ).map((r) => r.column_name);
        assert.deepEqual(await columns(), ["id", "label"]);

        // A later change on the same branch sees the added column.
        const recorded = [stamped(added, b.id, 1)];
        const {
          changes: [renamed],
        } = await invoke(b, "table.alter", {
          ...target,
          local_changes: recorded,
          column: "status",
          newName: "state",
        });
        assert.equal(renamed.before.name, "status");
        assert.equal(renamed.after.name, "state");
        assert.equal(
          renamed.before.definitionHash,
          added.before.definitionHash,
        );
        await assert.rejects(
          invoke(b, "table.alter", {
            ...target,
            local_changes: [],
            column: "status",
            newName: "state",
          }),
          { code: "not_found" },
        );
        const {
          changes: [dropped],
        } = await invoke(b, "table.alter", {
          ...target,
          local_changes: [],
          dropColumn: "label",
        });
        assert.deepEqual(dropped.keptValues, {
          kind: "rows",
          rows: [
            {
              schemaName: "sales",
              tableName: "orders",
              primaryKey: { id: "1" },
              values: { label: "first" },
            },
            {
              schemaName: "sales",
              tableName: "orders",
              primaryKey: { id: "2" },
              values: { label: null },
            },
            {
              schemaName: "sales",
              tableName: "orders",
              primaryKey: { id: "3" },
              values: { label: "last" },
            },
          ],
        });
        const {
          changes: [index],
        } = await invoke(b, "index.create", {
          ...target,
          local_changes: [],
          index: "orders_label_idx",
          columns: ["label"],
        });
        assert.deepEqual(index.after.index, {
          name: "orders_label_idx",
          columns: ["label"],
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
        assert.equal(created.after.name, "refunds");
        assert.deepEqual(await columns(), ["id", "label"]);
        assert.equal(
          (
            await warehouse`select count(*)::int n from pg_class where relname in ('refunds','orders_label_idx')`
          )[0].n,
          0,
        );

        // A changed original no longer matches the recorded change (DV-21).
        await warehouse`alter table sales.orders add column note text`;
        await assert.rejects(
          invoke(b, "table.alter", {
            ...target,
            local_changes: recorded,
            column: "status",
            newName: "state",
          }),
          { code: "conflict" },
        );
        await warehouse`alter table sales.orders drop column note`;

        // A connection that may write rows but doesn't own the table can't change it.
        await warehouse`create table sales.shared(id int primary key)`;
        await warehouse`grant select, insert, update, delete on sales.shared to qa_writer`;
        await assert.rejects(
          invoke(b, "table.alter", {
            ...target,
            table: "shared",
            local_changes: [],
            addColumn,
          }),
          {
            code: "forbidden",
            message:
              "This database connection can't change the table structure.",
          },
        );

        const { rdbId: readOnly } = await invoke(a, "rdb.connect", {
          name: "warehouse_reader",
          display_name: "Warehouse reader",
          connection: reader,
          visibility: "public",
          included_schemas: ["sales"],
        });
        await invoke(b, "rdb.join", { rdbId: readOnly });
        await assert.rejects(
          invoke(b, "table.alter", {
            ...target,
            rdb: readOnly,
            local_changes: [],
            addColumn,
          }),
          { code: "read_only" },
        );
      } finally {
        await close();
      }
    },
    true,
  );
});

test("Original Apply commits external structure changes once and all together", async (t) => {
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
        const target = {
          rdb,
          schema: "sales",
          table: "orders",
          branch: "original",
        };
        const addColumn = {
          name: "status",
          type: "text",
          defaultValue: "'open'",
          nullable: false,
        };
        await assert.rejects(
          invoke(b, "table.alter", { ...target, local_changes: [], addColumn }),
          { code: "review_required" },
        );
        await invoke(a, "rdb.update", { rdbId: rdb, require_review: false });
        const {
          changes: [added],
        } = await invoke(b, "table.alter", {
          ...target,
          local_changes: [],
          addColumn,
          includeTargetId: true,
        });
        const first = stamped(added, b.id, 1);
        const {
          changes: [index],
        } = await invoke(b, "index.create", {
          ...target,
          local_changes: [first],
          index: "orders_status_idx",
          columns: ["status"],
        });
        const dataChanges = [first, stamped(index, b.id, 2)];
        const columns = async () =>
          (
            await warehouse`select column_name from information_schema.columns
              where table_schema='sales' and table_name='orders' order by ordinal_position`
          ).map((r) => r.column_name);
        const history = async () =>
          (
            await invoke(b, "dataHistory.list", {
              rdb,
              schema: "sales",
              table: "orders",
            })
          ).items;
        const before = (await history()).length;
        const requestId = applyRequestId();
        const applied = await invoke(b, "data.apply", {
          rdb,
          requestId,
          dataChanges,
        });
        assert.equal(applied.state, "applied");
        assert.deepEqual(await columns(), ["id", "label", "status"]);
        assert.equal(
          (
            await warehouse`select count(*)::int n from pg_indexes where indexname='orders_status_idx'`
          )[0].n,
          1,
        );
        const again = await invoke(b, "data.apply", {
          rdb,
          requestId,
          dataChanges,
        });
        assert.equal(again.history.id, applied.history.id);
        assert.equal((await history()).length, before + 1);

        // A conflict in any change leaves every change of the request unapplied.
        const {
          changes: [renamed],
        } = await invoke(b, "table.alter", {
          ...target,
          local_changes: [],
          column: "status",
          newName: "state",
        });
        const renamedChange = stamped(renamed, b.id, 3);
        const {
          changes: [dropped],
        } = await invoke(b, "table.alter", {
          ...target,
          local_changes: [renamedChange],
          dropColumn: "label",
        });
        await warehouse`update sales.orders set label='changed' where id=1`;
        const conflicted = await invoke(b, "data.apply", {
          rdb,
          requestId: applyRequestId(),
          dataChanges: [renamedChange, stamped(dropped, b.id, 4)],
        });
        assert.equal(conflicted.state, "conflicts");
        assert.deepEqual(await columns(), ["id", "label", "status"]);
        assert.equal((await history()).length, before + 1);
      } finally {
        await close();
      }
    },
    true,
  );
});
