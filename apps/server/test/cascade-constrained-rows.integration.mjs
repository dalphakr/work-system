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
import { postId } from "../../../apps/local/src/post-id.ts";
import { Runtime } from "../../../apps/local/src/runtime.ts";
import { exerciseRowPreview } from "./row-preview.fixture.mjs";

// Cross-feature integration acceptance for P-284 (FK cascading row changes)
// combined with P-283 & #2061 (constrained column additions + index create/drop)
// across Issue PR, Diff, Merge, History, Revert, Original Direct Apply + retry,
// and negative concurrency conflict controls (zero partial apply).
test("P-284 x P-283/#2061: combines constrained column adds, index edits, user edits, and FK cascades across PR, Revert, Direct Apply, and conflict controls", async (t) => {
  const dirA = await mkdtemp(join(tmpdir(), "ccr-a-"));
  const oldLocalDir = process.env.WORK_SYSTEM_LOCAL_DATA_DIR;
  let deviceA;
  t.after(async () => {
    deviceA?.close();
    if (oldLocalDir === undefined)
      delete process.env.WORK_SYSTEM_LOCAL_DATA_DIR;
    else process.env.WORK_SYSTEM_LOCAL_DATA_DIR = oldLocalDir;
    await rm(dirA, { recursive: true, force: true });
  });

  await exerciseRowPreview(
    t,
    async ({ memberId, workspaceId, serverOrigin, sessionCookie }) => {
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

      let issueNum = 70;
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

      const columnsOf = async (table) =>
        Array.from(
          await pg`select attname as name, format_type(atttypid,atttypmod) as type, attnotnull as notnull, pg_get_expr(adbin,adrelid) as def
            from pg_attribute left join pg_attrdef on adrelid=attrelid and adnum=attnum
            where attrelid=${`public.${table}`}::regclass and attnum>0 and not attisdropped order by attnum`,
          (r) => ({
            name: r.name,
            type: r.type,
            notnull: r.notnull,
            def: r.def,
          }),
        );

      const indexesOf = async (table) =>
        Array.from(
          await pg`select idx.relname as name,
            array(select a.attname::text from unnest(i.indkey) with ordinality k(n,ord)
              join pg_attribute a on a.attrelid=i.indrelid and a.attnum=k.n order by k.ord) as cols
            from pg_index i join pg_class idx on idx.oid=i.indexrelid
            where i.indrelid=${`public.${table}`}::regclass and not i.indisprimary
              and not exists(select from pg_constraint k where k.conindid=idx.oid)
            order by idx.relname`,
          (r) => ({ name: r.name, cols: r.cols }),
        );

      const rowsOf = async (table) =>
        Array.from(
          await pg.unsafe(`select * from public.${table} order by id`),
        );

      const historyList = async (table) =>
        (
          await invoke(b, "dataHistory.list", {
            rdb,
            ...(table ? { schema: "public", table } : {}),
          })
        ).items;

      const openPull = async (issueId, title, changes) => {
        const pullId = postId();
        await invoke(a, "thread.create", {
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

      const beginAndUpdate = async (
        who,
        dev,
        targetBranch,
        table,
        relationOid,
        idVal,
        values,
      ) => {
        const local_changes = (await dev.snapshot()).changes;
        const row_key = {
          kind: "primary",
          columns: [{ name: "id", type: "int8" }],
          oldValues: [{ type: "int8", text: String(idVal) }],
        };
        const obs = await invoke(who, "row.beginEdit", {
          rdb,
          branch: targetBranch,
          schema: "public",
          table,
          relationOid,
          row_key,
          local_changes,
        });
        const upd = await invoke(who, "row.update", {
          rdb,
          branch: targetBranch,
          schema: "public",
          table,
          relationOid,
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

      const beginAndDelete = async (
        who,
        dev,
        targetBranch,
        table,
        relationOid,
        idVal,
      ) => {
        const local_changes = (await dev.snapshot()).changes;
        const row_key = {
          kind: "primary",
          columns: [{ name: "id", type: "int8" }],
          oldValues: [{ type: "int8", text: String(idVal) }],
        };
        const obs = await invoke(who, "row.beginEdit", {
          rdb,
          branch: targetBranch,
          schema: "public",
          table,
          relationOid,
          row_key,
          local_changes,
        });
        const del = await invoke(who, "row.delete", {
          rdb,
          branch: targetBranch,
          schema: "public",
          table,
          relationOid,
          row_key,
          originalRowId: obs.originalRowId,
          insertChangeId: obs.insertChangeId,
          before: obs.before,
          local_changes,
        });
        await dev.record(del.changes);
        return del;
      };

      // =====================================================================
      // C1: Issue PR — child index.drop + addColumn(NN+DEF) + index.create
      //     + child user edit + parent PK ON UPDATE CASCADE
      //     -> Bundle selection -> B Diff/Approve/Merge -> History -> Revert
      // =====================================================================
      await pg.begin(async (c) => {
        await c`set local role ws_sql_writer`;
        await c.unsafe(`
          create table public.c1_orgs (
            id bigint primary key,
            name text not null
          );
          create table public.c1_teams (
            id bigint primary key,
            org_id bigint not null references public.c1_orgs(id) on update cascade on delete cascade,
            label text not null
          );
          create table public.c1_notes (
            id bigint primary key,
            body text not null
          );
          insert into public.c1_orgs values (1, 'Org One'), (2, 'Org Two');
          insert into public.c1_teams values
            (1, 1, 'Core'),
            (2, 1, 'Beta'),
            (3, 2, 'Other');
          insert into public.c1_notes values (1, 'keep me local');
          create index c1_teams_label_idx on public.c1_teams using btree (label);
        `);
      });
      const c1OrgsOid = await track("public", "c1_orgs");
      const c1TeamsOid = await track("public", "c1_teams");
      const c1NotesOid = await track("public", "c1_notes");

      const dev1 = makeDevice(a, deviceA, branch);
      const histBeforeC1 = (await historyList()).length;

      // 1) Drop existing index on child
      await dev1.record(
        (
          await invoke(a, "index.drop", {
            rdb,
            branch,
            local_changes: (await dev1.snapshot()).changes,
            schema: "public",
            table: "c1_teams",
            index: "c1_teams_label_idx",
          })
        ).changes,
      );
      // 2) Add NOT NULL + constant DEFAULT column on child
      await dev1.record(
        (
          await invoke(a, "table.alter", {
            rdb,
            branch,
            local_changes: (await dev1.snapshot()).changes,
            schema: "public",
            table: "c1_teams",
            addColumn: {
              name: "status",
              type: "text",
              nullable: false,
              defaultValue: "'new'",
            },
          })
        ).changes,
      );
      // 3) Create new ordinary index referencing the added column
      await dev1.record(
        (
          await invoke(a, "index.create", {
            rdb,
            branch,
            local_changes: (await dev1.snapshot()).changes,
            schema: "public",
            table: "c1_teams",
            index: "c1_teams_status_idx",
            columns: ["status", "label"],
          })
        ).changes,
      );
      // 4) User edits child row 1 (both existing label and added status column)
      await beginAndUpdate(a, dev1, branch, "c1_teams", c1TeamsOid, 1, {
        label: "Core-V2",
        status: "vip",
      });
      // 5) Unrelated table edit
      await beginAndUpdate(a, dev1, branch, "c1_notes", c1NotesOid, 1, {
        body: "stay on device",
      });
      // 6) Parent PK update (1 -> 101) cascades to c1_teams rows 1 & 2, folding with user edit on row 1
      const c1Casc = await beginAndUpdate(
        a,
        dev1,
        branch,
        "c1_orgs",
        c1OrgsOid,
        1,
        { id: "101" },
      );
      assert.equal(c1Casc.changes.length, 3, "parent + 2 child rows cascaded");

      // Check branch projection on c1_teams shows new column, user edit, AND cascaded org_id=101
      const c1BranchRows = await invoke(a, "table.rows", {
        rdb,
        branch,
        schema: "public",
        table: "c1_teams",
        local_changes: (await dev1.snapshot()).changes,
      });
      const c1Team1Proj = c1BranchRows.rows.find((r) => r.values.id === "1");
      assert.equal(c1Team1Proj?.values.org_id, "101");
      assert.equal(c1Team1Proj?.values.label, "Core-V2");
      assert.equal(c1Team1Proj?.values.status, "vip");
      const c1Team2Proj = c1BranchRows.rows.find((r) => r.values.id === "2");
      assert.equal(c1Team2Proj?.values.org_id, "101");
      assert.equal(c1Team2Proj?.values.status, "new");

      // Verify target bundling: parent + child (including structure edits) toggle together; notes stays independent
      const snap1 = await dev1.snapshot();
      const orgsTarget = snap1.changes.find(
        (c) => c.tableName === "c1_orgs",
      ).targetId;
      const teamsTarget = snap1.changes.find(
        (c) => c.tableName === "c1_teams",
      ).targetId;
      const notesTarget = snap1.changes.find(
        (c) => c.tableName === "c1_notes",
      ).targetId;
      assert.ok(
        snap1.changes
          .filter((c) => c.tableName === "c1_teams")
          .every((c) => c.targetId === teamsTarget),
        "all c1_teams structure + row edits share one targetId",
      );
      const graph1 = deviceTargetSelectionGraph(snap1.changes);
      const excludedOrgs = toggleExcludedTargetSelection(
        [],
        graph1,
        orgsTarget,
        false,
      );
      assert.ok(excludedOrgs.includes(orgsTarget));
      assert.ok(excludedOrgs.includes(teamsTarget));
      assert.ok(!excludedOrgs.includes(notesTarget));
      const reselectedTeams = toggleExcludedTargetSelection(
        excludedOrgs,
        graph1,
        teamsTarget,
        true,
      );
      assert.deepEqual(reselectedTeams, []);
      assert.deepEqual(
        [...expandTargetSelection(snap1.changes, [orgsTarget])].sort(),
        [orgsTarget, teamsTarget].sort(),
      );

      // Upload ONLY the bundled parent+child targets (expanded from orgsTarget)
      const bundledTargetIds = expandTargetSelection(snap1.changes, [
        orgsTarget,
      ]);
      const bundledChanges = snap1.changes.filter((c) =>
        bundledTargetIds.has(c.targetId),
      );
      const pull1 = await openPull(
        branch,
        "C1 structure + ON UPDATE CASCADE",
        bundledChanges,
      );
      await deviceA.command("local.data.discard", {
        ...dev1.scope,
        requestId: postId(),
        baseHash: snap1.hash,
        changes: bundledChanges.map((c) => ({ id: c.id, version: c.version })),
      });
      // Only c1_notes should remain on device
      const afterUpload1 = await dev1.snapshot();
      assert.deepEqual(
        afterUpload1.changes.map((c) => c.tableName),
        ["c1_notes"],
      );

      // Member B inspects PR Diff and checkData
      const totalConflicts = (check) =>
        check.databases.reduce(
          (sum, d) =>
            sum + d.targets.reduce((s, t) => s + (t.conflictCount ?? 0), 0),
          0,
        );
      const check1 = await invoke(b, "pullRequest.checkData", {
        pullRequestId: pull1,
      });
      assert.equal(totalConflicts(check1), 0);
      const diffTeams1 = await invoke(b, "dataDiff.get", {
        pullRequestId: pull1,
        rdb,
        schema: "public",
        table: "c1_teams",
        includeConflicts: true,
        includeColumnAdds: true,
        includeTableIndexes: true,
      });
      assert.equal(diffTeams1.conflicts?.length ?? 0, 0);
      assert.equal(
        diffTeams1.changes.filter((c) => c.op === "structure").length,
        3,
        "index.drop + addColumn + index.create visible in PR Diff",
      );
      assert.equal(
        diffTeams1.changes.filter((c) => c.op === "update").length,
        2,
        "2 cascaded/folded child updates visible in PR Diff",
      );

      await approve(pull1, 1, b);
      const merge1 = await invoke(b, "pullRequest.merge", {
        pullRequestId: pull1,
        expectedDataVersion: 1,
      });
      assert.equal(merge1.state, "merged");
      assert.ok(merge1.applyId);

      // Verify live PG original after merge (each result applied exactly once, user edits preserved)
      assert.deepEqual(
        (await columnsOf("c1_teams")).map((c) => ({
          name: c.name,
          notnull: c.notnull,
          def: c.def,
        })),
        [
          { name: "id", notnull: true, def: null },
          { name: "org_id", notnull: true, def: null },
          { name: "label", notnull: true, def: null },
          { name: "status", notnull: true, def: "'new'::text" },
        ],
      );
      assert.deepEqual(await indexesOf("c1_teams"), [
        { name: "c1_teams_status_idx", cols: ["status", "label"] },
      ]);
      assert.deepEqual(await rowsOf("c1_orgs"), [
        { id: "2", name: "Org Two" },
        { id: "101", name: "Org One" },
      ]);
      assert.deepEqual(await rowsOf("c1_teams"), [
        { id: "1", org_id: "101", label: "Core-V2", status: "vip" },
        { id: "2", org_id: "101", label: "Beta", status: "new" },
        { id: "3", org_id: "2", label: "Other", status: "new" },
      ]);
      assert.deepEqual(await rowsOf("c1_notes"), [
        { id: "1", body: "keep me local" },
      ]);

      // Verify History: +1 RDB entry, 1 entry on c1_orgs, 1 entry on c1_teams
      const histAll1 = await historyList();
      assert.equal(histAll1.length, histBeforeC1 + 1);
      const c1HistEntry = histAll1.find((h) => h.id === merge1.applyId);
      assert.ok(c1HistEntry);
      assert.equal(c1HistEntry.pullRequest?.id, pull1);
      assert.equal((await historyList("c1_orgs")).length, 1);
      assert.equal((await historyList("c1_teams")).length, 1);

      // Revert C1 History entry -> row changes revert cleanly (including user edits on added column!)
      const revertIssue1 = await newIssue("Revert C1");
      const rev1 = await invoke(a, "dataHistory.revert", {
        id: merge1.applyId,
        branch: revertIssue1,
        local_changes: [],
      });
      // 3 row changes (c1_orgs + 2 c1_teams) revert; 3 structure changes (index.drop/addColumn/index.create) are non-revertable conflicts
      assert.equal(rev1.changes.length, 3);
      assert.equal(rev1.conflicts.length, 3);
      const devRev1 = makeDevice(a, deviceA, revertIssue1);
      await devRev1.record(rev1.changes);
      const revPull1 = await openPull(
        revertIssue1,
        "Revert C1 rows",
        (await devRev1.snapshot()).changes,
      );
      await approve(revPull1, 1, b);
      await invoke(b, "pullRequest.merge", {
        pullRequestId: revPull1,
        expectedDataVersion: 1,
      });
      assert.deepEqual(await rowsOf("c1_orgs"), [
        { id: "1", name: "Org One" },
        { id: "2", name: "Org Two" },
      ]);
      assert.deepEqual(await rowsOf("c1_teams"), [
        { id: "1", org_id: "1", label: "Core", status: "new" },
        { id: "2", org_id: "1", label: "Beta", status: "new" },
        { id: "3", org_id: "2", label: "Other", status: "new" },
      ]);

      // =====================================================================
      // C2: Issue PR — child index.drop + addColumn(NN+DEF) + index.create
      //     + user edit + parent DELETE (ON DELETE CASCADE + ON DELETE SET NULL)
      //     -> Merge -> History -> Revert (restores deleted child with new column!)
      // =====================================================================
      await pg.begin(async (c) => {
        await c`set local role ws_sql_writer`;
        await c.unsafe(`
          create table public.c2_orgs (
            id bigint primary key,
            name text not null
          );
          create table public.c2_members (
            id bigint primary key,
            org_id bigint not null references public.c2_orgs(id) on delete cascade,
            role text not null
          );
          create table public.c2_tickets (
            id bigint primary key,
            org_id bigint references public.c2_orgs(id) on delete set null,
            title text not null
          );
          insert into public.c2_orgs values (1, 'Doomed'), (2, 'Safe');
          insert into public.c2_members values (1, 1, 'admin'), (2, 2, 'member');
          insert into public.c2_tickets values (1, 1, 'T1'), (2, 2, 'T2');
          create index c2_members_role_idx on public.c2_members using btree (role);
          create index c2_tickets_title_idx on public.c2_tickets using btree (title);
        `);
      });
      const c2OrgsOid = await track("public", "c2_orgs");
      await track("public", "c2_members");
      const c2TicketsOid = await track("public", "c2_tickets");

      const issue2 = await newIssue("C2 delete cascade + structure");
      const dev2 = makeDevice(a, deviceA, issue2);
      const histBeforeC2 = (await historyList()).length;

      await dev2.record(
        (
          await invoke(a, "index.drop", {
            rdb,
            branch: issue2,
            local_changes: (await dev2.snapshot()).changes,
            schema: "public",
            table: "c2_members",
            index: "c2_members_role_idx",
          })
        ).changes,
      );
      await dev2.record(
        (
          await invoke(a, "table.alter", {
            rdb,
            branch: issue2,
            local_changes: (await dev2.snapshot()).changes,
            schema: "public",
            table: "c2_members",
            addColumn: {
              name: "stage",
              type: "text",
              nullable: false,
              defaultValue: "'open'",
            },
          })
        ).changes,
      );
      await dev2.record(
        (
          await invoke(a, "index.create", {
            rdb,
            branch: issue2,
            local_changes: (await dev2.snapshot()).changes,
            schema: "public",
            table: "c2_members",
            index: "c2_members_stage_idx",
            columns: ["stage"],
          })
        ).changes,
      );
      await dev2.record(
        (
          await invoke(a, "index.drop", {
            rdb,
            branch: issue2,
            local_changes: (await dev2.snapshot()).changes,
            schema: "public",
            table: "c2_tickets",
            index: "c2_tickets_title_idx",
          })
        ).changes,
      );
      await dev2.record(
        (
          await invoke(a, "table.alter", {
            rdb,
            branch: issue2,
            local_changes: (await dev2.snapshot()).changes,
            schema: "public",
            table: "c2_tickets",
            addColumn: {
              name: "priority",
              type: "text",
              nullable: false,
              defaultValue: "'normal'",
            },
          })
        ).changes,
      );
      // User edit on SET NULL child before parent delete
      await beginAndUpdate(a, dev2, issue2, "c2_tickets", c2TicketsOid, 1, {
        priority: "urgent",
      });
      // Delete parent org 1 -> cascades c2_members DELETE (with stage='open' in before!) & c2_tickets SET NULL (preserving priority='urgent'!)
      const c2Del = await beginAndDelete(
        a,
        dev2,
        issue2,
        "c2_orgs",
        c2OrgsOid,
        1,
      );
      assert.equal(c2Del.changes.length, 3);
      const delMember = c2Del.changes.find((c) => c.tableName === "c2_members");
      assert.equal(delMember?.op, "delete");
      assert.equal(delMember?.before?.stage?.text, "open");

      const pull2 = await openPull(
        issue2,
        "C2 delete cascade + structure",
        (await dev2.snapshot()).changes,
      );
      const check2 = await invoke(b, "pullRequest.checkData", {
        pullRequestId: pull2,
      });
      assert.equal(totalConflicts(check2), 0);
      await approve(pull2, 1, b);
      const merge2 = await invoke(b, "pullRequest.merge", {
        pullRequestId: pull2,
        expectedDataVersion: 1,
      });
      assert.equal(merge2.state, "merged");

      assert.deepEqual(await indexesOf("c2_members"), [
        { name: "c2_members_stage_idx", cols: ["stage"] },
      ]);
      assert.deepEqual(await indexesOf("c2_tickets"), []);
      assert.deepEqual(await rowsOf("c2_orgs"), [{ id: "2", name: "Safe" }]);
      assert.deepEqual(await rowsOf("c2_members"), [
        { id: "2", org_id: "2", role: "member", stage: "open" },
      ]);
      assert.deepEqual(await rowsOf("c2_tickets"), [
        { id: "1", org_id: null, title: "T1", priority: "urgent" },
        { id: "2", org_id: "2", title: "T2", priority: "normal" },
      ]);
      assert.equal((await historyList()).length, histBeforeC2 + 1);
      assert.equal((await historyList("c2_members")).length, 1);
      assert.equal((await historyList("c2_tickets")).length, 1);

      // Revert C2 -> restores c2_orgs(1), c2_members(1, 1, 'admin', 'open'), and c2_tickets(1, 1, 'T1', 'normal')
      const revertIssue2 = await newIssue("Revert C2");
      const rev2 = await invoke(a, "dataHistory.revert", {
        id: merge2.applyId,
        branch: revertIssue2,
        local_changes: [],
      });
      assert.equal(rev2.changes.length, 3);
      assert.equal(
        rev2.conflicts.length,
        5,
        "only the 5 structure entries are non-revertable",
      );
      const devRev2 = makeDevice(a, deviceA, revertIssue2);
      await devRev2.record(rev2.changes);
      const revPull2 = await openPull(
        revertIssue2,
        "Revert C2 rows",
        (await devRev2.snapshot()).changes,
      );
      await approve(revPull2, 1, b);
      await invoke(b, "pullRequest.merge", {
        pullRequestId: revPull2,
        expectedDataVersion: 1,
      });
      assert.deepEqual(await rowsOf("c2_orgs"), [
        { id: "1", name: "Doomed" },
        { id: "2", name: "Safe" },
      ]);
      assert.deepEqual(await rowsOf("c2_members"), [
        { id: "1", org_id: "1", role: "admin", stage: "open" },
        { id: "2", org_id: "2", role: "member", stage: "open" },
      ]);
      assert.deepEqual(await rowsOf("c2_tickets"), [
        { id: "1", org_id: "1", title: "T1", priority: "normal" },
        { id: "2", org_id: "2", title: "T2", priority: "normal" },
      ]);

      // =====================================================================
      // C3: Original Direct Apply (require_review: false) + idempotent retry
      // =====================================================================
      await invoke(a, "rdb.update", { rdbId: rdb, require_review: false });
      await pg.begin(async (c) => {
        await c`set local role ws_sql_writer`;
        await c.unsafe(`
          create table public.c3_orgs (
            id bigint primary key,
            name text not null
          );
          create table public.c3_teams (
            id bigint primary key,
            org_id bigint not null references public.c3_orgs(id) on update cascade on delete cascade,
            label text not null
          );
          create table public.c3_tickets (
            id bigint primary key,
            org_id bigint references public.c3_orgs(id) on delete set null,
            title text not null
          );
          insert into public.c3_orgs values (1, 'Keep'), (2, 'Drop');
          insert into public.c3_teams values (1, 1, 'T1'), (2, 2, 'T2');
          insert into public.c3_tickets values (1, 2, 'Tick');
          create index c3_teams_label_idx on public.c3_teams using btree (label);
        `);
      });
      const c3OrgsOid = await track("public", "c3_orgs");
      const c3TeamsOid = await track("public", "c3_teams");
      await track("public", "c3_tickets");

      const devOrig = makeDevice(a, deviceA, "original");
      const histBeforeC3 = (await historyList()).length;

      await devOrig.record(
        (
          await invoke(a, "index.drop", {
            rdb,
            branch: "original",
            local_changes: (await devOrig.snapshot()).changes,
            schema: "public",
            table: "c3_teams",
            index: "c3_teams_label_idx",
          })
        ).changes,
      );
      await devOrig.record(
        (
          await invoke(a, "table.alter", {
            rdb,
            branch: "original",
            local_changes: (await devOrig.snapshot()).changes,
            schema: "public",
            table: "c3_teams",
            addColumn: {
              name: "flag",
              type: "text",
              nullable: false,
              defaultValue: "'ok'",
            },
          })
        ).changes,
      );
      await devOrig.record(
        (
          await invoke(a, "index.create", {
            rdb,
            branch: "original",
            local_changes: (await devOrig.snapshot()).changes,
            schema: "public",
            table: "c3_teams",
            index: "c3_teams_flag_idx",
            columns: ["flag"],
          })
        ).changes,
      );
      await beginAndUpdate(a, devOrig, "original", "c3_teams", c3TeamsOid, 1, {
        flag: "edited",
      });
      // Parent key update (1 -> 101, ON UPDATE CASCADE) + Parent delete (2, ON DELETE CASCADE + SET NULL)
      await beginAndUpdate(a, devOrig, "original", "c3_orgs", c3OrgsOid, 1, {
        id: "101",
      });
      await beginAndDelete(a, devOrig, "original", "c3_orgs", c3OrgsOid, 2);

      const origChanges = (await devOrig.snapshot()).changes;
      const reqIdC3 = postId();
      const apply1 = await invoke(a, "data.apply", {
        rdb,
        requestId: reqIdC3,
        dataChanges: origChanges,
      });
      assert.equal(apply1.state, "applied");

      // Idempotent retry with identical requestId & payload -> same history.id, zero duplication
      const apply1Retry = await invoke(a, "data.apply", {
        rdb,
        requestId: reqIdC3,
        dataChanges: origChanges,
      });
      assert.equal(apply1Retry.state, "applied");
      assert.equal(apply1Retry.history.id, apply1.history.id);
      assert.equal((await historyList()).length, histBeforeC3 + 1);
      assert.deepEqual(await indexesOf("c3_teams"), [
        { name: "c3_teams_flag_idx", cols: ["flag"] },
      ]);
      assert.deepEqual(await rowsOf("c3_orgs"), [{ id: "101", name: "Keep" }]);
      assert.deepEqual(await rowsOf("c3_teams"), [
        { id: "1", org_id: "101", label: "T1", flag: "edited" },
      ]);
      assert.deepEqual(await rowsOf("c3_tickets"), [
        { id: "1", org_id: null, title: "Tick" },
      ]);

      // Clear local original changes after apply
      const curOrig = await devOrig.snapshot();
      await deviceA.command("local.data.discard", {
        ...devOrig.scope,
        requestId: postId(),
        baseHash: curOrig.hash,
        changes: curOrig.changes.map((c) => ({ id: c.id, version: c.version })),
      });

      // =====================================================================
      // C4: Negative Concurrency Conflict Controls — ZERO partial apply!
      //     C4a: PR Merge with newly inserted referencing child row
      //     C4b: PR Merge with concurrently modified existing child row
      //     C4c: Original Direct Apply with both conflict controls
      // =====================================================================
      await invoke(a, "rdb.update", { rdbId: rdb, require_review: true });
      await pg.begin(async (c) => {
        await c`set local role ws_sql_writer`;
        await c.unsafe(`
          create table public.c4_orgs (
            id bigint primary key,
            name text not null
          );
          create table public.c4_teams (
            id bigint primary key,
            org_id bigint not null references public.c4_orgs(id) on update cascade on delete cascade,
            label text not null
          );
          insert into public.c4_orgs values (1, 'OrgA'), (2, 'OrgB');
          insert into public.c4_teams values (1, 1, 'TeamA'), (2, 2, 'TeamB');
          create index c4_teams_label_idx on public.c4_teams using btree (label);
        `);
      });
      const c4OrgsOid = await track("public", "c4_orgs");
      await track("public", "c4_teams");

      // C4a: PR with structure + parent DELETE; then a new referencing child row is inserted in Original
      const issue4a = await newIssue("C4a new child conflict");
      const dev4a = makeDevice(a, deviceA, issue4a);
      await dev4a.record(
        (
          await invoke(a, "index.drop", {
            rdb,
            branch: issue4a,
            local_changes: (await dev4a.snapshot()).changes,
            schema: "public",
            table: "c4_teams",
            index: "c4_teams_label_idx",
          })
        ).changes,
      );
      await dev4a.record(
        (
          await invoke(a, "table.alter", {
            rdb,
            branch: issue4a,
            local_changes: (await dev4a.snapshot()).changes,
            schema: "public",
            table: "c4_teams",
            addColumn: {
              name: "state",
              type: "text",
              nullable: false,
              defaultValue: "'x'",
            },
          })
        ).changes,
      );
      await dev4a.record(
        (
          await invoke(a, "index.create", {
            rdb,
            branch: issue4a,
            local_changes: (await dev4a.snapshot()).changes,
            schema: "public",
            table: "c4_teams",
            index: "c4_teams_state_idx",
            columns: ["state"],
          })
        ).changes,
      );
      await beginAndDelete(a, dev4a, issue4a, "c4_orgs", c4OrgsOid, 1);

      const c4aChanges = (await dev4a.snapshot()).changes;
      const pull4a = await openPull(issue4a, "C4a conflict PR", c4aChanges);
      await approve(pull4a, 1, b);

      // Inject concurrent new referencing child row in Original
      await pg.begin(async (c) => {
        await c`set local role ws_sql_writer`;
        await c.unsafe(
          `insert into public.c4_teams values (99, 1, 'Intruder')`,
        );
      });

      const histBeforeC4a = (await historyList()).length;
      const check4a = await invoke(b, "pullRequest.checkData", {
        pullRequestId: pull4a,
      });
      assert.ok(
        totalConflicts(check4a) >= 1,
        "checkData flags newly inserted referencing child",
      );
      await assert.rejects(
        () =>
          invoke(b, "pullRequest.merge", {
            pullRequestId: pull4a,
            expectedDataVersion: 1,
          }),
        (err) => err?.code === "not_mergeable" || err?.status === 409,
      );
      // Verify ZERO partial apply on C4a
      assert.deepEqual(
        (await columnsOf("c4_teams")).map((c) => c.name),
        ["id", "org_id", "label"],
      );
      assert.deepEqual(await indexesOf("c4_teams"), [
        { name: "c4_teams_label_idx", cols: ["label"] },
      ]);
      assert.deepEqual(await rowsOf("c4_orgs"), [
        { id: "1", name: "OrgA" },
        { id: "2", name: "OrgB" },
      ]);
      assert.deepEqual(await rowsOf("c4_teams"), [
        { id: "1", org_id: "1", label: "TeamA" },
        { id: "2", org_id: "2", label: "TeamB" },
        { id: "99", org_id: "1", label: "Intruder" },
      ]);
      assert.equal((await historyList()).length, histBeforeC4a);

      // C4b: PR with structure + parent ON UPDATE CASCADE (2 -> 202) + child user edit;
      // then existing child row 2 is modified in Original (label changed) -> merge fails, zero partial apply
      const issue4b = await newIssue("C4b modified child conflict");
      const dev4b = makeDevice(a, deviceA, issue4b);
      await dev4b.record(
        (
          await invoke(a, "index.drop", {
            rdb,
            branch: issue4b,
            local_changes: (await dev4b.snapshot()).changes,
            schema: "public",
            table: "c4_teams",
            index: "c4_teams_label_idx",
          })
        ).changes,
      );
      await dev4b.record(
        (
          await invoke(a, "table.alter", {
            rdb,
            branch: issue4b,
            local_changes: (await dev4b.snapshot()).changes,
            schema: "public",
            table: "c4_teams",
            addColumn: {
              name: "state",
              type: "text",
              nullable: false,
              defaultValue: "'x'",
            },
          })
        ).changes,
      );
      const c4TeamsOid = (
        await pg`select to_regclass('public.c4_teams')::oid::int8::float8 as oid`
      )[0].oid;
      await beginAndUpdate(a, dev4b, issue4b, "c4_teams", c4TeamsOid, 2, {
        label: "TeamB-PR",
      });
      await beginAndUpdate(a, dev4b, issue4b, "c4_orgs", c4OrgsOid, 2, {
        id: "202",
      });
      const pull4b = await openPull(
        issue4b,
        "C4b modified child PR",
        (await dev4b.snapshot()).changes,
      );
      await approve(pull4b, 1, b);

      // Modify existing child row 2's label in Original (same org_id, modified label)
      await pg.begin(async (c) => {
        await c`set local role ws_sql_writer`;
        await c.unsafe(
          `update public.c4_teams set label = 'TeamB-Concurrent' where id = 2`,
        );
      });

      const histBeforeC4b = (await historyList()).length;
      const check4b = await invoke(b, "pullRequest.checkData", {
        pullRequestId: pull4b,
      });
      assert.ok(
        totalConflicts(check4b) >= 1,
        "checkData flags concurrently modified child row",
      );
      await assert.rejects(
        () =>
          invoke(b, "pullRequest.merge", {
            pullRequestId: pull4b,
            expectedDataVersion: 1,
          }),
        (err) => err?.code === "not_mergeable" || err?.status === 409,
      );
      assert.deepEqual(
        (await columnsOf("c4_teams")).map((c) => c.name),
        ["id", "org_id", "label"],
      );
      assert.deepEqual(await indexesOf("c4_teams"), [
        { name: "c4_teams_label_idx", cols: ["label"] },
      ]);
      assert.deepEqual(await rowsOf("c4_orgs"), [
        { id: "1", name: "OrgA" },
        { id: "2", name: "OrgB" },
      ]);
      assert.deepEqual(await rowsOf("c4_teams"), [
        { id: "1", org_id: "1", label: "TeamA" },
        { id: "2", org_id: "2", label: "TeamB-Concurrent" },
        { id: "99", org_id: "1", label: "Intruder" },
      ]);
      assert.equal((await historyList()).length, histBeforeC4b);

      // C4c: Original Direct Apply with BOTH conflict controls -> state: "conflicts", zero partial apply
      await invoke(a, "rdb.update", { rdbId: rdb, require_review: false });
      const origRes4a = await invoke(a, "data.apply", {
        rdb,
        requestId: postId(),
        dataChanges: c4aChanges,
      });
      assert.equal(origRes4a.state, "conflicts");
      assert.deepEqual(
        (await columnsOf("c4_teams")).map((c) => c.name),
        ["id", "org_id", "label"],
      );
      assert.deepEqual(await indexesOf("c4_teams"), [
        { name: "c4_teams_label_idx", cols: ["label"] },
      ]);
      assert.deepEqual(await rowsOf("c4_orgs"), [
        { id: "1", name: "OrgA" },
        { id: "2", name: "OrgB" },
      ]);
      assert.equal((await historyList()).length, histBeforeC4b);

      // Also test Original Direct Apply with a concurrently modified existing child row
      await pg.begin(async (c) => {
        await c`set local role ws_sql_writer`;
        await c.unsafe(
          `update public.c4_teams set org_id = 2, label = 'TeamB' where id = 2`,
        );
      });
      const dev4c = makeDevice(a, deviceA, "original");
      await dev4c.record(
        (
          await invoke(a, "index.drop", {
            rdb,
            branch: "original",
            local_changes: (await dev4c.snapshot()).changes,
            schema: "public",
            table: "c4_teams",
            index: "c4_teams_label_idx",
          })
        ).changes,
      );
      await dev4c.record(
        (
          await invoke(a, "table.alter", {
            rdb,
            branch: "original",
            local_changes: (await dev4c.snapshot()).changes,
            schema: "public",
            table: "c4_teams",
            addColumn: {
              name: "state",
              type: "text",
              nullable: false,
              defaultValue: "'x'",
            },
          })
        ).changes,
      );
      await beginAndUpdate(a, dev4c, "original", "c4_orgs", c4OrgsOid, 2, {
        id: "202",
      });
      const c4cChanges = (await dev4c.snapshot()).changes;

      // Modify existing child row 2's label (different column) AND verify zero partial apply
      // Also modify org_id -> 1 or touch a column included in child's planned edit
      await pg.begin(async (c) => {
        await c`set local role ws_sql_writer`;
        await c.unsafe(
          `update public.c4_teams set org_id = 1, label = 'TeamB-Stale' where id = 2`,
        );
      });
      const origRes4c = await invoke(a, "data.apply", {
        rdb,
        requestId: postId(),
        dataChanges: c4cChanges,
      });
      assert.equal(origRes4c.state, "conflicts");
      assert.deepEqual(
        (await columnsOf("c4_teams")).map((c) => c.name),
        ["id", "org_id", "label"],
      );
      assert.deepEqual(await indexesOf("c4_teams"), [
        { name: "c4_teams_label_idx", cols: ["label"] },
      ]);
      assert.deepEqual(await rowsOf("c4_orgs"), [
        { id: "1", name: "OrgA" },
        { id: "2", name: "OrgB" },
      ]);
      assert.deepEqual(await rowsOf("c4_teams"), [
        { id: "1", org_id: "1", label: "TeamA" },
        { id: "2", org_id: "1", label: "TeamB-Stale" },
        { id: "99", org_id: "1", label: "Intruder" },
      ]);
      assert.equal((await historyList()).length, histBeforeC4b);

      // =====================================================================
      // C5: Reverse order — parent ON UPDATE CASCADE FIRST, then child
      //     addColumn(NN+DEF), index.create, and SQL data.execute(UPDATE)
      //     folding onto the cascaded child row (moves child seq after addColumn)
      // =====================================================================
      await invoke(a, "rdb.update", { rdbId: rdb, require_review: true });
      await pg.begin(async (c) => {
        await c`set local role ws_sql_writer`;
        await c.unsafe(`
          create table public.c5_orgs (
            id bigint primary key,
            name text not null
          );
          create table public.c5_teams (
            id bigint primary key,
            org_id bigint not null references public.c5_orgs(id) on update cascade on delete cascade,
            label text not null
          );
          insert into public.c5_orgs values (1, 'First');
          insert into public.c5_teams values (1, 1, 'Alpha'), (2, 1, 'Beta');
        `);
      });
      const c5OrgsOid = await track("public", "c5_orgs");
      await track("public", "c5_teams");

      const issue5 = await newIssue("C5 cascade then addColumn + SQL UPDATE");
      const dev5 = makeDevice(a, deviceA, issue5);
      const histBeforeC5 = (await historyList()).length;

      // 1) Parent PK update cascades c5_teams.org_id: 1 -> 101 first
      await beginAndUpdate(a, dev5, issue5, "c5_orgs", c5OrgsOid, 1, {
        id: "101",
      });
      // 2) Add NOT NULL + constant DEFAULT column on child AFTER cascade
      await dev5.record(
        (
          await invoke(a, "table.alter", {
            rdb,
            branch: issue5,
            local_changes: (await dev5.snapshot()).changes,
            schema: "public",
            table: "c5_teams",
            addColumn: {
              name: "note",
              type: "text",
              nullable: false,
              defaultValue: "'post-casc'",
            },
          })
        ).changes,
      );
      // 3) Create ordinary index on added column AFTER cascade
      await dev5.record(
        (
          await invoke(a, "index.create", {
            rdb,
            branch: issue5,
            local_changes: (await dev5.snapshot()).changes,
            schema: "public",
            table: "c5_teams",
            index: "c5_teams_note_idx",
            columns: ["note"],
          })
        ).changes,
      );
      // 4) SQL UPDATE on child's new column folds onto cascaded row 1 and moves seq after addColumn
      const sqlUpd5 = await invoke(a, "data.execute", {
        rdb,
        branch: issue5,
        sql: "update public.c5_teams set note = 'sql-updated' where id = 1",
        query_id: postId(),
        local_changes: (await dev5.snapshot()).changes,
      });
      await dev5.record(sqlUpd5.changes);

      const pull5 = await openPull(
        issue5,
        "C5 cascade before addColumn + SQL UPDATE",
        (await dev5.snapshot()).changes,
      );
      const check5 = await invoke(b, "pullRequest.checkData", {
        pullRequestId: pull5,
      });
      assert.equal(totalConflicts(check5), 0);
      await approve(pull5, 1, b);
      const merge5 = await invoke(b, "pullRequest.merge", {
        pullRequestId: pull5,
        expectedDataVersion: 1,
      });
      assert.equal(merge5.state, "merged");

      assert.deepEqual(await indexesOf("c5_teams"), [
        { name: "c5_teams_note_idx", cols: ["note"] },
      ]);
      assert.deepEqual(await rowsOf("c5_orgs"), [{ id: "101", name: "First" }]);
      assert.deepEqual(await rowsOf("c5_teams"), [
        { id: "1", org_id: "101", label: "Alpha", note: "sql-updated" },
        { id: "2", org_id: "101", label: "Beta", note: "post-casc" },
      ]);
      assert.equal((await historyList()).length, histBeforeC5 + 1);
    },
  );
});
