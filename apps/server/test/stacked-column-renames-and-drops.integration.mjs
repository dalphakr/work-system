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
  const dirA = await mkdtemp(join(tmpdir(), "p283-col-a-"));
  const dirB = await mkdtemp(join(tmpdir(), "p283-col-b-"));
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

      let issueNum = 50;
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

      const makeDevice = (who, dev) => {
        const scopeFor = (branchId) => ({
          rdb,
          branch: branchId,
          expectedWorkspaceId: rdb,
          expectedMemberId: who.id,
        });
        const snapshot = (branchId) =>
          dev.command("local.data.getChanges", scopeFor(branchId));
        const local = async (branchId) => (await snapshot(branchId)).changes;
        const record = async (branchId, changes) =>
          dev.command("local.data.record", {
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
          return dev.command("local.data.upload", {
            ...scopeFor(branchId),
            baseHash: s.hash,
            targetIds: [...new Set(s.changes.map((c) => c.targetId))],
            destination,
            ...extra,
          });
        };
        const applyOriginal = async (requestId = postId()) => {
          const s = await snapshot("original");
          return dev.command("local.data.apply", {
            ...scopeFor("original"),
            requestId,
            baseHash: s.hash,
            targetIds: [...new Set(s.changes.map((c) => c.targetId))],
          });
        };
        return { snapshot, local, record, upload, applyOriginal };
      };

      const devA = makeDevice(a, deviceA);
      const devB = makeDevice(b, deviceB);
      const columnsOf = async (schema, table) =>
        Array.from(
          await db.$client`select attname, format_type(atttypid,atttypmod) as type, attnotnull, pg_get_expr(adbin,adrelid) as def
            from pg_attribute left join pg_attrdef on adrelid=attrelid and adnum=attnum
            where attrelid=${`${schema}.${table}`}::regclass and attnum>0 and not attisdropped order by attnum`,
          (r) => ({
            name: r.attname,
            type: r.type,
            notnull: r.attnotnull,
            def: r.def,
          }),
        );
      const approve = (pullRequestId, version, who = b) =>
        invoke(who, "thread.create", {
          id: postId(),
          parentThreadId: pullRequestId,
          body: "Approved",
          review: { data_version: version, verdict: "approve" },
        });
      const diffOf = (pullRequestId, table, who = b) =>
        invoke(who, "dataDiff.get", {
          pullRequestId,
          rdb,
          schema: "public",
          table,
          cursor: 0,
          includeRenames: true,
          includeColumnAdds: true,
          includeColumnDrops: true,
          includeColumnAlterations: true,
          includeTableIndexes: true,
        });

      await run({
        ...fixture,
        devA,
        devB,
        createIssue,
        columnsOf,
        approve,
        diffOf,
      });
    },
    true,
  );
}

