import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { prepareOriginalRowTracking } from "@work-system/db/original-row-edits";
import { channelMembers } from "@work-system/db/schema/conversations";
import {
  projectIssues,
  projectMembers,
  repositoryGrants,
} from "@work-system/db/schema/projects";
import { eq } from "drizzle-orm";
import { postId } from "../../local/src/post-id.ts";
import { Runtime } from "../../local/src/runtime.ts";
import { exerciseRowPreview } from "./row-preview.fixture.mjs";

// 08 DE-09, DV-20, DR-15: on an Issue branch a view reads a column the same
// branch adds. The device records both, and the PR merge applies them in order.
test("DE-09 view DDL on an Issue branch merges with its column in DV-20 order", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "view-ddl-issue-"));
  const old = process.env.WORK_SYSTEM_LOCAL_DATA_DIR;
  let device;
  t.after(async () => {
    device?.close();
    if (old === undefined) delete process.env.WORK_SYSTEM_LOCAL_DATA_DIR;
    else process.env.WORK_SYSTEM_LOCAL_DATA_DIR = old;
    await rm(dir, { recursive: true, force: true });
  });
  await exerciseRowPreview(
    t,
    async ({ memberId, workspaceId, serverOrigin, sessionCookie }) => {
      process.env.WORK_SYSTEM_LOCAL_DATA_DIR = dir;
      device = new Runtime();
      await device.parent({
        type: "bind",
        accountId: memberId,
        workspaceId,
        serverOrigin,
        sessionCookie,
      });
    },
    async ({ a, b, db, invoke, rdb, projectId, channelId, branch }) => {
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
        .set({ branch: "view-flow" })
        .where(eq(projectIssues.threadId, branch));
      const pg = db.$client;
      await pg.begin(async (tx) => {
        await tx`set local role ws_sql_writer`;
        await tx`create table public.view_items (id int primary key, title text not null)`;
        await tx`insert into public.view_items values (1, 'One'), (2, 'Two')`;
      });
      const [table] =
        await pg`select to_regclass('public.view_items')::oid::int8::float8 as oid`;
      await db.transaction((tx) =>
        prepareOriginalRowTracking(
          tx,
          { workspaceId: rdb, rdbId: rdb, memberId: a.id },
          { schema: "public", table: "view_items", relationOid: table.oid },
        ),
      );
      const scope = {
        rdb,
        branch,
        expectedWorkspaceId: rdb,
        expectedMemberId: a.id,
      };
      const snapshot = () => device.command("local.data.getChanges", scope);
      const local = async () => (await snapshot()).changes;
      const record = async (changes) =>
        device.command("local.data.record", {
          ...scope,
          requestId: postId(),
          baseHash: (await snapshot()).hash,
          changes,
        });
      const view = async (sql) =>
        (
          await invoke(a, "view.execute", {
            rdb,
            branch,
            local_changes: await local(),
            sql,
          })
        ).changes;
      const definition = async (name) =>
        (await pg`select pg_get_viewdef(to_regclass(${name})) as q`)[0].q;

      await record(
        (
          await invoke(a, "table.alter", {
            rdb,
            branch,
            schema: "public",
            table: "view_items",
            includeTargetId: true,
            local_changes: await local(),
            addColumn: {
              name: "status",
              type: "text",
              nullable: false,
              defaultValue: "'new'",
            },
          })
        ).changes,
      );
      // The view reads the column the branch added before it.
      await record(
        await view(
          "create view item_status as select id, status from view_items",
        ),
      );
      await record(
        await view(
          "create or replace view item_status as select id, status, title from view_items",
        ),
      );
      const recorded = await local();
      const views = recorded.filter((c) => c.after?.kind === "view");
      assert.equal(views.length, 2);
      assert.equal(views[0].targetId, views[1].targetId);
      assert.deepEqual(
        views[1].after.columns.map((c) => c.name),
        ["id", "status", "title"],
      );
      // The original stays unchanged until the PR merges.
      assert.equal(await definition("public.item_status"), null);

      const s = await snapshot();
      const pr = await device.command("local.data.upload", {
        ...scope,
        baseHash: s.hash,
        targetIds: [...new Set(s.changes.map((c) => c.targetId))],
        destination: "create_pull_request",
        body: "View with its column",
        draft: false,
      });
      const checked = await invoke(b, "pullRequest.checkData", {
        pullRequestId: pr.requestId,
      });
      const visible = checked.databases.find((d) => d.access === "visible");
      for (const target of visible.targets)
        assert.equal(target.conflictCount, 0);
      const diff = await invoke(b, "dataDiff.get", {
        pullRequestId: pr.requestId,
        rdb,
        schema: "public",
        table: "item_status",
        includeConflicts: true,
        includeViews: true,
      });
      assert.deepEqual(
        diff.changes.map((c) => [c.before?.name ?? null, c.after.name]),
        [
          [null, "item_status"],
          ["item_status", "item_status"],
        ],
      );
      const history = async () =>
        (await invoke(b, "dataHistory.list", { rdb })).items.length;
      const before = await history();
      await invoke(b, "thread.create", {
        id: postId(),
        parentThreadId: pr.requestId,
        body: "Approved",
        review: { data_version: pr.dataVersion, verdict: "approve" },
      });
      const merged = await invoke(b, "pullRequest.merge", {
        pullRequestId: pr.requestId,
        expectedDataVersion: pr.dataVersion,
      });
      assert.equal(merged.state, "merged");
      assert.equal(await history(), before + 1);
      assert.match(await definition("public.item_status"), /title/);
      assert.deepEqual(
        (
          await invoke(b, "data.query", {
            rdb,
            query_id: postId(),
            sql: "select id, status, title from item_status order by id",
          })
        ).rows,
        [
          ["1", "new", "One"],
          ["2", "new", "Two"],
        ],
      );
    },
    true,
  );
});
