import assert from "node:assert/strict";
import test from "node:test";
import { trackOriginalTables } from "@work-system/db/original-row-edits";
import {
  deviceTargetSelectionGraph,
  expandTargetSelection,
  toggleExcludedTargetSelection,
} from "@work-system/protocol/device-data";
import { postId } from "../../local/src/post-id.ts";
import { withCreatedTableBranch } from "./created-table-branch.fixture.mjs";

test("Published table definitions remain usable for local row writes and later uploads", async (t) => {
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
      recordRequest,
      branch,
    }) => {
      const parent = "staged_parent",
        child = "people";
      const parentRef = await create(parent);
      const addRef = async (parentTable, column, action) => {
        const result = await invoke(a, "table.alter", {
          ...(await input(child)),
          includeTargetId: true,
          addColumn: { ...reference(parentTable, action), name: column },
        });
        await record(result.changes);
        return (await snapshot()).changes.find(
          (c) =>
            c.tableName === child &&
            c.op === "structure" &&
            c.after.column.name === column,
        );
      };
      const addition = await addRef(parent, "parent_id", "SET NULL");
      await assert.rejects(
        invoke(a, "table.alter", {
          ...(await input(child)),
          addColumn: {
            ...reference(parent, "CASCADE"),
            references: {
              schema: "public",
              table: parent,
              column: "missing",
              onDelete: "CASCADE",
            },
          },
        }),
        { code: "invalid_input" },
      );
      const beforeUpload = await snapshot();
      assert.deepEqual(
        [
          ...expandTargetSelection(beforeUpload.changes, [addition.targetId]),
        ].sort(),
        [parentRef.targetId, addition.targetId].sort(),
      );
      assert.deepEqual(
        toggleExcludedTargetSelection(
          [],
          deviceTargetSelectionGraph(beforeUpload.changes),
          parentRef.targetId,
          false,
        ).sort(),
        [parentRef.targetId, addition.targetId].sort(),
      );
      const { requestId: pullId } = await upload("create_pull_request", {
        title: "Published parent",
        body: "Review",
        draft: false,
      });
      assert.equal((await snapshot()).changes.length, 0);
      const verifyInput = {
        rdb,
        branch,
        memberId: b.id,
        tables: [{ ...parentRef, schema: "public", table: parent }],
      };
      assert.equal(
        (await invoke(b, "dataBranch.verifyCreatedTables", verifyInput))
          .verified,
        true,
      );
      await invoke(b, "rdb.leave", { rdbId: rdb });
      await assert.rejects(
        invoke(b, "dataBranch.verifyCreatedTables", verifyInput),
        { code: "forbidden" },
      );
      await invoke(b, "rdb.join", { rdbId: rdb });
      await assert.rejects(
        invoke(a, "dataBranch.verifyCreatedTables", verifyInput),
        { code: "forbidden" },
      );
      const ins = await invoke(a, "row.insert", {
        ...(await input(parent)),
        createdTable: parentRef,
        values: { id: "1" },
      });
      const initial = await snapshot();
      const forged = { ...parentRef, version: parentRef.version + 1 };
      await assert.rejects(
        record([{ ...ins.changes[0], createdTable: forged }]),
        { code: "conflict" },
      );
      assert.deepEqual(await snapshot(), initial);
      const request = {
        ...scope,
        requestId: postId(),
        baseHash: initial.hash,
        changes: ins.changes,
      };
      const receipt = await recordRequest(request);
      assert.deepEqual(await recordRequest(request), receipt);
      const rejected = await snapshot();
      await assert.rejects(
        insert(child, undefined, {
          id: "100",
          name: "missing reference",
          parent_id: "99",
        }),
      );
      assert.deepEqual(await snapshot(), rejected);
      await insert(child, undefined, {
        id: "100",
        name: "pending child",
        parent_id: "1",
      });
      const deleted = await remove(parent, parentRef, "1");
      assert.deepEqual(
        deleted.changes.map((c) => [c.tableName, c.op]),
        [
          [child, "update"],
          [parent, "delete"],
        ],
      );
      await record(deleted.changes);
      assert.equal((await snapshot()).changes[0].after.parent_id.text, null);
      await insert(parent, parentRef, { id: "2" });
      const key = {
        kind: "primary",
        columns: [{ name: "id", type: "int4" }],
        oldValues: [{ type: "int4", text: "2" }],
      };
      const at = {
        ...(await input(parent)),
        createdTable: parentRef,
        row_key: key,
      };
      const obs = await invoke(a, "row.beginEdit", at);
      await record(
        (
          await invoke(a, "row.update", {
            ...at,
            before: obs.before,
            insertChangeId: obs.insertChangeId,
            values: { id: "3" },
          })
        ).changes,
      );
      const saved = await snapshot();
      assert.equal(saved.changes.length, 2);
      assert.equal(
        saved.changes.find((c) => c.tableName === parent).after.id.text,
        "3",
      );
      await restart();
      assert.deepEqual(await snapshot(), saved);
      await insert(child, undefined, {
        id: "101",
        name: "retained child",
        parent_id: "3",
      });
      await upload("add_to_pull_request", {
        pullRequestId: pullId,
        expectedDataVersion: 1,
      });
      for (const who of [a, b]) {
        const diff = await invoke(who, "dataDiff.get", {
          pullRequestId: pullId,
          rdb,
          schema: "public",
          table: parent,
          includeConflicts: true,
          includeTableCreates: true,
          includeCreatedTableRefs: true,
        });
        assert.deepEqual(diff.conflicts ?? [], []);
        assert.equal(
          diff.changes.find((c) => c.op === "insert").after.id.text,
          "3",
        );
        const childDiff = await invoke(who, "dataDiff.get", {
          pullRequestId: pullId,
          rdb,
          schema: "public",
          table: child,
          includeConflicts: true,
          includeColumnAdds: true,
        });
        assert.deepEqual(childDiff.conflicts ?? [], []);
        assert.equal(
          childDiff.changes.find((c) => c.op === "structure").after.column
            .references.table,
          parent,
        );
        assert.deepEqual(
          childDiff.changes
            .filter((c) => c.op === "insert")
            .map((c) => [c.after.id.text, c.after.parent_id.text])
            .sort(),
          [
            ["100", null],
            ["101", "3"],
          ],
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
        [...(await db.$client`select id from public.staged_parent`)],
        [{ id: 3 }],
      );
      assert.equal(
        (await invoke(b, "dataHistory.list", { rdb })).items.filter(
          (h) => h.id === merged.applyId,
        ).length,
        1,
      );
      assert.deepEqual(
        [
          ...(await db.$client`select parent_id from public.people where id >= 100 order by id`),
        ],
        [{ parent_id: null }, { parent_id: 3 }],
      );
      await assert.rejects(record(ins.changes), { code: "conflict" });
      await invoke(a, "rdb.update", { rdbId: rdb, require_review: false });
      scope.branch = "original";
      const next = "apply_parent";
      const nextRef = await create(next);
      await addRef(next, "apply_parent_id", "CASCADE");
      await insert(next, nextRef, { id: "4" });
      await insert(child, undefined, {
        id: "105",
        name: "applied",
        apply_parent_id: "4",
      });
      const dataChanges = (await snapshot()).changes;
      const requestId = postId();
      const apply = () =>
        invoke(a, "data.apply", { rdb, requestId, dataChanges });
      const pg = db.$client;
      await pg.begin(async (tx) => {
        await tx`set local role ws_sql_writer`;
        await tx`alter table public.people add column apply_parent_id text`;
      });
      const conflict = await invoke(a, "data.apply", {
        rdb,
        requestId: postId(),
        dataChanges,
      });
      assert.equal(conflict.state, "conflicts");
      assert.equal(
        (await pg`select to_regclass('public.apply_parent') as t`)[0].t,
        null,
      );
      await pg`alter table public.people drop column apply_parent_id`;
      const applied = await apply();
      assert.equal(applied.state, "applied", JSON.stringify(applied));
      assert.equal((await apply()).history.id, applied.history.id);
      assert.equal(
        (await pg`select apply_parent_id from public.people where id=105`)[0]
          .apply_parent_id,
        4,
      );
    },
  );
});

