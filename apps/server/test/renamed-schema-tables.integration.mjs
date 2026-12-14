import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { channelMembers, threads } from "@work-system/db/schema/conversations";
import {
  projectIssues,
  projectMembers,
  repositoryGrants,
} from "@work-system/db/schema/projects";
import { postId } from "../../local/src/post-id.ts";
import { Runtime } from "../../local/src/runtime.ts";
import { exerciseRowPreview } from "./row-preview.fixture.mjs";

async function withFixture(t, work) {
  const dataDir = await mkdtemp(join(tmpdir(), "ws-renamed-tables-device-"));
  const oldDataDir = process.env.WORK_SYSTEM_LOCAL_DATA_DIR;
  let deviceA;
  let bindParams;
  t.after(async () => {
    deviceA?.close();
    if (oldDataDir === undefined) delete process.env.WORK_SYSTEM_LOCAL_DATA_DIR;
    else process.env.WORK_SYSTEM_LOCAL_DATA_DIR = oldDataDir;
    await rm(dataDir, { recursive: true, force: true });
  });

  await exerciseRowPreview(
    t,
    async ({ memberId, workspaceId, serverOrigin, sessionCookie }) => {
      bindParams = {
        type: "bind",
        accountId: memberId,
        workspaceId,
        serverOrigin,
        sessionCookie,
      };
      process.env.WORK_SYSTEM_LOCAL_DATA_DIR = dataDir;
      deviceA = new Runtime();
      await deviceA.parent(bindParams);
    },
    async ({ db, a, b, invoke, rdb, projectId, channelId }) => {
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
      let issueNumber = 100;
      const createIssue = async (title) => {
        const id = postId();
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
          number: ++issueNumber,
          title,
          branch: `flow-${issueNumber}`,
        });
        return id;
      };
      const scope = (branch) => ({
        rdb,
        branch,
        expectedMemberId: a.id,
        expectedWorkspaceId: rdb,
      });
      const snap = (branch) =>
        deviceA.command("local.data.getChanges", scope(branch));
      const devA = {
        async restart() {
          deviceA.close();
          process.env.WORK_SYSTEM_LOCAL_DATA_DIR = dataDir;
          deviceA = new Runtime();
          await deviceA.parent(bindParams);
        },
        snap,
        async local(branch) {
          return (await snap(branch)).changes;
        },
        async record(branch, changes, requestId) {
          const s = await snap(branch);
          return deviceA.command("local.data.record", {
            ...scope(branch),
            requestId: requestId ?? postId(),
            baseHash: s.hash,
            changes,
          });
        },
        async upload(branch, destination, extra = {}, targetIds) {
          const s = await snap(branch);
          const ids = targetIds ?? [
            ...new Set(s.changes.map((c) => c.targetId)),
          ];
          return deviceA.command("local.data.upload", {
            ...scope(branch),
            baseHash: s.hash,
            targetIds: ids,
            destination,
            ...extra,
          });
        },
        async applyOriginal(requestId, targetIds) {
          const s = await snap("original");
          const ids = targetIds ?? [
            ...new Set(s.changes.map((c) => c.targetId)),
          ];
          return deviceA.command("local.data.apply", {
            ...scope("original"),
            requestId: requestId ?? postId(),
            baseHash: s.hash,
            targetIds: ids,
          });
        },
        async discardAll(branch) {
          const s = await snap(branch);
          if (!s.changes.length) return;
          return deviceA.command("local.data.discard", {
            ...scope(branch),
            requestId: postId(),
            baseHash: s.hash,
            changes: s.changes.map((c) => ({ id: c.id, version: c.version })),
          });
        },
      };
      const approve = async (pullRequestId, data_version) =>
        invoke(b, "thread.create", {
          id: postId(),
          parentThreadId: pullRequestId,
          body: `Approved v${data_version}`,
          review: { verdict: "approve", data_version },
        });
      const schemaExists = async (name) => {
        const rows = await db.$client`
          select 1 from pg_namespace where nspname::text = ${name}`;
        return rows.length > 0;
      };
      const tableExists = async (schema, table) => {
        const rows = await db.$client`
          select 1 from pg_class c join pg_namespace n on n.oid = c.relnamespace
          where n.nspname::text = ${schema} and c.relname::text = ${table}`;
        return rows.length > 0;
      };
      const tableCommentOf = async (schema, table) => {
        const [row] = await db.$client`
          select obj_description(c.oid, 'pg_class') as d
          from pg_class c join pg_namespace n on n.oid = c.relnamespace
          where n.nspname::text = ${schema} and c.relname::text = ${table}`;
        return row?.d ?? null;
      };
      const colInfo = async (schema, table, col) => {
        const [row] = await db.$client`
          select format_type(a.atttypid, a.atttypmod) as type,
                 col_description(c.oid, a.attnum) as description
          from pg_attribute a
          join pg_class c on c.oid = a.attrelid
          join pg_namespace n on n.oid = c.relnamespace
          where n.nspname::text = ${schema} and c.relname::text = ${table}
            and a.attname::text = ${col} and a.attnum > 0 and not a.attisdropped`;
        return row ?? null;
      };

      await work({
        db,
        a,
        b,
        invoke,
        rdb,
        devA,
        createIssue,
        approve,
        schemaExists,
        tableExists,
        tableCommentOf,
        colInfo,
      });
    },
    true,
  );
}

