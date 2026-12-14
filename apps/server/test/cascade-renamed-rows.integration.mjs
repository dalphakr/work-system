import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { prepareOriginalRowTracking } from "@work-system/db/original-row-edits";
import { channelMembers, threads } from "@work-system/db/schema/conversations";
import {
  projectIssues,
  projectMembers,
  repositoryGrants,
} from "@work-system/db/schema/projects";
import {
  deviceTargetSelectionGraph,
  expandTargetSelection,
  toggleExcludedTargetSelection,
} from "@work-system/protocol/device-data";
import { eq } from "drizzle-orm";
import { postId } from "../../local/src/post-id.ts";
import { Runtime } from "../../local/src/runtime.ts";
import { requests } from "../src/modules/account/request.ts";
import {
  applyWitnessedChange,
  createCascadeApplyContext,
} from "../src/modules/structured-data/apply-row.ts";
import { applyStructureChange } from "../src/modules/structured-data/apply-structure.ts";
import { exerciseRowPreview } from "./row-preview.fixture.mjs";

// Cross-feature integration verification for P-284 (FK cascading row changes)
// combined with table/column rename and column drop ((c)/(e)), plus constrained
// column adds/index edits (#2061/P-283). Covers:
//   S1: Two-member overlap (parent/child table renames, non-FK col rename/drop)
//       + NO ACTION / ON DELETE CASCADE / SET NULL / ON UPDATE CASCADE
//       + branch read + target bundling + Diff + Merge + per-table History + Revert
//       + Original Direct Apply (`require_review: false`) & idempotent retry.
//   S2: FK column itself renamed (child FK col & parent referenced PK col)
//       + cascaded row values, Diff, conflict classification, Merge, History, Revert.
//   S3: Single PR combining already-supported structure edits + cascading row edits,
//       reverse-order physical/branch column mapping in planUpdateCascades/Branch A,
//       and P-283 a1~a8 single-member sequential changes.
//   S4: Concurrency/adversarial controls (concurrent child INSERT, child UPDATE,
//       same-name table replacement with new OID, delete+reinsert same key/values)
//       verifying zero partial apply on both PR merge and Original Direct Apply.
test("P-284 x (c)/(e): FK cascading row changes with table/column renames and column drops", async (t) => {
  const dirA = await mkdtemp(join(tmpdir(), "crr-a-"));
  const dirB = await mkdtemp(join(tmpdir(), "crr-b-"));
  const oldLocalDir = process.env.WORK_SYSTEM_LOCAL_DATA_DIR;
  let deviceA;
  let deviceB;
  let origin;
  t.after(async () => {
    deviceA?.close();
    deviceB?.close();
    if (oldLocalDir === undefined)
      delete process.env.WORK_SYSTEM_LOCAL_DATA_DIR;
    else process.env.WORK_SYSTEM_LOCAL_DATA_DIR = oldLocalDir;
    await rm(dirA, { recursive: true, force: true });
    await rm(dirB, { recursive: true, force: true });
  });

  await exerciseRowPreview(
    t,
    async ({ memberId, workspaceId, serverOrigin, sessionCookie }) => {
      origin = serverOrigin;
      process.env.WORK_SYSTEM_LOCAL_DATA_DIR = dirA;
      deviceA = new Runtime();
      await deviceA.parent({
        type: "bind",
        accountId: memberId,
        workspaceId,
        serverOrigin,
        sessionCookie,
      });
    },
    async ({ a, b, db, invoke, rdb, projectId, channelId, branch }) => {
      const pg = db.$client;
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
      await db
        .update(projectIssues)
        .set({ branch: "flow-1" })
        .where(eq(projectIssues.threadId, branch));

      const bCookie = b.state.headers.get("cookie");
      process.env.WORK_SYSTEM_LOCAL_DATA_DIR = dirB;
      deviceB = new Runtime();
      await deviceB.parent({
        type: "bind",
        accountId: b.id,
        workspaceId: rdb,
        serverOrigin: origin,
        sessionCookie: bCookie,
      });

      const runDdl = (sqlText) =>
        pg.begin(async (c) => {
          await c`set local role ws_sql_writer`;
          await c.unsafe(sqlText);
        });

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

      const makeDevice = (who, dev, targetBranch) => {
        const scope = {
          rdb,
          branch: targetBranch,
          expectedWorkspaceId: rdb,
          expectedMemberId: who.id,
        };
        const snapshot = () => dev.command("local.data.getChanges", scope);
        const record = async (changes) => {
          const snap = await snapshot();
          return dev.command("local.data.record", {
            ...scope,
            requestId: postId(),
            baseHash: snap.hash,
            changes,
          });
        };
        return { scope, snapshot, record };
      };

      let issueNum = 90;
      const newIssue = async (title) => {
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
          number: ++issueNum,
          title,
          branch: `flow-${issueNum}`,
        });
        return id;
      };

      const openPull = async (who, issueId, title, changes) => {
        const pullId = postId();
        await invoke(who, "thread.create", {
          id: pullId,
          parentThreadId: issueId,
          body: title,
          pull_request: { draft: false, title, data_changes: changes },
        });
        return pullId;
      };

      const approve = (pullId, version = 1, who = b) =>
        invoke(who, "thread.create", {
          id: postId(),
          parentThreadId: pullId,
          body: "Approved",
          review: { data_version: version, verdict: "approve" },
        });

      const rowsOf = async (table, orderBy = "id") =>
        Array.from(
          await pg.unsafe(`select * from public.${table} order by ${orderBy}`),
        );

      const columnsOf = async (table) =>
        Array.from(
          await pg`select attname as name from pg_attribute
            where attrelid=${`public.${table}`}::regclass and attnum>0 and not attisdropped order by attnum`,
          (r) => r.name,
        );

      const historyList = async (table, who = b) =>
        (
          await invoke(who, "dataHistory.list", {
            rdb,
            ...(table ? { schema: "public", table } : {}),
          })
        ).items;

      const renameTable = async (who, dev, bId, table, newName) => {
        const calc = await invoke(who, "table.rename", {
          rdb,
          branch: bId,
          schema: "public",
          table,
          newName,
          local_changes: (await dev.snapshot()).changes,
        });
        await dev.record(calc.changes);
        return calc.changes;
      };

      const renameColumn = async (who, dev, bId, table, column, newName) => {
        const calc = await invoke(who, "table.alter", {
          rdb,
          branch: bId,
          schema: "public",
          table,
          column,
          newName,
          local_changes: (await dev.snapshot()).changes,
        });
        await dev.record(calc.changes);
        return calc.changes;
      };

      const dropColumn = async (who, dev, bId, table, column) => {
        const calc = await invoke(who, "table.alter", {
          rdb,
          branch: bId,
          schema: "public",
          table,
          dropColumn: column,
          local_changes: (await dev.snapshot()).changes,
        });
        await dev.record(calc.changes);
        return calc.changes;
      };

      const addColumn = async (who, dev, bId, table, column) => {
        const calc = await invoke(who, "table.alter", {
          rdb,
          branch: bId,
          schema: "public",
          table,
          addColumn: column,
          local_changes: (await dev.snapshot()).changes,
        });
        await dev.record(calc.changes);
        return calc.changes;
      };

      const editDelete = async (
        who,
        dev,
        bId,
        table,
        oid,
        idVal,
        pkCol = "id",
      ) => {
        const local_changes = (await dev.snapshot()).changes;
        const row_key = {
          kind: "primary",
          columns: [{ name: pkCol, type: "int8" }],
          oldValues: [{ type: "int8", text: String(idVal) }],
        };
        const obs = await invoke(who, "row.beginEdit", {
          rdb,
          branch: bId,
          schema: "public",
          table,
          relationOid: oid,
          row_key,
          local_changes,
        });
        const del = await invoke(who, "row.delete", {
          rdb,
          branch: bId,
          schema: "public",
          table,
          relationOid: oid,
          row_key,
          originalRowId: obs.originalRowId,
          insertChangeId: obs.insertChangeId,
          before: obs.before,
          local_changes,
        });
        await dev.record(del.changes);
        return del;
      };

      const editUpdate = async (
        who,
        dev,
        bId,
        table,
        oid,
        idVal,
        values,
        pkCol = "id",
      ) => {
        const local_changes = (await dev.snapshot()).changes;
        const row_key = {
          kind: "primary",
          columns: [{ name: pkCol, type: "int8" }],
          oldValues: [{ type: "int8", text: String(idVal) }],
        };
        const obs = await invoke(who, "row.beginEdit", {
          rdb,
          branch: bId,
          schema: "public",
          table,
          relationOid: oid,
          row_key,
          local_changes,
        });
        const upd = await invoke(who, "row.update", {
          rdb,
          branch: bId,
          schema: "public",
          table,
          relationOid: oid,
          row_key,
          originalRowId: obs.originalRowId,
          insertChangeId: obs.insertChangeId,
          before: obs.before,
          values,
          local_changes,
        });
        await dev.record(upd.changes);
        return upd;
      };

      // =====================================================================
      // S1: Two-member overlap — A PR renames parent & child tables, drops
      //     non-FK col, renames non-FK col; B cascades DELETE (CASCADE,
      //     SET NULL, NO ACTION refusal) and UPDATE (ON UPDATE CASCADE)
      //     -> target bundling -> Diff -> Merge -> per-table History -> Revert
      // =====================================================================
      await t.test(
        "S1: two-member renamed tables & non-FK column edits with FK cascades, Diff, Merge, History, Revert",
        async () => {
          await runDdl(`
            create table public.s1_orgs (
              id bigint primary key,
              name text not null
            );
            create table public.s1_members (
              id bigint primary key,
              org_id bigint not null references public.s1_orgs(id) on delete cascade,
              member_name text not null,
              legacy text not null
            );
            create table public.s1_tickets (
              id bigint primary key,
              org_id bigint references public.s1_orgs(id) on delete set null,
              title text not null
            );
            create table public.s1_teams (
              id bigint primary key,
              org_id bigint not null references public.s1_orgs(id) on update cascade,
              label text not null
            );
            create table public.s1_locks (
              id bigint primary key,
              org_id bigint not null references public.s1_orgs(id) on delete no action
            );
            create table public.s1_notes (
              id bigint primary key,
              body text not null
            );
            insert into public.s1_orgs values (1, 'LockedOrg'), (2, 'Alpha'), (3, 'Beta');
            insert into public.s1_members values (10, 2, 'M1', 'old1'), (11, 2, 'M2', 'old2');
            insert into public.s1_tickets values (20, 2, 'T1');
            insert into public.s1_teams values (30, 3, 'Core');
            insert into public.s1_locks values (40, 1);
            insert into public.s1_notes values (50, 'independent');
          `);
          const orgsOid = await track("public", "s1_orgs");
          await track("public", "s1_members");
          await track("public", "s1_tickets");
          await track("public", "s1_teams");
          await track("public", "s1_locks");
          const notesOid = await track("public", "s1_notes");

          const issue1 = await newIssue("S1 renamed cascade");
          const devA = makeDevice(a, deviceA, issue1);
          const devB = makeDevice(b, deviceB, issue1);

          // A opens PR with parent/child table renames, non-FK col drop, non-FK col rename
          await renameTable(a, devA, issue1, "s1_orgs", "s1_orgs_v2");
          await renameTable(a, devA, issue1, "s1_members", "s1_members_v2");
          await dropColumn(a, devA, issue1, "s1_tickets", "title");
          await renameColumn(
            a,
            devA,
            issue1,
            "s1_teams",
            "label",
            "team_label",
          );
          const snapA = await devA.snapshot();
          const pullId = await openPull(a, issue1, "S1 PR", snapA.changes);

          // 1) NO ACTION on renamed parent is refused
          await assert.rejects(
            () => editDelete(b, devB, issue1, "s1_orgs_v2", orgsOid, 1),
            {
              code: "conflict",
              message: "Rows in other tables refer to this row.",
            },
          );

          // 2) B deletes Alpha (id=2) on renamed parent -> cascades to s1_members_v2 (DELETE) and s1_tickets (SET NULL, no dropped col)
          const delRes = await editDelete(
            b,
            devB,
            issue1,
            "s1_orgs_v2",
            orgsOid,
            2,
          );
          assert.deepEqual(
            delRes.changes.map((c) => ({
              op: c.op,
              tableName: c.tableName,
              cols: Object.keys(c.before).sort(),
            })),
            [
              {
                op: "delete",
                tableName: "s1_members_v2",
                cols: ["id", "legacy", "member_name", "org_id"],
              },
              {
                op: "delete",
                tableName: "s1_members_v2",
                cols: ["id", "legacy", "member_name", "org_id"],
              },
              {
                op: "update",
                tableName: "s1_tickets",
                cols: ["id", "org_id"],
              },
              {
                op: "delete",
                tableName: "s1_orgs_v2",
                cols: ["id", "name"],
              },
            ],
          );

          // 3) B updates Beta PK (3 -> 303) -> cascades to s1_teams (renamed col team_label in before)
          const updRes = await editUpdate(
            b,
            devB,
            issue1,
            "s1_orgs_v2",
            orgsOid,
            3,
            { id: "303" },
          );
          assert.deepEqual(
            updRes.changes.map((c) => ({
              op: c.op,
              tableName: c.tableName,
              beforeKeys: Object.keys(c.before).sort(),
              after: c.op === "update" ? c.after : null,
            })),
            [
              {
                op: "update",
                tableName: "s1_orgs_v2",
                beforeKeys: ["id", "name"],
                after: { id: { type: "int8", text: "303" } },
              },
              {
                op: "update",
                tableName: "s1_teams",
                beforeKeys: ["id", "org_id", "team_label"],
                after: { org_id: { type: "int8", text: "303" } },
              },
            ],
          );

          // 4) B also edits independent table s1_notes to verify target bundling isolation
          await editUpdate(b, devB, issue1, "s1_notes", notesOid, 50, {
            body: "keep local",
          });

          // Verify B's branch read shows cascaded rows under new table/column names
          const snapB = await devB.snapshot();
          const bMembersView = await invoke(b, "table.rows", {
            rdb,
            branch: issue1,
            schema: "public",
            table: "s1_members_v2",
            local_changes: snapB.changes,
          });
          assert.equal(
            bMembersView.rows.every((r) => r.branch_status === "deleted"),
            true,
          );
          const bTeamsView = await invoke(b, "table.rows", {
            rdb,
            branch: issue1,
            schema: "public",
            table: "s1_teams",
            local_changes: snapB.changes,
          });
          assert.equal(bTeamsView.rows[0]?.values.org_id, "303");
          assert.equal(bTeamsView.rows[0]?.values.team_label, "Core");
          assert.equal(bTeamsView.rows[0]?.branch_status, "modified");

          // Verify deviceTargetSelectionGraph bundles orgs+members+tickets+teams together, keeping s1_notes independent
          const graph = deviceTargetSelectionGraph(snapB.changes);
          const targetIdByTable = new Map(
            snapB.changes.map((c) => [c.tableName, c.targetId]),
          );
          const orgsTarget = targetIdByTable.get("s1_orgs_v2");
          const membersTarget = targetIdByTable.get("s1_members_v2");
          const ticketsTarget = targetIdByTable.get("s1_tickets");
          const teamsTarget = targetIdByTable.get("s1_teams");
          const notesTarget = targetIdByTable.get("s1_notes");
          const expanded = expandTargetSelection(snapB.changes, [orgsTarget]);
          assert.equal(expanded.has(membersTarget), true);
          assert.equal(expanded.has(ticketsTarget), true);
          assert.equal(expanded.has(teamsTarget), true);
          assert.equal(expanded.has(notesTarget), false);
          const excluded = toggleExcludedTargetSelection(
            [],
            graph,
            orgsTarget,
            false,
          );
          assert.equal(excluded.includes(membersTarget), true);
          assert.equal(excluded.includes(ticketsTarget), true);
          assert.equal(excluded.includes(teamsTarget), true);
          assert.equal(excluded.includes(notesTarget), false);
          const reselected = toggleExcludedTargetSelection(
            excluded,
            graph,
            membersTarget,
            true,
          );
          assert.deepEqual(reselected, []);

          // 5) B adds ONLY the bundled cascade changes (excluding s1_notes) to A's PR
          const bundleChanges = snapB.changes.filter((c) =>
            expanded.has(c.targetId),
          );
          await invoke(b, "pullRequest.addDataChanges", {
            pullRequestId: pullId,
            requestId: postId(),
            dataChanges: bundleChanges,
          });

          // 6) A checks PR data & inspects Diff under new names
          const check = await invoke(a, "pullRequest.checkData", {
            pullRequestId: pullId,
          });
          assert.equal(check.dataVersion, 2);
          for (const tgt of check.databases[0].targets) {
            assert.equal(tgt.conflictCount, 0);
          }
          const membersDiff = await invoke(a, "dataDiff.get", {
            pullRequestId: pullId,
            rdb,
            schema: "public",
            table: "s1_members_v2",
            includeRenames: true,
            includeConflicts: true,
          });
          assert.equal(membersDiff.conflicts.length, 0);
          assert.equal(
            membersDiff.changes.filter(
              (c) => c.op === "delete" && c.tableName === "s1_members_v2",
            ).length,
            2,
          );
          const teamsDiff = await invoke(a, "dataDiff.get", {
            pullRequestId: pullId,
            rdb,
            schema: "public",
            table: "s1_teams",
            includeRenames: true,
            includeConflicts: true,
          });
          assert.equal(teamsDiff.conflicts.length, 0);
          const teamUpdate = teamsDiff.changes.find((c) => c.op === "update");
          assert.equal(teamUpdate?.before?.team_label?.text, "Core");
          assert.equal(teamUpdate?.after?.org_id?.text, "303");

          // 7) B approves v2, A merges
          const histBefore = (await historyList()).length;
          await approve(pullId, 2, b);
          const merged = await invoke(a, "pullRequest.merge", {
            pullRequestId: pullId,
            expectedDataVersion: 2,
          });
          assert.equal(merged.state, "merged");

          // 8) Verify PG original state & per-table History under new names
          assert.deepEqual(await rowsOf("s1_orgs_v2"), [
            { id: "1", name: "LockedOrg" },
            { id: "303", name: "Beta" },
          ]);
          assert.deepEqual(await rowsOf("s1_members_v2"), []);
          assert.deepEqual(await columnsOf("s1_tickets"), ["id", "org_id"]);
          assert.deepEqual(await rowsOf("s1_tickets"), [
            { id: "20", org_id: null },
          ]);
          assert.deepEqual(await columnsOf("s1_teams"), [
            "id",
            "org_id",
            "team_label",
          ]);
          assert.deepEqual(await rowsOf("s1_teams"), [
            { id: "30", org_id: "303", team_label: "Core" },
          ]);
          assert.deepEqual(await rowsOf("s1_notes"), [
            { id: "50", body: "independent" },
          ]);

          const histAfter = await historyList();
          assert.equal(histAfter.length, histBefore + 1);
          const entry = histAfter[0];
          for (const tbl of [
            "s1_orgs_v2",
            "s1_members_v2",
            "s1_tickets",
            "s1_teams",
          ]) {
            const perTable = await historyList(tbl);
            assert.equal(perTable.length, 1, `History for ${tbl}`);
            assert.equal(perTable[0].id, entry.id);
          }

          // 9) Revert the merged History entry onto a new Issue PR -> restores all rows!
          const revIssue = await newIssue("S1 revert");
          const revDev = makeDevice(a, deviceA, revIssue);
          const rev = await invoke(a, "dataHistory.revert", {
            id: entry.id,
            branch: revIssue,
            local_changes: [],
          });
          // Structure edits (2 table renames, 1 col drop, 1 col rename) are unsupported -> 4 conflicts;
          // all 6 row changes (orgs delete+update, members 2 deletes, tickets update, teams update) revert cleanly!
          assert.equal(rev.conflicts.length, 4);
          assert.equal(rev.changes.length, 6);
          await revDev.record(rev.changes);
          const revPull = await openPull(
            a,
            revIssue,
            "S1 Revert PR",
            (await revDev.snapshot()).changes,
          );
          const revCheck = await invoke(b, "pullRequest.checkData", {
            pullRequestId: revPull,
          });
          for (const tgt of revCheck.databases[0].targets) {
            assert.equal(tgt.conflictCount, 0);
          }
          await approve(revPull, 1, b);
          const revMerged = await invoke(b, "pullRequest.merge", {
            pullRequestId: revPull,
            expectedDataVersion: 1,
          });
          assert.equal(revMerged.state, "merged");

          assert.deepEqual(await rowsOf("s1_orgs_v2"), [
            { id: "1", name: "LockedOrg" },
            { id: "2", name: "Alpha" },
            { id: "3", name: "Beta" },
          ]);
          assert.deepEqual(await rowsOf("s1_members_v2"), [
            { id: "10", org_id: "2", member_name: "M1", legacy: "old1" },
            { id: "11", org_id: "2", member_name: "M2", legacy: "old2" },
          ]);
          assert.deepEqual(await rowsOf("s1_tickets"), [
            { id: "20", org_id: "2" },
          ]);
          assert.deepEqual(await rowsOf("s1_teams"), [
            { id: "30", org_id: "3", team_label: "Core" },
          ]);
        },
      );

      // =====================================================================
      // S1-Original: Original Direct Apply (`require_review: false`) with
      // renamed tables/columns + cascading delete/update + idempotent retry
      // =====================================================================
      await t.test(
        "S1-Original: direct apply with renamed tables/columns + FK cascades + idempotent retry",
        async () => {
          await runDdl(`
            create table public.s1o_orgs (
              id bigint primary key,
              name text not null
            );
            create table public.s1o_members (
              id bigint primary key,
              org_id bigint not null references public.s1o_orgs(id) on delete cascade,
              label text not null
            );
            create table public.s1o_teams (
              id bigint primary key,
              org_id bigint not null references public.s1o_orgs(id) on update cascade,
              note text not null
            );
            insert into public.s1o_orgs values (1, 'DelMe'), (2, 'UpdMe');
            insert into public.s1o_members values (10, 1, 'Gone');
            insert into public.s1o_teams values (20, 2, 'Moved');
          `);
          const orgsOid = await track("public", "s1o_orgs");
          await track("public", "s1o_members");
          await track("public", "s1o_teams");

          await invoke(a, "rdb.update", {
            rdbId: rdb,
            require_review: false,
          });
          try {
            const devOrig = makeDevice(a, deviceA, "original");
            await renameTable(
              a,
              devOrig,
              "original",
              "s1o_orgs",
              "s1o_orgs_v2",
            );
            await renameTable(
              a,
              devOrig,
              "original",
              "s1o_members",
              "s1o_members_v2",
            );
            await renameColumn(
              a,
              devOrig,
              "original",
              "s1o_teams",
              "org_id",
              "parent_id",
            );
            await editDelete(a, devOrig, "original", "s1o_orgs_v2", orgsOid, 1);
            await editUpdate(
              a,
              devOrig,
              "original",
              "s1o_orgs_v2",
              orgsOid,
              2,
              {
                id: "202",
              },
            );

            const snap = await devOrig.snapshot();
            const reqId = postId();
            const histBefore = (await historyList()).length;
            const res1 = await invoke(a, "data.apply", {
              rdb,
              requestId: reqId,
              dataChanges: snap.changes,
            });
            assert.equal(res1.state, "applied");
            assert.ok(res1.history?.id);

            assert.deepEqual(await rowsOf("s1o_orgs_v2"), [
              { id: "202", name: "UpdMe" },
            ]);
            assert.deepEqual(await rowsOf("s1o_members_v2"), []);
            assert.deepEqual(await rowsOf("s1o_teams"), [
              { id: "20", parent_id: "202", note: "Moved" },
            ]);
            assert.equal((await historyList()).length, histBefore + 1);

            // Idempotent retry with exact same requestId & payload
            const res2 = await invoke(a, "data.apply", {
              rdb,
              requestId: reqId,
              dataChanges: snap.changes,
            });
            assert.equal(res2.state, "applied");
            assert.equal(res2.history?.id, res1.history?.id);
            assert.equal((await historyList()).length, histBefore + 1);
          } finally {
            await invoke(a, "rdb.update", {
              rdbId: rdb,
              require_review: true,
            });
          }
        },
      );

      // =====================================================================
      // S2: FK column itself renamed (child FK col & parent referenced PK col)
      //     + cascaded child values, conflict classification under new FK col,
      //     Merge, History, Revert
      // =====================================================================
      await t.test(
        "S2: child FK column & parent referenced PK column renamed in PR with cascades and conflict classification",
        async () => {
          await runDdl(`
            create table public.s2_orgs (
              id bigint primary key,
              name text not null
            );
            create table public.s2_members (
              id bigint primary key,
              org_id bigint not null references public.s2_orgs(id) on delete cascade,
              label text not null
            );
            create table public.s2_tickets (
              id bigint primary key,
              org_id bigint references public.s2_orgs(id) on delete set null,
              label text not null
            );
            create table public.s2_teams (
              id bigint primary key,
              org_id bigint not null references public.s2_orgs(id) on update cascade,
              label text not null
            );
            insert into public.s2_orgs values (1, 'One'), (2, 'Two');
            insert into public.s2_members values (10, 1, 'M1');
            insert into public.s2_tickets values (20, 1, 'T1');
            insert into public.s2_teams values (30, 2, 'Team2');
          `);
          const orgsOid = await track("public", "s2_orgs");
          await track("public", "s2_members");
          await track("public", "s2_tickets");
          await track("public", "s2_teams");

          const issue2 = await newIssue("S2 fk col renamed");
          const devA = makeDevice(a, deviceA, issue2);
          const devB = makeDevice(b, deviceB, issue2);

          // A renames parent PK id -> org_pk AND child FK columns org_id -> parent_id!
          await renameColumn(a, devA, issue2, "s2_orgs", "id", "org_pk");
          await renameColumn(
            a,
            devA,
            issue2,
            "s2_members",
            "org_id",
            "parent_id",
          );
          await renameColumn(
            a,
            devA,
            issue2,
            "s2_tickets",
            "org_id",
            "parent_id",
          );
          await renameColumn(
            a,
            devA,
            issue2,
            "s2_teams",
            "org_id",
            "parent_id",
          );
          const pullId = await openPull(
            a,
            issue2,
            "S2 FK col rename PR",
            (await devA.snapshot()).changes,
          );

          // B deletes parent 1 (pk col is org_pk) and updates parent 2 (org_pk: 2 -> 202)
          const del = await editDelete(
            b,
            devB,
            issue2,
            "s2_orgs",
            orgsOid,
            1,
            "org_pk",
          );
          assert.equal(del.changes.length, 3);
          const ticketUpdate = del.changes.find(
            (c) => c.tableName === "s2_tickets",
          );
          assert.deepEqual(ticketUpdate?.after, {
            parent_id: { type: "int8", text: null },
          });
          assert.equal(ticketUpdate?.before?.parent_id?.text, "1");

          const upd = await editUpdate(
            b,
            devB,
            issue2,
            "s2_orgs",
            orgsOid,
            2,
            { org_pk: "202" },
            "org_pk",
          );
          assert.equal(upd.changes.length, 2);
          const teamUpdate = upd.changes.find(
            (c) => c.tableName === "s2_teams",
          );
          assert.deepEqual(teamUpdate?.after, {
            parent_id: { type: "int8", text: "202" },
          });
          assert.equal(teamUpdate?.before?.parent_id?.text, "2");

          await invoke(b, "pullRequest.addDataChanges", {
            pullRequestId: pullId,
            requestId: postId(),
            dataChanges: (await devB.snapshot()).changes,
          });

          // Verify zero conflicts initially
          const checkClean = await invoke(a, "pullRequest.checkData", {
            pullRequestId: pullId,
          });
          for (const tgt of checkClean.databases[0].targets) {
            assert.equal(tgt.conflictCount, 0);
          }

          // Check conflict classification if original s2_teams.org_id is concurrently edited on a separate test table:
          // Here let's verify clean merge + PG state + Revert first!
          await approve(pullId, 2, b);
          const merged = await invoke(a, "pullRequest.merge", {
            pullRequestId: pullId,
            expectedDataVersion: 2,
          });
          assert.equal(merged.state, "merged");

          assert.deepEqual(await rowsOf("s2_orgs", "org_pk"), [
            { org_pk: "202", name: "Two" },
          ]);
          assert.deepEqual(await rowsOf("s2_members"), []);
          assert.deepEqual(await rowsOf("s2_tickets"), [
            { id: "20", parent_id: null, label: "T1" },
          ]);
          assert.deepEqual(await rowsOf("s2_teams"), [
            { id: "30", parent_id: "202", label: "Team2" },
          ]);

          // Revert the merged History entry -> restores parent 1, member 10, ticket 20 (parent_id=1), parent 2 (org_pk=2), team 30 (parent_id=2)
          const entry = (await historyList("s2_teams"))[0];
          const revIssue = await newIssue("S2 revert");
          const revDev = makeDevice(a, deviceA, revIssue);
          const rev = await invoke(a, "dataHistory.revert", {
            id: entry.id,
            branch: revIssue,
            local_changes: [],
          });
          assert.equal(rev.conflicts.length, 4); // 4 column renames
          assert.equal(rev.changes.length, 5); // 5 row edits
          await revDev.record(rev.changes);
          const revPull = await openPull(
            a,
            revIssue,
            "S2 Revert PR",
            (await revDev.snapshot()).changes,
          );
          await approve(revPull, 1, b);
          const revMerged = await invoke(b, "pullRequest.merge", {
            pullRequestId: revPull,
            expectedDataVersion: 1,
          });
          assert.equal(revMerged.state, "merged");
          assert.deepEqual(await rowsOf("s2_orgs", "org_pk"), [
            { org_pk: "1", name: "One" },
            { org_pk: "2", name: "Two" },
          ]);
          assert.deepEqual(await rowsOf("s2_members"), [
            { id: "10", parent_id: "1", label: "M1" },
          ]);
          assert.deepEqual(await rowsOf("s2_tickets"), [
            { id: "20", parent_id: "1", label: "T1" },
          ]);
          assert.deepEqual(await rowsOf("s2_teams"), [
            { id: "30", parent_id: "2", label: "Team2" },
          ]);

          // Also verify conflict classification when renamed FK column conflicts with original change
          await runDdl(`
            create table public.s2c_orgs (id bigint primary key, name text not null);
            create table public.s2c_teams (
              id bigint primary key,
              org_id bigint not null references public.s2c_orgs(id) on update cascade,
              label text not null
            );
            insert into public.s2c_orgs values (1, 'A'), (2, 'B');
            insert into public.s2c_teams values (10, 1, 'T1');
          `);
          const s2cOrgsOid = await track("public", "s2c_orgs");
          await track("public", "s2c_teams");
          const issue2c = await newIssue("S2c FK conflict class");
          const devA2c = makeDevice(a, deviceA, issue2c);
          const devB2c = makeDevice(b, deviceB, issue2c);
          await renameColumn(
            a,
            devA2c,
            issue2c,
            "s2c_teams",
            "org_id",
            "parent_id",
          );
          const pull2c = await openPull(
            a,
            issue2c,
            "S2c PR",
            (await devA2c.snapshot()).changes,
          );
          await editUpdate(b, devB2c, issue2c, "s2c_orgs", s2cOrgsOid, 1, {
            id: "101",
          });
          await invoke(b, "pullRequest.addDataChanges", {
            pullRequestId: pull2c,
            requestId: postId(),
            dataChanges: (await devB2c.snapshot()).changes,
          });
          // Concurrently change s2c_teams.org_id in original PG (1 -> 2)
          await runDdl(`update public.s2c_teams set org_id = 2 where id = 10`);
          const diff2c = await invoke(a, "dataDiff.get", {
            pullRequestId: pull2c,
            rdb,
            schema: "public",
            table: "s2c_teams",
            includeRenames: true,
            includeConflicts: true,
          });
          assert.equal(diff2c.conflicts.length, 1);
          assert.equal(diff2c.conflicts[0].kind, "update_update");
          assert.equal(diff2c.conflicts[0].columns[0]?.name, "parent_id");
          assert.equal(diff2c.conflicts[0].columns[0]?.recorded?.text, "1");
          assert.equal(diff2c.conflicts[0].columns[0]?.current?.text, "2");
          assert.equal(
            diff2c.conflicts[0].columns[0]?.pullRequest?.text,
            "101",
          );
        },
      );

      // =====================================================================
      // S3: Single PR combining already-supported structure edits + cascading
      //     row edits + reverse-order physical/branch column mapping + P-283
      //     a1~a8 sequential changes
      // =====================================================================
      await t.test(
        "S3: single PR combining supported structure edits + cascades, reverse-order apply-row mapping, and P-283 a1~a8 stacks",
        async () => {
          // S3-A: Single PR combining table rename, constrained addColumn + index edits + user edit, FK col rename, col drop + cascades
          await runDdl(`
            create table public.s3a_orgs (
              id bigint primary key,
              name text not null
            );
            create table public.s3a_members (
              id bigint primary key,
              org_id bigint not null references public.s3a_orgs(id) on delete cascade,
              label text not null
            );
            create table public.s3a_teams (
              id bigint primary key,
              org_id bigint not null references public.s3a_orgs(id) on update cascade,
              label text not null
            );
            create index s3a_teams_label_idx on public.s3a_teams using btree (label);
            create table public.s3a_tickets (
              id bigint primary key,
              org_id bigint references public.s3a_orgs(id) on delete set null,
              legacy text not null
            );
            insert into public.s3a_orgs values (1, 'DelOrg'), (2, 'UpdOrg');
            insert into public.s3a_members values (10, 1, 'M1');
            insert into public.s3a_teams values (20, 2, 'Core');
            insert into public.s3a_tickets values (30, 1, 'old');
          `);
          const orgsOid = await track("public", "s3a_orgs");
          await track("public", "s3a_members");
          const teamsOid = await track("public", "s3a_teams");
          await track("public", "s3a_tickets");

          const issue3a = await newIssue("S3a combined PR");
          const devA = makeDevice(a, deviceA, issue3a);

          // Single member records all supported structure changes across distinct tables + cascades in one PR
          await renameTable(a, devA, issue3a, "s3a_orgs", "s3a_orgs_v2");
          await renameTable(a, devA, issue3a, "s3a_members", "s3a_members_v2");
          await dropColumn(a, devA, issue3a, "s3a_tickets", "legacy");
          await devA.record(
            (
              await invoke(a, "index.drop", {
                rdb,
                branch: issue3a,
                local_changes: (await devA.snapshot()).changes,
                schema: "public",
                table: "s3a_teams",
                index: "s3a_teams_label_idx",
              })
            ).changes,
          );
          await addColumn(a, devA, issue3a, "s3a_teams", {
            name: "status",
            type: "text",
            nullable: false,
            defaultValue: "'new'",
          });
          await devA.record(
            (
              await invoke(a, "index.create", {
                rdb,
                branch: issue3a,
                local_changes: (await devA.snapshot()).changes,
                schema: "public",
                table: "s3a_teams",
                index: "s3a_teams_status_idx",
                columns: ["status"],
              })
            ).changes,
          );
          // Child user edit on added column BEFORE parent PK ON UPDATE CASCADE
          await editUpdate(a, devA, issue3a, "s3a_teams", teamsOid, 20, {
            status: "vip",
          });
          await editDelete(a, devA, issue3a, "s3a_orgs_v2", orgsOid, 1);
          await editUpdate(a, devA, issue3a, "s3a_orgs_v2", orgsOid, 2, {
            id: "202",
          });

          const pull3a = await openPull(
            a,
            issue3a,
            "S3a Combined PR",
            (await devA.snapshot()).changes,
          );
          const check3a = await invoke(b, "pullRequest.checkData", {
            pullRequestId: pull3a,
          });
          for (const tgt of check3a.databases[0].targets) {
            assert.equal(tgt.conflictCount, 0);
          }
          await approve(pull3a, 1, b);
          const merged3a = await invoke(b, "pullRequest.merge", {
            pullRequestId: pull3a,
            expectedDataVersion: 1,
          });
          assert.equal(merged3a.state, "merged");

          assert.deepEqual(await rowsOf("s3a_orgs_v2"), [
            { id: "202", name: "UpdOrg" },
          ]);
          assert.deepEqual(await rowsOf("s3a_members_v2"), []);
          assert.deepEqual(await rowsOf("s3a_tickets"), [
            { id: "30", org_id: null },
          ]);
          assert.deepEqual(await rowsOf("s3a_teams"), [
            { id: "20", org_id: "202", label: "Core", status: "vip" },
          ]);

          // S3-B: Reverse-order batch in apply-row (parent ON UPDATE CASCADE at idx 0,
          // child FK column rename org_id -> parent_id at idx 1, folded child update at idx 2)
          await runDdl(`
            create table public.s3b_orgs (id bigint primary key, name text not null);
            create table public.s3b_teams (
              id bigint primary key,
              org_id bigint not null references public.s3b_orgs(id) on update cascade,
              label text not null
            );
            insert into public.s3b_orgs values (1, 'Org1');
            insert into public.s3b_teams values (10, 1, 'Core');
          `);
          const s3bOrgsOid = await track("public", "s3b_orgs");
          await track("public", "s3b_teams");

          const iss3bA = await newIssue("S3b rev cascade A");
          const iss3bB = await newIssue("S3b rev cascade B");
          const dev3bA = makeDevice(a, deviceA, iss3bA);
          const dev3bB = makeDevice(b, deviceB, iss3bB);
          const cascUpd = await editUpdate(
            a,
            dev3bA,
            iss3bA,
            "s3b_orgs",
            s3bOrgsOid,
            1,
            { id: "101" },
          );
          const fkRename = await renameColumn(
            b,
            dev3bB,
            iss3bB,
            "s3b_teams",
            "org_id",
            "parent_id",
          );
          const snap3bA = (await dev3bA.snapshot()).changes;
          const snap3bB = (await dev3bB.snapshot()).changes;
          const parentUpdateChange = snap3bA.find(
            (c) => c.tableName === "s3b_orgs",
          );
          const childUpdateOrig = snap3bA.find(
            (c) => c.tableName === "s3b_teams",
          );
          const renameChange = snap3bB[0];
          assert.ok(cascUpd.changes.length === 2);
          assert.ok(fkRename.length === 1);
          assert.ok(parentUpdateChange && childUpdateOrig && renameChange);

          // Construct a batch where parent UPDATE precedes child FK rename,
          // and child's folded UPDATE (under new col name parent_id + label edit) comes AFTER rename!
          const childUpdateAfterRename = {
            ...childUpdateOrig,
            seq: 3,
            before: {
              id: childUpdateOrig.before.id,
              parent_id: childUpdateOrig.before.org_id,
              label: childUpdateOrig.before.label,
            },
            after: {
              parent_id: childUpdateOrig.after.org_id,
              label: { type: "text", text: "Core-Renamed" },
            },
          };
          const reverseBatch = [
            { ...parentUpdateChange, seq: 1 },
            { ...renameChange, seq: 2 },
            childUpdateAfterRename,
          ];
          const scope = { workspaceId: rdb, rdbId: rdb, memberId: a.id };
          const baselines = new Map();
          await requests.run({ ...a.state, sessionId: "test-session" }, () =>
            db.transaction(async (tx) => {
              const cascade = createCascadeApplyContext(reverseBatch);
              for (const [idx, ch] of reverseBatch.entries()) {
                cascade.advance(idx);
                if (ch.op === "structure") {
                  await applyStructureChange(
                    { db: tx, actor: { workspaceId: rdb, memberId: a.id } },
                    scope,
                    ch,
                    reverseBatch,
                    baselines,
                  );
                } else {
                  const res = await applyWitnessedChange(
                    tx,
                    scope,
                    ch,
                    cascade.ctx,
                  );
                  assert.equal(res, "applied");
                }
              }
              cascade.assertDrained();
            }),
          );
          assert.deepEqual(await rowsOf("s3b_orgs"), [
            { id: "101", name: "Org1" },
          ]);
          assert.deepEqual(await rowsOf("s3b_teams"), [
            { id: "10", parent_id: "101", label: "Core-Renamed" },
          ]);

          // S3-C: Record both edits for each supported table, column and schema sequence.
          await runDdl(`
            create schema s3c_sch;
            create table public.s3c_t (id bigint primary key, label text not null, legacy text not null);
            create table s3c_sch.s3c_st (id bigint primary key, label text not null);
            insert into public.s3c_t values (1, 'a', 'old');
            insert into s3c_sch.s3c_st values (1, 'a');
          `);
          await track("public", "s3c_t");
          await track("s3c_sch", "s3c_st");

          const checkAllowed = async (label, fn) => {
            const count = await fn();
            assert.equal(count, 2, `${label} should record 2 stacked changes`);
          };
          await checkAllowed("a1", async () => {
            const iss = await newIssue("a1");
            const d = makeDevice(a, deviceA, iss);
            await addColumn(a, d, iss, "s3c_t", {
              name: "extra",
              type: "text",
              nullable: true,
              defaultValue: "",
            });
            await renameColumn(a, d, iss, "s3c_t", "label", "title");
            return (await d.snapshot()).changes.length;
          });
          await checkAllowed("a2", async () => {
            const iss = await newIssue("a2");
            const d = makeDevice(a, deviceA, iss);
            await addColumn(a, d, iss, "s3c_t", {
              name: "extra",
              type: "text",
              nullable: true,
              defaultValue: "",
            });
            await dropColumn(a, d, iss, "s3c_t", "legacy");
            return (await d.snapshot()).changes.length;
          });
          await checkAllowed("a3", async () => {
            const iss = await newIssue("a3");
            const d = makeDevice(a, deviceA, iss);
            await renameTable(a, d, iss, "s3c_t", "s3c_t_v2");
            await addColumn(a, d, iss, "s3c_t_v2", {
              name: "extra",
              type: "text",
              nullable: true,
              defaultValue: "",
            });
            return (await d.snapshot()).changes.length;
          });
          await checkAllowed("a4", async () => {
            const iss = await newIssue("a4");
            const d = makeDevice(a, deviceA, iss);
            await renameColumn(a, d, iss, "s3c_t", "label", "title");
            await addColumn(a, d, iss, "s3c_t", {
              name: "extra",
              type: "text",
              nullable: true,
              defaultValue: "",
            });
            return (await d.snapshot()).changes.length;
          });
          await checkAllowed("a5", async () => {
            const iss = await newIssue("a5");
            const d = makeDevice(a, deviceA, iss);
            await dropColumn(a, d, iss, "s3c_t", "legacy");
            await addColumn(a, d, iss, "s3c_t", {
              name: "extra",
              type: "text",
              nullable: true,
              defaultValue: "",
            });
            return (await d.snapshot()).changes.length;
          });
          await checkAllowed("a6", async () => {
            const iss = await newIssue("a6");
            const d = makeDevice(a, deviceA, iss);
            const sr = await invoke(a, "schema.rename", {
              rdb,
              branch: iss,
              schema: "s3c_sch",
              newName: "s3c_sch_v2",
              local_changes: [],
            });
            await d.record(sr.changes);
            const next = await invoke(a, "table.alter", {
              rdb,
              branch: iss,
              schema: "s3c_sch_v2",
              table: "s3c_st",
              addColumn: {
                name: "extra",
                type: "text",
                nullable: true,
                defaultValue: "",
              },
              local_changes: (await d.snapshot()).changes,
            });
            await d.record(next.changes);
            return (await d.snapshot()).changes.length;
          });
          await checkAllowed("a7", async () => {
            const iss = await newIssue("a7");
            const d = makeDevice(a, deviceA, iss);
            await addColumn(a, d, iss, "s3c_t", {
              name: "extra",
              type: "text",
              nullable: true,
              defaultValue: "",
            });
            await renameTable(a, d, iss, "s3c_t", "s3c_t_v2");
            return (await d.snapshot()).changes.length;
          });
          await checkAllowed("a8", async () => {
            const iss = await newIssue("a8");
            const d = makeDevice(a, deviceA, iss);
            const add = await invoke(a, "table.alter", {
              rdb,
              branch: iss,
              schema: "s3c_sch",
              table: "s3c_st",
              addColumn: {
                name: "extra",
                type: "text",
                nullable: true,
                defaultValue: "",
              },
              local_changes: [],
            });
            await d.record(add.changes);
            const next = await invoke(a, "schema.rename", {
              rdb,
              branch: iss,
              schema: "s3c_sch",
              newName: "s3c_sch_v2",
              local_changes: (await d.snapshot()).changes,
            });
            await d.record(next.changes);
            return (await d.snapshot()).changes.length;
          });
        },
      );

      // =====================================================================
      // S4: Concurrency & adversarial controls — zero partial apply
      //     (a) Concurrent child INSERT (DELETE CASCADE & UPDATE CASCADE)
      //     (b) Concurrent child UPDATE
      //     (c) Same-name table replacement (new OID)
      //     (d) Row delete + re-insert with identical key & values
      // =====================================================================
      await t.test(
        "S4: concurrent child insert/update, table replacement, and identical-value reinsert rejected with zero partial apply",
        async () => {
          const setupS4 = async (prefix) => {
            await runDdl(`
              create table public.${prefix}_orgs (
                id bigint primary key,
                name text not null
              );
              create table public.${prefix}_members (
                id bigint primary key,
                org_id bigint not null references public.${prefix}_orgs(id) on delete cascade on update cascade,
                label text not null
              );
              insert into public.${prefix}_orgs values (1, 'Org1'), (2, 'Org2');
              insert into public.${prefix}_members values (10, 1, 'M1'), (20, 2, 'M2');
            `);
            const orgsOid = await track("public", `${prefix}_orgs`);
            await track("public", `${prefix}_members`);

            const iss = await newIssue(`S4 ${prefix}`);
            const dA = makeDevice(a, deviceA, iss);
            const dB = makeDevice(b, deviceB, iss);
            await renameTable(
              a,
              dA,
              iss,
              `${prefix}_orgs`,
              `${prefix}_orgs_v2`,
            );
            await renameColumn(
              a,
              dA,
              iss,
              `${prefix}_members`,
              "org_id",
              "parent_id",
            );
            const pullId = await openPull(
              a,
              iss,
              `S4 ${prefix} PR`,
              (await dA.snapshot()).changes,
            );
            await editDelete(b, dB, iss, `${prefix}_orgs_v2`, orgsOid, 1);
            await editUpdate(b, dB, iss, `${prefix}_orgs_v2`, orgsOid, 2, {
              id: "202",
            });
            await invoke(b, "pullRequest.addDataChanges", {
              pullRequestId: pullId,
              requestId: postId(),
              dataChanges: (await dB.snapshot()).changes,
            });
            await approve(pullId, 2, b);
            return { pullId, orgsOid };
          };

          const assertZeroPartialApply = async (prefix, histBefore) => {
            // Original table names and columns must be intact (no partial rename!)
            const [origExists] = await pg`
              select to_regclass(${`public.${prefix}_orgs`}) is not null as orig,
                     to_regclass(${`public.${prefix}_orgs_v2`}) is not null as renamed`;
            assert.equal(origExists.orig, true);
            assert.equal(origExists.renamed, false);
            assert.deepEqual(await columnsOf(`${prefix}_members`), [
              "id",
              "org_id",
              "label",
            ]);
            assert.equal((await historyList()).length, histBefore);
          };

          // S4a-1: Concurrent child INSERT referencing deleted parent 1
          {
            const { pullId } = await setupS4("s4a1");
            const histBefore = (await historyList()).length;
            await runDdl(
              `insert into public.s4a1_members values (11, 1, 'SneakyNew')`,
            );
            const chk = await invoke(a, "pullRequest.checkData", {
              pullRequestId: pullId,
            });
            assert.ok(
              chk.databases[0].targets.some((t) => t.conflictCount > 0),
            );
            await assert.rejects(
              () =>
                invoke(a, "pullRequest.merge", {
                  pullRequestId: pullId,
                  expectedDataVersion: 2,
                }),
              { code: "not_mergeable" },
            );
            await assertZeroPartialApply("s4a1", histBefore);
            assert.deepEqual(await rowsOf("s4a1_orgs"), [
              { id: "1", name: "Org1" },
              { id: "2", name: "Org2" },
            ]);
            assert.deepEqual(await rowsOf("s4a1_members"), [
              { id: "10", org_id: "1", label: "M1" },
              { id: "11", org_id: "1", label: "SneakyNew" },
              { id: "20", org_id: "2", label: "M2" },
            ]);
          }

          // S4a-2: Concurrent child INSERT referencing updated parent 2 (ON UPDATE CASCADE)
          {
            const { pullId } = await setupS4("s4a2");
            const histBefore = (await historyList()).length;
            await runDdl(
              `insert into public.s4a2_members values (21, 2, 'SneakyNew2')`,
            );
            const chk = await invoke(a, "pullRequest.checkData", {
              pullRequestId: pullId,
            });
            assert.ok(
              chk.databases[0].targets.some((t) => t.conflictCount > 0),
            );
            await assert.rejects(
              () =>
                invoke(a, "pullRequest.merge", {
                  pullRequestId: pullId,
                  expectedDataVersion: 2,
                }),
              { code: "not_mergeable" },
            );
            await assertZeroPartialApply("s4a2", histBefore);
            assert.deepEqual(await rowsOf("s4a2_orgs"), [
              { id: "1", name: "Org1" },
              { id: "2", name: "Org2" },
            ]);
            assert.deepEqual(await rowsOf("s4a2_members"), [
              { id: "10", org_id: "1", label: "M1" },
              { id: "20", org_id: "2", label: "M2" },
              { id: "21", org_id: "2", label: "SneakyNew2" },
            ]);
          }

          // S4b: Concurrent child UPDATE on original row 10
          {
            const { pullId } = await setupS4("s4b");
            const histBefore = (await historyList()).length;
            await runDdl(
              `update public.s4b_members set label = 'M1-live' where id = 10`,
            );
            const chk = await invoke(a, "pullRequest.checkData", {
              pullRequestId: pullId,
            });
            assert.ok(
              chk.databases[0].targets.some((t) => t.conflictCount > 0),
            );
            await assert.rejects(
              () =>
                invoke(a, "pullRequest.merge", {
                  pullRequestId: pullId,
                  expectedDataVersion: 2,
                }),
              { code: "not_mergeable" },
            );
            await assertZeroPartialApply("s4b", histBefore);
            assert.deepEqual(await rowsOf("s4b_members"), [
              { id: "10", org_id: "1", label: "M1-live" },
              { id: "20", org_id: "2", label: "M2" },
            ]);
          }

          // S4c: Same-name child table replacement (DROP + CREATE with new OID)
          {
            const { pullId } = await setupS4("s4c");
            const histBefore = (await historyList()).length;
            await runDdl(`
              drop table public.s4c_members;
              create table public.s4c_members (
                id bigint primary key,
                org_id bigint not null references public.s4c_orgs(id) on delete cascade on update cascade,
                label text not null
              );
              insert into public.s4c_members values (10, 1, 'M1'), (20, 2, 'M2');
            `);
            await track("public", "s4c_members");
            const chk = await invoke(a, "pullRequest.checkData", {
              pullRequestId: pullId,
            });
            assert.ok(
              chk.databases[0].targets.some((t) => t.conflictCount > 0),
            );
            await assert.rejects(
              () =>
                invoke(a, "pullRequest.merge", {
                  pullRequestId: pullId,
                  expectedDataVersion: 2,
                }),
              { code: "not_mergeable" },
            );
            await assertZeroPartialApply("s4c", histBefore);
            assert.deepEqual(await rowsOf("s4c_orgs"), [
              { id: "1", name: "Org1" },
              { id: "2", name: "Org2" },
            ]);
          }

          // S4d: Original child row DELETE + re-INSERT with identical key & values
          {
            const { pullId } = await setupS4("s4d");
            const histBefore = (await historyList()).length;
            await runDdl(`
              delete from public.s4d_members where id = 20;
              insert into public.s4d_members values (20, 2, 'M2');
            `);
            const diff = await invoke(a, "dataDiff.get", {
              pullRequestId: pullId,
              rdb,
              schema: "public",
              table: "s4d_members",
              includeRenames: true,
              includeConflicts: true,
            });
            assert.ok(
              diff.conflicts.some((c) => c.kind === "identity_unverified"),
            );
            await assert.rejects(
              () =>
                invoke(a, "pullRequest.merge", {
                  pullRequestId: pullId,
                  expectedDataVersion: 2,
                }),
              { code: "not_mergeable" },
            );
            await assertZeroPartialApply("s4d", histBefore);
            assert.deepEqual(await rowsOf("s4d_orgs"), [
              { id: "1", name: "Org1" },
              { id: "2", name: "Org2" },
            ]);
            assert.deepEqual(await rowsOf("s4d_members"), [
              { id: "10", org_id: "1", label: "M1" },
              { id: "20", org_id: "2", label: "M2" },
            ]);
          }

          // S4e: Original Direct Apply (`require_review: false`) concurrent child INSERT -> conflicts, zero partial apply
          await invoke(a, "rdb.update", {
            rdbId: rdb,
            require_review: false,
          });
          try {
            await runDdl(`
              create table public.s4e_orgs (id bigint primary key, name text not null);
              create table public.s4e_members (
                id bigint primary key,
                org_id bigint not null references public.s4e_orgs(id) on delete cascade,
                label text not null
              );
              insert into public.s4e_orgs values (1, 'Org1');
              insert into public.s4e_members values (10, 1, 'M1');
            `);
            const orgsOid = await track("public", "s4e_orgs");
            await track("public", "s4e_members");
            const devOrig = makeDevice(a, deviceA, "original");
            await renameTable(
              a,
              devOrig,
              "original",
              "s4e_orgs",
              "s4e_orgs_v2",
            );
            await renameColumn(
              a,
              devOrig,
              "original",
              "s4e_members",
              "org_id",
              "parent_id",
            );
            await editDelete(a, devOrig, "original", "s4e_orgs_v2", orgsOid, 1);
            const snap = await devOrig.snapshot();
            // Insert sneaky child row before data.apply
            await runDdl(
              `insert into public.s4e_members values (11, 1, 'Sneaky')`,
            );
            const histBefore = (await historyList()).length;
            const applyRes = await invoke(a, "data.apply", {
              rdb,
              requestId: postId(),
              dataChanges: snap.changes,
            });
            assert.equal(applyRes.state, "conflicts");
            await assertZeroPartialApply("s4e", histBefore);
            assert.deepEqual(await rowsOf("s4e_orgs"), [
              { id: "1", name: "Org1" },
            ]);
            assert.deepEqual(await rowsOf("s4e_members"), [
              { id: "10", org_id: "1", label: "M1" },
              { id: "11", org_id: "1", label: "Sneaky" },
            ]);
          } finally {
            await invoke(a, "rdb.update", {
              rdbId: rdb,
              require_review: true,
            });
          }
        },
      );
    },
  );
});