test("Deleting a staged parent respects all five actions on original child rows with pending foreign keys", async (t) => {
  await withCreatedTableBranch(
    t,
    async ({
      a,
      db,
      invoke,
      input,
      create,
      reference,
      insert,
      remove,
      record,
      snapshot,
    }) => {
      const target = "existing_children";
      const pg = db.$client;
      await pg.begin(async (tx) => {
        await tx`set local role ws_sql_writer`;
        await tx`create table public.existing_children(id integer primary key, label text)`;
        await tx`insert into public.existing_children select n,'child '||n from generate_series(1,5) n`;
      });
      await trackOriginalTables(pg);
      const [{ oid }] =
        await pg`select 'public.existing_children'::regclass::oid::int as oid`;
      const parent = "pending_actions",
        parentRef = await create(parent);
      const other = "pending_other",
        otherRef = await create(other);
      await insert(parent, parentRef, { id: "0" });
      await insert(other, otherRef, { id: "0" });
      const actions = [
        "SET NULL",
        "SET DEFAULT",
        "NO ACTION",
        "RESTRICT",
        "CASCADE",
      ];
      const add = async (name, relation, action) => {
        const proposed = await invoke(a, "table.alter", {
          ...(await input(target)),
          addColumn: { ...reference(relation, action), name },
        });
        await record(proposed.changes);
      };
      await add("secondary", other, "SET DEFAULT");
      for (const [index, action] of actions.entries()) {
        const id = String(index + 1),
          name = "ref_" + index;
        await add(name, parent, action);
        await insert(parent, parentRef, { id });
        const at = {
          ...(await input(target)),
          relationOid: oid,
          row_key: {
            kind: "primary",
            columns: [{ name: "id", type: "int4" }],
            oldValues: [{ type: "int4", text: id }],
          },
        };
        const obs = await invoke(a, "row.beginEdit", at);
        await record(
          (
            await invoke(a, "row.update", {
              ...at,
              before: obs.before,
              originalRowId: obs.originalRowId,
              values: { [name]: id },
            })
          ).changes,
        );
        const before = await snapshot();
        if (action === "NO ACTION" || action === "RESTRICT") {
          await assert.rejects(remove(parent, parentRef, id), {
            code: "conflict",
          });
          assert.deepEqual(await snapshot(), before);
        } else {
          const result = await remove(parent, parentRef, id);
          const child = result.changes.find((c) => c.tableName === target);
          assert.equal(child.originalRowId, obs.originalRowId);
          assert.equal(child.op, action === "CASCADE" ? "delete" : "update");
          if (child.op === "update")
            assert.equal(
              child.after[name].text,
              action === "SET DEFAULT" ? "0" : null,
            );
          await record(result.changes);
        }
      }
      assert.equal(
        (await pg`select count(*)::int as n from public.existing_children`)[0]
          .n,
        5,
      );
    },
  );
});