test("P-283 follow-up: Issue + device restart + PR v1->v2 + Diff + Merge + History + Revert for table.create, table.drop, comment.set, retainValues narrow, and schema.drop", async (t) => {
  await withFixture(
    t,
    async ({
      db,
      a,
      b,
      invoke,
      rdb,
      devA,
      createIssue,
      approve,
      schemaExists,
      tableExists,
      tableCommentOf,
      colInfo,
    }) => {
      await db.$client.begin(async (tx) => {
        await tx`set local role ws_sql_writer`;
        for (const s of [
          "rt_tc",
          "rt_td_before",
          "rt_td_after",
          "rt_cm",
          "rt_nr_before",
          "rt_nr_after",
          "rt_sd",
        ]) {
          await tx.unsafe(`create schema ${s}`);
          await tx.unsafe(
            `create table ${s}.orders (id int primary key, title text)`,
          );
          await tx.unsafe(`insert into ${s}.orders values (1, 'hello world')`);
          await tx.unsafe(
            `create table ${s}.legacy (id int primary key, note text)`,
          );
          await tx.unsafe(`insert into ${s}.legacy values (10, 'keep me')`);
        }
      });

      // 1. table.create (basic, work_system ref, existing-table ref, cross-new-table ref) before & after schema.rename
      {
        const issue = await createIssue("table.create before & after rename");
        const tcBefore = await invoke(a, "table.create", {
          rdb,
          branch: issue,
          schema: "rt_tc",
          table: "parents_new",
          description: "Created before schema rename",
          columns: [
            {
              name: "id",
              type: "bigint",
              primaryKey: true,
              nullable: false,
              defaultValue: "generated by default as identity",
            },
            {
              name: "created_at",
              type: "timestamptz",
              nullable: false,
              defaultValue: "now()",
            },
            {
              name: "owner_id",
              type: "text",
              nullable: true,
              references: {
                schema: "work_system",
                table: "members",
                column: "id",
                onDelete: "SET NULL",
              },
            },
          ],
          local_changes: [],
        });
        await devA.record(issue, tcBefore.changes);

        const ren = await invoke(a, "schema.rename", {
          rdb,
          branch: issue,
          schema: "rt_tc",
          newName: "rt_tc_v2",
          local_changes: await devA.local(issue),
          includeTargetId: true,
        });
        await devA.record(issue, ren.changes);

        // New table after rename referencing existing table in the renamed schema
        const tcAfterExisting = await invoke(a, "table.create", {
          rdb,
          branch: issue,
          schema: "rt_tc_v2",
          table: "order_items",
          description: "Refs existing renamed-schema table",
          columns: [
            {
              name: "id",
              type: "bigint",
              primaryKey: true,
              nullable: false,
              defaultValue: "generated by default as identity",
            },
            {
              name: "order_id",
              type: "integer",
              nullable: false,
              references: {
                schema: "rt_tc_v2",
                table: "orders",
                column: "id",
                onDelete: "CASCADE",
              },
            },
          ],
          local_changes: await devA.local(issue),
        });
        await devA.record(issue, tcAfterExisting.changes);

        // Device restart persists changes
        await devA.restart();
        assert.equal((await devA.local(issue)).length, 3);

        // Upload PR v1
        const pr = await devA.upload(issue, "create_pull_request", {
          title: "table.create across schema rename",
          body: "v1",
          draft: false,
        });
        const pullRequestId = pr.requestId;

        // Add PR v2: new table referencing BOTH t_before (created before rename) AND t_after_existing (created after rename)
        const tcAfterNew = await invoke(a, "table.create", {
          rdb,
          branch: issue,
          schema: "rt_tc_v2",
          table: "links",
          description: "Refs both new tables across schema rename",
          columns: [
            {
              name: "id",
              type: "bigint",
              primaryKey: true,
              nullable: false,
              defaultValue: "generated by default as identity",
            },
            {
              name: "parent_id",
              type: "bigint",
              nullable: false,
              references: {
                schema: "rt_tc_v2",
                table: "parents_new",
                column: "id",
                onDelete: "CASCADE",
              },
            },
            {
              name: "item_id",
              type: "bigint",
              nullable: false,
              references: {
                schema: "rt_tc_v2",
                table: "order_items",
                column: "id",
                onDelete: "CASCADE",
              },
            },
          ],
          local_changes: await devA.local(issue),
        });
        await devA.record(issue, tcAfterNew.changes);

        // Previewing rows of newly created table in renamed schema works & preserves c4
        const localBeforeV2 = await devA.local(issue);
        const createdLinks = localBeforeV2.find((c) => c.tableName === "links");
        assert.ok(createdLinks);
        const rowsPreview = await invoke(a, "table.rows", {
          rdb,
          branch: issue,
          schema: "rt_tc_v2",
          table: "links",
          createdTable: {
            id: createdLinks.id,
            version: createdLinks.version,
            targetId: createdLinks.targetId,
          },
          local_changes: localBeforeV2,
          includeEditSource: true,
        });
        assert.equal(rowsPreview.rows.length, 0);
        assert.equal(rowsPreview.branch_row_editing, "schema_rename_pending");

        // Upload v2
        const v2 = await devA.upload(issue, "add_to_pull_request", {
          pullRequestId,
          expectedDataVersion: 1,
        });
        assert.equal(v2.dataVersion, 2);

        // Reviewer B inspects Diff & checkData, approves & merges
        const diffLinks = await invoke(b, "dataDiff.get", {
          pullRequestId,
          rdb,
          schema: "rt_tc_v2",
          table: "links",
          cursor: 0,
          includeTableCreates: true,
        });
        assert.equal(diffLinks.changes.length, 1);
        const diffParents = await invoke(b, "dataDiff.get", {
          pullRequestId,
          rdb,
          schema: "rt_tc_v2",
          table: "parents_new",
          cursor: 0,
          includeTableCreates: true,
        });
        assert.equal(diffParents.changes.length, 1);

        await approve(pullRequestId, 2);
        const checked = await invoke(b, "pullRequest.checkData", {
          pullRequestId,
        });
        assert.equal(checked.mergeBlock, null);
        const merged = await invoke(b, "pullRequest.merge", {
          pullRequestId,
          expectedDataVersion: 2,
        });
        assert.equal(merged.state, "merged");

        assert.equal(await schemaExists("rt_tc"), false);
        assert.equal(await schemaExists("rt_tc_v2"), true);
        assert.equal(await tableExists("rt_tc_v2", "parents_new"), true);
        assert.equal(await tableExists("rt_tc_v2", "order_items"), true);
        assert.equal(await tableExists("rt_tc_v2", "links"), true);
        assert.equal(
          await tableCommentOf("rt_tc_v2", "parents_new"),
          "Created before schema rename",
        );

        // Verify History finds both pre-rename and post-rename table creates under rt_tc_v2
        const histBefore = await invoke(b, "dataHistory.list", {
          rdb,
          schema: "rt_tc_v2",
          table: "parents_new",
        });
        assert.equal(histBefore.items.length, 1);
        const histAfter = await invoke(b, "dataHistory.list", {
          rdb,
          schema: "rt_tc_v2",
          table: "links",
        });
        assert.equal(histAfter.items.length, 1);
      }

      // 2. table.drop standalone BEFORE schema.rename + History + Revert
      {
        const issue = await createIssue("table.drop before schema.rename");
        await devA.record(
          issue,
          (
            await invoke(a, "table.drop", {
              rdb,
              branch: issue,
              schema: "rt_td_before",
              table: "legacy",
              includeTargetId: true,
              includeTableIndexes: true,
              local_changes: [],
            })
          ).changes,
        );
        await devA.record(
          issue,
          (
            await invoke(a, "schema.rename", {
              rdb,
              branch: issue,
              schema: "rt_td_before",
              newName: "rt_td_before_v2",
              includeTargetId: true,
              local_changes: await devA.local(issue),
            })
          ).changes,
        );
        const pr = await devA.upload(issue, "create_pull_request", {
          title: "drop then rename",
          body: "drop before rename",
          draft: false,
        });
        await approve(pr.requestId, 1);
        const checked = await invoke(b, "pullRequest.checkData", {
          pullRequestId: pr.requestId,
        });
        assert.equal(checked.mergeBlock, null);
        const merged = await invoke(b, "pullRequest.merge", {
          pullRequestId: pr.requestId,
          expectedDataVersion: 1,
        });
        assert.equal(merged.state, "merged");
        assert.equal(await tableExists("rt_td_before_v2", "legacy"), false);
        assert.equal(await tableExists("rt_td_before_v2", "orders"), true);

        // Revert restores legacy into rt_td_before_v2 with its rows!
        const revertIssue = await createIssue("revert drop before rename");
        const rev = await invoke(a, "dataHistory.revert", {
          branch: revertIssue,
          id: merged.applyId,
          local_changes: [],
          includeTableDrops: true,
          includeTableIndexes: true,
        });
        assert.equal(rev.changes.length, 1);
        assert.equal(rev.changes[0].schemaName, "rt_td_before_v2");
        assert.equal(rev.changes[0].tableName, "legacy");
        await devA.record(revertIssue, rev.changes);
        const revPr = await devA.upload(revertIssue, "create_pull_request", {
          title: "revert legacy drop",
          body: "restore",
          draft: false,
        });
        await approve(revPr.requestId, 1);
        const revMerged = await invoke(b, "pullRequest.merge", {
          pullRequestId: revPr.requestId,
          expectedDataVersion: 1,
        });
        assert.equal(revMerged.state, "merged");
        assert.equal(await tableExists("rt_td_before_v2", "legacy"), true);
        const restoredRows = await db.$client`
          select id, note from rt_td_before_v2.legacy`;
        assert.deepEqual([...restoredRows], [{ id: 10, note: "keep me" }]);
      }

      // 3. schema.rename -> PR v1 -> table.drop standalone PR v2 + Revert
      {
        const issue = await createIssue("table.drop after schema.rename");
        await devA.record(
          issue,
          (
            await invoke(a, "schema.rename", {
              rdb,
              branch: issue,
              schema: "rt_td_after",
              newName: "rt_td_after_v2",
              includeTargetId: true,
              local_changes: [],
            })
          ).changes,
        );
        const pr = await devA.upload(issue, "create_pull_request", {
          title: "rename then drop",
          body: "v1",
          draft: false,
        });
        await devA.record(
          issue,
          (
            await invoke(a, "table.drop", {
              rdb,
              branch: issue,
              schema: "rt_td_after_v2",
              table: "legacy",
              includeTargetId: true,
              includeTableIndexes: true,
              local_changes: [],
            })
          ).changes,
        );
        await devA.upload(issue, "add_to_pull_request", {
          pullRequestId: pr.requestId,
          expectedDataVersion: 1,
        });
        await approve(pr.requestId, 2);
        const checked = await invoke(b, "pullRequest.checkData", {
          pullRequestId: pr.requestId,
        });
        assert.equal(checked.mergeBlock, null);
        const merged = await invoke(b, "pullRequest.merge", {
          pullRequestId: pr.requestId,
          expectedDataVersion: 2,
        });
        assert.equal(merged.state, "merged");
        assert.equal(await tableExists("rt_td_after_v2", "legacy"), false);

        const revertIssue = await createIssue("revert drop after rename");
        const rev = await invoke(a, "dataHistory.revert", {
          branch: revertIssue,
          id: merged.applyId,
          local_changes: [],
          includeTableDrops: true,
          includeTableIndexes: true,
        });
        assert.equal(rev.changes.length, 1);
        assert.equal(rev.changes[0].schemaName, "rt_td_after_v2");
        await devA.record(revertIssue, rev.changes);
        const revPr = await devA.upload(revertIssue, "create_pull_request", {
          title: "revert legacy drop after",
          body: "restore",
          draft: false,
        });
        await approve(revPr.requestId, 1);
        await invoke(b, "pullRequest.merge", {
          pullRequestId: revPr.requestId,
          expectedDataVersion: 1,
        });
        const restoredRows = await db.$client`
          select id, note from rt_td_after_v2.legacy`;
        assert.deepEqual([...restoredRows], [{ id: 10, note: "keep me" }]);
      }

      // 4. comment.set (table + column) before AND after schema.rename (PR v1 -> v2)
      {
        const issue = await createIssue("comment.set before & after rename");
        await devA.record(
          issue,
          (
            await invoke(a, "comment.set", {
              rdb,
              branch: issue,
              schema: "rt_cm",
              table: "orders",
              description: "table desc v1",
              local_changes: [],
            })
          ).changes,
        );
        await devA.record(
          issue,
          (
            await invoke(a, "comment.set", {
              rdb,
              branch: issue,
              schema: "rt_cm",
              table: "orders",
              column: "title",
              description: "col desc v1",
              local_changes: await devA.local(issue),
            })
          ).changes,
        );
        await devA.record(
          issue,
          (
            await invoke(a, "schema.rename", {
              rdb,
              branch: issue,
              schema: "rt_cm",
              newName: "rt_cm_v2",
              includeTargetId: true,
              local_changes: await devA.local(issue),
            })
          ).changes,
        );
        const pr = await devA.upload(issue, "create_pull_request", {
          title: "comments across rename",
          body: "v1",
          draft: false,
        });
        // v2: update both table & column descriptions under renamed schema
        await devA.record(
          issue,
          (
            await invoke(a, "comment.set", {
              rdb,
              branch: issue,
              schema: "rt_cm_v2",
              table: "orders",
              description: "table desc v2",
              local_changes: [],
            })
          ).changes,
        );
        await devA.record(
          issue,
          (
            await invoke(a, "comment.set", {
              rdb,
              branch: issue,
              schema: "rt_cm_v2",
              table: "orders",
              column: "title",
              description: "col desc v2",
              local_changes: await devA.local(issue),
            })
          ).changes,
        );
        await devA.upload(issue, "add_to_pull_request", {
          pullRequestId: pr.requestId,
          expectedDataVersion: 1,
        });
        const diff = await invoke(b, "dataDiff.get", {
          pullRequestId: pr.requestId,
          rdb,
          schema: "rt_cm_v2",
          table: "orders",
          cursor: 0,
          includeTableEdits: true,
          includeColumnEdits: true,
        });
        assert.equal(diff.changes.length, 4);
        await approve(pr.requestId, 2);
        const checked = await invoke(b, "pullRequest.checkData", {
          pullRequestId: pr.requestId,
        });
        assert.equal(checked.mergeBlock, null);
        await invoke(b, "pullRequest.merge", {
          pullRequestId: pr.requestId,
          expectedDataVersion: 2,
        });
        assert.equal(
          await tableCommentOf("rt_cm_v2", "orders"),
          "table desc v2",
        );
        assert.equal(
          (await colInfo("rt_cm_v2", "orders", "title"))?.description,
          "col desc v2",
        );
        const hist = await invoke(b, "dataHistory.list", {
          rdb,
          schema: "rt_cm_v2",
          table: "orders",
        });
        assert.equal(hist.items.length, 1);
      }

      // 5. retainValues type narrowing before AND after schema.rename + Revert
      {
        // 5a: narrow BEFORE rename
        const issueBefore = await createIssue("narrow before rename");
        await devA.record(
          issueBefore,
          (
            await invoke(a, "table.alter", {
              rdb,
              branch: issueBefore,
              schema: "rt_nr_before",
              table: "orders",
              column: "title",
              alterColumn: { type: "varchar(5)" },
              retainValues: true,
              includeTargetId: true,
              local_changes: [],
            })
          ).changes,
        );
        await devA.record(
          issueBefore,
          (
            await invoke(a, "schema.rename", {
              rdb,
              branch: issueBefore,
              schema: "rt_nr_before",
              newName: "rt_nr_before_v2",
              includeTargetId: true,
              local_changes: await devA.local(issueBefore),
            })
          ).changes,
        );
        const prBefore = await devA.upload(issueBefore, "create_pull_request", {
          title: "narrow then rename",
          body: "v1",
          draft: false,
        });
        await approve(prBefore.requestId, 1);
        const chkBefore = await invoke(b, "pullRequest.checkData", {
          pullRequestId: prBefore.requestId,
        });
        assert.equal(chkBefore.mergeBlock, null);
        const mBefore = await invoke(b, "pullRequest.merge", {
          pullRequestId: prBefore.requestId,
          expectedDataVersion: 1,
        });
        assert.equal(
          (await colInfo("rt_nr_before_v2", "orders", "title"))?.type,
          "character varying(5)",
        );
        const [truncBefore] = await db.$client`
          select title from rt_nr_before_v2.orders where id = 1`;
        assert.equal(truncBefore?.title, "hello");

        // Revert narrow restores text & 'hello world' in rt_nr_before_v2!
        const revIssueB = await createIssue("revert narrow before");
        const revB = await invoke(a, "dataHistory.revert", {
          branch: revIssueB,
          id: mBefore.applyId,
          local_changes: [],
          includeRetainedTypeChanges: true,
        });
        assert.equal(revB.changes.length, 1);
        assert.equal(revB.changes[0].schemaName, "rt_nr_before_v2");
        await devA.record(revIssueB, revB.changes);
        const revPrB = await devA.upload(revIssueB, "create_pull_request", {
          title: "revert narrow",
          body: "restore",
          draft: false,
        });
        await approve(revPrB.requestId, 1);
        await invoke(b, "pullRequest.merge", {
          pullRequestId: revPrB.requestId,
          expectedDataVersion: 1,
        });
        assert.equal(
          (await colInfo("rt_nr_before_v2", "orders", "title"))?.type,
          "text",
        );
        const [restoredBefore] = await db.$client`
          select title from rt_nr_before_v2.orders where id = 1`;
        assert.equal(restoredBefore?.title, "hello world");

        // 5b: rename -> PR v1 -> narrow PR v2 + Revert
        const issueAfter = await createIssue("narrow after rename");
        await devA.record(
          issueAfter,
          (
            await invoke(a, "schema.rename", {
              rdb,
              branch: issueAfter,
              schema: "rt_nr_after",
              newName: "rt_nr_after_v2",
              includeTargetId: true,
              local_changes: [],
            })
          ).changes,
        );
        const prAfter = await devA.upload(issueAfter, "create_pull_request", {
          title: "rename then narrow",
          body: "v1",
          draft: false,
        });
        await devA.record(
          issueAfter,
          (
            await invoke(a, "table.alter", {
              rdb,
              branch: issueAfter,
              schema: "rt_nr_after_v2",
              table: "orders",
              column: "title",
              alterColumn: { type: "varchar(5)" },
              retainValues: true,
              includeTargetId: true,
              local_changes: [],
            })
          ).changes,
        );
        // table.rows preview works with narrowed column in renamed schema
        const previewNarrow = await invoke(a, "table.rows", {
          rdb,
          branch: issueAfter,
          schema: "rt_nr_after_v2",
          table: "orders",
          local_changes: await devA.local(issueAfter),
          includeEditSource: true,
        });
        assert.equal(previewNarrow.rows[0].values.title, "hello");
        assert.equal(previewNarrow.branch_row_editing, "schema_rename_pending");

        await devA.upload(issueAfter, "add_to_pull_request", {
          pullRequestId: prAfter.requestId,
          expectedDataVersion: 1,
        });
        const diffNarrow = await invoke(b, "dataDiff.get", {
          pullRequestId: prAfter.requestId,
          rdb,
          schema: "rt_nr_after_v2",
          table: "orders",
          cursor: 0,
          includeRetainedTypeChanges: true,
        });
        assert.equal(diffNarrow.changes.length, 1);
        await approve(prAfter.requestId, 2);
        const chkAfter = await invoke(b, "pullRequest.checkData", {
          pullRequestId: prAfter.requestId,
        });
        assert.equal(chkAfter.mergeBlock, null);
        const mAfter = await invoke(b, "pullRequest.merge", {
          pullRequestId: prAfter.requestId,
          expectedDataVersion: 2,
        });
        assert.equal(
          (await colInfo("rt_nr_after_v2", "orders", "title"))?.type,
          "character varying(5)",
        );

        const revIssueA = await createIssue("revert narrow after");
        const revA = await invoke(a, "dataHistory.revert", {
          branch: revIssueA,
          id: mAfter.applyId,
          local_changes: [],
          includeRetainedTypeChanges: true,
        });
        assert.equal(revA.changes.length, 1);
        await devA.record(revIssueA, revA.changes);
        const revPrA = await devA.upload(revIssueA, "create_pull_request", {
          title: "revert narrow after",
          body: "restore",
          draft: false,
        });
        await approve(revPrA.requestId, 1);
        await invoke(b, "pullRequest.merge", {
          pullRequestId: revPrA.requestId,
          expectedDataVersion: 1,
        });
        const [restoredAfter] = await db.$client`
          select title from rt_nr_after_v2.orders where id = 1`;
        assert.equal(restoredAfter?.title, "hello world");
      }

      // 6. schema.rename -> schema.drop
      {
        const issue = await createIssue("schema.rename then schema.drop");
        await devA.record(
          issue,
          (
            await invoke(a, "schema.rename", {
              rdb,
              branch: issue,
              schema: "rt_sd",
              newName: "rt_sd_v2",
              includeTargetId: true,
              local_changes: [],
            })
          ).changes,
        );
        await devA.record(
          issue,
          (
            await invoke(a, "schema.drop", {
              rdb,
              branch: issue,
              schema: "rt_sd_v2",
              includeTargetId: true,
              includeTableIndexes: true,
              local_changes: await devA.local(issue),
            })
          ).changes,
        );
        await devA.restart();
        const pr = await devA.upload(issue, "create_pull_request", {
          title: "rename then drop schema",
          body: "v1",
          draft: false,
        });
        const diffSchema = await invoke(b, "dataDiff.get", {
          pullRequestId: pr.requestId,
          rdb,
          schema: "rt_sd_v2",
          cursor: 0,
          includeSchemaEdits: true,
        });
        assert.equal(diffSchema.changes.length, 2);
        await approve(pr.requestId, 1);
        const checked = await invoke(b, "pullRequest.checkData", {
          pullRequestId: pr.requestId,
        });
        assert.equal(checked.mergeBlock, null);
        const merged = await invoke(b, "pullRequest.merge", {
          pullRequestId: pr.requestId,
          expectedDataVersion: 1,
        });
        assert.equal(merged.state, "merged");
        assert.equal(await schemaExists("rt_sd"), false);
        assert.equal(await schemaExists("rt_sd_v2"), false);
      }
    },
  );
});

