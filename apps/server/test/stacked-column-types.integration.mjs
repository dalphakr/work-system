import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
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
import { eq } from "drizzle-orm";
import { postId } from "../../local/src/post-id.ts";
import { Runtime } from "../../local/src/runtime.ts";
import { exerciseRowPreview } from "./row-preview.fixture.mjs";

async function withDevices(t, run) {
  const dirA = await mkdtemp(join(tmpdir(), "p283-types-a-"));
  const dirB = await mkdtemp(join(tmpdir(), "p283-types-b-"));
  const old = process.env.WORK_SYSTEM_LOCAL_DATA_DIR;
  let deviceA;
  let deviceB;
  t.after(async () => {
    deviceA?.close();
    deviceB?.close();
    if (old === undefined) delete process.env.WORK_SYSTEM_LOCAL_DATA_DIR;
    else process.env.WORK_SYSTEM_LOCAL_DATA_DIR = old;
    await rm(dirA, { recursive: true, force: true });
    await rm(dirB, { recursive: true, force: true });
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
    async (fixture) => {
      const { a, b, db, invoke, rdb, projectId, channelId, branch, transport } =
        fixture;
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

      const aCookie = a.state.headers.get("cookie");
      const bCookie = b.state.headers.get("cookie");
      process.env.WORK_SYSTEM_LOCAL_DATA_DIR = dirB;
      deviceB = new Runtime();
      await deviceB.parent({
        type: "bind",
        accountId: b.id,
        workspaceId: rdb,
        serverOrigin: transport.origin,
        sessionCookie: bCookie,
      });

      const restartDeviceA = async () => {
        deviceA.close();
        process.env.WORK_SYSTEM_LOCAL_DATA_DIR = dirA;
        deviceA = new Runtime();
        await deviceA.parent({
          type: "bind",
          accountId: a.id,
          workspaceId: rdb,
          serverOrigin: transport.origin,
          sessionCookie: aCookie,
        });
      };

      let issueNum = 100;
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
          number: ++issueNum,
          title,
          branch: `flow-${issueNum}`,
        });
        return id;
      };

      const makeDevice = (who, getDev) => {
        const scopeFor = (branchId) => ({
          rdb,
          branch: branchId,
          expectedWorkspaceId: rdb,
          expectedMemberId: who.id,
        });
        const snapshot = (branchId) =>
          getDev().command("local.data.getChanges", scopeFor(branchId));
        const local = async (branchId) => (await snapshot(branchId)).changes;
        const record = async (branchId, changes) =>
          getDev().command("local.data.record", {
            ...scopeFor(branchId),
            requestId: postId(),
            baseHash: (await snapshot(branchId)).hash,
            changes,
          });
        const upload = async (
          branchId,
          destination = "create_pull_request",
          extra = {},
        ) => {
          const s = await snapshot(branchId);
          return getDev().command("local.data.upload", {
            ...scopeFor(branchId),
            baseHash: s.hash,
            targetIds: [...new Set(s.changes.map((c) => c.targetId))],
            destination,
            ...extra,
          });
        };
        const applyOriginal = async (requestId = postId()) => {
          const s = await snapshot("original");
          return getDev().command("local.data.apply", {
            ...scopeFor("original"),
            requestId,
            baseHash: s.hash,
            targetIds: [...new Set(s.changes.map((c) => c.targetId))],
          });
        };
        return { snapshot, local, record, upload, applyOriginal };
      };

      const pg = db.$client;
      const columnsOf = async (table) =>
        Array.from(
          await pg`select attname, format_type(atttypid,atttypmod) as type, attnotnull, pg_get_expr(adbin,adrelid) as def
            from pg_attribute left join pg_attrdef on adrelid=attrelid and adnum=attnum
            where attrelid=${table}::regclass and attnum>0 and not attisdropped order by attnum`,
          (r) => [r.attname, r.type, r.attnotnull, r.def],
        );
      const indexesOf = async (table) =>
        Array.from(
          await pg`select idx.relname::text as name
            from pg_index i join pg_class idx on idx.oid=i.indexrelid
            where i.indrelid=${table}::regclass and not i.indisprimary
            order by idx.relname`,
          (r) => r.name,
        );
      const historyList = async () =>
        (
          await invoke(b, "dataHistory.list", {
            rdb,
            includeRevertStatus: true,
          })
        ).items;

      const createTable = async (table, columns, seedSql) => {
        await invoke(a, "rdb.update", { rdbId: rdb, require_review: false });
        const created = (
          await invoke(a, "table.create", {
            rdb,
            branch: "original",
            local_changes: [],
            schema: "public",
            table,
            columns,
          })
        ).changes[0];
        const { branch: _b, ...rest } = created;
        const applied = await invoke(a, "data.apply", {
          rdb,
          requestId: postId(),
          dataChanges: [
            {
              ...rest,
              id: randomUUID(),
              targetId: postId(),
              seq: 1,
              version: 1,
              recordedBy: a.id,
              recordedAgent: null,
              recordedAt: new Date().toISOString(),
            },
          ],
        });
        assert.equal(applied.state, "applied");
        if (seedSql) {
          await pg.begin(async (c) => {
            await c`set local role ws_sql_writer`;
            await c.unsafe(seedSql);
          });
        }
      };

      await run({
        ...fixture,
        pg,
        devA: makeDevice(a, () => deviceA),
        devB: makeDevice(b, () => deviceB),
        restartDeviceA,
        createIssue,
        createTable,
        columnsOf,
        indexesOf,
        historyList,
      });
    },
    true,
  );
}

