import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import {
  builtinRdbMembers,
  builtinRdbSettings,
} from "@work-system/db/schema/builtin-rdb";
import { channelMembers } from "@work-system/db/schema/conversations";
import { projectMembers, projects } from "@work-system/db/schema/projects";
import { and, eq } from "drizzle-orm";
import { exerciseRowPreview } from "./row-preview.fixture.mjs";

test("DV-10 dataBranch.list shows open data pull requests to their current readers", async (t) => {
  let preview;
  await exerciseRowPreview(
    t,
    ({ change }) => {
      preview = change;
    },
    async ({ db, a, b, invoke, rdb, projectId, channelId, branch }) => {
      const uuid7 = async () => (await db.$client`select uuidv7() as id`)[0].id;
      const list = async (who) =>
        (await invoke(who, "dataBranch.list", {})).issues;
      for (const who of [a, b]) {
        await db
          .insert(projectMembers)
          .values({ projectId, userId: who.id, role: "member" });
        await db.insert(channelMembers).values({ channelId, userId: who.id });
      }
      assert.deepEqual(await list(a), []);
      await assert.rejects(invoke(a, "dataBranch.list", { rdb }), {
        code: "invalid_input",
      });

      const change = {
        op: "insert",
        id: randomUUID(),
        targetId: await uuid7(),
        seq: 1,
        version: 1,
        recordedBy: a.id,
        recordedAgent: null,
        recordedAt: new Date().toISOString(),
        rdbId: rdb,
        targetKind: "table",
        schemaName: preview.schemaName,
        tableName: preview.tableName,
        relationOid: preview.relationOid,
        structureReadAt: preview.structureReadAt,
        rowKey: preview.rowKey,
        primaryKey: { id: preview.after.id },
        after: preview.after,
      };
      const pullRequestId = await uuid7();
      await invoke(a, "thread.create", {
        id: pullRequestId,
        parentThreadId: branch,
        body: "New person",
        pull_request: {
          draft: false,
          title: "Add a person",
          data_changes: [change],
        },
      });
      const { identifier, title } = await invoke(a, "projects.issue.get", {
        threadId: branch,
      });
      const open = [{ threadId: branch, identifier, title, pullRequestId }];
      assert.deepEqual(await list(a), open);
      assert.deepEqual(await list(b), open);

      // A private workspace RDB hides the pull request from a non-member.
      await db
        .insert(builtinRdbSettings)
        .values({ workspaceId: rdb, private: true });
      await db
        .delete(builtinRdbMembers)
        .where(eq(builtinRdbMembers.memberId, b.id));
      assert.deepEqual(await list(b), []);
      assert.deepEqual(await list(a), open);
      await db
        .delete(builtinRdbSettings)
        .where(eq(builtinRdbSettings.workspaceId, rdb));
      assert.deepEqual(await list(b), open);

      // An Issue the reader can no longer see is hidden.
      await db
        .update(projects)
        .set({ visibility: "private" })
        .where(eq(projects.id, projectId));
      await db
        .delete(projectMembers)
        .where(
          and(
            eq(projectMembers.projectId, projectId),
            eq(projectMembers.userId, b.id),
          ),
        );
      assert.deepEqual(await list(b), []);
      assert.deepEqual(await list(a), open);
      await db
        .insert(projectMembers)
        .values({ projectId, userId: b.id, role: "member" });
      await invoke(b, "rdb.join", { rdbId: rdb });
      assert.deepEqual(await list(b), open);

      await invoke(b, "thread.create", {
        id: await uuid7(),
        parentThreadId: pullRequestId,
        body: "Approved",
        review: { verdict: "approve", data_version: 1 },
      });
      await invoke(b, "pullRequest.merge", {
        pullRequestId,
        expectedDataVersion: 1,
      });
      assert.deepEqual(await list(a), []);
      assert.deepEqual(await list(b), []);
    },
    true,
  );
});
