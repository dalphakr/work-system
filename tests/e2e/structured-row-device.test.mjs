import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { listen } from "../../apps/local/src/http.ts";
import { postId } from "../../apps/local/src/post-id.ts";
import { Runtime } from "../../apps/local/src/runtime.ts";
import { exerciseRowPreview } from "../../apps/server/test/row-preview.fixture.mjs";

test("an actual row.insert response is durably recorded only on the author's registration", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "row-device-"));
  const previous = process.env.WORK_SYSTEM_LOCAL_DATA_DIR;
  process.env.WORK_SYSTEM_LOCAL_DATA_DIR = dir;
  const instances = new Set();
  t.after(async () => {
    try {
      for (const r of instances) r.close();
    } finally {
      if (previous === undefined) delete process.env.WORK_SYSTEM_LOCAL_DATA_DIR;
      else process.env.WORK_SYSTEM_LOCAL_DATA_DIR = previous;
      await rm(dir, { recursive: true, force: true });
    }
  });
  await exerciseRowPreview(
    t,
    async ({
      change,
      keyExamples,
      workspaceId,
      memberId,
      otherId,
      serverOrigin,
    }) => {
      async function bind(id) {
        const r = new Runtime();
        instances.add(r);
        await r.parent({
          type: "bind",
          serverOrigin,
          accountId: id,
          workspaceId,
        });
        return r;
      }
      const author = await bind(memberId),
        second = await bind(otherId);
      const scope = {
        rdb: workspaceId,
        branch: change.branch,
        expectedWorkspaceId: workspaceId,
        expectedMemberId: memberId,
      };
      const initial = await author.command("local.data.getChanges", scope);
      const request = {
        ...scope,
        requestId: postId(),
        baseHash: initial.hash,
        changes: [change, ...keyExamples],
      };
      const { server, discovery } = await listen(serverOrigin, (name, input) =>
        author.command(name, input),
      );
      try {
        for (let attempt = 0; attempt < 2; attempt++) {
          const reply = await fetch(
            discovery.baseUrl + "/api/commands/local.data.record",
            {
              method: "POST",
              headers: {
                Origin: serverOrigin,
                Authorization: `Bearer ${discovery.token}`,
                "Content-Type": "application/json",
              },
              body: JSON.stringify(request),
            },
          );
          assert.equal(reply.status, 200);
          assert.deepEqual(await reply.json(), { changeCount: 5 });
        }
      } finally {
        await new Promise((resolve, reject) =>
          server.close((error) => (error ? reject(error) : resolve())),
        );
      }
      author.close();
      instances.delete(author);
      const reopened = await bind(memberId);
      const { changes, hash } = await reopened.command(
        "local.data.getChanges",
        scope,
      );
      assert.notEqual(hash, initial.hash);
      assert.equal(changes.length, 5);
      assert.deepEqual(
        changes.map((c) => c.rowKey),
        [change, ...keyExamples].map((c) => c.rowKey),
      );
      assert.deepEqual(
        changes.slice(1).map((c) => c.primaryKey),
        [
          {
            ordinal: { type: "int8", text: "9007199254740993" },
            code: { type: "text", text: "K" },
          },
          undefined,
          undefined,
          undefined,
        ],
      );
      assert.deepEqual(
        changes.map((c) => c.rowKey?.kind ?? null),
        ["primary", "primary", "unique", null, "unique"],
      );
      assert.deepEqual(changes[0].after, change.after);
      assert.deepEqual(changes[0].primaryKey, {
        id: { type: "int8", text: "2" },
      });
      assert.equal(changes[0].version, 1);
      assert.equal(changes[0].recordedBy, memberId);
      assert.deepEqual(
        await second.command("local.data.getChanges", {
          ...scope,
          expectedMemberId: otherId,
        }),
        initial,
      );
      t.diagnostic(
        JSON.stringify({
          from: "row.insert",
          to: "local.data.getChanges",
          branch: change.branch,
          changeId: changes[0].id,
          after: change.after,
          keyExamples: changes
            .slice(1)
            .map((c) => ({ table: c.tableName, rowKey: c.rowKey ?? null })),
          authorCount: changes.length,
          secondCount: 0,
        }),
      );
    },
  );
});
