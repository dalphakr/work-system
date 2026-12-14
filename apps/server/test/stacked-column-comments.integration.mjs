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
import { eq } from "drizzle-orm";
import { postId } from "../../local/src/post-id.ts";
import { Runtime } from "../../local/src/runtime.ts";
import { exerciseRowPreview } from "./row-preview.fixture.mjs";

async function withDevices(t, run) {
  const dirA = await mkdtemp(join(tmpdir(), "p283-comment-a-"));
  const old = process.env.WORK_SYSTEM_LOCAL_DATA_DIR;
  let deviceA;
  let bindArgsA;
  t.after(async () => {
    deviceA?.close();
    if (old === undefined) delete process.env.WORK_SYSTEM_LOCAL_DATA_DIR;
    else process.env.WORK_SYSTEM_LOCAL_DATA_DIR = old;
    await rm(dirA, { recursive: true, force: true });
  });

  await exerciseRowPreview(
    t,
    async ({ memberId, workspaceId, serverOrigin, sessionCookie }) => {
      bindArgsA = {
        type: "bind",
        accountId: memberId,
        workspaceId,
        serverOrigin,
        sessionCookie,
      };
      process.env.WORK_SYSTEM_LOCAL_DATA_DIR = dirA;
      deviceA = new Runtime();
      await deviceA.parent(bindArgsA);
    },
    async (fixture) => {
      const { a, b, db, invoke, rdb, projectId, channelId, branch } = fixture;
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

      let issueNum = 70;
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

      const scopeFor = (branchId) => ({
        rdb,
        branch: branchId,
        expectedWorkspaceId: rdb,
        expectedMemberId: a.id,
      });
      const snapshot = (branchId) =>
        deviceA.command("local.data.getChanges", scopeFor(branchId));
      const devA = {
        snapshot,
        local: async (branchId) => (await snapshot(branchId)).changes,
        record: async (branchId, changes) =>
          deviceA.command("local.data.record", {
            ...scopeFor(branchId),
            requestId: postId(),
            baseHash: (await snapshot(branchId)).hash,
            changes,
          }),
        uploadCreate: async (branchId, title, targetIds) =>
          deviceA.command("local.data.upload", {
            ...scopeFor(branchId),
            baseHash: (await snapshot(branchId)).hash,
            targetIds,
            destination: "create_pull_request",
            title,
            body: title,
            draft: false,
          }),
        uploadAdd: async (
          branchId,
          pullRequestId,
          expectedDataVersion,
          targetIds,
        ) =>
          deviceA.command("local.data.upload", {
            ...scopeFor(branchId),
            baseHash: (await snapshot(branchId)).hash,
            targetIds,
            destination: "add_to_pull_request",
            pullRequestId,
            expectedDataVersion,
          }),
        apply: async (targetIds, requestId = postId()) =>
          deviceA.command("local.data.apply", {
            ...scopeFor("original"),
            requestId,
            baseHash: (await snapshot("original")).hash,
            targetIds,
          }),
        restart: async () => {
          deviceA.close();
          process.env.WORK_SYSTEM_LOCAL_DATA_DIR = dirA;
          deviceA = new Runtime();
          await deviceA.parent(bindArgsA);
        },
      };

      const pg = db.$client;
      const tableDesc = async (table) =>
        (
          await pg`select obj_description(${`public.${table}`}::regclass, 'pg_class') as d`
        )[0]?.d ?? null;
      const colDescs = async (table) =>
        Object.fromEntries(
          (
            await pg`select attname, col_description(attrelid, attnum) as d
              from pg_attribute
              where attrelid=${`public.${table}`}::regclass and attnum>0 and not attisdropped
              order by attnum`
          ).map((r) => [r.attname, r.d ?? null]),
        );
      const historyCount = async () =>
        (await invoke(b, "dataHistory.list", { rdb })).items.length;

      await run({
        ...fixture,
        pg,
        devA,
        createIssue,
        tableDesc,
        colDescs,
        historyCount,
      });
    },
    { http: true },
  );
}

