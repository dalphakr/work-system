import assert from "node:assert/strict";
import test from "node:test";
import { postId } from "../../apps/local/src/post-id.ts";
import { withMultiRdbDevicePull } from "./multi-rdb-device-pull.fixture.mjs";

test("08 EV-02/EV-04 a PR description reads only its published external data", async (t) => {
  await withMultiRdbDevicePull(
    t,
    async ({ a, b, invoke, stageIssue, external, orders, command }) => {
      const issue = await stageIssue();
      const select = "select label from sales.orders order by id";
      const update = "update sales.orders set label = 'written' where id = 1";
      const body = [
        ["```sql orders connection=warehouse", select, "```"].join("\n"),
        ["```sql writes connection=warehouse", update, "```"].join("\n"),
      ].join("\n\n");
      const { requestId: threadId } = await issue.submit({
        ...(await issue.plan([external])),
        body,
      });

      const later = await issue.snapshot(external);
      const { changes } = await invoke(a, "row.insert", {
        ...orders,
        branch: issue.issueId,
        local_changes: later.changes,
        values: { id: "5", label: "device only" },
      });
      await command("local.data.record", {
        ...issue.scopeFor(external),
        requestId: postId(),
        baseHash: later.hash,
        changes,
      });

      const read = (who, block, sql) =>
        invoke(who, "docQuery.run", {
          query_id: postId(),
          source: { kind: "thread", threadId },
          block,
          rdb: "warehouse",
          sql,
        });
      for (const who of [a, b]) {
        const result = await read(who, "orders", select);
        const repeated = await read(who, "orders", select);
        assert.equal(repeated.resultAt, result.resultAt);
        assert.equal(result.branch, issue.issueId);
        assert.deepEqual(result.rows, [
          ["first"],
          [null],
          ["last"],
          ["reviewed order"],
        ]);
      }
      await assert.rejects(read(b, "writes", update), {
        code: "read_only",
        message: "Queries in documents are read-only.",
      });
      const original = await invoke(b, "data.query", {
        query_id: postId(),
        rdb: external,
        sql: select,
      });
      assert.deepEqual(original.rows, [["first"], [null], ["last"]]);
    },
    { stoppable: false },
  );
});
