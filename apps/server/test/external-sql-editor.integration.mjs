import assert from "node:assert/strict";
import test from "node:test";
import { openExternalRdbFixture } from "./external-rdb.fixture.mjs";
import { exerciseRowPreview } from "./row-preview.fixture.mjs";

test("the SQL editor reads an external PostgreSQL original through its connection", async (t) => {
  await exerciseRowPreview(
    t,
    undefined,
    async ({ host, databaseDir, invoke, a, b, branch }) => {
      const { writer, reader, warehouse, close } = await openExternalRdbFixture(
        { host, dir: databaseDir },
      );
      try {
        const id = async () =>
          (await warehouse`select uuidv7()::text id`)[0].id;
        await warehouse`create schema hidden authorization qa_writer`;
        await warehouse`create table hidden.notes(id int primary key)`;
        await warehouse`alter table hidden.notes owner to qa_writer`;
        const { rdbId: rdb } = await invoke(a, "rdb.connect", {
          name: "warehouse",
          display_name: "Warehouse",
          connection: writer,
          visibility: "public",
          included_schemas: ["sales"],
        });
        const query = async (who, sql, extra = {}) =>
          invoke(who, "data.query", {
            query_id: await id(),
            rdb,
            sql,
            limit: 1000,
            ...extra,
          });

        const first = await query(
          a,
          "select id, label from sales.orders order by id",
        );
        assert.deepEqual(first.columns, [
          { name: "id", type: "integer" },
          { name: "label", type: "text" },
        ]);
        assert.deepEqual(first.rows, [
          ["1", "first"],
          ["2", null],
          ["3", "last"],
        ]);
        // The name works as well as the ID, and the batch returns its last result.
        const batch = await invoke(a, "data.query", {
          query_id: await id(),
          rdb: "warehouse",
          sql: "select 1;\nselect count(*) from sales.orders",
        });
        assert.deepEqual(batch.rows, [["3"]]);
        // DX-07: a change made outside Work System shows on the next read.
        await warehouse`insert into sales.orders values (4, 'outside')`;
        assert.deepEqual(
          (await query(b, "select label from sales.orders where id = 4")).rows,
          [["outside"]],
        );
        // An Issue branch without changes to this RDB reads the original.
        assert.deepEqual(
          (
            await query(a, "select count(*) from sales.orders", {
              branch,
              local_changes: [],
            })
          ).rows,
          [["4"]],
        );
        await assert.rejects(query(a, "select * from hidden.notes"), {
          code: "invalid_input",
          message: "This statement isn't allowed in Work System.",
        });
        await assert.rejects(
          query(a, "select * from pg_catalog.pg_stat_activity"),
          { code: "invalid_input" },
        );
        await assert.rejects(query(a, "select pg_sleep(0)"), {
          code: "invalid_input",
        });
        await assert.rejects(
          query(a, "select 1;\nupdate sales.orders set label = 'x'"),
          (error) =>
            error.code === "read_only" &&
            error.status === 400 &&
            error.httpDetails?.statement_index === 2 &&
            error.httpDetails?.line === 2,
        );
        await assert.rejects(query(a, "select missing from sales.orders"), {
          code: "sql_error",
        });
        await assert.rejects(query(a, "select 1/0 from sales.orders"), {
          code: "sql_error",
          message: "division by zero",
        });
        assert.equal(
          (await warehouse`select label from sales.orders where id = 1`)[0]
            .label,
          "first",
        );

        const { rdbId: readOnly } = await invoke(b, "rdb.connect", {
          name: "warehouse_read",
          display_name: "Warehouse (read)",
          connection: reader,
          visibility: "private",
          included_schemas: ["sales"],
        });
        assert.deepEqual(
          (
            await invoke(b, "data.query", {
              query_id: await id(),
              rdb: readOnly,
              sql: "select max(id) from sales.orders",
            })
          ).rows,
          [["4"]],
        );
        // A private RDB stays hidden from a member outside it (DP-02).
        await assert.rejects(
          invoke(a, "data.query", {
            query_id: await id(),
            rdb: readOnly,
            sql: "select 1",
          }),
          { code: "not_found" },
        );
      } finally {
        await close();
      }
    },
  );
});
