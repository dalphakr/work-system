import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { trackOriginalTables } from "@work-system/db/original-row-edits";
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

export async function withCreatedTableBranch(t, run) {
  const dir = await mkdtemp(join(tmpdir(), "new-table-cascade-"));
  const previous = process.env.WORK_SYSTEM_LOCAL_DATA_DIR;
  let device;
  t.after(async () => {
    device?.close();
    if (previous === undefined) delete process.env.WORK_SYSTEM_LOCAL_DATA_DIR;
    else process.env.WORK_SYSTEM_LOCAL_DATA_DIR = previous;
    await rm(dir, { recursive: true, force: true });
  });
  await exerciseRowPreview(
    t,
    undefined,
    async ({
      a,
      b,
      db,
      invoke,
      rdb,
      branch,
      projectId,
      channelId,
      transport,
    }) => {
      for (const member of [a, b]) {
        await db
          .insert(projectMembers)
          .values({ projectId, userId: member.id, role: "member" })
          .onConflictDoNothing();
        await db
          .insert(channelMembers)
          .values({ channelId, userId: member.id })
          .onConflictDoNothing();
        await db
          .insert(repositoryGrants)
          .values({
            projectId,
            memberId: member.id,
            state: "granted",
            login: member === a ? "author" : "reader",
          })
          .onConflictDoNothing();
      }
      await db
        .update(projectIssues)
        .set({ branch: "flow-1" })
        .where(eq(projectIssues.threadId, branch));
      const restart = async () => {
        device?.close();
        process.env.WORK_SYSTEM_LOCAL_DATA_DIR = dir;
        device = new Runtime();
        await device.parent({
          type: "bind",
          accountId: a.id,
          workspaceId: rdb,
          serverOrigin: transport.origin,
          sessionCookie: a.state.headers.get("cookie"),
        });
      };
      // Same initial tracking pass as server startup (P-279).
      assert.notEqual(
        (await trackOriginalTables(db.$client)).fence,
        "unavailable",
      );
      await restart();
      const scope = {
        rdb,
        branch,
        expectedWorkspaceId: rdb,
        expectedMemberId: a.id,
      };
      const snapshot = () => device.command("local.data.getChanges", scope);
      const record = async (changes) =>
        device.command("local.data.record", {
          ...scope,
          requestId: postId(),
          baseHash: (await snapshot()).hash,
          changes,
        });
      const input = async (table) => ({
        rdb,
        branch: scope.branch,
        schema: "public",
        table,
        local_changes: (await snapshot()).changes,
      });
      const create = async (table, extra = []) => {
        const result = await invoke(a, "table.create", {
          ...(await input(table)),
          columns: [
            { name: "id", type: "integer", primaryKey: true },
            ...extra,
          ],
        });
        await record(result.changes);
        const { id, version, targetId } = (await snapshot()).changes.find(
          (c) => c.tableName === table && c.op === "structure",
        );
        return { id, version, targetId };
      };
      const reference = (table, onDelete) => ({
        name: "parent_id",
        type: "integer",
        nullable: true,
        ...(onDelete === "SET DEFAULT" && { defaultValue: "0" }),
        references: { schema: "public", table, column: "id", onDelete },
      });
      const insert = async (table, createdTable, values) => {
        const result = await invoke(a, "row.insert", {
          ...(await input(table)),
          createdTable,
          values,
        });
        await record(result.changes);
      };
      const remove = async (table, createdTable, id) => {
        const row_key = {
          kind: "primary",
          columns: [{ name: "id", type: "int4" }],
          oldValues: [{ type: "int4", text: id }],
        };
        const at = { ...(await input(table)), createdTable, row_key };
        const { before, insertChangeId } = await invoke(a, "row.beginEdit", at);
        return invoke(a, "row.delete", { ...at, before, insertChangeId });
      };
      const upload = async (destination, extra, targetIds) => {
        const snap = await snapshot();
        return device.command("local.data.upload", {
          ...scope,
          destination,
          baseHash: snap.hash,
          targetIds: targetIds ?? [
            ...new Set(snap.changes.map((c) => c.targetId)),
          ],
          ...extra,
        });
      };
      await run({
        a,
        b,
        db,
        rdb,
        branch,
        invoke,
        scope,
        snapshot,
        input,
        create,
        reference,
        insert,
        remove,
        record,
        restart,
        upload,
        recordRequest: (request) =>
          device.command("local.data.record", request),
      });
    },
    true,
  );
}
