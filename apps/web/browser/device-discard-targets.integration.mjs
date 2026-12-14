import assert from "node:assert/strict";
import test from "node:test";
import { postId } from "../../../apps/local/src/post-id.ts";
import { canReadDiscardTargets } from "../src/features/structured-data/discard-targets.ts";
import { withInsertFixture } from "./table-insert.fixture.mjs";

test("discard an unpublished table and schema without losing working changes to an original table", async () => {
  await withInsertFixture(
    async ({ reader, a, b, branch, rdb, origin, invoke }) => {
      await reader.insert("web_input", { label: "Keep original-table edit" });
      await reader.seedStructure("schema");
      await reader.seedStructure("table");
      await invoke(a, "projects.issue.remove", { threadId: branch });
      assert.equal(
        (await invoke(b, "thread.get", { threadId: branch })).thread.isIssue,
        false,
      );
      assert.ok((await invoke(b, "rdb.get", { rdbId: rdb })).my_role);
      await assert.rejects(
        invoke(b, "table.describe", {
          rdb,
          schema: "public",
          table: "unpublished_table",
        }),
        { code: "not_found" },
      );
      assert.equal(
        (await invoke(b, "schema.list", { rdb })).schemas.some(
          (s) => s.name === "unpublished_schema",
        ),
        false,
      );
      const calls = [];
      for (const kind of ["schema", "table"]) {
        const { changes, hash } = await reader.list();
        const targets = changes.map((c) => ({
          target: {
            id: c.targetId,
            name: c.tableName ?? c.name,
            kind: c.targetKind,
            schemaName: c.schemaName,
          },
        }));
        assert.equal(
          await canReadDiscardTargets(
            (cmd, input) => {
              calls.push(input);
              return invoke(b, cmd.name, input);
            },
            rdb,
            changes,
            targets,
            new AbortController().signal,
          ),
          true,
        );
        const change = changes.find(
          (c) => c.targetKind === kind && c.op === "structure",
        );
        const result = await fetch(
          reader.discovery.baseUrl + "/api/commands/local.data.discard",
          {
            method: "POST",
            headers: {
              Origin: origin,
              Authorization: "Bearer " + reader.discovery.token,
              "Content-Type": "application/json",
            },
            body: JSON.stringify({
              expectedWorkspaceId: rdb,
              expectedMemberId: b.id,
              rdb,
              branch,
              requestId: postId(),
              baseHash: hash,
              changes: [{ id: change.id, version: change.version }],
            }),
          },
        );
        assert.equal(result.status, 200);
        assert.equal((await result.json()).changeCount, changes.length - 1);
      }
      assert.ok(
        calls.length === 2 && calls.every((c) => c.table === "web_input"),
      );
      const remaining = (await reader.list()).changes;
      assert.deepEqual(
        remaining.map((c) => c.after.label.text),
        ["Keep original-table edit"],
      );
      assert.deepEqual(
        (
          await invoke(a, "table.rows", {
            rdb,
            schema: "public",
            table: "web_input",
          })
        ).rows.map((r) => r.values.label),
        ["Existing"],
      );
    },
    { readerIsMember: true },
  );
});