// P-283 a1~a4: single member stacks addColumn with renameColumn or dropColumn
// (both orders) on an Issue branch, uploads (including v1 -> v2 add), reviews,
// merges, checks History, and reverts column drops with retained values.
test("P-283 a1-a4: Issue device recording, PR v1/v2 upload, review, merge, History, and drop Revert PR", async (t) => {
  await withDevices(t, async (ctx) => {
    const {
      a,
      b,
      db,
      rdb,
      invoke,
      devA,
      devB,
      createIssue,
      columnsOf,
      approve,
      diffOf,
    } = ctx;

    await db.$client.begin(async (tx) => {
      await tx`set local role ws_sql_writer`;
      await tx`create table public.t_a1 (id int primary key, title text)`;
      await tx`insert into public.t_a1 values (1,'Alpha'),(2,'Beta')`;
      await tx`create table public.t_a2 (id int primary key, title text)`;
      await tx`insert into public.t_a2 values (1,'Alpha')`;
      await tx`create table public.t_a2_reuse (id int primary key, title text)`;
      await tx`insert into public.t_a2_reuse values (1,'Alpha')`;
      await tx`create table public.t_a3 (id int primary key, legacy text)`;
      await tx`insert into public.t_a3 values (1,'Old'),(2,'Keep2')`;
      await tx`create table public.t_a4 (id int primary key, legacy text)`;
      await tx`insert into public.t_a4 values (1,'Old'),(2,'Keep2')`;
      await tx`create table public.t_a4_reuse (id int primary key, legacy text)`;
      await tx`insert into public.t_a4_reuse values (1,'Old')`;
    });

    // --- a1: addColumn -> renameColumn (same device, single PR v1) ---
    {
      const issue = await createIssue("a1 add then rename");
      const at = { rdb, branch: issue, schema: "public", table: "t_a1" };
      const c1 = await invoke(a, "table.alter", {
        ...at,
        local_changes: await devA.local(issue),
        includeTargetId: true,
        addColumn: { name: "note", type: "text", defaultValue: "'n/a'" },
      });
      await devA.record(issue, c1.changes);
      const c2 = await invoke(a, "table.alter", {
        ...at,
        local_changes: await devA.local(issue),
        includeTargetId: true,
        column: "title",
        newName: "label",
      });
      await devA.record(issue, c2.changes);

      const localList = await devA.local(issue);
      assert.equal(localList.length, 2);
      assert.equal(localList[0].targetId, localList[1].targetId);
      assert.ok(localList[0].seq < localList[1].seq);

      const aRows = await invoke(a, "table.rows", {
        ...at,
        local_changes: localList,
      });
      assert.deepEqual(
        aRows.rows.map((r) => r.values),
        [
          { id: "1", label: "Alpha", note: "n/a" },
          { id: "2", label: "Beta", note: "n/a" },
        ],
      );

      const pr = await devA.upload(issue, "create_pull_request", {
        title: "a1 add+rename",
        body: "a1",
        draft: false,
      });
      assert.equal(pr.dataVersion, 1);

      const bRows = await invoke(b, "table.rows", { ...at, local_changes: [] });
      assert.deepEqual(
        bRows.rows.map((r) => r.values),
        [
          { id: "1", label: "Alpha", note: "n/a" },
          { id: "2", label: "Beta", note: "n/a" },
        ],
      );
      const diff = await diffOf(pr.requestId, "t_a1");
      assert.equal(diff.changes.length, 2);
      assert.equal(diff.changes[0].after.column.name, "note");
      assert.equal(diff.changes[1].after.name, "label");

      const checked = await invoke(b, "pullRequest.getDataChanges", {
        pullRequestId: pr.requestId,
        includeConflicts: true,
        includeReviewState: true,
      });
      assert.equal(checked.databases[0].targets[0].conflictCount, 0);
      assert.equal(checked.reviewState.mergeBlockReason, "review_required");

      await approve(pr.requestId, 1);
      const merged = await invoke(b, "pullRequest.merge", {
        pullRequestId: pr.requestId,
        expectedDataVersion: 1,
      });
      assert.equal(merged.state, "merged");

      const origCols = await columnsOf("public", "t_a1");
      assert.deepEqual(
        origCols.map((c) => c.name),
        ["id", "label", "note"],
      );
      const origRows = await invoke(b, "table.rows", {
        rdb,
        branch: "original",
        schema: "public",
        table: "t_a1",
        local_changes: [],
      });
      assert.deepEqual(
        origRows.rows.map((r) => r.values),
        [
          { id: "1", label: "Alpha", note: "n/a" },
          { id: "2", label: "Beta", note: "n/a" },
        ],
      );
      const hist = await invoke(b, "dataHistory.get", {
        rdb,
        id: merged.applyId,
      });
      assert.equal(hist.changes.length, 2);
      assert.equal(hist.pullRequest?.id, pr.requestId);
    }

    // --- a2: renameColumn -> upload v1 -> addColumn -> add_to_pull_request v2 ---
    {
      const issue = await createIssue("a2 rename then add v1->v2");
      const at = { rdb, branch: issue, schema: "public", table: "t_a2" };
      const c1 = await invoke(a, "table.alter", {
        ...at,
        local_changes: await devA.local(issue),
        includeTargetId: true,
        column: "title",
        newName: "label",
      });
      await devA.record(issue, c1.changes);
      const prV1 = await devA.upload(issue, "create_pull_request", {
        title: "a2 rename+add",
        body: "a2 v1",
        draft: false,
      });
      assert.equal(prV1.dataVersion, 1);
      assert.equal((await devA.local(issue)).length, 0);

      // B reads PR v1 before edit 2 is added.
      const bV1 = await invoke(b, "table.rows", { ...at, local_changes: [] });
      assert.deepEqual(
        bV1.rows.map((r) => r.values),
        [{ id: "1", label: "Alpha" }],
      );

      // A calculates addColumn on top of published PR v1.
      const c2 = await invoke(a, "table.alter", {
        ...at,
        local_changes: await devA.local(issue),
        includeTargetId: true,
        addColumn: { name: "note", type: "text" },
      });
      await devA.record(issue, c2.changes);
      const aCombined = await invoke(a, "table.rows", {
        ...at,
        local_changes: await devA.local(issue),
      });
      assert.deepEqual(
        aCombined.rows.map((r) => r.values),
        [{ id: "1", label: "Alpha", note: null }],
      );

      const prV2 = await devA.upload(issue, "add_to_pull_request", {
        pullRequestId: prV1.requestId,
        expectedDataVersion: 1,
      });
      assert.equal(prV2.dataVersion, 2);

      const bV2 = await invoke(b, "table.rows", { ...at, local_changes: [] });
      assert.deepEqual(
        bV2.rows.map((r) => r.values),
        [{ id: "1", label: "Alpha", note: null }],
      );
      const diff = await diffOf(prV1.requestId, "t_a2");
      assert.equal(diff.changes.length, 2);
      assert.equal(diff.changes[0].after.name, "label");
      assert.equal(diff.changes[1].after.column.name, "note");
      assert.equal(diff.changes[0].targetId, diff.changes[1].targetId);

      const checked = await invoke(b, "pullRequest.checkData", {
        pullRequestId: prV1.requestId,
      });
      assert.equal(checked.databases[0].targets[0].conflictCount, 0);

      await approve(prV1.requestId, 2);
      const merged = await invoke(b, "pullRequest.merge", {
        pullRequestId: prV1.requestId,
        expectedDataVersion: 2,
      });
      assert.equal(merged.state, "merged");
      assert.deepEqual(
        (await columnsOf("public", "t_a2")).map((c) => c.name),
        ["id", "label", "note"],
      );
    }

    // --- a2 vacated-name reuse: renameColumn(title->label) -> addColumn(title) ---
    {
      const issue = await createIssue("a2 vacated name reuse");
      const at = { rdb, branch: issue, schema: "public", table: "t_a2_reuse" };
      await devA.record(
        issue,
        (
          await invoke(a, "table.alter", {
            ...at,
            local_changes: [],
            includeTargetId: true,
            column: "title",
            newName: "label",
          })
        ).changes,
      );
      await devA.record(
        issue,
        (
          await invoke(a, "table.alter", {
            ...at,
            local_changes: await devA.local(issue),
            includeTargetId: true,
            addColumn: { name: "title", type: "text", defaultValue: "'fresh'" },
          })
        ).changes,
      );
      const preview = await invoke(a, "table.rows", {
        ...at,
        local_changes: await devA.local(issue),
      });
      assert.deepEqual(
        preview.rows.map((r) => r.values),
        [{ id: "1", label: "Alpha", title: "fresh" }],
      );
      const pr = await devA.upload(issue, "create_pull_request", {
        title: "a2 reuse",
        body: "reuse",
        draft: false,
      });
      const checked = await invoke(b, "pullRequest.checkData", {
        pullRequestId: pr.requestId,
      });
      assert.equal(checked.databases[0].targets[0].conflictCount, 0);
      await approve(pr.requestId, 1);
      const merged = await invoke(b, "pullRequest.merge", {
        pullRequestId: pr.requestId,
        expectedDataVersion: 1,
      });
      assert.equal(merged.state, "merged");
      const orig = await invoke(b, "table.rows", {
        rdb,
        branch: "original",
        schema: "public",
        table: "t_a2_reuse",
        local_changes: [],
      });
      assert.deepEqual(
        orig.rows.map((r) => r.values),
        [{ id: "1", label: "Alpha", title: "fresh" }],
      );
    }

    // --- a3: addColumn -> dropColumn + separate Revert PR restoring kept values ---
    {
      const issue = await createIssue("a3 add then drop");
      const at = { rdb, branch: issue, schema: "public", table: "t_a3" };
      const c1 = await invoke(a, "table.alter", {
        ...at,
        local_changes: [],
        includeTargetId: true,
        addColumn: { name: "note", type: "text", defaultValue: "'memo'" },
      });
      await devA.record(issue, c1.changes);
      const c2 = await invoke(a, "table.alter", {
        ...at,
        local_changes: await devA.local(issue),
        includeTargetId: true,
        dropColumn: "legacy",
      });
      assert.equal(c2.changes[0].keptValues.kind, "rows");
      assert.equal(c2.changes[0].keptValues.rows.length, 2);
      await devA.record(issue, c2.changes);

      const aRows = await invoke(a, "table.rows", {
        ...at,
        local_changes: await devA.local(issue),
      });
      assert.deepEqual(
        aRows.rows.map((r) => r.values),
        [
          { id: "1", note: "memo" },
          { id: "2", note: "memo" },
        ],
      );

      const pr = await devA.upload(issue, "create_pull_request", {
        title: "a3 add+drop",
        body: "a3",
        draft: false,
      });
      const bRows = await invoke(b, "table.rows", { ...at, local_changes: [] });
      assert.deepEqual(
        bRows.rows.map((r) => r.values),
        [
          { id: "1", note: "memo" },
          { id: "2", note: "memo" },
        ],
      );
      const diff = await diffOf(pr.requestId, "t_a3");
      assert.equal(diff.changes.length, 2);
      assert.equal(diff.changes[0].after.column.name, "note");
      assert.equal(diff.changes[1].before.column.name, "legacy");
      assert.equal(diff.changes[1].after.column, null);

      const checked = await invoke(b, "pullRequest.checkData", {
        pullRequestId: pr.requestId,
      });
      assert.equal(checked.databases[0].targets[0].conflictCount, 0);

      await approve(pr.requestId, 1);
      const merged = await invoke(b, "pullRequest.merge", {
        pullRequestId: pr.requestId,
        expectedDataVersion: 1,
      });
      assert.equal(merged.state, "merged");
      assert.deepEqual(
        (await columnsOf("public", "t_a3")).map((c) => c.name),
        ["id", "note"],
      );
      const hist = await invoke(b, "dataHistory.get", {
        rdb,
        id: merged.applyId,
      });
      assert.equal(hist.changes.length, 2);
      assert.equal(hist.revertBlockedByUnkeptData, undefined);

      // Revert PR restores dropped legacy column and its kept values alongside note.
      const revertIssue = await createIssue("a3 revert drop");
      const reverted = await invoke(b, "dataHistory.revert", {
        id: merged.applyId,
        branch: revertIssue,
        local_changes: [],
        includeColumnDrops: true,
      });
      const restore = reverted.changes.find(
        (c) => c.op === "structure" && c.after?.column?.name === "legacy",
      );
      assert.ok(restore);
      assert.deepEqual(restore.before.skipped, []);
      await devB.record(revertIssue, [restore]);
      const revertPr = await devB.upload(revertIssue, "create_pull_request", {
        title: "Restore t_a3.legacy",
        body: "revert a3",
        draft: false,
      });
      await approve(revertPr.requestId, 1, a);
      const revertMerged = await invoke(a, "pullRequest.merge", {
        pullRequestId: revertPr.requestId,
        expectedDataVersion: 1,
      });
      assert.equal(revertMerged.state, "merged");
      const afterRevert = await invoke(a, "table.rows", {
        rdb,
        branch: "original",
        schema: "public",
        table: "t_a3",
        local_changes: [],
      });
      assert.deepEqual(
        afterRevert.rows.map((r) => r.values),
        [
          { id: "1", note: "memo", legacy: "Old" },
          { id: "2", note: "memo", legacy: "Keep2" },
        ],
      );
    }

    // --- a4: dropColumn -> upload v1 -> addColumn -> add_to_pull_request v2 + Revert PR ---
    {
      const issue = await createIssue("a4 drop then add v1->v2");
      const at = { rdb, branch: issue, schema: "public", table: "t_a4" };
      const c1 = await invoke(a, "table.alter", {
        ...at,
        local_changes: [],
        includeTargetId: true,
        dropColumn: "legacy",
      });
      await devA.record(issue, c1.changes);
      const prV1 = await devA.upload(issue, "create_pull_request", {
        title: "a4 drop+add",
        body: "a4 v1",
        draft: false,
      });
      assert.equal(prV1.dataVersion, 1);

      const bV1 = await invoke(b, "table.rows", { ...at, local_changes: [] });
      assert.deepEqual(
        bV1.rows.map((r) => r.values),
        [{ id: "1" }, { id: "2" }],
      );

      const c2 = await invoke(a, "table.alter", {
        ...at,
        local_changes: await devA.local(issue),
        includeTargetId: true,
        addColumn: { name: "note", type: "text", defaultValue: "'added'" },
      });
      await devA.record(issue, c2.changes);
      const prV2 = await devA.upload(issue, "add_to_pull_request", {
        pullRequestId: prV1.requestId,
        expectedDataVersion: 1,
      });
      assert.equal(prV2.dataVersion, 2);

      const bV2 = await invoke(b, "table.rows", { ...at, local_changes: [] });
      assert.deepEqual(
        bV2.rows.map((r) => r.values),
        [
          { id: "1", note: "added" },
          { id: "2", note: "added" },
        ],
      );
      const checked = await invoke(b, "pullRequest.checkData", {
        pullRequestId: prV1.requestId,
      });
      assert.equal(checked.databases[0].targets[0].conflictCount, 0);

      await approve(prV1.requestId, 2);
      const merged = await invoke(b, "pullRequest.merge", {
        pullRequestId: prV1.requestId,
        expectedDataVersion: 2,
      });
      assert.equal(merged.state, "merged");
      assert.deepEqual(
        (await columnsOf("public", "t_a4")).map((c) => c.name),
        ["id", "note"],
      );

      // Revert PR restores dropped legacy column and its kept values alongside note.
      const revertIssue = await createIssue("a4 revert drop");
      const reverted = await invoke(b, "dataHistory.revert", {
        id: merged.applyId,
        branch: revertIssue,
        local_changes: [],
        includeColumnDrops: true,
      });
      const restore = reverted.changes.find(
        (c) => c.op === "structure" && c.after?.column?.name === "legacy",
      );
      assert.ok(restore);
      assert.deepEqual(restore.before.skipped, []);
      await devB.record(revertIssue, [restore]);
      const revertPr = await devB.upload(revertIssue, "create_pull_request", {
        title: "Restore t_a4.legacy",
        body: "revert a4",
        draft: false,
      });
      await approve(revertPr.requestId, 1, a);
      const revertMerged = await invoke(a, "pullRequest.merge", {
        pullRequestId: revertPr.requestId,
        expectedDataVersion: 1,
      });
      assert.equal(revertMerged.state, "merged");
      const afterRevert = await invoke(a, "table.rows", {
        rdb,
        branch: "original",
        schema: "public",
        table: "t_a4",
        local_changes: [],
      });
      assert.deepEqual(
        afterRevert.rows.map((r) => r.values),
        [
          { id: "1", note: "added", legacy: "Old" },
          { id: "2", note: "added", legacy: "Keep2" },
        ],
      );
    }

    // --- a4 dropped-name reuse: dropColumn(legacy) -> addColumn(legacy) ---
    {
      const issue = await createIssue("a4 dropped name reuse");
      const at = { rdb, branch: issue, schema: "public", table: "t_a4_reuse" };
      await devA.record(
        issue,
        (
          await invoke(a, "table.alter", {
            ...at,
            local_changes: [],
            includeTargetId: true,
            dropColumn: "legacy",
          })
        ).changes,
      );
      await devA.record(
        issue,
        (
          await invoke(a, "table.alter", {
            ...at,
            local_changes: await devA.local(issue),
            includeTargetId: true,
            addColumn: {
              name: "legacy",
              type: "text",
              defaultValue: "'reborn'",
            },
          })
        ).changes,
      );
      const preview = await invoke(a, "table.rows", {
        ...at,
        local_changes: await devA.local(issue),
      });
      assert.deepEqual(
        preview.rows.map((r) => r.values),
        [{ id: "1", legacy: "reborn" }],
      );
      const pr = await devA.upload(issue, "create_pull_request", {
        title: "a4 reuse",
        body: "reuse",
        draft: false,
      });
      const checked = await invoke(b, "pullRequest.checkData", {
        pullRequestId: pr.requestId,
      });
      assert.equal(checked.databases[0].targets[0].conflictCount, 0);
      await approve(pr.requestId, 1);
      const merged = await invoke(b, "pullRequest.merge", {
        pullRequestId: pr.requestId,
        expectedDataVersion: 1,
      });
      assert.equal(merged.state, "merged");
      const orig = await invoke(b, "table.rows", {
        rdb,
        branch: "original",
        schema: "public",
        table: "t_a4_reuse",
        local_changes: [],
      });
      assert.deepEqual(
        orig.rows.map((r) => r.values),
        [{ id: "1", legacy: "reborn" }],
      );
      // Reverting the old legacy drop conflicts because the name is now occupied.
      const revertIssue = await createIssue("a4 reuse revert conflict");
      const rev = await invoke(b, "dataHistory.revert", {
        id: merged.applyId,
        branch: revertIssue,
        local_changes: [],
        includeColumnDrops: true,
      });
      assert.equal(rev.changes.length, 0);
      assert.ok(rev.conflicts.length >= 1);
    }
  });
});

