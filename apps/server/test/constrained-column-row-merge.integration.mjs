import assert from "node:assert/strict";
import test from "node:test";
import { prepareOriginalRowTracking } from "@work-system/db/original-row-edits";
import { channelMembers, threads } from "@work-system/db/schema/conversations";
import {
  projectIssues,
  projectMembers,
  repositoryGrants,
} from "@work-system/db/schema/projects";
import { exerciseRowPreview } from "./row-preview.fixture.mjs";

// #2061 (08 DE-05, DE-07, DE-14, DV-04, DV-08, DV-21, DR-13, DR-15):
// Constrained column additions followed by edits to existing rows must agree
// across preview, PR conflict detection, and transactional merge without
// turning real concurrent conflicts, row replacements, or constraint
// violations into false successes.
test("#2061 constrained column adds with existing-row edits agree across preview, Diff, merge, and rollback", async (t) => {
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
      const track = async (schema, table) => {
        const [row] =
          await pg`select to_regclass(${`${schema}.${table}`})::oid::int8::float8 as oid`;
        await db.transaction((tx) =>
          prepareOriginalRowTracking(
            tx,
            { workspaceId: rdb, rdbId: rdb, memberId: a.id },
            { schema, table, relationOid: row.oid },
          ),
        );
        return row.oid;
      };
      const makeRecorder = (who) => {
        let seq = 0;
        const targets = new Map();
        return async (changes) => {
          const out = [];
          for (const { branch: _b, ...change } of changes) {
            const key = `${change.rdbId}:${change.schemaName}:${change.tableName ?? ""}`;
            const targetId =
              change.targetId ?? targets.get(key) ?? (await uuid7());
            targets.set(key, targetId);
            const rowValues =
              change.op === "insert"
                ? change.after
                : change.op === "update" || change.op === "delete"
                  ? change.before
                  : undefined;
            const pkCols =
              change.op === "insert"
                ? (change.primaryKey ?? [])
                : change.rowKey?.kind === "primary"
                  ? change.rowKey.columns.map((c) => c.name)
                  : [];
            const primaryKey =
              rowValues && pkCols.length
                ? Object.fromEntries(pkCols.map((n) => [n, rowValues[n]]))
                : undefined;
            out.push({
              ...change,
              targetKind: change.targetKind ?? "table",
              ...(primaryKey && { primaryKey }),
              id: await uuid7(),
              targetId,
              seq: ++seq,
              version: 1,
              recordedBy: who.id,
              recordedAgent: null,
              recordedAt: new Date().toISOString(),
            });
          }
          return out;
        };
      };
      const columnsOf = async (table) =>
        Array.from(
          await pg`select column_name from information_schema.columns where table_schema='public' and table_name=${table} order by ordinal_position`,
          (r) => r.column_name,
        );
      const historyCount = async () =>
        (await invoke(b, "dataHistory.list", { rdb })).items.length;
      const approve = async (pullRequestId, version = 1, who = b) =>
        invoke(who, "thread.create", {
          id: await uuid7(),
          parentThreadId: pullRequestId,
          body: "Approved",
          review: { data_version: version, verdict: "approve" },
        });
      let issueNum = 10;
      const newIssue = async (title) => {
        const id = await uuid7();
        await db.insert(threads).values({
          id,
          isPrivate: false,
          rootId: id,
          path: [],
          authorId: a.id,
          channelId,
          body: title,
        });
        await db.insert(projectIssues).values({
          threadId: id,
          projectId,
          number: ++issueNum,
          title,
        });
        return id;
      };
      const createPr = async (who, issueId, title, dataChanges) => {
        const id = await uuid7();
        await invoke(who, "thread.create", {
          id,
          parentThreadId: issueId,
          body: title,
          pull_request: {
            draft: false,
            title,
            data_changes: dataChanges,
          },
        });
        return id;
      };
      const checkPr = async (who, pullRequestId, table) => {
        const summary = await invoke(who, "pullRequest.getDataChanges", {
          pullRequestId,
          includeReviewState: true,
          includeConflicts: true,
        });
        const diff = await invoke(who, "dataDiff.get", {
          pullRequestId,
          rdb,
          schema: "public",
          table,
          includeConflicts: true,
          includeColumnAdds: true,
        });
        return {
          mergeBlockReason: summary.reviewState?.mergeBlockReason ?? null,
          conflictCount:
            summary.databases[0]?.targets.reduce(
              (sum, target) => sum + (target.conflictCount ?? 0),
              0,
            ) ?? 0,
          conflicts: diff.conflicts ?? [],
        };
      };

      await pg.begin(async (tx) => {
        await tx`set local role ws_sql_writer`;
        await tx`create table public.customers (id int primary key, name text)`;
        await tx`insert into public.customers values (7,'Ada'),(8,'Grace')`;
      });

      // 1. Combined #2061 PR: INSERT + NOT NULL DEFAULT + UPDATE + UNIQUE + UPDATE
      //    + User FK + UPDATE + Product FK + UPDATE + nullable add.
      await pg.begin(async (tx) => {
        await tx`set local role ws_sql_writer`;
        await tx`create table public.orders_combined (id int primary key, label text)`;
        await tx`insert into public.orders_combined values (1,'one'),(2,'two')`;
      });
      await track("public", "orders_combined");
      {
        const issueId = branch;
        const record = makeRecorder(a);
        const local = [];
        const at = {
          rdb,
          branch: issueId,
          schema: "public",
          table: "orders_combined",
        };
        local.push(
          ...(await record(
            (
              await invoke(a, "row.insert", {
                ...at,
                local_changes: local,
                values: { id: "3", label: "three" },
              })
            ).changes,
          )),
        );
        local.push(
          ...(await record(
            (
              await invoke(a, "table.alter", {
                ...at,
                local_changes: local,
                addColumn: {
                  name: "status",
                  type: "text",
                  nullable: false,
                  defaultValue: "'new'",
                },
              })
            ).changes,
          )),
        );
        local.push(
          ...(await record(
            (
              await invoke(a, "data.execute", {
                rdb,
                branch,
                query_id: await uuid7(),
                local_changes: local,
                sql: "update public.orders_combined set status='paid' where id=1",
              })
            ).changes,
          )),
        );
        local.push(
          ...(await record(
            (
              await invoke(a, "table.alter", {
                ...at,
                local_changes: local,
                addColumn: { name: "code", type: "text", unique: true },
              })
            ).changes,
          )),
        );
        local.push(
          ...(await record(
            (
              await invoke(a, "data.execute", {
                rdb,
                branch,
                query_id: await uuid7(),
                local_changes: local,
                sql: "update public.orders_combined set code='B' where id=2",
              })
            ).changes,
          )),
        );
        local.push(
          ...(await record(
            (
              await invoke(a, "table.alter", {
                ...at,
                local_changes: local,
                addColumn: {
                  name: "customer_id",
                  type: "integer",
                  references: {
                    schema: "public",
                    table: "customers",
                    column: "id",
                    onDelete: "SET NULL",
                  },
                },
              })
            ).changes,
          )),
        );
        // Invalid user FK literal must fail at SQL preview time (23503).
        await assert.rejects(
          async () =>
            invoke(a, "data.execute", {
              rdb,
              branch,
              query_id: await uuid7(),
              local_changes: local,
              sql: "update public.orders_combined set customer_id=999 where id=1",
            }),
          (err) =>
            err.code === "sql_error" && err.details?.sqlstate === "23503",
        );
        local.push(
          ...(await record(
            (
              await invoke(a, "data.execute", {
                rdb,
                branch,
                query_id: await uuid7(),
                local_changes: local,
                sql: "update public.orders_combined set customer_id=7 where id=1",
              })
            ).changes,
          )),
        );
        local.push(
          ...(await record(
            (
              await invoke(a, "table.alter", {
                ...at,
                local_changes: local,
                addColumn: {
                  name: "owner_id",
                  type: "text",
                  references: {
                    schema: "work_system",
                    table: "members",
                    column: "id",
                    onDelete: "SET NULL",
                  },
                },
              })
            ).changes,
          )),
        );
        // Nonexistent product FK must fail at SQL preview time (23503).
        await assert.rejects(
          async () =>
            invoke(a, "data.execute", {
              rdb,
              branch,
              query_id: await uuid7(),
              local_changes: local,
              sql: "update public.orders_combined set owner_id='missing-member' where id=2",
            }),
          (err) =>
            err.code === "sql_error" && err.details?.sqlstate === "23503",
        );
        local.push(
          ...(await record(
            (
              await invoke(a, "data.execute", {
                rdb,
                branch,
                query_id: await uuid7(),
                local_changes: local,
                sql: `update public.orders_combined set owner_id='${a.id}' where id=2`,
              })
            ).changes,
          )),
        );
        local.push(
          ...(await record(
            (
              await invoke(a, "table.alter", {
                ...at,
                local_changes: local,
                addColumn: {
                  name: "tier",
                  type: "text",
                  nullable: true,
                  defaultValue: "'std'",
                },
              })
            ).changes,
          )),
        );
        const beforeHistory = await historyCount();
        const prId = await createPr(a, issueId, "combined #2061", local);
        await approve(prId, 1);
        const checked = await checkPr(b, prId, "orders_combined");
        assert.equal(checked.mergeBlockReason, null);
        assert.equal(checked.conflictCount, 0);
        assert.deepEqual(checked.conflicts, []);
        const merged = await invoke(b, "pullRequest.merge", {
          pullRequestId: prId,
          expectedDataVersion: 1,
        });
        assert.equal(merged.state, "merged");
        assert.equal(await historyCount(), beforeHistory + 1);
        assert.deepEqual(await columnsOf("orders_combined"), [
          "id",
          "label",
          "status",
          "code",
          "customer_id",
          "owner_id",
          "tier",
        ]);
        const rows = (
          await invoke(b, "table.rows", {
            rdb,
            schema: "public",
            table: "orders_combined",
            sort: { column: "id", direction: "asc" },
          })
        ).rows.map((r) => r.values);
        assert.deepEqual(rows, [
          {
            id: "1",
            label: "one",
            status: "paid",
            code: null,
            customer_id: "7",
            owner_id: null,
            tier: "std",
          },
          {
            id: "2",
            label: "two",
            status: "new",
            code: "B",
            customer_id: null,
            owner_id: a.id,
            tier: "std",
          },
          {
            id: "3",
            label: "three",
            status: "new",
            code: null,
            customer_id: null,
            owner_id: null,
            tier: "std",
          },
        ]);
      }

      // 2. UI path after constrained column add: editStamp -> row.beginEdit -> row.update -> row.delete -> merge
      await pg.begin(async (tx) => {
        await tx`set local role ws_sql_writer`;
        await tx`create table public.orders_ui (id int primary key, label text)`;
        await tx`insert into public.orders_ui values (1,'one'),(2,'two')`;
      });
      const uiOid = await track("public", "orders_ui");
      {
        const issueId = await newIssue("UI edits after constrained add");
        const record = makeRecorder(a);
        const local = [];
        const at = {
          rdb,
          branch: issueId,
          schema: "public",
          table: "orders_ui",
        };
        local.push(
          ...(await record(
            (
              await invoke(a, "table.alter", {
                ...at,
                local_changes: local,
                addColumn: {
                  name: "status",
                  type: "text",
                  nullable: false,
                  defaultValue: "'new'",
                },
              })
            ).changes,
          )),
        );
        const page = await invoke(a, "table.rows", {
          ...at,
          local_changes: local,
          includeEditSource: true,
          sort: { column: "id", direction: "asc" },
        });
        assert.equal(page.relationOid, uiOid);
        assert.ok(page.rows[0].editStamp);
        assert.equal(page.rows[0].values.status, "new");

        // row.beginEdit validates editStamp and includes added column in before
        const edit1 = await invoke(a, "row.beginEdit", {
          ...at,
          relationOid: uiOid,
          local_changes: local,
          row_key: page.rows[0].rowKey,
          editStamp: page.rows[0].editStamp,
        });
        assert.deepEqual(edit1.before.status, { type: "text", text: "new" });
        const upd1 = await invoke(a, "row.update", {
          ...at,
          relationOid: uiOid,
          local_changes: local,
          row_key: page.rows[0].rowKey,
          originalRowId: edit1.originalRowId,
          before: edit1.before,
          values: { status: "shipped" },
        });
        local.push(...(await record(upd1.changes)));

        // row.delete after constrained column add
        const edit2 = await invoke(a, "row.beginEdit", {
          ...at,
          relationOid: uiOid,
          local_changes: local,
          row_key: page.rows[1].rowKey,
        });
        const del2 = await invoke(a, "row.delete", {
          ...at,
          relationOid: uiOid,
          local_changes: local,
          row_key: page.rows[1].rowKey,
          originalRowId: edit2.originalRowId,
          before: edit2.before,
        });
        local.push(...(await record(del2.changes)));

        // row.insert after constrained column add
        const ins3 = await invoke(a, "row.insert", {
          ...at,
          local_changes: local,
          values: { id: "3", label: "three", status: "queued" },
        });
        local.push(...(await record(ins3.changes)));

        // Concurrent non-conflicting edit on original (label column on id=1)
        // must be preserved (DR-13) while status='shipped' applies cleanly.
        await pg.begin(async (tx) => {
          await tx`set local role ws_sql_writer`;
          await tx`update public.orders_ui set label='concurrent-label' where id=1`;
        });

        const prId = await createPr(
          a,
          issueId,
          "ui edits after constrained add",
          local,
        );
        await approve(prId, 1);
        const checked = await checkPr(b, prId, "orders_ui");
        assert.equal(checked.mergeBlockReason, null);
        assert.equal(checked.conflictCount, 0);
        const merged = await invoke(b, "pullRequest.merge", {
          pullRequestId: prId,
          expectedDataVersion: 1,
        });
        assert.equal(merged.state, "merged");
        const rows = (
          await invoke(b, "table.rows", {
            rdb,
            schema: "public",
            table: "orders_ui",
            sort: { column: "id", direction: "asc" },
          })
        ).rows.map((r) => r.values);
        assert.deepEqual(rows, [
          { id: "1", label: "concurrent-label", status: "shipped" },
          { id: "3", label: "three", status: "queued" },
        ]);
      }

      // 3. Real concurrent conflict (same column changed) -> conflict & atomic rollback
      await pg.begin(async (tx) => {
        await tx`set local role ws_sql_writer`;
        await tx`create table public.orders_conflict (id int primary key, label text)`;
        await tx`insert into public.orders_conflict values (1,'one'),(2,'two')`;
      });
      await track("public", "orders_conflict");
      {
        const issueId = await newIssue("Real concurrent conflict");
        const record = makeRecorder(a);
        const local = [];
        const at = {
          rdb,
          branch: issueId,
          schema: "public",
          table: "orders_conflict",
        };
        local.push(
          ...(await record(
            (
              await invoke(a, "table.alter", {
                ...at,
                local_changes: local,
                addColumn: {
                  name: "status",
                  type: "text",
                  nullable: false,
                  defaultValue: "'new'",
                },
              })
            ).changes,
          )),
        );
        local.push(
          ...(await record(
            (
              await invoke(a, "data.execute", {
                rdb,
                branch: issueId,
                query_id: await uuid7(),
                local_changes: local,
                sql: "update public.orders_conflict set label='mine', status='paid' where id=1",
              })
            ).changes,
          )),
        );
        const prId = await createPr(a, issueId, "real conflict", local);
        await approve(prId, 1);
        await pg.begin(async (tx) => {
          await tx`set local role ws_sql_writer`;
          await tx`update public.orders_conflict set label='other' where id=1`;
        });
        const beforeHistory = await historyCount();
        const checked = await checkPr(b, prId, "orders_conflict");
        assert.equal(checked.mergeBlockReason, "conflicts");
        assert.equal(checked.conflictCount, 1);
        assert.equal(checked.conflicts[0]?.kind, "update_update");
        await assert.rejects(
          () =>
            invoke(b, "pullRequest.merge", {
              pullRequestId: prId,
              expectedDataVersion: 1,
            }),
          (err) => err.code === "not_mergeable",
        );
        assert.equal(await historyCount(), beforeHistory);
        assert.deepEqual(await columnsOf("orders_conflict"), ["id", "label"]);
      }

      // 4. Delete + re-insert with exact same key & values -> identity_unverified & atomic rollback
      await pg.begin(async (tx) => {
        await tx`set local role ws_sql_writer`;
        await tx`create table public.orders_reinsert (id int primary key, label text)`;
        await tx`insert into public.orders_reinsert values (1,'one'),(2,'two')`;
      });
      await track("public", "orders_reinsert");
      {
        const issueId = await newIssue("Delete and reinsert same key/values");
        const record = makeRecorder(a);
        const local = [];
        const at = {
          rdb,
          branch: issueId,
          schema: "public",
          table: "orders_reinsert",
        };
        local.push(
          ...(await record(
            (
              await invoke(a, "table.alter", {
                ...at,
                local_changes: local,
                addColumn: {
                  name: "status",
                  type: "text",
                  nullable: false,
                  defaultValue: "'new'",
                },
              })
            ).changes,
          )),
        );
        local.push(
          ...(await record(
            (
              await invoke(a, "data.execute", {
                rdb,
                branch: issueId,
                query_id: await uuid7(),
                local_changes: local,
                sql: "update public.orders_reinsert set status='paid' where id=1",
              })
            ).changes,
          )),
        );
        const prId = await createPr(a, issueId, "reinsert conflict", local);
        await approve(prId, 1);
        await pg.begin(async (tx) => {
          await tx`set local role ws_sql_writer`;
          await tx`delete from public.orders_reinsert where id=1`;
          await tx`insert into public.orders_reinsert values (1,'one')`;
        });
        const beforeHistory = await historyCount();
        const checked = await checkPr(b, prId, "orders_reinsert");
        assert.equal(checked.mergeBlockReason, "conflicts");
        assert.equal(checked.conflictCount, 1);
        assert.equal(checked.conflicts[0]?.kind, "identity_unverified");
        await assert.rejects(
          () =>
            invoke(b, "pullRequest.merge", {
              pullRequestId: prId,
              expectedDataVersion: 1,
            }),
          (err) => err.code === "not_mergeable",
        );
        assert.equal(await historyCount(), beforeHistory);
        assert.deepEqual(await columnsOf("orders_reinsert"), ["id", "label"]);
      }

      // 5. User FK parent deleted before merge -> constraint conflict & atomic rollback
      await pg.begin(async (tx) => {
        await tx`set local role ws_sql_writer`;
        await tx`create table public.orders_fk_fail (id int primary key)`;
        await tx`insert into public.orders_fk_fail values (1),(2)`;
      });
      await track("public", "orders_fk_fail");
      {
        const issueId = await newIssue("Deleted user FK parent");
        const record = makeRecorder(a);
        const local = [];
        const at = {
          rdb,
          branch: issueId,
          schema: "public",
          table: "orders_fk_fail",
        };
        local.push(
          ...(await record(
            (
              await invoke(a, "table.alter", {
                ...at,
                local_changes: local,
                addColumn: {
                  name: "customer_id",
                  type: "integer",
                  references: {
                    schema: "public",
                    table: "customers",
                    column: "id",
                    onDelete: "SET NULL",
                  },
                },
              })
            ).changes,
          )),
        );
        local.push(
          ...(await record(
            (
              await invoke(a, "data.execute", {
                rdb,
                branch: issueId,
                query_id: await uuid7(),
                local_changes: local,
                sql: "update public.orders_fk_fail set customer_id=8 where id=1",
              })
            ).changes,
          )),
        );
        const prId = await createPr(a, issueId, "deleted fk parent", local);
        await approve(prId, 1);
        await pg.begin(async (tx) => {
          await tx`set local role ws_sql_writer`;
          await tx`delete from public.customers where id=8`;
        });
        const beforeHistory = await historyCount();
        const checked = await checkPr(b, prId, "orders_fk_fail");
        assert.equal(checked.mergeBlockReason, "conflicts");
        assert.equal(checked.conflictCount, 1);
        assert.equal(checked.conflicts[0]?.kind, "constraint");
        await assert.rejects(
          () =>
            invoke(b, "pullRequest.merge", {
              pullRequestId: prId,
              expectedDataVersion: 1,
            }),
          (err) => err.code === "not_mergeable",
        );
        assert.equal(await historyCount(), beforeHistory);
        assert.deepEqual(await columnsOf("orders_fk_fail"), ["id"]);
      }

      // 6. Product FK referencing a private thread invisible to reviewer B ->
      //    constraint conflict on B's Diff & atomic rollback on B's merge
      const privateThreadId = await uuid7();
      await invoke(a, "thread.create", {
        id: privateThreadId,
        channelId,
        body: "Secret note visible only to A",
        visibility: "private",
      });
      await pg.begin(async (tx) => {
        await tx`set local role ws_sql_writer`;
        await tx`create table public.orders_priv_fk (id int primary key)`;
        await tx`insert into public.orders_priv_fk values (1)`;
      });
      await track("public", "orders_priv_fk");
      {
        const issueId = await newIssue("Hidden product FK parent");
        const record = makeRecorder(a);
        const local = [];
        const at = {
          rdb,
          branch: issueId,
          schema: "public",
          table: "orders_priv_fk",
        };
        local.push(
          ...(await record(
            (
              await invoke(a, "table.alter", {
                ...at,
                local_changes: local,
                addColumn: {
                  name: "thread_id",
                  type: "text",
                  references: {
                    schema: "work_system",
                    table: "threads",
                    column: "id",
                    onDelete: "SET NULL",
                  },
                },
              })
            ).changes,
          )),
        );
        // B cannot write A's private thread ID at SQL preview time (23503).
        const recB = makeRecorder(b);
        const localB = await recB(
          (
            await invoke(b, "table.alter", {
              ...at,
              local_changes: [],
              addColumn: {
                name: "thread_id",
                type: "text",
                references: {
                  schema: "work_system",
                  table: "threads",
                  column: "id",
                  onDelete: "SET NULL",
                },
              },
            })
          ).changes,
        );
        await assert.rejects(
          async () =>
            invoke(b, "data.execute", {
              rdb,
              branch: issueId,
              query_id: await uuid7(),
              local_changes: localB,
              sql: `update public.orders_priv_fk set thread_id='${privateThreadId}' where id=1`,
            }),
          (err) =>
            err.code === "sql_error" && err.details?.sqlstate === "23503",
        );
        local.push(
          ...(await record(
            (
              await invoke(a, "data.execute", {
                rdb,
                branch: issueId,
                query_id: await uuid7(),
                local_changes: local,
                sql: `update public.orders_priv_fk set thread_id='${privateThreadId}' where id=1`,
              })
            ).changes,
          )),
        );
        const prId = await createPr(a, issueId, "private product fk", local);
        await approve(prId, 1);
        const beforeHistory = await historyCount();
        const checkedB = await checkPr(b, prId, "orders_priv_fk");
        assert.equal(checkedB.mergeBlockReason, "conflicts");
        assert.equal(checkedB.conflictCount, 1);
        assert.equal(checkedB.conflicts[0]?.kind, "constraint");
        await assert.rejects(
          () =>
            invoke(b, "pullRequest.merge", {
              pullRequestId: prId,
              expectedDataVersion: 1,
            }),
          (err) => err.code === "not_mergeable",
        );
        assert.equal(await historyCount(), beforeHistory);
        assert.deepEqual(await columnsOf("orders_priv_fk"), ["id"]);
      }

      // 7. Cross-member PR folding across constrained column add + UNIQUE collision rollback
      await pg.begin(async (tx) => {
        await tx`set local role ws_sql_writer`;
        await tx`create table public.orders_unique_fail (id int primary key, label text)`;
        await tx`insert into public.orders_unique_fail values (1,'one'),(2,'two')`;
      });
      await track("public", "orders_unique_fail");
      {
        const issueId = await newIssue("Cross-member fold + UNIQUE violation");
        const recA = makeRecorder(a);
        const recB = makeRecorder(b);
        const at = {
          rdb,
          branch: issueId,
          schema: "public",
          table: "orders_unique_fail",
        };
        const aChanges = [];
        aChanges.push(
          ...(await recA(
            (
              await invoke(a, "data.execute", {
                rdb,
                branch: issueId,
                query_id: await uuid7(),
                local_changes: aChanges,
                sql: "update public.orders_unique_fail set label='one-a' where id=1",
              })
            ).changes,
          )),
        );
        aChanges.push(
          ...(await recA(
            (
              await invoke(a, "table.alter", {
                ...at,
                local_changes: aChanges,
                addColumn: { name: "code", type: "text", unique: true },
              })
            ).changes,
          )),
        );
        const prId = await createPr(a, issueId, "unique + fold", aChanges);

        // B updates row 1 (folds onto A's earlier update of row 1, must move after ADD COLUMN code!)
        // and updates row 2 to the SAME code='DUP' -> UNIQUE violation!
        const bEdit1 = await recB(
          (
            await invoke(b, "data.execute", {
              rdb,
              branch: issueId,
              query_id: await uuid7(),
              local_changes: [],
              sql: "update public.orders_unique_fail set code='DUP' where id=1",
            })
          ).changes,
        );
        await invoke(b, "pullRequest.addDataChanges", {
          requestId: await uuid7(),
          pullRequestId: prId,
          dataChanges: bEdit1,
        });
        await approve(prId, 2, b);
        const okChecked = await checkPr(b, prId, "orders_unique_fail");
        assert.equal(okChecked.mergeBlockReason, null);
        assert.equal(okChecked.conflictCount, 0);

        // Now B adds a colliding update for id=2 with the SAME unique value 'DUP'
        // (calculated against stale empty local state by forcing another PR add of row 2)
        const bEdit2 = await recB(
          (
            await invoke(b, "data.execute", {
              rdb,
              branch: issueId,
              query_id: await uuid7(),
              local_changes: [],
              sql: "update public.orders_unique_fail set code='OK2' where id=2",
            })
          ).changes,
        );
        // Mutate to colliding value to verify server-side PR check + merge reject UNIQUE violation
        bEdit2[0].after.code = { type: "text", text: "DUP" };
        await invoke(b, "pullRequest.addDataChanges", {
          requestId: await uuid7(),
          pullRequestId: prId,
          dataChanges: bEdit2,
        });
        await approve(prId, 3, b);
        const beforeHistory = await historyCount();
        const dupChecked = await checkPr(b, prId, "orders_unique_fail");
        assert.equal(dupChecked.mergeBlockReason, "conflicts");
        assert.equal(dupChecked.conflictCount, 1);
        assert.equal(dupChecked.conflicts[0]?.kind, "constraint");
        await assert.rejects(
          () =>
            invoke(b, "pullRequest.merge", {
              pullRequestId: prId,
              expectedDataVersion: 3,
            }),
          (err) => err.code === "not_mergeable",
        );
        assert.equal(await historyCount(), beforeHistory);
        assert.deepEqual(await columnsOf("orders_unique_fail"), [
          "id",
          "label",
        ]);
      }
    },
    true,
  );
});
