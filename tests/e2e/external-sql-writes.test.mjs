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

test("08 DX-05 SQL editor writes on an external Issue branch reach the original through review, History and Revert", async (t) =>
  withMultiRdbDevicePull(
    t,
    async ({ a, b, invoke, command, external, warehouse, stageIssue }) => {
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

      const execute = async (issue, sql) => {
        const view = await issue.snapshot(external);
        return invoke(a, "data.execute", {
          rdb: external,
          branch: issue.issueId,
          query_id: queryId(),
          local_changes: view.changes,
          sql,
        });
      };
      async function run(issue, sql) {
        const view = await issue.snapshot(external);
        const result = await execute(issue, sql);
        await command("local.data.record", {
          ...issue.scopeFor(external),
          requestId: postId(),
          baseHash: view.hash,
          changes: result.changes,
        });
        return result;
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
      const first = await run(
        issue,
        "update sales.orders set label = 'edited' where id = 1;\n" +
          "insert into sales.orders (id, label) values (4, 'added');\n" +
          "delete from sales.orders where id = 2",
      );
      assert.deepEqual(
        first.changes.map((c) => c.op),
        ["delete", "update", "insert"],
      );
      const [deleted, updated] = first.changes;
      assert.ok(deleted.originalRowId);
      assert.ok(updated.originalRowId);
      assert.notEqual(deleted.originalRowId, updated.originalRowId);
      assert.deepEqual(updated.after, {
        label: { type: "text", text: "edited" },
      });
      // The SQL ran on the copy. The original is unchanged until merge.
      assert.deepEqual(await originalRows(), initial);

      // A later batch on the same branch sees the earlier changes and keeps
      // each row's identity: the edited original row and the added row.
      const recorded = (await issue.snapshot(external)).changes;
      const added = recorded.find((c) => c.op === "insert");
      const second = await run(
        issue,
        "update sales.orders set label = 'edited twice' where id = 1;\n" +
          "update sales.orders set label = 'added twice' where id = 4",
      );
      assert.deepEqual(
        second.changes.map((c) => [c.op, c.originalRowId, c.insertChangeId]),
        [
          ["update", updated.originalRowId, undefined],
          ["update", undefined, added.id],
        ],
      );

      // Original uses this device's recorded SQL changes until Apply, then
      // records the reversal through the same history path.
      await invoke(a, "rdb.update", { rdbId: external, require_review: false });
      const originalScope = { ...issue.scopeFor(external), branch: "original" };
      const snapshot = () => command("local.data.getChanges", originalScope);
      const direct = await invoke(a, "data.execute", {
        rdb: external,
        branch: "original",
        query_id: postId(),
        local_changes: [],
        sql: "update sales.orders set label = 'direct' where id = 1",
      });
      await command("local.data.record", {
        ...originalScope,
        requestId: postId(),
        baseHash: (await snapshot()).hash,
        changes: direct.changes,
      });
      assert.deepEqual(await originalRows(), initial);
      const directApply = await invoke(a, "data.apply", {
        rdb: external,
        requestId: postId(),
        dataChanges: (await snapshot()).changes,
      });
      assert.equal(directApply.state, "applied");
      assert.deepEqual((await originalRows())[0], ["1", "direct"]);
      const directRevert = await invoke(a, "dataHistory.revert", {
        id: directApply.history.id,
        branch: "original",
        local_changes: [],
      });
      assert.deepEqual(directRevert.conflicts, []);
      // The inverse uses the same witnessed Original row.
      const { branch: _branch, ...inverse } = directRevert.changes[0];
      const staged = (await snapshot()).changes[0];
      const reversed = await invoke(a, "data.apply", {
        rdb: external,
        requestId: postId(),
        dataChanges: [{ ...staged, ...inverse, id: postId() }],
      });
      assert.equal(reversed.state, "applied");
      assert.deepEqual(await originalRows(), initial);
      await invoke(a, "rdb.update", { rdbId: external, require_review: true });

      // Reads on the branch see its changes. A write is read-only for
      // data.query, which sends the SQL editor on to data.execute.
      const query = async (sql) =>
        invoke(a, "data.query", {
          rdb: external,
          branch: issue.issueId,
          query_id: queryId(),
          local_changes: (await issue.snapshot(external)).changes,
          sql,
        });
      assert.deepEqual(
        (await query("select id, label from sales.orders order by id")).rows,
        [
          ["1", "edited twice"],
          ["3", "last"],
          ["4", "added twice"],
        ],
      );
      await assert.rejects(query("delete from sales.orders"), {
        code: "read_only",
      });

      // A branch read joins the changed table with tables and views the
      // branch didn't change, as the builtin RDB does.
      await warehouse.warehouse`create table sales.customers(id int primary key, name text)`;
      await warehouse.warehouse`insert into sales.customers values (1, 'Ada'), (2, 'Bo'), (4, 'Kim')`;
      await warehouse.warehouse`alter table sales.customers owner to qa_writer`;
      await warehouse.warehouse`create view sales.order_names as select o.id, o.label, c.name from sales.orders o join sales.customers c on c.id = o.id`;
      await warehouse.warehouse`alter view sales.order_names owner to qa_writer`;
      const joined = [
        ["1", "edited twice", "Ada"],
        ["4", "added twice", "Kim"],
      ];
      assert.deepEqual(
        (
          await query(
            "select o.id, o.label, c.name from sales.orders o join sales.customers c on c.id = o.id order by o.id",
          )
        ).rows,
        joined,
      );
      assert.deepEqual(
        (
          await query(
            "select id, label, name from sales.order_names order by id",
          )
        ).rows,
        joined,
      );
      // A read-only join needs the stored values, including generated columns,
      // even when the source cannot be reproduced for row editing.
      await warehouse.warehouse`create type sales.reason as enum ('Sam''s refund')`;
      await warehouse.warehouse`create table sales.refunds (
        id serial primary key, order_id int, amount numeric(18,2), reason sales.reason,
        doubled numeric generated always as (amount * 2) stored)`;
      await warehouse.warehouse`insert into sales.refunds(order_id,amount,reason) values (1,5.50,'Sam''s refund'),(4,null,null)`;
      await warehouse.warehouse`grant select,update on sales.refunds to qa_writer`;
      const refundsJoin =
        "select o.label, r.doubled, r.reason from sales.refunds r join sales.orders o on o.id = r.order_id order by r.id";
      assert.deepEqual((await query(refundsJoin)).rows, [
        ["edited twice", "11.00", "Sam's refund"],
        ["added twice", null, null],
      ]);
      await assert.rejects(
        execute(issue, "update sales.refunds set amount = 3 where id = 1"),
        {
          code: "invalid_input",
          message: "This table's definition isn't supported for editing rows.",
        },
      );
      assert.equal(
        (
          await warehouse.warehouse`select last_value::text as value from sales.refunds_id_seq`
        )[0].value,
        "2",
      );
      await warehouse.warehouse`revoke select on sales.refunds from qa_writer`;
      await assert.rejects(query(refundsJoin), { code: "invalid_input" });
      await warehouse.warehouse`create table public.refunds(id int primary key)`;
      await warehouse.warehouse`grant select on public.refunds to qa_writer`;
      await assert.rejects(
        query(
          "select r.id from public.refunds r join sales.orders o on o.id = r.id",
        ),
        { code: "invalid_input" },
      );
      // A table the branch didn't change is copied up to the DV-09 row limit.
      await warehouse.warehouse`create table sales.big(id int primary key)`;
      await warehouse.warehouse`insert into sales.big select pg_catalog.generate_series(1, 10001)`;
      await warehouse.warehouse`alter table sales.big owner to qa_writer`;
      await assert.rejects(
        query(
          "select o.id from sales.orders o join sales.big b on b.id = o.id",
        ),
        { code: "invalid_input" },
      );
      // Without a changed table, the read stays on the original.
      assert.equal(
        (await query("select count(*) from sales.big")).rows[0][0],
        "10001",
      );

      // The batch can't read or change what the registration doesn't show.
      await assert.rejects(execute(issue, "delete from public.secrets"), {
        code: "invalid_input",
      });
      // A key another row holds is refused before recording.
      await assert.rejects(
        execute(issue, "insert into sales.orders (id) values (3)"),
        (error) => error.code === "sql_error" || error.code === "conflict",
      );
      // The connection account's privileges bound the batch (DX-05).
      await warehouse.warehouse`revoke delete on sales.orders from qa_writer`;
      await assert.rejects(
        execute(issue, "delete from sales.orders where id = 3"),
        { code: "read_only" },
      );
      await assert.rejects(execute(issue, "truncate sales.orders"), {
        code: "read_only",
      });
      await warehouse.warehouse`grant delete on sales.orders to qa_writer`;

      const pull = await publish(issue);
      assert.deepEqual(await originalRows(), initial);
      const diff = await invoke(b, "pullRequest.getDataChanges", {
        pullRequestId: pull.pullRequestId,
      });
      assert.ok(diff);

      const merged = await invoke(b, "pullRequest.merge", pull);
      assert.ok(merged.applyId);
      const applied = [
        ["1", "edited twice"],
        ["3", "last"],
        ["4", "added twice"],
      ];
      assert.deepEqual(await originalRows(), applied);
      const historyItems = async () =>
        (await invoke(b, "dataHistory.list", { rdb: external })).items;
      assert.deepEqual(
        (await historyItems()).map((h) => h.id),
        [merged.applyId, reversed.history.id, directApply.history.id],
      );

      // 08 DV-20: the merged SQL changes revert through another Issue.
      const revertIssue = await stageIssue({
        title: "Revert orders",
        stageOrder: false,
      });
      const plan = await invoke(a, "dataHistory.revert", {
        id: merged.applyId,
        branch: revertIssue.issueId,
        local_changes: [],
      });
      assert.deepEqual(plan.conflicts, []);
      const revertView = await revertIssue.snapshot(external);
      await command("local.data.record", {
        ...revertIssue.scopeFor(external),
        requestId: postId(),
        baseHash: revertView.hash,
        changes: plan.changes,
      });
      await invoke(b, "pullRequest.merge", await publish(revertIssue));
      assert.deepEqual(await originalRows(), initial);

      // TRUNCATE records every readable row as deleted.
      const cleared = await stageIssue({
        title: "Clear orders",
        stageOrder: false,
      });
      const truncated = await run(cleared, "truncate sales.orders");
      assert.deepEqual(
        truncated.changes.map((c) => c.op),
        ["delete", "delete", "delete"],
      );
      await invoke(b, "pullRequest.merge", await publish(cleared));
      assert.deepEqual(await originalRows(), []);
    },
    { stoppable: false },
  ));
