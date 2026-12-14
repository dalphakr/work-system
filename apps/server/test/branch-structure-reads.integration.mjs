import assert from "node:assert/strict";
import test from "node:test";
import { withCreatedTableBranch } from "./created-table-branch.fixture.mjs";

// 08 DA-05, DV-01: schema.list, table.list and table.describe read a data
// branch as its published changes and the reader's own device changes make it.
test("structure reads on an Issue branch show the tables and columns it creates, renames and removes", async (t) => {
  await withCreatedTableBranch(
    t,
    async ({
      a,
      b,
      rdb,
      branch,
      invoke,
      input,
      create,
      record,
      snapshot,
      upload,
    }) => {
      const names = (result) => result.tables.map((table) => table.name);
      const publicCount = (result) =>
        result.schemas.find((schema) => schema.name === "public").table_count;
      const originalSchemas = await invoke(a, "schema.list", { rdb });
      assert.ok(
        names(
          await invoke(a, "table.list", { rdb, schema: "public" }),
        ).includes("compound_unique"),
      );

      // Published on the Issue's PR: a new table and a column on an original table.
      await create("orders", [
        { name: "total", type: "numeric", nullable: true },
      ]);
      const added = await invoke(a, "table.alter", {
        ...(await input("people")),
        addColumn: { name: "nickname", type: "text", nullable: true },
      });
      await record(added.changes);
      await upload("create_pull_request", {
        title: "Orders",
        body: "Review",
        draft: false,
      });
      assert.equal((await snapshot()).changes.length, 0);
      // Only on this device: a renamed original table.
      const renamed = await invoke(a, "table.rename", {
        ...(await input("compound_unique")),
        newName: "codes",
      });
      await record(renamed.changes);
      const onBranch = {
        rdb,
        branch,
        local_changes: (await snapshot()).changes,
      };

      const tables = await invoke(a, "table.list", {
        ...onBranch,
        schema: "public",
      });
      const orders = tables.tables.find((table) => table.name === "orders");
      assert.deepEqual(
        { oid: orders.oid, branch_status: orders.branch_status },
        { oid: null, branch_status: "added" },
      );
      assert.ok(names(tables).includes("codes"));
      assert.ok(!names(tables).includes("compound_unique"));
      assert.equal(
        publicCount(await invoke(a, "schema.list", onBranch)),
        publicCount(originalSchemas) + 1,
      );
      const describe = (who, at, table) =>
        invoke(who, "table.describe", { ...at, schema: "public", table });
      assert.deepEqual(
        (await describe(a, onBranch, "orders")).columns.map((column) => [
          column.name,
          column.type,
          column.primary_key,
        ]),
        [
          ["id", "integer", true],
          ["total", "numeric", false],
        ],
      );
      const people = await describe(a, onBranch, "people");
      assert.equal(people.columns.at(-1).name, "nickname");
      const codes = await describe(a, onBranch, "codes");
      assert.equal(codes.name, "codes");
      assert.deepEqual(
        codes.columns.map((column) => column.name),
        (await describe(a, { rdb }, "compound_unique")).columns.map(
          (column) => column.name,
        ),
      );
      await assert.rejects(describe(a, onBranch, "compound_unique"), {
        code: "not_found",
      });

      // Another member sees the published changes without A's device changes,
      // and the original database is unchanged.
      const theirs = await invoke(b, "table.list", {
        rdb,
        branch,
        schema: "public",
      });
      assert.ok(names(theirs).includes("orders"));
      assert.ok(names(theirs).includes("compound_unique"));
      assert.ok(!names(theirs).includes("codes"));
      assert.equal(
        (await describe(b, { rdb, branch }, "people")).columns.at(-1).name,
        "nickname",
      );
      assert.ok(
        !names(
          await invoke(b, "table.list", { rdb, schema: "public" }),
        ).includes("orders"),
      );
      assert.ok(
        !(await describe(b, { rdb }, "people")).columns.some(
          (column) => column.name === "nickname",
        ),
      );
      await assert.rejects(describe(b, { rdb }, "orders"), {
        code: "not_found",
      });
    },
  );
});
