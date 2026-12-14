import assert from "node:assert/strict";
import test from "node:test";
import { prepareOriginalRowTracking } from "@work-system/db/original-row-edits";
import { channelMembers } from "@work-system/db/schema/conversations";
import {
  projectMembers,
  repositoryGrants,
} from "@work-system/db/schema/projects";
import { foldRowChange, lifetime } from "@work-system/protocol/fold-row-change";
import { exerciseRowPreview } from "./row-preview.fixture.mjs";

// 08 DE-09, DE-02, P-284: a SQL DELETE, or an UPDATE of a referenced key,
// records the rows of other tables its foreign keys change (CASCADE, SET
// NULL) in the same calculation the table view uses, refuses NO ACTION and
// RESTRICT references, and the recorded changes merge through the PR.
test("DE-09 SQL deletes and key updates follow foreign keys", async (t) => {
  await exerciseRowPreview(
    t,
    undefined,
    async ({ a, b, db, invoke, rdb, projectId, channelId, branch }) => {
      const pg = db.$client;
      const uuid7 = async () => (await pg`select uuidv7()::text as id`)[0].id;
      for (const who of [a, b]) {
        await db
          .insert(projectMembers)
          .values({ projectId, userId: who.id, role: "member" })
          .onConflictDoNothing();
        await db
          .insert(repositoryGrants)
          .values({
            projectId,
            memberId: who.id,
            state: "granted",
            login: who === a ? "author" : "reviewer",
          })
          .onConflictDoNothing();
        await db
          .insert(channelMembers)
          .values({ channelId, userId: who.id })
          .onConflictDoNothing();
      }
      const tables = ["parents", "kids_c", "kids_n", "kids_r"];
      await pg.begin(async (tx) => {
        await tx`set local role ws_sql_writer`;
        await tx`create table public.parents (id int primary key, name text)`;
        await tx`insert into public.parents values (1,'a'),(2,'b'),(3,'c'),(4,'d'),(5,'e'),(6,'f')`;
        await tx`create table public.kids_c (id int primary key,
          parent_id int references public.parents(id) on delete cascade on update cascade)`;
        await tx`insert into public.kids_c values (1,1),(2,1),(3,2)`;
        await tx`create table public.kids_n (id int primary key,
          parent_id int references public.parents(id) on delete set null)`;
        await tx`insert into public.kids_n values (1,1)`;
        await tx`create table public.kids_r (id int primary key,
          parent_id int references public.parents(id) on delete restrict)`;
        await tx`insert into public.kids_r values (1,3)`;
      });
      for (const table of tables) {
        const [row] =
          await pg`select to_regclass(${`public.${table}`})::oid::int8::float8 as oid`;
        await db.transaction((tx) =>
          prepareOriginalRowTracking(
            tx,
            { workspaceId: rdb, rdbId: rdb, memberId: a.id },
            { schema: "public", table, relationOid: row.oid },
          ),
        );
      }
      let seq = 0;
      const targets = new Map();
      const local = [];
      const record = async (changes) => {
        for (const { branch: _b, ...change } of changes) {
          const key = `${change.schemaName}.${change.tableName}`;
          const targetId = targets.get(key) ?? (await uuid7());
          targets.set(key, targetId);
          const values = change.op === "insert" ? change.after : change.before;
          const pkCols =
            change.op === "insert"
              ? (change.primaryKey ?? [])
              : change.rowKey?.kind === "primary"
                ? change.rowKey.columns.map((c) => c.name)
                : [];
          const recorded = {
            ...change,
            targetKind: "table",
            ...(pkCols.length && {
              primaryKey: Object.fromEntries(pkCols.map((n) => [n, values[n]])),
            }),
            id: await uuid7(),
            targetId,
            seq: ++seq,
            version: 1,
            recordedBy: a.id,
            recordedAgent: null,
            recordedAt: new Date().toISOString(),
          };
          const id = lifetime(recorded);
          const at = id ? local.findIndex((c) => lifetime(c) === id) : -1;
          if (at < 0) {
            local.push(recorded);
            continue;
          }
          const folded = foldRowChange(local[at], recorded);
          if (folded) local[at] = folded;
          else local.splice(at, 1);
        }
        return changes;
      };
      const run = async (sql) =>
        invoke(a, "data.execute", {
          rdb,
          branch,
          query_id: await uuid7(),
          local_changes: local,
          sql,
        });
      const summary = (changes) =>
        changes
          .map((c) => [
            c.op,
            c.tableName,
            Object.fromEntries(
              Object.entries(c.op === "delete" ? c.before : c.after).map(
                ([n, cell]) => [n, cell.text],
              ),
            ),
          ])
          .sort((x, y) => JSON.stringify(x).localeCompare(JSON.stringify(y)));

      const reusedKey = await run(
        "update public.parents set id=40 where id=6; " +
          "insert into public.parents(id,name) values (6,'new'); " +
          "update public.parents set id=41 where id=6",
      );
      assert.deepEqual(summary(reusedKey.changes), [
        ["insert", "parents", { id: "41", name: "new" }],
        ["update", "parents", { id: "40" }],
      ]);
      const checkIdentities = (changes) => {
        const move = changes.find(
          (c) => c.op === "update" && c.after.id?.text === "40",
        );
        assert.equal(move.before.id.text, "6");
        assert.equal(move.before.name.text, "f");
        assert.deepEqual(
          move.rowKey.oldValues.map((v) => v.text),
          ["6"],
        );
        assert.deepEqual(
          move.rowKey.newValues.map((v) => v.text),
          ["40"],
        );
        const insert = changes.find(
          (c) => c.op === "insert" && c.after.id.text === "41",
        );
        assert.equal(insert.before, undefined);
        assert.equal(insert.after.name.text, "new");
      };
      checkIdentities(reusedKey.changes);
      await record(reusedKey.changes);
      const truncated = await run(
        "update public.kids_r set id=9 where id=1; truncate public.kids_r; " +
          "insert into public.kids_r(id,parent_id) values (9,3)",
      );
      assert.deepEqual(summary(truncated.changes), [
        ["delete", "kids_r", { id: "1", parent_id: "3" }],
        ["insert", "kids_r", { id: "9", parent_id: "3" }],
      ]);

      // CASCADE deletes and SET NULL updates the referring rows.
      const deleted = await record(
        (await run("delete from public.parents where id = 1")).changes,
      );
      assert.deepEqual(summary(deleted), [
        ["delete", "kids_c", { id: "1", parent_id: "1" }],
        ["delete", "kids_c", { id: "2", parent_id: "1" }],
        ["delete", "parents", { id: "1", name: "a" }],
        ["update", "kids_n", { parent_id: null }],
      ]);
      // The referring rows are grouped with the row that changed them.
      const groups = new Set(deleted.flatMap((c) => c.cascadeGroups ?? []));
      assert.equal(groups.size, 1);

      // ON UPDATE CASCADE moves the referring row with the key.
      const moved = await record(
        (await run("update public.parents set id = 20 where id = 2")).changes,
      );
      assert.deepEqual(summary(moved), [
        ["update", "kids_c", { parent_id: "20" }],
        ["update", "parents", { id: "20" }],
      ]);
      const parentMove = moved.find((c) => c.tableName === "parents");
      assert.deepEqual(
        [
          parentMove.rowKey.oldValues[0].text,
          parentMove.rowKey.newValues[0].text,
        ],
        ["2", "20"],
      );

      // A key nothing refers to moves on its own, and a row moved twice in
      // one batch is one change from its first key to its last.
      const keyMoves = await record(
        (
          await run(
            "update public.parents set id = 50 where id = 4; " +
              "update public.parents set id = 60 where id = 50; " +
              "update public.parents set id = 7 where id = 5",
          )
        ).changes,
      );
      assert.deepEqual(
        keyMoves
          .map((c) => [
            c.rowKey.oldValues[0].text,
            c.rowKey.newValues[0].text,
            c.before.name.text,
          ])
          .sort(),
        [
          ["4", "60", "d"],
          ["5", "7", "e"],
        ],
      );

      // RESTRICT and NO ACTION references refuse the batch, which records
      // nothing.
      const before = local.length;
      await assert.rejects(
        run(
          "update public.parents set name = 'x' where id = 20; delete from public.parents where id = 3",
        ),
        (err) => {
          assert.equal(err.code, "conflict");
          assert.equal(err.message, "Rows in other tables refer to this row.");
          return true;
        },
      );
      assert.equal(local.length, before);

      const historyBefore = (await invoke(b, "dataHistory.list", { rdb })).items
        .length;
      const pullRequestId = await uuid7();
      await invoke(a, "thread.create", {
        id: pullRequestId,
        parentThreadId: branch,
        body: "SQL cascades",
        pull_request: {
          draft: false,
          title: "SQL cascades",
          data_changes: local,
        },
      });
      await invoke(b, "thread.create", {
        id: await uuid7(),
        parentThreadId: pullRequestId,
        body: "Approved",
        review: { data_version: 1, verdict: "approve" },
      });
      const merged = await invoke(b, "pullRequest.merge", {
        pullRequestId,
        expectedDataVersion: 1,
      });
      assert.equal(merged.state, "merged");
      const history = await invoke(b, "dataHistory.get", {
        rdb,
        id: merged.applyId,
      });
      assert.equal(history.pullRequest.id, pullRequestId);
      checkIdentities(history.changes.filter((c) => c.tableName === "parents"));
      assert.equal(
        (await invoke(b, "dataHistory.list", { rdb })).items.length,
        historyBefore + 1,
      );
      const rows = async (table) =>
        (
          await invoke(b, "table.rows", {
            rdb,
            schema: "public",
            table,
            sort: { column: "id", direction: "asc" },
          })
        ).rows.map((r) => r.values);
      assert.deepEqual(await rows("parents"), [
        { id: "3", name: "c" },
        { id: "7", name: "e" },
        { id: "20", name: "b" },
        { id: "40", name: "f" },
        { id: "41", name: "new" },
        { id: "60", name: "d" },
      ]);
      assert.deepEqual(await rows("kids_c"), [{ id: "3", parent_id: "20" }]);
      assert.deepEqual(await rows("kids_n"), [{ id: "1", parent_id: null }]);
      assert.deepEqual(await rows("kids_r"), [{ id: "1", parent_id: "3" }]);
    },
  );
});