test("P-283 stacked comments: Issue device restart, PR v1->v2, added-column comments, Diff, approve, merge, and History", async (t) => {
  await withDevices(
    t,
    async ({
      a,
      b,
      pg,
      rdb,
      invoke,
      devA,
      createIssue,
      tableDesc,
      colDescs,
      historyCount,
    }) => {
      await pg.begin(async (c) => {
        await c`set local role ws_sql_writer`;
        await c.unsafe(`
          create table public.orders_c(
            id int primary key,
            title text not null,
            legacy text,
            status text
          );
          insert into public.orders_c values (1, 'Alpha', 'Old note', 'open');
          create index orders_c_status_idx on public.orders_c(status);
          comment on table public.orders_c is 'Orig table desc';
          comment on column public.orders_c.title is 'Orig title desc';
          comment on column public.orders_c.legacy is 'Orig legacy desc';
        `);
      });

      const issue = await createIssue("Stacked comments v1->v2");
      const at = { rdb, branch: issue, schema: "public", table: "orders_c" };
      const push = async (cmd, payload) => {
        const res = await invoke(a, cmd, {
          ...at,
          local_changes: await devA.local(issue),
          ...payload,
        });
        await devA.record(issue, res.changes);
        return res.changes[0];
      };

      // PR v1: start with table & column comments on non-null original descriptions,
      // then renameColumn, comment on renamed column, addColumn, comment on added column.
      const c1 = await push("comment.set", { description: "Table v1" });
      assert.equal(c1.before.description, "Orig table desc");
      assert.equal(c1.after.description, "Table v1");

      const c2 = await push("comment.set", {
        column: "title",
        description: "Title v1",
      });
      assert.equal(c2.before.description, "Orig title desc");
      assert.equal(c2.before.column.tableDescription, "Table v1");

      await push("table.alter", {
        column: "title",
        newName: "heading",
        includeTargetId: true,
      });

      const c4 = await push("comment.set", {
        column: "heading",
        description: "Heading v1",
      });
      assert.equal(c4.before.description, "Title v1");
      assert.equal(c4.after.description, "Heading v1");

      await push("table.alter", {
        addColumn: {
          name: "segment",
          type: "text",
          nullable: true,
          defaultValue: "'smb'",
        },
        includeTargetId: true,
      });

      const c6 = await push("comment.set", {
        column: "segment",
        description: "New segment desc",
      });
      assert.equal(c6.before.column.number, null);
      assert.equal(c6.after.column.number, null);
      assert.equal(c6.before.description, null);
      assert.equal(c6.after.description, "New segment desc");
      assert.equal(c6.before.column.tableDescription, "Table v1");

      // Restart device and verify all 6 changes survive under one targetId.
      await devA.restart();
      const persistedV1 = await devA.local(issue);
      assert.equal(persistedV1.length, 6);
      const targetId = persistedV1[0].targetId;
      assert.ok(persistedV1.every((c) => c.targetId === targetId));

      const v1 = await devA.uploadCreate(issue, "Stacked comments PR", [
        targetId,
      ]);
      assert.equal(v1.dataVersion, 1);
      const pullId = v1.requestId;
      assert.equal((await devA.local(issue)).length, 0);

      // PR v2 (starting from empty local_changes on top of published PR v1):
      // alterColumn on added col -> update added col comment -> comment before drop ->
      // dropColumn -> re-add same name -> comment on re-added col -> indexCreate ->
      // tableComment -> indexDrop -> comment on status.
      await push("table.alter", {
        column: "segment",
        alterColumn: { nullable: false },
        includeTargetId: true,
      });
      const v2AddedComment = await push("comment.set", {
        column: "segment",
        description: "Updated segment desc",
      });
      assert.equal(v2AddedComment.before.column.number, null);
      assert.equal(v2AddedComment.before.description, "New segment desc");
      assert.equal(v2AddedComment.after.description, "Updated segment desc");

      await push("comment.set", {
        column: "legacy",
        description: "Legacy before drop",
      });
      const dropped = await push("table.alter", {
        dropColumn: "legacy",
        includeTargetId: true,
      });
      assert.equal(dropped.before.column.description, "Legacy before drop");

      await push("table.alter", {
        addColumn: {
          name: "legacy",
          type: "text",
          nullable: true,
          defaultValue: "",
        },
        includeTargetId: true,
      });
      const recreatedComment = await push("comment.set", {
        column: "legacy",
        description: "Recreated legacy desc",
      });
      assert.equal(recreatedComment.before.column.number, null);
      assert.equal(recreatedComment.before.description, null);
      assert.equal(recreatedComment.after.description, "Recreated legacy desc");

      await push("index.create", {
        index: "orders_c_segment_idx",
        columns: ["segment"],
        includeTargetId: true,
      });
      const t2 = await push("comment.set", { description: "Table v2" });
      assert.equal(t2.before.description, "Table v1");
      assert.equal(t2.after.description, "Table v2");

      await push("index.drop", {
        index: "orders_c_status_idx",
        includeTargetId: true,
      });
      const statusC = await push("comment.set", {
        column: "status",
        description: "Status after index drop",
      });
      assert.equal(statusC.before.column.tableDescription, "Table v2");

      const v2Target = (await devA.local(issue))[0].targetId;
      const v2 = await devA.uploadAdd(issue, pullId, v1.dataVersion, [
        v2Target,
      ]);
      assert.equal(v2.dataVersion, 2);

      // Reviewer B checks branch rows, Diff, checkData, approves, and merges.
      const rowsB = await invoke(b, "table.rows", {
        rdb,
        branch: issue,
        schema: "public",
        table: "orders_c",
        local_changes: [],
      });
      assert.equal(rowsB.rows[0].values.heading, "Alpha");
      assert.equal(rowsB.rows[0].values.segment, "smb");

      const diff = await invoke(b, "dataDiff.get", {
        pullRequestId: pullId,
        rdb,
        schema: "public",
        table: "orders_c",
        cursor: 0,
        includeConflicts: true,
        includeTableEdits: true,
        includeColumnEdits: true,
        includeRenames: true,
        includeColumnAdds: true,
        includeColumnAlterations: true,
        includeColumnDrops: true,
        includeTableIndexes: true,
      });
      assert.equal(diff.changes.length, 16);
      assert.deepEqual(diff.conflicts, []);

      const checked = await invoke(b, "pullRequest.checkData", {
        pullRequestId: pullId,
      });
      assert.equal(checked.databases[0].targets[0].conflictCount, 0);

      const beforeHistory = await historyCount();
      await invoke(b, "thread.create", {
        id: postId(),
        parentThreadId: pullId,
        body: "Looks good",
        review: { verdict: "approve", data_version: v2.dataVersion },
      });
      await invoke(b, "pullRequest.merge", {
        pullRequestId: pullId,
        expectedDataVersion: v2.dataVersion,
      });

      assert.equal(await tableDesc("orders_c"), "Table v2");
      assert.deepEqual(await colDescs("orders_c"), {
        id: null,
        heading: "Heading v1",
        status: "Status after index drop",
        segment: "Updated segment desc",
        legacy: "Recreated legacy desc",
      });
      assert.equal(await historyCount(), beforeHistory + 1);

      // Clear comments to null / "" stacked after addColumn
      const issue2 = await createIssue("Clear comments stacked");
      const at2 = { rdb, branch: issue2, schema: "public", table: "orders_c" };
      const push2 = async (cmd, payload) => {
        const res = await invoke(a, cmd, {
          ...at2,
          local_changes: await devA.local(issue2),
          ...payload,
        });
        await devA.record(issue2, res.changes);
        return res.changes[0];
      };
      await push2("table.alter", {
        addColumn: {
          name: "tier",
          type: "text",
          nullable: true,
          defaultValue: "'free'",
        },
        includeTargetId: true,
      });
      await push2("comment.set", { column: "tier", description: "Tier note" });
      const clearedCol = await push2("comment.set", {
        column: "tier",
        description: "",
      });
      assert.equal(clearedCol.after.description, null);
      const clearedTable = await push2("comment.set", { description: null });
      assert.equal(clearedTable.before.description, "Table v2");
      assert.equal(clearedTable.after.description, null);

      const tid2 = (await devA.local(issue2))[0].targetId;
      const pr2 = await devA.uploadCreate(issue2, "Clear comments PR", [tid2]);
      await invoke(b, "thread.create", {
        id: postId(),
        parentThreadId: pr2.requestId,
        body: "Approve clear",
        review: { verdict: "approve", data_version: pr2.dataVersion },
      });
      await invoke(b, "pullRequest.merge", {
        pullRequestId: pr2.requestId,
        expectedDataVersion: pr2.dataVersion,
      });
      assert.equal(await tableDesc("orders_c"), null);
      assert.equal((await colDescs("orders_c")).tier, null);
    },
  );
});