test("P-283 follow-up: Original branch (Require review off) apply, selection expansion, idempotent retry, and atomic rollback", async (t) => {
  await withFixture(
    t,
    async ({
      db,
      a,
      invoke,
      rdb,
      devA,
      schemaExists,
      tableExists,
      tableCommentOf,
      colInfo,
    }) => {
      await invoke(a, "rdb.update", { rdbId: rdb, require_review: false });
      await db.$client.begin(async (tx) => {
        await tx`set local role ws_sql_writer`;
        for (const s of [
          "orig_tc",
          "orig_ops",
          "orig_sd",
          "orig_rb_name",
          "orig_rb_oid",
          "orig_rb_ddl",
        ]) {
          await tx.unsafe(`create schema ${s}`);
          await tx.unsafe(
            `create table ${s}.orders (id int primary key, title text)`,
          );
          await tx.unsafe(`insert into ${s}.orders values (1, 'hello world')`);
          await tx.unsafe(
            `create table ${s}.legacy (id int primary key, note text)`,
          );
          await tx.unsafe(`insert into ${s}.legacy values (2, 'drop me')`);
          await tx.unsafe(
            `create table ${s}.metrics (id int primary key, title text)`,
          );
          await tx.unsafe(`insert into ${s}.metrics values (1, 'hello world')`);
        }
      });

      // 1. Original: table.create before rename -> schema.rename -> table.create referencing pre-rename new table; select ONLY child target -> expands!
      await devA.record(
        "original",
        (
          await invoke(a, "table.create", {
            rdb,
            branch: "original",
            schema: "orig_tc",
            table: "p1",
            description: "parent",
            columns: [
              {
                name: "id",
                type: "bigint",
                primaryKey: true,
                nullable: false,
                defaultValue: "generated by default as identity",
              },
            ],
            local_changes: [],
          })
        ).changes,
      );
      await devA.record(
        "original",
        (
          await invoke(a, "schema.rename", {
            rdb,
            branch: "original",
            schema: "orig_tc",
            newName: "orig_tc_v2",
            includeTargetId: true,
            local_changes: await devA.local("original"),
          })
        ).changes,
      );
      await devA.record(
        "original",
        (
          await invoke(a, "table.create", {
            rdb,
            branch: "original",
            schema: "orig_tc_v2",
            table: "c1",
            description: "child",
            columns: [
              {
                name: "id",
                type: "bigint",
                primaryKey: true,
                nullable: false,
                defaultValue: "generated by default as identity",
              },
              {
                name: "p1_id",
                type: "bigint",
                nullable: false,
                references: {
                  schema: "orig_tc_v2",
                  table: "p1",
                  column: "id",
                  onDelete: "CASCADE",
                },
              },
            ],
            local_changes: await devA.local("original"),
          })
        ).changes,
      );
      const localTc = await devA.local("original");
      const childTargetId = localTc.find((c) => c.tableName === "c1").targetId;
      const req1 = postId();
      const applied1 = await devA.applyOriginal(req1, [childTargetId]);
      assert.equal(applied1.state, "applied");
      assert.equal(applied1.accepted.length, 3);
      assert.equal(await schemaExists("orig_tc"), false);
      assert.equal(await tableExists("orig_tc_v2", "p1"), true);
      assert.equal(await tableExists("orig_tc_v2", "c1"), true);
      // Idempotent retry with exact same requestId
      const retry1 = await invoke(a, "data.apply", {
        rdb,
        requestId: req1,
        dataChanges: localTc,
      });
      assert.equal(retry1.state, "applied");
      assert.equal(retry1.history.id, applied1.history.id);

      // 2. Original: comment.set + table.drop + retainValues narrow across schema.rename
      await devA.record(
        "original",
        (
          await invoke(a, "comment.set", {
            rdb,
            branch: "original",
            schema: "orig_ops",
            table: "orders",
            description: "before rename",
            local_changes: [],
          })
        ).changes,
      );
      await devA.record(
        "original",
        (
          await invoke(a, "table.drop", {
            rdb,
            branch: "original",
            schema: "orig_ops",
            table: "legacy",
            includeTargetId: true,
            local_changes: await devA.local("original"),
          })
        ).changes,
      );
      await devA.record(
        "original",
        (
          await invoke(a, "schema.rename", {
            rdb,
            branch: "original",
            schema: "orig_ops",
            newName: "orig_ops_v2",
            includeTargetId: true,
            local_changes: await devA.local("original"),
          })
        ).changes,
      );
      await devA.record(
        "original",
        (
          await invoke(a, "table.alter", {
            rdb,
            branch: "original",
            schema: "orig_ops_v2",
            table: "metrics",
            column: "title",
            alterColumn: { type: "varchar(5)" },
            retainValues: true,
            includeTargetId: true,
            local_changes: await devA.local("original"),
          })
        ).changes,
      );
      const localOps = await devA.local("original");
      const req2 = postId();
      const applied2 = await devA.applyOriginal(req2);
      assert.equal(applied2.state, "applied");
      assert.equal(await tableExists("orig_ops_v2", "legacy"), false);
      assert.equal(
        await tableCommentOf("orig_ops_v2", "orders"),
        "before rename",
      );
      assert.equal(
        (await colInfo("orig_ops_v2", "metrics", "title"))?.type,
        "character varying(5)",
      );
      // Idempotent retry
      const retry2 = await invoke(a, "data.apply", {
        rdb,
        requestId: req2,
        dataChanges: localOps,
      });
      assert.equal(retry2.state, "applied");
      assert.equal(retry2.history.id, applied2.history.id);

      // 3. Original: schema.rename -> schema.drop
      await devA.record(
        "original",
        (
          await invoke(a, "schema.rename", {
            rdb,
            branch: "original",
            schema: "orig_sd",
            newName: "orig_sd_v2",
            includeTargetId: true,
            local_changes: [],
          })
        ).changes,
      );
      await devA.record(
        "original",
        (
          await invoke(a, "schema.drop", {
            rdb,
            branch: "original",
            schema: "orig_sd_v2",
            includeTargetId: true,
            local_changes: await devA.local("original"),
          })
        ).changes,
      );
      const applied3 = await devA.applyOriginal();
      assert.equal(applied3.state, "applied");
      assert.equal(await schemaExists("orig_sd"), false);
      assert.equal(await schemaExists("orig_sd_v2"), false);

      // 4. Atomic rollback on external name preemption (destination schema occupied)
      await devA.record(
        "original",
        (
          await invoke(a, "table.create", {
            rdb,
            branch: "original",
            schema: "orig_rb_name",
            table: "should_rollback",
            description: "",
            columns: [
              { name: "id", type: "bigint", primaryKey: true, nullable: false },
            ],
            local_changes: [],
          })
        ).changes,
      );
      await devA.record(
        "original",
        (
          await invoke(a, "schema.rename", {
            rdb,
            branch: "original",
            schema: "orig_rb_name",
            newName: "orig_rb_taken",
            includeTargetId: true,
            local_changes: await devA.local("original"),
          })
        ).changes,
      );
      await db.$client.begin(async (tx) => {
        await tx`set local role ws_sql_writer`;
        await tx`create schema orig_rb_taken`;
      });
      const rbName = await devA.applyOriginal();
      assert.equal(rbName.state, "conflicts");
      // Zero partial apply: table should_rollback was NOT created!
      assert.equal(await tableExists("orig_rb_name", "should_rollback"), false);
      assert.equal(await schemaExists("orig_rb_name"), true);
      // Clear local changes
      await devA.discardAll("original");

      // 5. Atomic rollback on OID mismatch (schema dropped & recreated externally with same name)
      await devA.record(
        "original",
        (
          await invoke(a, "schema.rename", {
            rdb,
            branch: "original",
            schema: "orig_rb_oid",
            newName: "orig_rb_oid_v2",
            includeTargetId: true,
            local_changes: [],
          })
        ).changes,
      );
      await devA.record(
        "original",
        (
          await invoke(a, "table.create", {
            rdb,
            branch: "original",
            schema: "orig_rb_oid_v2",
            table: "new_t",
            description: "",
            columns: [
              { name: "id", type: "bigint", primaryKey: true, nullable: false },
            ],
            local_changes: await devA.local("original"),
          })
        ).changes,
      );
      await db.$client.begin(async (tx) => {
        await tx`set local role ws_sql_writer`;
        await tx`drop schema orig_rb_oid cascade`;
        await tx`create schema orig_rb_oid`;
      });
      const rbOid = await devA.applyOriginal();
      assert.equal(rbOid.state, "conflicts");
      assert.equal(await schemaExists("orig_rb_oid_v2"), false);
      assert.equal(await tableExists("orig_rb_oid", "new_t"), false);
      await devA.discardAll("original");

      // 6. Atomic rollback on external DDL (row/table modified externally before narrow/drop)
      await devA.record(
        "original",
        (
          await invoke(a, "schema.rename", {
            rdb,
            branch: "original",
            schema: "orig_rb_ddl",
            newName: "orig_rb_ddl_v2",
            includeTargetId: true,
            local_changes: [],
          })
        ).changes,
      );
      await devA.record(
        "original",
        (
          await invoke(a, "table.alter", {
            rdb,
            branch: "original",
            schema: "orig_rb_ddl_v2",
            table: "orders",
            column: "title",
            alterColumn: { type: "varchar(5)" },
            retainValues: true,
            includeTargetId: true,
            local_changes: await devA.local("original"),
          })
        ).changes,
      );
      await db.$client.begin(async (tx) => {
        await tx`set local role ws_sql_writer`;
        await tx`alter table orig_rb_ddl.orders add column ext_col text`;
      });
      const rbDdl = await devA.applyOriginal();
      assert.equal(rbDdl.state, "conflicts");
      // Zero partial apply: schema rename was rolled back too!
      assert.equal(await schemaExists("orig_rb_ddl"), true);
      assert.equal(await schemaExists("orig_rb_ddl_v2"), false);
    },
  );
});