test("P-283 stacked column types: Issue device recording, restart, PR v1->v2, Diff, approval, merge, History, and Revert", async (t) => {
  await withDevices(
    t,
    async ({
      a,
      b,
      invoke,
      rdb,
      branch,
      pg,
      devA,
      restartDeviceA,
      createIssue,
      createTable,
      columnsOf,
      indexesOf,
      historyList,
    }) => {
      // 1. Create orders table with index on bio, then stack type widening/narrowing
      //    with addColumn, default/nullable, renameColumn (including widened & narrowed),
      //    dropColumn, indexDrop, indexCreate across device restart and PR v1 -> v2.
      await createTable(
        "orders",
        [
          {
            name: "id",
            type: "bigint",
            primaryKey: true,
            defaultValue: "generated by default as identity",
          },
          { name: "name", type: "text" },
          { name: "bio", type: "text" },
          { name: "score", type: "smallint" },
          { name: "note", type: "text" },
          { name: "legacy", type: "text" },
          { name: "tag", type: "varchar(10)" },
        ],
        `insert into public.orders(name,bio,score,note,legacy,tag) values
          ('Kim','long_bio_value_1',10,'note_long_1','old1','short'),
          ('Lee','long_bio_value_2',20,'note_long_2','old2','tiny');
         create index orders_bio_idx on public.orders(bio);
         create index orders_name_idx on public.orders(name);`,
      );
      await invoke(a, "rdb.update", { rdbId: rdb, require_review: true });

      const calcAndRecord = async (br, cmd, payload) => {
        const res = await invoke(a, cmd, {
          rdb,
          branch: br,
          schema: "public",
          table: "orders",
          local_changes: await devA.local(br),
          includeTargetId: true,
          ...payload,
        });
        await devA.record(br, res.changes);
        return res.changes[0];
      };

      // Ordinary non-unique B-tree indexed column CAN be narrowed directly (PG rebuilds the index).
      const directNarrowBio = await invoke(a, "table.alter", {
        rdb,
        branch,
        schema: "public",
        table: "orders",
        local_changes: [],
        column: "bio",
        alterColumn: { type: "varchar(6)" },
        retainValues: true,
      });
      assert.equal(
        directNarrowBio.changes[0]?.after.column.type,
        "character varying(6)",
      );

      // v1 edits: indexDrop(bio) -> narrow(bio) -> addColumn(extra) -> narrow(extra) -> widen(extra)
      await calcAndRecord(branch, "index.drop", {
        index: "orders_bio_idx",
      });
      const narrowBio = await calcAndRecord(branch, "table.alter", {
        column: "bio",
        alterColumn: { type: "varchar(6)" },
        retainValues: true,
      });
      assert.equal(narrowBio.keptValues.kind, "rows");
      assert.deepEqual(
        narrowBio.keptValues.rows.map((r) => r.values.bio),
        ["long_bio_value_1", "long_bio_value_2"],
      );
      await calcAndRecord(branch, "table.alter", {
        addColumn: {
          name: "extra",
          type: "text",
          defaultValue: "'extra_long_default'",
          nullable: true,
        },
      });
      const narrowExtra = await calcAndRecord(branch, "table.alter", {
        column: "extra",
        alterColumn: { type: "varchar(5)" },
        retainValues: true,
      });
      assert.equal(narrowExtra.before.column.number, null);
      assert.equal(narrowExtra.after.column.number, null);
      assert.equal(narrowExtra.keptValues.kind, "rows");
      assert.deepEqual(
        narrowExtra.keptValues.rows.map((r) => r.values.extra),
        ["extra_long_default", "extra_long_default"],
      );
      const widenExtra = await calcAndRecord(branch, "table.alter", {
        column: "extra",
        alterColumn: { type: "varchar(12)" },
      });
      assert.equal(widenExtra.before.column.number, null);
      assert.equal(widenExtra.before.column.type, "character varying(5)");
      assert.equal(widenExtra.after.column.type, "character varying(12)");

      // Restart device A and verify all 5 recordings survive with one targetId.
      await restartDeviceA();
      const afterRestart = await devA.local(branch);
      assert.equal(afterRestart.length, 5);
      const targetId = afterRestart[0].targetId;
      assert.ok(afterRestart.every((c) => c.targetId === targetId));

      // Branch row preview reflects narrowed bio and added+narrowed+widened extra.
      const v1Preview = await invoke(a, "table.rows", {
        rdb,
        branch,
        schema: "public",
        table: "orders",
        local_changes: afterRestart,
      });
      assert.deepEqual(
        v1Preview.rows.map((r) => [r.values.bio, r.values.extra]),
        [
          ["long_b", "extra"],
          ["long_b", "extra"],
        ],
      );

      // Upload PR v1.
      const uploadedV1 = await devA.upload(branch, "create_pull_request", {
        title: "Stacked column type changes v1",
        body: "Stacked column type changes v1",
        draft: false,
      });
      assert.equal(uploadedV1.dataVersion, 1);
      const prId = uploadedV1.requestId;
      assert.equal((await devA.local(branch)).length, 0);

      // v2 edits on top of published PR v1 (local_changes starts empty):
      // widen(score -> bigint) -> alter(bio default/notnull) -> widen(tag -> varchar(40))
      // -> rename(tag -> tag_wide) -> narrow(note -> varchar(4)) -> rename(note -> note_short)
      // -> drop(legacy) -> indexCreate(orders_tag_wide_idx on tag_wide)
      await calcAndRecord(branch, "table.alter", {
        column: "score",
        alterColumn: { type: "bigint" },
      });
      await calcAndRecord(branch, "table.alter", {
        column: "bio",
        alterColumn: { defaultValue: "'ok'", nullable: false },
      });
      await calcAndRecord(branch, "table.alter", {
        column: "tag",
        alterColumn: { type: "varchar(40)" },
      });
      await calcAndRecord(branch, "table.alter", {
        column: "tag",
        newName: "tag_wide",
      });
      const narrowNote = await calcAndRecord(branch, "table.alter", {
        column: "note",
        alterColumn: { type: "varchar(4)" },
        retainValues: true,
      });
      assert.equal(narrowNote.keptValues.kind, "rows");
      assert.deepEqual(
        narrowNote.keptValues.rows.map((r) => r.values.note),
        ["note_long_1", "note_long_2"],
      );
      await calcAndRecord(branch, "table.alter", {
        column: "note",
        newName: "note_short",
      });
      await calcAndRecord(branch, "table.alter", { dropColumn: "legacy" });
      await calcAndRecord(branch, "index.create", {
        index: "orders_tag_wide_idx",
        columns: ["tag_wide"],
      });

      const v2Local = await devA.local(branch);
      assert.equal(v2Local.length, 8);
      assert.ok(v2Local.every((c) => c.targetId === targetId));

      // Upload v2 to the same PR.
      const uploadedV2 = await devA.upload(branch, "add_to_pull_request", {
        pullRequestId: prId,
        expectedDataVersion: 1,
      });
      assert.equal(uploadedV2.dataVersion, 2);

      // Reviewer B inspects branch rows, Diff, checkData, approves, and merges.
      const bRows = await invoke(b, "table.rows", {
        rdb,
        branch,
        schema: "public",
        table: "orders",
        local_changes: [],
      });
      assert.deepEqual(
        bRows.rows.map((r) => [
          r.values.bio,
          r.values.extra,
          r.values.tag_wide,
          r.values.note_short,
          Object.hasOwn(r.values, "legacy"),
        ]),
        [
          ["long_b", "extra", "short", "note", false],
          ["long_b", "extra", "tiny", "note", false],
        ],
      );

      const diff = await invoke(b, "dataDiff.get", {
        pullRequestId: prId,
        rdb,
        schema: "public",
        table: "orders",
        includeColumnAdds: true,
        includeColumnAlterations: true,
        includeColumnTypeChanges: true,
        includeRetainedTypeChanges: true,
        includeColumnDrops: true,
        includeRenames: true,
        includeTableIndexes: true,
      });
      assert.equal(diff.changes.length, 13);

      const checked = await invoke(b, "pullRequest.checkData", {
        pullRequestId: prId,
      });
      assert.equal(checked.databases[0].targets[0].conflictCount, 0);
      assert.deepEqual(checked.mergeBlock, { code: "review_required" });

      const histBefore = (await historyList()).length;
      await invoke(b, "thread.create", {
        id: postId(),
        parentThreadId: prId,
        body: "Approve stacked column types v2",
        review: { verdict: "approve", data_version: 2 },
      });
      const merged = await invoke(b, "pullRequest.merge", {
        pullRequestId: prId,
        expectedDataVersion: 2,
      });
      assert.equal(merged.state, "merged");

      assert.deepEqual(await columnsOf("public.orders"), [
        ["id", "bigint", true, null],
        ["name", "text", false, null],
        ["bio", "character varying(6)", true, "'ok'::character varying"],
        ["score", "bigint", false, null],
        ["note_short", "character varying(4)", false, null],
        ["tag_wide", "character varying(40)", false, null],
        ["extra", "character varying(12)", false, "'extra_long_default'::text"],
      ]);
      assert.deepEqual(await indexesOf("public.orders"), [
        "orders_name_idx",
        "orders_tag_wide_idx",
      ]);
      const liveRows =
        await pg`select bio, score::int as score, note_short, tag_wide, extra from public.orders order by id`;
      assert.deepEqual(
        Array.from(liveRows, (r) => ({ ...r })),
        [
          {
            bio: "long_b",
            score: 10,
            note_short: "note",
            tag_wide: "short",
            extra: "extra",
          },
          {
            bio: "long_b",
            score: 20,
            note_short: "note",
            tag_wide: "tiny",
            extra: "extra",
          },
        ],
      );
      const histAfter = await historyList();
      assert.equal(histAfter.length, histBefore + 1);
      const histDetail = await invoke(b, "dataHistory.get", {
        rdb,
        id: histAfter[0].id,
      });
      assert.ok(!histDetail.revertBlockedByUnkeptData);
      const appliedExtraNarrow = histDetail.changes.find(
        (c) =>
          c.op === "structure" &&
          c.keptValues &&
          c.before?.column?.name === "extra",
      );
      assert.ok(appliedExtraNarrow);
      assert.equal(appliedExtraNarrow.before.column.number, null);
      assert.ok(appliedExtraNarrow.after.column.number > 0);
      assert.equal(appliedExtraNarrow.after.appliedVersions.length, 2);

      // 2. Revert stacked narrowing (including narrow followed by heap-rewriting
      //    widen(smallint -> bigint) AND narrow of a newly added column!).
      await createTable(
        "revert_orig",
        [
          {
            name: "id",
            type: "bigint",
            primaryKey: true,
            defaultValue: "generated by default as identity",
          },
          { name: "p", type: "text" },
          { name: "q", type: "text" },
          { name: "score", type: "smallint" },
        ],
        `insert into public.revert_orig(p,q,score) values ('long_alpha','q1',1),('long_beta','q2',2)`,
      );
      await invoke(a, "rdb.update", { rdbId: rdb, require_review: true });
      const issue2 = await createIssue("Stacked narrow + widen then revert");
      const rec2 = async (cmd, payload) => {
        const res = await invoke(a, cmd, {
          rdb,
          branch: issue2,
          schema: "public",
          table: "revert_orig",
          local_changes: await devA.local(issue2),
          includeTargetId: true,
          ...payload,
        });
        await devA.record(issue2, res.changes);
        return res.changes[0];
      };
      const narrowPChange = await rec2("table.alter", {
        column: "p",
        alterColumn: { type: "varchar(4)" },
        retainValues: true,
      });
      await rec2("table.alter", {
        column: "score",
        alterColumn: { type: "bigint" },
      });
      await rec2("table.alter", {
        column: "q",
        alterColumn: { defaultValue: "'d'", nullable: false },
      });
      await rec2("table.alter", { column: "q", newName: "q_renamed" });
      await rec2("index.create", {
        index: "revert_orig_q_idx",
        columns: ["q_renamed"],
      });

      const pr2 = await devA.upload(issue2, "create_pull_request", {
        title: "Stacked narrow before widen",
        body: "Stacked narrow before widen",
        draft: false,
      });
      await invoke(b, "thread.create", {
        id: postId(),
        parentThreadId: pr2.requestId,
        body: "Approve",
        review: { verdict: "approve", data_version: 1 },
      });
      await invoke(b, "pullRequest.merge", {
        pullRequestId: pr2.requestId,
        expectedDataVersion: 1,
      });
      const histForRevert = (await historyList())[0];
      assert.ok(!histForRevert.revertBlockedByUnkeptData);

      const histForRevertDetail = await invoke(b, "dataHistory.get", {
        rdb,
        id: histForRevert.id,
      });
      const narrowPHistId = histForRevertDetail.changes.find(
        (c) =>
          c.op === "structure" &&
          c.keptValues &&
          c.before?.column?.name === "p",
      )?.id;
      assert.ok(narrowPHistId);
      assert.equal(narrowPChange.after.column.type, "character varying(4)");

      // Revert PR restores p from varchar(4) back to text with full original values!
      const revertIssue = await createIssue("Revert stacked narrow");
      const reverted = await invoke(a, "dataHistory.revert", {
        id: histForRevert.id,
        branch: revertIssue,
        local_changes: [],
        includeRetainedTypeChanges: true,
      });
      assert.ok(!reverted.conflicts.includes(narrowPHistId));
      assert.equal(reverted.changes.length, 1);
      assert.deepEqual(reverted.changes[0].before.skipped, []);
      await devA.record(revertIssue, reverted.changes);
      const revPr = await devA.upload(revertIssue, "create_pull_request", {
        title: "Revert narrow on revert_orig.p",
        body: "Revert narrow on revert_orig.p",
        draft: false,
      });
      assert.equal(
        (
          await invoke(b, "pullRequest.checkData", {
            pullRequestId: revPr.requestId,
          })
        ).databases[0].targets[0].conflictCount,
        0,
      );
      await invoke(b, "thread.create", {
        id: postId(),
        parentThreadId: revPr.requestId,
        body: "Approve revert",
        review: { verdict: "approve", data_version: 1 },
      });
      await invoke(b, "pullRequest.merge", {
        pullRequestId: revPr.requestId,
        expectedDataVersion: 1,
      });
      assert.deepEqual(
        Array.from(
          await pg`select p from public.revert_orig order by id`,
          (r) => r.p,
        ),
        ["long_alpha", "long_beta"],
      );

      // 3. Revert narrowing of a newly added column (addColumn with default -> narrow -> Revert).
      await createTable(
        "revert_added",
        [
          {
            name: "id",
            type: "bigint",
            primaryKey: true,
            defaultValue: "generated by default as identity",
          },
          { name: "name", type: "text" },
        ],
        `insert into public.revert_added(name) values ('A'),('B')`,
      );
      await invoke(a, "rdb.update", { rdbId: rdb, require_review: true });
      const issue3 = await createIssue("Add + narrow new column then revert");
      const addPlan = (
        await invoke(a, "table.alter", {
          rdb,
          branch: issue3,
          schema: "public",
          table: "revert_added",
          local_changes: [],
          includeTargetId: true,
          addColumn: {
            name: "plan",
            type: "text",
            defaultValue: "'starter_plan'",
            nullable: true,
          },
        })
      ).changes;
      await devA.record(issue3, addPlan);
      const narrowPlan = (
        await invoke(a, "table.alter", {
          rdb,
          branch: issue3,
          schema: "public",
          table: "revert_added",
          local_changes: await devA.local(issue3),
          includeTargetId: true,
          column: "plan",
          alterColumn: { type: "varchar(7)" },
          retainValues: true,
        })
      ).changes;
      await devA.record(issue3, narrowPlan);
      const pr3 = await devA.upload(issue3, "create_pull_request", {
        title: "Add and narrow plan",
        body: "Add and narrow plan",
        draft: false,
      });
      await invoke(b, "thread.create", {
        id: postId(),
        parentThreadId: pr3.requestId,
        body: "Approve",
        review: { verdict: "approve", data_version: 1 },
      });
      await invoke(b, "pullRequest.merge", {
        pullRequestId: pr3.requestId,
        expectedDataVersion: 1,
      });
      assert.deepEqual(
        Array.from(
          await pg`select plan from public.revert_added order by id`,
          (r) => r.plan,
        ),
        ["starter", "starter"],
      );
      const addedHist = (await historyList())[0];
      const addedHistDetail = await invoke(b, "dataHistory.get", {
        rdb,
        id: addedHist.id,
      });
      const narrowPlanHistId = addedHistDetail.changes.find(
        (c) =>
          c.op === "structure" &&
          c.keptValues &&
          c.before?.column?.name === "plan",
      )?.id;
      assert.ok(narrowPlanHistId);
      const revertIssue3 = await createIssue("Revert added column narrow");
      const rev3 = await invoke(a, "dataHistory.revert", {
        id: addedHist.id,
        branch: revertIssue3,
        local_changes: [],
        includeRetainedTypeChanges: true,
      });
      assert.ok(!rev3.conflicts.includes(narrowPlanHistId));
      assert.equal(rev3.changes.length, 1);
      assert.deepEqual(rev3.changes[0].before.skipped, []);
      await devA.record(revertIssue3, rev3.changes);
      const revPr3 = await devA.upload(revertIssue3, "create_pull_request", {
        title: "Restore added column plan",
        body: "Restore added column plan",
        draft: false,
      });
      await invoke(b, "thread.create", {
        id: postId(),
        parentThreadId: revPr3.requestId,
        body: "Approve",
        review: { verdict: "approve", data_version: 1 },
      });
      await invoke(b, "pullRequest.merge", {
        pullRequestId: revPr3.requestId,
        expectedDataVersion: 1,
      });
      assert.deepEqual(
        Array.from(
          await pg`select plan from public.revert_added order by id`,
          (r) => r.plan,
        ),
        ["starter_plan", "starter_plan"],
      );
    },
  );
});

