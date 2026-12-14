import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { prepareOriginalRowTracking } from "@work-system/db/original-row-edits";
import { channelMembers } from "@work-system/db/schema/conversations";
import { dataPullHistory } from "@work-system/db/schema/data-pulls";
import { projectMembers } from "@work-system/db/schema/projects";
import { eq } from "drizzle-orm";
import { exerciseRowPreview } from "./row-preview.fixture.mjs";

test("DH-03 reverses only proven inserts in the applied PR version", async (t) => {
  await exerciseRowPreview(
    t,
    undefined,
    async ({
      a,
      b,
      db,
      rdb,
      channelId,
      projectId,
      branch,
      invoke,
      overlay,
    }) => {
      const pg = db.$client;
      const uuid7 = async () => (await pg`select uuidv7() as id`)[0].id;
      for (const who of [a, b]) {
        await db
          .insert(projectMembers)
          .values({ projectId, userId: who.id, role: "member" });
        await db.insert(channelMembers).values({ channelId, userId: who.id });
      }
      const changes = [];
      const targetId = await uuid7();
      for (const id of ["9", "10", "11", "12"]) {
        const {
          changes: [preview],
        } = await invoke(a, "row.insert", {
          rdb,
          branch,
          schema: "public",
          table: "people",
          local_changes: [],
          values: { id, name: "Customer " + id },
        });
        changes.push({
          id: randomUUID(),
          targetId,
          seq: changes.length + 1,
          version: 1,
          recordedAt: new Date().toISOString(),
          recordedBy: a.id,
          recordedAgent: null,
          targetKind: "table",
          op: "insert",
          rdbId: rdb,
          schemaName: "public",
          tableName: "people",
          relationOid: preview.relationOid,
          primaryKey: { id: preview.after.id },
          after: preview.after,
          ...(id === "9" && { rowKey: preview.rowKey }),
        });
      }
      await db.transaction((tx) =>
        prepareOriginalRowTracking(
          tx,
          { workspaceId: rdb, rdbId: rdb, memberId: a.id },
          {
            schema: "public",
            table: "people",
            relationOid: changes[0].relationOid,
          },
        ),
      );
      const pullRequestId = await uuid7();
      await invoke(a, "thread.create", {
        id: pullRequestId,
        parentThreadId: branch,
        body: "Customers",
        pull_request: {
          draft: false,
          title: "Add customers",
          data_changes: changes,
        },
      });
      await invoke(b, "thread.create", {
        id: await uuid7(),
        parentThreadId: pullRequestId,
        body: "Approved",
        review: { verdict: "approve", data_version: 1 },
      });
      const merge = () =>
        invoke(b, "pullRequest.merge", {
          pullRequestId,
          expectedDataVersion: 1,
        });
      const merged = await merge();
      assert.deepEqual(await merge(), merged);
      const [history] = await db
        .select()
        .from(dataPullHistory)
        .where(eq(dataPullHistory.id, merged.applyId));
      assert.deepEqual(history.changes, changes);
      assert.deepEqual(
        history.insertWitnesses.map(({ id, version }) => ({ id, version })),
        changes.map(({ id, version }) => ({ id, version })),
      );
      const revert = () =>
        invoke(a, "dataHistory.revert", {
          id: merged.applyId,
          branch,
          local_changes: [],
        });
      const first = await revert();
      assert.deepEqual(first.conflicts, []);
      assert.deepEqual(
        first.changes.map((c) => [c.op, c.originalRowId]),
        history.insertWitnesses
          .toReversed()
          .map((w) => ["delete", w.originalRowId]),
      );
      // A local edit restores the displayed value but not the original.
      await pg`update public.people set name='Changed externally' where id=10`;
      const selected = {
        rdb,
        schema: "public",
        table: "people",
        relationOid: changes[1].relationOid,
        branch,
        local_changes: [],
        row_key: {
          kind: "primary",
          columns: [{ name: "id", type: "int8" }],
          oldValues: [{ type: "int8", text: "10" }],
        },
      };
      const observed = await invoke(a, "row.beginEdit", selected);
      const {
        changes: [{ branch: editBranch, ...edit }],
      } = await invoke(a, "row.update", {
        ...selected,
        ...observed,
        values: { name: "Customer 10" },
      });
      const masked = await invoke(a, "dataHistory.revert", {
        id: merged.applyId,
        branch: editBranch,
        local_changes: [
          {
            ...edit,
            id: randomUUID(),
            targetId,
            seq: 1,
            version: 1,
            recordedAt: new Date().toISOString(),
            recordedBy: a.id,
            recordedAgent: null,
            targetKind: "table",
          },
        ],
      });
      assert.deepEqual(masked.conflicts, [changes[1].id]);
      assert.equal(masked.changes.length, 3);
      await pg`update public.people set name='Customer 10' where id=10`;
      await pg.begin(async (c) => {
        await c`delete from public.people where id=9`;
        await c`insert into public.people(id,name) values(9,'Customer 9')`;
      });
      // This fixture fits in one cursor batch, so each INSERT ... SELECT from
      // json_populate_recordset measures a complete copy of the source table.
      let copies = 0;
      const preview = overlay.preview.bind(overlay);
      t.mock.method(overlay, "preview", (work) =>
        preview(async (conn) => {
          const unsafe = conn.unsafe.bind(conn);
          const statements = t.mock.method(conn, "unsafe", (text, ...args) => {
            if (text.includes("pg_catalog.json_populate_recordset")) copies++;
            return unsafe(text, ...args);
          });
          try {
            return await work(conn);
          } finally {
            statements.mock.restore();
          }
        }),
      );
      const next = await revert();
      assert.deepEqual(next.conflicts, [changes[0].id]);
      assert.deepEqual(
        next.changes,
        first.changes.slice(0, -1).map((c, index) => ({
          ...c,
          structureReadAt: next.changes[index]?.structureReadAt,
        })),
      );
      t.diagnostic(
        `same-table reverse deletes=${next.changes.length}, conflicts=${next.conflicts.length}, full copies=${copies}`,
      );
      assert.equal(copies, 1);
      assert.deepEqual(
        (
          await pg`select name from public.people where id in(9,10,11,12) order by id`
        ).map((r) => r.name),
        ["Customer 9", "Customer 10", "Customer 11", "Customer 12"],
      );
    },
    true,
  );
});