test("P-283 a1-a4: Original direct apply (require_review off), idempotent retry, and atomic rollback on conflict", async (t) => {
  await withDevices(t, async (ctx) => {
    const { a, b, db, rdb, invoke, devA, columnsOf } = ctx;
    await invoke(a, "rdb.update", { rdbId: rdb, require_review: false });

    await db.$client.begin(async (tx) => {
      await tx`set local role ws_sql_writer`;
      await tx`create table public.orig_a1 (id int primary key, title text)`;
      await tx`insert into public.orig_a1 values (1,'Alpha')`;
      await tx`create table public.orig_a2 (id int primary key, title text)`;
      await tx`insert into public.orig_a2 values (1,'Alpha')`;
      await tx`create table public.orig_a3 (id int primary key, legacy text)`;
      await tx`insert into public.orig_a3 values (1,'Old')`;
      await tx`create table public.orig_a4 (id int primary key, legacy text)`;
      await tx`insert into public.orig_a4 values (1,'Old')`;
      await tx`create table public.orig_conflict_a1 (id int primary key, title text)`;
      await tx`insert into public.orig_conflict_a1 values (1,'Alpha')`;
      await tx`create table public.orig_conflict_a3 (id int primary key, legacy text)`;
      await tx`insert into public.orig_conflict_a3 values (1,'Old')`;
    });

    const pairs = [
      {
        table: "orig_a1",
        step1: {
          addColumn: { name: "note", type: "text", defaultValue: "'ok'" },
        },
        step2: { column: "title", newName: "label" },
        expectedCols: ["id", "label", "note"],
      },
      {
        table: "orig_a2",
        step1: { column: "title", newName: "label" },
        step2: {
          addColumn: { name: "note", type: "text", defaultValue: "'ok'" },
        },
        expectedCols: ["id", "label", "note"],
      },
      {
        table: "orig_a3",
        step1: {
          addColumn: { name: "note", type: "text", defaultValue: "'ok'" },
        },
        step2: { dropColumn: "legacy" },
        expectedCols: ["id", "note"],
      },
      {
        table: "orig_a4",
        step1: { dropColumn: "legacy" },
        step2: {
          addColumn: { name: "note", type: "text", defaultValue: "'ok'" },
        },
        expectedCols: ["id", "note"],
      },
    ];

    for (const pair of pairs) {
      const at = {
        rdb,
        branch: "original",
        schema: "public",
        table: pair.table,
      };
      await devA.record(
        "original",
        (
          await invoke(a, "table.alter", {
            ...at,
            local_changes: await devA.local("original"),
            includeTargetId: true,
            ...pair.step1,
          })
        ).changes,
      );
      await devA.record(
        "original",
        (
          await invoke(a, "table.alter", {
            ...at,
            local_changes: await devA.local("original"),
            includeTargetId: true,
            ...pair.step2,
          })
        ).changes,
      );
      const savedChanges = await devA.local("original");
      assert.equal(savedChanges.length, 2);
      const reqId = postId();
      const first = await devA.applyOriginal(reqId);
      assert.equal(first.state, "applied");
      assert.equal(first.accepted.length, 2);
      assert.equal((await devA.local("original")).length, 0);

      // Idempotent retry of the exact same data.apply request returns same receipt.
      const retry = await invoke(a, "data.apply", {
        rdb,
        requestId: reqId,
        dataChanges: savedChanges,
      });
      assert.equal(retry.state, "applied");
      assert.equal(retry.history.id, first.history.id);

      assert.deepEqual(
        (await columnsOf("public", pair.table)).map((c) => c.name),
        pair.expectedCols,
      );
    }

    // Atomic rollback (partial apply = 0) on a1 when original table changed concurrently.
    {
      const at = {
        rdb,
        branch: "original",
        schema: "public",
        table: "orig_conflict_a1",
      };
      const c1 = (
        await invoke(a, "table.alter", {
          ...at,
          local_changes: [],
          includeTargetId: true,
          addColumn: { name: "note", type: "text" },
        })
      ).changes;
      await devA.record("original", c1);
      const c2 = (
        await invoke(a, "table.alter", {
          ...at,
          local_changes: await devA.local("original"),
          includeTargetId: true,
          column: "title",
          newName: "label",
        })
      ).changes;
      await devA.record("original", c2);
      const histBefore = (await invoke(b, "dataHistory.list", { rdb })).items
        .length;

      // Concurrent external modification on original before apply.
      await db.$client.begin(async (tx) => {
        await tx`set local role ws_sql_writer`;
        await tx`alter table public.orig_conflict_a1 add column external_col text`;
      });

      const res = await devA.applyOriginal();
      assert.equal(res.state, "conflicts");
      assert.deepEqual(
        (await columnsOf("public", "orig_conflict_a1")).map((c) => c.name),
        ["id", "title", "external_col"],
      );
      assert.equal(
        (await invoke(b, "dataHistory.list", { rdb })).items.length,
        histBefore,
      );
    }

    // Atomic rollback (partial apply = 0) on a3 when step 1 (addColumn) succeeds
    // in the transaction but step 2 (dropColumn) conflicts due to a row update.
    {
      const at = {
        rdb,
        branch: "original",
        schema: "public",
        table: "orig_conflict_a3",
      };
      // Discard previous conflicted local changes first by directly sending data.apply.
      const c1 = (
        await invoke(a, "table.alter", {
          ...at,
          local_changes: [],
          includeTargetId: true,
          addColumn: { name: "note", type: "text" },
        })
      ).changes;
      const recorded1 = {
        ...c1[0],
        id: postId(),
        targetId: postId(),
        seq: 1,
        version: 1,
        recordedBy: a.id,
        recordedAgent: null,
        recordedAt: new Date().toISOString(),
      };
      delete recorded1.branch;
      const c2 = (
        await invoke(a, "table.alter", {
          ...at,
          local_changes: [recorded1],
          includeTargetId: true,
          dropColumn: "legacy",
        })
      ).changes;
      const recorded2 = {
        ...c2[0],
        id: postId(),
        targetId: recorded1.targetId,
        seq: 2,
        version: 1,
        recordedBy: a.id,
        recordedAgent: null,
        recordedAt: new Date().toISOString(),
      };
      delete recorded2.branch;

      const histBefore = (await invoke(b, "dataHistory.list", { rdb })).items
        .length;
      // Modify the row value of legacy on original so step 2's keptValues/dataHash fails,
      // while step 1's table definitionHash still matches!
      await db.$client.begin(async (tx) => {
        await tx`set local role ws_sql_writer`;
        await tx`update public.orig_conflict_a3 set legacy='ChangedExternally' where id=1`;
      });

      const res = await invoke(a, "data.apply", {
        rdb,
        requestId: postId(),
        dataChanges: [recorded1, recorded2],
      });
      assert.equal(res.state, "conflicts");
      assert.equal(res.conflicts[0].id, recorded2.id);
      // Step 1 (addColumn note) must be completely rolled back!
      assert.deepEqual(
        (await columnsOf("public", "orig_conflict_a3")).map((c) => c.name),
        ["id", "legacy"],
      );
      assert.equal(
        (await invoke(b, "dataHistory.list", { rdb })).items.length,
        histBefore,
      );
    }
  });
});

