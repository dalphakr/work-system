import assert from "node:assert/strict";
import test from "node:test";
import { trackOriginalTables } from "@work-system/db/original-row-edits";
import { expandTargetSelection } from "@work-system/protocol/device-data";
import { postId } from "../../local/src/post-id.ts";
import { withCreatedTableBranch } from "./created-table-branch.fixture.mjs";

test("Issue-created foreign keys calculate native delete actions and preserve the folded rows through device restart and review", async (t) => {
  await withCreatedTableBranch(
    t,
    async ({
      a,
      b,
      db,
      rdb,
      invoke,
      scope,
      snapshot,
      input,
      create,
      reference,
      insert,
      remove,
      record,
      restart,
      upload,
    }) => {
      const parent = "staged_parent",
        child = "staged_child";
      await create("independent_v1");
      const { requestId: pullId } = await upload("create_pull_request", {
        title: "Staged parent and child",
        body: "Create both tables",
        draft: false,
      });
      const parentRef = await create(parent);
      const childRef = await create(child, [reference(parent, "SET DEFAULT")]);
      await insert(parent, parentRef, { id: "0" });
      await insert(parent, parentRef, { id: "1" });
      await insert(child, childRef, { id: "10", parent_id: "1" });
      const cascade = await remove(parent, parentRef, "1");
      assert.deepEqual(
        cascade.changes.map((c) => [c.tableName, c.op]),
        [
          [child, "update"],
          [parent, "delete"],
        ],
      );
      assert.equal(cascade.changes[0].after.parent_id.text, "0");
      await record(cascade.changes);
      // A rejected insert must leave the local snapshot unchanged.
      const beforeInvalid = await snapshot();
      await assert.rejects(
        insert(child, childRef, { id: "11", parent_id: "1" }),
      );
      assert.deepEqual(await snapshot(), beforeInvalid);
      const beforeRestart = await snapshot();
      await restart();
      assert.deepEqual(await snapshot(), beforeRestart);
      assert.deepEqual(
        beforeRestart.changes
          .filter((c) => c.op === "insert")
          .map((c) => [c.tableName, c.after.id.text, c.after.parent_id?.text]),
        [
          [parent, "0", undefined],
          [child, "10", "0"],
        ],
      );
      await create("keep_local");
      const selected = expandTargetSelection((await snapshot()).changes, [
        childRef.targetId,
      ]);
      assert.deepEqual(
        [...selected].sort(),
        [parentRef.targetId, childRef.targetId].sort(),
      );
      await upload(
        "add_to_pull_request",
        { pullRequestId: pullId, expectedDataVersion: 1 },
        [...selected],
      );
      assert.deepEqual(
        (await snapshot()).changes.map((c) => c.tableName),
        ["keep_local"],
      );
      for (const who of [a, b]) {
        const diff = await invoke(who, "dataDiff.get", {
          pullRequestId: pullId,
          rdb,
          schema: "public",
          table: child,
          includeConflicts: true,
          includeTableCreates: true,
          includeCreatedTableRefs: true,
        });
        assert.deepEqual(diff.conflicts ?? [], []);
        assert.equal(
          diff.changes.find((c) => c.op === "insert").after.parent_id.text,
          "0",
        );
      }
      await invoke(b, "thread.create", {
        id: postId(),
        parentThreadId: pullId,
        body: "Approved",
        review: { data_version: 2, verdict: "approve" },
      });
      const merged = await invoke(b, "pullRequest.merge", {
        pullRequestId: pullId,
        expectedDataVersion: 2,
      });
      assert.equal(merged.state, "merged");
      assert.deepEqual(
        [...(await db.$client`select * from public.staged_child`)],
        [{ id: 10, parent_id: 0 }],
      );
      const history = await invoke(b, "dataHistory.list", { rdb });
      assert.equal(
        history.items.filter((i) => i.id === merged.applyId).length,
        1,
      );

      await invoke(a, "rdb.update", { rdbId: rdb, require_review: false });
      scope.branch = "original";
      // Only applied rows can be reverted. Creating a table has no drop-as-revert action.
      const reversed = await invoke(a, "dataHistory.revert", {
        id: merged.applyId,
        branch: "original",
        local_changes: [],
      });
      assert.deepEqual(
        reversed.changes.map((c) => c.tableName).sort(),
        [child, parent].sort(),
      );
      assert.equal(reversed.conflicts.length, 3);
      const pg = db.$client;
      await pg.begin(async (tx) => {
        await tx`set local role ws_sql_writer`;
        await tx`create table public.live_parent (id integer primary key)`;
      });
      assert.equal((await trackOriginalTables(pg)).skipped.failed, 0);
      const [{ oid }] =
        await pg`select 'public.live_parent'::regclass::oid::int as oid`;
      const mixed = "mixed_child",
        mixedRef = await create(mixed, [reference("live_parent", "SET NULL")]);
      await insert("live_parent", undefined, { id: "7" });
      await insert(mixed, mixedRef, { id: "1", parent_id: "7" });
      const key = {
        kind: "primary",
        columns: [{ name: "id", type: "int4" }],
        oldValues: [{ type: "int4", text: "7" }],
      };
      const liveAt = {
        ...(await input("live_parent")),
        relationOid: oid,
        row_key: key,
      };
      const liveObs = await invoke(a, "row.beginEdit", liveAt);
      const mixedDelete = await invoke(a, "row.delete", {
        ...liveAt,
        before: liveObs.before,
        insertChangeId: liveObs.insertChangeId,
      });
      assert.equal(mixedDelete.changes.length, 2);
      await record(mixedDelete.changes);
      await insert("live_parent", undefined, { id: "0" });
      for (const [i, action] of [
        "CASCADE",
        "SET DEFAULT",
        "RESTRICT",
        "NO ACTION",
      ].entries()) {
        const table = "mixed_action_" + i;
        const parentId = String(i + 10);
        const ref = await create(table, [reference("live_parent", action)]);
        await insert("live_parent", undefined, { id: parentId });
        await insert(table, ref, { id: "1", parent_id: parentId });
        const at = {
          ...(await input("live_parent")),
          relationOid: oid,
          row_key: { ...key, oldValues: [{ type: "int4", text: parentId }] },
        };
        const obs = await invoke(a, "row.beginEdit", at);
        const del = () =>
          invoke(a, "row.delete", {
            ...at,
            before: obs.before,
            insertChangeId: obs.insertChangeId,
          });
        if (action === "RESTRICT" || action === "NO ACTION") {
          const snap = await snapshot();
          await assert.rejects(del(), { code: "conflict" });
          assert.deepEqual(await snapshot(), snap);
        } else {
          const { changes } = await del();
          assert.equal(changes.length, 2);
          if (action === "SET DEFAULT")
            assert.equal(changes[0].after.parent_id.text, "0");
          await record(changes);
        }
      }
      const self = "self_tree",
        selfRef = await create(self, [reference(self, "CASCADE")]);
      await insert(self, selfRef, { id: "1" });
      await insert(self, selfRef, { id: "2", parent_id: "1" });
      await insert(self, selfRef, { id: "3", parent_id: "2" });
      const deleted = await remove(self, selfRef, "1");
      assert.deepEqual(
        deleted.changes.map((c) => c.rowKey.oldValues[0].text),
        ["3", "2", "1"],
      );
      await record(deleted.changes);
      assert.equal(
        (await snapshot()).changes.filter(
          (c) => c.tableName === self && c.op === "insert",
        ).length,
        0,
      );
      for (const [i, action] of [
        "SET NULL",
        "NO ACTION",
        "RESTRICT",
        "CASCADE",
      ].entries()) {
        const p = "parent_" + i,
          c = "child_" + i;
        const pr = await create(p),
          cr = await create(c, [reference(p, action)]);
        await insert(p, pr, { id: "1" });
        await insert(c, cr, { id: "2", parent_id: "1" });
        if (action === "RESTRICT" || action === "NO ACTION") {
          const before = await snapshot();
          await assert.rejects(remove(p, pr, "1"));
          assert.deepEqual(await snapshot(), before);
        } else {
          const changes = (await remove(p, pr, "1")).changes;
          assert.equal(changes.length, 2);
          assert.equal(
            changes[0].op,
            action === "SET NULL" ? "update" : "delete",
          );
          if (action === "SET NULL")
            assert.equal(changes[0].after.parent_id.text, null);
          await record(changes);
        }
        assert.ok(
          expandTargetSelection((await snapshot()).changes, [cr.targetId]).has(
            pr.targetId,
          ),
        );
      }
      for (const [i, action] of [
        "SET NULL",
        "SET DEFAULT",
        "NO ACTION",
        "RESTRICT",
      ].entries()) {
        const table = "self_action_" + i,
          ref = await create(table, [reference(table, action)]);
        if (action === "SET DEFAULT")
          await insert(table, ref, { id: "0", parent_id: null });
        await insert(table, ref, { id: "1", parent_id: null });
        await insert(table, ref, { id: "2", parent_id: "1" });
        if (action === "NO ACTION" || action === "RESTRICT") {
          const before = await snapshot();
          await assert.rejects(remove(table, ref, "1"), { code: "conflict" });
          assert.deepEqual(await snapshot(), before);
        } else {
          const changes = (await remove(table, ref, "1")).changes;
          assert.equal(
            changes.find((c) => c.op === "update").after.parent_id.text,
            action === "SET DEFAULT" ? "0" : null,
          );
          await record(changes);
        }
      }
      const dataChanges = (await snapshot()).changes,
        requestId = postId();
      const apply = () =>
        invoke(a, "data.apply", { rdb, requestId, dataChanges });
      await pg.begin(async (tx) => {
        await tx`set local role ws_sql_writer`;
        await tx`create table public.child_3 (occupied text)`;
      });
      const conflict = await invoke(a, "data.apply", {
        rdb,
        requestId: postId(),
        dataChanges,
      });
      assert.equal(conflict.state, "conflicts");
      assert.deepEqual(
        [
          ...(await pg`select to_regclass('public.self_tree') as tree, to_regclass('public.mixed_child') as mixed`),
        ],
        [{ tree: null, mixed: null }],
      );
      await pg`drop table public.child_3`;
      const applied = await apply();
      assert.equal(applied.state, "applied", JSON.stringify(applied));
      assert.equal((await apply()).history.id, applied.history.id);
      assert.equal(
        (await db.$client`select count(*)::int as n from public.self_tree`)[0]
          .n,
        0,
      );
    },
  );
});
