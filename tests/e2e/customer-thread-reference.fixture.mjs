import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { postId } from "../../apps/local/src/post-id.ts";
import { stopAllPlugins } from "../../apps/server/src/modules/plugins/runtime.ts";
import { installCrm } from "../../apps/server/test/crm-file-activity.fixture.mjs";
import { signup } from "../../apps/server/test/directory-session.fixture.mjs";
import { channelMembers } from "../../packages/db/src/schema/conversations.ts";
import {
  projectMembers,
  repositoryGrants,
} from "../../packages/db/src/schema/projects.ts";
import { createReviewedCustomers } from "./reviewed-customers.fixture.mjs";

export async function checkCustomerThreadReference(t, ctx, approve) {
  const { a, b, db, invoke, command } = ctx;
  const { addr, relationOid } = await createReviewedCustomers(ctx);
  const c = await signup({ db }, "Third", addr.rdb, ctx.secret);
  await db
    .insert(projectMembers)
    .values({ projectId: ctx.projectId, userId: c.id, role: "member" });
  await db
    .insert(channelMembers)
    .values({ channelId: ctx.channelId, userId: c.id });
  await db
    .insert(repositoryGrants)
    .values({
      projectId: ctx.projectId,
      memberId: c.id,
      state: "granted",
      login: "third",
    });
  await invoke(c, "rdb.join", { rdbId: addr.rdb });
  async function mergeChange(title, calculate) {
    const { threadId: branch } = await invoke(a, "projects.issue.create", {
      channelId: ctx.channelId,
      title,
      body: title,
    });
    const scope = { ...ctx.scope, branch };
    const snapshot = () => command("local.data.getChanges", scope);
    const { changes } = await calculate({ ...addr, branch, local_changes: [] });
    await command("local.data.record", {
      ...scope,
      requestId: postId(),
      baseHash: (await snapshot()).hash,
      changes,
    });
    const pending = await snapshot();
    const { requestId: pullRequestId } = await command("local.data.upload", {
      ...scope,
      baseHash: pending.hash,
      targetIds: [pending.changes[0].targetId],
      destination: "create_pull_request",
      body: title,
      draft: false,
    });
    await approve(ctx, pullRequestId, 1);
    assert.equal(
      (
        await invoke(a, "pullRequest.merge", {
          pullRequestId,
          expectedDataVersion: 1,
        })
      ).state,
      "merged",
    );
  }
  await mergeChange("Add nullable thread reference", (input) =>
    invoke(a, "table.alter", {
      ...input,
      addColumn: {
        name: "thread_id",
        type: "text",
        nullable: true,
        references: {
          schema: "work_system",
          table: "threads",
          column: "id",
          onDelete: "SET NULL",
        },
      },
    }),
  );
  const privateId = postId(),
    label = "Only the author sees this";
  await invoke(a, "thread.create", {
    id: privateId,
    channelId: ctx.channelId,
    visibility: "private",
    body: label + "\nMore",
  });
  await mergeChange("Link the private thread", async (input) => {
    const row = {
      ...input,
      relationOid,
      row_key: {
        kind: "primary",
        columns: [{ name: "id", type: "int8" }],
        oldValues: [{ type: "int8", text: "1" }],
      },
    };
    const witness = await invoke(a, "row.beginEdit", row);
    return invoke(a, "row.update", {
      ...row,
      ...witness,
      values: { thread_id: privateId },
    });
  });
  const rows = async (who) =>
    (
      await invoke(who, "table.rows", {
        ...addr,
        sort: { column: "id", direction: "asc" },
      })
    ).rows;
  assert.deepEqual((await rows(a))[0].references.thread_id, {
    state: "visible",
    kind: "thread",
    id: privateId,
    label,
  });
  assert.deepEqual((await rows(b))[0].references.thread_id, {
    state: "restricted",
  });
  await t.test(
    "C gets the same FK error for an inaccessible and an absent target",
    async () => {
      const { threadId: branch } = await invoke(c, "projects.issue.create", {
        channelId: ctx.channelId,
        title: "Review references",
        body: "Check references in a separate row.",
      });
      const update = (value) =>
        invoke(c, "data.execute", {
          rdb: addr.rdb,
          branch,
          query_id: postId(),
          sql:
            "UPDATE public.customers SET thread_id='" + value + "' WHERE id=2",
        });
      async function rejection(id) {
        try {
          await update(id);
        } catch (e) {
          return {
            status: e.status,
            code: e.code,
            message: e.message,
            details: e.details,
          };
        }
        assert.fail("Expected the reference to be rejected");
      }
      const denied = await rejection(privateId);
      assert.deepEqual(await rejection(postId()), denied);
      assert.equal(denied.code, "sql_error", JSON.stringify(denied));
      assert.equal(denied.details.sqlstate, "23503");
      const publicId = postId();
      const general = (await invoke(c, "dm.open", { memberId: c.id })).id;
      await invoke(c, "thread.create", {
        id: publicId,
        channelId: general,
        body: "Visible to C",
      });
      assert.equal(
        (await update(publicId)).changes[0].after.thread_id.text,
        publicId,
      );
      assert.equal((await rows(c))[1].values.thread_id, null);
    },
  );
  await t.test(
    "08 11.5 installed CRM Global and SQL editor read the same SQL as A",
    {
      skip:
        process.platform !== "darwin" && !process.env.WORK_SYSTEM_PLUGIN_IMAGE,
    },
    async (t) => {
      const dataDir = await mkdtemp(join(tmpdir(), "customer-crm-"));
      const previous = process.env.WORK_SYSTEM_DATA_DIR;
      process.env.WORK_SYSTEM_DATA_DIR = dataDir;
      t.after(async () => {
        try {
          await stopAllPlugins();
        } finally {
          if (previous === undefined) delete process.env.WORK_SYSTEM_DATA_DIR;
          else process.env.WORK_SYSTEM_DATA_DIR = previous;
          await rm(dataDir, { recursive: true, force: true });
        }
      });
      const dm = await invoke(a, "dm.open", { memberId: b.id });
      const dmThread = postId(),
        publicThread = postId();
      await invoke(a, "thread.create", {
        id: dmThread,
        channelId: dm.id,
        body: "Direct note",
      });
      await invoke(a, "thread.create", {
        id: publicThread,
        channelId: ctx.channelId,
        body: "Shared note",
      });
      const crm = await installCrm(a, invoke);
      const { viewId, resource } = await invoke(a, "plugin.open", {
        pluginId: crm.id,
        entrypoint: "global",
      });
      assert.ok(resource.text.length);
      const sql = "select id from work_system.threads";
      const input = () => ({ rdb: addr.rdb, sql, query_id: postId() });
      const global = await invoke(a, "plugin.hostCommand", {
        viewId,
        name: "data.query",
        input: input(),
      });
      const editor = await invoke(a, "data.query", input());
      const includes = (result, id) =>
        result.rows.some(([value]) => value === id);
      assert.ok(includes(global, publicThread));
      for (const id of [dmThread, privateId]) {
        assert.ok(includes(editor, id));
        assert.equal(includes(global, id), false);
      }
    },
  );
  await t.test(
    "T-22 keeps anchors until the last living descendant disappears",
    async () => {
      const pg = db.$client;
      const drain = async () => {
        for (let i = 0; i < 30; i++) {
          const [{ state }] =
            await pg`select work_system_internal.cleanup_next_reference_anchor() as state`;
          if (state === "empty") return;
          assert.equal(state, "done");
        }
        assert.fail("Cleanup did not drain");
      };
      const remove = (id) => invoke(a, "thread.delete", { threadId: id });
      const root = postId(),
        child = postId(),
        grandchild = postId();
      await invoke(a, "thread.create", {
        id: root,
        channelId: ctx.channelId,
        body: "Ancestor",
      });
      await invoke(a, "thread.create", {
        id: child,
        parentThreadId: root,
        body: "Child",
      });
      await invoke(a, "thread.create", {
        id: grandchild,
        parentThreadId: child,
        body: "Grandchild",
      });
      await remove(root);
      await remove(child);
      await drain();
      const anchors = () =>
        pg`select id from work_system_ref.threads where id in (${root},${child},${grandchild})`;
      assert.equal((await anchors()).length, 3);
      await remove(privateId);
      await drain();
      const [first] = await rows(b);
      assert.equal(first.values.thread_id, null);
      assert.equal(first.references?.thread_id, undefined);
      await remove(grandchild);
      await drain();
      assert.equal((await anchors()).length, 0);
    },
  );
}