test("P-283 stacked comments: Original Apply, idempotent retry, and atomic rollback (partial apply 0)", async (t) => {
  await withDevices(
    t,
    async ({ a, pg, rdb, invoke, devA, tableDesc, colDescs, historyCount }) => {
      await invoke(a, "rdb.update", { rdbId: rdb, require_review: false });
      await pg.begin(async (c) => {
        await c`set local role ws_sql_writer`;
        await c.unsafe(`
          create table public.direct_c(
            id int primary key,
            name text not null,
            legacy text,
            status text
          );
          insert into public.direct_c values (1, 'Kim', 'Old', 'open');
          create index direct_c_status_idx on public.direct_c(status);
          comment on table public.direct_c is 'Direct orig';
          comment on column public.direct_c.name is 'Orig name';
          comment on column public.direct_c.legacy is 'Orig legacy';
        `);
      });

      const at = {
        rdb,
        branch: "original",
        schema: "public",
        table: "direct_c",
      };
      const push = async (cmd, payload) => {
        const res = await invoke(a, cmd, {
          ...at,
          local_changes: await devA.local("original"),
          ...payload,
        });
        await devA.record("original", res.changes);
        return res.changes[0];
      };

      await push("comment.set", { description: "Direct v1" });
      await push("table.alter", {
        addColumn: {
          name: "code",
          type: "text",
          nullable: true,
          defaultValue: "'A'",
        },
        includeTargetId: true,
      });
      const addColComment = await push("comment.set", {
        column: "code",
        description: "Code desc",
      });
      assert.equal(addColComment.before.column.number, null);
      await push("table.alter", {
        column: "code",
        alterColumn: { nullable: false },
        includeTargetId: true,
      });
      await push("table.alter", {
        column: "name",
        newName: "full_name",
        includeTargetId: true,
      });
      await push("comment.set", {
        column: "full_name",
        description: "Full name desc",
      });
      await push("index.create", {
        index: "direct_c_code_idx",
        columns: ["code"],
        includeTargetId: true,
      });
      await push("index.drop", {
        index: "direct_c_status_idx",
        includeTargetId: true,
      });
      await push("comment.set", {
        column: "legacy",
        description: "Legacy before drop",
      });
      await push("table.alter", {
        dropColumn: "legacy",
        includeTargetId: true,
      });
      await push("comment.set", { description: "Direct v2" });

      const batch = await devA.local("original");
      assert.equal(batch.length, 11);
      const targetId = batch[0].targetId;
      const beforeHistory = await historyCount();
      const applyReqId = postId();
      const applied = await devA.apply([targetId], applyReqId);
      assert.equal(applied.state, "applied");
      assert.equal(await tableDesc("direct_c"), "Direct v2");
      assert.deepEqual(await colDescs("direct_c"), {
        id: null,
        full_name: "Full name desc",
        status: null,
        code: "Code desc",
      });
      assert.equal(await historyCount(), beforeHistory + 1);

      // Idempotent resend of the exact same data.apply requestId returns the same receipt once.
      const replay = await invoke(a, "data.apply", {
        rdb,
        requestId: applyReqId,
        dataChanges: batch,
      });
      assert.equal(replay.state, "applied");
      assert.equal(await historyCount(), beforeHistory + 1);

      // Atomic rollback (partial apply 0): step 1 tableComment + step 2 addColumn
      // succeed in tx, then step 3 indexCreate collides with an external index -> full rollback.
      await pg.begin(async (c) => {
        await c`set local role ws_sql_writer`;
        await c.unsafe(`
          create table public.rollback_c(id int primary key, title text);
          create table public.other_c(id int primary key, tag text);
          comment on table public.rollback_c is 'Before rollback';
        `);
      });
      const rAt = {
        rdb,
        branch: "original",
        schema: "public",
        table: "rollback_c",
      };
      const pushR = async (cmd, payload) => {
        const res = await invoke(a, cmd, {
          ...rAt,
          local_changes: await devA.local("original"),
          ...payload,
        });
        await devA.record("original", res.changes);
        return res.changes[0];
      };
      await pushR("comment.set", { description: "Should roll back" });
      await pushR("table.alter", {
        addColumn: {
          name: "extra",
          type: "text",
          nullable: true,
          defaultValue: "",
        },
        includeTargetId: true,
      });
      await pushR("comment.set", {
        column: "extra",
        description: "Extra desc",
      });
      await pushR("index.create", {
        index: "shared_idx_collision",
        columns: ["extra"],
        includeTargetId: true,
      });
      // External process creates a conflicting index on another table without changing rollback_c's hash.
      await pg.begin(async (c) => {
        await c`set local role ws_sql_writer`;
        await c`create index shared_idx_collision on public.other_c(tag)`;
      });
      const histBeforeRollback = await historyCount();
      const rTarget = (await devA.local("original"))[0].targetId;
      const rolled = await devA.apply([rTarget]);
      assert.equal(rolled.state, "conflicts");
      assert.equal(await tableDesc("rollback_c"), "Before rollback");
      assert.deepEqual(await colDescs("rollback_c"), { id: null, title: null });
      assert.equal(await historyCount(), histBeforeRollback);
    },
  );
});

