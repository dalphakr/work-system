import assert from "node:assert/strict";
import test from "node:test";
import { prepareOriginalRowTracking } from "@work-system/db/original-row-edits";
import { applyChangeSummary } from "@work-system/protocol/apply-change-summary";
import { foldRowChange, lifetime } from "@work-system/protocol/fold-row-change";
import { exerciseRowPreview } from "./row-preview.fixture.mjs";

// 08 DE-09, DE-14: rows an SQL UPDATE or DELETE without WHERE, or TRUNCATE,
// changed carry their statement kind, survive folding and are listed on their
// own line of the Apply changes summary.
test("DE-09 SQL statements without WHERE are marked for Apply changes", async (t) => {
  await exerciseRowPreview(
    t,
    undefined,
    async ({ a, db, invoke, rdb, branch }) => {
      const pg = db.$client;
      const uuid7 = async () => (await pg`select uuidv7()::text as id`)[0].id;
      await pg.begin(async (tx) => {
        await tx`set local role ws_sql_writer`;
        await tx`create table public.parts (id int primary key, name text)`;
        await tx`insert into public.parts values (1,'a'),(2,'b'),(3,'c')`;
        await tx`create table public.owners (id int primary key)`;
        await tx`insert into public.owners values (1),(2)`;
        await tx`create table public.pets (id int primary key,
        owner_id int references public.owners(id) on delete cascade)`;
        await tx`insert into public.pets values (1,1),(2,2)`;
      });
      for (const table of ["parts", "owners", "pets"]) {
        const [row] =
          await pg`select to_regclass(${"public." + table})::oid::int8::float8 as oid`;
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
              : change.rowKey.columns.map((c) => c.name);
          const recorded = {
            ...change,
            targetKind: "table",
            primaryKey: Object.fromEntries(pkCols.map((n) => [n, values[n]])),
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
        (
          await invoke(a, "data.execute", {
            rdb,
            branch,
            query_id: await uuid7(),
            local_changes: local,
            sql,
          })
        ).changes;
      const marks = (changes) =>
        changes
          .map((c) => [c.op, c.tableName, c.wholeTable ?? null])
          .sort((x, y) => JSON.stringify(x).localeCompare(JSON.stringify(y)));

      // A filtered statement isn't marked.
      assert.deepEqual(
        marks(
          await record(
            await run("update public.parts set name = 'x' where id = 1"),
          ),
        ),
        [["update", "parts", null]],
      );
      // UPDATE without WHERE marks every row it changed, and the earlier edit
      // of the same row folds into one marked change.
      assert.deepEqual(
        marks(await record(await run("update public.parts set name = 'z'"))),
        [
          ["update", "parts", ["update"]],
          ["update", "parts", ["update"]],
          ["update", "parts", ["update"]],
        ],
      );
      // A filtered DELETE of an updated row is counted with the other deletes.
      await record(await run("delete from public.parts where id = 3"));
      // DELETE without WHERE marks the table's rows but not the rows its
      // foreign keys delete in other tables.
      assert.deepEqual(
        marks(await record(await run("delete from public.owners"))),
        [
          ["delete", "owners", ["delete"]],
          ["delete", "owners", ["delete"]],
          ["delete", "pets", null],
          ["delete", "pets", null],
        ],
      );
      assert.deepEqual(applyChangeSummary(local).irreversible, [
        "Delete 3 rows",
        "Update all 2 rows in public.parts",
        "Delete all 2 rows in public.owners",
      ]);
      // TRUNCATE deletes every row.
      const truncated = await run("truncate public.parts");
      assert.ok(truncated.every((c) => c.op === "delete"));
      assert.deepEqual(
        [...new Set(truncated.map((c) => JSON.stringify(c.wholeTable)))],
        ['["delete"]'],
      );
    },
  );
});
