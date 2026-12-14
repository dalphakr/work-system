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

// 08 DE-09, DV-08: SQL INSERT, DELETE and TRUNCATE in the SQL editor are
// recorded as row changes on the Issue branch, reach the original through
// the PR merge, and SQL whose effect the calculation can't record is refused.
test("DE-09 SQL INSERT, DELETE and TRUNCATE record row changes that merge", async (t) => {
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
      await pg.begin(async (tx) => {
        await tx`set local role ws_sql_writer`;
        await tx`create table public.items (id int primary key, name text, qty int not null default 0)`;
        await tx`insert into public.items values (1,'a',1),(2,'b',2)`;
        await tx`create table public.logs (id int primary key, msg text)`;
        await tx`insert into public.logs values (1,'x'),(2,'y')`;
        await tx`create table public.parents (id int primary key)`;
        await tx`insert into public.parents values (1),(2)`;
        await tx`create table public.kids (id int primary key, parent_id int references public.parents(id))`;
        await tx`insert into public.kids values (1,1)`;
      });
      for (const table of ["items", "logs", "parents", "kids"]) {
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
          // The device folds an edit into the earlier change of the same row
          // lifetime (DV-04), so an inserted row stays one insert.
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
        changes.map((c) => [
          c.op,
          c.tableName,
          Object.fromEntries(
            Object.entries(c.op === "delete" ? c.before : c.after).map(
              ([n, cell]) => [n, cell.text],
            ),
          ),
        ]);

      const inserted = await record(
        (
          await run(
            "insert into public.items (id, name) values (3,'c'),(4,'d')",
          )
        ).changes,
      );
      assert.deepEqual(summary(inserted), [
        ["insert", "items", { id: "3", name: "c", qty: "0" }],
        ["insert", "items", { id: "4", name: "d", qty: "0" }],
      ]);
      assert.deepEqual(inserted[0].primaryKey, ["id"]);

      const deleted = await record(
        (await run("delete from public.items where id = 1")).changes,
      );
      assert.deepEqual(summary(deleted), [
        ["delete", "items", { id: "1", name: "a", qty: "1" }],
      ]);
      assert.ok(deleted[0].originalRowId);

      // The row this branch inserted is edited through its insert.
      const edited = await record(
        (await run("update public.items set name = 'dd' where id = 4")).changes,
      );
      assert.deepEqual(summary(edited), [["update", "items", { name: "dd" }]]);
      assert.ok(edited[0].insertChangeId);

      const truncated = await record(
        (await run("truncate public.logs")).changes,
      );
      assert.deepEqual(summary(truncated), [
        ["delete", "logs", { id: "1", msg: "x" }],
        ["delete", "logs", { id: "2", msg: "y" }],
      ]);

      // A literal foreign key value is checked against the reader's rows.
      const kid = await record(
        (await run("insert into public.kids (id, parent_id) values (2, 2)"))
          .changes,
      );
      assert.deepEqual(summary(kid), [
        ["insert", "kids", { id: "2", parent_id: "2" }],
      ]);

      const refused = async (sql, code) =>
        assert.rejects(run(sql), (err) => {
          assert.equal(err.code, code, `${sql}: ${err.code} ${err.message}`);
          return true;
        });
      // A NO ACTION reference refuses a SQL delete (P-284).
      await refused("delete from public.parents where id = 1", "conflict");
      await refused(
        "insert into public.kids (id, parent_id) select 3, max(id) from public.parents",
        "invalid_input",
      );
      await refused(
        "insert into public.items (id, name) values (9,'x') on conflict do nothing",
        "invalid_input",
      );
      await refused("truncate public.items restart identity", "invalid_input");
      await refused("truncate public.parents cascade", "invalid_input");

      const historyBefore = (await invoke(b, "dataHistory.list", { rdb })).items
        .length;
      const pullRequestId = await uuid7();
      await invoke(a, "thread.create", {
        id: pullRequestId,
        parentThreadId: branch,
        body: "SQL row writes",
        pull_request: {
          draft: false,
          title: "SQL row writes",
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
      assert.deepEqual(await rows("items"), [
        { id: "2", name: "b", qty: "2" },
        { id: "3", name: "c", qty: "0" },
        { id: "4", name: "dd", qty: "0" },
      ]);
      assert.deepEqual(await rows("logs"), []);
      assert.deepEqual(await rows("kids"), [
        { id: "1", parent_id: "1" },
        { id: "2", parent_id: "2" },
      ]);
    },
  );
});