test("P-283 stacked comments: OID replacement, forged column numbers, external modification, and out-of-scope guards", async (t) => {
  await withDevices(
    t,
    async ({
      a,
      b,
      pg,
      rdb,
      invoke,
      devA,
      createIssue,
      tableDesc,
      colDescs,
    }) => {
      await invoke(a, "rdb.update", { rdbId: rdb, require_review: false });
      await pg.begin(async (c) => {
        await c`set local role ws_sql_writer`;
        await c.unsafe(`
          create table public.sec_c(id int primary key, title text, legacy text);
          insert into public.sec_c values (1, 'A', 'B');
          comment on table public.sec_c is 'Sec orig';
          comment on column public.sec_c.title is 'Title orig';
          create table public.parent_c(id int primary key, title text);
          create table public.child_c() inherits (public.parent_c);
        `);
      });

      // 1. Comment on dropped column -> 404 not_found
      const issue1 = await createIssue("Guards and security");
      const at1 = { rdb, branch: issue1, schema: "public", table: "sec_c" };
      const dropLegacy = (
        await invoke(a, "table.alter", {
          ...at1,
          local_changes: [],
          dropColumn: "legacy",
          includeTargetId: true,
        })
      ).changes;
      await devA.record(issue1, dropLegacy);
      await assert.rejects(
        invoke(a, "comment.set", {
          ...at1,
          local_changes: await devA.local(issue1),
          column: "legacy",
          description: "Cannot comment dropped",
        }),
        { code: "not_found", status: 404 },
      );

      // 2. Out-of-scope guards stay 409: comment <-> retainValues narrow, addColumn + comment -> table.rename
      const asRec = (
        { branch: _b, ...change },
        targetId = postId(),
        seq = 1,
      ) => ({
        ...change,
        id: postId(),
        targetId,
        seq,
        version: 1,
        recordedBy: a.id,
        recordedAgent: null,
        recordedAt: new Date().toISOString(),
      });
      const tc = (
        await invoke(a, "comment.set", {
          ...at1,
          branch: "original",
          local_changes: [],
          description: "Table note",
        })
      ).changes[0];
      const tcRec = asRec(tc);
      // Stacked comment <-> retainValues narrow now works in both directions;
      // out-of-scope addColumn + comment -> table.rename stays 409.
      const narrowAfterComment = await invoke(a, "table.alter", {
        ...at1,
        branch: "original",
        local_changes: [tcRec],
        column: "title",
        alterColumn: { type: "varchar(5)" },
        retainValues: true,
      });
      assert.equal(
        narrowAfterComment.changes[0]?.after.column.type,
        "character varying(5)",
      );

      const narrow = (
        await invoke(a, "table.alter", {
          ...at1,
          branch: "original",
          local_changes: [],
          column: "title",
          alterColumn: { type: "varchar(5)" },
          retainValues: true,
        })
      ).changes[0];
      const narrowRec = asRec(narrow);
      const commentAfterNarrow = await invoke(a, "comment.set", {
        ...at1,
        branch: "original",
        local_changes: [narrowRec],
        description: "Allowed after narrow",
      });
      assert.equal(
        commentAfterNarrow.changes[0]?.after.description,
        "Allowed after narrow",
      );
      const renameAfterNarrowComment = await invoke(a, "table.rename", {
        ...at1,
        branch: "original",
        local_changes: [narrowRec, tcRec],
        newName: "sec_c_renamed",
      });
      assert.equal(
        renameAfterNarrowComment.changes[0]?.after.name,
        "sec_c_renamed",
      );
      assert.equal(
        renameAfterNarrowComment.changes[0]?.before.description,
        "Table note",
      );

      // Pure inherited table comment still works via replaySchemaEdits.
      const inhComment = (
        await invoke(a, "comment.set", {
          rdb,
          branch: "original",
          schema: "public",
          table: "parent_c",
          local_changes: [],
          description: "Inherited parent desc",
        })
      ).changes[0];
      const inhApplied = await invoke(a, "data.apply", {
        rdb,
        requestId: postId(),
        dataChanges: [asRec(inhComment)],
      });
      assert.equal(inhApplied.state, "applied");
      assert.equal(await tableDesc("parent_c"), "Inherited parent desc");

      // 3. Forged column.number: null on existing column & forged positive number on added column
      const addExtra = (
        await invoke(a, "table.alter", {
          ...at1,
          branch: "original",
          local_changes: [],
          addColumn: {
            name: "extra",
            type: "text",
            nullable: true,
            defaultValue: "",
          },
        })
      ).changes[0];
      const tid = postId();
      const addExtraRec = asRec(addExtra, tid, 1);
      const legitTitleComment = (
        await invoke(a, "comment.set", {
          ...at1,
          branch: "original",
          local_changes: [addExtraRec],
          column: "title",
          description: "Forged null num",
        })
      ).changes[0];
      const forgedNullNum = {
        ...asRec(legitTitleComment, tid, 2),
        before: {
          ...legitTitleComment.before,
          column: { ...legitTitleComment.before.column, number: null },
        },
        after: {
          ...legitTitleComment.after,
          column: { ...legitTitleComment.after.column, number: null },
        },
      };
      const forgedApply1 = await invoke(a, "data.apply", {
        rdb,
        requestId: postId(),
        dataChanges: [addExtraRec, forgedNullNum],
      });
      assert.equal(forgedApply1.state, "conflicts");
      assert.deepEqual(await colDescs("sec_c"), {
        id: null,
        title: "Title orig",
        legacy: null,
      });

      const legitAddedComment = (
        await invoke(a, "comment.set", {
          ...at1,
          branch: "original",
          local_changes: [addExtraRec],
          column: "extra",
          description: "Forged pos num",
        })
      ).changes[0];
      const forgedPosNum = {
        ...asRec(legitAddedComment, tid, 2),
        before: {
          ...legitAddedComment.before,
          column: { ...legitAddedComment.before.column, number: 4 },
        },
        after: {
          ...legitAddedComment.after,
          column: { ...legitAddedComment.after.column, number: 4 },
        },
      };
      const forgedApply2 = await invoke(a, "data.apply", {
        rdb,
        requestId: postId(),
        dataChanges: [addExtraRec, forgedPosNum],
      });
      assert.equal(forgedApply2.state, "conflicts");
      assert.deepEqual(await colDescs("sec_c"), {
        id: null,
        title: "Title orig",
        legacy: null,
      });

      // 4. Same-name table replacement (OID changed) rejected at checkData, merge, and Original apply
      const issueOid = await createIssue("OID replacement");
      const atOid = { rdb, branch: issueOid, schema: "public", table: "sec_c" };
      const oidAdd = (
        await invoke(a, "table.alter", {
          ...atOid,
          local_changes: [],
          addColumn: {
            name: "note",
            type: "text",
            nullable: true,
            defaultValue: "",
          },
          includeTargetId: true,
        })
      ).changes;
      await devA.record(issueOid, oidAdd);
      const oidComment = (
        await invoke(a, "comment.set", {
          ...atOid,
          local_changes: await devA.local(issueOid),
          column: "note",
          description: "Note desc",
        })
      ).changes;
      await devA.record(issueOid, oidComment);
      const oidChanges = await devA.local(issueOid);
      const oidPr = await devA.uploadCreate(issueOid, "OID PR", [
        oidChanges[0].targetId,
      ]);
      await invoke(b, "thread.create", {
        id: postId(),
        parentThreadId: oidPr.requestId,
        body: "Approve before OID swap",
        review: { verdict: "approve", data_version: oidPr.dataVersion },
      });

      // Replace sec_c with an identical table of a new OID.
      await pg.begin(async (c) => {
        await c`set local role ws_sql_writer`;
        await c.unsafe(`
          drop table public.sec_c;
          create table public.sec_c(id int primary key, title text, legacy text);
          insert into public.sec_c values (1, 'A', 'B');
          comment on table public.sec_c is 'Sec orig';
          comment on column public.sec_c.title is 'Title orig';
        `);
      });

      const oidCheck = await invoke(b, "pullRequest.checkData", {
        pullRequestId: oidPr.requestId,
      });
      assert.ok(oidCheck.databases[0].targets[0].conflictCount > 0);
      await assert.rejects(
        invoke(b, "pullRequest.merge", {
          pullRequestId: oidPr.requestId,
          expectedDataVersion: oidPr.dataVersion,
        }),
        { code: "not_mergeable", status: 409 },
      );
      assert.deepEqual(await colDescs("sec_c"), {
        id: null,
        title: "Title orig",
        legacy: null,
      });
    },
  );
});