test("P-283 stacked column types: Original direct apply, idempotent retry, narrow->widen->narrow fidelity, and atomic rollback", async (t) => {
  await withDevices(
    t,
    async ({
      a,
      b,
      invoke,
      rdb,
      branch,
      pg,
      devA,
      createTable,
      columnsOf,
      indexesOf,
      historyList,
    }) => {
      await createTable(
        "direct_types",
        [
          {
            name: "id",
            type: "bigint",
            primaryKey: true,
            defaultValue: "generated by default as identity",
          },
          { name: "p", type: "text" },
          { name: "q", type: "text" },
          { name: "r", type: "text" },
        ],
        `insert into public.direct_types(p,q,r) values ('abcdefgh','hello_world','drop_me_1'),('12345678','second_val','drop_me_2');
         create index direct_types_q_idx on public.direct_types(q);`,
      );
      await invoke(a, "rdb.update", { rdbId: rdb, require_review: false });

      const recOrig = async (cmd, payload) => {
        const res = await invoke(a, cmd, {
          rdb,
          branch: "original",
          schema: "public",
          table: "direct_types",
          local_changes: await devA.local("original"),
          includeTargetId: true,
          ...payload,
        });
        await devA.record("original", res.changes);
        return res.changes[0];
      };

      // Stack: addColumn(code) -> widen(code) -> narrow(code) -> rename(p->p_ren)
      // -> narrow(p_ren->varchar(5)) -> widen(p_ren->varchar(20)) -> narrow(p_ren->varchar(3))
      // -> indexDrop(q_idx) -> narrow(q->varchar(5)) -> dropColumn(r) -> indexCreate(code)
      await recOrig("table.alter", {
        addColumn: {
          name: "code",
          type: "varchar(10)",
          defaultValue: "'12345678'",
          nullable: true,
        },
      });
      await recOrig("table.alter", {
        column: "code",
        alterColumn: { type: "text" },
      });
      await recOrig("table.alter", {
        column: "code",
        alterColumn: { type: "varchar(4)" },
        retainValues: true,
      });
      await recOrig("table.alter", { column: "p", newName: "p_ren" });
      await recOrig("table.alter", {
        column: "p_ren",
        alterColumn: { type: "varchar(5)" },
        retainValues: true,
      });
      await recOrig("table.alter", {
        column: "p_ren",
        alterColumn: { type: "varchar(20)" },
      });
      const secondNarrowP = await recOrig("table.alter", {
        column: "p_ren",
        alterColumn: { type: "varchar(3)" },
        retainValues: true,
      });
      // After narrowing to varchar(5) then widening to varchar(20), the stored values
      // are already truncated to 5 chars — second narrow must keep those exact 5-char values!
      assert.deepEqual(
        secondNarrowP.keptValues.rows.map((r) => r.values.p_ren),
        ["abcde", "12345"],
      );
      await recOrig("index.drop", { index: "direct_types_q_idx" });
      await recOrig("table.alter", {
        column: "q",
        alterColumn: { type: "varchar(5)" },
        retainValues: true,
      });
      await recOrig("table.alter", { dropColumn: "r" });
      await recOrig("index.create", {
        index: "direct_types_code_idx",
        columns: ["code"],
      });

      const stagedOrig = await devA.local("original");
      assert.equal(stagedOrig.length, 11);

      // Apply directly via data.apply and verify idempotent retry with same requestId.
      const histBefore = (await historyList()).length;
      const reqId = postId();
      const applied = await invoke(a, "data.apply", {
        rdb,
        requestId: reqId,
        dataChanges: stagedOrig,
      });
      assert.equal(applied.state, "applied");
      assert.equal(applied.accepted.length, 11);
      assert.equal((await historyList()).length, histBefore + 1);
      const retried = await invoke(a, "data.apply", {
        rdb,
        requestId: reqId,
        dataChanges: stagedOrig,
      });
      assert.deepEqual(retried, applied);
      assert.equal((await historyList()).length, histBefore + 1);

      assert.deepEqual(await columnsOf("public.direct_types"), [
        ["id", "bigint", true, null],
        ["p_ren", "character varying(3)", false, null],
        ["q", "character varying(5)", false, null],
        [
          "code",
          "character varying(4)",
          false,
          "'12345678'::character varying",
        ],
      ]);
      assert.deepEqual(await indexesOf("public.direct_types"), [
        "direct_types_code_idx",
      ]);
      const finalRows =
        await pg`select p_ren, q, code from public.direct_types order by id`;
      assert.deepEqual(
        Array.from(finalRows, (r) => ({ ...r })),
        [
          { p_ren: "abc", q: "hello", code: "1234" },
          { p_ren: "123", q: "secon", code: "1234" },
        ],
      );

      // Atomic rollback 1 (Original): step 1 (narrow) rewrites heap inside tx,
      // step 2 (index.create) conflicts with an external same-name relation ->
      // entire tx rolls back, p remains text with full untruncated values!
      await createTable(
        "rollback_narrow",
        [
          {
            name: "id",
            type: "bigint",
            primaryKey: true,
            defaultValue: "generated by default as identity",
          },
          { name: "p", type: "text" },
          { name: "q", type: "text" },
        ],
        `insert into public.rollback_narrow(p,q) values ('untruncated_value','ok')`,
      );
      await createTable("other_table", [
        {
          name: "id",
          type: "bigint",
          primaryKey: true,
          defaultValue: "generated by default as identity",
        },
        { name: "x", type: "text" },
      ]);
      await invoke(a, "rdb.update", { rdbId: rdb, require_review: false });
      const colsBeforeRollback = await columnsOf("public.rollback_narrow");
      const targetId = postId();
      const step1Narrow = {
        ...(
          await invoke(a, "table.alter", {
            rdb,
            branch: "original",
            schema: "public",
            table: "rollback_narrow",
            local_changes: [],
            column: "p",
            alterColumn: { type: "varchar(4)" },
            retainValues: true,
          })
        ).changes[0],
        id: randomUUID(),
        targetId,
        seq: 1,
        version: 1,
        recordedBy: a.id,
        recordedAgent: null,
        recordedAt: new Date().toISOString(),
      };
      delete step1Narrow.branch;
      const step2Idx = {
        ...(
          await invoke(a, "index.create", {
            rdb,
            branch: "original",
            schema: "public",
            table: "rollback_narrow",
            local_changes: [step1Narrow],
            index: "shared_idx_collision",
            columns: ["q"],
          })
        ).changes[0],
        id: randomUUID(),
        targetId,
        seq: 2,
        version: 1,
        recordedBy: a.id,
        recordedAgent: null,
        recordedAt: new Date().toISOString(),
      };
      delete step2Idx.branch;

      // Occupy the index name on other_table (rollback_narrow's definitionHash is untouched!).
      await pg.begin(async (c) => {
        await c`set local role ws_sql_writer`;
        await c`create index shared_idx_collision on public.other_table(x)`;
      });
      const histBeforeRollback = (await historyList()).length;
      const rolled = await invoke(a, "data.apply", {
        rdb,
        requestId: postId(),
        dataChanges: [step1Narrow, step2Idx],
      });
      assert.equal(rolled.state, "conflicts");
      assert.equal(rolled.conflicts[0].id, step2Idx.id);
      assert.deepEqual(
        await columnsOf("public.rollback_narrow"),
        colsBeforeRollback,
      );
      assert.deepEqual(
        Array.from(await pg`select p from public.rollback_narrow`, (r) => r.p),
        ["untruncated_value"],
      );
      assert.equal((await historyList()).length, histBeforeRollback);

      // Atomic rollback 2 (Issue PR merge): step 1 (index.drop) runs inside tx,
      // step 2 (narrow) conflicts due to concurrent external row update ->
      // checkData reports conflictCount=1, merge fails, dropped index is restored!
      await createTable(
        "rollback_pr",
        [
          {
            name: "id",
            type: "bigint",
            primaryKey: true,
            defaultValue: "generated by default as identity",
          },
          { name: "p", type: "text" },
          { name: "q", type: "text" },
        ],
        `insert into public.rollback_pr(p,q) values ('before_edit','q1');
         create index rollback_pr_p_idx on public.rollback_pr(p);`,
      );
      await invoke(a, "rdb.update", { rdbId: rdb, require_review: true });
      const prTarget = postId();
      const prStep1 = {
        ...(
          await invoke(a, "index.drop", {
            rdb,
            branch,
            schema: "public",
            table: "rollback_pr",
            local_changes: [],
            index: "rollback_pr_p_idx",
          })
        ).changes[0],
        id: randomUUID(),
        targetId: prTarget,
        seq: 1,
        version: 1,
        recordedBy: a.id,
        recordedAgent: null,
        recordedAt: new Date().toISOString(),
      };
      delete prStep1.branch;
      const prStep2 = {
        ...(
          await invoke(a, "table.alter", {
            rdb,
            branch,
            schema: "public",
            table: "rollback_pr",
            local_changes: [prStep1],
            column: "p",
            alterColumn: { type: "varchar(4)" },
            retainValues: true,
          })
        ).changes[0],
        id: randomUUID(),
        targetId: prTarget,
        seq: 2,
        version: 1,
        recordedBy: a.id,
        recordedAgent: null,
        recordedAt: new Date().toISOString(),
      };
      delete prStep2.branch;
      const conflictPrId = postId();
      await invoke(a, "thread.create", {
        id: conflictPrId,
        parentThreadId: branch,
        body: "Will fail step 2 narrow",
        pull_request: {
          draft: false,
          title: "Atomic rollback PR",
          data_changes: [prStep1, prStep2],
        },
      });
      await pg.begin(async (c) => {
        await c`set local role ws_sql_writer`;
        await c`update public.rollback_pr set p = 'changed_externally'`;
      });
      const checkedConflict = await invoke(b, "pullRequest.checkData", {
        pullRequestId: conflictPrId,
      });
      assert.deepEqual(checkedConflict.mergeBlock, { code: "conflicts" });
      assert.equal(checkedConflict.databases[0].targets[0].conflictCount, 1);
      await invoke(b, "thread.create", {
        id: postId(),
        parentThreadId: conflictPrId,
        body: "Approve anyway",
        review: { verdict: "approve", data_version: 1 },
      });
      const histBeforePrRollback = (await historyList()).length;
      await assert.rejects(
        invoke(b, "pullRequest.merge", {
          pullRequestId: conflictPrId,
          expectedDataVersion: 1,
        }),
        { code: "not_mergeable" },
      );
      assert.deepEqual(await indexesOf("public.rollback_pr"), [
        "rollback_pr_p_idx",
      ]);
      assert.equal((await historyList()).length, histBeforePrRollback);
    },
  );
});