test("P-283 follow-up: guards for old-name 404, cascading cross-schema rename, OID mismatch, external DDL, name preemption, and c4", async (t) => {
  await withFixture(
    t,
    async ({ db, a, b, invoke, rdb, devA, createIssue, schemaExists }) => {
      await db.$client.begin(async (tx) => {
        await tx`set local role ws_sql_writer`;
        for (const s of ["g_old", "g_cas1", "g_cas2", "g_oid", "g_preempt"]) {
          await tx.unsafe(`create schema ${s}`);
          await tx.unsafe(
            `create table ${s}.orders (id int primary key, title text)`,
          );
          await tx.unsafe(`insert into ${s}.orders values (1, 'hello world')`);
        }
      });

      // 1. Old schema name -> 404 across all new operations + FK to old schema name
      {
        const issue = await createIssue("old name 404 guards");
        await devA.record(
          issue,
          (
            await invoke(a, "schema.rename", {
              rdb,
              branch: issue,
              schema: "g_old",
              newName: "g_old_v2",
              includeTargetId: true,
              local_changes: [],
            })
          ).changes,
        );
        const local = await devA.local(issue);
        await assert.rejects(
          invoke(a, "table.create", {
            rdb,
            branch: issue,
            schema: "g_old",
            table: "t1",
            description: "",
            columns: [
              { name: "id", type: "bigint", primaryKey: true, nullable: false },
            ],
            local_changes: local,
          }),
          { code: "not_found", status: 404 },
        );
        await assert.rejects(
          invoke(a, "table.create", {
            rdb,
            branch: issue,
            schema: "g_old_v2",
            table: "t1",
            description: "",
            columns: [
              { name: "id", type: "bigint", primaryKey: true, nullable: false },
              {
                name: "order_id",
                type: "integer",
                nullable: true,
                references: {
                  schema: "g_old",
                  table: "orders",
                  column: "id",
                  onDelete: "CASCADE",
                },
              },
            ],
            local_changes: local,
          }),
          { code: "not_found", status: 404 },
        );
        await assert.rejects(
          invoke(a, "table.drop", {
            rdb,
            branch: issue,
            schema: "g_old",
            table: "orders",
            local_changes: local,
          }),
          { code: "not_found", status: 404 },
        );
        await assert.rejects(
          invoke(a, "comment.set", {
            rdb,
            branch: issue,
            schema: "g_old",
            table: "orders",
            description: "nope",
            local_changes: local,
          }),
          { code: "not_found", status: 404 },
        );
        await assert.rejects(
          invoke(a, "table.alter", {
            rdb,
            branch: issue,
            schema: "g_old",
            table: "orders",
            column: "title",
            alterColumn: { type: "varchar(5)" },
            retainValues: true,
            local_changes: local,
          }),
          { code: "not_found", status: 404 },
        );
        await assert.rejects(
          invoke(a, "schema.drop", {
            rdb,
            branch: issue,
            schema: "g_old",
            local_changes: local,
          }),
          { code: "not_found", status: 404 },
        );
      }

      // 2. Cascading cross-schema rename (g_cas2 -> g_cas3, then g_cas1 -> g_cas2) rejected on calculate AND forged PR upload
      {
        const issue = await createIssue("cascading cross-schema rename");
        const r2 = await invoke(a, "schema.rename", {
          rdb,
          branch: issue,
          schema: "g_cas2",
          newName: "g_cas3",
          includeTargetId: true,
          local_changes: [],
        });
        await devA.record(issue, r2.changes);
        await assert.rejects(
          invoke(a, "schema.rename", {
            rdb,
            branch: issue,
            schema: "g_cas1",
            newName: "g_cas2",
            includeTargetId: true,
            local_changes: await devA.local(issue),
          }),
          { code: "conflict", status: 409 },
        );
        // Even if calculated separately and submitted together in a forged PR, checkSchemaEdits rejects it!
        const r1 = await invoke(a, "schema.rename", {
          rdb,
          branch: issue,
          schema: "g_cas1",
          newName: "g_cas2_tmp",
          includeTargetId: true,
          local_changes: [],
        });
        const localR2 = (await devA.local(issue))[0];
        const forgedR1 = {
          ...r1.changes[0],
          after: { ...r1.changes[0].after, name: "g_cas2" },
          id: postId(),
          version: 1,
          seq: localR2.seq + 1,
          targetId: postId(),
          recordedBy: a.id,
          recordedAgent: null,
          recordedAt: new Date().toISOString(),
        };
        delete forgedR1.branch;
        await assert.rejects(
          invoke(a, "pullRequest.createData", {
            issueId: issue,
            requestId: postId(),
            title: "forged cascade",
            body: "cascade",
            draft: false,
            dataChanges: [localR2, forgedR1],
          }),
          { code: "invalid_input", status: 400 },
        );
        assert.equal(await schemaExists("g_cas1"), true);
        assert.equal(await schemaExists("g_cas2"), true);
        assert.equal(await schemaExists("g_cas3"), false);
      }

      // 3. OID mismatch detected on calculate AND in PR checkData with zero partial apply
      {
        const issue = await createIssue("OID mismatch on table.create");
        await devA.record(
          issue,
          (
            await invoke(a, "schema.rename", {
              rdb,
              branch: issue,
              schema: "g_oid",
              newName: "g_oid_v2",
              includeTargetId: true,
              local_changes: [],
            })
          ).changes,
        );
        await devA.record(
          issue,
          (
            await invoke(a, "table.create", {
              rdb,
              branch: issue,
              schema: "g_oid_v2",
              table: "t1",
              description: "",
              columns: [
                {
                  name: "id",
                  type: "bigint",
                  primaryKey: true,
                  nullable: false,
                },
              ],
              local_changes: await devA.local(issue),
            })
          ).changes,
        );
        const pr = await devA.upload(issue, "create_pull_request", {
          title: "oid test",
          body: "oid",
          draft: false,
        });
        // Replace g_oid externally (different OID!)
        await db.$client.begin(async (tx) => {
          await tx`set local role ws_sql_writer`;
          await tx`drop schema g_oid cascade`;
          await tx`create schema g_oid`;
          await tx`create table g_oid.orders (id int primary key, title text)`;
        });
        const checked = await invoke(b, "pullRequest.checkData", {
          pullRequestId: pr.requestId,
        });
        assert.equal(checked.mergeBlock?.code, "conflicts");
        // Calculate new table against stale renamed schema also rejects 409
        await assert.rejects(
          invoke(a, "table.create", {
            rdb,
            branch: issue,
            schema: "g_oid_v2",
            table: "t2",
            description: "",
            columns: [
              { name: "id", type: "bigint", primaryKey: true, nullable: false },
            ],
            local_changes: [],
          }),
          { code: "conflict", status: 409 },
        );
      }

      // 4. Table name preemption detected in checkData
      {
        const issue = await createIssue("table name preemption");
        await devA.record(
          issue,
          (
            await invoke(a, "schema.rename", {
              rdb,
              branch: issue,
              schema: "g_preempt",
              newName: "g_preempt_v2",
              includeTargetId: true,
              local_changes: [],
            })
          ).changes,
        );
        await devA.record(
          issue,
          (
            await invoke(a, "table.create", {
              rdb,
              branch: issue,
              schema: "g_preempt_v2",
              table: "taken_t",
              description: "",
              columns: [
                {
                  name: "id",
                  type: "bigint",
                  primaryKey: true,
                  nullable: false,
                },
              ],
              local_changes: await devA.local(issue),
            })
          ).changes,
        );
        const pr = await devA.upload(issue, "create_pull_request", {
          title: "preempt test",
          body: "preempt",
          draft: false,
        });
        await db.$client.begin(async (tx) => {
          await tx`set local role ws_sql_writer`;
          await tx`create table g_preempt.taken_t (id int primary key)`;
        });
        const checked = await invoke(b, "pullRequest.checkData", {
          pullRequestId: pr.requestId,
        });
        assert.equal(checked.mergeBlock?.code, "conflicts");
      }
    },
  );
});