test("P-283 a1-a4: guards (name collisions, added column targets, OID replacement, dependencies, not_kept, out-of-scope)", async (t) => {
  await withDevices(t, async (ctx) => {
    const { a, b, db, rdb, invoke, devA, createIssue, columnsOf, approve } =
      ctx;

    await db.$client.begin(async (tx) => {
      await tx`set local role ws_sql_writer`;
      await tx`create table public.g_tbl (
        id int primary key,
        title text,
        legacy text,
        uniq_col text unique,
        idx_col text,
        view_col text
      )`;
      await tx`insert into public.g_tbl values (1,'Alpha','Old','u1','ix1','v1')`;
      await tx`create index g_tbl_idx_col_x on public.g_tbl(idx_col)`;
      await tx`create view public.g_tbl_v as select id, view_col from public.g_tbl`;
      await tx`create table public.g_oid (id int primary key, title text, legacy text)`;
      await tx`insert into public.g_oid values (1,'Alpha','Old')`;
      await tx`create schema g_sch`;
      await tx`create table g_sch.orders (id int primary key, title text)`;
    });

    // 1. Name collisions and operating on newly added columns
    {
      const issue = await createIssue("guards collisions");
      const at = { rdb, branch: issue, schema: "public", table: "g_tbl" };
      const addNote = (
        await invoke(a, "table.alter", {
          ...at,
          local_changes: [],
          includeTargetId: true,
          addColumn: { name: "note", type: "text" },
        })
      ).changes;
      await devA.record(issue, addNote);
      const local = await devA.local(issue);

      // addColumn("note") -> renameColumn("title" -> "note") => 409 taken
      await assert.rejects(
        invoke(a, "table.alter", {
          ...at,
          local_changes: local,
          column: "title",
          newName: "note",
        }),
        { code: "conflict", status: 409 },
      );

      // addColumn("note") -> renameColumn("note" -> "memo") => 404 not_found
      await assert.rejects(
        invoke(a, "table.alter", {
          ...at,
          local_changes: local,
          column: "note",
          newName: "memo",
        }),
        { code: "not_found", status: 404 },
      );

      // addColumn("note") -> dropColumn("note") => 400 invalid_input
      await assert.rejects(
        invoke(a, "table.alter", {
          ...at,
          local_changes: local,
          dropColumn: "note",
        }),
        { code: "invalid_input", status: 400 },
      );

      // dropColumn dependencies preserved after addColumn
      for (const col of ["id", "uniq_col", "idx_col", "view_col"]) {
        await assert.rejects(
          invoke(a, "table.alter", {
            ...at,
            local_changes: local,
            dropColumn: col,
          }),
          { code: "invalid_input", status: 400 },
        );
      }

      // addColumn -> index.create(legacy) -> dropColumn(legacy) => 400 invalid_input
      const idx = (
        await invoke(a, "index.create", {
          ...at,
          local_changes: local,
          includeTargetId: true,
          index: "g_tbl_leg_branch_x",
          columns: ["legacy"],
        })
      ).changes;
      await devA.record(issue, idx);
      await assert.rejects(
        invoke(a, "table.alter", {
          ...at,
          local_changes: await devA.local(issue),
          dropColumn: "legacy",
        }),
        { code: "invalid_input", status: 400 },
      );

      // a5 (addColumn -> table.rename) and stacked retainValues narrow are supported.
      const a5Rename = await invoke(a, "table.rename", {
        ...at,
        local_changes: local,
        newName: "g_tbl_v2",
      });
      assert.equal(a5Rename.changes[0]?.after.name, "g_tbl_v2");
      const stackedNarrow = await invoke(a, "table.alter", {
        ...at,
        local_changes: local,
        column: "title",
        alterColumn: { type: "varchar(5)" },
        retainValues: true,
      });
      assert.equal(
        stackedNarrow.changes[0]?.after.column.type,
        "character varying(5)",
      );
    }

    // 2. renameColumn(title->label) -> addColumn(label) => 400 collision;
    //    dropColumn(legacy) -> renameColumn(legacy->old) => 404;
    //    dropColumn(legacy) -> dropColumn(legacy) => 400
    {
      const issue = await createIssue("guards reverse collisions");
      const at = { rdb, branch: issue, schema: "public", table: "g_tbl" };
      await devA.record(
        issue,
        (
          await invoke(a, "table.alter", {
            ...at,
            local_changes: [],
            includeTargetId: true,
            column: "title",
            newName: "label",
          })
        ).changes,
      );
      await assert.rejects(
        invoke(a, "table.alter", {
          ...at,
          local_changes: await devA.local(issue),
          addColumn: { name: "label", type: "text" },
        }),
        { code: "invalid_input", status: 400 },
      );

      const issueDrop = await createIssue("guards double drop");
      const atDrop = {
        rdb,
        branch: issueDrop,
        schema: "public",
        table: "g_tbl",
      };
      await devA.record(
        issueDrop,
        (
          await invoke(a, "table.alter", {
            ...atDrop,
            local_changes: [],
            includeTargetId: true,
            dropColumn: "legacy",
          })
        ).changes,
      );
      await assert.rejects(
        invoke(a, "table.alter", {
          ...atDrop,
          local_changes: await devA.local(issueDrop),
          column: "legacy",
          newName: "old_leg",
        }),
        { code: "not_found", status: 404 },
      );
      await assert.rejects(
        invoke(a, "table.alter", {
          ...atDrop,
          local_changes: await devA.local(issueDrop),
          dropColumn: "legacy",
        }),
        { code: "invalid_input", status: 400 },
      );
    }

    // 3. Forged / concurrent colliding PR (addColumn("note") + renameColumn("title"->"note")):
    //    checkData reports conflict, forced merge rejects with 409 and 0 partial apply!
    {
      const issue = await createIssue("forged collision PR");
      const at = { rdb, branch: issue, schema: "public", table: "g_tbl" };
      const addNote = (
        await invoke(a, "table.alter", {
          ...at,
          local_changes: [],
          addColumn: { name: "note", type: "text" },
        })
      ).changes[0];
      const renToNote = (
        await invoke(a, "table.alter", {
          ...at,
          local_changes: [],
          column: "title",
          newName: "note",
        })
      ).changes[0];
      const tid = postId();
      const mk = (raw, seq) => {
        const copy = { ...raw };
        delete copy.branch;
        return {
          ...copy,
          id: postId(),
          targetId: tid,
          seq,
          version: 1,
          recordedBy: a.id,
          recordedAgent: null,
          recordedAt: new Date().toISOString(),
        };
      };
      const prId = postId();
      await invoke(a, "thread.create", {
        id: prId,
        parentThreadId: issue,
        body: "forged collision",
        pull_request: {
          draft: false,
          title: "forged collision",
          data_changes: [mk(addNote, 1), mk(renToNote, 2)],
        },
      });
      const checked = await invoke(b, "pullRequest.getDataChanges", {
        pullRequestId: prId,
        includeConflicts: true,
        includeReviewState: true,
      });
      assert.ok(checked.databases[0].targets[0].conflictCount >= 1);
      assert.deepEqual(checked.mergeBlock, { code: "conflicts" });
      await approve(prId, 1);
      await assert.rejects(
        invoke(b, "pullRequest.merge", {
          pullRequestId: prId,
          expectedDataVersion: 1,
        }),
        { code: "not_mergeable", status: 409 },
      );
      assert.deepEqual(
        (await columnsOf("public", "g_tbl")).map((c) => c.name),
        ["id", "title", "legacy", "uniq_col", "idx_col", "view_col"],
      );
    }

    // 4. Same-name different table (table dropped and recreated -> new OID)
    {
      const issue = await createIssue("same name different OID");
      const at = { rdb, branch: issue, schema: "public", table: "g_oid" };
      const add1 = (
        await invoke(a, "table.alter", {
          ...at,
          local_changes: [],
          includeTargetId: true,
          addColumn: { name: "note", type: "text" },
        })
      ).changes;
      await devA.record(issue, add1);
      const pr = await devA.upload(issue, "create_pull_request", {
        title: "oid check",
        body: "oid",
        draft: false,
      });

      // Replace g_oid with a brand-new table having the exact same name & columns but new OID.
      await db.$client.begin(async (tx) => {
        await tx`set local role ws_sql_writer`;
        await tx`drop table public.g_oid`;
        await tx`create table public.g_oid (id int primary key, title text, legacy text)`;
        await tx`insert into public.g_oid values (1,'Alpha','Old')`;
      });

      await assert.rejects(
        invoke(a, "table.alter", {
          ...at,
          local_changes: [],
          column: "title",
          newName: "label",
        }),
        { code: "conflict", status: 409 },
      );
      await assert.rejects(
        invoke(a, "table.alter", {
          ...at,
          local_changes: [],
          dropColumn: "legacy",
        }),
        { code: "conflict", status: 409 },
      );
      const checked = await invoke(b, "pullRequest.checkData", {
        pullRequestId: pr.requestId,
      });
      assert.ok(checked.databases[0].targets[0].conflictCount >= 1);
      await approve(pr.requestId, 1);
      await assert.rejects(
        invoke(b, "pullRequest.merge", {
          pullRequestId: pr.requestId,
          expectedDataVersion: 1,
        }),
        { code: "not_mergeable", status: 409 },
      );
      assert.deepEqual(
        (await columnsOf("public", "g_oid")).map((c) => c.name),
        ["id", "title", "legacy"],
      );
    }

    // 5. Out-of-scope schema.drop guard untouched
    {
      const issue = await createIssue("schema drop guard");
      const add1 = (
        await invoke(a, "table.alter", {
          rdb,
          branch: issue,
          schema: "g_sch",
          table: "orders",
          local_changes: [],
          addColumn: { name: "note", type: "text" },
        })
      ).changes;
      await devA.record(issue, add1);
      await assert.rejects(
        invoke(a, "schema.drop", {
          rdb,
          branch: issue,
          schema: "g_sch",
          local_changes: await devA.local(issue),
        }),
        { code: "conflict", status: 409 },
      );
    }

    // 6. Retained values budget overflow (not_kept) + chained renames + addColumn
    {
      await db.$client.begin(async (tx) => {
        await tx`set local role ws_sql_writer`;
        await tx`create table public.g_big (id int primary key, legacy text)`;
        await tx`insert into public.g_big select g, 'v' || g from generate_series(1, 10001) g`;
        await tx`create table public.g_chain (id int primary key, title text, idx_col text)`;
        await tx`insert into public.g_chain values (1,'Alpha','x')`;
        await tx`create index g_chain_idx_x on public.g_chain(idx_col)`;
      });
      const bigIssue = await createIssue("not_kept stacked drop");
      const atBig = { rdb, branch: bigIssue, schema: "public", table: "g_big" };
      await devA.record(
        bigIssue,
        (
          await invoke(a, "table.alter", {
            ...atBig,
            local_changes: [],
            includeTargetId: true,
            addColumn: { name: "note", type: "text" },
          })
        ).changes,
      );
      const bigDrop = (
        await invoke(a, "table.alter", {
          ...atBig,
          local_changes: await devA.local(bigIssue),
          includeTargetId: true,
          dropColumn: "legacy",
        })
      ).changes;
      assert.deepEqual(bigDrop[0].keptValues, {
        kind: "not_kept",
        rowCount: 10001,
      });
      await devA.record(bigIssue, bigDrop);
      const bigPr = await devA.upload(bigIssue, "create_pull_request", {
        title: "big drop",
        body: "not_kept",
        draft: false,
      });
      const bigChecked = await invoke(b, "pullRequest.checkData", {
        pullRequestId: bigPr.requestId,
      });
      assert.equal(bigChecked.databases[0].targets[0].conflictCount, 0);
      await approve(bigPr.requestId, 1);
      const bigMerged = await invoke(b, "pullRequest.merge", {
        pullRequestId: bigPr.requestId,
        expectedDataVersion: 1,
      });
      assert.equal(bigMerged.state, "merged");
      const bigHist = await invoke(b, "dataHistory.get", {
        rdb,
        id: bigMerged.applyId,
      });
      assert.equal(bigHist.revertBlockedByUnkeptData, true);
      const bigRevertIssue = await createIssue("not_kept revert blocked");
      await assert.rejects(
        invoke(b, "dataHistory.revert", {
          id: bigMerged.applyId,
          branch: bigRevertIssue,
          local_changes: [],
          includeColumnDrops: true,
        }),
        { code: "conflict", status: 409 },
      );

      // Chained renames (title -> mid -> label) + addColumn + index.drop unlocking dropColumn(idx_col)
      const chainIssue = await createIssue(
        "chained rename + index drop + col drop",
      );
      const atChain = {
        rdb,
        branch: chainIssue,
        schema: "public",
        table: "g_chain",
      };
      await devA.record(
        chainIssue,
        (
          await invoke(a, "table.alter", {
            ...atChain,
            local_changes: [],
            includeTargetId: true,
            column: "title",
            newName: "mid",
          })
        ).changes,
      );
      await devA.record(
        chainIssue,
        (
          await invoke(a, "table.alter", {
            ...atChain,
            local_changes: await devA.local(chainIssue),
            includeTargetId: true,
            column: "mid",
            newName: "label",
          })
        ).changes,
      );
      await devA.record(
        chainIssue,
        (
          await invoke(a, "table.alter", {
            ...atChain,
            local_changes: await devA.local(chainIssue),
            includeTargetId: true,
            addColumn: { name: "note", type: "text", defaultValue: "'hi'" },
          })
        ).changes,
      );
      await devA.record(
        chainIssue,
        (
          await invoke(a, "index.drop", {
            ...atChain,
            local_changes: await devA.local(chainIssue),
            includeTargetId: true,
            index: "g_chain_idx_x",
          })
        ).changes,
      );
      await devA.record(
        chainIssue,
        (
          await invoke(a, "table.alter", {
            ...atChain,
            local_changes: await devA.local(chainIssue),
            includeTargetId: true,
            dropColumn: "idx_col",
          })
        ).changes,
      );
      const chainPr = await devA.upload(chainIssue, "create_pull_request", {
        title: "chain",
        body: "chain",
        draft: false,
      });
      const chainChecked = await invoke(b, "pullRequest.checkData", {
        pullRequestId: chainPr.requestId,
      });
      assert.equal(chainChecked.databases[0].targets[0].conflictCount, 0);
      await approve(chainPr.requestId, 1);
      const chainMerged = await invoke(b, "pullRequest.merge", {
        pullRequestId: chainPr.requestId,
        expectedDataVersion: 1,
      });
      assert.equal(chainMerged.state, "merged");
      assert.deepEqual(
        (await columnsOf("public", "g_chain")).map((c) => c.name),
        ["id", "label", "note"],
      );
    }
  });
});
