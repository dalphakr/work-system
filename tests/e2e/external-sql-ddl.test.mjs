import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import test from "node:test";
import { postId } from "../../apps/local/src/post-id.ts";
import { withMultiRdbDevicePull } from "./multi-rdb-device-pull.fixture.mjs";

function queryId() {
  const bytes = randomBytes(16);
  bytes.writeUIntBE(Date.now(), 0, 6);
  bytes[6] = (bytes[6] & 0x0f) | 0x70;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = bytes.toString("hex");
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    hex.slice(12, 16),
    hex.slice(16, 20),
    hex.slice(20),
  ].join("-");
}

test("08 DX-05 SQL editor DDL on an external Issue branch records structure changes that merge into the original", async (t) =>
  withMultiRdbDevicePull(
    t,
    async ({ a, b, invoke, command, external, warehouse, stageIssue }) => {
      await warehouse.warehouse`create index orders_label_idx on sales.orders (label)`;
      const catalog = async () => ({
        columns: (
          await warehouse.warehouse`select column_name from information_schema.columns
            where table_schema='sales' and table_name='orders' order by ordinal_position`
        ).map((r) => r.column_name),
        indexes: (
          await warehouse.warehouse`select indexname from pg_indexes
            where schemaname='sales' and indexname like 'orders_%' order by indexname`
        ).map((r) => r.indexname),
        tables: (
          await warehouse.warehouse`select table_name from information_schema.tables
            where table_schema='sales' order by table_name`
        ).map((r) => r.table_name),
        comment: (
          await warehouse.warehouse`select obj_description('sales.orders'::regclass, 'pg_class') as comment`
        )[0].comment,
      });
      const initial = {
        columns: ["id", "label"],
        indexes: ["orders_label_idx", "orders_pkey"],
        tables: ["orders"],
        comment: null,
      };
      assert.deepEqual(await catalog(), initial);

      const issue = await stageIssue({
        title: "Reshape orders",
        stageOrder: false,
      });
      const execute = async (sql) =>
        invoke(a, "data.execute", {
          rdb: external,
          branch: issue.issueId,
          query_id: queryId(),
          local_changes: (await issue.snapshot(external)).changes,
          sql,
        });
      const view = await issue.snapshot(external);
      const result = await execute(
        "alter table sales.orders add column status text not null default 'open';\n" +
          "comment on table sales.orders is 'Customer orders';\n" +
          "create index orders_status_idx on sales.orders (status);\n" +
          "drop index sales.orders_label_idx;\n" +
          "create table sales.notes (id int primary key, body text)",
      );
      assert.ok(result.changes.length >= 5);
      assert.ok(
        result.changes.every(
          (c) => c.op === "structure" && c.rdbId === external,
        ),
      );
      await command("local.data.record", {
        ...issue.scopeFor(external),
        requestId: postId(),
        baseHash: view.hash,
        changes: result.changes,
      });
      // The batch ran through the Structure view's calculation. The original
      // is unchanged until merge.
      assert.deepEqual(await catalog(), initial);

      // An index the original doesn't have is refused where it is named.
      await assert.rejects(execute("drop index sales.missing_idx"), {
        code: "sql_error",
      });
      // A schema the registration doesn't show isn't changed.
      await assert.rejects(
        execute("alter table public.secrets add column x int"),
      );

      const upload = await issue.submit(await issue.plan([external]));
      await issue.approve({
        pullId: upload.requestId,
        dataVersion: upload.dataVersion,
      });
      const merged = await invoke(b, "pullRequest.merge", {
        pullRequestId: upload.requestId,
        expectedDataVersion: upload.dataVersion,
      });
      assert.ok(merged.applyId);
      assert.deepEqual(await catalog(), {
        columns: ["id", "label", "status"],
        indexes: ["orders_pkey", "orders_status_idx"],
        tables: ["notes", "orders"],
        comment: "Customer orders",
      });
      const history = (await invoke(b, "dataHistory.list", { rdb: external }))
        .items;
      assert.deepEqual(
        history.map((h) => h.id),
        [merged.applyId],
      );
    },
    { stoppable: false },
  ));
