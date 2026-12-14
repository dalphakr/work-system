import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { channelMembers, channels } from "@work-system/db/schema/conversations";
import { projectIssues, projectMembers } from "@work-system/db/schema/projects";
import { and, eq } from "drizzle-orm";
import { exerciseRowPreview } from "./row-preview.fixture.mjs";

test("DE-07 renames and deletes a Work System schema through an approved data PR", async (t) => {
  await exerciseRowPreview(
    t,
    null,
    async ({ db, a, b, invoke, rdb, projectId, channelId, branch }) => {
      const uuid7 = async () => (await db.$client`select uuidv7() as id`)[0].id;
      for (const who of [a, b]) {
        await db
          .insert(projectMembers)
          .values({ projectId, userId: who.id, role: "member" });
        await db.insert(channelMembers).values({ channelId, userId: who.id });
      }
      await db.$client.begin(async (tx) => {
        await tx`set local role ws_sql_writer`;
        await tx`create schema sales`;
        await tx`create table sales.orders (n int)`;
        await tx`insert into sales.orders values (1)`;
        await tx`create schema mixed`;
        await tx`create table mixed.items (n int)`;
        await tx`create view mixed.summary as select 1 as x`;
        await tx`create schema temp`;
      });
      const base = { rdb, branch, local_changes: [] };
      let seq = 0;
      const record = async ({ branch: _branch, ...change }) => ({
        ...change,
        id: randomUUID(),
        targetId: await uuid7(),
        seq: ++seq,
        version: 1,
        recordedBy: a.id,
        recordedAgent: null,
        recordedAt: new Date().toISOString(),
      });
      const open = async (data_changes, title) => {
        // Each merge completes the Issue; the next PR reopens it.
        await db
          .update(projectIssues)
          .set({ status: "todo" })
          .where(eq(projectIssues.threadId, branch));
        const pullRequestId = await uuid7();
        await invoke(a, "thread.create", {
          id: pullRequestId,
          parentThreadId: branch,
          body: title,
          pull_request: { draft: false, title, data_changes },
        });
        await invoke(b, "thread.create", {
          id: await uuid7(),
          parentThreadId: pullRequestId,
          body: "Approved",
          review: { verdict: "approve", data_version: 1 },
        });
        return () =>
          invoke(b, "pullRequest.merge", {
            pullRequestId,
            expectedDataVersion: 1,
          });
      };
      const exists = async (name) =>
        (
          await db.$client`select exists(select from pg_namespace where nspname=${name}) as found`
        )[0].found;
      const rename = (schema, newName, extra = {}) =>
        invoke(a, "schema.rename", { ...base, schema, newName, ...extra });

      for (const schema of ["public", "work_system"])
        await assert.rejects(rename(schema, "renamed"));
      await assert.rejects(rename("public", "renamed"), {
        code: "invalid_input",
      });
      await assert.rejects(rename("sales", "work_system_next"), {
        code: "invalid_input",
        message: "This schema name is reserved.",
      });
      await assert.rejects(rename("sales", "temp"), { code: "conflict" });
      await assert.rejects(rename("sales", "revenue", { branch: "original" }), {
        code: "review_required",
      });
      await assert.rejects(
        invoke(a, "schema.drop", { ...base, schema: "mixed" }),
        { code: "invalid_input" },
      );

      const discussion = await invoke(a, "thread.create", {
        data_channel: { rdb, schema: "sales" },
        body: "Sales schema",
      });
      const [preview] = (await rename("sales", "revenue")).changes;
      assert.equal(preview.targetKind, "schema");
      assert.equal(preview.before.name, "sales");
      assert.equal(preview.after.name, "revenue");
      assert.equal(preview.after.oid, preview.before.oid);
      const renamed = await record(preview);
      await assert.rejects(
        rename("sales", "other", { local_changes: [renamed] }),
        { code: "conflict" },
      );
      await assert.rejects(
        invoke(a, "row.insert", {
          ...base,
          local_changes: [renamed],
          schema: "revenue",
          table: "orders",
          values: { n: "2" },
        }),
        { code: "conflict" },
      );
      assert.equal(await exists("sales"), true);
      const receipt = await (await open([renamed], "Rename sales"))();
      assert.equal(await exists("sales"), false);
      assert.equal(await exists("revenue"), true);
      assert.equal(
        (await db.$client`select count(*)::int as n from revenue.orders`)[0].n,
        1,
      );
      for (const who of [a, b]) {
        assert.equal(
          (await invoke(who, "dataChannel.get", { rdb, schema: "revenue" }))
            .channelId,
          discussion.channelId,
        );
        for (const schema of ["sales", "revenue"]) {
          const { items } = await invoke(who, "dataHistory.list", {
            rdb,
            schema,
          });
          assert.deepEqual(
            items.map((i) => i.id),
            [receipt.applyId],
          );
        }
      }

      const dropped = (
        await invoke(a, "schema.drop", { ...base, schema: "revenue" })
      ).changes;
      assert.deepEqual(
        dropped.map((c) => [c.targetKind, c.name]),
        [
          ["table", "orders"],
          ["schema", "revenue"],
        ],
      );
      const recorded = [];
      for (const change of dropped) recorded.push(await record(change));
      await (await open(recorded, "Delete revenue"))();
      assert.equal(await exists("revenue"), false);
      const [kept] = await db
        .select({ name: channels.name })
        .from(channels)
        .where(
          and(
            eq(channels.id, discussion.channelId),
            eq(channels.type, "schema"),
          ),
        );
      assert.equal(kept.name, "revenue");

      await db.$client.begin(async (tx) => {
        await tx`set local role ws_sql_writer`;
        await tx`create schema sales`;
      });
      const recreated = await invoke(a, "thread.create", {
        data_channel: { rdb, schema: "sales" },
        body: "New sales schema",
      });
      assert.notEqual(recreated.channelId, discussion.channelId);

      const [moved] = (await rename("temp", "temp_next")).changes;
      const merge = await open([await record(moved)], "Rename temp");
      await db.$client.begin(async (tx) => {
        await tx`set local role ws_sql_writer`;
        await tx`alter schema temp rename to temp_elsewhere`;
      });
      await assert.rejects(merge(), { code: "not_mergeable" });
      assert.equal(await exists("temp_next"), false);
      assert.equal(await exists("temp_elsewhere"), true);
    },
  );
});
