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

// 08 DE-09, DQ-04: DDL in the SQL editor is recorded as the structure changes
// the Structure view makes, a batch may create a schema, tables in it and
// their rows at once, and the recorded changes merge through the PR.
test("DE-09 SQL DDL records structure changes that merge", async (t) => {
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
        await tx`insert into public.items values (1,'a',1)`;
        await tx`create table public.logs (id int primary key, msg text)`;
        await tx`create index logs_msg_idx on public.logs (msg)`;
        await tx`create table public.olds (id int primary key, msg text)`;
        await tx`create index olds_msg_idx on public.olds (msg)`;
      });
      for (const table of ["items", "logs", "olds"]) {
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

      // The device records a batch at once. A schema or table the batch
      // creates is named by the server's preview of it, and the device ties
      // it to the change it records under that name (apps/local
      // device-data-changes.ts).
      let seq = 0;
      const targets = new Map();
      const local = [];
      const ref = (c) => ({
        id: c.id,
        version: c.version,
        targetId: c.targetId,
      });
      const record = async (changes) => {
        const created = new Map();
        for (const { branch: _b, ...calculated } of changes) {
          const change = { ...calculated };
          const key =
            change.targetKind === "schema"
              ? change.schemaName
              : `${change.schemaName}.${change.tableName}`;
          const schema = created.get(change.schemaName);
          if (change.after?.createdSchema && schema)
            change.after = { ...change.after, createdSchema: ref(schema) };
          if (change.createdTable && created.has(key))
            change.createdTable = ref(created.get(key));
          const targetId =
            change.targetId ??
            change.createdTable?.targetId ??
            targets.get(key) ??
            (await uuid7());
          targets.set(key, targetId);
          const row = change.op !== "structure";
          const values = change.op === "insert" ? change.after : change.before;
          const pkCols = !row
            ? []
            : change.op === "insert"
              ? (change.primaryKey ?? [])
              : change.rowKey?.kind === "primary"
                ? change.rowKey.columns.map((c) => c.name)
                : [];
          const recorded = {
            ...change,
            ...(row && { targetKind: "table" }),
            ...(row && {
              primaryKey: pkCols.length
                ? Object.fromEntries(pkCols.map((n) => [n, values[n]]))
                : undefined,
            }),
            id: await uuid7(),
            targetId,
            seq: ++seq,
            version: 1,
            recordedBy: a.id,
            recordedAgent: null,
            recordedAt: new Date().toISOString(),
          };
          if (recorded.primaryKey === undefined) delete recorded.primaryKey;
          if (change.op === "structure" && change.before === null)
            created.set(key, recorded);
          const id = row ? lifetime(recorded) : undefined;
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
      const shape = (changes) =>
        changes.map((c) =>
          [
            c.op,
            c.targetKind ?? "",
            c.tableName ? `${c.schemaName}.${c.tableName}` : c.schemaName,
          ].join(" "),
        );

      // A batch creates a schema, two tables that reference each other and
      // rows in both.
      const created = await record(
        (
          await run(
            "create schema s1; " +
              "create table s1.parents (id int primary key, name text); " +
              "create table s1.children (id int primary key, parent_id int references s1.parents(id)); " +
              "insert into s1.parents values (1, 'p'); " +
              "insert into s1.children values (1, 1)",
          )
        ).changes,
      );
      assert.deepEqual(shape(created), [
        "structure schema s1",
        "structure table s1.parents",
        "structure table s1.children",
        "insert  s1.parents",
        "insert  s1.children",
      ]);
      const parents = local.find(
        (c) => c.op === "structure" && c.tableName === "parents",
      );
      // A later batch adds rows to the table an earlier batch created.
      const later = await record(
        (await run("insert into s1.parents (id, name) values (2, 'q')"))
          .changes,
      );
      assert.deepEqual(later[0].createdTable, ref(parents));

      // Dropping a previously recorded schema selects exactly the versions of
      // its definitions and rows, while previewing leaves the device untouched.
      const droppedDraft = await run("drop schema s1 cascade");
      assert.deepEqual(droppedDraft.changes, []);
      assert.deepEqual(
        droppedDraft.discards,
        local
          .filter((c) => c.schemaName === "s1")
          .map(({ id, version }) => ({ id, version })),
      );

      const altered = await record(
        (
          await run(
            "alter table public.items add column note text; " +
              "alter table public.items alter column qty set default 5; " +
              "alter table public.items rename column name to title; " +
              "comment on table public.items is 'Stock items'; " +
              "create index items_title_idx on public.items (title); " +
              "drop index public.logs_msg_idx",
          )
        ).changes,
      );
      assert.equal(altered.length, 6);
      assert.ok(altered.every((c) => c.op === "structure"));
      // A NULL setting the column already has changes nothing, and the
      // narrowing type change keeps the values the table holds.
      const narrowed = await record(
        (
          await run(
            "alter table public.items alter column title drop not null; " +
              "alter table public.items alter column note type varchar(10)",
          )
        ).changes,
      );
      assert.deepEqual(shape(narrowed), ["structure table public.items"]);
      // An indexed table is dropped with its whole definition kept.
      const dropped = await record(
        (await run("drop table public.olds")).changes,
      );
      assert.deepEqual(shape(dropped), ["structure table public.olds"]);
      assert.equal(dropped[0].after, null);

      const refused = async (sql, code, message) =>
        assert.rejects(run(sql), (err) => {
          assert.equal(err.code, code, `${sql}: ${err.code} ${err.message}`);
          if (message) assert.equal(err.message, message);
          return true;
        });
      const edited = await run(
        "create table public.n (id int primary key); " +
          "insert into public.n values (4); " +
          "alter table public.n add column x text default 'kept'; " +
          "alter table public.n rename to next_n; " +
          "create index next_x on public.next_n (x); " +
          "comment on column public.next_n.x is 'note'",
      );
      assert.equal(edited.changes.length, 2);
      assert.equal(edited.changes[0].tableName, "next_n");
      assert.deepEqual(edited.changes[0].after.indexes, [
        { name: "next_x", columns: ["x"] },
      ]);
      assert.equal(edited.changes[0].after.columns[1].description, "note");
      assert.equal(edited.changes[1].after.x.text, "kept");
      const copied = await run(
        "create table public.copy_test (id integer primary key); " +
          "insert into public.copy_test values (1 + 1); " +
          "insert into public.copy_test select id + 1 from public.copy_test; " +
          "select id from public.copy_test order by id",
      );
      assert.deepEqual(copied.rows, [["2"], ["3"]]);
      assert.equal(copied.changes.length, 3);
      assert.deepEqual(
        (await run("create schema s2; drop schema s2")).changes,
        [],
      );
      await refused("alter schema public rename to pub2", "invalid_input");
      // A failing statement records nothing from the batch (DQ-04).
      const before = local.length;
      await assert.rejects(
        run(
          "create table public.z (id int primary key); insert into public.missing values (1)",
        ),
      );
      assert.equal(local.length, before);

      const historyBefore = (await invoke(b, "dataHistory.list", { rdb })).items
        .length;
      const pullRequestId = await uuid7();
      await invoke(a, "thread.create", {
        id: pullRequestId,
        parentThreadId: branch,
        body: "SQL DDL",
        pull_request: {
          draft: false,
          title: "SQL DDL",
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
      const rows = async (schema, table) =>
        (
          await invoke(b, "table.rows", {
            rdb,
            schema,
            table,
            sort: { column: "id", direction: "asc" },
          })
        ).rows.map((r) => r.values);
      assert.deepEqual(await rows("s1", "parents"), [
        { id: "1", name: "p" },
        { id: "2", name: "q" },
      ]);
      assert.deepEqual(await rows("s1", "children"), [
        { id: "1", parent_id: "1" },
      ]);
      const items = await invoke(b, "table.describe", {
        rdb,
        schema: "public",
        table: "items",
      });
      assert.equal(items.description, "Stock items");
      assert.deepEqual(
        items.columns.map((c) => [c.name, c.type, c.default_value]),
        [
          ["id", "integer", null],
          ["title", "text", null],
          ["qty", "integer", "5"],
          ["note", "character varying(10)", null],
        ],
      );
      assert.deepEqual(
        items.indexes.map((i) => i.name),
        ["items_pkey", "items_title_idx"],
      );
      const [gone] = await pg`
        select to_regclass('public.olds') as olds,
               to_regclass('public.logs_msg_idx') as idx`;
      assert.deepEqual(gone, { olds: null, idx: null });
    },
  );
});
