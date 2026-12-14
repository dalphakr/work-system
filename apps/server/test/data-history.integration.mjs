import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import {
  builtinRdbMembers,
  builtinRdbSettings,
} from "@work-system/db/schema/builtin-rdb";
import { channelMembers, threads } from "@work-system/db/schema/conversations";
import {
  dataOnlyPulls,
  dataPullHistory,
} from "@work-system/db/schema/data-pulls";
import { projectMembers, projects } from "@work-system/db/schema/projects";
import { dataHistoryEntry } from "@work-system/protocol/data-history";
import { and, eq } from "drizzle-orm";
import { mcpResponse } from "../src/mcp.ts";
import { exerciseRowPreview } from "./row-preview.fixture.mjs";

test("DH-01/02 reads one applied v2 diff per merge and checks both readers on each page", async (t) => {
  let previews;
  await exerciseRowPreview(
    t,
    ({ change, keyExamples }) => {
      previews = [change, keyExamples[0]];
    },
    async ({
      db,
      a,
      b,
      invoke,
      rdb,
      projectId,
      channelId,
      branch,
      registry,
    }) => {
      const uuid7 = async () => (await db.$client`select uuidv7() as id`)[0].id;
      const list = (who, input = {}) =>
        invoke(who, "dataHistory.list", { rdb, ...input });
      const get = (who, id, dbId = rdb) =>
        invoke(who, "dataHistory.get", { rdb: dbId, id });
      for (const who of [a, b]) {
        await db
          .insert(projectMembers)
          .values({ projectId, userId: who.id, role: "member" });
        await db.insert(channelMembers).values({ channelId, userId: who.id });
      }
      await db
        .update(projects)
        .set({ visibility: "private" })
        .where(eq(projects.id, projectId));
      const changes = [];
      for (const preview of previews) {
        changes.push({
          op: "insert",
          id: randomUUID(),
          targetId: await uuid7(),
          seq: changes.length + 1,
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
          primaryKey: Object.fromEntries(
            preview.primaryKey.map((name) => [name, preview.after[name]]),
          ),
          after: preview.after,
        });
      }
      const pullRequestId = await uuid7();
      const title = "History only for this project";
      await invoke(a, "thread.create", {
        id: pullRequestId,
        parentThreadId: branch,
        body: "Two tables",
        pull_request: { draft: false, title, data_changes: [changes[0]] },
      });
      const review = async (version) =>
        invoke(b, "thread.create", {
          id: await uuid7(),
          parentThreadId: pullRequestId,
          body: "Approved",
          review: { verdict: "approve", data_version: version },
        });
      await review(1);
      const update = await invoke(a, "pullRequest.addDataChanges", {
        pullRequestId,
        requestId: await uuid7(),
        expectedDataVersion: 1,
        dataChanges: [changes[1]],
      });
      assert.equal(update.dataVersion, 2);
      const merge = () =>
        invoke(b, "pullRequest.merge", {
          pullRequestId,
          expectedDataVersion: 2,
        });
      await assert.rejects(merge(), { code: "not_mergeable" });
      assert.deepEqual(await list(a), { items: [], nextCursor: null });
      await review(2);
      const receipt = await merge();
      assert.deepEqual(await merge(), receipt);
      const all = await list(a);
      assert.equal(all.items.length, 1);
      const entry = all.items[0];
      assert.equal(entry.id, receipt.applyId);
      assert.deepEqual(entry.pullRequest, { id: pullRequestId, title });
      assert.deepEqual(entry.actor, { id: b.id, name: "Reader" });
      assert.equal(entry.source, "pull_request");
      assert.match(entry.createdAt, /\.\d{6}Z$/);
      assert.deepEqual(await list(b), all);
      assert.deepEqual(await get(a, receipt.applyId, "workspace"), entry);
      assert.deepEqual(await get(b, receipt.applyId), entry);
      assert.deepEqual(await list(a, { includeRevertStatus: true }), all);
      await assert.rejects(get(a, receipt.applyId, randomUUID()), {
        status: 404,
        code: "not_found",
      });
      await assert.rejects(get(a, randomUUID()), {
        status: 404,
        code: "not_found",
      });
      for (const change of changes) {
        const filter = { schema: "public", table: change.tableName };
        const diff = await invoke(b, "dataDiff.get", {
          pullRequestId,
          rdb,
          ...filter,
        });
        assert.equal(diff.dataVersion, 2);
        const filtered = await list(b, filter);
        assert.deepEqual(filtered.items, [{ ...entry, changes: diff.changes }]);
        assert.equal(diff.changes.length, 1);
      }
      assert.deepEqual(
        entry.changes.map((c) => c.id),
        changes.map((c) => c.id),
      );
      const query = async (sql) =>
        (await invoke(b, "data.query", { query_id: await uuid7(), rdb, sql }))
          .rows;
      assert.deepEqual(
        await query("select name from public.people order by id"),
        [["Existing"], ["New"]],
      );
      assert.deepEqual(await query("select code from public.compound_pk"), [
        ["K"],
      ]);
      await db
        .delete(projectMembers)
        .where(
          and(
            eq(projectMembers.projectId, projectId),
            eq(projectMembers.userId, b.id),
          ),
        );
      const hidden = await list(b);
      assert.deepEqual(hidden.items, [{ ...entry, pullRequest: null }]);
      assert.equal(JSON.stringify(hidden).includes(pullRequestId), false);
      assert.deepEqual(await get(b, receipt.applyId), hidden.items[0]);
      assert.deepEqual(await list(a), all);
      await assert.rejects(
        invoke(b, "dataDiff.get", {
          pullRequestId,
          rdb,
          schema: "public",
          table: "people",
        }),
        { code: "not_found" },
      );
      const { token } = await invoke(b, "auth.delegate", {
        agentId: "history-reader",
      });
      const headers = new Headers({
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
      });
      async function delegatedRead(name, args) {
        const request = new Request("http://localhost/mcp", {
          method: "POST",
          headers,
          body: JSON.stringify({
            jsonrpc: "2.0",
            id: 1,
            method: "tools/call",
            params: { name, arguments: args },
          }),
        });
        const response = await mcpResponse(
          request,
          { ...b.state, headers },
          db,
          registry,
        );
        return JSON.parse((await response.json()).result.content[0].text);
      }
      assert.deepEqual(
        await delegatedRead("dataHistory_list", { rdb }),
        hidden,
      );
      assert.deepEqual(
        await delegatedRead("dataHistory_get", { rdb, id: entry.id }),
        hidden.items[0],
      );
      await db
        .insert(builtinRdbSettings)
        .values({ workspaceId: rdb, private: true });
      await db
        .delete(builtinRdbMembers)
        .where(eq(builtinRdbMembers.memberId, b.id));
      await assert.rejects(list(b), { status: 404, code: "not_found" });
      await assert.rejects(get(b, receipt.applyId), {
        status: 404,
        code: "not_found",
      });
      assert.deepEqual(await get(a, receipt.applyId), entry);
      await assert.rejects(list(a, { rdb: randomUUID() }), {
        status: 404,
        code: "not_found",
      });
      assert.deepEqual(await list(a), all);
      // Stored historical receipts exercise pagination separately from the real merge above.
      const clone = (createdAt, changes) => ({
        id: randomUUID(),
        pullId: randomUUID(),
        createdAt,
        changes,
      });
      const historicalChange = {
        ...changes[0],
        recordedAgent: "recording-agent",
      };
      async function seed(rows) {
        await db.transaction(async (tx) => {
          await tx.insert(threads).values(
            rows.map(({ pullId }) => ({
              id: pullId,
              channelId,
              type: "pr",
              rootId: branch,
              parentThreadId: branch,
              path: [branch],
              authorId: a.id,
              body: "History fixture",
              isPrivate: false,
            })),
          );
          await tx.insert(dataOnlyPulls).values(
            rows.map(({ pullId, changes }) => ({
              threadId: pullId,
              issueId: branch,
              title: "Fixture",
              state: "merged",
              version: 1,
              changes,
              requestHash: pullId,
            })),
          );
          await tx.insert(dataPullHistory).values(
            rows.map((row) => ({
              ...row,
              rdbId: rdb,
              memberId: a.id,
              version: 1,
            })),
          );
        });
      }
      const filter = { rdb, schema: "public", table: "people" };
      await t.test(
        "100-row cursor preserves tied receipts, microseconds and per-change Agent attribution",
        async () => {
          const fixtures = Array.from({ length: 101 }, (_, i) =>
            clone(
              i === 100
                ? "2001-01-01T00:00:00.123455Z"
                : "2001-01-01T00:00:00.123456Z",
              [historicalChange],
            ),
          );
          await seed([
            ...fixtures,
            clone("2030-01-01T00:00:00Z", [changes[1]]),
          ]);
          const page = await list(a, filter);
          assert.equal(page.items.length, 100);
          const last = page.items.at(-1);
          assert.deepEqual(page.nextCursor, {
            id: last.id,
            createdAt: "2001-01-01T00:00:00.123456Z",
          });
          await seed([clone("2031-01-01T00:00:00Z", [historicalChange])]);
          const rest = await list(a, { ...filter, cursor: page.nextCursor });
          assert.equal(rest.nextCursor, null);
          const expected = fixtures.sort(
            (a, b) =>
              b.createdAt.localeCompare(a.createdAt) ||
              b.id.localeCompare(a.id),
          );
          assert.deepEqual(
            [...page.items, ...rest.items].map((i) => i.id),
            [entry.id, ...expected.map((i) => i.id)],
          );
          assert.deepEqual(
            rest.items.map((i) => i.changes[0].recordedAgent),
            ["recording-agent", "recording-agent"],
          );
          await assert.rejects(
            list(b, { ...filter, cursor: page.nextCursor }),
            { code: "not_found" },
          );
        },
      );
      await t.test(
        "DH-03 whole-entry Revert status survives a Table filter without disclosing sibling changes",
        async () => {
          // Historical structure receipts can omit deleted rows. The table list
          // returns only its own changes, even when another table prevents Revert.
          const structural = {
            op: "structure",
            id: randomUUID(),
            seq: 2,
            version: 1,
            rdbId: rdb,
            targetId: await uuid7(),
            recordedBy: a.id,
            recordedAgent: null,
            recordedAt: entry.createdAt,
            targetKind: "table",
            schemaName: "public",
            tableName: "unlisted_table",
            name: "unlisted_table",
            before: { description: "unlisted_value" },
            after: null,
            keptValues: { kind: "not_kept", rowCount: 10001 },
          };
          const unkept = clone("2032-01-01T00:00:00Z", [
            structural,
            historicalChange,
          ]);
          const kept = clone("2032-01-02T00:00:00Z", [
            historicalChange,
            { ...structural, keptValues: { kind: "rows", rows: [] } },
          ]);
          await seed([unkept, kept]);
          const before = await list(a, filter);
          const flagged = await list(a, {
            ...filter,
            includeRevertStatus: true,
          });
          assert.deepEqual(flagged.nextCursor, before.nextCursor);
          for (const record of [unkept, kept]) {
            const old = before.items.find((i) => i.id === record.id);
            const item = flagged.items.find((i) => i.id === record.id);
            assert.deepEqual(dataHistoryEntry.strict().parse(old), old);
            assert.deepEqual(old.changes, [historicalChange]);
            assert.equal(
              Object.hasOwn(old, "revertBlockedByUnkeptData"),
              false,
            );
            assert.deepEqual(
              item,
              record === unkept
                ? { ...old, revertBlockedByUnkeptData: true }
                : old,
            );
            assert.equal(JSON.stringify(item).includes("unlisted_"), false);
            const detail = await get(a, record.id);
            assert.deepEqual(detail, {
              ...item,
              changes: [...record.changes].sort((x, y) => x.seq - y.seq),
            });
          }
          const foreign = randomUUID();
          await db
            .update(dataPullHistory)
            .set({ rdbId: foreign })
            .where(eq(dataPullHistory.id, kept.id));
          await assert.rejects(get(a, kept.id), {
            status: 404,
            code: "not_found",
          });
          await assert.rejects(get(a, kept.id, foreign), {
            status: 404,
            code: "not_found",
          });
        },
      );
    },
    true,
  );
});