test("P-283 stacked column types: indexed column invalid_input, forged payloads, OID swap, DV-09 10,000 boundary, and out-of-scope guards", async (t) => {
  await withDevices(
    t,
    async ({
      a,
      b,
      invoke,
      rdb,
      branch,
      pg,
      createIssue,
      createTable,
      columnsOf,
      historyList,
    }) => {
      let seq = 0;
      const wrap = ({ branch: _b, ...rest }, targetId) => ({
        ...rest,
        id: randomUUID(),
        targetId: targetId ?? rest.targetId ?? postId(),
        seq: ++seq,
        version: 1,
        recordedBy: a.id,
        recordedAgent: null,
        recordedAt: new Date().toISOString(),
      });

      // 1. Indexed column narrowing & added-column constraint guards.
      await createTable(
        "guard_t",
        [
          {
            name: "id",
            type: "bigint",
            primaryKey: true,
            defaultValue: "generated by default as identity",
          },
          { name: "p", type: "text" },
          { name: "q", type: "text" },
          { name: "n", type: "smallint" },
        ],
        `insert into public.guard_t(p,q,n) values ('abcdef','123456',1);
         create index guard_t_p_idx on public.guard_t(p);`,
      );
      await invoke(a, "rdb.update", { rdbId: rdb, require_review: false });

      const addCol = wrap(
        (
          await invoke(a, "table.alter", {
            rdb,
            branch: "original",
            schema: "public",
            table: "guard_t",
            local_changes: [],
            includeTargetId: true,
            addColumn: { name: "new_c", type: "text" },
          })
        ).changes[0],
      );
      // Stacked after addColumn, narrowing ordinary-indexed column p now succeeds.
      const narrowIndexedP = await invoke(a, "table.alter", {
        rdb,
        branch: "original",
        schema: "public",
        table: "guard_t",
        local_changes: [addCol],
        column: "p",
        alterColumn: { type: "varchar(4)" },
        retainValues: true,
      });
      assert.equal(
        narrowIndexedP.changes[0]?.after.column.type,
        "character varying(4)",
      );
      // Branch-created ordinary index on q also allows narrowing q, and dropping that index still works.
      const idxQ = wrap(
        (
          await invoke(a, "index.create", {
            rdb,
            branch: "original",
            schema: "public",
            table: "guard_t",
            local_changes: [addCol],
            includeTargetId: true,
            index: "guard_t_branch_q_idx",
            columns: ["q"],
          })
        ).changes[0],
        addCol.targetId,
      );
      const narrowIndexedQ = await invoke(a, "table.alter", {
        rdb,
        branch: "original",
        schema: "public",
        table: "guard_t",
        local_changes: [addCol, idxQ],
        column: "q",
        alterColumn: { type: "varchar(4)" },
        retainValues: true,
      });
      assert.equal(
        narrowIndexedQ.changes[0]?.after.column.type,
        "character varying(4)",
      );
      const dropBranchIdxQ = wrap(
        (
          await invoke(a, "index.drop", {
            rdb,
            branch: "original",
            schema: "public",
            table: "guard_t",
            local_changes: [addCol, idxQ],
            includeTargetId: true,
            index: "guard_t_branch_q_idx",
          })
        ).changes[0],
        addCol.targetId,
      );
      const narrowQAfterDrop = wrap(
        (
          await invoke(a, "table.alter", {
            rdb,
            branch: "original",
            schema: "public",
            table: "guard_t",
            local_changes: [addCol, idxQ, dropBranchIdxQ],
            includeTargetId: true,
            column: "q",
            alterColumn: { type: "varchar(4)" },
            retainValues: true,
          })
        ).changes[0],
        addCol.targetId,
      );
      assert.equal(narrowQAfterDrop.after.column.type, "character varying(4)");

      // Branch-created ordinary index on added column now allows narrowing that added column.
      const idxNew = wrap(
        (
          await invoke(a, "index.create", {
            rdb,
            branch: "original",
            schema: "public",
            table: "guard_t",
            local_changes: [addCol],
            includeTargetId: true,
            index: "guard_t_new_c_idx",
            columns: ["new_c"],
          })
        ).changes[0],
        addCol.targetId,
      );
      const narrowAddedIndexed = await invoke(a, "table.alter", {
        rdb,
        branch: "original",
        schema: "public",
        table: "guard_t",
        local_changes: [addCol, idxNew],
        column: "new_c",
        alterColumn: { type: "varchar(4)" },
        retainValues: true,
      });
      assert.equal(
        narrowAddedIndexed.changes[0]?.after.column.type,
        "character varying(4)",
      );

      // Unique added column cannot be widened or narrowed.
      const addUniq = wrap(
        (
          await invoke(a, "table.alter", {
            rdb,
            branch: "original",
            schema: "public",
            table: "guard_t",
            local_changes: [],
            includeTargetId: true,
            addColumn: { name: "uniq_c", type: "varchar(20)", unique: true },
          })
        ).changes[0],
      );
      await assert.rejects(
        invoke(a, "table.alter", {
          rdb,
          branch: "original",
          schema: "public",
          table: "guard_t",
          local_changes: [addUniq],
          column: "uniq_c",
          alterColumn: { type: "varchar(40)" },
        }),
        { code: "invalid_input" },
      );
      await assert.rejects(
        invoke(a, "table.alter", {
          rdb,
          branch: "original",
          schema: "public",
          table: "guard_t",
          local_changes: [addUniq],
          column: "uniq_c",
          alterColumn: { type: "varchar(10)" },
          retainValues: true,
        }),
        { code: "invalid_input" },
      );

      // Dropping (400) or renaming (404) an added column after changing its type remains blocked.
      const narrowNew = wrap(
        (
          await invoke(a, "table.alter", {
            rdb,
            branch: "original",
            schema: "public",
            table: "guard_t",
            local_changes: [addCol],
            includeTargetId: true,
            column: "new_c",
            alterColumn: { type: "varchar(10)" },
            retainValues: true,
          })
        ).changes[0],
        addCol.targetId,
      );
      await assert.rejects(
        invoke(a, "table.alter", {
          rdb,
          branch: "original",
          schema: "public",
          table: "guard_t",
          local_changes: [addCol, narrowNew],
          dropColumn: "new_c",
        }),
        { code: "invalid_input" },
      );
      await assert.rejects(
        invoke(a, "table.alter", {
          rdb,
          branch: "original",
          schema: "public",
          table: "guard_t",
          local_changes: [addCol, narrowNew],
          column: "new_c",
          newName: "new_c_renamed",
        }),
        { code: "not_found" },
      );

      // 2. Forged number: null targeting original column & forged positive number targeting added column.
      const validNarrowQ = wrap(
        (
          await invoke(a, "table.alter", {
            rdb,
            branch: "original",
            schema: "public",
            table: "guard_t",
            local_changes: [],
            includeTargetId: true,
            column: "q",
            alterColumn: { type: "varchar(4)" },
            retainValues: true,
          })
        ).changes[0],
      );
      const forgedNullNarrow = {
        ...validNarrowQ,
        id: randomUUID(),
        seq: ++seq,
        before: {
          ...validNarrowQ.before,
          column: { ...validNarrowQ.before.column, number: null },
        },
        after: {
          ...validNarrowQ.after,
          column: { ...validNarrowQ.after.column, number: null },
        },
      };
      const colsBeforeGuard = await columnsOf("public.guard_t");
      const forgedApply = await invoke(a, "data.apply", {
        rdb,
        requestId: postId(),
        dataChanges: [forgedNullNarrow],
      });
      assert.equal(forgedApply.state, "conflicts");
      assert.deepEqual(await columnsOf("public.guard_t"), colsBeforeGuard);

      const forgedPositiveOnNew = {
        ...narrowNew,
        id: randomUUID(),
        seq: ++seq,
        before: {
          ...narrowNew.before,
          column: { ...narrowNew.before.column, number: 5 },
        },
        after: {
          ...narrowNew.after,
          column: { ...narrowNew.after.column, number: 5 },
        },
      };
      const forgedNewApply = await invoke(a, "data.apply", {
        rdb,
        requestId: postId(),
        dataChanges: [addCol, forgedPositiveOnNew],
      });
      assert.equal(forgedNewApply.state, "conflicts");
      assert.equal(forgedNewApply.conflicts[0].id, forgedPositiveOnNew.id);
      assert.deepEqual(await columnsOf("public.guard_t"), colsBeforeGuard);

      // 3. Same-name table replacement (OID swap) is rejected with partial apply 0.
      await createTable(
        "swap_t",
        [
          {
            name: "id",
            type: "bigint",
            primaryKey: true,
            defaultValue: "generated by default as identity",
          },
          { name: "p", type: "text" },
        ],
        `insert into public.swap_t(p) values ('abcdef')`,
      );
      await invoke(a, "rdb.update", { rdbId: rdb, require_review: false });
      const swapAdd = wrap(
        (
          await invoke(a, "table.alter", {
            rdb,
            branch: "original",
            schema: "public",
            table: "swap_t",
            local_changes: [],
            includeTargetId: true,
            addColumn: { name: "extra", type: "text" },
          })
        ).changes[0],
      );
      const swapNarrow = wrap(
        (
          await invoke(a, "table.alter", {
            rdb,
            branch: "original",
            schema: "public",
            table: "swap_t",
            local_changes: [swapAdd],
            includeTargetId: true,
            column: "p",
            alterColumn: { type: "varchar(4)" },
            retainValues: true,
          })
        ).changes[0],
        swapAdd.targetId,
      );
      await pg.begin(async (c) => {
        await c`set local role ws_sql_writer`;
        await c`drop table public.swap_t`;
        await c`create table public.swap_t (id bigint primary key generated by default as identity, p text)`;
        await c`insert into public.swap_t(p) values ('abcdef')`;
      });
      const swappedRes = await invoke(a, "data.apply", {
        rdb,
        requestId: postId(),
        dataChanges: [swapAdd, swapNarrow],
      });
      assert.equal(swappedRes.state, "conflicts");
      assert.equal((await columnsOf("public.swap_t")).length, 2);

      // 4. Stacked comment.set and table.rename after narrow are both supported.
      for (const input of [
        { description: "Table desc" },
        { column: "q", description: "Col desc" },
      ]) {
        const res = await invoke(a, "comment.set", {
          rdb,
          branch: "original",
          schema: "public",
          table: "guard_t",
          local_changes: [validNarrowQ],
          ...input,
        });
        assert.equal(res.changes.length, 1);
      }
      const renameAfterNarrow = await invoke(a, "table.rename", {
        rdb,
        branch: "original",
        schema: "public",
        table: "guard_t",
        local_changes: [validNarrowQ],
        newName: "guard_t_renamed",
      });
      assert.equal(
        renameAfterNarrow.changes[0]?.after.name,
        "guard_t_renamed",
      );

      // 5. DV-09 10,000-row boundary: 10,000 kept + revertible, 10,001 not_kept + revert blocked,
      //    and 6,000 + 6,000 stacked narrows sharing the 10,000 budget!
      await createTable(
        "dv09_exact",
        [
          {
            name: "id",
            type: "bigint",
            primaryKey: true,
            defaultValue: "generated by default as identity",
          },
          { name: "p", type: "text" },
        ],
        `insert into public.dv09_exact(p) select 'val_' || g from generate_series(1, 10000) g`,
      );
      await invoke(a, "rdb.update", { rdbId: rdb, require_review: true });
      const dv09Add = wrap(
        (
          await invoke(a, "table.alter", {
            rdb,
            branch,
            schema: "public",
            table: "dv09_exact",
            local_changes: [],
            includeTargetId: true,
            addColumn: { name: "flag", type: "text" },
          })
        ).changes[0],
      );
      const dv09ExactNarrow = wrap(
        (
          await invoke(a, "table.alter", {
            rdb,
            branch,
            schema: "public",
            table: "dv09_exact",
            local_changes: [dv09Add],
            includeTargetId: true,
            column: "p",
            alterColumn: { type: "varchar(6)" },
            retainValues: true,
          })
        ).changes[0],
        dv09Add.targetId,
      );
      assert.equal(dv09ExactNarrow.keptValues.kind, "rows");
      assert.equal(dv09ExactNarrow.keptValues.rows.length, 10000);
      const prExact = postId();
      await invoke(a, "thread.create", {
        id: prExact,
        parentThreadId: branch,
        body: "10000 rows exact",
        pull_request: {
          draft: false,
          title: "DV-09 10000 rows",
          data_changes: [dv09Add, dv09ExactNarrow],
        },
      });
      assert.equal(
        (await invoke(b, "pullRequest.checkData", { pullRequestId: prExact }))
          .databases[0].targets[0].conflictCount,
        0,
      );
      await invoke(b, "thread.create", {
        id: postId(),
        parentThreadId: prExact,
        body: "Approve",
        review: { verdict: "approve", data_version: 1 },
      });
      await invoke(b, "pullRequest.merge", {
        pullRequestId: prExact,
        expectedDataVersion: 1,
      });
      const exactHist = (await historyList())[0];
      assert.ok(!exactHist.revertBlockedByUnkeptData);
      const revExact = await invoke(a, "dataHistory.revert", {
        id: exactHist.id,
        branch: await createIssue("Revert 10000"),
        local_changes: [],
        includeRetainedTypeChanges: true,
      });
      assert.deepEqual(revExact.conflicts, [dv09Add.id]);
      assert.equal(revExact.changes.length, 1);
      assert.deepEqual(revExact.changes[0].before.skipped, []);

      // 10,001 rows -> not_kept + revertBlockedByUnkeptData: true + revert 409.
      await createTable(
        "dv09_over",
        [
          {
            name: "id",
            type: "bigint",
            primaryKey: true,
            defaultValue: "generated by default as identity",
          },
          { name: "p", type: "text" },
        ],
        `insert into public.dv09_over(p) select 'val_' || g from generate_series(1, 10001) g`,
      );
      await invoke(a, "rdb.update", { rdbId: rdb, require_review: true });
      const overIssue = await createIssue("DV-09 10001 rows");
      const overAdd = wrap(
        (
          await invoke(a, "table.alter", {
            rdb,
            branch: overIssue,
            schema: "public",
            table: "dv09_over",
            local_changes: [],
            includeTargetId: true,
            addColumn: { name: "flag", type: "text" },
          })
        ).changes[0],
      );
      const overNarrow = wrap(
        (
          await invoke(a, "table.alter", {
            rdb,
            branch: overIssue,
            schema: "public",
            table: "dv09_over",
            local_changes: [overAdd],
            includeTargetId: true,
            column: "p",
            alterColumn: { type: "varchar(6)" },
            retainValues: true,
          })
        ).changes[0],
        overAdd.targetId,
      );
      assert.deepEqual(overNarrow.keptValues, {
        kind: "not_kept",
        rowCount: 10001,
      });
      assert.deepEqual(overNarrow.before.versions, []);
      const prOver = postId();
      await invoke(a, "thread.create", {
        id: prOver,
        parentThreadId: overIssue,
        body: "10001 rows",
        pull_request: {
          draft: false,
          title: "DV-09 10001 rows",
          data_changes: [overAdd, overNarrow],
        },
      });
      assert.equal(
        (await invoke(b, "pullRequest.checkData", { pullRequestId: prOver }))
          .databases[0].targets[0].conflictCount,
        0,
      );
      await invoke(b, "thread.create", {
        id: postId(),
        parentThreadId: prOver,
        body: "Approve",
        review: { verdict: "approve", data_version: 1 },
      });
      await invoke(b, "pullRequest.merge", {
        pullRequestId: prOver,
        expectedDataVersion: 1,
      });
      const overHist = (await historyList())[0];
      assert.equal(overHist.revertBlockedByUnkeptData, true);
      await assert.rejects(
        invoke(a, "dataHistory.revert", {
          id: overHist.id,
          branch: await createIssue("Revert 10001 blocked"),
          local_changes: [],
          includeRetainedTypeChanges: true,
        }),
        { code: "conflict" },
      );

      // 6,000 rows + two stacked narrows sharing the 10,000 budget + subsequent addColumn!
      await createTable(
        "dv09_shared",
        [
          {
            name: "id",
            type: "bigint",
            primaryKey: true,
            defaultValue: "generated by default as identity",
          },
          { name: "p", type: "text" },
          { name: "q", type: "text" },
        ],
        `insert into public.dv09_shared(p,q) select 'p_' || g, 'q_' || g from generate_series(1, 6000) g`,
      );
      await invoke(a, "rdb.update", { rdbId: rdb, require_review: true });
      const sharedIssue = await createIssue("DV-09 shared budget");
      const shNarrowP = wrap(
        (
          await invoke(a, "table.alter", {
            rdb,
            branch: sharedIssue,
            schema: "public",
            table: "dv09_shared",
            local_changes: [],
            includeTargetId: true,
            column: "p",
            alterColumn: { type: "varchar(4)" },
            retainValues: true,
          })
        ).changes[0],
      );
      assert.equal(shNarrowP.keptValues.kind, "rows");
      assert.equal(shNarrowP.keptValues.rows.length, 6000);
      const shNarrowQ = wrap(
        (
          await invoke(a, "table.alter", {
            rdb,
            branch: sharedIssue,
            schema: "public",
            table: "dv09_shared",
            local_changes: [shNarrowP],
            includeTargetId: true,
            column: "q",
            alterColumn: { type: "varchar(4)" },
            retainValues: true,
          })
        ).changes[0],
        shNarrowP.targetId,
      );
      assert.deepEqual(shNarrowQ.keptValues, {
        kind: "not_kept",
        rowCount: 6000,
      });
      const shAdd = wrap(
        (
          await invoke(a, "table.alter", {
            rdb,
            branch: sharedIssue,
            schema: "public",
            table: "dv09_shared",
            local_changes: [shNarrowP, shNarrowQ],
            includeTargetId: true,
            addColumn: { name: "done", type: "text" },
          })
        ).changes[0],
        shNarrowP.targetId,
      );
      const prShared = postId();
      await invoke(a, "thread.create", {
        id: prShared,
        parentThreadId: sharedIssue,
        body: "Shared budget",
        pull_request: {
          draft: false,
          title: "DV-09 shared budget",
          data_changes: [shNarrowP, shNarrowQ, shAdd],
        },
      });
      assert.equal(
        (await invoke(b, "pullRequest.checkData", { pullRequestId: prShared }))
          .databases[0].targets[0].conflictCount,
        0,
      );
      await invoke(b, "thread.create", {
        id: postId(),
        parentThreadId: prShared,
        body: "Approve",
        review: { verdict: "approve", data_version: 1 },
      });
      await invoke(b, "pullRequest.merge", {
        pullRequestId: prShared,
        expectedDataVersion: 1,
      });
      const sharedHist = (await historyList())[0];
      assert.equal(sharedHist.revertBlockedByUnkeptData, true);
    },
  );
});
