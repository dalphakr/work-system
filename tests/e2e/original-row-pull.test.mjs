import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { postId } from "../../apps/local/src/post-id.ts";
import { Runtime } from "../../apps/local/src/runtime.ts";
import { exerciseRowPreview } from "../../apps/server/test/row-preview.fixture.mjs";
import { prepareOriginalRowTracking } from "../../packages/db/src/original-row-edits.ts";
import {
  channelMembers,
  threads,
} from "../../packages/db/src/schema/conversations.ts";
import { dataPullHistory } from "../../packages/db/src/schema/data-pulls.ts";
import {
  projectIssues,
  projectMembers,
  repositoryGrants,
} from "../../packages/db/src/schema/projects.ts";

const { eq } = createRequire(
  new URL("../../apps/server/package.json", import.meta.url),
)("drizzle-orm");

test("a reviewed row edit, its reverse and a replacement retain distinct row lifetimes over HTTP", async (t) => {
  const previous = process.env.WORK_SYSTEM_LOCAL_DATA_DIR,
    dir = await mkdtemp(join(tmpdir(), "row-witness-device-"));
  process.env.WORK_SYSTEM_LOCAL_DATA_DIR = dir;
  let device = new Runtime(),
    login;
  t.after(async () => {
    device.close();
    if (previous === undefined) delete process.env.WORK_SYSTEM_LOCAL_DATA_DIR;
    else process.env.WORK_SYSTEM_LOCAL_DATA_DIR = previous;
    await rm(dir, { recursive: true, force: true });
  });
  await exerciseRowPreview(
    t,
    async ({ memberId, workspaceId, serverOrigin, sessionCookie }) => {
      login = {
        type: "bind",
        accountId: memberId,
        workspaceId,
        serverOrigin,
        sessionCookie,
      };
      await device.parent(login);
    },
    async ({ a, b, db, invoke, rdb, projectId, channelId }) => {
      for (const actor of [a, b]) {
        await db
          .insert(projectMembers)
          .values({ projectId, userId: actor.id, role: "member" });
        await db.insert(repositoryGrants).values({
          projectId,
          memberId: actor.id,
          login: actor === a ? "author" : "reviewer",
          state: "granted",
        });
        await db.insert(channelMembers).values({ channelId, userId: actor.id });
      }
      await db.$client.begin(async (tx) => {
        await tx`set local role ws_sql_writer`;
        await tx`create table public.prices(region text, code text, price int, note text unique,unique(region,code))`;
        await tx`insert into public.prices values ('east','A',10,'independent')`;
      });
      const listing = await invoke(a, "table.list", {
        rdb,
        schema: "public",
        branch: "original",
      });
      const oid = listing.tables.find((table) => table.name === "prices").oid;
      const target = { relationOid: oid, schema: "public", table: "prices" };
      let number = 2;
      async function issue() {
        const id = postId();
        await db.insert(threads).values({
          id,
          isPrivate: false,
          rootId: id,
          path: [],
          authorId: a.id,
          channelId,
          body: "Prices",
        });
        await db.insert(projectIssues).values({
          threadId: id,
          projectId,
          number,
          title: "Prices",
          branch: "flow-" + number++,
        });
        return id;
      }
      function selection(branch, code = "A") {
        return {
          rdb,
          ...target,
          branch,
          local_changes: [],
          row_key: {
            kind: "unique",
            columns: [
              { name: "region", type: "text" },
              { name: "code", type: "text" },
            ],
            oldValues: ["east", code].map((text) => ({ type: "text", text })),
          },
        };
      }
      async function submit(branch, changes) {
        const scope = {
          rdb,
          branch,
          expectedMemberId: a.id,
          expectedWorkspaceId: rdb,
        };
        let snapshot = await device.command("local.data.getChanges", scope);
        await device.command("local.data.record", {
          ...scope,
          baseHash: snapshot.hash,
          requestId: postId(),
          changes,
        });
        device.close();
        device = new Runtime();
        await device.parent(login);
        snapshot = await device.command("local.data.getChanges", scope);
        const receipts = await device.command("local.data.upload", {
          ...scope,
          baseHash: snapshot.hash,
          targetIds: [snapshot.changes[0].targetId],
          destination: "create_pull_request",
          draft: false,
          body: "Review prices",
        });
        const pullRequestId = receipts.requestId;
        const diff = await invoke(b, "dataDiff.get", {
          pullRequestId,
          rdb,
          schema: "public",
          table: "prices",
        });
        assert.deepEqual(diff.changes, snapshot.changes);
        assert.equal(diff.changes[0].originalRowId, changes[0].originalRowId);
        await invoke(b, "thread.create", {
          id: postId(),
          body: "Approved",
          parentThreadId: pullRequestId,
          review: { data_version: 1, verdict: "approve" },
        });
        return async () => {
          const m = await invoke(b, "pullRequest.merge", {
            pullRequestId,
            expectedDataVersion: 1,
          });
          const [h] = await db
            .select()
            .from(dataPullHistory)
            .where(eq(dataPullHistory.id, m.applyId));
          assert.deepEqual(h.changes, snapshot.changes);
          return h.id;
        };
      }
      const read = async () =>
        (
          await invoke(b, "data.query", {
            rdb,
            query_id: postId(),
            sql: "select code,price,note from public.prices",
          })
        ).rows;
      const forward = selection(await issue());
      await assert.rejects(invoke(a, "row.beginEdit", forward), {
        code: "conflict",
      });
      await db.transaction((tx) =>
        prepareOriginalRowTracking(
          tx,
          { workspaceId: rdb, rdbId: rdb, memberId: a.id },
          target,
        ),
      );
      await invoke(b, "rdb.leave", { rdbId: rdb });
      await assert.rejects(invoke(b, "row.beginEdit", forward), {
        code: "forbidden",
      });
      await invoke(b, "rdb.join", { rdbId: rdb });
      assert.deepEqual(await read(), [["A", "10", "independent"]]);
      assert.equal(
        Number(
          (
            await db.$client`select count(*) as n from work_system_internal.original_row_witness where relation_oid=${oid}`
          )[0].n,
        ),
        0,
      );
      const observed = await invoke(a, "row.beginEdit", forward);
      const edit = await invoke(a, "row.update", {
        ...forward,
        ...observed,
        values: { code: "C", price: "11" },
      });
      assert.equal(edit.changes[0].originalRowId, observed.originalRowId);
      assert.deepEqual(await read(), [["A", "10", "independent"]]);
      const history = await (await submit(forward.branch, edit.changes))();
      assert.deepEqual(await read(), [["C", "11", "independent"]]);
      const reverse = async (id, branch) =>
        invoke(a, "dataHistory.revert", { id, branch, local_changes: [] });
      const inverseBranch = await issue(),
        inverse = await reverse(history, inverseBranch);
      assert.deepEqual(inverse.conflicts, []);
      assert.equal(inverse.changes[0].originalRowId, observed.originalRowId);
      const inverseHistory = await (
        await submit(inverseBranch, inverse.changes)
      )();
      assert.deepEqual(await read(), [["A", "10", "independent"]]);
      const staleInverseBranch = await issue();
      const staleInverse = await reverse(inverseHistory, staleInverseBranch);
      assert.deepEqual(staleInverse.conflicts, []);
      const mergeStaleInverse = await submit(
        staleInverseBranch,
        staleInverse.changes,
      );
      const staleDeleteBranch = selection(await issue());
      const staleDelete = await invoke(a, "row.delete", {
        ...staleDeleteBranch,
        ...observed,
      });
      const mergeStaleDelete = await submit(
        staleDeleteBranch.branch,
        staleDelete.changes,
      );
      const del = selection(await issue()),
        remove = await invoke(a, "row.delete", { ...del, ...observed });
      const removed = await (await submit(del.branch, remove.changes))();
      assert.deepEqual(await read(), []);
      const restoreBranch = await issue(),
        restore = await reverse(removed, restoreBranch);
      assert.deepEqual(restore.conflicts, []);
      await (await submit(restoreBranch, restore.changes))();
      assert.deepEqual(await read(), [["A", "10", "independent"]]);
      const again = selection(await issue()),
        replacement = await invoke(a, "row.beginEdit", again);
      assert.notEqual(replacement.originalRowId, observed.originalRowId);
      const deniedReverse = await reverse(inverseHistory, again.branch);
      assert.equal(deniedReverse.conflicts.length, 1);
      assert.deepEqual(deniedReverse.changes, []);
      const occupiedRestore = await reverse(removed, again.branch);
      assert.equal(occupiedRestore.conflicts.length, 1);
      assert.deepEqual(occupiedRestore.changes, []);
      await assert.rejects(invoke(a, "row.delete", { ...again, ...observed }), {
        code: "conflict",
      });
      await assert.rejects(mergeStaleInverse(), { code: "not_mergeable" });
      await assert.rejects(mergeStaleDelete(), { code: "not_mergeable" });
      assert.deepEqual(await read(), [["A", "10", "independent"]]);
      assert.equal((await db.select().from(dataPullHistory)).length, 4);
      t.diagnostic(
        JSON.stringify({
          original: observed.originalRowId,
          restored: replacement.originalRowId,
          history,
          removed,
          applied: 4,
          replacementRows: await read(),
        }),
      );
    },
    true,
  );
});

test("key-changing updates invalidate both primary keys, while unique-key edits invalidate the table", async () => {
  const { emitAppliedTables } = await import(
    "../../apps/server/src/modules/structured-data/data-change-events.ts"
  );
  const delivered = [];
  const ctx = { emit: async (_name, payload) => delivered.push(payload) };
  const oldValues = [{ type: "int4", text: "2" }],
    newValues = [{ type: "int4", text: "3" }];
  const rowKey = {
    kind: "primary",
    columns: [{ name: "id", type: "int4" }],
    oldValues,
    newValues,
  };
  const row = {
    op: "update",
    schemaName: "public",
    tableName: "items",
    relationOid: 1,
    rdbId: postId(),
    rowKey,
  };
  await emitAppliedTables(ctx, [row]);
  assert.deepEqual(delivered[0].primaryKeys, [
    { id: oldValues[0] },
    { id: newValues[0] },
  ]);
  await emitAppliedTables(ctx, [
    { ...row, rowKey: { ...rowKey, kind: "unique" } },
  ]);
  assert.equal(Object.hasOwn(delivered[1], "primaryKeys"), false);
});
