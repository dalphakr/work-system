import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { postId } from "../../apps/local/src/post-id.ts";
import { Runtime } from "../../apps/local/src/runtime.ts";
import { exerciseRowPreview } from "../../apps/server/test/row-preview.fixture.mjs";
import {
  captureOriginalRow,
  prepareOriginalRowTracking,
  trackOriginalTables,
} from "../../packages/db/src/original-row-edits.ts";
import {
  channelMembers,
  threads,
} from "../../packages/db/src/schema/conversations.ts";
import {
  projectIssues,
  projectMembers,
  repositoryGrants,
} from "../../packages/db/src/schema/projects.ts";
import { checkCustomerEntity } from "./customer-entity.fixture.mjs";
import { checkEntityDetail } from "./entity-detail.fixture.mjs";
import { checkSalesMetricPull } from "./issue-metric.fixture.mjs";
import {
  checkIssueMetricPreview,
  checkOriginalDealsPreview,
} from "./issue-metric-preview.fixture.mjs";
import { checkMetricChannelAgent } from "./metric-channel-agent.fixture.mjs";
import { checkDeviceMetricView } from "./metric-view-device.fixture.mjs";
import { checkPhysicalRowEdit } from "./physical-row-edit.fixture.mjs";
import { createReviewedCustomers } from "./reviewed-customers.fixture.mjs";

const { eq } = createRequire(
  new URL("../../apps/server/package.json", import.meta.url),
)("drizzle-orm");
async function withBranch(t, run, { prepareTracking = true } = {}) {
  const dir = await mkdtemp(join(tmpdir(), "branch-replay-")),
    old = process.env.WORK_SYSTEM_LOCAL_DATA_DIR;
  process.env.WORK_SYSTEM_LOCAL_DATA_DIR = dir;
  let device = new Runtime(),
    login;
  t.after(async () => {
    device.close();
    if (old === undefined) delete process.env.WORK_SYSTEM_LOCAL_DATA_DIR;
    else process.env.WORK_SYSTEM_LOCAL_DATA_DIR = old;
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
    async ({
      a,
      b,
      db,
      host,
      invoke,
      rdb,
      projectId,
      setReadsEnabled,
      databaseDir,
      overlay,
      channelId,
      branch,
      transport,
      secret,
    }) => {
      for (const who of [a, b]) {
        await db
          .insert(projectMembers)
          .values({ projectId, userId: who.id, role: "member" });
        await db.insert(repositoryGrants).values({
          projectId,
          memberId: who.id,
          state: "granted",
          login: who === a ? "author" : "reviewer",
        });
        await db.insert(channelMembers).values({ channelId, userId: who.id });
      }
      await db
        .update(projectIssues)
        .set({ branch: "flow-1" })
        .where(eq(projectIssues.threadId, branch));
      const table = "people",
        schema = "public";
      const list = await invoke(a, "table.list", { rdb, schema });
      const relationOid = list.tables.find((t) => t.name === table).oid;
      if (prepareTracking) {
        await db.transaction((tx) =>
          prepareOriginalRowTracking(
            tx,
            { workspaceId: rdb, rdbId: rdb, memberId: a.id },
            { schema, table, relationOid },
          ),
        );
      }
      const scope = {
        rdb,
        branch,
        expectedWorkspaceId: rdb,
        expectedMemberId: a.id,
      };
      const snapshot = () => device.command("local.data.getChanges", scope);
      const restart = async () => {
        device.close();
        device = new Runtime();
        await device.parent(login);
      };
      async function edit(id, values) {
        const s = await snapshot();
        const i = {
          rdb,
          branch,
          schema,
          table,
          relationOid,
          local_changes: s.changes,
          row_key: {
            kind: "primary",
            columns: [{ name: "id", type: "int8" }],
            oldValues: [{ type: "int8", text: id }],
          },
        };
        const obs = await invoke(a, "row.beginEdit", i);
        const { conflicts, ...identity } = obs;
        const { changes } = await invoke(
          a,
          values ? "row.update" : "row.delete",
          {
            ...i,
            ...identity,
            ...(values && { values }),
          },
        );
        await device.command("local.data.record", {
          ...scope,
          requestId: postId(),
          baseHash: s.hash,
          changes,
        });
        return obs;
      }
      await run({
        setReadsEnabled,
        a,
        b,
        db,
        host,
        transport,
        secret,
        projectId,
        databaseDir,
        channelId,
        overlay,
        scope,
        base: { rdb, schema, table, branch },
        relationOid,
        snapshot,
        device: () => device,
        restart,
        edit,
        invoke,
        command: (name, args) => device.command(name, args),
      });
    },
    true,
  );
}
test("replay published changes before device changes, then approve the folded version", async (t) => {
  await withBranch(
    t,
    async ({
      a,
      b,
      scope,
      base: { rdb, schema, table },
      snapshot,
      restart,
      edit,
      invoke,
      command,
    }) => {
      const original = await edit("1", { name: "Published" });
      let s = await snapshot();
      const first = await command("local.data.upload", {
        ...scope,
        baseHash: s.hash,
        targetIds: [s.changes[0].targetId],
        destination: "create_pull_request",
        body: "Review",
        draft: false,
      });
      const pullRequestId = first.requestId;
      const approve = (version) =>
        invoke(b, "thread.create", {
          id: postId(),
          parentThreadId: pullRequestId,
          body: "Approved",
          review: { data_version: version, verdict: "approve" },
        });
      await approve(1);
      const next = await edit("1", { id: "3", name: "Device" });
      assert.equal(next.before.name.text, "Published");
      await restart();
      const last = await edit("3", { id: "4", name: "Final" });
      assert.equal(last.originalRowId, original.originalRowId);
      assert.equal(last.before.name.text, "Device");
      await restart();
      s = await snapshot();
      assert.equal(s.changes.length, 1);
      const row = s.changes[0];
      assert.equal(row.version, 2);
      assert.deepEqual(
        [
          row.rowKey.oldValues[0].text,
          row.rowKey.newValues[0].text,
          row.before.name.text,
          row.after.name.text,
        ],
        ["1", "4", "Published", "Final"],
      );
      const read = async () =>
        (
          await invoke(b, "data.query", {
            rdb,
            query_id: postId(),
            sql: "select id,name from public.people order by id",
          })
        ).rows;
      assert.deepEqual(await read(), [["1", "Existing"]]);
      const diff = () =>
        invoke(b, "dataDiff.get", { pullRequestId, rdb, schema, table });
      assert.equal((await diff()).changes[0].after.name.text, "Published");
      const add = {
        ...scope,
        baseHash: s.hash,
        targetIds: [row.targetId],
        destination: "add_to_pull_request",
        pullRequestId,
        expectedDataVersion: 1,
      };
      const ack = await command("local.data.upload", add);
      await restart();
      assert.deepEqual(await command("local.data.upload", add), ack);
      assert.equal(ack.dataVersion, 2);
      assert.equal((await snapshot()).changes.length, 0);
      const v2 = await diff();
      assert.equal(v2.changes.length, 1);
      assert.deepEqual(
        [v2.changes[0].before.name.text, v2.changes[0].after.name.text],
        ["Existing", "Final"],
      );
      const merge = () =>
        invoke(b, "pullRequest.merge", {
          pullRequestId,
          expectedDataVersion: 2,
        });
      await assert.rejects(merge(), { code: "not_mergeable" });
      assert.deepEqual(await read(), [["1", "Existing"]]);
      await approve(2);
      await merge();
      assert.deepEqual(await read(), [["4", "Final"]]);
      t.diagnostic(
        JSON.stringify({
          pullRequestId,
          originalRowId: original.originalRowId,
          deviceVersion: row.version,
          approved: 2,
          originalBefore: ["1", "Existing"],
          originalAfter: await read(),
        }),
      );
    },
  );
});

test("pending upload survives response loss and preserves later private edits", async (t) => {
  await withBranch(
    t,
    async ({
      a,
      b,
      scope,
      base,
      snapshot,
      restart,
      edit,
      invoke,
      command,
      transport,
    }) => {
      await edit("1", { name: "Published" });
      const upload = async (destination, extra) => {
        const s = await snapshot();
        return {
          ...scope,
          baseHash: s.hash,
          targetIds: [s.changes[0].targetId],
          destination,
          ...extra,
        };
      };
      const first = await command(
        "local.data.upload",
        await upload("create_pull_request", { body: "Review", draft: false }),
      );
      const pullRequestId = first.requestId;
      await edit("1", { name: "Uploaded" });
      const add = await upload("add_to_pull_request", {
        pullRequestId,
        expectedDataVersion: 1,
      });
      transport.loseNextPostReply();
      await assert.rejects(command("local.data.upload", add), {
        code: "unavailable",
      });
      await restart();
      const next = await edit("1", { name: "Private" });
      assert.equal(next.before.name.text, "Uploaded");
      const pending = await snapshot();
      assert.equal(pending.changes.length, 2);
      const discard = (view) =>
        command("local.data.discard", {
          ...scope,
          requestId: postId(),
          baseHash: view.hash,
          changes: view.changes.map(({ id, version }) => ({ id, version })),
        });
      await assert.rejects(discard(pending), { code: "conflict" });
      assert.deepEqual(await snapshot(), pending);
      const ack = await command("local.data.upload", add);
      assert.equal(ack.dataVersion, 2);
      await restart();
      const { changes } = await snapshot();
      assert.equal(changes.length, 1);
      assert.equal(changes[0].before.name.text, "Uploaded");
      assert.equal(changes[0].after.name.text, "Private");
      const diff = await invoke(b, "dataDiff.get", {
        pullRequestId,
        rdb: base.rdb,
        schema: base.schema,
        table: base.table,
      });
      assert.equal(diff.changes[0].after.name.text, "Uploaded");
      assert.deepEqual(await command("local.data.upload", add), ack);
      await assert.rejects(discard(pending), { code: "conflict" });
      await discard(await snapshot());
      assert.deepEqual((await snapshot()).changes, []);
      assert.deepEqual(
        await invoke(b, "dataDiff.get", {
          pullRequestId,
          rdb: base.rdb,
          schema: base.schema,
          table: base.table,
        }),
        diff,
      );
    },
  );
});

test("branch insert replays identity and independent conflicts preserve the original", async (t) => {
  await withBranch(
    t,
    async ({ a, db, scope, base, edit, snapshot, invoke, command }) => {
      const insert = async (name) =>
        invoke(a, "row.insert", {
          ...base,
          values: { name },
          local_changes: (await snapshot()).changes,
        });
      const save = async (result) =>
        command("local.data.record", {
          ...scope,
          baseHash: (await snapshot()).hash,
          requestId: postId(),
          changes: result.changes,
        });
      await save(await insert("Added"));
      const [first] = (await snapshot()).changes;
      assert.equal((await insert("Next")).changes[0].after.id.text, "3");
      assert.equal(
        (await edit("2", { name: "Edited" })).insertChangeId,
        first.id,
      );
      assert.equal((await snapshot()).changes[0].op, "insert");
      await edit("2");
      assert.equal((await snapshot()).changes.length, 0);
      await save(await insert("Another"));
      const [pending] = (await snapshot()).changes;
      await db.$client.begin(async (tx) => {
        await tx`set local role ws_sql_writer`;
        await tx`insert into public.people(id,name) values (2,'Occupied')`;
      });
      const other = await edit("1", { name: "Device" });
      assert.deepEqual(other.conflicts, [pending.id]);
      await assert.rejects(edit("2", { name: "Lost" }), { code: "conflict" });
      assert.deepEqual(
        (await db.$client`select name from public.people order by id`).map(
          (r) => r.name,
        ),
        ["Existing", "Occupied"],
      );
      assert.equal(
        (
          await db.$client`select last_value::text as last from public.people_id_seq`
        )[0].last,
        "1",
      );
    },
  );
});
test("a reused key remains a separate branch insertion after editing its former row", async (t) => {
  await withBranch(
    t,
    async ({ a, b, scope, base, edit, snapshot, invoke, command }) => {
      await edit("1", { name: "Existing" });
      assert.equal((await snapshot()).changes.length, 0);
      const original = await edit("1", { id: "3" });
      let s = await snapshot();
      const replacement = await invoke(a, "row.insert", {
        ...base,
        local_changes: s.changes,
        values: { id: "1", name: "Replacement" },
      });
      await command("local.data.record", {
        ...scope,
        requestId: postId(),
        baseHash: s.hash,
        changes: replacement.changes,
      });
      assert.equal(
        (await edit("3", { name: "Changed" })).originalRowId,
        original.originalRowId,
      );
      s = await snapshot();
      assert.deepEqual(
        s.changes.map((c) => c.op),
        ["update", "insert"],
      );
      const newRow = await edit("1", { name: "Replacement again" });
      assert.equal(newRow.insertChangeId, s.changes[1].id);
      assert.equal(newRow.before.name.text, "Replacement");
      s = await snapshot();
      const { requestId: pullRequestId } = await command("local.data.upload", {
        ...scope,
        baseHash: s.hash,
        targetIds: [s.changes[0].targetId],
        destination: "create_pull_request",
        body: "Check both rows",
        draft: false,
      });
      await invoke(b, "thread.create", {
        id: postId(),
        parentThreadId: pullRequestId,
        body: "OK",
        review: { data_version: 1, verdict: "approve" },
      });
      await invoke(b, "pullRequest.merge", {
        pullRequestId,
        expectedDataVersion: 1,
      });
      const result = await invoke(b, "data.query", {
        rdb: base.rdb,
        query_id: postId(),
        sql: "select id,name from public.people order by id",
      });
      assert.deepEqual(result.rows, [
        ["1", "Replacement again"],
        ["3", "Changed"],
      ]);
    },
  );
});
test("a lost create acknowledgement still identifies its rows after another member uploads", async (t) => {
  await withBranch(
    t,
    async ({
      a,
      b,
      scope,
      base,
      edit,
      snapshot,
      invoke,
      command,
      transport,
      db,
      relationOid,
    }) => {
      const orig = await edit("1", { name: "First" });
      const s = await snapshot();
      const arg = {
        ...scope,
        baseHash: s.hash,
        targetIds: [s.changes[0].targetId],
        destination: "create_pull_request",
        body: "Initial",
        draft: false,
      };
      transport.loseNextPostReply();
      await assert.rejects(command("local.data.upload", arg), {
        code: "unavailable",
      });
      const [{ id: pullRequestId }] =
        await db.$client`select thread_id as id from work_system_internal.data_only_pull where issue_id=${base.branch}`;
      const key = {
        kind: "primary",
        columns: [{ name: "id", type: "int8" }],
        oldValues: [{ type: "int8", text: "1" }],
      };
      const sel = { ...base, local_changes: [], row_key: key, relationOid };
      const obs = await invoke(b, "row.beginEdit", sel);
      const {
        changes: [delta],
      } = await invoke(b, "row.update", {
        ...sel,
        ...obs,
        values: { name: "Collaborator" },
      });
      const original = s.changes[0];
      const uploaded = {
        ...original,
        id: postId(),
        recordedBy: b.id,
        before: delta.before,
        after: delta.after,
        rowKey: delta.rowKey,
      };
      await invoke(b, "pullRequest.addDataChanges", {
        requestId: postId(),
        pullRequestId,
        expectedDataVersion: 1,
        dataChanges: [uploaded],
      });
      const result = await edit("1", { name: "Later" });
      assert.equal(result.before.name.text, "Collaborator");
      assert.equal(result.originalRowId, orig.originalRowId);
      const receipt = await command("local.data.upload", arg);
      assert.equal(receipt.dataVersion, 1);
      const remaining = await snapshot();
      assert.equal(remaining.changes.length, 1);
      assert.equal(remaining.changes[0].before.name.text, "Collaborator");
    },
  );
});
test("recording rejects the next distinct row at the combined branch limit", async (t) => {
  await withBranch(
    t,
    async ({ a, scope, base, edit, snapshot, invoke, command }) => {
      await edit("1", { name: "Published" });
      const s = await snapshot();
      const orig = s.changes[0];
      await command("local.data.upload", {
        ...scope,
        baseHash: s.hash,
        targetIds: [orig.targetId],
        destination: "create_pull_request",
        body: "One witnessed change",
        draft: false,
      });
      // Keyless inserts in another table count towards this Issue, without
      // requiring that table to be loaded into the preview of public.people.
      const local = Array.from({ length: 9999 }, (_, i) => ({
        id: postId(),
        seq: i + 1,
        version: 1,
        targetKind: "table",
        targetId: orig.targetId,
        rdbId: base.rdb,
        recordedBy: a.id,
        recordedAgent: null,
        recordedAt: orig.recordedAt,
        structureReadAt: orig.structureReadAt,
        schemaName: "public",
        tableName: "notes",
        op: "insert",
        after: { name: { type: "text", text: String(i) } },
      }));
      const input = { ...base, values: { name: "Last" }, local_changes: local };
      await assert.rejects(invoke(a, "row.insert", input), {
        code: "too_many_changes",
      });
      const result = await invoke(a, "row.insert", {
        ...input,
        local_changes: local.slice(1),
      });
      assert.equal(result.changes[0].after.name.text, "Last");
    },
  );
});
test("DV-14 checks the destination PR and device rows without changing either branch", async (t) =>
  withBranch(t, async (ctx) => {
    const { a, b, db, base, scope, invoke, edit, snapshot } = ctx;
    const check = (who, local_changes = [], extra = {}) =>
      invoke(who, "dataBranch.checkMove", {
        ...scope,
        expectedMemberId: who.id,
        local_changes,
        otherRdbRows: 0,
        ...extra,
      });
    await edit("1", { id: "2" });
    const [published] = (await snapshot()).changes;
    const { requestId: pullRequestId } = await upload(
      ctx,
      "create_pull_request",
      { body: "Move count", draft: false },
    );
    const diff = () =>
      invoke(a, "dataDiff.get", {
        pullRequestId,
        rdb: base.rdb,
        schema: base.schema,
        table: base.table,
      });
    const stored = await diff();
    const original = () =>
      db.$client`select id::text,name from public.people order by id`;
    const events = async () =>
      (
        await db.$client`select count(*)::int as n from work_system_internal.ws_event`
      )[0].n;

    await edit("2", { name: "Moving" });
    const device = await snapshot(),
      [continued] = device.changes;
    assert.equal(continued.originalRowId, published.originalRowId);
    const beforeEvents = await events();
    assert.deepEqual(await check(b), { rowCount: 1 });
    assert.deepEqual(await check(a, [published, continued]), { rowCount: 1 });
    const restore = {
      ...continued,
      rowKey: { ...continued.rowKey, newValues: published.rowKey.oldValues },
      after: { id: published.before.id },
    };
    assert.deepEqual(await check(a, [restore]), { rowCount: 0 });
    const newRow = {
      id: postId(),
      seq: 2,
      version: 1,
      rdbId: base.rdb,
      targetId: published.targetId,
      targetKind: "table",
      schemaName: base.schema,
      tableName: base.table,
      relationOid: published.relationOid,
      op: "insert",
      after: published.before,
      recordedAt: published.recordedAt,
      recordedBy: a.id,
      recordedAgent: null,
    };
    const structure = {
      ...newRow,
      op: "structure",
      name: "old_table",
      before: {},
      after: null,
      keptValues: {
        kind: "rows",
        rows: [
          {
            schemaName: "public",
            tableName: "old_table",
            primaryKey: null,
            values: { cell: "kept" },
          },
        ],
      },
    };
    delete structure.relationOid;
    structure.id = postId();
    const final = [continued, newRow, structure];
    assert.deepEqual(await check(a, final, { otherRdbRows: 9997 }), {
      rowCount: 10000,
    });
    await assert.rejects(check(a, final, { otherRdbRows: 9998 }), {
      code: "too_many_changes",
      message: "Data changes are limited to 10,000 rows per branch.",
    });
    await assert.rejects(check(b, final), { code: "invalid_input" });
    await assert.rejects(check(a, [], { rdb: postId() }), {
      code: "not_found",
    });
    await assert.rejects(check(a, [], { branch: postId() }), {
      code: "not_found",
    });
    await assert.rejects(check(a, [], { expectedMemberId: b.id }), {
      code: "forbidden",
    });
    await assert.rejects(check(a, [], { branch: "original" }), {
      code: "review_required",
    });
    assert.deepEqual(await snapshot(), device);
    assert.deepEqual(await diff(), stored);
    assert.deepEqual(Array.from(await original()), [
      { id: "1", name: "Existing" },
    ]);
    assert.equal(await events(), beforeEvents);

    // Actual replacement of the original gets a different witness even though
    // its current key and every stored value match.
    await db.$client.begin(async (c) => {
      await c`delete from public.people where id=1`;
      await c`insert into public.people(id,name) values(1,'Existing')`;
    });
    await invoke(a, "rdb.update", { rdbId: base.rdb, require_review: false });
    assert.deepEqual(await check(a, final, { branch: "original" }), {
      rowCount: 3,
    });
    const replacement = await invoke(a, "row.beginEdit", {
      ...base,
      branch: "original",
      relationOid: published.relationOid,
      local_changes: [],
      row_key: {
        kind: "primary",
        columns: published.rowKey.columns,
        oldValues: published.rowKey.oldValues,
      },
    });
    assert.notEqual(replacement.originalRowId, published.originalRowId);
    const different = {
      ...published,
      id: postId(),
      originalRowId: replacement.originalRowId,
    };
    assert.deepEqual(await check(a, [different]), { rowCount: 2 });
    await db
      .update(threads)
      .set({ isPrivate: true })
      .where(eq(threads.id, scope.branch));
    await assert.rejects(check(b), { code: "not_found" });
    assert.deepEqual(await check(a), { rowCount: 1 });
    await invoke(b, "rdb.leave", { rdbId: base.rdb });
    await assert.rejects(check(b, [], { branch: "original" }), {
      code: "forbidden",
    });
    await invoke(b, "rdb.join", { rdbId: base.rdb });
  }));

async function upload(ctx, destination, extra) {
  const { hash, changes } = await ctx.snapshot();
  return ctx.command("local.data.upload", {
    ...ctx.scope,
    baseHash: hash,
    targetIds: [...new Set(changes.map((c) => c.targetId))],
    destination,
    ...extra,
  });
}
async function approve(ctx, id, n) {
  await ctx.invoke(ctx.b, "thread.create", {
    id: postId(),
    parentThreadId: id,
    body: "Reviewed fixture",
    review: { data_version: n, verdict: "approve" },
  });
}
async function original(ctx) {
  return (
    await ctx.invoke(ctx.b, "data.query", {
      rdb: ctx.base.rdb,
      query_id: postId(),
      sql: "select id,name from public.people order by id",
    })
  ).rows;
}
test("fresh upload after restart and re-edit uses only current client-visible inputs", async (t) =>
  withBranch(t, async (ctx) => {
    await ctx.edit("1", { name: "Published" });
    const { requestId: pullRequestId } = await upload(
      ctx,
      "create_pull_request",
      { body: "review", draft: false },
    );
    await ctx.edit("1", { name: "Uploaded" });
    ctx.transport.loseNextPostReply();
    await assert.rejects(
      upload(ctx, "add_to_pull_request", {
        pullRequestId,
        expectedDataVersion: 1,
      }),
      { code: "unavailable" },
    );
    await ctx.restart();
    const next = await ctx.edit("1", { name: "Private" });
    assert.equal(next.before.name.text, "Uploaded");
    assert.equal((await ctx.snapshot()).changes.length, 2);
    const diff = await ctx.invoke(ctx.b, "dataDiff.get", {
      pullRequestId,
      rdb: ctx.base.rdb,
      schema: ctx.base.schema,
      table: ctx.base.table,
    });
    assert.equal(diff.changes[0].after.name.text, "Uploaded");
    assert.deepEqual(await original(ctx), [["1", "Existing"]]);
    const ack = await upload(ctx, "add_to_pull_request", {
      pullRequestId,
      expectedDataVersion: 2,
    });
    assert.equal(ack.dataVersion, 3);
    assert.equal(ack.accepted.length, 1);
    const final = await ctx.invoke(ctx.b, "dataDiff.get", {
      pullRequestId,
      rdb: ctx.base.rdb,
      schema: ctx.base.schema,
      table: ctx.base.table,
    });
    assert.equal(final.changes[0].after.name.text, "Private");
    assert.deepEqual(
      await ctx.invoke(ctx.b, "pullRequest.getDataUploadReceipts", {
        issueId: ctx.base.branch,
        pullRequestId,
        requestIds: [ack.requestId],
      }),
      { receipts: [] },
    );
    assert.equal((await ctx.snapshot()).changes.length, 0);
  }));
test("the approved fold preserves a vacated primary key across PR versions", async (t) =>
  withBranch(t, async (ctx) => {
    await ctx.db.$client.begin(async (tx) => {
      await tx`set local role ws_sql_writer`;
      await tx`insert into public.people(id,name) values(2,'Second')`;
    });
    await ctx.edit("1", { id: "3" });
    await ctx.edit("2", { id: "4" });
    const { requestId: pullRequestId } = await upload(
      ctx,
      "create_pull_request",
      { body: "review", draft: false },
    );
    await approve(ctx, pullRequestId, 1);
    const a = await ctx.edit("3", { id: "2" });
    assert.equal(a.before.name.text, "Existing");
    const add = await upload(ctx, "add_to_pull_request", {
      pullRequestId,
      expectedDataVersion: 1,
    });
    assert.equal(add.dataVersion, 2);
    await assert.rejects(
      ctx.invoke(ctx.b, "pullRequest.merge", {
        pullRequestId,
        expectedDataVersion: 2,
      }),
      { code: "not_mergeable" },
    );
    await approve(ctx, pullRequestId, 2);
    assert.deepEqual(await original(ctx), [
      ["1", "Existing"],
      ["2", "Second"],
    ]);
    await ctx.invoke(ctx.b, "pullRequest.merge", {
      pullRequestId,
      expectedDataVersion: 2,
    });
    assert.deepEqual(await original(ctx), [
      ["2", "Existing"],
      ["4", "Second"],
    ]);
  }));

test("a data-only PR uses project and RDB access without a Git branch or GitHub grant", async (t) =>
  withBranch(t, async (ctx) => {
    const { a, b, db, base, invoke } = ctx;
    const [{ projectId }] = await db
      .select({ projectId: projectIssues.projectId })
      .from(projectIssues)
      .where(eq(projectIssues.threadId, base.branch));
    await db
      .delete(repositoryGrants)
      .where(eq(repositoryGrants.projectId, projectId));
    await db
      .update(projectIssues)
      .set({ branch: null })
      .where(eq(projectIssues.threadId, base.branch));
    const list = (who, flag = true) =>
      invoke(who, "projects.pull.list", {
        issueId: base.branch,
        ...(flag && { includeDataPull: true }),
      });
    assert.equal((await list(a)).dataPull, null);
    assert.equal(Object.hasOwn(await list(a, false), "dataPull"), false);
    await ctx.edit("1", { name: "No Git" });
    assert.equal((await ctx.snapshot()).changes.length, 1);
    const create = () =>
      upload(ctx, "create_pull_request", {
        body: "Data only",
        draft: true,
      });
    await db.delete(projectMembers).where(eq(projectMembers.userId, a.id));
    await assert.rejects(create(), { code: "forbidden" });
    await db
      .insert(projectMembers)
      .values({ projectId, userId: a.id, role: "member" });
    await db.$client`update work_system_internal.projects set archived=true where id=${projectId}`;
    await assert.rejects(create(), { code: "project_archived" });
    assert.equal((await ctx.snapshot()).changes.length, 1);
    await db.$client`update work_system_internal.projects set archived=false where id=${projectId}`;
    const created = await create();
    const pullRequestId = created.requestId;
    const reopen = async (who) =>
      (
        await invoke(who, "navigation.checkLocations", {
          locations: [{ kind: "pull-request", id: pullRequestId }],
        })
      ).readable;
    const contents = (who) =>
      invoke(who, "pullRequest.getDataChanges", { pullRequestId });
    assert.deepEqual(await reopen(b), [true]);
    assert.equal((await contents(b)).databases[0].access, "visible");
    assert.deepEqual((await list(b)).dataPull, {
      threadId: pullRequestId,
      state: "draft",
      dataVersion: 1,
    });
    await invoke(a, "projects.pull.change", {
      pullId: pullRequestId,
      action: "ready",
    });
    const summary = { threadId: pullRequestId, state: "open", dataVersion: 1 };
    assert.deepEqual((await list(a)).dataPull, summary);
    assert.deepEqual((await list(b)).dataPull, summary);
    await db.$client`insert into work_system_internal.builtin_rdb_settings(workspace_id, private) values(${base.rdb}, true) on conflict (workspace_id) do update set private=true`;
    await db.$client`delete from work_system_internal.builtin_rdb_members where member_id=${b.id}`;
    assert.equal((await list(b)).dataPull, null);
    assert.deepEqual(await reopen(b), [true]);
    assert.deepEqual((await contents(b)).databases, [{ access: "restricted" }]);
    await assert.rejects(
      invoke(b, "dataDiff.get", {
        pullRequestId,
        rdb: base.rdb,
        schema: base.schema,
        table: base.table,
      }),
      { code: "not_found" },
    );
    assert.deepEqual((await list(a)).dataPull, summary);
    await db.$client`insert into work_system_internal.builtin_rdb_members(member_id) values(${b.id})`;
    await db.$client`update work_system_internal.projects set visibility='private' where id=${projectId}`;
    await db.delete(projectMembers).where(eq(projectMembers.userId, b.id));
    await assert.rejects(list(b), { code: "not_found" });
    assert.deepEqual(await reopen(b), [false]);
    await assert.rejects(contents(b), { code: "not_found" });
    await db
      .insert(projectMembers)
      .values({ projectId, userId: b.id, role: "member" });
    assert.equal((await ctx.snapshot()).changes.length, 0);
    await ctx.edit("1", { name: "Version two" });
    await assert.rejects(
      upload(ctx, "add_to_pull_request", {
        pullRequestId,
        expectedDataVersion: 2,
      }),
      { code: "pull_request_changed" },
    );
    assert.equal((await ctx.snapshot()).changes.length, 1);
    assert.equal(
      (
        await upload(ctx, "add_to_pull_request", {
          pullRequestId,
          expectedDataVersion: 1,
        })
      ).dataVersion,
      2,
    );
    assert.deepEqual((await list(b)).dataPull, { ...summary, dataVersion: 2 });
    await assert.rejects(
      invoke(a, "thread.create", {
        id: postId(),
        parentThreadId: base.branch,
        body: "ordinary post",
      }),
      { code: "repository_access_pending" },
    );
    await approve(ctx, pullRequestId, 2);
    await invoke(b, "pullRequest.merge", {
      pullRequestId,
      expectedDataVersion: 2,
    });
    assert.deepEqual(await original(ctx), [["1", "Version two"]]);
    assert.equal((await list(b)).dataPull, null);
  }));

test("fresh reviewer session sees public decisions and can merge only a current eligible approval", async (t) =>
  withBranch(t, async (ctx) => {
    const { a, b, base, db, invoke, transport } = ctx;
    await ctx.edit("1", { name: "First" });
    const { requestId: pullRequestId } = await upload(
      ctx,
      "create_pull_request",
      { body: "Review policy", draft: false },
    );
    const who = await b.signInAgain(transport.origin);
    const get = (actor) =>
      invoke(actor, "pullRequest.getDataChanges", {
        pullRequestId,
        includeReviewState: true,
      });
    const post = (actor, verdict, version) =>
      invoke(actor, "thread.create", {
        id: postId(),
        parentThreadId: pullRequestId,
        body: verdict,
        review: { data_version: version, verdict },
      });
    const merge = (actor, version) =>
      invoke(actor, "pullRequest.merge", {
        pullRequestId,
        expectedDataVersion: version,
      });
    const policy = async (actor) => (await get(actor)).reviewState;
    const receipts = () =>
      db.$client`select w.sequence,p.xmin::text as stamp,(select count(*) from work_system_internal.data_pull_review where pull_id=p.thread_id) as reviews,(select count(*) from work_system_internal.data_pull_history where pull_id=p.thread_id) as applications from work_system_internal.ws_workspace w, work_system_internal.data_only_pull p where w.id=${base.rdb} and p.thread_id=${pullRequestId}`;
    const [initialReceipt] = await receipts();
    const legacy = await invoke(who, "pullRequest.getDataChanges", {
      pullRequestId,
    });
    assert.deepEqual(Object.keys(legacy).sort(), ["dataVersion", "databases"]);
    assert.deepEqual((await policy(a)).canReview, ["comment"]);
    await assert.rejects(post(a, "approve", 1), { code: "own_pull_request" });
    assert.equal((await policy(who)).mergeBlockReason, "review_required");
    assert.deepEqual((await receipts())[0], initialReceipt);
    await post(who, "approve", 1);
    assert.equal((await policy(who)).approval, "current");
    await ctx.edit("1", { name: "Second" });
    await upload(ctx, "add_to_pull_request", {
      pullRequestId,
      expectedDataVersion: 1,
    });
    const stale = await get(who);
    assert.equal(stale.reviewState.mergeBlockReason, "stale_approval");
    assert.equal(stale.reviewState.latestReviews[0].dataVersion, 1);
    await assert.rejects(post(who, "approve", 1), {
      code: "pull_request_changed",
    });
    await assert.rejects(merge(who, 2), { code: "not_mergeable" });
    await db.$client`insert into work_system_internal.builtin_rdb_settings(workspace_id,private) values(${base.rdb},true) on conflict(workspace_id) do update set private=true`;
    await invoke(who, "rdb.leave", { rdbId: base.rdb });
    const restricted = await get(who);
    assert.deepEqual(restricted.databases, [{ access: "restricted" }]);
    assert.deepEqual(restricted.mergeBlock, { code: "membership_required" });
    assert.ok(restricted.reviewState.canReview.includes("approve"));
    await post(who, "request_changes", 2);
    await post(who, "comment", 2);
    assert.equal((await policy(a)).mergeBlockReason, "changes_requested");
    assert.equal((await policy(who)).changesRequested, true);
    await post(who, "approve", 2);
    assert.equal((await policy(a)).approval, "none");
    await db.$client`insert into work_system_internal.builtin_rdb_members(member_id) values(${who.id})`;
    assert.equal((await policy(who)).mergeAllowed, false);
    await post(who, "approve", 2);
    assert.equal((await policy(who)).mergeAllowed, true);
    await db.$client`delete from work_system_internal.builtin_rdb_members where member_id=${who.id}`;
    assert.equal((await policy(a)).mergeAllowed, false);
    await assert.rejects(merge(a, 2), { code: "not_mergeable" });
    await db.$client`insert into work_system_internal.builtin_rdb_members(member_id) values(${who.id})`;
    const [project] = await db
      .delete(projectMembers)
      .where(eq(projectMembers.userId, who.id))
      .returning();
    assert.equal(
      (await policy(who)).mergeBlockReason,
      "project_write_required",
    );
    assert.deepEqual((await policy(who)).canReview, []);
    assert.equal((await policy(a)).approval, "none");
    await assert.rejects(post(who, "approve", 2), { code: "forbidden" });
    await db.insert(projectMembers).values(project);
    await assert.rejects(merge(who, 1), { code: "pull_request_changed" });
    await merge(who, 2);
    assert.equal((await policy(who)).state, "merged");
    assert.deepEqual(await original(ctx), [["1", "Second"]]);
  }));

test("table.rows reads the Issue PR and this device in order after a lost reply", async (t) => {
  await withBranch(
    t,
    async ({
      a,
      b,
      db,
      base,
      scope,
      edit,
      snapshot,
      invoke,
      command,
      restart,
      transport,
    }) => {
      const read = (who, local_changes = [], extra = {}) =>
        invoke(who, "table.rows", { ...base, local_changes, ...extra });
      const original = () => read(b, [], { branch: "original" });
      const value = (page) =>
        page.rows.map((r) => [r.values.name, r.branch_status]);
      await edit("1", { name: "Published" });
      let local = (await snapshot()).changes;
      assert.deepEqual(value(await read(b)), [["Existing", null]]);
      assert.deepEqual(value(await read(a, local)), [
        ["Published", "modified"],
      ]);
      transport.loseNextPostReply();
      await assert.rejects(
        command("local.data.upload", {
          ...scope,
          baseHash: (await snapshot()).hash,
          targetIds: [local[0].targetId],
          destination: "create_pull_request",
          draft: false,
          body: "Read the Issue",
        }),
        { code: "unavailable" },
      );
      await restart();
      await edit("1", { name: "Device" });
      local = (await snapshot()).changes;
      const merged = await read(a, local);
      assert.deepEqual(value(merged), [["Device", "modified"]]);
      assert.deepEqual(merged.rows[0].original_values, { name: "Existing" });
      assert.deepEqual(merged.conflicts, []);
      assert.deepEqual(value(await read(b)), [["Published", "modified"]]);
      assert.deepEqual(value(await original()), [["Existing", null]]);
      await assert.rejects(read(b, local), { code: "invalid_input" });
      await db.$client.begin(async (tx) => {
        await tx`set local role ws_sql_writer`;
        await tx`create view public.visible_people as select id,name from public.people`;
      });
      await assert.rejects(read(b, [], { table: "visible_people" }), {
        code: "invalid_input",
      });
      await db
        .update(threads)
        .set({ isPrivate: true })
        .where(eq(threads.id, base.branch));
      await assert.rejects(read(b), { code: "not_found" });
      assert.deepEqual(value(await original()), [["Existing", null]]);
      await db
        .update(threads)
        .set({ isPrivate: false })
        .where(eq(threads.id, base.branch));
      await invoke(b, "rdb.leave", { rdbId: base.rdb });
      assert.deepEqual(value(await read(b)), [["Published", "modified"]]);
      await db.$client`update public.people set name='Concurrent' where id=1`;
      const conflict = await read(a, local);
      assert.deepEqual(value(conflict), [["Concurrent", null]]);
      assert.deepEqual(
        new Set(conflict.conflicts),
        new Set(local.map((c) => c.id)),
      );
      await db.$client`insert into work_system_internal.builtin_rdb_settings(workspace_id,private) values (${base.rdb},true)
       on conflict(workspace_id) do update set private=true`;
      await assert.rejects(read(b), { code: "not_found" });
    },
  );
});

test("table.rows paginates a deleted original and the new row that reused its key", async (t) => {
  await withBranch(
    t,
    async ({ a, b, base, db, scope, edit, snapshot, invoke, command }) => {
      await edit("1");
      let state = await snapshot();
      const added = await invoke(a, "row.insert", {
        ...base,
        local_changes: state.changes,
        values: { id: "1", name: "Replacement" },
      });
      await command("local.data.record", {
        ...scope,
        requestId: postId(),
        baseHash: state.hash,
        changes: added.changes,
      });
      state = await snapshot();
      const input = {
        ...base,
        local_changes: state.changes,
        limit: 1,
        sort: { column: "id", direction: "asc" },
      };
      const first = await invoke(a, "table.rows", input);
      const second = await invoke(a, "table.rows", {
        ...input,
        cursor: first.next_cursor,
      });
      assert.equal(first.row_count, 2);
      assert.equal(second.next_cursor, null);
      const all = [...first.rows, ...second.rows];
      const fresh = all.find((r) => r.branch_status === "added"),
        removed = all.find((r) => r.branch_status === "deleted");
      assert.equal(fresh.values.name, "Replacement");
      assert.equal(fresh.row_anchor, undefined);
      assert.equal(removed.values.name, "Existing");
      assert.equal(removed.rowKey, null);
      assert.deepEqual(removed.row_anchor.values, ["1"]);
      const filtered = await invoke(a, "table.rows", {
        ...input,
        filters: [{ column: "name", operator: "contains", value: "place" }],
      });
      assert.deepEqual(filtered.rows, [fresh]);
      await assert.rejects(
        invoke(b, "table.rows", { ...base, cursor: first.next_cursor }),
        { code: "invalid_input" },
      );
      const [{ n }] =
        await db.$client`select count(*)::int as n from work_system_internal.original_row_witness`;
      await db.$client.begin(async (tx) => {
        await tx`delete from public.people where id=1`;
        await tx`insert into public.people(id,name) values(1,'Existing')`;
      });
      const replaced = await invoke(a, "table.rows", input);
      assert.equal(replaced.row_count, 1);
      assert.equal(replaced.rows[0].branch_status, null);
      assert.equal(replaced.conflicts.length, 2);
      assert.equal(
        (
          await db.$client`select count(*)::int as n from work_system_internal.original_row_witness`
        )[0].n,
        n,
      );
    },
  );
});

test("data PR row resolution binds witnessed values, access and the approved version over HTTP", async (t) =>
  withBranch(t, async (ctx) => {
    const { a, b, db, invoke, base } = ctx;
    await ctx.edit("1", { name: "Proposed" });
    const { requestId: pullRequestId } = await upload(
      ctx,
      "create_pull_request",
      { body: "Row conflict", draft: false },
    );
    const target = {
      pullRequestId,
      rdb: base.rdb,
      schema: "public",
      table: "people",
    };
    const diff = (who) =>
      invoke(who, "dataDiff.get", { ...target, includeConflicts: true });
    const resolve = (who, version, c, choice) =>
      invoke(who, "pullRequest.resolveDataConflict", {
        pullRequestId,
        changeId: c.changeId,
        expectedDataVersion: version,
        stamp: c.stamp,
        choice,
      });
    const merge = (v) =>
      invoke(b, "pullRequest.merge", { pullRequestId, expectedDataVersion: v });
    await approve(ctx, pullRequestId, 1);
    assert.deepEqual((await diff(a)).conflicts, []);
    assert.equal(
      Object.hasOwn(await invoke(b, "dataDiff.get", target), "conflicts"),
      false,
    );
    await db.$client`update public.people set name='External' where id=1`;
    const checked = await invoke(b, "pullRequest.checkData", { pullRequestId });
    assert.equal(checked.databases[0].targets[0].conflictCount, 1);
    assert.deepEqual(checked.mergeBlock, { code: "conflicts" });
    assert.equal(checked.reviewState, undefined);
    const detailed = await invoke(b, "pullRequest.getDataChanges", {
      pullRequestId,
      includeReviewState: true,
      includeConflicts: true,
    });
    assert.equal(detailed.reviewState.mergeAllowed, false);
    assert.equal(detailed.reviewState.mergeBlockReason, "conflicts");
    const [first] = (await diff(b)).conflicts;
    assert.deepEqual(first.choices, ["keep_original", "keep_pull_request"]);
    assert.equal(first.kind, "update_update");
    assert.deepEqual(first.columns, [
      {
        name: "name",
        current: { type: "text", text: "External" },
        recorded: { type: "text", text: "Existing" },
        pullRequest: { type: "text", text: "Proposed" },
      },
    ]);
    await assert.rejects(merge(1), { code: "not_mergeable" });
    await db.$client`update public.people set name='Changed again' where id=1`;
    await assert.rejects(resolve(a, 1, first, "keep_pull_request"), {
      code: "pull_request_changed",
    });
    const [now] = (await diff(a)).conflicts;
    const [membership] = await db
      .delete(projectMembers)
      .where(eq(projectMembers.userId, b.id))
      .returning();
    assert.deepEqual((await diff(b)).conflicts[0].choices, []);
    await assert.rejects(resolve(b, 1, now, "keep_pull_request"), {
      code: "forbidden",
    });
    await db.insert(projectMembers).values(membership);
    await db.$client`insert into work_system_internal.builtin_rdb_settings(workspace_id,private) values(${base.rdb},true) on conflict(workspace_id) do update set private=true`;
    await invoke(b, "rdb.leave", { rdbId: base.rdb });
    await assert.rejects(diff(b), { code: "not_found" });
    await assert.rejects(resolve(b, 1, now, "keep_pull_request"), {
      code: "not_found",
    });
    await db.$client`insert into work_system_internal.builtin_rdb_members(member_id) values(${b.id})`;
    const outcome = await Promise.allSettled(
      [a, b].map((who) => resolve(who, 1, now, "keep_pull_request")),
    );
    assert.deepEqual(
      outcome
        .filter((r) => r.status === "fulfilled")
        .map((r) => r.value.dataVersion),
      [2],
    );
    assert.deepEqual(
      outcome.filter((r) => r.status === "rejected").map((r) => r.reason.code),
      ["pull_request_changed"],
    );
    const next = await diff(b);
    assert.deepEqual(next.conflicts, []);
    const activity = async (who) =>
      (
        await invoke(who, "pullRequest.getDataChanges", {
          pullRequestId,
          resolutionActivity: {},
        })
      ).resolutionActivity;
    assert.deepEqual(
      (await activity(a)).entries.map((r) => [r.dataVersion, r.message]),
      [[2, "Resolved 1 conflict in public.people"]],
    );
    await invoke(b, "rdb.leave", { rdbId: base.rdb });
    assert.deepEqual(
      (await activity(b)).entries.map((r) => r.message),
      ["Resolved 1 conflict in a database you can't access"],
    );
    await db.$client`insert into work_system_internal.builtin_rdb_members(member_id) values(${b.id})`;
    assert.equal(next.changes[0].before.name.text, "Changed again");
    assert.equal(next.changes[0].after.name.text, "Proposed");
    assert.deepEqual(await original(ctx), [["1", "Changed again"]]);
    await assert.rejects(merge(2), { code: "not_mergeable" });
    await approve(ctx, pullRequestId, 2);
    await merge(2);
    assert.deepEqual(await original(ctx), [["1", "Proposed"]]);
  }));

test("data PR deletion distinguishes a satisfied delete from reuse of the same key and value", async (t) =>
  withBranch(t, async (ctx) => {
    const { a, b, db, invoke, base } = ctx;
    await ctx.edit("1");
    const { requestId: pullRequestId } = await upload(
      ctx,
      "create_pull_request",
      { body: "Delete", draft: false },
    );
    const target = {
      pullRequestId,
      rdb: base.rdb,
      schema: "public",
      table: "people",
      includeConflicts: true,
    };
    const diff = () => invoke(b, "dataDiff.get", target);
    await db.$client`update public.people set name='Changed' where id=1`;
    const [value] = (await diff()).conflicts;
    assert.equal(value.kind, "delete_update");
    assert.equal(value.columns[0].pullRequest, null);
    await db.$client`delete from public.people where id=1`;
    assert.deepEqual((await diff()).conflicts, []);
    await db.$client`insert into public.people(id,name) values(1,'Existing')`;
    const [replacement] = (await diff()).conflicts;
    assert.deepEqual(replacement.choices, ["keep_original"]);
    assert.equal(replacement.kind, "identity_unverified");
    assert.deepEqual(replacement.columns, []);
    const args = {
      pullRequestId,
      expectedDataVersion: 1,
      changeId: replacement.changeId,
      stamp: replacement.stamp,
    };
    await assert.rejects(
      invoke(a, "pullRequest.resolveDataConflict", {
        ...args,
        choice: "keep_pull_request",
      }),
      { code: "invalid_input" },
    );
    const removed = await invoke(b, "pullRequest.resolveDataConflict", {
      ...args,
      choice: "keep_original",
    });
    assert.equal(removed.dataVersion, 2);
    assert.deepEqual((await diff()).changes, []);
    assert.deepEqual(await original(ctx), [["1", "Existing"]]);
  }));

test("data PR conflict choices honor scratch constraints after rebasing and never overwrite an occupied key", async (t) =>
  withBranch(t, async (ctx) => {
    const { a, b, db, base, invoke } = ctx;
    await ctx.edit("1", { id: "3" });
    const { requestId: pullRequestId } = await upload(
      ctx,
      "create_pull_request",
      { body: "Move", draft: false },
    );
    const target = {
      pullRequestId,
      rdb: base.rdb,
      schema: "public",
      table: "people",
      includeConflicts: true,
    };
    const diff = () => invoke(b, "dataDiff.get", target);
    await db.$client`insert into public.people(id,name) values(3,'Other')`;
    const [collision] = (await diff()).conflicts;
    assert.equal(collision.kind, "key_occupied");
    const { includeConflicts, ...legacyTarget } = target;
    assert.deepEqual(
      Object.keys(await invoke(b, "dataDiff.get", legacyTarget)).sort(),
      ["changes", "dataVersion", "nextCursor"],
    );
    const legacyCheck = await invoke(b, "pullRequest.checkData", {
      pullRequestId,
    });
    assert.deepEqual(legacyCheck.mergeBlock, { code: "conflicts" });
    assert.equal(legacyCheck.reviewState, undefined);
    assert.deepEqual(collision.choices, ["keep_original"]);
    await invoke(a, "pullRequest.resolveDataConflict", {
      pullRequestId,
      expectedDataVersion: 1,
      changeId: collision.changeId,
      stamp: collision.stamp,
      choice: "keep_original",
    });
    await ctx.edit("1", { name: "Unique" });
    await upload(ctx, "add_to_pull_request", {
      pullRequestId,
      expectedDataVersion: 2,
    });
    await db.$client`update public.people set name=case when id=3 then 'Unique' else 'New' end`;
    const [constraint] = (await diff()).conflicts;
    assert.equal(constraint.kind, "constraint");
    assert.deepEqual(constraint.choices, []);
    assert.deepEqual(await original(ctx), [
      ["1", "New"],
      ["3", "Unique"],
    ]);
  }));

test("one diff copies a table once for independent conflict choices at their replay positions", async (t) =>
  withBranch(t, async (ctx) => {
    const { db, a, b, base, overlay, invoke } = ctx;
    await db.$client`insert into public.people(id,name) values(2,'Second'),(3,'Third'),(4,'Fourth')`;
    await ctx.edit("1", { name: "Released" });
    await ctx.edit("2", { name: "Existing" });
    await ctx.edit("3", { name: "External two" });
    await ctx.edit("4", { name: "Proposed four" });
    const { requestId: pullRequestId } = await upload(
      ctx,
      "create_pull_request",
      { body: "Independent choices", draft: false },
    );
    await db.$client`update public.people set name=case id when 2 then 'External two' when 3 then 'External three' else 'External four' end where id in (2,3,4)`;
    let copies = 0;
    const preview = overlay.preview.bind(overlay);
    const leases = t.mock.method(overlay, "preview", (work) =>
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
    const diff = await invoke(b, "dataDiff.get", {
      pullRequestId,
      rdb: base.rdb,
      schema: "public",
      table: "people",
      includeConflicts: true,
    });
    const byId = new Map(diff.conflicts.map((c) => [c.changeId, c]));
    const byRow = new Map(
      diff.changes.map((c) => [c.rowKey.oldValues[0].text, byId.get(c.id)]),
    );
    assert.equal(byRow.get("1"), undefined);
    assert.deepEqual(byRow.get("2").choices, [
      "keep_original",
      "keep_pull_request",
    ]);
    assert.equal(byRow.get("3").kind, "constraint");
    assert.deepEqual(byRow.get("3").choices, []);
    assert.deepEqual(byRow.get("4").choices, [
      "keep_original",
      "keep_pull_request",
    ]);
    t.diagnostic(
      `one Diff, three value candidates: overlay leases=${leases.mock.callCount()}, full-table copy batches=${copies}`,
    );
    assert.deepEqual([leases.mock.callCount(), copies], [1, 1]);
    assert.deepEqual(await original(ctx), [
      ["1", "Existing"],
      ["2", "External two"],
      ["3", "External three"],
      ["4", "External four"],
    ]);
  }));

test("an INSERT conflict becomes a witnessed update only after the selected live row is reconfirmed", async (t) =>
  withBranch(t, async (ctx) => {
    const { a, b, db, base, scope, invoke, command } = ctx;
    const { branch, ...target } = base;
    const change = await invoke(a, "row.insert", {
      ...base,
      values: { id: "2", name: "Proposed" },
      local_changes: [],
    });
    await command("local.data.record", {
      ...scope,
      baseHash: (await ctx.snapshot()).hash,
      requestId: postId(),
      changes: change.changes,
    });
    const { requestId: pullRequestId } = await upload(
      ctx,
      "create_pull_request",
      { body: "Choose original row", draft: false },
    );
    await approve(ctx, pullRequestId, 1);
    await db.$client`insert into public.people(id,name) values(2,'Current'),(3,'Proposed')`;
    const diff = () =>
      invoke(b, "dataDiff.get", {
        ...target,
        pullRequestId,
        includeConflicts: true,
      });
    const [collision] = (await diff()).conflicts;
    const info = {
      pullRequestId,
      expectedDataVersion: 1,
      changeId: collision.changeId,
      stamp: collision.stamp,
    };
    const key = (id) => ({
      kind: "primary",
      columns: [{ name: "id", type: "int8" }],
      oldValues: [{ type: "int8", text: id }],
    });
    const select = (who, id) =>
      invoke(who, "pullRequest.prepareInsertConflictTarget", {
        ...info,
        selectedKey: key(id),
      });
    const confirm = (who, insertTarget) =>
      invoke(who, "pullRequest.resolveDataConflict", {
        ...info,
        choice: "keep_pull_request",
        insertTarget,
      });
    assert.deepEqual(collision.choices, ["keep_original"]);
    await assert.rejects(select(a, "1"), { code: "conflict" });
    for (const id of ["2", "3"]) {
      const { insertTarget, canKeepPullRequest } = await select(a, id);
      assert.equal(insertTarget.before.id.text, id);
      assert.equal(canKeepPullRequest, false);
      await assert.rejects(confirm(a, insertTarget), { code: "conflict" });
    }
    assert.equal((await diff()).dataVersion, 1);
    assert.deepEqual(await original(ctx), [
      ["1", "Existing"],
      ["2", "Current"],
      ["3", "Proposed"],
    ]);
    await assert.rejects(confirm(a, undefined), { code: "invalid_input" });
    const previous = (await select(a, "2")).insertTarget;
    await db.$client`update public.people set name=case id when 2 then 'Revised' else 'Released' end where id in (2,3)`;
    await assert.rejects(confirm(a, previous), { code: "conflict" });
    assert.equal((await diff()).dataVersion, 1);
    await db.$client`update public.people set name='Proposed' where id=3`;
    // The UNIQUE-selected row (3) can take the proposed PK only after row 2 releases it.
    await db.$client`update public.people set id=8 where id=2`;
    const selected = await select(a, "3");
    assert.equal(selected.canKeepPullRequest, true);
    await assert.rejects(confirm(b, selected.insertTarget), {
      code: "pull_request_changed",
    });
    await db.$client`delete from public.people where id=3`;
    await db.$client`insert into public.people(id,name) values(3,'Proposed')`;
    await assert.rejects(confirm(a, selected.insertTarget), {
      code: "conflict",
    });
    const fresh = await select(b, "3");
    assert.notEqual(
      fresh.insertTarget.originalRowId,
      selected.insertTarget.originalRowId,
    );
    const [membership] = await db
      .delete(projectMembers)
      .where(eq(projectMembers.userId, b.id))
      .returning();
    await assert.rejects(select(b, "3"), { code: "forbidden" });
    await assert.rejects(confirm(b, fresh.insertTarget), { code: "forbidden" });
    await db.insert(projectMembers).values(membership);
    await invoke(b, "rdb.leave", { rdbId: base.rdb });
    await assert.rejects(confirm(b, fresh.insertTarget), { code: "forbidden" });
    await db.$client`insert into work_system_internal.builtin_rdb_members(member_id) values(${b.id})`;
    const results = await Promise.allSettled([
      confirm(b, fresh.insertTarget),
      confirm(b, fresh.insertTarget),
    ]);
    assert.deepEqual(
      results
        .filter((r) => r.status === "fulfilled")
        .map((r) => r.value.dataVersion),
      [2],
    );
    assert.deepEqual(
      results.filter((r) => r.status === "rejected").map((r) => r.reason.code),
      ["pull_request_changed"],
    );
    const policy = await invoke(b, "pullRequest.getDataChanges", {
      pullRequestId,
      includeReviewState: true,
    });
    assert.equal(policy.reviewState.approval, "stale");
    assert.deepEqual(policy.mergeBlock, { code: "stale_approval" });
    const [update] = (await diff()).changes;
    assert.equal(update.op, "update");
    assert.equal(update.originalRowId, fresh.insertTarget.originalRowId);
    assert.deepEqual(update.before, fresh.insertTarget.before);
    assert.deepEqual(update.after, { id: { type: "int8", text: "2" } });
    assert.deepEqual(await original(ctx), [
      ["1", "Existing"],
      ["3", "Proposed"],
      ["8", "Revised"],
    ]);
    const merge = () =>
      invoke(b, "pullRequest.merge", { pullRequestId, expectedDataVersion: 2 });
    await assert.rejects(merge(), { code: "not_mergeable" });
    await approve(ctx, pullRequestId, 2);
    await merge();
    assert.deepEqual(await original(ctx), [
      ["1", "Existing"],
      ["2", "Proposed"],
      ["8", "Revised"],
    ]);
  }));

test("a remaining generated identity constraint keeps an INSERT target unconfirmed", async (t) =>
  withBranch(t, async (ctx) => {
    const { a, b, db, base, scope, invoke, command } = ctx;
    await db.$client`alter table public.people alter column id set generated always`;
    const preview = await invoke(a, "row.insert", {
      ...base,
      values: { name: "Proposed" },
      local_changes: [],
    });
    await command("local.data.record", {
      ...scope,
      baseHash: (await ctx.snapshot()).hash,
      requestId: postId(),
      changes: preview.changes,
    });
    const { requestId: pullRequestId } = await upload(
      ctx,
      "create_pull_request",
      { body: "Identity", draft: false },
    );
    await db.$client`insert into public.people(id,name) overriding system value values(3,'Proposed')`;
    const { conflicts, dataVersion } = await invoke(b, "dataDiff.get", {
      pullRequestId,
      rdb: base.rdb,
      schema: base.schema,
      table: base.table,
      includeConflicts: true,
    });
    const [conflict] = conflicts;
    const input = {
      pullRequestId,
      changeId: conflict.changeId,
      expectedDataVersion: dataVersion,
      stamp: conflict.stamp,
    };
    const selected = await invoke(
      b,
      "pullRequest.prepareInsertConflictTarget",
      {
        ...input,
        selectedKey: {
          kind: "primary",
          columns: [{ name: "id", type: "int8" }],
          oldValues: [{ type: "int8", text: "3" }],
        },
      },
    );
    assert.equal(selected.canKeepPullRequest, false);
    await assert.rejects(
      invoke(b, "pullRequest.resolveDataConflict", {
        ...input,
        choice: "keep_pull_request",
        insertTarget: selected.insertTarget,
      }),
      { code: "conflict" },
    );
    assert.deepEqual(await original(ctx), [
      ["1", "Existing"],
      ["3", "Proposed"],
    ]);
  }));

test("an identical generated identity row stays witnessed through approval and merge", async (t) =>
  withBranch(t, async (ctx) => {
    const { a, b, db, base, scope, invoke, command } = ctx;
    await db.$client`alter table public.people alter column id set generated always`;
    const preview = await invoke(a, "row.insert", {
      ...base,
      values: { name: "Proposed" },
      local_changes: [],
    });
    await command("local.data.record", {
      ...scope,
      baseHash: (await ctx.snapshot()).hash,
      requestId: postId(),
      changes: preview.changes,
    });
    const { requestId: pullRequestId } = await upload(
      ctx,
      "create_pull_request",
      { body: "Identical row", draft: false },
    );
    await approve(ctx, pullRequestId, 1);
    await db.$client`insert into public.people(name) values ('Proposed')`;
    const diff = () =>
      invoke(b, "dataDiff.get", {
        pullRequestId,
        rdb: base.rdb,
        schema: base.schema,
        table: base.table,
        includeConflicts: true,
      });
    const {
      conflicts: [collision],
      dataVersion,
    } = await diff();
    const input = {
      pullRequestId,
      expectedDataVersion: dataVersion,
      changeId: collision.changeId,
      stamp: collision.stamp,
    };
    const selectedKey = {
      kind: "primary",
      columns: [{ name: "id", type: "int8" }],
      oldValues: [{ type: "int8", text: "2" }],
    };
    const prepare = () =>
      invoke(a, "pullRequest.prepareInsertConflictTarget", {
        ...input,
        selectedKey,
      });
    const resolve = (insertTarget) =>
      invoke(a, "pullRequest.resolveDataConflict", {
        ...input,
        choice: "keep_pull_request",
        insertTarget,
      });
    const selected = await prepare();
    assert.equal(selected.canKeepPullRequest, true);
    await db.$client`delete from public.people where id=2`;
    await db.$client`insert into public.people(id,name) overriding system value values(2,'Proposed')`;
    await assert.rejects(resolve(selected.insertTarget), { code: "conflict" });
    const fresh = await prepare();
    assert.notEqual(
      fresh.insertTarget.originalRowId,
      selected.insertTarget.originalRowId,
    );
    assert.equal((await resolve(fresh.insertTarget)).dataVersion, 2);
    const [update] = (await diff()).changes;
    assert.equal(update.op, "update");
    assert.equal(update.originalRowId, fresh.insertTarget.originalRowId);
    assert.deepEqual(update.before, fresh.insertTarget.before);
    const merge = () =>
      invoke(b, "pullRequest.merge", { pullRequestId, expectedDataVersion: 2 });
    await assert.rejects(merge(), { code: "not_mergeable" });
    await approve(ctx, pullRequestId, 2);
    await db.$client`update public.people set name='Intervening' where id=2`;
    await assert.rejects(merge(), { code: "not_mergeable" });
    await db.$client`update public.people set name='Proposed' where id=2`;
    const tuple = async () =>
      (
        await db.$client`select ctid::text as tid, xmin::text as xmin from public.people where id=2`
      )[0];
    const beforeMerge = await tuple();
    await merge();
    assert.deepEqual(await tuple(), beforeMerge);
    assert.deepEqual(await original(ctx), [
      ["1", "Existing"],
      ["2", "Proposed"],
    ]);
  }));

test("DA-06 signed device rows require the same Issue and keep their final recorder through PR review and History", async (t) =>
  withBranch(t, async (ctx) => {
    const { a, b, base, scope, invoke, command, snapshot, transport } = ctx;
    const { branch, ...table } = base;
    const pullRequestId = postId(),
      agentId = "recording-agent",
      runId = randomUUID(),
      answerId = postId(),
      deviceKey = randomBytes(32).toString("hex");
    const {
      thread: { channelId },
    } = await invoke(a, "thread.get", { threadId: branch });
    const other = await invoke(a, "projects.issue.create", {
      channelId,
      body: "Other issue",
      title: "Other issue",
    });
    await invoke(a, "agentRun.bind", {
      runId,
      answerId,
      threadId: branch,
      deviceKey,
      agentName: "Data",
      deviceName: "QA",
      harness: "codex",
      startedAt: new Date().toISOString(),
    });
    const { token } = await invoke(a, "auth.delegate", {
      agentId,
      deviceKey,
      run: { id: runId, answerId, threadId: branch, tools: [] },
    });
    async function sign(change, issueId) {
      const response = await fetch(
        transport.origin + "/api/commands/data.attestRecordedChange",
        {
          method: "POST",
          headers: {
            authorization: "Bearer " + token,
            "content-type": "application/json",
          },
          body: JSON.stringify({ change, branch: issueId }),
        },
      );
      const result = await response.json();
      assert.equal(response.status, 200, JSON.stringify(result.error));
      return result.proof;
    }
    async function deviceInsert(id, name) {
      const current = await snapshot();
      const preview = await invoke(a, "row.insert", {
        ...base,
        local_changes: [],
        values: { id, name },
      });
      await command("local.data.record", {
        ...scope,
        baseHash: current.hash,
        requestId: postId(),
        changes: preview.changes,
      });
      const view = await snapshot();
      const change = view.changes.find((c) => c.after.id.text === id);
      return { ...change, recordedAgent: agentId };
    }
    const first = await deviceInsert("2", "Agent first");
    const firstProof = await sign(first, branch),
      wrongIssue = await sign(first, other.threadId);
    const create = (who, change, proof) =>
      invoke(who, "pullRequest.createData", {
        parentThreadId: branch,
        id: pullRequestId,
        visibility: "public",
        body: "Recorded on device",
        pull_request: {
          draft: false,
          data_changes: [change],
          ...(proof && { recordingProofs: { [change.id]: proof } }),
        },
      });
    for (const [who, c, proof] of [
      [a, first, wrongIssue],
      [a, first, undefined],
      [a, { ...first, version: first.version + 1 }, firstProof],
      [b, { ...first, recordedBy: b.id }, firstProof],
      [a, { ...first, recordedAgent: null }, firstProof],
    ]) {
      await assert.rejects(create(who, c, proof), { code: "forbidden" });
    }
    const initial = await create(a, first, firstProof);
    assert.deepEqual(initial.dataUpload, {
      requestId: pullRequestId,
      dataVersion: 1,
      accepted: [{ id: first.id, version: first.version }],
    });
    await approve(ctx, pullRequestId, 1);
    const second = await deviceInsert("3", "Agent second"),
      secondProof = await sign(second, branch);
    // The member edits the first published insertion; that folded change must
    // carry the member's final attribution even though its first ID survives.
    const key = {
      kind: "primary",
      columns: first.rowKey.columns,
      oldValues: first.rowKey.newValues,
    };
    const select = {
      ...base,
      local_changes: [],
      relationOid: first.relationOid,
      row_key: key,
    };
    const witness = await invoke(a, "row.beginEdit", select);
    const {
      changes: [edited],
    } = await invoke(a, "row.update", {
      ...select,
      ...witness,
      values: { name: "Member final" },
    });
    const human = {
      ...first,
      id: postId(),
      version: 1,
      op: "update",
      seq: second.seq + 1,
      recordedAt: new Date().toISOString(),
      recordedAgent: null,
      insertChangeId: edited.insertChangeId,
      rowKey: edited.rowKey,
      before: edited.before,
      after: edited.after,
    };
    const added = {
      pullRequestId,
      issueId: branch,
      requestId: postId(),
      expectedDataVersion: 1,
      dataChanges: [second, human],
      recordingProofs: { [second.id]: secondProof },
    };
    const add = (input) => invoke(a, "pullRequest.addDataChanges", input);
    for (const changed of [
      {
        ...added,
        recordingProofs: { [second.id]: await sign(second, other.threadId) },
      },
      {
        ...added,
        dataChanges: [{ ...second, version: second.version + 1 }, human],
      },
      {
        ...added,
        recordingProofs: { ...added.recordingProofs, [first.id]: firstProof },
      },
    ])
      await assert.rejects(add(changed), { code: "forbidden" });
    const receipt = await add(added);
    assert.equal(receipt.dataVersion, 2);
    assert.deepEqual(await add(added), receipt);
    await assert.rejects(add({ ...added, recordingProofs: {} }), {
      code: "forbidden",
    });
    assert.deepEqual(
      (await create(a, first, firstProof)).dataUpload,
      initial.dataUpload,
    );
    const diff = await invoke(b, "dataDiff.get", { ...table, pullRequestId });
    const authors = (changes) =>
      changes
        .map((c) => [
          c.id,
          c.after.name.text,
          c.recordedBy,
          c.recordedAgent,
          c.recordedAt,
        ])
        .sort((l, r) => l[0].localeCompare(r[0]));
    const expected = authors([{ ...human, id: first.id }, second]);
    assert.deepEqual(authors(diff.changes), expected);
    const summary = await invoke(b, "pullRequest.getDataChanges", {
      pullRequestId,
      includeReviewState: true,
    });
    assert.equal(summary.reviewState.approval, "stale");
    const merge = () =>
      invoke(b, "pullRequest.merge", { pullRequestId, expectedDataVersion: 2 });
    await assert.rejects(merge(), { code: "not_mergeable" });
    assert.deepEqual(await original(ctx), [["1", "Existing"]]);
    await approve(ctx, pullRequestId, 2);
    const merged = await merge();
    assert.deepEqual(await merge(), merged);
    const history = await invoke(b, "dataHistory.get", {
      rdb: base.rdb,
      id: merged.applyId,
    });
    assert.equal(history.actor.id, b.id);
    assert.deepEqual(authors(history.changes), expected);
    assert(!JSON.stringify([history, diff]).includes(secondProof));
    assert.deepEqual(await original(ctx), [
      ["1", "Existing"],
      ["2", "Member final"],
      ["3", "Agent second"],
    ]);
  }));

test("DR-05 update activity groups selected tables once and DR-21 masks each page for the current reader", async (t) =>
  withBranch(t, async (ctx) => {
    const { a, b, db, invoke, base, command, scope, snapshot } = ctx;
    await ctx.edit("1", { name: "First version" });
    const { requestId: pullRequestId } = await upload(
      ctx,
      "create_pull_request",
      { body: "Review these changes", draft: false },
    );
    const get = (who, extra = {}) =>
      invoke(who, "pullRequest.getDataChanges", { pullRequestId, ...extra });
    const activity = async (who, page = {}) =>
      (await get(who, { updateActivity: page })).updateActivity;
    const thread = (who) =>
      invoke(who, "thread.get", { threadId: pullRequestId });
    assert.deepEqual(await activity(a), { entries: [], nextCursor: null });
    for (const [table, values] of [
      ["people", { name: "New row" }],
      ["compound_pk", { ordinal: "8", code: "Q" }],
      ["people", { name: "Another row" }],
    ]) {
      const s = await snapshot();
      const { changes } = await invoke(a, "row.insert", {
        ...base,
        table,
        local_changes: s.changes,
        values,
      });
      await command("local.data.record", {
        ...scope,
        baseHash: s.hash,
        requestId: postId(),
        changes,
      });
    }
    const request = {
      pullRequestId,
      expectedDataVersion: 1,
      requestId: postId(),
      dataChanges: (await snapshot()).changes,
    };
    assert.equal(request.dataChanges.length, 3);
    const add = () => invoke(a, "pullRequest.addDataChanges", request);
    const first = await add();
    assert.equal(first.dataVersion, 2);
    const beforeRetry = await activity(b);
    assert.deepEqual(await add(), first);
    assert.deepEqual(await activity(b), beforeRetry);
    assert.deepEqual(await activity(a), beforeRetry);
    assert.deepEqual(
      beforeRetry.entries.map((e) => e.message),
      ["Updated data in public.people", "Updated data in public.compound_pk"],
    );
    for (const [i, e] of beforeRetry.entries.entries()) {
      assert.equal(e.dataVersion, 2);
      assert.equal(e.targetIndex, i);
      assert.equal(e.actorId, a.id);
      assert(Number.isFinite(Date.parse(e.createdAt)));
    }
    const page = await activity(b, { limit: 1 });
    assert.deepEqual(page.entries, [beforeRetry.entries[0]]);
    assert.deepEqual(await activity(b, { cursor: page.nextCursor, limit: 1 }), {
      entries: [beforeRetry.entries[1]],
      nextCursor: null,
    });
    assert(!Object.hasOwn(await get(b), "updateActivity"));
    const [stored] =
      await db.$client`select targets from work_system_internal.data_pull_upload where request_id=${request.requestId}`;
    assert.deepEqual(
      stored.targets.map((t) => t.rdbId),
      [base.rdb, base.rdb],
    );
    await db.$client`insert into work_system_internal.builtin_rdb_settings(workspace_id,private) values(${base.rdb},true) on conflict (workspace_id) do update set private=true`;
    await db.$client`delete from work_system_internal.builtin_rdb_members where member_id=${b.id}`;
    const masked = await get(b, {
      updateActivity: {},
      resolutionActivity: {},
      includeReviewState: true,
    });
    assert.deepEqual(masked.databases, [{ access: "restricted" }]);
    assert.deepEqual(
      masked.updateActivity.entries,
      beforeRetry.entries.map((e) => ({
        ...e,
        message: "Updated data in a database you can't access",
      })),
    );
    assert.deepEqual(masked.resolutionActivity.entries, []);
    assert.equal(
      (await activity(b, { cursor: page.nextCursor })).entries[0].message,
      masked.updateActivity.entries[1].message,
    );
    const post = await thread(b);
    assert.equal(post.thread.id, pullRequestId);
    assert.doesNotMatch(
      JSON.stringify([post, masked]),
      /public\.people|compound_pk|New row|Another row/,
    );
    assert.deepEqual(await activity(a), beforeRetry);
    // Prior versions stored only the qualified name in the built-in RDB.
    await db.$client`update work_system_internal.data_pull_upload set targets='["public.people","public.compound_pk"]'::jsonb where request_id=${request.requestId}`;
    assert.deepEqual(await activity(a), beforeRetry);
    assert.deepEqual(await activity(b), masked.updateActivity);
  }));

test("DE-06 public data PRs review and merge mixed table create + row changes with History, events, retry and access boundaries", async (t) =>
  withBranch(t, async (ctx) => {
    const { a, b, base, db, invoke, transport } = ctx;
    const table = "proposed_customers";
    const {
      changes: [calculated],
    } = await invoke(a, "table.create", {
      rdb: base.rdb,
      branch: base.branch,
      schema: "public",
      table,
      description: "New customer table",
      columns: [
        {
          name: "id",
          type: "bigint",
          primaryKey: true,
          defaultValue: "generated by default as identity",
        },
        { name: "joined", type: "timestamptz", defaultValue: "now()" },
        {
          name: "owner_id",
          type: "text",
          nullable: true,
          references: {
            schema: "work_system",
            table: "members",
            column: "id",
            onDelete: "SET NULL",
          },
        },
      ],
      local_changes: [],
    });
    const { branch, ...proposal } = calculated;
    assert.equal(branch, base.branch);
    const saved = {
      ...proposal,
      id: postId(),
      targetId: postId(),
      seq: 1,
      version: 1,
      recordedBy: a.id,
      recordedAgent: null,
      recordedAt: new Date().toISOString(),
    };
    const create = (id, change) =>
      invoke(a, "pullRequest.createData", {
        id,
        parentThreadId: branch,
        visibility: "public",
        body: "Proposed schema",
        pull_request: { draft: false, data_changes: [change] },
      });
    const id = postId();
    for (const patch of [
      { before: {} },
      { name: "mismatched" },
      { schemaName: "work_system" },
      { after: { name: table, columns: [] } },
    ])
      await assert.rejects(create(id, { ...saved, ...patch }), {
        code: "invalid_input",
      });
    const first = await create(id, saved);
    assert.deepEqual((await create(id, saved)).dataUpload, first.dataUpload);
    const read = (who, pullRequestId) =>
      invoke(who, "pullRequest.getDataChanges", {
        pullRequestId,
        includeReviewState: true,
        includeConflicts: true,
      });
    const diff = (who, pullRequestId, extra = {}) =>
      invoke(who, "dataDiff.get", {
        pullRequestId,
        rdb: base.rdb,
        schema: "public",
        table,
        ...extra,
      });
    const getTarget = async (pullId) => {
      const s = await read(b, pullId);
      const target = s.databases[0].targets.find((t) => t.name === table);
      assert.equal(target.structureChanged, true);
      assert.deepEqual(target.rowCounts, { added: 0, modified: 0, deleted: 0 });
      assert.equal(target.changeCount, 1);
      return s;
    };
    assert.equal((await getTarget(id)).dataVersion, 1);
    const detailed = await diff(b, id, {
      includeTableCreates: true,
      includeConflicts: true,
    });
    assert.deepEqual(detailed.changes, [saved]);
    assert.equal(
      detailed.changes[0].after.columns[1].type,
      "timestamp with time zone",
    );
    assert.deepEqual((await diff(b, id)).changes, []);
    await approve(ctx, id, 1);
    const reviewed = await read(b, id);
    assert.equal(reviewed.reviewState.approval, "current");
    assert.equal(reviewed.reviewState.mergeAllowed, true);
    assert.equal(reviewed.reviewState.mergeBlockReason, null);
    assert.equal(reviewed.mergeBlock, null);
    // Closing without merging must leave the original DB and History untouched.
    await invoke(a, "projects.pull.change", { pullId: id, action: "close" });
    const unchanged = async () => {
      const [row] =
        await db.$client`select to_regclass('public.proposed_customers') as original,(select count(*)::int from work_system_internal.data_pull_history) as history`;
      assert.deepEqual({ ...row }, { original: null, history: 0 });
    };
    await unchanged();

    // Mixed PR: existing row update (v1) + new table create added (v2).
    await ctx.edit("1", { name: "Mixed row" });
    const { requestId: second } = await upload(ctx, "create_pull_request", {
      draft: false,
      body: "Add a table and update a row",
    });
    await approve(ctx, second, 1);
    const add = {
      pullRequestId: second,
      requestId: postId(),
      expectedDataVersion: 1,
      dataChanges: [saved],
    };
    const send = () => invoke(a, "pullRequest.addDataChanges", add);
    assert.equal((await send()).dataVersion, 2);
    assert.equal((await send()).dataVersion, 2);
    const added = await getTarget(second);
    assert.equal(added.reviewState.approval, "stale");
    assert.equal(added.reviewState.mergeAllowed, false);
    assert.equal(added.reviewState.mergeBlockReason, "stale_approval");
    assert.equal(
      (await diff(b, second, { includeTableCreates: true })).changes[0]
        .targetId,
      saved.targetId,
    );
    assert.deepEqual((await diff(b, second)).changes, []);
    assert.deepEqual(
      (
        await invoke(b, "pullRequest.getDataChanges", {
          pullRequestId: second,
          updateActivity: {},
        })
      ).updateActivity.entries.map((e) => e.message),
      ["Updated data in public." + table],
    );
    // Stale version or unapproved v2 cannot merge.
    await assert.rejects(
      invoke(b, "pullRequest.merge", {
        pullRequestId: second,
        expectedDataVersion: 1,
      }),
      { code: "pull_request_changed", status: 409 },
    );
    await assert.rejects(
      invoke(b, "pullRequest.merge", {
        pullRequestId: second,
        expectedDataVersion: 2,
      }),
      { code: "not_mergeable", status: 409 },
    );
    await unchanged();
    assert.deepEqual(await original(ctx), [["1", "Existing"]]);

    // Re-approve latest version (v2), then verify current RDB membership checks.
    await approve(ctx, second, 2);
    assert.equal((await read(b, second)).reviewState.mergeAllowed, true);
    await invoke(b, "rdb.leave", { rdbId: base.rdb });
    await assert.rejects(
      invoke(b, "pullRequest.merge", {
        pullRequestId: second,
        expectedDataVersion: 2,
      }),
      { code: "forbidden", status: 403 },
    );
    // Approver B is no longer an RDB member, so A cannot merge either.
    await assert.rejects(
      invoke(a, "pullRequest.merge", {
        pullRequestId: second,
        expectedDataVersion: 2,
      }),
      { code: "not_mergeable", status: 409 },
    );
    await unchanged();
    await invoke(b, "rdb.join", { rdbId: base.rdb });

    // Capture baseline structure list and event sequence before merge.
    const beforeTables = (
      await invoke(b, "table.list", { rdb: base.rdb, schema: "public" })
    ).tables.map((row) => row.name);
    assert.ok(!beforeTables.includes(table));
    const [{ seq: beforeSeq }] =
      await db.$client`select coalesce(max(sequence), 0)::int as seq from work_system_internal.ws_event where workspace_id=${base.rdb}`;

    // Lost reply on first merge, followed by concurrent retry: one apply, one History, same receipt.
    transport.loseNextPostReply();
    await assert.rejects(
      invoke(b, "pullRequest.merge", {
        pullRequestId: second,
        expectedDataVersion: 2,
      }),
      { code: "unavailable", status: 503 },
    );
    const [retryB, retryA] = await Promise.all([
      invoke(b, "pullRequest.merge", {
        pullRequestId: second,
        expectedDataVersion: 2,
      }),
      invoke(a, "pullRequest.merge", {
        pullRequestId: second,
        expectedDataVersion: 2,
      }),
    ]);
    assert.equal(retryB.state, "merged");
    assert.equal(retryB.dataVersion, 2);
    assert.deepEqual(retryA, retryB);

    // Original row updated AND new table created with immediate catalog refresh and FK description.
    assert.deepEqual(await original(ctx), [["1", "Mixed row"]]);
    const afterTables = (
      await invoke(b, "table.list", { rdb: base.rdb, schema: "public" })
    ).tables;
    const createdMeta = afterTables.find((row) => row.name === table);
    assert.ok(createdMeta);
    assert.equal(createdMeta.description, "New customer table");
    const described = await invoke(b, "table.describe", {
      rdb: base.rdb,
      schema: "public",
      table,
    });
    assert.deepEqual(
      described.columns.map((c) => c.name),
      ["id", "joined", "owner_id"],
    );
    const fks = described.constraints.filter((c) => c.kind === "foreign key");
    assert.equal(fks.length, 1);
    assert.equal(fks[0].references.schema, "work_system");
    assert.equal(fks[0].references.table, "members");
    assert.deepEqual(fks[0].references.columns, ["id"]);
    assert.equal(fks[0].references.on_delete, "SET NULL");
    const queried = await invoke(b, "data.query", {
      rdb: base.rdb,
      query_id: postId(),
      sql: `select id, joined, owner_id from public.${table}`,
    });
    assert.deepEqual(queried.rows, []);

    // Exactly one History entry containing both changes in approved seq order.
    const [historyCount] =
      await db.$client`select count(*)::int as n from work_system_internal.data_pull_history`;
    assert.equal(historyCount.n, 1);
    const fullHistory = await invoke(b, "dataHistory.get", {
      rdb: base.rdb,
      id: retryB.applyId,
    });
    assert.equal(fullHistory.source, "pull_request");
    assert.equal(fullHistory.pullRequest.id, second);
    assert.equal(fullHistory.actor.id, b.id);
    assert.deepEqual(
      fullHistory.changes.map((c) => [c.op, c.tableName]),
      [
        ["update", "people"],
        ["structure", table],
      ],
    );
    const tableHistory = await invoke(b, "dataHistory.list", {
      rdb: base.rdb,
      schema: "public",
      table,
    });
    assert.equal(tableHistory.items.length, 1);
    assert.equal(tableHistory.items[0].changes.length, 1);
    assert.equal(tableHistory.items[0].changes[0].op, "structure");
    const peopleHistory = await invoke(b, "dataHistory.list", {
      rdb: base.rdb,
      schema: "public",
      table: "people",
    });
    assert.equal(peopleHistory.items.length, 1);
    assert.equal(peopleHistory.items[0].changes.length, 1);
    assert.equal(peopleHistory.items[0].changes[0].op, "update");

    // Events emitted once for the committed merge, none duplicated by retries.
    const emitted = (
      await db.$client`select type from work_system_internal.ws_event where workspace_id=${base.rdb} and sequence > ${beforeSeq} order by sequence`
    ).map((row) => row.type);
    assert.equal(
      emitted.filter((type) => type === "rdb.schemaChanged").length,
      1,
    );
    assert.equal(emitted.filter((type) => type === "data.changed").length, 1);
    assert.equal(
      emitted.filter((type) => type === "projects.pull.updated").length,
      1,
    );
    assert.equal(
      emitted.filter((type) => type === "projects.issue.updated").length,
      1,
    );

    const [issueRow] =
      await db.$client`select status from work_system_internal.project_issues where thread_id=${base.branch}`;
    assert.equal(issueRow.status, "completed");
    const mergedSummary = await read(b, second);
    assert.equal(mergedSummary.reviewState.state, "merged");
    assert.equal(mergedSummary.databases[0].state, "applied");
    assert.equal(mergedSummary.databases[0].applyId, retryB.applyId);
    assert.deepEqual((await diff(b, second)).changes, []);
    assert.equal(
      (await diff(b, second, { includeTableCreates: true })).changes.length,
      1,
    );

    // Private RDB viewer boundary preserved after merge (DR-20/21).
    await db.$client`insert into work_system_internal.builtin_rdb_settings(workspace_id,private) values(${base.rdb},true) on conflict(workspace_id) do update set private=true`;
    await db.$client`delete from work_system_internal.builtin_rdb_members where member_id=${b.id}`;
    assert.deepEqual((await read(b, second)).databases, [
      { access: "restricted" },
    ]);
    await assert.rejects(diff(b, second, { includeTableCreates: true }), {
      code: "not_found",
      status: 404,
    });
    await assert.rejects(
      invoke(b, "dataHistory.get", { rdb: base.rdb, id: retryB.applyId }),
      { code: "not_found", status: 404 },
    );
    await assert.rejects(
      invoke(b, "pullRequest.merge", {
        pullRequestId: second,
        expectedDataVersion: 2,
      }),
      { code: "not_found", status: 404 },
    );
  }));

test("DE-06 dependent new tables apply atomically in order, roll back completely on conflicts or missing roles, and handle concurrent merges", async (t) =>
  withBranch(t, async (ctx) => {
    const { a, b, base, db, invoke } = ctx;
    const makeTableChange = async (spec, local_changes, seq) => {
      const {
        changes: [calculated],
      } = await invoke(a, "table.create", {
        rdb: base.rdb,
        branch: base.branch,
        schema: "public",
        ...spec,
        local_changes,
      });
      const { branch: _, ...proposal } = calculated;
      return {
        ...proposal,
        id: postId(),
        targetId: postId(),
        seq,
        version: 1,
        recordedBy: a.id,
        recordedAgent: null,
        recordedAt: new Date().toISOString(),
      };
    };

    const parent = await makeTableChange(
      {
        table: "dep_parent",
        description: "Parent table",
        columns: [
          {
            name: "id",
            type: "bigint",
            primaryKey: true,
            defaultValue: "generated by default as identity",
          },
          {
            name: "owner_id",
            type: "text",
            nullable: true,
            references: {
              schema: "work_system",
              table: "members",
              column: "id",
              onDelete: "SET NULL",
            },
          },
        ],
      },
      [],
      2,
    );
    const child = await makeTableChange(
      {
        table: "dep_child",
        description: "Child referencing parent",
        columns: [
          {
            name: "id",
            type: "bigint",
            primaryKey: true,
            defaultValue: "generated by default as identity",
          },
          {
            name: "parent_id",
            type: "bigint",
            nullable: false,
            references: {
              schema: "public",
              table: "dep_parent",
              column: "id",
              onDelete: "CASCADE",
            },
          },
        ],
      },
      [parent],
      3,
    );

    // Case 1: existing row (seq 1) + dep_parent (seq 2) + dep_child (seq 3); dep_child collides -> zero partial apply.
    await ctx.edit("1", { name: "Will rollback" });
    const rowEdit = (await ctx.snapshot()).changes[0];
    const pr1 = postId();
    await invoke(a, "pullRequest.createData", {
      id: pr1,
      parentThreadId: base.branch,
      visibility: "public",
      body: "Row plus dependent tables",
      pull_request: {
        draft: false,
        data_changes: [{ ...rowEdit, seq: 1 }, parent, child],
      },
    });
    await approve(ctx, pr1, 1);
    await db.$client.begin(async (tx) => {
      await tx`set local role ws_sql_writer`;
      await tx`create table public.dep_child (id bigint primary key)`;
    });
    const [{ seq: seqBeforeFail1 }] =
      await db.$client`select coalesce(max(sequence), 0)::int as seq from work_system_internal.ws_event where workspace_id=${base.rdb}`;
    await assert.rejects(
      invoke(b, "pullRequest.merge", {
        pullRequestId: pr1,
        expectedDataVersion: 1,
      }),
      {
        code: "not_mergeable",
        status: 409,
        message: "Conflicts with original data",
      },
    );
    assert.deepEqual(await original(ctx), [["1", "Existing"]]);
    const [afterFail1] = await db.$client`select
      to_regclass('public.dep_parent') as parent,
      (select state from work_system_internal.data_only_pull where thread_id=${pr1}) as state,
      (select count(*)::int from work_system_internal.data_pull_history) as history,
      (select count(*)::int from work_system_internal.ws_event where workspace_id=${base.rdb} and sequence > ${seqBeforeFail1}) as events`;
    assert.deepEqual(
      { ...afterFail1 },
      { parent: null, state: "open", history: 0, events: 0 },
    );
    await db.$client.begin(async (tx) => {
      await tx`set local role ws_sql_writer`;
      await tx`drop table public.dep_child`;
    });
    await invoke(a, "projects.pull.change", { pullId: pr1, action: "close" });

    // Case 2: dep_parent (seq 1) + dep_child (seq 2) + row update (seq 3); row conflicts -> BOTH tables rolled back.
    const pr2 = postId();
    await invoke(a, "pullRequest.createData", {
      id: pr2,
      parentThreadId: base.branch,
      visibility: "public",
      body: "Tables before conflicting row",
      pull_request: {
        draft: false,
        data_changes: [
          { ...parent, id: postId(), seq: 1 },
          { ...child, id: postId(), seq: 2 },
          { ...rowEdit, id: postId(), seq: 3 },
        ],
      },
    });
    await approve(ctx, pr2, 1);
    await db.$client.begin(async (tx) => {
      await tx`set local role ws_sql_writer`;
      await tx`update public.people set name='Concurrent' where id=1`;
    });
    const [{ seq: seqBeforeFail2 }] =
      await db.$client`select coalesce(max(sequence), 0)::int as seq from work_system_internal.ws_event where workspace_id=${base.rdb}`;
    await assert.rejects(
      invoke(b, "pullRequest.merge", {
        pullRequestId: pr2,
        expectedDataVersion: 1,
      }),
      {
        code: "not_mergeable",
        status: 409,
        message: "Conflicts with original data",
      },
    );
    const [afterFail2] = await db.$client`select
      to_regclass('public.dep_parent') as parent,
      to_regclass('public.dep_child') as child,
      (select state from work_system_internal.data_only_pull where thread_id=${pr2}) as state,
      (select count(*)::int from work_system_internal.data_pull_history) as history,
      (select count(*)::int from work_system_internal.ws_event where workspace_id=${base.rdb} and sequence > ${seqBeforeFail2}) as events`;
    assert.deepEqual(
      { ...afterFail2 },
      { parent: null, child: null, state: "open", history: 0, events: 0 },
    );
    assert.deepEqual(await original(ctx), [["1", "Concurrent"]]);
    await invoke(a, "projects.pull.change", { pullId: pr2, action: "close" });

    // Case 3: DB-15 missing anchor role privilege blocks reviewState & merge, then clean dependent two-table merge succeeds.
    const pr3 = postId();
    await invoke(a, "pullRequest.createData", {
      id: pr3,
      parentThreadId: base.branch,
      visibility: "public",
      body: "Two dependent tables",
      pull_request: {
        draft: false,
        data_changes: [
          { ...parent, id: postId(), seq: 1 },
          { ...child, id: postId(), seq: 2 },
        ],
      },
    });
    await approve(ctx, pr3, 1);
    await db.$client`revoke references (id) on work_system_ref.members from ws_sql_writer`;
    try {
      const blocked = await invoke(b, "pullRequest.getDataChanges", {
        pullRequestId: pr3,
        includeReviewState: true,
      });
      assert.equal(blocked.reviewState.mergeAllowed, false);
      assert.equal(blocked.reviewState.mergeBlockReason, "unavailable");
      await assert.rejects(
        invoke(b, "pullRequest.merge", {
          pullRequestId: pr3,
          expectedDataVersion: 1,
        }),
        { code: "sql_setup_required", status: 503 },
      );
      const [afterRoleFail] =
        await db.$client`select to_regclass('public.dep_parent') as parent,to_regclass('public.dep_child') as child,(select count(*)::int from work_system_internal.data_pull_history) as history`;
      assert.deepEqual(
        { ...afterRoleFail },
        { parent: null, child: null, history: 0 },
      );
    } finally {
      await db.$client`grant references (id) on work_system_ref.members to ws_sql_writer`;
    }
    const ready = await invoke(b, "pullRequest.getDataChanges", {
      pullRequestId: pr3,
      includeReviewState: true,
    });
    assert.equal(ready.reviewState.mergeAllowed, true);
    const [{ seq: seqBeforeMerge3 }] =
      await db.$client`select coalesce(max(sequence), 0)::int as seq from work_system_internal.ws_event where workspace_id=${base.rdb}`;
    // Concurrent merge calls from both logged-in accounts serialize cleanly to one merge & one receipt.
    const [m1, m2] = await Promise.all([
      invoke(b, "pullRequest.merge", {
        pullRequestId: pr3,
        expectedDataVersion: 1,
      }),
      invoke(a, "pullRequest.merge", {
        pullRequestId: pr3,
        expectedDataVersion: 1,
      }),
    ]);
    assert.equal(m1.state, "merged");
    assert.deepEqual(m2, m1);

    const listed = (
      await invoke(b, "table.list", { rdb: base.rdb, schema: "public" })
    ).tables.map((t) => t.name);
    assert.ok(listed.includes("dep_parent"));
    assert.ok(listed.includes("dep_child"));
    const childDesc = await invoke(b, "table.describe", {
      rdb: base.rdb,
      schema: "public",
      table: "dep_child",
    });
    const childFks = childDesc.constraints.filter(
      (c) => c.kind === "foreign key",
    );
    assert.equal(childFks.length, 1);
    assert.equal(childFks[0].references.schema, "public");
    assert.equal(childFks[0].references.table, "dep_parent");
    assert.deepEqual(childFks[0].references.columns, ["id"]);
    assert.equal(childFks[0].references.on_delete, "CASCADE");
    const hist = await invoke(b, "dataHistory.get", {
      rdb: base.rdb,
      id: m1.applyId,
    });
    assert.deepEqual(
      hist.changes.map((c) => c.tableName),
      ["dep_parent", "dep_child"],
    );
    const events3 = (
      await db.$client`select type from work_system_internal.ws_event where workspace_id=${base.rdb} and sequence > ${seqBeforeMerge3} order by sequence`
    ).map((r) => r.type);
    assert.equal(
      events3.filter((type) => type === "rdb.schemaChanged").length,
      1,
    );
    assert.equal(events3.filter((type) => type === "data.changed").length, 0);
  }));

test("DR-12 pre-merge table-create conflict check covers dependencies, mixed rows, zero writes, role setup, access revocation, legacy wire, and resolution", async (t) =>
  withBranch(t, async (ctx) => {
    const { a, b, base, db, invoke } = ctx;
    const makeTableChange = async (spec, local_changes, seq) => {
      const {
        changes: [calculated],
      } = await invoke(a, "table.create", {
        rdb: base.rdb,
        branch: base.branch,
        schema: "public",
        ...spec,
        local_changes,
      });
      const { branch: _, ...proposal } = calculated;
      return {
        ...proposal,
        id: postId(),
        targetId: postId(),
        seq,
        version: 1,
        recordedBy: a.id,
        recordedAgent: null,
        recordedAt: new Date().toISOString(),
      };
    };
    const readFull = (who, pullRequestId) =>
      invoke(who, "pullRequest.getDataChanges", {
        pullRequestId,
        includeReviewState: true,
        includeConflicts: true,
      });
    const check = (who, pullRequestId) =>
      invoke(who, "pullRequest.checkData", { pullRequestId });
    const conflictsByName = (summary) =>
      Object.fromEntries(
        summary.databases[0].targets.map((target) => [
          target.name,
          target.conflictCount,
        ]),
      );

    await db.$client.begin(async (tx) => {
      await tx`set local role ws_sql_writer`;
      await tx`create table public.ext_ref (id bigint generated by default as identity primary key)`;
      await tx`insert into public.ext_ref default values`;
    });

    const parent = await makeTableChange(
      {
        table: "precheck_parent",
        description: "Parent table",
        columns: [
          {
            name: "id",
            type: "bigint",
            primaryKey: true,
            defaultValue: "generated by default as identity",
          },
          {
            name: "ext_id",
            type: "bigint",
            nullable: false,
            references: {
              schema: "public",
              table: "ext_ref",
              column: "id",
              onDelete: "RESTRICT",
            },
          },
          {
            name: "owner_id",
            type: "text",
            nullable: true,
            references: {
              schema: "work_system",
              table: "members",
              column: "id",
              onDelete: "SET NULL",
            },
          },
        ],
      },
      [],
      2,
    );
    const child = await makeTableChange(
      {
        table: "precheck_child",
        description: "Child referencing parent",
        columns: [
          {
            name: "id",
            type: "bigint",
            primaryKey: true,
            defaultValue: "generated by default as identity",
          },
          {
            name: "parent_id",
            type: "bigint",
            nullable: false,
            references: {
              schema: "public",
              table: "precheck_parent",
              column: "id",
              onDelete: "CASCADE",
            },
          },
        ],
      },
      [parent],
      3,
    );

    await ctx.edit("1", { name: "Mixed edit" });
    const rowEdit = (await ctx.snapshot()).changes[0];
    const pr1 = postId();
    await invoke(a, "pullRequest.createData", {
      id: pr1,
      parentThreadId: base.branch,
      visibility: "public",
      body: "Mixed row and dependent tables",
      pull_request: {
        draft: false,
        data_changes: [{ ...rowEdit, seq: 1 }, parent, child],
      },
    });
    await approve(ctx, pr1, 1);

    // Clean baseline for both logged-in members.
    for (const who of [a, b]) {
      const full = await readFull(who, pr1);
      assert.deepEqual(conflictsByName(full), {
        people: 0,
        precheck_parent: 0,
        precheck_child: 0,
      });
      assert.equal(full.reviewState.mergeAllowed, true);
      assert.equal(full.reviewState.mergeBlockReason, null);
      assert.equal(full.mergeBlock, null);
      const checked = await check(who, pr1);
      assert.deepEqual(conflictsByName(checked), {
        people: 0,
        precheck_parent: 0,
        precheck_child: 0,
      });
      assert.equal(checked.mergeBlock, null);
      assert.equal(checked.reviewState, undefined);
    }

    // Create a colliding table in original after approval -> DR-12 must block pre-merge.
    await db.$client.begin(async (tx) => {
      await tx`set local role ws_sql_writer`;
      await tx`create table public.precheck_child (id bigint primary key)`;
    });

    const snapshotDbState = async () => {
      const sequences = await db.$client`
        select schemaname, sequencename, last_value::text as last_value
        from pg_sequences where schemaname='public' order by sequencename`;
      const [meta] = await db.$client`
        select to_regclass('public.precheck_parent') as parent,
          (select count(*)::int from work_system_internal.data_pull_history) as history,
          (select coalesce(max(sequence), 0)::int from work_system_internal.ws_event where workspace_id=${base.rdb}) as event_seq,
          (select xmin::text from work_system_internal.data_only_pull where thread_id=${pr1}) as pull_xmin`;
      return {
        people: await original(ctx),
        sequences: sequences.map((s) => ({ ...s })),
        meta: { ...meta },
      };
    };
    const beforeCheck = await snapshotDbState();

    for (const who of [a, b]) {
      const full = await readFull(who, pr1);
      assert.deepEqual(conflictsByName(full), {
        people: 0,
        precheck_parent: 0,
        precheck_child: 1,
      });
      assert.equal(full.reviewState.mergeAllowed, false);
      assert.equal(full.reviewState.mergeBlockReason, "conflicts");
      assert.deepEqual(full.mergeBlock, { code: "conflicts" });

      const checked = await check(who, pr1);
      assert.deepEqual(conflictsByName(checked), {
        people: 0,
        precheck_parent: 0,
        precheck_child: 1,
      });
      assert.deepEqual(checked.mergeBlock, { code: "conflicts" });
      assert.equal(checked.reviewState, undefined);

      // Legacy wire formats stay unchanged.
      const legacySummary = await invoke(who, "pullRequest.getDataChanges", {
        pullRequestId: pr1,
      });
      assert.deepEqual(Object.keys(legacySummary).sort(), [
        "dataVersion",
        "databases",
      ]);
      const legacyDiff = await invoke(who, "dataDiff.get", {
        pullRequestId: pr1,
        rdb: base.rdb,
        schema: "public",
        table: "precheck_child",
      });
      assert.deepEqual(Object.keys(legacyDiff).sort(), [
        "changes",
        "dataVersion",
        "nextCursor",
      ]);
      assert.deepEqual(legacyDiff.changes, []);
    }

    // Reading conflicts writes zero rows, zero sequence advances, zero History/events.
    assert.deepEqual(await snapshotDbState(), beforeCheck);

    // Role not ready preserves unavailable status without failing getDataChanges/checkData.
    await db.$client`revoke references (id) on work_system_ref.members from ws_sql_writer`;
    try {
      const noConflictsFlag = await invoke(b, "pullRequest.getDataChanges", {
        pullRequestId: pr1,
        includeReviewState: true,
      });
      assert.equal(noConflictsFlag.reviewState.mergeAllowed, false);
      assert.equal(noConflictsFlag.reviewState.mergeBlockReason, "unavailable");
      assert.equal(Object.hasOwn(noConflictsFlag, "mergeBlock"), false);

      const withConflictsFlag = await readFull(b, pr1);
      assert.equal(withConflictsFlag.reviewState.mergeAllowed, false);
      assert.equal(
        withConflictsFlag.reviewState.mergeBlockReason,
        "unavailable",
      );
      assert.equal(Object.hasOwn(withConflictsFlag, "mergeBlock"), false);

      const unavailableCheck = await check(b, pr1);
      assert.equal(Object.hasOwn(unavailableCheck, "mergeBlock"), false);
      assert.equal(unavailableCheck.reviewState, undefined);

      await assert.rejects(
        invoke(b, "pullRequest.getDataChanges", {
          pullRequestId: pr1,
          includeConflicts: true,
        }),
        { code: "sql_setup_required", status: 503 },
      );
    } finally {
      await db.$client`grant references (id) on work_system_ref.members to ws_sql_writer`;
    }

    // Private RDB access revocation hides table names and conflict counts completely.
    await db.$client`insert into work_system_internal.builtin_rdb_settings(workspace_id,private) values(${base.rdb},true) on conflict(workspace_id) do update set private=true`;
    await db.$client`delete from work_system_internal.builtin_rdb_members where member_id=${b.id}`;
    try {
      const maskedFull = await readFull(b, pr1);
      assert.deepEqual(maskedFull.databases, [{ access: "restricted" }]);
      assert.equal(maskedFull.reviewState.mergeAllowed, false);
      assert.equal(
        maskedFull.reviewState.mergeBlockReason,
        "membership_required",
      );
      assert.deepEqual(maskedFull.mergeBlock, { code: "membership_required" });
      assert.doesNotMatch(
        JSON.stringify(maskedFull),
        /precheck_parent|precheck_child|people|conflictCount/,
      );
      const maskedCheck = await check(b, pr1);
      assert.deepEqual(maskedCheck.databases, [{ access: "restricted" }]);
      assert.deepEqual(maskedCheck.mergeBlock, { code: "membership_required" });
      assert.equal(maskedCheck.reviewState, undefined);
    } finally {
      await db.$client`insert into work_system_internal.builtin_rdb_members(member_id) values(${b.id}) on conflict do nothing`;
      await db.$client`update work_system_internal.builtin_rdb_settings set private=false where workspace_id=${base.rdb}`;
    }

    // Simultaneous row conflict + table conflict: resolving only the row conflict keeps table conflict.
    await db.$client`update public.people set name='External row' where id=1`;
    const bothFull = await readFull(b, pr1);
    assert.deepEqual(conflictsByName(bothFull), {
      people: 1,
      precheck_parent: 0,
      precheck_child: 1,
    });
    const [rowConflict] = (
      await invoke(b, "dataDiff.get", {
        pullRequestId: pr1,
        rdb: base.rdb,
        schema: "public",
        table: "people",
        includeConflicts: true,
      })
    ).conflicts;
    const afterRowResolve = await invoke(b, "pullRequest.resolveDataConflict", {
      pullRequestId: pr1,
      changeId: rowConflict.changeId,
      expectedDataVersion: 1,
      stamp: rowConflict.stamp,
      choice: "keep_pull_request",
    });
    assert.equal(afterRowResolve.dataVersion, 2);
    assert.deepEqual(conflictsByName(afterRowResolve), {
      people: 0,
      precheck_parent: 0,
      precheck_child: 1,
    });
    assert.deepEqual(afterRowResolve.mergeBlock, { code: "conflicts" });

    // Remove the colliding table -> re-check clears conflicts, stale v1 blocked, re-approved v2 merges.
    await db.$client.begin(async (tx) => {
      await tx`set local role ws_sql_writer`;
      await tx`drop table public.precheck_child`;
    });
    const staleClear = await readFull(b, pr1);
    assert.deepEqual(conflictsByName(staleClear), {
      people: 0,
      precheck_parent: 0,
      precheck_child: 0,
    });
    assert.equal(staleClear.reviewState.approval, "stale");
    assert.equal(staleClear.reviewState.mergeAllowed, false);
    assert.equal(staleClear.reviewState.mergeBlockReason, "stale_approval");
    assert.deepEqual(staleClear.mergeBlock, { code: "stale_approval" });

    await approve(ctx, pr1, 2);
    for (const who of [a, b]) {
      const ready = await readFull(who, pr1);
      assert.deepEqual(conflictsByName(ready), {
        people: 0,
        precheck_parent: 0,
        precheck_child: 0,
      });
      assert.equal(ready.reviewState.mergeAllowed, true);
      assert.equal(ready.reviewState.mergeBlockReason, null);
      assert.equal(ready.mergeBlock, null);
      const checked = await check(who, pr1);
      assert.deepEqual(conflictsByName(checked), {
        people: 0,
        precheck_parent: 0,
        precheck_child: 0,
      });
      assert.equal(checked.mergeBlock, null);
    }
    await assert.rejects(
      invoke(b, "pullRequest.merge", {
        pullRequestId: pr1,
        expectedDataVersion: 1,
      }),
      { code: "pull_request_changed", status: 409 },
    );
    const merged = await invoke(b, "pullRequest.merge", {
      pullRequestId: pr1,
      expectedDataVersion: 2,
    });
    assert.equal(merged.state, "merged");
    assert.deepEqual(await original(ctx), [["1", "Mixed edit"]]);
    // After merge, existing created tables must not produce conflicts on merged PR reads.
    const mergedRead = await readFull(b, pr1);
    assert.equal(mergedRead.reviewState.state, "merged");
    assert.deepEqual(conflictsByName(mergedRead), {
      people: 0,
      precheck_parent: 0,
      precheck_child: 0,
    });
    const mergedCheck = await check(a, pr1);
    assert.deepEqual(conflictsByName(mergedCheck), {
      people: 0,
      precheck_parent: 0,
      precheck_child: 0,
    });

    // Wrong approval order (child seq 1 before parent seq 2) and dropped FK dependency both report conflicts.
    const parent2 = await makeTableChange(
      {
        table: "order_parent",
        description: "Order parent",
        columns: [
          {
            name: "id",
            type: "bigint",
            primaryKey: true,
            defaultValue: "generated by default as identity",
          },
          {
            name: "ext_id",
            type: "bigint",
            nullable: false,
            references: {
              schema: "public",
              table: "ext_ref",
              column: "id",
              onDelete: "RESTRICT",
            },
          },
        ],
      },
      [],
      2,
    );
    const child2 = await makeTableChange(
      {
        table: "order_child",
        description: "Order child",
        columns: [
          {
            name: "id",
            type: "bigint",
            primaryKey: true,
            defaultValue: "generated by default as identity",
          },
          {
            name: "parent_id",
            type: "bigint",
            nullable: false,
            references: {
              schema: "public",
              table: "order_parent",
              column: "id",
              onDelete: "CASCADE",
            },
          },
        ],
      },
      [parent2],
      1,
    );
    await db
      .update(projectIssues)
      .set({ status: "in_progress" })
      .where(eq(projectIssues.threadId, base.branch));
    const pr2 = postId();
    await invoke(a, "pullRequest.createData", {
      id: pr2,
      parentThreadId: base.branch,
      visibility: "public",
      body: "Child before parent",
      pull_request: {
        draft: false,
        data_changes: [child2, parent2],
      },
    });
    await approve(ctx, pr2, 1);
    const badOrder = await readFull(b, pr2);
    assert.deepEqual(conflictsByName(badOrder), {
      order_child: 1,
      order_parent: 0,
    });
    assert.equal(badOrder.reviewState.mergeAllowed, false);
    assert.equal(badOrder.reviewState.mergeBlockReason, "conflicts");
    assert.deepEqual(badOrder.mergeBlock, { code: "conflicts" });
    await invoke(a, "projects.pull.change", { pullId: pr2, action: "close" });

    // Correct order, then external referenced table dropped -> both parent and dependent child conflict; restore -> clean & mergeable.
    const pr3 = postId();
    await invoke(a, "pullRequest.createData", {
      id: pr3,
      parentThreadId: base.branch,
      visibility: "public",
      body: "Parent before child",
      pull_request: {
        draft: false,
        data_changes: [
          { ...parent2, id: postId(), seq: 1 },
          { ...child2, id: postId(), seq: 2 },
        ],
      },
    });
    await approve(ctx, pr3, 1);
    await db.$client.begin(async (tx) => {
      await tx`set local role ws_sql_writer`;
      await tx`drop table public.precheck_child`;
      await tx`drop table public.precheck_parent`;
      await tx`drop table public.ext_ref`;
    });
    const droppedRef = await readFull(b, pr3);
    assert.deepEqual(conflictsByName(droppedRef), {
      order_parent: 1,
      order_child: 1,
    });
    assert.equal(droppedRef.reviewState.mergeAllowed, false);
    assert.equal(droppedRef.reviewState.mergeBlockReason, "conflicts");
    assert.deepEqual(droppedRef.mergeBlock, { code: "conflicts" });
    const droppedCheck = await check(a, pr3);
    assert.deepEqual(conflictsByName(droppedCheck), {
      order_parent: 1,
      order_child: 1,
    });
    assert.deepEqual(droppedCheck.mergeBlock, { code: "conflicts" });

    await db.$client.begin(async (tx) => {
      await tx`set local role ws_sql_writer`;
      await tx`create table public.ext_ref (id bigint generated by default as identity primary key)`;
    });
    const restored = await readFull(b, pr3);
    assert.deepEqual(conflictsByName(restored), {
      order_parent: 0,
      order_child: 0,
    });
    assert.equal(restored.reviewState.mergeAllowed, true);
    assert.equal(restored.mergeBlock, null);
    const merged3 = await invoke(b, "pullRequest.merge", {
      pullRequestId: pr3,
      expectedDataVersion: 1,
    });
    assert.equal(merged3.state, "merged");
  }));

test("DE-07 a reviewed table description rechecks the observed definition and appears once in History", async (t) =>
  withBranch(t, async (ctx) => {
    const { a, b, base, db, invoke } = ctx;
    for (const [scope, code] of [
      [{ branch: "original" }, "review_required"],
      [{ schema: "work_system" }, "read_only"],
      [{ schema: "work_system_internal" }, "invalid_input"],
    ]) {
      await assert.rejects(
        invoke(a, "comment.set", {
          ...base,
          ...scope,
          local_changes: [],
          description: "Outside scope",
        }),
        { code },
      );
    }
    await db.$client.begin(async (tx) => {
      await tx`set local role ws_sql_writer`;
      await tx`create table public.regions (id integer) partition by range(id)`;
    });
    const partition = await invoke(a, "comment.set", {
      ...base,
      table: "regions",
      local_changes: [],
      description: "Regions",
    });
    assert.equal(partition.changes[0].before.description, null);
    const proposal = await invoke(a, "comment.set", {
      ...base,
      local_changes: [],
      description: "Customers' directory",
    });
    const { branch, ...calculated } = proposal.changes[0];
    assert.equal(branch, base.branch);
    assert.equal(calculated.before.description, null);
    assert.equal(calculated.after.description, "Customers' directory");
    const change = {
      ...calculated,
      id: postId(),
      targetId: postId(),
      version: 1,
      seq: 1,
      recordedBy: a.id,
      recordedAgent: null,
      recordedAt: new Date().toISOString(),
    };
    const id = postId();
    await invoke(a, "pullRequest.createData", {
      id,
      parentThreadId: branch,
      visibility: "public",
      body: "Describe the customer directory",
      pull_request: { draft: false, data_changes: [change] },
    });
    const diff = await invoke(b, "dataDiff.get", {
      pullRequestId: id,
      rdb: base.rdb,
      schema: base.schema,
      table: base.table,
      includeTableEdits: true,
    });
    assert.deepEqual(diff.changes, [change]);
    const describe = () =>
      invoke(b, "table.describe", {
        rdb: base.rdb,
        schema: base.schema,
        table: base.table,
      });
    assert.equal((await describe()).description, null);
    assert.deepEqual(
      (
        await invoke(b, "dataDiff.get", {
          pullRequestId: id,
          rdb: base.rdb,
          schema: base.schema,
          table: base.table,
          includeTableCreates: true,
        })
      ).changes,
      [],
    );
    await assert.rejects(
      invoke(b, "pullRequest.merge", {
        pullRequestId: id,
        expectedDataVersion: 1,
      }),
      { code: "not_mergeable" },
    );
    await approve(ctx, id, 1);
    const merge = () =>
      invoke(b, "pullRequest.merge", {
        pullRequestId: id,
        expectedDataVersion: 1,
      });
    const check = () =>
      invoke(b, "pullRequest.checkData", { pullRequestId: id });
    await assert.rejects(
      invoke(b, "pullRequest.merge", {
        pullRequestId: id,
        expectedDataVersion: 2,
      }),
      { code: "pull_request_changed" },
    );
    await invoke(b, "rdb.leave", { rdbId: base.rdb });
    await assert.rejects(merge(), { code: "forbidden" });
    await invoke(b, "rdb.join", { rdbId: base.rdb });
    await db.$client`alter table public.people rename to previous_people`;
    await db.$client.begin(async (tx) => {
      await tx`set local role ws_sql_writer`;
      await tx`create table public.people(like public.previous_people including all)`;
    });
    assert.equal((await check()).databases[0].targets[0].conflictCount, 1);
    await assert.rejects(merge(), { code: "not_mergeable" });
    assert.equal((await describe()).description, null);
    await db.$client`drop table public.people`;
    await db.$client`alter table public.previous_people rename to people`;
    await db.$client`alter table public.people add column extra text`;
    assert.equal((await check()).databases[0].targets[0].conflictCount, 1);
    await assert.rejects(merge(), { code: "not_mergeable" });
    assert.equal((await describe()).description, null);
    assert.deepEqual(
      (
        await invoke(b, "dataHistory.list", {
          rdb: base.rdb,
          schema: base.schema,
          table: base.table,
        })
      ).items,
      [],
    );
    await db.$client`alter table public.people drop column extra`;
    assert.equal((await check()).databases[0].targets[0].conflictCount, 0);
    const [{ seq }] =
      await db.$client`select max(sequence) as seq from work_system_internal.ws_event`;
    const applied = await merge();
    assert.deepEqual(await merge(), applied);
    assert.equal((await describe()).description, "Customers' directory");
    const entry = await invoke(b, "dataHistory.get", {
      rdb: base.rdb,
      id: applied.applyId,
    });
    assert.equal(entry.actor.id, b.id);
    assert.deepEqual(entry.changes, [change]);
    const events =
      await db.$client`select type from work_system_internal.ws_event where sequence>${seq} and type in ('data.changed','rdb.schemaChanged') order by type`;
    assert.deepEqual(
      events.map((e) => e.type),
      ["data.changed", "rdb.schemaChanged"],
    );
    assert.deepEqual(
      (
        await invoke(b, "dataHistory.list", {
          rdb: base.rdb,
          schema: base.schema,
          table: base.table,
        })
      ).items.map((row) => row.id),
      [applied.applyId],
    );
  }));

test("DE-07 clearing a description uses the approved Issue version and PostgreSQL NULL", async (t) =>
  withBranch(t, async (ctx) => {
    const { a, b, base, db, invoke } = ctx;
    await db.$client`comment on table public.people is 'Start'`;
    const id = postId(),
      targetId = postId();
    const calculate = async (description, seq) => {
      const {
        changes: [{ branch, ...edit }],
      } = await invoke(a, "comment.set", {
        ...base,
        local_changes: [],
        description,
      });
      assert.equal(branch, base.branch);
      return {
        ...edit,
        id: postId(),
        targetId,
        version: 1,
        seq,
        recordedAt: new Date().toISOString(),
        recordedBy: a.id,
        recordedAgent: null,
      };
    };
    const first = await calculate("Draft description", 1);
    assert.equal(first.before.description, "Start");
    await invoke(a, "pullRequest.createData", {
      id,
      parentThreadId: base.branch,
      visibility: "public",
      body: "Edit description",
      pull_request: { draft: false, data_changes: [first] },
    });
    await approve(ctx, id, 1);
    const clear = await calculate("", 2);
    assert.equal(clear.before.description, "Draft description");
    assert.equal(clear.after.description, null);
    assert.deepEqual((await calculate(null, 2)).after, clear.after);
    const add = {
      pullRequestId: id,
      requestId: postId(),
      expectedDataVersion: 1,
      dataChanges: [{ ...clear, targetId: postId() }],
    };
    assert.equal(
      (await invoke(a, "pullRequest.addDataChanges", add)).dataVersion,
      2,
    );
    assert.equal(
      (await invoke(a, "pullRequest.addDataChanges", add)).dataVersion,
      2,
    );
    const merge = (version) =>
      invoke(b, "pullRequest.merge", {
        pullRequestId: id,
        expectedDataVersion: version,
      });
    await assert.rejects(merge(1), { code: "pull_request_changed" });
    await assert.rejects(merge(2), { code: "not_mergeable" });
    assert.equal(
      (
        await invoke(b, "table.describe", {
          rdb: base.rdb,
          schema: base.schema,
          table: base.table,
        })
      ).description,
      "Start",
    );
    await approve(ctx, id, 2);
    const applied = await merge(2);
    assert.deepEqual(
      (
        await invoke(b, "dataHistory.get", {
          rdb: base.rdb,
          id: applied.applyId,
        })
      ).changes,
      [first, clear],
    );
    assert.equal(
      (
        await invoke(b, "table.describe", {
          rdb: base.rdb,
          schema: base.schema,
          table: base.table,
        })
      ).description,
      null,
    );
  }));

test("DE-07 approved column comments preserve other descriptions and reject replacement columns", async (t) =>
  withBranch(t, async (ctx) => {
    const { a, b, base, db, invoke } = ctx;
    await db.$client`alter table public.people add column note text`;
    await db.$client`comment on column public.people.id is 'Stable ID'`;
    const id = postId(),
      targetId = postId();
    async function edit(column, description, seq) {
      const {
        changes: [{ branch, ...change }],
      } = await invoke(a, "comment.set", {
        ...base,
        local_changes: [],
        column,
        description,
      });
      assert.equal(branch, base.branch);
      return {
        ...change,
        id: postId(),
        seq,
        version: 1,
        targetId,
        recordedBy: a.id,
        recordedAgent: null,
        recordedAt: new Date().toISOString(),
      };
    }
    const first = await edit(undefined, "Directory", 1);
    await invoke(a, "pullRequest.createData", {
      id,
      parentThreadId: base.branch,
      visibility: "public",
      body: "Document the directory",
      pull_request: { draft: false, data_changes: [first] },
    });
    await approve(ctx, id, 1);
    const second = await edit("note", "Reviewer's note", 2);
    assert.equal(second.before.column.name, "note");
    assert.equal(second.before.description, null);
    assert.equal(second.after.description, "Reviewer's note");
    const append = (change, version) =>
      invoke(a, "pullRequest.addDataChanges", {
        pullRequestId: id,
        expectedDataVersion: version,
        requestId: postId(),
        dataChanges: [change],
      });
    await append(second, 1);
    const third = await edit("id", "", 3);
    assert.equal(third.before.description, "Stable ID");
    assert.equal(third.after.description, null);
    await append(third, 2);
    const read = () =>
      invoke(b, "table.describe", {
        rdb: base.rdb,
        schema: base.schema,
        table: base.table,
      });
    const columns = async () =>
      Object.fromEntries(
        (await read()).columns.map((c) => [c.name, c.description]),
      );
    assert.deepEqual(await columns(), {
      id: "Stable ID",
      name: null,
      note: null,
    });
    const input = {
      pullRequestId: id,
      rdb: base.rdb,
      schema: base.schema,
      table: base.table,
      includeTableEdits: true,
    };
    assert.deepEqual((await invoke(b, "dataDiff.get", input)).changes, [first]);
    assert.deepEqual(
      (await invoke(b, "dataDiff.get", { ...input, includeColumnEdits: true }))
        .changes,
      [first, second, third],
    );
    const merge = () =>
      invoke(b, "pullRequest.merge", {
        pullRequestId: id,
        expectedDataVersion: 3,
      });
    await assert.rejects(merge(), { code: "not_mergeable" });
    await approve(ctx, id, 3);
    await db.$client`comment on column public.people.note is 'Edited independently'`;
    await assert.rejects(merge(), { code: "not_mergeable" });
    assert.equal((await read()).description, null);
    assert.equal((await columns()).note, "Edited independently");
    await db.$client`comment on column public.people.note is null`;
    await db.$client`alter table public.people rename column note to original_note`;
    await db.$client`alter table public.people add column note text`;
    await assert.rejects(merge(), { code: "not_mergeable" });
    assert.equal((await read()).description, null);
    assert.deepEqual(await columns(), {
      id: "Stable ID",
      name: null,
      original_note: null,
      note: null,
    });
    await db.$client`alter table public.people drop column note`;
    await db.$client`alter table public.people rename column original_note to note`;
    assert.equal(
      (await invoke(b, "pullRequest.checkData", { pullRequestId: id }))
        .databases[0].targets[0].conflictCount,
      0,
    );
    const result = await merge();
    assert.deepEqual(await merge(), result);
    assert.equal((await read()).description, "Directory");
    assert.deepEqual(await columns(), {
      id: null,
      name: null,
      note: "Reviewer's note",
    });
    assert.deepEqual(
      (
        await invoke(b, "dataHistory.get", {
          rdb: base.rdb,
          id: result.applyId,
        })
      ).changes,
      [first, second, third],
    );
  }));

test("08 2.3 records rows in a staged Issue table and applies the reviewed table and rows once", async (t) =>
  withBranch(t, async (ctx) => {
    const { a, b, base, db, invoke, command, scope, snapshot } = ctx;
    const columns = [
      {
        name: "id",
        type: "bigint",
        primaryKey: true,
        defaultValue: "generated by default as identity",
      },
      { name: "name", type: "text", nullable: false, unique: true },
      {
        name: "owner_id",
        type: "text",
        references: {
          schema: "work_system",
          table: "members",
          column: "id",
          onDelete: "SET NULL",
        },
      },
    ];
    const prepare = async (table) => {
      const target = { ...base, table };
      const record = async (name, input) => {
        const state = await snapshot();
        const { changes } = await invoke(a, name, {
          ...target,
          ...input,
          local_changes: state.changes,
        });
        await command("local.data.record", {
          ...scope,
          requestId: postId(),
          baseHash: state.hash,
          changes,
        });
        return (await snapshot()).changes;
      };
      const [create] = await record("table.create", { columns });
      const createdTable = {
        id: create.id,
        version: create.version,
        targetId: create.targetId,
      };
      const read = async (who, fields) =>
        invoke(who, "table.rows", {
          ...target,
          createdTable,
          local_changes: (await snapshot()).changes,
          ...fields,
        });
      assert.equal((await read(a)).row_count, 0);
      await assert.rejects(
        read(a, { createdTable: { ...createdTable, version: 2 } }),
        { code: "conflict" },
      );
      const names = ["First", "Second", "Third", "Fourth", "Fifth"];
      for (const name of names)
        await record("row.insert", { createdTable, values: { name } });
      const state = await snapshot();
      const rows = state.changes.filter((c) => c.op === "insert");
      assert.deepEqual(
        rows.map((row) => row.after.id.text),
        ["1", "2", "3", "4", "5"],
      );
      for (const row of rows) {
        assert.deepEqual(row.createdTable, createdTable);
        assert.equal(row.targetId, create.targetId);
        assert.equal(Object.hasOwn(row, "relationOid"), false);
      }
      const first = await read(a, {
        limit: 1,
        sort: { column: "id", direction: "asc" },
      });
      assert.deepEqual(first.createdTable, createdTable);
      assert.equal(first.rows[0].branch_status, "added");
      assert.deepEqual(first.rows[0].values, {
        id: "1",
        name: "First",
        owner_id: null,
      });
      const next = await read(a, {
        cursor: first.next_cursor,
        limit: 1,
        sort: { column: "id", direction: "asc" },
      });
      assert.deepEqual(next.rows[0].values, {
        id: "2",
        name: "Second",
        owner_id: null,
      });
      const original = () =>
        invoke(b, "table.rows", { rdb: base.rdb, schema: base.schema, table });
      await assert.rejects(original(), { code: "not_found" });
      await assert.rejects(read(b, { local_changes: [] }), {
        code: "conflict",
      });
      await assert.rejects(
        invoke(a, "pullRequest.createData", {
          id: postId(),
          parentThreadId: base.branch,
          visibility: "public",
          body: "An INSERT without its CREATE",
          pull_request: { draft: false, data_changes: rows },
        }),
        { code: "invalid_input" },
      );
      const [row] = rows;
      await assert.rejects(
        invoke(a, "pullRequest.createData", {
          id: postId(),
          parentThreadId: base.branch,
          visibility: "public",
          body: "An absent product reference",
          pull_request: {
            draft: false,
            data_changes: [
              create,
              {
                ...row,
                after: {
                  ...row.after,
                  owner_id: { type: "text", text: randomUUID() },
                },
              },
            ],
          },
        }),
        { code: "sql_error", message: "The referenced row does not exist." },
      );
      const { requestId: id } = await command("local.data.upload", {
        ...scope,
        baseHash: state.hash,
        targetIds: [create.targetId],
        destination: "create_pull_request",
        body: "Review the staged table and rows",
        draft: false,
      });
      const check = () =>
        invoke(b, "pullRequest.checkData", { pullRequestId: id });
      const merge = () =>
        invoke(b, "pullRequest.merge", {
          pullRequestId: id,
          expectedDataVersion: 1,
        });
      const diff = {
        pullRequestId: id,
        rdb: base.rdb,
        schema: base.schema,
        table,
        includeTableCreates: true,
      };
      const legacyDiff = await invoke(b, "dataDiff.get", diff);
      assert.ok(
        legacyDiff.changes.every((c) => !Object.hasOwn(c, "createdTable")),
      );
      const fullDiff = await invoke(b, "dataDiff.get", {
        ...diff,
        includeCreatedTableRefs: true,
      });
      assert.deepEqual(
        fullDiff.changes.filter((c) => c.op === "insert"),
        rows,
      );
      const reviewerRows = await read(b, { local_changes: [] });
      assert.deepEqual(
        reviewerRows.rows.map((row) => row.values.name).sort(),
        names.toSorted(),
      );
      await assert.rejects(original(), { code: "not_found" });
      await assert.rejects(merge(), { code: "not_mergeable" });
      await approve(ctx, id, 1);
      return { id, create, rows, read, original, check, merge };
    };

    const accepted = await prepare("staged_customers");
    assert.equal(
      (await accepted.check()).databases[0].targets[0].conflictCount,
      0,
    );
    const [receipt, concurrent] = await Promise.all([
      accepted.merge(),
      accepted.merge(),
    ]);
    assert.equal(receipt.state, "merged");
    assert.deepEqual(concurrent, receipt);
    assert.deepEqual(await accepted.merge(), receipt);
    const original = await accepted.original();
    assert.deepEqual(original.rows.map((row) => row.values.name).sort(), [
      "Fifth",
      "First",
      "Fourth",
      "Second",
      "Third",
    ]);
    assert.equal(Object.hasOwn(original, "createdTable"), false);
    const list = await invoke(b, "table.list", {
      rdb: base.rdb,
      schema: base.schema,
    });
    const physicalOid = list.tables.find(
      (table) => table.name === "staged_customers",
    ).oid;
    const entry = await invoke(b, "dataHistory.get", {
      rdb: base.rdb,
      id: receipt.applyId,
    });
    assert.equal(entry.actor.id, b.id);
    const inserted = entry.changes.filter((change) => change.op === "insert");
    assert.deepEqual(
      inserted.map((change) => change.id),
      accepted.rows.map((row) => row.id),
    );
    assert.ok(inserted.every((change) => change.relationOid === physicalOid));
    assert.deepEqual(
      (
        await invoke(b, "dataHistory.list", {
          rdb: base.rdb,
          schema: base.schema,
          table: "staged_customers",
        })
      ).items.map((item) => item.id),
      [receipt.applyId],
    );

    await invoke(a, "projects.issue.update", {
      threadId: base.branch,
      status: "todo",
    });
    const blocked = await prepare("staged_collision");
    const pg = db.$client;
    const createOriginal = (name) =>
      pg.begin(async (tx) => {
        await tx`set local role ws_sql_writer`;
        await tx`create table public.staged_collision (id bigint primary key, name text not null)`;
        await tx`insert into public.staged_collision values (1,${name})`;
        const [relation] =
          await tx`select 'public.staged_collision'::regclass::oid::text as oid`;
        return relation.oid;
      });
    const existingOid = await createOriginal("Existing");
    const verifyCollision = async (name) => {
      const check = await blocked.check();
      assert.equal(check.mergeBlock.code, "conflicts");
      await assert.rejects(blocked.merge(), { code: "not_mergeable" });
      await assert.rejects(blocked.read(a, { local_changes: [] }), {
        code: "conflict",
      });
      assert.deepEqual(
        (await blocked.original()).rows.map((row) => row.values.name),
        [name],
      );
    };
    await verifyCollision("Existing");
    await pg`drop table public.staged_collision`;
    assert.notEqual(await createOriginal("Replacement"), existingOid);
    await verifyCollision("Replacement");
  }));

test("DE-07 widening a reviewed type preserves the original values and default", async (t) =>
  withBranch(t, async (ctx) => {
    const { a, b, base, db, invoke } = ctx;
    const addr = { rdb: base.rdb, schema: "public", table: "customers" };
    await db.$client.begin(async (c) => {
      await c`set local role ws_sql_writer`;
      await c`create table public.customers(id integer primary key, seats integer default 7 not null, segment varchar(4))`;
      await c`insert into public.customers values (1,-2147483648,'gold'),(2,2147483647,null)`;
    });
    const calc = (column, type, local_changes = []) =>
      invoke(a, "table.alter", {
        ...addr,
        branch: base.branch,
        local_changes,
        column,
        alterColumn: { type },
        includeTargetId: true,
      });
    await assert.rejects(calc("seats", "smallint"), { code: "invalid_input" });
    await assert.rejects(calc("segment", "varchar(3)"), {
      code: "invalid_input",
    });
    await assert.rejects(calc("id", "bigint"), { code: "invalid_input" });
    const targetId = postId();
    const record = (out, seq) => {
      const { branch, ...change } = out.changes[0];
      assert.equal(branch, base.branch);
      return {
        ...change,
        id: postId(),
        version: 1,
        seq,
        targetId,
        recordedAt: new Date().toISOString(),
        recordedBy: a.id,
        recordedAgent: null,
      };
    };
    const seats = record(await calc("seats", "bigint"), 1);
    const widened = await calc("segment", "varchar(12)", [seats]);
    assert.equal(widened.changes[0].targetId, targetId);
    const segment = record(widened, 2);
    assert.equal(segment.after.column.type, "character varying(12)");
    const changes = [seats, segment],
      id = postId();
    const narrowing = {
      ...seats,
      after: {
        ...seats.after,
        column: { ...seats.after.column, type: "smallint" },
      },
    };
    await assert.rejects(
      invoke(a, "pullRequest.createData", {
        id: postId(),
        parentThreadId: base.branch,
        visibility: "public",
        body: "Unverified narrowing",
        pull_request: { draft: false, data_changes: [narrowing] },
      }),
      { code: "invalid_input" },
    );
    await invoke(a, "pullRequest.createData", {
      id,
      parentThreadId: base.branch,
      visibility: "public",
      body: "Widen customer columns",
      pull_request: { draft: false, data_changes: changes },
    });
    const describe = async () =>
      (await invoke(b, "table.describe", addr)).columns;
    const initial = await describe();
    assert.equal(initial.find((c) => c.name === "seats").type, "integer");
    const diff = { pullRequestId: id, ...addr };
    assert.deepEqual(
      (
        await invoke(b, "dataDiff.get", {
          ...diff,
          includeColumnAlterations: true,
        })
      ).changes,
      [],
    );
    assert.deepEqual(
      (
        await invoke(b, "dataDiff.get", {
          ...diff,
          includeColumnTypeChanges: true,
        })
      ).changes,
      changes,
    );
    await approve(ctx, id, 1);
    await db.$client`create view public.segment_summary as select segment from public.customers`;
    const merge = () =>
      invoke(b, "pullRequest.merge", {
        pullRequestId: id,
        expectedDataVersion: 1,
      });
    assert.ok(
      (await invoke(b, "pullRequest.checkData", { pullRequestId: id }))
        .databases[0].targets[0].conflictCount > 0,
    );
    await assert.rejects(merge(), { code: "not_mergeable" });
    assert.deepEqual(await describe(), initial);
    assert.equal((await invoke(b, "dataHistory.list", addr)).items.length, 0);
    await db.$client`drop view public.segment_summary`;
    const merged = await merge();
    assert.deepEqual(await merge(), merged);
    assert.deepEqual(
      (
        await invoke(b, "dataHistory.get", {
          rdb: base.rdb,
          id: merged.applyId,
        })
      ).changes,
      changes,
    );
    const current = await describe();
    assert.equal(current.find((c) => c.name === "seats").type, "bigint");
    assert.equal(
      current.find((c) => c.name === "segment").type,
      "character varying(12)",
    );
    await db.$client`insert into public.customers(id,segment) values(3,'enterprise')`;
    await db.$client`insert into public.customers(id,seats) values(4,2147483648)`;
    const rows = await invoke(b, "table.rows", {
      ...addr,
      sort: { column: "id", direction: "asc" },
    });
    assert.deepEqual(
      rows.rows.map((r) => [r.values.seats, r.values.segment]),
      [
        ["-2147483648", "gold"],
        ["2147483647", null],
        ["7", "enterprise"],
        ["2147483648", null],
      ],
    );
  }));

test("DE-07 column settings keep prior rows, reapprove the exact version and roll back together", async (t) =>
  withBranch(t, async (ctx) => {
    const { db, invoke, a, b, base } = ctx;
    const addr = { rdb: base.rdb, schema: "public", table: "customers" };
    await db.$client.begin(async (c) => {
      await c`set local role ws_sql_writer`;
      await c`create table public.customers(id integer primary key,segment text default 'old',owner text references work_system_ref.members(id) on delete set null)`;
      await c`insert into public.customers values(1,'kept'),(2,null)`;
    });
    const calc = (alterColumn, column = "segment", local_changes = []) =>
      invoke(a, "table.alter", {
        ...addr,
        branch: base.branch,
        column,
        alterColumn,
        local_changes,
        includeTargetId: true,
      });
    const field = async () =>
      (await invoke(b, "table.describe", addr)).columns.find(
        (c) => c.name === "segment",
      );
    await assert.rejects(calc({ defaultValue: "'new'", nullable: false }), {
      code: "invalid_input",
    });
    await assert.rejects(calc({ nullable: false }, "owner"), {
      code: "invalid_input",
    });
    await assert.rejects(calc({ nullable: true }, "id"), {
      code: "invalid_input",
    });
    await assert.rejects(calc({ defaultValue: "'not an integer'" }, "id"), {
      code: "invalid_input",
    });
    const start = await field();
    assert.equal(start.nullable, true);
    assert.match(start.default_value, /old/);
    const targetId = postId();
    const record = (calc, seq) => {
      const { branch, ...change } = calc.changes[0];
      assert.equal(branch, base.branch);
      return {
        ...change,
        id: postId(),
        seq,
        targetId,
        version: 1,
        recordedAt: new Date().toISOString(),
        recordedBy: a.id,
        recordedAgent: null,
      };
    };
    const first = record(await calc({ defaultValue: "'new'" }), 1);
    assert.equal(first.after.column.nullable, true);
    const create = async (changes) => {
      const id = postId();
      await invoke(a, "pullRequest.createData", {
        id,
        parentThreadId: base.branch,
        visibility: "public",
        body: "Approve column settings",
        pull_request: { draft: false, data_changes: changes },
      });
      return id;
    };
    const id = await create([first]);
    await approve(ctx, id, 1);
    await db.$client`update public.customers set segment='fixed' where id=2`;
    const calculated = await calc({ nullable: false });
    assert.equal(calculated.changes[0].targetId, targetId);
    const second = record(calculated, 2);
    assert.deepEqual(second.before, first.after);
    await invoke(a, "pullRequest.addDataChanges", {
      pullRequestId: id,
      expectedDataVersion: 1,
      requestId: postId(),
      dataChanges: [second],
    });
    const merge = (pullRequestId = id, expectedDataVersion = 2) =>
      invoke(b, "pullRequest.merge", { pullRequestId, expectedDataVersion });
    await assert.rejects(merge(), { code: "not_mergeable" });
    await approve(ctx, id, 2);
    const diff = { ...addr, pullRequestId: id };
    assert.deepEqual((await invoke(b, "dataDiff.get", diff)).changes, []);
    assert.deepEqual(
      (
        await invoke(b, "dataDiff.get", {
          ...diff,
          includeColumnAlterations: true,
        })
      ).changes,
      [first, second],
    );
    await db.$client`insert into public.customers values(3,null)`;
    assert.equal(
      (await invoke(b, "pullRequest.checkData", { pullRequestId: id }))
        .databases[0].targets[0].conflictCount,
      1,
    );
    await assert.rejects(merge(), { code: "not_mergeable" });
    assert.deepEqual(await field(), start);
    assert.equal((await invoke(b, "dataHistory.list", addr)).items.length, 0);
    await db.$client`delete from public.customers where id=3`;
    const [receipt, retry] = await Promise.all([merge(), merge()]);
    assert.deepEqual(retry, receipt);
    const history = await invoke(b, "dataHistory.get", {
      rdb: base.rdb,
      id: receipt.applyId,
    });
    assert.deepEqual(history.changes, [first, second]);
    assert.equal((await invoke(b, "dataHistory.list", addr)).items.length, 1);
    assert.equal((await field()).nullable, false);
    await db.$client`insert into public.customers(id) values(4)`;
    const read = async () =>
      (
        await invoke(b, "table.rows", {
          ...addr,
          sort: { column: "id", direction: "asc" },
        })
      ).rows.map((r) => r.values.segment);
    assert.deepEqual(await read(), ["kept", "fixed", "new"]);
    await invoke(a, "projects.issue.update", {
      threadId: base.branch,
      status: "todo",
    });
    const clear = record(await calc({ defaultValue: "", nullable: true }), 1);
    assert.equal(clear.after.column.defaultValue, null);
    const next = await create([clear]);
    await approve(ctx, next, 1);
    await merge(next, 1);
    await db.$client`insert into public.customers(id) values(5)`;
    assert.deepEqual(await read(), ["kept", "fixed", "new", null]);
    assert.equal((await field()).default_value, null);
  }));

test("DE-07 an approved column addition backfills existing customers exactly once", async (t) =>
  withBranch(t, async (ctx) => {
    const { a, b, base, db, invoke } = ctx;
    const addr = { rdb: base.rdb, schema: base.schema, table: "customers" };
    await db.$client.begin(async (c) => {
      await c`set local role ws_sql_writer`;
      await c`create table public.customers (id integer primary key)`;
      await c`insert into public.customers values (1),(2)`;
      await c`create table public.segments(code text primary key)`;
      await c`insert into public.segments values ('smb')`;
      await c`create table public.numbered(id integer primary key)`;
      await c`insert into public.numbered values(1),(2)`;
    });
    const calculate = (addColumn, local_changes = []) =>
      invoke(a, "table.alter", {
        ...addr,
        branch: base.branch,
        local_changes,
        addColumn,
        includeTargetId: true,
      });
    for (const column of [
      { name: "segment", type: "text", nullable: false },
      { name: "segment", type: "text", defaultValue: "NULL", nullable: false },
      { name: "id", type: "integer" },
      { name: "segment", type: "text", unique: true, defaultValue: "'same'" },
      {
        name: "owner",
        type: "text",
        defaultValue: "'missing'",
        references: {
          schema: "work_system",
          table: "members",
          column: "id",
          onDelete: "SET NULL",
        },
      },
      {
        name: "owner",
        type: "text",
        references: {
          schema: "work_system",
          table: "members",
          column: "id",
          onDelete: "RESTRICT",
        },
      },
    ])
      await assert.rejects(calculate(column), { code: "invalid_input" });
    await db.$client`insert into public.customers values (3)`;
    // SQL-created tables join lifetime tracking on the next server pass.
    const generated = () =>
      calculate({
        name: "number",
        type: "integer",
        defaultValue: "generated by default as identity",
        references: {
          schema: "public",
          table: "numbered",
          column: "id",
          onDelete: "RESTRICT",
        },
      });
    await assert.rejects(generated(), { code: "conflict" });
    const pass = await trackOriginalTables(db.$client);
    assert.equal(pass.skipped.failed, 0);
    assert.ok(pass.tracked > 0);
    await assert.rejects(generated(), { code: "invalid_input" });
    await db.$client`delete from public.customers where id=3`;
    const targetId = postId();
    const record = async (col, previous = []) => {
      const {
        changes: [{ branch, ...change }],
      } = await calculate(col, previous);
      assert.equal(branch, base.branch);
      assert.equal(change.before.column, null);
      if (previous.length) assert.equal(change.targetId, targetId);
      return {
        ...change,
        id: postId(),
        targetId,
        seq: previous.length + 1,
        version: 1,
        recordedAt: new Date().toISOString(),
        recordedBy: a.id,
        recordedAgent: null,
      };
    };
    const segment = await record({
      name: "segment",
      type: "text",
      nullable: false,
      defaultValue: "'smb'",
      references: {
        schema: "public",
        table: "segments",
        column: "code",
        onDelete: "RESTRICT",
      },
    });
    const owner = await record(
      {
        name: "owner",
        type: "text",
        references: {
          schema: "work_system",
          table: "members",
          column: "id",
          onDelete: "SET NULL",
        },
      },
      [segment],
    );
    const assigned = await record(
      {
        name: "assigned",
        type: "text",
        defaultValue: `'${a.id}'`,
        references: {
          schema: "work_system",
          table: "members",
          column: "id",
          onDelete: "SET NULL",
        },
      },
      [segment, owner],
    );
    const changes = [segment, owner, assigned];
    const id = postId();
    await invoke(a, "pullRequest.createData", {
      id,
      parentThreadId: base.branch,
      body: "Add segment and owner",
      visibility: "public",
      pull_request: { draft: false, data_changes: changes },
    });
    const diff = { ...addr, pullRequestId: id };
    assert.deepEqual((await invoke(b, "dataDiff.get", diff)).changes, []);
    assert.deepEqual(
      (await invoke(b, "dataDiff.get", { ...diff, includeColumnAdds: true }))
        .changes,
      changes,
    );
    const read = async () =>
      (
        await invoke(b, "table.rows", {
          ...addr,
          sort: { column: "id", direction: "asc" },
        })
      ).rows.map((r) => r.values);
    assert.deepEqual(await read(), [{ id: "1" }, { id: "2" }]);
    const merge = () =>
      invoke(b, "pullRequest.merge", {
        pullRequestId: id,
        expectedDataVersion: 1,
      });
    await assert.rejects(merge(), { code: "not_mergeable" });
    await approve(ctx, id, 1);
    await db.$client`alter table public.customers add column segment integer default 9`;
    const counts = async () =>
      (
        await invoke(b, "pullRequest.checkData", { pullRequestId: id })
      ).databases[0].targets.map((t) => t.conflictCount);
    assert.ok((await counts()).some((n) => n > 0));
    await assert.rejects(merge(), { code: "not_mergeable" });
    assert.equal((await read())[0].segment, "9");
    assert.equal((await invoke(b, "dataHistory.list", addr)).items.length, 0);
    await db.$client`alter table public.customers drop column segment`;
    const previews = t.mock.method(ctx.overlay, "preview");
    assert.deepEqual(await counts(), [0]);
    assert.equal(previews.mock.callCount(), 1);
    previews.mock.restore();
    await invoke(b, "rdb.leave", { rdbId: base.rdb });
    await assert.rejects(merge(), { code: "forbidden" });
    await invoke(b, "rdb.join", { rdbId: base.rdb });
    const [first, second] = await Promise.all([merge(), merge()]);
    assert.deepEqual(second, first);
    assert.deepEqual(await merge(), first);
    assert.deepEqual(await read(), [
      { id: "1", segment: "smb", owner: null, assigned: a.id },
      { id: "2", segment: "smb", owner: null, assigned: a.id },
    ]);
    assert.deepEqual(
      (await invoke(b, "dataHistory.get", { rdb: base.rdb, id: first.applyId }))
        .changes,
      changes,
    );
    assert.deepEqual(
      (await invoke(b, "dataHistory.list", addr)).items.map((i) => i.id),
      [first.applyId],
    );
  }));

test("DE-07 column backfill uses the Issue row sequence before approval", async (t) =>
  withBranch(t, async (ctx) => {
    const { a, b, base, invoke } = ctx;
    await ctx.edit("1");
    const { changes: rows } = await ctx.snapshot();
    const input = {
      ...base,
      addColumn: { name: "segment", type: "text", nullable: false },
    };
    await assert.rejects(
      invoke(a, "table.alter", { ...input, local_changes: [] }),
      { code: "invalid_input" },
    );
    const {
      changes: [{ branch, ...add }],
    } = await invoke(a, "table.alter", {
      ...input,
      local_changes: rows,
      includeTargetId: true,
    });
    assert.equal(add.targetId, rows[0].targetId);
    const changes = [
      ...rows,
      {
        ...add,
        id: postId(),
        seq: 2,
        version: 1,
        recordedAt: new Date().toISOString(),
        recordedBy: a.id,
        recordedAgent: null,
      },
    ];
    const id = postId();
    await invoke(a, "pullRequest.createData", {
      id,
      parentThreadId: branch,
      body: "Remove the old row before adding required segment",
      visibility: "public",
      pull_request: { draft: false, data_changes: changes },
    });
    const addr = { rdb: base.rdb, schema: base.schema, table: base.table };
    assert.equal(
      (await invoke(b, "table.rows", addr)).rows[0].values.name,
      "Existing",
    );
    await approve(ctx, id, 1);
    assert.equal(
      (await invoke(b, "pullRequest.checkData", { pullRequestId: id }))
        .databases[0].targets[0].conflictCount,
      0,
    );
    const result = await invoke(b, "pullRequest.merge", {
      pullRequestId: id,
      expectedDataVersion: 1,
    });
    assert.deepEqual(
      (
        await invoke(b, "dataHistory.get", {
          rdb: base.rdb,
          id: result.applyId,
        })
      ).changes,
      changes,
    );
    assert.deepEqual((await invoke(b, "table.rows", addr)).rows, []);
    assert.equal(
      (
        await ctx.db
          .$client`select attnotnull from pg_attribute where attrelid='public.people'::regclass and attname='segment'`
      )[0].attnotnull,
      true,
    );
  }));

test("DE-07 column backfill verifies product references for the actual merger", async (t) =>
  withBranch(t, async (ctx) => {
    const { a, b, base, invoke } = ctx;
    const hidden = postId(),
      id = postId();
    await invoke(a, "thread.create", {
      id: hidden,
      parentThreadId: base.branch,
      visibility: "private",
      body: "Private reference",
    });
    const preview = (who, value) =>
      invoke(who, "table.alter", {
        ...base,
        local_changes: [],
        addColumn: {
          name: "discussion",
          type: "text",
          defaultValue: `'${value}'`,
          references: {
            schema: "work_system",
            table: "threads",
            column: "id",
            onDelete: "SET NULL",
          },
        },
      });
    const error = { code: "invalid_input" };
    await assert.rejects(preview(b, hidden), error);
    await assert.rejects(preview(b, postId()), error);
    const {
      changes: [{ branch, ...calculated }],
    } = await preview(a, hidden);
    const change = {
      ...calculated,
      id: postId(),
      targetId: postId(),
      seq: 1,
      version: 1,
      recordedAt: new Date().toISOString(),
      recordedBy: a.id,
      recordedAgent: null,
    };
    await invoke(a, "pullRequest.createData", {
      id,
      parentThreadId: branch,
      body: "Add reference",
      visibility: "public",
      pull_request: { draft: false, data_changes: [change] },
    });
    await approve(ctx, id, 1);
    const merge = (who) =>
      invoke(who, "pullRequest.merge", {
        pullRequestId: id,
        expectedDataVersion: 1,
      });
    await assert.rejects(merge(b), { code: "not_mergeable" });
    assert.equal(
      (await invoke(b, "dataHistory.list", { rdb: base.rdb })).items.length,
      0,
    );
    const addr = { rdb: base.rdb, schema: base.schema, table: base.table };
    assert.equal(
      (await invoke(b, "table.rows", addr)).rows[0].values.discussion,
      undefined,
    );
    const merged = await merge(a);
    assert.deepEqual(
      (
        await invoke(a, "dataHistory.get", {
          rdb: base.rdb,
          id: merged.applyId,
        })
      ).changes,
      [change],
    );
    assert.equal(
      (await invoke(a, "table.rows", addr)).rows[0].values.discussion,
      hidden,
    );
  }));

test("DE-07 approved table and column renames preserve the OID, channel and pinned row", async (t) =>
  withBranch(t, async (ctx) => {
    const { a, b, base, relationOid, db, invoke } = ctx;
    const addr = { rdb: base.rdb, schema: base.schema, table: base.table };
    const newName = "Active People",
      newAddr = { ...addr, table: newName };
    const anchor = { columns: [{ name: "id", type: "int8" }], values: ["1"] };
    const root = await invoke(a, "thread.create", {
      id: postId(),
      body: "Preserve this pin",
      data_channel: addr,
      row_anchor: anchor,
    });
    const preview = (name, extra) =>
      invoke(a, name, { ...base, local_changes: [], ...extra });
    const {
      changes: [{ branch, ...rename }],
    } = await preview("table.rename", { newName });
    assert.equal(branch, base.branch);
    assert.equal(rename.before.name, base.table);
    assert.equal(rename.before.relationOid, relationOid);
    assert.equal(rename.after.name, newName);
    const record = (change, seq) => ({
      ...change,
      id: postId(),
      targetId: postId(),
      seq,
      version: 1,
      recordedBy: a.id,
      recordedAgent: null,
      recordedAt: new Date().toISOString(),
    });
    const first = record(rename, 1),
      id = postId();
    await invoke(a, "pullRequest.createData", {
      id,
      parentThreadId: branch,
      body: "Rename table and column",
      visibility: "public",
      pull_request: { draft: false, data_changes: [first] },
    });
    const diff = (table) =>
      invoke(b, "dataDiff.get", {
        pullRequestId: id,
        ...addr,
        table,
        includeRenames: true,
      });
    assert.deepEqual((await diff(base.table)).changes, [first]);
    await approve(ctx, id, 1);
    const {
      changes: [{ branch: secondBranch, ...column }],
    } = await preview("table.alter", {
      table: newName,
      column: "name",
      includeTargetId: true,
      newName: "Display name",
    });
    assert.equal(secondBranch, branch);
    assert.equal(column.before.relationOid, relationOid);
    assert.ok(column.before.columnNumber > 0);
    assert.equal(column.targetId, first.targetId);
    const second = { ...record(column, 2), targetId: first.targetId };
    const add = {
      pullRequestId: id,
      expectedDataVersion: 1,
      requestId: postId(),
      dataChanges: [second],
    };
    for (const mismatch of [
      { schemaName: "other" },
      { tableName: "unrelated", name: "unrelated" },
      {
        before: { ...second.before, relationOid: relationOid + 1 },
        after: { ...second.after, relationOid: relationOid + 1 },
      },
    ]) {
      await assert.rejects(
        invoke(a, "pullRequest.addDataChanges", {
          ...add,
          requestId: postId(),
          dataChanges: [{ ...second, ...mismatch }],
        }),
        { code: "invalid_input" },
      );
    }
    assert.equal(
      (await invoke(a, "pullRequest.addDataChanges", add)).dataVersion,
      2,
    );
    assert.deepEqual((await diff(newName)).changes, [first, second]);
    const merge = () =>
      invoke(b, "pullRequest.merge", {
        pullRequestId: id,
        expectedDataVersion: 2,
      });
    await assert.rejects(merge(), { code: "not_mergeable" });
    await approve(ctx, id, 2);
    await invoke(b, "rdb.leave", { rdbId: base.rdb });
    await assert.rejects(merge(), { code: "forbidden" });
    await invoke(b, "rdb.join", { rdbId: base.rdb });
    const blocked = async () => {
      assert.ok(
        (
          await invoke(b, "pullRequest.checkData", { pullRequestId: id })
        ).databases[0].targets.some((t) => t.conflictCount > 0),
      );
      await assert.rejects(merge(), { code: "not_mergeable" });
      assert.equal(
        (await invoke(b, "dataHistory.list", { rdb: base.rdb })).items.length,
        0,
      );
    };
    await db.$client`create view public."Active People" as select 1 as id`;
    await blocked();
    await db.$client`drop view public."Active People"`;
    await db.$client`alter table public.people rename to hidden_people`;
    await db.$client.begin(async (c) => {
      await c`set local role ws_sql_writer`;
      await c`create table public.people(like public.hidden_people including all)`;
    });
    await blocked();
    await db.$client`drop table public.people`;
    await db.$client`alter table public.hidden_people rename to people`;
    await db.$client`alter table public.people add column "Display name" text`;
    await blocked();
    await db.$client`alter table public.people drop column "Display name"`;
    assert.equal(
      (
        await invoke(b, "pullRequest.checkData", { pullRequestId: id })
      ).databases[0].targets.every((t) => t.conflictCount === 0),
      true,
    );
    const result = await merge();
    assert.deepEqual(await merge(), result);
    const fresh = await invoke(b, "table.list", {
      rdb: base.rdb,
      schema: base.schema,
    });
    assert.equal(fresh.tables.find((t) => t.name === newName).oid, relationOid);
    assert.ok(!fresh.tables.some((t) => t.name === base.table));
    const rows = await invoke(b, "table.rows", newAddr);
    assert.equal(rows.rows[0].values["Display name"], "Existing");
    assert.equal(rows.rows[0].thread_count, 1);
    assert.equal(
      (await invoke(b, "dataChannel.get", newAddr)).channelId,
      root.channelId,
    );
    const pinned = await invoke(b, "thread.listInChannel", {
      channelId: root.channelId,
      row_anchor: anchor,
    });
    assert.ok(pinned.threads.some((p) => p.id === root.id));
    const history = await invoke(b, "dataHistory.get", {
      rdb: base.rdb,
      id: result.applyId,
    });
    assert.deepEqual(history.changes, [first, second]);
    assert.deepEqual(
      (await invoke(b, "dataHistory.list", newAddr)).items.map((i) => i.id),
      [result.applyId],
    );
  }));

test("DE-07 rename to a deleted table's retained channel keeps both original thread links", async (t) =>
  withBranch(t, async (ctx) => {
    const { a, b, base, db, invoke, relationOid } = ctx;
    const original = { rdb: base.rdb, schema: base.schema, table: base.table };
    const destination = { ...original, table: "former" };
    const anchor = { columns: [{ name: "id", type: "int8" }], values: ["1"] };
    await db.$client.begin(async (tx) => {
      await tx`set local role ws_sql_writer`;
      await tx`create table public.former(id bigint primary key)`;
      await tx`insert into public.former values(1)`;
    });
    const post = (data_channel, body) =>
      invoke(a, "thread.create", {
        id: postId(),
        body,
        data_channel,
        row_anchor: anchor,
      });
    const left = await post(original, "Original table thread"),
      right = await post(destination, "Retained destination thread");
    assert.notEqual(left.channelId, right.channelId);
    await db.$client`drop table public.former`;
    await invoke(a, "rdb.refreshStructure", { rdbId: base.rdb });
    const {
      changes: [{ branch, ...calc }],
    } = await invoke(a, "table.rename", {
      ...base,
      local_changes: [],
      newName: "former",
    });
    const saved = {
      ...calc,
      id: postId(),
      targetId: postId(),
      seq: 1,
      version: 1,
      recordedBy: a.id,
      recordedAgent: null,
      recordedAt: new Date().toISOString(),
    };
    const id = postId();
    await invoke(a, "pullRequest.createData", {
      id,
      parentThreadId: branch,
      body: "Reuse the destination name",
      visibility: "public",
      pull_request: { draft: false, data_changes: [saved] },
    });
    await approve(ctx, id, 1);
    await invoke(b, "pullRequest.merge", {
      pullRequestId: id,
      expectedDataVersion: 1,
    });
    await invoke(b, "rdb.refreshStructure", { rdbId: base.rdb });
    assert.equal(
      (
        await invoke(b, "table.list", { rdb: base.rdb, schema: base.schema })
      ).tables.find((t) => t.name === "former").oid,
      relationOid,
    );
    assert.equal(
      (await invoke(b, "dataChannel.get", destination)).channelId,
      right.channelId,
    );
    assert.equal(
      (await invoke(b, "dataChannel.get", original)).channelId,
      left.channelId,
    );
    for (const p of [left, right]) {
      const read = await invoke(b, "thread.get", { threadId: p.id });
      assert.equal(read.thread.channelId, p.channelId);
      assert.deepEqual(read.thread.row_anchor, anchor);
      const list = await invoke(b, "thread.listInChannel", {
        channelId: p.channelId,
        row_anchor: anchor,
      });
      assert.deepEqual(
        list.threads.map((t) => t.id),
        [p.id],
      );
    }
    assert.equal(
      (await invoke(b, "table.rows", destination)).rows[0].thread_count,
      1,
    );
  }));

test("DE-07 a table recreated at its channel name follows the first product rename before refresh", async (t) =>
  withBranch(t, async (ctx) => {
    const { a, b, base, db, invoke } = ctx;
    const create = () =>
      db.$client.begin(async (tx) => {
        await tx`set local role ws_sql_writer`;
        await tx`create table public.mailing(id int primary key)`;
      });
    await create();
    const addr = { rdb: base.rdb, schema: base.schema, table: "mailing" };
    const root = await invoke(a, "thread.create", {
      data_channel: addr,
      body: "Retained discussion",
    });
    await db.$client`drop table public.mailing`;
    await invoke(a, "rdb.refreshStructure", { rdbId: base.rdb });
    await create();
    const {
      changes: [{ branch, ...calc }],
    } = await invoke(a, "table.rename", {
      ...base,
      ...addr,
      newName: "contacts",
      local_changes: [],
    });
    const id = postId(),
      change = {
        ...calc,
        id: postId(),
        targetId: postId(),
        seq: 1,
        version: 1,
        recordedBy: a.id,
        recordedAgent: null,
        recordedAt: new Date().toISOString(),
      };
    await invoke(a, "pullRequest.createData", {
      id,
      parentThreadId: branch,
      body: "Retain the discussion",
      visibility: "public",
      pull_request: { draft: false, data_changes: [change] },
    });
    await approve(ctx, id, 1);
    await invoke(b, "pullRequest.merge", {
      pullRequestId: id,
      expectedDataVersion: 1,
    });
    assert.equal(
      (await invoke(b, "dataChannel.get", { ...addr, table: "contacts" }))
        .channelId,
      root.channelId,
    );
    assert.equal(
      (await invoke(b, "thread.get", { threadId: root.id })).thread.channelId,
      root.channelId,
    );
  }));

test("DE-07 a partition column rename follows only the reviewed hierarchy", async (t) =>
  withBranch(t, async (ctx) => {
    const { a, b, base, db, invoke } = ctx;
    await db.$client.begin(async (tx) => {
      await tx`set local role ws_sql_writer`;
      await tx`create table public.orders(id int, note text) partition by range (id)`;
      await tx`create table public.orders_first partition of public.orders for values from (1) to (10)`;
      await tx`insert into public.orders values(1,'reviewed')`;
    });
    const {
      changes: [{ branch, ...calc }],
    } = await invoke(a, "table.alter", {
      ...base,
      table: "orders",
      column: "note",
      newName: "label",
      local_changes: [],
    });
    const id = postId(),
      change = {
        ...calc,
        id: postId(),
        targetId: postId(),
        seq: 1,
        version: 1,
        recordedBy: a.id,
        recordedAgent: null,
        recordedAt: new Date().toISOString(),
      };
    await invoke(a, "pullRequest.createData", {
      id,
      parentThreadId: branch,
      body: "Rename inherited column",
      visibility: "public",
      pull_request: { draft: false, data_changes: [change] },
    });
    await approve(ctx, id, 1);
    const merge = () =>
      invoke(b, "pullRequest.merge", {
        pullRequestId: id,
        expectedDataVersion: 1,
      });
    await db.$client.begin(async (tx) => {
      await tx`set local role ws_sql_writer`;
      await tx`create table public.orders_next partition of public.orders for values from (10) to (20)`;
    });
    await assert.rejects(merge(), { code: "not_mergeable" });
    await db.$client`drop table public.orders_next`;
    const receipt = await merge();
    assert.deepEqual(await merge(), receipt);
    const rows = await invoke(b, "table.rows", {
      rdb: base.rdb,
      schema: base.schema,
      table: "orders_first",
    });
    assert.equal(rows.rows[0].values.label, "reviewed");
  }));

test("DB-06/13 Issue inserts use current signed product references at preview and merge", async (t) =>
  withBranch(t, async (ctx) => {
    const { a, b, base, db, invoke, command, scope, snapshot } = ctx;
    const target = { ...base, table: "referenced_issue_rows" };
    const fkError = {
      code: "sql_error",
      message: "The referenced row does not exist.",
      status: 400,
    };
    const shared = postId();
    const hidden = postId();
    for (const [id, visibility] of [
      [shared, "public"],
      [hidden, "private"],
    ])
      await invoke(a, "thread.create", {
        id,
        visibility,
        parentThreadId: base.branch,
        body: id === shared ? "Shared reference" : "Private reference",
      });
    const [definition] = (
      await invoke(a, "table.create", {
        ...target,
        local_changes: [],
        columns: [
          { name: "id", type: "integer", primaryKey: true },
          {
            name: "conversation",
            type: "text",
            references: {
              schema: "work_system",
              table: "threads",
              column: "id",
              onDelete: "SET NULL",
            },
          },
        ],
      })
    ).changes;
    const record = async (changes) =>
      command("local.data.record", {
        ...scope,
        requestId: postId(),
        baseHash: (await snapshot()).hash,
        changes,
      });
    await record([definition]);
    const [create] = (await snapshot()).changes;
    const createdTable = {
      id: create.id,
      version: create.version,
      targetId: create.targetId,
    };
    const preview = (who, conversation, local_changes) =>
      invoke(who, "row.insert", {
        ...target,
        createdTable,
        local_changes,
        values: { id: who === a ? "1" : "2", conversation },
      });
    const original = () =>
      invoke(b, "table.rows", {
        rdb: base.rdb,
        schema: base.schema,
        table: target.table,
      });
    const history = () =>
      invoke(b, "dataHistory.list", {
        rdb: base.rdb,
        schema: base.schema,
        table: target.table,
      });
    const draft = await snapshot();
    const accepted = await preview(a, shared, draft.changes);
    assert.equal(accepted.changes[0].after.conversation.text, shared);
    assert.equal(
      (await preview(a, hidden, draft.changes)).changes[0].after.conversation
        .text,
      hidden,
    );
    await assert.rejects(preview(a, randomUUID(), draft.changes), fkError);
    assert.deepEqual(await snapshot(), draft);
    await assert.rejects(original(), { code: "not_found" });
    assert.deepEqual((await history()).items, []);
    await record(accepted.changes);
    const recorded = await snapshot();
    const markDeleted = (deletedAt) =>
      db.update(threads).set({ deletedAt }).where(eq(threads.id, shared));
    const upload = () =>
      command("local.data.upload", {
        ...scope,
        baseHash: recorded.hash,
        targetIds: [create.targetId],
        destination: "create_pull_request",
        body: "Review a product reference",
        draft: false,
      });
    await markDeleted(new Date().toISOString());
    await assert.rejects(upload(), fkError);
    assert.deepEqual((await snapshot()).changes, recorded.changes);
    await markDeleted(null);
    const { requestId: id } = await upload();
    assert.deepEqual((await snapshot()).changes, []);
    const branch = (who) =>
      invoke(who, "table.rows", { ...target, createdTable });
    assert.deepEqual((await branch(b)).rows[0].references.conversation, {
      state: "visible",
      kind: "thread",
      id: shared,
      label: "Shared reference",
    });
    await assert.rejects(preview(b, hidden, []), fkError);
    await assert.rejects(preview(b, randomUUID(), []), fkError);
    assert.equal(
      (await preview(b, shared, [])).changes[0].after.conversation.text,
      shared,
    );
    await approve(ctx, id, 1);
    const merge = () =>
      invoke(b, "pullRequest.merge", {
        pullRequestId: id,
        expectedDataVersion: 1,
      });
    const check = () =>
      invoke(b, "pullRequest.checkData", { pullRequestId: id });
    const verifyBlocked = async () => {
      await assert.rejects(invoke(b, "thread.get", { threadId: shared }), {
        code: "not_found",
      });
      assert.deepEqual((await branch(b)).rows[0].references.conversation, {
        state: "restricted",
      });
      assert.equal((await check()).mergeBlock.code, "conflicts");
      await assert.rejects(merge(), fkError);
      await assert.rejects(original(), { code: "not_found" });
      assert.deepEqual((await history()).items, []);
      assert.deepEqual((await snapshot()).changes, []);
    };
    const flag = (isPrivate) =>
      db.update(threads).set({ isPrivate }).where(eq(threads.id, shared));
    await flag(true);
    await verifyBlocked();
    await flag(false);
    await db
      .update(threads)
      .set({ deletedAt: new Date().toISOString() })
      .where(eq(threads.id, shared));
    await verifyBlocked();
    await db
      .update(threads)
      .set({ deletedAt: null })
      .where(eq(threads.id, shared));
    assert.equal((await check()).mergeBlock, null);
    const applied = await merge();
    assert.deepEqual(await merge(), applied);
    assert.equal((await original()).rows[0].values.conversation, shared);
    assert.deepEqual(
      (await history()).items.map(({ id }) => id),
      [applied.applyId],
    );
    assert.deepEqual((await snapshot()).changes, []);
  }));

test("08 2.3 edits and deletes the witnessed local INSERT before its Issue table exists", async (t) =>
  withBranch(t, async (ctx) => {
    const { a, b, base, invoke, command, scope, snapshot } = ctx;
    const target = { ...base, table: "editable_issue_rows" };
    const [definition] = (
      await invoke(a, "table.create", {
        ...target,
        local_changes: [],
        columns: [
          { name: "id", type: "integer", primaryKey: true },
          { name: "name", type: "text", nullable: false },
        ],
      })
    ).changes;
    const record = async ({ changes }) =>
      command("local.data.record", {
        ...scope,
        requestId: postId(),
        baseHash: (await snapshot()).hash,
        changes,
      });
    await record({ changes: [definition] });
    const [create] = (await snapshot()).changes;
    const createdTable = {
      id: create.id,
      version: create.version,
      targetId: create.targetId,
    };
    const input = async (fields = {}) => ({
      ...target,
      createdTable,
      local_changes: (await snapshot()).changes,
      ...fields,
    });
    const insert = async (id, name) =>
      record(
        await invoke(a, "row.insert", await input({ values: { id, name } })),
      );
    await insert("2", "Delete");
    await insert("1", "Edit");
    const sort = { column: "id", direction: "asc" };
    const page = (fields = {}) =>
      input({ sort, ...fields }).then((i) => invoke(a, "table.rows", i));
    const first = await page({ limit: 1 });
    const second = await page({ limit: 1, cursor: first.next_cursor });
    assert.deepEqual(
      [first.rows[0].values.id, second.rows[0].values.id],
      ["1", "2"],
    );
    const select = async (row_key) =>
      invoke(a, "row.beginEdit", await input({ row_key }));
    const initial = (await snapshot()).changes;
    const changeId = (id) =>
      initial.find((c) => c.op === "insert" && c.after.id.text === id).id;
    const editKey = first.rows[0].rowKey;
    const deleteKey = second.rows[0].rowKey;
    const observed = await select(editKey);
    assert.deepEqual(observed, {
      insertChangeId: changeId("1"),
      before: {
        id: { type: "int4", text: "1" },
        name: { type: "text", text: "Edit" },
      },
    });
    const update = async (identity) =>
      invoke(
        a,
        "row.update",
        await input({
          row_key: editKey,
          ...identity,
          values: { id: "3", name: "Edited" },
        }),
      );
    await assert.rejects(
      update({ ...observed, insertChangeId: changeId("2") }),
      { code: "conflict" },
    );
    const updated = await update(observed);
    assert.deepEqual(updated.changes[0].createdTable, createdTable);
    assert.equal(Object.hasOwn(updated.changes[0], "relationOid"), false);
    await record(updated);
    await assert.rejects(update(observed), { code: "conflict" });
    const folded = (await snapshot()).changes.find(
      (c) => c.id === changeId("1"),
    );
    assert.equal(folded.op, "insert");
    assert.equal(folded.version, 2);
    assert.deepEqual(folded.after, {
      id: { type: "int4", text: "3" },
      name: { type: "text", text: "Edited" },
    });
    const remove = async (identity) =>
      invoke(
        a,
        "row.delete",
        await input({
          row_key: deleteKey,
          ...identity,
        }),
      );
    const deleted = await select(deleteKey);
    assert.equal(deleted.insertChangeId, changeId("2"));
    await record(await remove(deleted));
    assert.deepEqual(
      (await page()).rows.map((r) => r.values),
      [{ id: "3", name: "Edited" }],
    );
    await insert("2", "Delete");
    const replacement = await select(deleteKey);
    assert.notEqual(replacement.insertChangeId, deleted.insertChangeId);
    await assert.rejects(remove(deleted), { code: "conflict" });
    await record(await remove(replacement));
    await ctx.restart();
    const saved = await snapshot();
    assert.deepEqual(saved.changes, [create, folded]);
    const original = () =>
      invoke(b, "table.rows", {
        rdb: target.rdb,
        schema: target.schema,
        table: target.table,
      });
    await assert.rejects(original(), { code: "not_found" });
    const { requestId } = await command("local.data.upload", {
      ...scope,
      baseHash: saved.hash,
      targetIds: [create.targetId],
      destination: "create_pull_request",
      body: "Review edited new table rows",
      draft: false,
    });
    await assert.rejects(original(), { code: "not_found" });
    await approve(ctx, requestId, 1);
    const receipt = await invoke(b, "pullRequest.merge", {
      pullRequestId: requestId,
      expectedDataVersion: 1,
    });
    assert.deepEqual(
      (await original()).rows.map((r) => r.values),
      [{ id: "3", name: "Edited" }],
    );
    const history = await invoke(b, "dataHistory.get", {
      rdb: target.rdb,
      id: receipt.applyId,
    });
    assert.deepEqual(
      history.changes
        .filter((c) => c.op === "insert")
        .map(({ id, version }) => ({ id, version })),
      [{ id: folded.id, version: folded.version }],
    );
  }));

test("MT-05/06 queries saved Metrics on the viewer's Issue and device rows", async (t) => {
  await withBranch(
    t,
    async ({ a, b, base, db, scope, invoke, snapshot, command }) => {
      const { rdb, branch } = base;
      const source =
        "base_sql: SELECT id, name FROM public.people\ndimensions:\n  person: name\nmetrics:\n  ids:\n    sql: sum(id)";
      await db.$client`insert into work_system_internal.metric_views(id,workspace_id,rdb_id,name,yaml) values (${randomUUID()},${rdb},${rdb},'People',${source})`;
      const query = (who, extra = {}) =>
        invoke(who, "metric.query", {
          rdb,
          branch,
          local_changes: [],
          metrics: ["ids"],
          query_id: postId(),
          ...extra,
        });
      assert.deepEqual((await query(b)).rows, [["1"]]);
      const initial = await snapshot();
      const add = await invoke(a, "row.insert", {
        ...base,
        local_changes: [],
        values: { name: "Draft" },
      });
      await command("local.data.record", {
        ...scope,
        baseHash: initial.hash,
        requestId: postId(),
        changes: add.changes,
      });
      const local = await snapshot();
      const own = await query(a, { local_changes: local.changes });
      assert.deepEqual(own.rows, [["3"]]);
      assert.match(own.sql, /sum\(id\)/);
      assert.deepEqual((await query(b)).rows, [["1"]]);
      await command("local.data.upload", {
        ...scope,
        baseHash: local.hash,
        targetIds: [local.changes[0].targetId],
        destination: "create_pull_request",
        body: "Metric branch",
        draft: false,
      });
      assert.deepEqual((await query(b)).rows, [["3"]]);
      assert.deepEqual((await query(a, { branch: "original" })).rows, [["1"]]);
      const grouped = await query(a, { dimensions: ["person"], limit: 1 });
      assert.equal(grouped.rows.length, 1);
      assert.equal(grouped.truncated, true);
      const query_id = postId();
      await invoke(b, "data.cancel", { query_id });
      await assert.rejects(query(b, { query_id }), { code: "query_cancelled" });
      assert.deepEqual((await query(a, { query_id })).rows, [["3"]]);
      await db.$client`update work_system_internal.projects set visibility='private'`;
      await db.delete(projectMembers).where(eq(projectMembers.userId, b.id));
      await assert.rejects(query(b), { code: "not_found" });
      assert.deepEqual((await query(b, { branch: "original" })).rows, [["1"]]);
    },
  );
});

test("08 10.5 finds sales revenue on the Agent run’s data branch and records its SQL", (t) =>
  checkMetricChannelAgent(t, (run) => withBranch(t, run)));

async function retainedColumnReview(ctx, flags = { includeColumnDrops: true }) {
  const { a, b, base, invoke } = ctx;
  const addr = { rdb: base.rdb, schema: "public", table: "customers" };
  const proposal = () =>
    invoke(a, "table.alter", {
      ...addr,
      branch: base.branch,
      local_changes: [],
      dropColumn: "segment",
    });
  async function submit(out) {
    const { branch, ...calculation } = out.changes[0];
    assert.equal(branch, base.branch);
    const change = {
      ...calculation,
      id: postId(),
      targetId: postId(),
      seq: 1,
      version: 1,
      recordedBy: a.id,
      recordedAgent: null,
      recordedAt: new Date().toISOString(),
    };
    const id = postId();
    await invoke(a, "pullRequest.createData", {
      id,
      parentThreadId: branch,
      visibility: "public",
      body: "Review customer segment",
      pull_request: { draft: false, data_changes: [change] },
    });
    const diff = await invoke(b, "dataDiff.get", {
      ...addr,
      pullRequestId: id,
      ...flags,
    });
    assert.deepEqual(diff.changes, [change]);
    await approve(ctx, id, 1);
    return {
      change,
      id,
      merge: () =>
        invoke(b, "pullRequest.merge", {
          pullRequestId: id,
          expectedDataVersion: 1,
        }),
    };
  }
  const revert = (id) =>
    invoke(a, "dataHistory.revert", {
      id,
      branch: base.branch,
      local_changes: [],
      ...flags,
    });
  const reopen = () =>
    invoke(a, "projects.issue.update", {
      threadId: base.branch,
      status: "todo",
    });
  return { addr, proposal, submit, revert, reopen };
}

test("DV-20 retained column values survive review, replay and a separate DH-03 merge", async (t) =>
  withBranch(t, async (ctx) => {
    const { db, b, invoke, base } = ctx,
      { addr, proposal, submit, revert, reopen } =
        await retainedColumnReview(ctx);
    await db.$client.begin(async (c) => {
      await c`set local role ws_sql_writer`;
      await c`create table public.customers(id integer primary key, segment text default 'new')`;
      await c`insert into public.customers values(2,null),(1,'gold')`;
    });
    const calculated = await proposal();
    const prices = async () =>
      Array.from(
        await db.$client`select segment from public.customers order by id`,
        (r) => r.segment,
      );
    assert.deepEqual(await prices(), ["gold", null]);
    assert.deepEqual(calculated.changes[0].keptValues, {
      kind: "rows",
      rows: [
        {
          schemaName: "public",
          tableName: "customers",
          primaryKey: { id: "1" },
          values: { segment: "gold" },
        },
        {
          schemaName: "public",
          tableName: "customers",
          primaryKey: { id: "2" },
          values: { segment: null },
        },
      ],
    });
    const drop = await submit(calculated);
    assert.deepEqual(await prices(), ["gold", null]);
    const removed = await drop.merge();
    assert.deepEqual(await drop.merge(), removed);
    const describes = async () =>
      (await invoke(b, "table.describe", addr)).columns.some(
        (c) => c.name === "segment",
      );
    assert.equal(await describes(), false);
    await reopen();
    const inverse = await revert(removed.applyId);
    assert.deepEqual(inverse.conflicts, []);
    const undo = await submit(inverse);
    assert.equal(await describes(), false);
    const restored = await undo.merge();
    assert.deepEqual(await undo.merge(), restored);
    assert.deepEqual(await prices(), ["gold", null]);
    await db.$client`insert into public.customers(id) values(3)`;
    assert.deepEqual(await prices(), ["gold", null, "new"]);
    assert.equal((await invoke(b, "dataHistory.list", addr)).items.length, 2);
    assert.equal(
      (
        await invoke(b, "dataHistory.get", {
          id: removed.applyId,
          rdb: base.rdb,
        })
      ).changes[0].id,
      drop.change.id,
    );
  }));

test("DV-20 retained column limit and replacement of approved original", async (t) =>
  withBranch(t, async (ctx) => {
    const { db, b, invoke } = ctx,
      { addr, proposal, submit, reopen, revert } =
        await retainedColumnReview(ctx);
    await db.$client.begin(async (c) => {
      await c`set local role ws_sql_writer`;
      await c`create table public.customers(id int primary key, segment text)`;
      await c`insert into public.customers select n,'sample' from generate_series(1,10000)n`;
    });
    const atLimit = await proposal();
    assert.equal(atLimit.changes[0].keptValues.rows.length, 10000);
    await db.$client`insert into public.customers values(10001,'last')`;
    const large = await proposal();
    assert.deepEqual(large.changes[0].keptValues, {
      kind: "not_kept",
      rowCount: 10001,
    });
    assert.deepEqual(large.changes[0].before.versions, []);
    const pr = await submit(large);
    await db.$client`alter table public.customers rename to previous_customers`;
    await db.$client.begin(async (c) => {
      await c`set local role ws_sql_writer`;
      await c`create table public.customers(like public.previous_customers including all)`;
    });
    await assert.rejects(pr.merge(), { code: "not_mergeable" });
    await db.$client`drop table public.customers`;
    await db.$client`alter table public.previous_customers rename to customers`;
    const merged = await pr.merge();
    assert.deepEqual(await pr.merge(), merged);
    await reopen();
    await assert.rejects(revert(merged.applyId), { code: "conflict" });
    assert.equal((await invoke(b, "dataHistory.list", addr)).items.length, 1);
  }));

test("DV-20 retained column rejects a value changed after approval", async (t) =>
  withBranch(t, async (ctx) => {
    const { db, b, invoke } = ctx,
      { addr, proposal, submit } = await retainedColumnReview(ctx);
    await db.$client.begin(async (c) => {
      await c`set local role ws_sql_writer`;
      await c`create table public.customers(id integer primary key,segment text)`;
      await c`insert into public.customers values(1,'gold')`;
    });
    const pr = await submit(await proposal());
    await db.$client`update public.customers set segment='silver' where id=1`;
    assert.ok(
      (await invoke(b, "pullRequest.checkData", { pullRequestId: pr.id }))
        .databases[0].targets[0].conflictCount > 0,
    );
    await assert.rejects(pr.merge(), { code: "not_mergeable" });
    assert.equal(
      (await db.$client`select segment from public.customers`)[0].segment,
      "silver",
    );
    assert.equal((await invoke(b, "dataHistory.list", addr)).items.length, 0);
  }));

test("DH-03 retained column preserves a same-key replacement during reversal", async (t) =>
  withBranch(t, async (ctx) => {
    const { db } = ctx,
      { proposal, submit, reopen, revert } = await retainedColumnReview(ctx);
    await db.$client.begin(async (c) => {
      await c`set local role ws_sql_writer`;
      await c`create table public.customers(id int primary key,segment text)`;
      await c`insert into public.customers values(1,'gold'),(2,'silver')`;
    });
    const pr = await submit(await proposal());
    const merged = await pr.merge();
    await reopen();
    await db.$client.begin(async (c) => {
      await c`delete from public.customers where id=1`;
      await c`insert into public.customers values(1)`;
    });
    const undo = await revert(merged.applyId);
    assert.deepEqual(undo.conflicts, [pr.change.id]);
    assert.deepEqual(undo.changes[0].before.skipped, [0]);
    await (await submit(undo)).merge();
    assert.deepEqual(
      Array.from(
        await db.$client`select segment from public.customers order by id`,
        (r) => r.segment,
      ),
      [null, "silver"],
    );
  }));

test("DV-20 retained column replaces the preceding proposed cell value", async (t) =>
  withBranch(t, async (ctx) => {
    const { db, a, b, base, invoke } = ctx,
      addr = { schema: "public", table: "customers", rdb: base.rdb };
    const oid = await db.$client.begin(async (c) => {
      await c`set local role ws_sql_writer`;
      await c`create table public.customers(id bigint primary key, segment text)`;
      await c`insert into public.customers values(1,'original')`;
      return Number(
        (await c`select 'public.customers'::regclass::oid::text as oid`)[0].oid,
      );
    });
    await db.transaction((tx) =>
      prepareOriginalRowTracking(
        tx,
        { workspaceId: base.rdb, rdbId: base.rdb, memberId: a.id },
        { ...addr, relationOid: oid },
      ),
    );
    const selection = {
      ...addr,
      branch: base.branch,
      local_changes: [],
      relationOid: oid,
      row_key: {
        kind: "primary",
        columns: [{ name: "id", type: "int8" }],
        oldValues: [{ type: "int8", text: "1" }],
      },
    };
    const { originalRowId, before } = await invoke(
      a,
      "row.beginEdit",
      selection,
    );
    const update = await invoke(a, "row.update", {
      ...selection,
      originalRowId,
      before,
      values: { segment: "proposal" },
    });
    await ctx.command("local.data.record", {
      ...ctx.scope,
      baseHash: (await ctx.snapshot()).hash,
      requestId: postId(),
      changes: update.changes,
    });
    const [first] = (await ctx.snapshot()).changes;
    const targetId = first.targetId;
    const stamp = (out, seq) => {
      const { branch, ...edit } = out.changes[0];
      assert.equal(branch, base.branch);
      return {
        ...edit,
        id: postId(),
        version: 1,
        seq,
        targetId,
        recordedAt: new Date().toISOString(),
        recordedBy: a.id,
        recordedAgent: null,
      };
    };
    const pull = postId();
    await invoke(a, "pullRequest.createData", {
      id: pull,
      parentThreadId: base.branch,
      visibility: "public",
      body: "Review a segment edit",
      pull_request: { draft: false, data_changes: [first] },
    });
    const drop = await invoke(a, "table.alter", {
      ...addr,
      branch: base.branch,
      local_changes: [],
      dropColumn: "segment",
      includeTargetId: true,
    });
    assert.equal(drop.changes[0].targetId, targetId);
    assert.equal(drop.changes[0].keptValues.rows[0].values.segment, "original");
    const deletion = stamp(drop, 2);
    await invoke(a, "pullRequest.addDataChanges", {
      pullRequestId: pull,
      expectedDataVersion: 1,
      requestId: postId(),
      dataChanges: [deletion],
    });
    const diff = await invoke(b, "dataDiff.get", {
      ...addr,
      pullRequestId: pull,
      includeColumnDrops: true,
    });
    assert.deepEqual(diff.changes, [deletion]);
    await approve(ctx, pull, 2);
    await invoke(b, "pullRequest.merge", {
      pullRequestId: pull,
      expectedDataVersion: 2,
    });
  }));

test("EV-03/04 runs the project post's declared query on its own data branch", async (t) =>
  withBranch(
    t,
    async ({ a, b, base, db, scope, invoke, snapshot, command, setReadsEnabled }) => {
      // Use one stored Metric on the original post and on the published PR.
      await invoke(a, "rdb.update", { rdbId: base.rdb, require_review: false });
      const {
        changes: [metric],
      } = await invoke(a, "metricView.save", {
        rdb: base.rdb,
        branch: "original",
        local_changes: [],
        name: "People totals",
        yaml: "base: public.people\nmetrics:\n  total_people:\n    sql: count(*)\n    label: People\n",
      });
      const { branch: metricBranch, ...definition } = metric;
      assert.equal(metricBranch, "original");
      await invoke(a, "data.apply", {
        rdb: base.rdb,
        requestId: postId(),
        dataChanges: [
          {
            ...definition,
            id: postId(),
            targetId: postId(),
            version: 1,
            seq: 1,
            recordedAt: new Date().toISOString(),
            recordedBy: a.id,
            recordedAgent: null,
          },
        ],
      });
      await invoke(a, "rdb.update", { rdbId: base.rdb, require_review: true });
      const readTotal = (who, threadId) =>
        invoke(who, "docQuery.runMetric", {
          source: { kind: "thread", threadId },
          metric: "total_people",
          query_id: postId(),
        });
      const statement = "select id, name from public.people order by id";
      const body = [
        "Orders",
        "",
        '{% big_value metric="total_people" /%}',
        "",
        '{% dropdown id="choice" data="public.people" value_column="id" label_column="name" /%}',
        '{% dropdown id="all" data="public.choices" value_column="n" /%}',
        '{% dropdown id="key" data="public.key_labels" value_column="key" /%}',
        "",
        "```sql filtered",
        "select name from {{ people }} visible where 1=1 [[ and id={{ choice }} ]]",
        "```",

        "",
        "```sql people",
        statement,
        "```",
        "",
        "```sql mutate",
        "update public.people set name='Changed'",
        "```",
      ].join("\n");
      const [{ channelId }] = await db
        .select({ channelId: threads.channelId })
        .from(threads)
        .where(eq(threads.id, base.branch));
      const id = postId();
      await invoke(a, "thread.create", { id, channelId, body });
      const run = (who, threadId, extra = {}) =>
        invoke(who, "docQuery.run", {
          source: { kind: "thread", threadId },
          query_id: postId(),
          block: "people",
          sql: statement,
          ...extra,
        });
      const options = (who, threadId, extra = {}) =>
        invoke(who, "docQuery.listDropdownOptions", {
          source: { kind: "thread", threadId },
          inputId: "choice",
          ...extra,
        });
      const originalOptions = {
        options: [{ value: "1", label: "Existing" }],
        truncated: false,
      };
      assert.deepEqual(await options(a, id), originalOptions);
      assert.equal((await readTotal(a, id)).value, "1");
      setReadsEnabled(false);
      await assert.rejects(run(a, id), { code: "rdb_unavailable", status: 503 });
      await assert.rejects(options(a, id), { code: "rdb_unavailable", status: 503 });
      await assert.rejects(readTotal(a, id), { code: "rdb_unavailable", status: 503 });
      setReadsEnabled(true);
      assert.equal((await readTotal(a, id)).value, "1");
      await db.$client.begin(async (tx) => {
        await tx`set local role ws_sql_writer`;
        await tx`create table public.choices(n integer)`;
        await tx`insert into public.choices select generate_series(1,10001)`;
        await tx`insert into public.choices values (1),(null)`;
        await tx`create table public.key_labels(key text)`;
        await tx`insert into public.key_labels values (repeat('x',1000)),(repeat('x',1001))`;
      });
      const many = await options(b, id, { inputId: "all" });
      assert.equal(many.options.length, 10000);
      assert.deepEqual(many.options.at(-1), { value: 10000, label: "10000" });
      assert.equal(many.truncated, true);
      const exact = "x".repeat(1000);
      assert.deepEqual(await options(b, id, { inputId: "key" }), {
        options: [{ value: exact, label: exact }],
        truncated: true,
      });
      for (const who of [a, b]) {
        assert.deepEqual(await options(who, id), originalOptions);
        const result = await run(who, id);
        assert.equal(result.branch, "original");
        assert.equal(result.sql, statement);
        assert.deepEqual(result.rows, [["1", "Existing"]]);
        assert.deepEqual(result.columns, [
          { name: "id", type: "bigint", displayType: "number" },
          { name: "name", type: "text", displayType: "text" },
        ]);
      }
      assert.deepEqual(
        (await options(a, id, { query: "Xis" })).options,
        originalOptions.options,
      );
      assert.deepEqual((await options(a, id, { query: "%" })).options, []);
      await assert.rejects(options(b, id, { data: "public.people" }), {
        code: "invalid_input",
      });
      await assert.rejects(options(b, id, { inputId: "missing" }), {
        code: "conflict",
      });
      const filtered = {
        block: "filtered",
        variables: { choice: originalOptions.options[0].value },
        sql:
          "select name from (" +
          statement +
          "\n) visible where 1=1  and id='1' ",
      };
      assert.deepEqual((await run(a, id, filtered)).rows, [["Existing"]]);
      await assert.rejects(
        run(a, id, { ...filtered, variables: { choice: "Other" } }),
        { code: "conflict" },
      );
      await assert.rejects(
        run(a, id, { ...filtered, variables: { unknown: true } }),
        { code: "invalid_input" },
      );
      await assert.rejects(run(a, id, { sql: "select 1" }), {
        code: "conflict",
      });
      await assert.rejects(
        run(a, id, {
          block: "mutate",
          sql: "update public.people set name='Changed'",
        }),
        { code: "read_only", message: "Queries in documents are read-only." },
      );
      const row = await invoke(a, "row.insert", {
        ...base,
        local_changes: [],
        values: { name: "Issue" },
      });
      await command("local.data.record", {
        ...scope,
        baseHash: (await snapshot()).hash,
        requestId: postId(),
        changes: row.changes,
      });
      const local = await snapshot();
      await assert.rejects(run(a, id, { local_changes: local.changes }), {
        code: "invalid_input",
      });
      assert.equal((await run(a, id)).rows.length, 1);
      assert.equal((await readTotal(a, id)).value, "1");
      const upload = await command("local.data.upload", {
        ...scope,
        baseHash: local.hash,
        targetIds: [local.changes[0].targetId],
        destination: "create_pull_request",
        body,
        draft: false,
      });
      assert.deepEqual(await options(b, id), originalOptions);
      assert.deepEqual((await options(b, upload.requestId)).options, [
        ...originalOptions.options,
        { value: "2", label: "Issue" },
      ]);
      for (const reader of [a, b]) {
        const original = await readTotal(reader, id),
          posted = await readTotal(reader, upload.requestId);
        assert.deepEqual(
          [original.value, original.branch, original.label],
          ["1", "original", "People"],
        );
        assert.deepEqual(
          [posted.value, posted.branch, posted.label],
          ["2", base.branch, "People"],
        );
      }
      const published = await run(b, upload.requestId);
      assert.equal(published.branch, base.branch);
      assert.deepEqual(published.rows, [
        ["1", "Existing"],
        ["2", "Issue"],
      ]);
      await db.$client`insert into work_system_internal.builtin_rdb_settings (workspace_id,private) values (${base.rdb},true) on conflict (workspace_id) do update set private=true`;
      await invoke(b, "rdb.leave", { rdbId: base.rdb });
      await assert.rejects(options(b, id), { code: "not_found" });
      await assert.rejects(run(b, id), {
        code: "not_found",
        message: "Database not found or you don't have access.",
      });
      await db.$client`update work_system_internal.builtin_rdb_settings set private=false where workspace_id=${base.rdb}`;
      assert.equal((await run(b, id)).rows.length, 1);
      await db.$client`update work_system_internal.projects set visibility='private'`;
      await db.delete(projectMembers).where(eq(projectMembers.userId, b.id));
      await assert.rejects(options(b, upload.requestId), { code: "not_found" });
      await assert.rejects(run(b, id), { code: "not_found" });
      assert.equal((await run(a, id)).rows.length, 1);
      await invoke(b, "rdb.join", { rdbId: base.rdb });
    },
  ));

test("DV-20 a reviewed varchar narrowing keeps the original strings for a separate reverse change", async (t) =>
  withBranch(t, async (ctx) => {
    const { db, base, a, b, invoke } = ctx,
      addr = { rdb: base.rdb, schema: "public", table: "customers" };
    await db.$client.begin(async (c) => {
      await c`set local role ws_sql_writer`;
      await c`create table public.customers(id int primary key,segment varchar(8) default 'abc')`;
      await c`insert into public.customers values(1,'김서울AB'),(2,null),(3,'x')`;
    });
    const values = async () =>
      (
        await invoke(b, "table.rows", {
          ...addr,
          sort: { column: "id", direction: "asc" },
        })
      ).rows.map((r) => r.values.segment);
    const calc = await invoke(a, "table.alter", {
      ...addr,
      branch: base.branch,
      local_changes: [],
      column: "segment",
      alterColumn: { type: "varchar(3)" },
      retainValues: true,
    });
    assert.deepEqual(await values(), ["김서울AB", null, "x"]);
    assert.deepEqual(
      calc.changes[0].keptValues.rows.map((r) => r.values.segment),
      await values(),
    );
    const { submit, reopen, revert } = await retainedColumnReview(ctx, {
      includeRetainedTypeChanges: true,
    });
    const pr = await submit(calc);
    const applied = await pr.merge();
    assert.deepEqual(await pr.merge(), applied);
    assert.deepEqual(await values(), ["김서울", null, "x"]);
    await reopen();
    const undo = await revert(applied.applyId);
    assert.deepEqual(undo.conflicts, []);
    const inverse = await submit(undo);
    const restored = await inverse.merge();
    assert.deepEqual(await inverse.merge(), restored);
    assert.deepEqual(await values(), ["김서울AB", null, "x"]);
    const details = await invoke(b, "table.describe", addr);
    assert.equal(
      details.columns.find((c) => c.name === "segment").type,
      "character varying(8)",
    );
  }));

test("DV-20 reviewed varchar narrowing blocks a stale restore and leaves a replacement untouched", async (t) =>
  withBranch(t, async (ctx) => {
    const { a, base, db, invoke } = ctx,
      { addr, submit, reopen, revert } = await retainedColumnReview(ctx, {
        includeRetainedTypeChanges: true,
      });
    await db.$client.begin(async (c) => {
      await c`set local role ws_sql_writer`;
      await c`create table public.customers(id int primary key,segment text)`;
      await c`insert into public.customers values(1,'gold'),(2,'silver')`;
    });
    const params = {
      ...addr,
      branch: base.branch,
      local_changes: [],
      column: "segment",
      alterColumn: { type: "varchar(2)" },
    };
    await assert.rejects(invoke(a, "table.alter", params), {
      code: "invalid_input",
    });
    const calc = await invoke(a, "table.alter", {
      ...params,
      retainValues: true,
    });
    const pr = await submit(calc);
    const applied = await pr.merge();
    await reopen();
    const undo = await revert(applied.applyId);
    const inverse = await submit(undo);
    await db.$client.begin(async (c) => {
      await c`delete from public.customers where id=1`;
      await c`insert into public.customers values(1,'go')`;
    });
    await assert.rejects(inverse.merge(), { code: "not_mergeable" });
    assert.equal((await invoke(a, "dataHistory.list", addr)).items.length, 1);
    const fresh = await revert(applied.applyId);
    assert.deepEqual(fresh.conflicts, [pr.change.id]);
    assert.deepEqual(fresh.changes[0].before.skipped, [0]);
    assert.deepEqual(
      Array.from(
        await db.$client`select segment::text as value from public.customers order by id`,
        (r) => r.value,
      ),
      ["go", "si"],
    );
  }));

test("DV-20 reviewed varchar narrowing over budget records only the count and blocks reversal", async (t) =>
  withBranch(t, async (ctx) => {
    const { a, b, base, db, invoke } = ctx,
      { addr, submit, reopen, revert } = await retainedColumnReview(ctx, {
        includeRetainedTypeChanges: true,
      });
    await db.$client.begin(async (c) => {
      await c`set local role ws_sql_writer`;
      await c`create table public.customers(id int primary key,segment text)`;
      await c`insert into public.customers select i,'silver' from generate_series(1,10001)i`;
    });
    const calc = await invoke(a, "table.alter", {
      ...addr,
      branch: base.branch,
      local_changes: [],
      column: "segment",
      alterColumn: { type: "varchar(2)" },
      retainValues: true,
    });
    assert.deepEqual(calc.changes[0].keptValues, {
      kind: "not_kept",
      rowCount: 10001,
    });
    const pr = await submit(calc),
      applied = await pr.merge();
    assert.deepEqual(await pr.merge(), applied);
    const history = await invoke(b, "dataHistory.get", {
      rdb: base.rdb,
      id: applied.applyId,
    });
    assert.deepEqual(history.changes[0].keptValues, calc.changes[0].keptValues);
    assert.deepEqual(history.changes[0].after.appliedVersions, []);
    assert.equal(
      (
        await db.$client`select count(*)::int as n from public.customers where segment='si'`
      )[0].n,
      10001,
    );
    await reopen();
    await assert.rejects(revert(applied.applyId), { code: "conflict" });
  }));

test("DQ-07 SQL editor reads original, published and device rows as the caller", async (t) =>
  withBranch(t, async (ctx) => {
    const { a, b, base, db, command, invoke, scope, snapshot } = ctx;
    const sql = "select name from public.people order by id";
    const run = (who, extra = {}) =>
      invoke(who, "data.query", {
        rdb: base.rdb,
        query_id: postId(),
        sql,
        ...extra,
      });
    const add = async (branch, name) => {
      const where = { ...scope, branch };
      const local = await command("local.data.getChanges", where);
      const calculation = await invoke(a, "row.insert", {
        ...base,
        branch,
        local_changes: local.changes,
        values: { name },
      });
      await command("local.data.record", {
        ...where,
        baseHash: local.hash,
        requestId: postId(),
        changes: calculation.changes,
      });
      return command("local.data.getChanges", where);
    };
    await invoke(a, "rdb.update", { rdbId: base.rdb, require_review: false });
    const original = await add("original", "Device original");
    const read = await run(a, {
      branch: "original",
      local_changes: original.changes,
    });
    assert.deepEqual(Object.keys(read).sort(), [
      "columns",
      "elapsed_ms",
      "rows",
      "truncated",
    ]);
    assert.deepEqual(read.rows, [["Existing"], ["Device original"]]);
    assert.deepEqual((await run(b, { sql: "select 1; " + sql })).rows, [
      ["Existing"],
    ]);
    await assert.rejects(run(b, { local_changes: original.changes }), {
      code: "invalid_input",
    });
    const issue = { branch: base.branch };
    const staged = await add(base.branch, "Published");
    const deviceRead = { ...issue, local_changes: staged.changes };
    ctx.setReadsEnabled(false);
    await assert.rejects(run(a, deviceRead), {
      code: "rdb_unavailable",
      status: 503,
    });
    ctx.setReadsEnabled(true);
    assert.deepEqual(
      (await run(a, deviceRead)).rows,
      [["Existing"], ["Published"]],
    );
    assert.deepEqual((await run(b, issue)).rows, [["Existing"]]);
    await command("local.data.upload", {
      ...scope,
      baseHash: staged.hash,
      targetIds: [staged.changes[0].targetId],
      destination: "create_pull_request",
      draft: false,
      body: "SQL branch",
    });
    assert.deepEqual((await run(b, issue)).rows, [["Existing"], ["Published"]]);
    const next = await add(base.branch, "Only A");
    assert.deepEqual(
      (await run(a, { ...issue, local_changes: next.changes })).rows,
      [["Existing"], ["Published"], ["Only A"]],
    );
    assert.deepEqual((await run(b, issue)).rows, [["Existing"], ["Published"]]);
    assert.deepEqual((await run(a, { branch: "original" })).rows, [
      ["Existing"],
    ]);
    await assert.rejects(
      run(b, {
        ...issue,
        sql: "select p.name from public.people p cross join public.compound_pk c",
      }),
      { code: "invalid_input" },
    );
    const create = await invoke(a, "table.create", {
      ...issue,
      rdb: base.rdb,
      schema: "public",
      table: "planned",
      columns: [{ name: "id", type: "integer" }],
      local_changes: [],
    });
    const before = await snapshot();
    await command("local.data.record", {
      ...scope,
      baseHash: before.hash,
      requestId: postId(),
      changes: create.changes,
    });
    const withTable = { ...issue, local_changes: (await snapshot()).changes };
    assert.deepEqual((await run(a, withTable)).rows, [
      ["Existing"],
      ["Published"],
      ["Only A"],
    ]);
    assert.deepEqual(
      (await run(a, { ...withTable, sql: "select id from public.planned" }))
        .rows,
      [],
    );
    assert.deepEqual((await run(b, issue)).rows, [["Existing"], ["Published"]]);
    assert.equal(
      (await db.$client`select to_regclass('public.planned') as table_name`)[0]
        .table_name,
      null,
    );
    const id = postId();
    const waiting = async () => {
      for (let i = 0; ; i++) {
        const [state] =
          await db.$client`select exists(select from pg_locks where relation='public.people'::regclass and not granted) as waiting`;
        if (state.waiting) break;
        assert.ok(i < 300, "branch reader reached the source lock");
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
    };
    const blocker = await db.$client.reserve();
    try {
      await blocker`begin`;
      await blocker`lock table public.people in access exclusive mode`;
      const pending = run(b, { ...issue, query_id: id });
      const rejected = assert.rejects(pending, { code: "query_cancelled" });
      await waiting();
      await invoke(a, "data.cancel", { query_id: id });
      await invoke(b, "data.cancel", { query_id: id });
      await rejected;
    } finally {
      await blocker`rollback`;
      blocker.release();
    }
    assert.deepEqual((await run(b, issue)).rows, [["Existing"], ["Published"]]);
    await db.$client`update work_system_internal.projects set visibility='private'`;
    const held = await db.$client.reserve();
    try {
      await held`begin`;
      await held`lock table public.people in access exclusive mode`;
      const revoked = assert.rejects(run(b, issue), { code: "not_found" });
      await waiting();
      await db.delete(projectMembers).where(eq(projectMembers.userId, b.id));
      await held`commit`;
      await revoked;
    } finally {
      await held`rollback`;
      held.release();
    }
    await assert.rejects(run(b, issue), { code: "not_found" });
    assert.deepEqual((await run(b)).rows, [["Existing"]]);
  }));

test("DE-07 table removal retains rows and reuses the discussion on a separate restore", async (t) =>
  withBranch(t, async (ctx) => {
    const { a, b, db, base, invoke } = ctx;
    const { addr, submit, revert, reopen } = await retainedColumnReview(ctx, {
      includeTableDrops: true,
    });
    await db.$client.begin(async (c) => {
      await c`set local role ws_sql_writer`;
      await c`create table public.customers(id integer generated always as identity primary key, segment text default 'new' unique)`;
      await c`comment on column public.customers.segment is 'stored cohort'`;
      await c`insert into public.customers(segment) values('gold')`;
      await c`insert into public.customers(id,segment) overriding system value values(2,null)`;
    });
    await invoke(a, "rdb.refreshStructure", { rdbId: base.rdb });
    const thread = await invoke(a, "thread.create", {
      data_channel: addr,
      body: "Keep this discussion",
      row_anchor: { columns: [{ name: "id", type: "int4" }], values: ["1"] },
    });
    const preview = () =>
      invoke(a, "table.drop", {
        ...addr,
        branch: base.branch,
        local_changes: [],
      });
    ctx.setReadsEnabled(false);
    await assert.rejects(preview(), { code: "rdb_unavailable", status: 503 });
    ctx.setReadsEnabled(true);
    const before = await preview();
    const values = [
      { id: "1", segment: "gold" },
      { id: "2", segment: null },
    ];
    assert.deepEqual(
      before.changes[0].keptValues.rows.map((r) => r.values),
      values,
    );
    const drop = await submit(before);
    assert.deepEqual(
      (await invoke(b, "dataDiff.get", { ...addr, pullRequestId: drop.id }))
        .changes,
      [],
    );

    const rows = async () =>
      Array.from(
        await db.$client`select id::text,segment from public.customers order by id`,
        (r) => ({ ...r }),
      );
    assert.deepEqual(await rows(), values);
    const applied = await drop.merge();
    assert.deepEqual(await drop.merge(), applied);
    const channel = async (exists) => {
      assert.equal(
        (await invoke(b, "channel.get", { channelId: thread.channelId }))
          .tableTarget.exists,
        exists,
      );
      assert.equal(
        (await invoke(b, "thread.get", { threadId: thread.id })).thread
          .channelId,
        thread.channelId,
      );
    };
    await channel(false);
    await reopen();
    await db.$client.begin(async (c) => {
      await c`set local role ws_sql_writer`;
      await c`create table public.customers(x text)`;
    });
    assert.deepEqual((await revert(applied.applyId)).conflicts, [
      drop.change.id,
    ]);
    await db.$client`drop table public.customers`;
    const inverse = await revert(applied.applyId);
    assert.deepEqual(inverse.conflicts, []);
    const restore = await submit(inverse);
    assert.equal(
      (await db.$client`select to_regclass('public.customers') as id`)[0].id,
      null,
    );
    const restored = await restore.merge();
    assert.deepEqual(await restore.merge(), restored);
    assert.deepEqual(await rows(), values);
    assert.equal(
      (
        await db.$client`insert into public.customers default values returning id,segment`
      )[0].id,
      3,
    );
    assert.equal(
      (await invoke(b, "dataChannel.ensure", addr)).channelId,
      thread.channelId,
    );
    await channel(true);
    assert.equal(
      (await invoke(b, "table.rows", addr)).rows.find(
        (r) => r.values.id === "1",
      ).thread_count,
      1,
    );
    assert.equal((await invoke(b, "dataHistory.list", addr)).items.length, 2);
  }));
test("DV-20 table limit and a changed approved original", async (t) =>
  withBranch(t, async (ctx) => {
    const { a, db, base, invoke } = ctx;
    const { addr, submit, revert, reopen } = await retainedColumnReview(ctx, {
      includeTableDrops: true,
    });
    await db.$client.begin(async (c) => {
      await c`set local role ws_sql_writer`;
      await c`create table public.customers(x int)`;
      await c`insert into public.customers select 1 from generate_series(1,10000)`;
    });
    const preview = () =>
      invoke(a, "table.drop", {
        ...addr,
        branch: base.branch,
        local_changes: [],
      });
    const exact = await preview();
    assert.equal(exact.changes[0].keptValues.rows.length, 10000);
    assert.equal(exact.changes[0].keptValues.rows[0].primaryKey, null);
    await db.$client`insert into public.customers values(null)`;
    const big = await preview();
    assert.deepEqual(big.changes[0].keptValues, {
      kind: "not_kept",
      rowCount: 10001,
    });
    const drop = await submit(big);
    await db.$client`alter table public.customers rename to previous_customers`;
    await db.$client.begin(async (c) => {
      await c`set local role ws_sql_writer`;
      await c`create table public.customers(x int)`;
    });
    await assert.rejects(drop.merge(), { code: "not_mergeable" });
    await db.$client`drop table public.customers`;
    await db.$client`alter table public.previous_customers rename to customers`;
    const applied = await drop.merge();
    assert.deepEqual(await drop.merge(), applied);
    await reopen();
    await assert.rejects(revert(applied.applyId), { code: "conflict" });
    const history = await invoke(a, "dataHistory.get", {
      rdb: base.rdb,
      id: applied.applyId,
    });
    assert.deepEqual(history.changes[0].keptValues, {
      kind: "not_kept",
      rowCount: 10001,
    });
  }));

test("DE-07 an edited original stays intact after approval of a table deletion", async (t) =>
  withBranch(t, async (ctx) => {
    const { a, b, db, base, invoke } = ctx;
    const { addr, submit } = await retainedColumnReview(ctx, {
      includeTableDrops: true,
    });
    await db.$client.begin(async (c) => {
      await c`set local role ws_sql_writer`;
      await c`create table public.customers(id int primary key, cohort text)`;
      await c`insert into public.customers values(1,'before')`;
    });
    const drop = await submit(
      await invoke(a, "table.drop", {
        ...addr,
        branch: base.branch,
        local_changes: [],
      }),
    );
    await db.$client`update public.customers set cohort='after' where id=1`;
    await assert.rejects(drop.merge(), { code: "not_mergeable" });
    assert.equal(
      (await db.$client`select cohort from public.customers`)[0].cohort,
      "after",
    );
    assert.equal((await invoke(b, "dataHistory.list", addr)).items.length, 0);
  }));

test("DV-20 a reviewed table drop replaces an earlier published insert at the same target", async (t) =>
  withBranch(t, async (ctx) => {
    const { a, b, db, base, scope, invoke, command, snapshot } = ctx;
    const addr = { rdb: base.rdb, schema: "public", table: "customers" };
    await db.$client.begin(async (c) => {
      await c`set local role ws_sql_writer`;
      await c`create table public.customers(id int primary key,name text)`;
      await c`insert into public.customers values(1,'original')`;
    });
    const input = { ...addr, branch: base.branch, local_changes: [] };
    const insert = await invoke(a, "row.insert", {
      ...input,
      values: { id: "2", name: "unapplied" },
    });
    await command("local.data.record", {
      ...scope,
      requestId: postId(),
      baseHash: (await snapshot()).hash,
      changes: insert.changes,
    });
    const pending = await snapshot();
    const targetId = pending.changes[0].targetId;
    const upload = await command("local.data.upload", {
      ...scope,
      baseHash: pending.hash,
      targetIds: [targetId],
      destination: "create_pull_request",
      draft: false,
      body: "Review a new row",
    });
    const calc = await invoke(a, "table.drop", {
      ...input,
      includeTargetId: true,
    });
    const { branch, ...d } = calc.changes[0];
    assert.equal(d.targetId, targetId);
    assert.deepEqual(
      d.keptValues.rows.map((r) => r.values),
      [{ id: "1", name: "original" }],
    );
    const deletion = {
      ...d,
      id: postId(),
      version: 1,
      seq: 2,
      recordedBy: a.id,
      recordedAgent: null,
      recordedAt: new Date().toISOString(),
    };
    const id = upload.requestId;
    await invoke(a, "pullRequest.addDataChanges", {
      pullRequestId: id,
      expectedDataVersion: 1,
      requestId: postId(),
      dataChanges: [deletion],
    });
    const diff = await invoke(b, "dataDiff.get", {
      ...addr,
      pullRequestId: id,
      includeTableDrops: true,
    });
    assert.deepEqual(diff.changes, [deletion]);
    await approve(ctx, id, 2);
    const merged = await invoke(b, "pullRequest.merge", {
      pullRequestId: id,
      expectedDataVersion: 2,
    });
    const history = await invoke(b, "dataHistory.get", {
      rdb: base.rdb,
      id: merged.applyId,
    });
    assert.deepEqual(history.changes, [deletion]);
  }));

test("DH-03 restoring verified tracking by review gives the recreated table new row lifetimes", async (t) =>
  withBranch(t, async (ctx) => {
    const { a, b, db, base, invoke } = ctx;
    const { addr, submit, revert, reopen } = await retainedColumnReview(ctx, {
      includeTableDrops: true,
    });
    const scope = (who) => ({
      workspaceId: base.rdb,
      rdbId: base.rdb,
      memberId: who.id,
    });
    const oid = async () =>
      Number(
        (
          await db.$client`select 'public.customers'::regclass::oid::text as id`
        )[0].id,
      );
    await db.$client.begin(async (c) => {
      await c`set local role ws_sql_writer`;
      await c`create table public.customers(id bigint primary key,segment text)`;
      await c`insert into public.customers values(1,'gold')`;
    });
    const old = await oid();
    const prepare = (who, relationOid) =>
      db.transaction((tx) =>
        prepareOriginalRowTracking(tx, scope(who), { ...addr, relationOid }),
      );
    await assert.rejects(prepare(b, old), { code: "forbidden" });
    await prepare(a, old);
    const input = { ...addr, branch: base.branch, local_changes: [] };
    const begin = (who, relationOid, id) =>
      invoke(who, "row.beginEdit", {
        ...input,
        relationOid,
        row_key: {
          kind: "primary",
          columns: [{ name: "id", type: "int8" }],
          oldValues: [{ type: "int8", text: id }],
        },
      });
    const original = await begin(a, old, "1");
    await invoke(a, "rdb.refreshStructure", { rdbId: base.rdb });
    const anchor = await invoke(a, "thread.create", {
      data_channel: addr,
      body: "Tracked customer",
      row_anchor: { columns: [{ name: "id", type: "int8" }], values: ["1"] },
    });
    const preview = await invoke(a, "table.drop", input);
    const forged = {
      ...preview.changes[0],
      before: { ...preview.changes[0].before, verifiedRowTracking: true },
    };
    await assert.rejects(submit({ changes: [forged] }), {
      code: "invalid_input",
    });
    const approved = await submit(preview);
    const removed = await approved.merge();
    const history = async () =>
      invoke(b, "dataHistory.get", { rdb: base.rdb, id: removed.applyId });
    const frozen = await history();
    assert.equal(frozen.changes[0].before.verifiedRowTracking, true);
    assert.equal(frozen.changes[0].before.relationOid, old);
    await reopen();
    const inverse = await revert(removed.applyId);
    const restoration = await submit(inverse);
    // A failure recording the restore must roll back the table and its triggers together.
    await db.$client`alter table work_system_internal.data_pull_history add constraint fixture_reject_restore check (false) not valid`;
    try {
      await assert.rejects(restoration.merge());
      assert.equal(
        (await db.$client`select to_regclass('public.customers') as id`)[0].id,
        null,
      );
      assert.deepEqual(await history(), frozen);
    } finally {
      await db.$client`alter table work_system_internal.data_pull_history drop constraint fixture_reject_restore`;
    }
    const receipt = await restoration.merge();
    assert.deepEqual(await restoration.merge(), receipt);
    const fresh = await oid();
    assert.notEqual(fresh, old);
    assert.equal(
      (await invoke(b, "thread.get", { threadId: anchor.id })).thread.channelId,
      anchor.channelId,
    );
    assert.equal(
      (await invoke(b, "dataChannel.get", addr)).channelId,
      anchor.channelId,
    );
    await reopen();
    assert.notEqual(
      (await begin(b, fresh, "1")).originalRowId,
      original.originalRowId,
    );
    await db.$client`insert into public.customers values(2,'new')`;
    const witness = await begin(a, fresh, "2");
    await db.$client`update public.customers set id=3 where id=2`;
    assert.equal(
      (await begin(b, fresh, "3")).originalRowId,
      witness.originalRowId,
    );
    assert.deepEqual(await history(), frozen);
    await assert.rejects(prepare(b, fresh), { code: "forbidden" });
    await db.$client`create index fixture_segment on public.customers(segment)`;
    await assert.rejects(invoke(a, "table.drop", input), {
      code: "invalid_input",
    });
  }));

test("DE-07 two members review ordinary index creation and removal in column order", async (t) =>
  withBranch(t, async (ctx) => {
    const { a, b, base, db, invoke } = ctx;
    const { addr, submit, reopen } = await retainedColumnReview(ctx, {
      includeTableIndexes: true,
    });
    await db.$client.begin(async (c) => {
      await c`set local role ws_sql_writer`;
      await c`create table public.customers(id int primary key,segment text)`;
      await c`insert into public.customers values(1,'gold')`;
    });
    const index = "Customer lookup",
      columns = ["segment", "id"];
    const input = { ...addr, index, branch: base.branch, local_changes: [] };
    const describe = async () =>
      (await invoke(b, "table.describe", addr)).indexes.find(
        (i) => i.name === index,
      );
    const catalog = async () =>
      Array.from(
        await db.$client`select i.indexrelid::bigint::float8 as oid,i.indrelid::bigint::float8 as parent
 from pg_index i join pg_class x on x.oid=i.indexrelid where i.indrelid='public.customers'::regclass and x.relname=${index}`,
      );
    ctx.setReadsEnabled(false);
    await assert.rejects(invoke(a, "index.create", { ...input, columns }), {
      code: "rdb_unavailable",
      status: 503,
    });
    ctx.setReadsEnabled(true);
    const calc = await invoke(a, "index.create", { ...input, columns });
    const created = await submit(calc);
    assert.equal(await describe(), undefined);
    assert.deepEqual(calc.changes[0].after.index, { name: index, columns });
    assert.deepEqual(
      (await invoke(b, "dataDiff.get", { ...addr, pullRequestId: created.id }))
        .changes,
      [],
    );
    await invoke(b, "rdb.leave", { rdbId: base.rdb });
    await assert.rejects(created.merge(), { code: "forbidden" });
    assert.deepEqual(await catalog(), []);
    await invoke(b, "rdb.join", { rdbId: base.rdb });
    const [{ seq }] =
      await db.$client`select max(sequence) as seq from work_system_internal.ws_event`;
    const [one, two] = await Promise.all([created.merge(), created.merge()]);
    assert.deepEqual(one, two);
    assert.deepEqual((await describe()).columns, columns);
    const [physical] = await catalog();
    assert.equal(physical.parent, calc.changes[0].before.relationOid);
    assert.deepEqual(
      (await invoke(b, "dataHistory.get", { rdb: base.rdb, id: one.applyId }))
        .changes,
      [created.change],
    );
    await reopen();
    const del = await invoke(a, "index.drop", input);
    assert.deepEqual(del.changes[0].before.index, {
      name: index,
      columns,
      indexOid: physical.oid,
    });
    const removed = await submit(del);
    assert.deepEqual(await catalog(), [physical]);
    const [r, s] = await Promise.all([removed.merge(), removed.merge()]);
    assert.deepEqual(r, s);
    const events =
      await db.$client`select type from work_system_internal.ws_event where sequence>${seq} and type in ('data.changed','rdb.schemaChanged') order by type`;
    assert.deepEqual(
      events.map((e) => e.type),
      [
        "data.changed",
        "data.changed",
        "rdb.schemaChanged",
        "rdb.schemaChanged",
      ],
    );

    assert.equal(await describe(), undefined);
    assert.equal((await invoke(b, "dataHistory.list", addr)).items.length, 2);
    assert.deepEqual(
      (await invoke(b, "dataHistory.get", { rdb: base.rdb, id: r.applyId }))
        .changes,
      [removed.change],
    );
    assert.equal(
      (await db.$client`select segment from public.customers where id=1`)[0]
        .segment,
      "gold",
    );
  }));
test("DE-07 index conflicts preserve occupied names and replacement indexes", async (t) =>
  withBranch(t, async (ctx) => {
    const { a, b, base, db, invoke } = ctx;
    const { addr, submit, reopen } = await retainedColumnReview(ctx, {
      includeTableIndexes: true,
    });
    await db.$client.begin(async (c) => {
      await c`set local role ws_sql_writer`;
      await c`create table public.customers(id int primary key,segment text)`;
      await c`create table public.other_table(id int)`;
    });
    const input = {
      ...addr,
      branch: base.branch,
      local_changes: [],
      index: "segment_ix",
    };
    await assert.rejects(
      invoke(a, "index.drop", { ...input, index: "customers_pkey" }),
      { code: "invalid_input" },
    );
    const calc = await invoke(a, "index.create", {
      ...input,
      columns: ["segment"],
    });
    const create = await submit(calc);
    await db.$client`create index segment_ix on public.other_table(id)`;
    await assert.rejects(create.merge(), { code: "not_mergeable" });
    assert.equal(
      (
        await db.$client`select indrelid='public.other_table'::regclass as intact from pg_index where indexrelid='public.segment_ix'::regclass`
      )[0].intact,
      true,
    );
    await db.$client`drop index public.segment_ix`;
    await create.merge();
    await reopen();
    const drop = await submit(await invoke(a, "index.drop", input));
    await db.$client.begin(async (c) => {
      await c`set local role ws_sql_writer`;
      await c`drop index public.segment_ix`;
      await c`create index segment_ix on public.customers(segment)`;
    });
    await assert.rejects(drop.merge(), { code: "not_mergeable" });
    const [replacement] =
      await db.$client`select 'public.segment_ix'::regclass::oid::bigint::float8 as oid`;
    assert.notEqual(replacement.oid, drop.change.before.index.indexOid);
    assert.equal((await invoke(b, "dataHistory.list", addr)).items.length, 1);
  }));

test("DV-20 the reviewed ordinary index definition follows its table through a separate restore", async (t) =>
  withBranch(t, async (ctx) => {
    const { a, b, db, base, invoke } = ctx;
    const opts = { includeTableIndexes: true, includeTableDrops: true };
    const { addr, submit, revert, reopen } = await retainedColumnReview(
      ctx,
      opts,
    );
    const input = { ...addr, branch: base.branch, local_changes: [] };
    await db.$client.begin(async (c) => {
      await c`set local role ws_sql_writer`;
      await c`create table public.customers(id int primary key,segment text)`;
      await c`insert into public.customers values(1,'gold')`;
      await c`create table public.other_table(id int)`;
    });
    const definition = { name: "Customer lookup", columns: ["segment", "id"] };
    const ix = await submit(
      await invoke(a, "index.create", {
        ...input,
        index: definition.name,
        columns: definition.columns,
      }),
    );
    await ix.merge();
    await reopen();
    const id = async () =>
      Number(
        (
          await db.$client`select to_regclass('public."Customer lookup"')::oid::text as oid`
        )[0].oid,
      );
    const original = await id();
    await assert.rejects(invoke(a, "table.drop", input), {
      code: "invalid_input",
    });
    const drop = await submit(
      await invoke(a, "table.drop", { ...input, includeTableIndexes: true }),
    );
    assert.deepEqual(drop.change.before.definition.indexes, [definition]);
    assert.deepEqual(
      (
        await invoke(b, "dataDiff.get", {
          ...addr,
          pullRequestId: drop.id,
          includeTableDrops: true,
        })
      ).changes,
      [],
    );
    assert.equal(await id(), original);
    await db.$client`alter index public."Customer lookup" rename to held_index`;
    await db.$client`create index "Customer lookup" on public.customers(segment,id)`;
    const replacement = await id();
    assert.notEqual(replacement, original);
    await assert.rejects(drop.merge(), { code: "not_mergeable" });
    assert.equal(await id(), replacement);
    assert.equal(
      (await db.$client`select segment from public.customers where id=1`)[0]
        .segment,
      "gold",
    );
    await db.$client`drop index public."Customer lookup"`;
    await db.$client`alter index public.held_index rename to "Customer lookup"`;
    const applied = await drop.merge();
    assert.equal(await id(), 0);
    assert.deepEqual(
      (
        await invoke(b, "dataHistory.get", {
          rdb: base.rdb,
          id: applied.applyId,
        })
      ).changes,
      [drop.change],
    );
    await reopen();
    const legacy = await invoke(a, "dataHistory.revert", {
      id: applied.applyId,
      branch: base.branch,
      local_changes: [],
      includeTableDrops: true,
    });
    assert.deepEqual(legacy.changes, []);
    assert.deepEqual(legacy.conflicts, [drop.change.id]);
    const undo = await submit(await revert(applied.applyId));
    await db.$client`create index "Customer lookup" on public.other_table(id)`;
    const occupying = await id();
    await assert.rejects(undo.merge(), { code: "not_mergeable" });
    assert.equal(await id(), occupying);
    assert.equal(
      (await db.$client`select to_regclass('public.customers') as oid`)[0].oid,
      null,
    );
    await db.$client`drop index public."Customer lookup"`;
    const [first, retry] = await Promise.all([undo.merge(), undo.merge()]);
    assert.deepEqual(first, retry);
    const recreated = await id();
    assert.ok(recreated && recreated !== original);
    const details = await invoke(b, "table.describe", addr);
    const restored = details.indexes.find((x) => x.name === definition.name);
    assert.deepEqual(restored.columns, definition.columns);
    assert.equal(restored.method, "btree");
    assert.equal(restored.unique, false);
    assert.equal(
      (await db.$client`select segment from public.customers where id=1`)[0]
        .segment,
      "gold",
    );
    assert.equal((await invoke(b, "dataHistory.list", addr)).items.length, 3);
  }));
test("DV-20 the ordinary index option preserves tables with unsupported dependencies", async (t) =>
  withBranch(t, async (ctx) => {
    const { a, db, base, invoke } = ctx;
    await db.$client.begin(async (c) => {
      await c`set local role ws_sql_writer`;
      await c`create table public.lookup(id int primary key)`;
      await c`create table public.customers(id int primary key references public.lookup(id),segment text)`;
      await c`create index ix_segment on public.customers(segment)`;
    });
    const input = {
      rdb: base.rdb,
      branch: base.branch,
      schema: "public",
      table: "customers",
      local_changes: [],
      includeTableIndexes: true,
    };
    const denied = () =>
      assert.rejects(invoke(a, "table.drop", input), { code: "invalid_input" });
    await denied();
    await db.$client`alter table public.customers drop constraint customers_id_fkey`;
    await db.$client`create trigger skip_same before update on public.customers for each row execute function pg_catalog.suppress_redundant_updates_trigger()`;
    await denied();
    await db.$client`drop trigger skip_same on public.customers`;
    await db.$client`create index ix_partial on public.customers(id) where id>0`;
    await denied();
    assert.ok(
      (
        await db.$client`select to_regclass('public.customers') as t,to_regclass('public.ix_partial') as ix`
      )[0].ix,
    );
  }));

async function withPushedIssueBranch(t, run, beforeGithub) {
  return withBranch(t, async (ctx) => {
    const { a, b, db, base, invoke, transport, secret, projectId } = ctx;
    const { startGithub } = await import("./project-flow/github.ts");
    const { createRepository, repositoryName } = await import(
      "./project-flow/repository.ts"
    );
    const { git } = await import("../../apps/local/src/projects.ts");
    const { writeFile } = await import("node:fs/promises");
    const { createHmac } = await import("node:crypto");
    const { projects } = await import(
      "../../packages/db/src/schema/projects.ts"
    );
    const { githubWebhookRoute } = await import(
      "../../apps/server/src/github-webhook.ts"
    );
    const { syncGithubWebhook } = await import(
      "../../apps/server/src/modules/projects/webhook-sync.ts"
    );
    const dir = await mkdtemp(join(tmpdir(), "mixed-review-")),
      old = process.env.WORK_SYSTEM_DATA_DIR;
    process.env.WORK_SYSTEM_DATA_DIR = dir;
    t.after(async () => {
      if (old === undefined) delete process.env.WORK_SYSTEM_DATA_DIR;
      else process.env.WORK_SYSTEM_DATA_DIR = old;
      await rm(dir, { recursive: true, force: true });
    });
    await writeFile(join(dir, "auth.secret"), secret, { mode: 0o600 });
    const repo = await createRepository(dir),
      gh = await startGithub(repo);
    t.after(() => gh.close());
    const fetchLocal = globalThis.fetch;
    t.mock.method(globalThis, "fetch", async (input, init) => {
      const req = new Request(input, init),
        url = new URL(req.url);
      if (["github.com", "api.github.com"].includes(url.hostname)) {
        await beforeGithub?.(req, url);
        return fetchLocal(new Request(gh.url + url.pathname + url.search, req));
      }
      assert.ok(["127.0.0.1", "localhost"].includes(url.hostname));
      return fetchLocal(req);
    });
    await db
      .update(projectMembers)
      .set({ role: "owner" })
      .where(eq(projectMembers.userId, a.id));
    await db
      .update(projects)
      .set({
        repository: repositoryName,
        repositoryId: "703",
        repositoryInstalled: true,
      })
      .where(eq(projects.id, projectId));
    await invoke(a, "projects.github.configure", {
      ...gh.config,
      callback: new URL("/github/callback", transport.origin).href,
    });
    for (const [who, actor] of [
      [a, "author"],
      [b, "reviewer"],
    ]) {
      const u = new URL(
        (await invoke(who, "projects.github.authorize", {})).url,
      );
      await invoke(who, "projects.github.connect", {
        state: u.searchParams.get("state"),
        code: gh.code(actor, u.searchParams.get("code_challenge")),
      });
    }
    const hookKey = randomBytes(32).toString("hex");
    await invoke(a, "projects.github.setWebhookSecret", { secret: hookKey });
    const hook = githubWebhookRoute(db, secret, syncGithubWebhook);
    await git(repo.worktree, "checkout", "-b", "flow-1");
    await writeFile(join(repo.worktree, "mixed.md"), "approved file\n");
    await git(repo.worktree, "add", "mixed.md");
    await git(repo.worktree, "commit", "-m", "Mixed file");
    await git(repo.worktree, "push", repo.bare, "flow-1");
    const headSha = await repo.ref("flow-1"),
      before = await repo.ref("main");
    return run(ctx, {
      headSha,
      repo,
      gh,
      before,
      hook,
      hookKey,
      git,
      createHmac,
    });
  });
}
async function withMixedPull(t, run, stageExtraChanges) {
  return withPushedIssueBranch(t, async (ctx, files) => {
    const { a, b, base, invoke, projectId } = ctx;
    // Reconciliation, including after a restart, checks the actual collaborator grant.
    await invoke(b, "projects.github.retryAccess", { projectId, userId: b.id });
    await invoke(b, "projects.github.acceptInvitation", { projectId });
    const { headSha } = files;
    await ctx.edit("1", { name: "Approved data" });
    if (stageExtraChanges) await stageExtraChanges(ctx);
    const dataChanges = (await ctx.snapshot()).changes;
    const id = postId(),
      requestId = postId();
    const input = {
      id,
      requestId,
      headSha,
      dataChanges,
      body: "Files and data together",
      draft: false,
      issueId: base.branch,
    };
    const create = () => invoke(a, "projects.pull.createMixed", input);
    ctx.setReadsEnabled(false);
    await assert.rejects(create(), { code: "rdb_unavailable", status: 503 });
    ctx.setReadsEnabled(true);
    const receipt = await create();
    assert.deepEqual(await create(), receipt);
    assert.equal(receipt.pullId, id);
    assert.equal(receipt.dataUpload.dataVersion, 1);
    const info = () => invoke(b, "projects.pull.get", { pullId: id });
    const initial = await info();
    assert.equal(initial.headSha, headSha);
    assert.equal(initial.dataVersion, 1);
    return run(ctx, { ...files, id, initial, info });
  });
}
test("DR-01/15 a mixed pull requires an RDB member's approval and rolls back its added column if Git refuses", async (t) => {
  await withMixedPull(t, async ({ a, b, base, db, invoke }, { id, headSha, gh, git, repo, before, initial }) => {
    const approve = () => invoke(b, "projects.review.submit", {
      id: postId(), pullId: id, headSha, expectedDataVersion: 1,
      verdict: "approve", body: "Checked the file, column and row",
    });
    const merge = () => invoke(a, "projects.pull.merge", {
      pullId: id, headSha, expectedDataVersion: 1, method: "squash",
    });
    const checkOriginal = async () => {
      assert.equal(await repo.ref("main"), before);
      const [person] = await db.$client`select name from public.people where id=1`;
      assert.equal(person.name, "Existing");
      const columns = await db.$client`select column_name from information_schema.columns
        where table_schema='public' and table_name='people' and column_name='segment'`;
      assert.equal(columns.length, 0);
      assert.equal((await invoke(a, "dataHistory.list", { rdb: base.rdb })).items.length, 0);
    };
    const approvalState = async () => (await invoke(a, "pullRequest.getDataChanges", {
      pullRequestId: id, includeReviewState: true,
    })).reviewState.approval;
    await invoke(b, "rdb.leave", { rdbId: base.rdb });
    await approve();
    assert.notEqual(await approvalState(), "current");
    await assert.rejects(merge(), { code: "not_mergeable" });
    await checkOriginal();
    assert.equal(gh.mergeCalls, 0);
    await invoke(b, "rdb.join", { rdbId: base.rdb });
    assert.notEqual(await approvalState(), "current");
    await approve();
    assert.equal(await approvalState(), "current");
    gh.failNextMerge(initial.number);
    await assert.rejects(merge());
    await checkOriginal();
    await merge();
    assert.equal((await git(repo.bare, "show", "main:mixed.md")).trim(), "approved file");
    assert.deepEqual((await db.$client`select name,segment from public.people where id=1`)[0],
      { name: "Approved data", segment: "smb" });
    const history = (await invoke(a, "dataHistory.list", { rdb: base.rdb })).items;
    assert.equal(history.length, 1);
    assert.equal(history[0].pullRequest.id, id);
  }, async ({ a, base, scope, snapshot, invoke, command }) => {
    const working = await snapshot();
    const { changes } = await invoke(a, "table.alter", {
      ...base, local_changes: working.changes, includeTargetId: true,
      addColumn: { name: "segment", type: "text", nullable: false, defaultValue: "'smb'" },
    });
    await command("local.data.record", {
      ...scope, baseHash: working.hash, requestId: postId(), changes,
    });
    const staged = (await snapshot()).changes;
    assert.equal(staged.length, 2);
    assert.equal(new Set(staged.map(change => change.targetId)).size, 1);
  });
});

test("DR-15/22 one reviewed mixed pull survives the interval between Git and the database commit", async (t) =>
  withMixedPull(
    t,
    async (
      { b, base, db, invoke, setReadsEnabled },
      {
        id,
        headSha,
        initial,
        repo,
        gh,
        info,
        before,
        hook,
        hookKey,
        git,
        createHmac,
      },
    ) => {
      // A linked file PR may be replayed only from its own exact data version.
      await db.$client`update work_system_internal.project_pull_requests set data_version=2 where thread_id=${id}`;
      try {
        await assert.rejects(
          invoke(b, "table.rows", { ...base, local_changes: [] }),
          { code: "invalid_input" },
        );
      } finally {
        await db.$client`update work_system_internal.project_pull_requests set data_version=1 where thread_id=${id}`;
      }
      assert.equal(
        (await invoke(b, "table.rows", { ...base, local_changes: [] })).rows[0]
          .values.name,
        "Approved data",
      );
      const version = 1;
      const approval = {
        pullId: id,
        id: postId(),
        verdict: "approve",
        body: "Reviewed Git and data",
        headSha,
        expectedDataVersion: version,
      };
      const merge = () =>
        invoke(b, "projects.pull.merge", {
          pullId: id,
          headSha,
          expectedDataVersion: version,
          method: "squash",
        });
      await assert.rejects(merge(), { code: "not_mergeable" });
      await assert.rejects(
        invoke(b, "projects.review.submit", {
          ...approval,
          expectedDataVersion: 2,
        }),
        { code: "pull_request_changed" },
      );
      await invoke(b, "projects.review.submit", approval);
      assert.equal(
        (
          await invoke(b, "pullRequest.getDataChanges", {
            pullRequestId: id,
            includeReviewState: true,
          })
        ).reviewState.approval,
        "current",
      );
      await assert.rejects(
        invoke(b, "pullRequest.merge", {
          pullRequestId: id,
          expectedDataVersion: 1,
        }),
        { code: "not_mergeable" },
      );
      const state = async () => ({
        mainSha: await repo.ref("main"),
        file: await git(repo.bare, "show", "main:mixed.md").then(
          (text) => text.trim(),
          () => null,
        ),
        row: (
          await db.$client`select xmin::text xid,ctid::text tid,name from public.people where id=1`
        )[0],
        name: (await db.$client`select name from public.people where id=1`)[0]
          .name,
        issue: (
          await db
            .select()
            .from(projectIssues)
            .where(eq(projectIssues.threadId, base.branch))
        )[0].status,
        history: (await invoke(b, "dataHistory.list", { rdb: base.rdb })).items,
        activities: Array.from(
          await db.$client`select kind,count(*)::int as count from work_system_internal.project_pull_activities where pull_id=${id} and kind in ('files_merged','merged') group by kind order by kind`,
        ),
      });
      setReadsEnabled(false);
      await assert.rejects(merge(), { code: "rdb_unavailable", status: 503 });
      assert.equal(gh.mergeCalls, 0);
      assert.equal((await state()).name, "Existing");
      setReadsEnabled(true);
      gh.failNextMerge(initial.number);
      await assert.rejects(merge());
      assert.equal(await repo.ref("main"), before);
      assert.equal((await state()).name, "Existing");
      assert.equal((await state()).history.length, 0);
      await db.$client`alter table work_system_internal.data_pull_history add constraint fail_mixed_after_git check(false) not valid`;
      try {
        const partial = await merge();
        assert.equal(partial.state, "files_merged");
      } finally {
        await db.$client`alter table work_system_internal.data_pull_history drop constraint fail_mixed_after_git`;
      }
      assert.equal(
        (await git(repo.bare, "show", "main:mixed.md")).trim(),
        "approved file",
      );
      assert.notEqual(await repo.ref("main"), before);
      assert.equal((await state()).name, "Existing");
      assert.notEqual((await state()).issue, "completed");
      assert.equal((await state()).history.length, 0);
      const delivery = randomUUID(),
        body = JSON.stringify({
          action: "closed",
          installation: { id: 702 },
          repository: { id: 703 },
          number: initial.number,
        });
      const deliverHook = async (deliveryId) => {
        const response = await hook.request("http://localhost/webhook", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-github-event": "pull_request",
            "x-github-delivery": deliveryId,
            "x-hub-signature-256":
              "sha256=" +
              createHmac("sha256", hookKey).update(body).digest("hex"),
          },
          body,
        });
        assert.equal(response.status, 204);
      };
      const beforeHook = await state();
      assert.deepEqual(beforeHook.activities, [
        { kind: "files_merged", count: 1 },
      ]);
      await deliverHook(delivery);
      await deliverHook(delivery);
      await deliverHook(randomUUID());
      assert.equal((await info()).state, "files_merged");
      assert.deepEqual(await state(), beforeHook);
      assert.notEqual((await state()).issue, "completed");
      const calls = gh.mergeCalls;
      const apply = {
        pullRequestId: id,
        requestId: postId(),
        expectedDataVersion: version,
      };
      const result = await invoke(b, "pullRequest.applyData", apply);
      assert.equal(result.state, "merged");
      assert.deepEqual(await invoke(b, "pullRequest.applyData", apply), result);
      assert.equal(gh.mergeCalls, calls);
      const final = await state();
      assert.equal(final.mainSha, beforeHook.mainSha);
      assert.equal(final.file, "approved file");
      assert.equal(final.name, "Approved data");
      assert.equal(final.issue, "completed");
      assert.equal(final.history.length, 1);
      assert.equal(final.history[0].pullRequest.id, id);
      assert.deepEqual(final.activities, [
        { kind: "files_merged", count: 1 },
        { kind: "merged", count: 1 },
      ]);
      assert.equal((await info()).state, "merged");
      await deliverHook(delivery);
      await deliverHook(randomUUID());
      assert.equal((await info()).state, "merged");
      assert.deepEqual(await state(), final);
      assert.equal(gh.mergeCalls, calls);
      assert.deepEqual(await invoke(b, "pullRequest.applyData", apply), result);
    },
  ));

test("DR-22 restarts the HTTP dispatcher after Git merged and before the PG commit", async (t) =>
  withMixedPull(
    t,
    async (
      { b, base, db, invoke, databaseDir },
      { id, headSha, gh, repo, initial, hookKey, createHmac, git },
    ) => {
      const { fork } = await import("node:child_process");
      const { once } = await import("node:events");
      const { cp, mkdir, readFile, symlink, writeFile } = await import(
        "node:fs/promises"
      );
      const { createInterface } = await import("node:readline");
      const { fileURLToPath } = await import("node:url");
      const { setTimeout: sleep } = await import("node:timers/promises");
      const password = await readFile(
        join(databaseDir, "postgres.secret"),
        "utf8",
      );
      const [{ port }] = await db.$client`select inet_server_port() as port`;
      // Run start.ts from an isolated installed release against the fixture's PostgreSQL.
      const root = process.env.WORK_SYSTEM_DATA_DIR;
      const release = join(root, "releases", "b".repeat(40), "apps/server");
      const data = join(root, "db", "current");
      const server = fileURLToPath(
        new URL("../../apps/server/", import.meta.url),
      );
      await mkdir(release, { recursive: true });
      await mkdir(data, { recursive: true });
      await writeFile(join(root, "service.py"), "");
      await cp(join(server, "src"), join(release, "src"), { recursive: true });
      await cp(join(server, "package.json"), join(release, "package.json"));
      await symlink(
        join(server, "node_modules"),
        join(release, "node_modules"),
      );
      await cp(join(root, "auth.secret"), join(data, "auth.secret"));
      const sandbox = await readFile(
        join(databaseDir, "sql-sandbox.secret"),
        "utf8",
      );
      const children = [];
      async function start() {
        const child = fork(join(release, "src/start.ts"), [], {
          cwd: server,
          execArgv: [
            "--import",
            "tsx",
            "--import",
            new URL("./project-flow/mixed-merge-process.mjs", import.meta.url)
              .href,
          ],
          stdio: ["ignore", "pipe", "inherit", "ipc"],
          env: {
            ...process.env,
            HOME: root,
            HOST: "127.0.0.1",
            PORT: "0",
            DATABASE_URL: `postgres://work_system:${password}@127.0.0.1:${port}/postgres`,
            WORK_SYSTEM_DATA_DIR: data,
            WORK_SYSTEM_SQL_SANDBOX_PASSWORD: sandbox,
            QA_GITHUB_ORIGIN: gh.url,
          },
        });
        const exit = once(child, "exit");
        children.push({ child, exit });
        let origin;
        for await (const line of createInterface({ input: child.stdout })) {
          if (line.startsWith("WORK_SYSTEM_URL=")) {
            origin = line.slice("WORK_SYSTEM_URL=".length);
            break;
          }
        }
        assert.ok(origin, "HTTP dispatcher stopped before listening");
        const send = (name, input) =>
          fetch(origin + "/api/commands/" + name, {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              Cookie: b.state.headers.get("cookie"),
            },
            body: JSON.stringify(input),
          });
        return { child, exit, send, origin };
      }
      await invoke(b, "projects.review.submit", {
        pullId: id,
        id: postId(),
        verdict: "approve",
        headSha,
        expectedDataVersion: 1,
        body: "Both",
      });
      const stamp = async () =>
        (
          await db.$client`select obj_description(to_regnamespace('work_system_external_read_control'), 'pg_namespace') as stamp`
        )[0].stamp;
      assert.equal(await stamp(), null);
      try {
        const first = await start();
        const enrolled = await stamp();
        assert.match(enrolled, /^ws-read-v1\//);
        await db.$client.begin(async (tx) => {
          // A conflicting table lock blocks only the history INSERT, after the Git PUT.
          await tx`lock table work_system_internal.data_pull_history in share mode`;
          let early;
          const pending = first
            .send("projects.pull.merge", {
              pullId: id,
              headSha,
              expectedDataVersion: 1,
              method: "squash",
            })
            .then(async (r) => {
              early = await r.json();
            })
            .catch(() => undefined);
          const until = Date.now() + 15000;
          let waiting = false;
          while (!waiting && !early && Date.now() < until) {
            [{ waiting }] =
              await tx`select exists(select 1 from pg_locks where relation='work_system_internal.data_pull_history'::regclass and mode='RowExclusiveLock' and not granted) as waiting`;
            if (!waiting) await sleep(20);
          }
          assert.equal(waiting, true, JSON.stringify(early));
          assert.equal(
            (await git(repo.bare, "show", "main:mixed.md")).trim(),
            "approved file",
          );
          first.child.kill("SIGKILL");
          await first.exit;
          await pending;
        });
        assert.equal(
          (await db.$client`select name from public.people where id=1`)[0].name,
          "Existing",
        );
        assert.equal(
          (await invoke(b, "dataHistory.list", { rdb: base.rdb })).items.length,
          0,
        );
        const next = await start();
        assert.notEqual(next.child.pid, first.child.pid);
        assert.equal(await stamp(), enrolled);
        const body = JSON.stringify({
          action: "closed",
          installation: { id: 702 },
          repository: { id: 703 },
          number: initial.number,
        });
        const delivery = randomUUID();
        for (let i = 0; i < 2; i++)
          assert.equal(
            (
              await fetch(next.origin + "/github/webhook", {
                method: "POST",
                headers: {
                  "content-type": "application/json",
                  "x-github-event": "pull_request",
                  "x-github-delivery": delivery,
                  "x-hub-signature-256":
                    "sha256=" +
                    createHmac("sha256", hookKey).update(body).digest("hex"),
                },
                body,
              })
            ).status,
            204,
          );
        assert.equal(
          (await (await next.send("projects.pull.get", { pullId: id })).json())
            .state,
          "files_merged",
        );
        const apply = {
          pullRequestId: id,
          headSha,
          expectedDataVersion: 1,
          requestId: postId(),
        };
        const applied = await (
          await next.send("pullRequest.applyData", apply)
        ).json();
        assert.equal(applied.state, "merged", JSON.stringify(applied));
        assert.deepEqual(
          await (await next.send("pullRequest.applyData", apply)).json(),
          applied,
        );
        assert.equal(
          (await invoke(b, "dataHistory.list", { rdb: base.rdb })).items.length,
          1,
        );
        assert.equal(
          (await db.$client`select name from public.people where id=1`)[0].name,
          "Approved data",
        );
        assert.equal(gh.mergeCalls, 1);
      } finally {
        for (const { child, exit } of children) {
          if (child.exitCode === null && child.signalCode === null)
            child.kill("SIGTERM");
          await exit;
        }
      }
    },
  ));

for (const editAfterGit of [false, true])
  test(
    "ST-07/DR-18 " +
      (editAfterGit
        ? "requires a new approval and Apply when the pending data changes"
        : "completes an Issue only after applying the exact approved mixed pull"),
    async (t) =>
      withMixedPull(t, async (ctx, { id, headSha, gh, info }) => {
        const { a, b, base, db, invoke } = ctx;
        await assert.rejects(
          invoke(b, "projects.issue.completion", { threadId: base.branch }),
          { code: "not_mergeable" },
        );
        const confirmation = {
          pullId: id,
          headSha,
          expectedDataVersion: 1,
          method: "squash",
        };
        const input = {
          threadId: base.branch,
          status: "completed",
          requestId: postId(),
          confirmMerges: [confirmation],
        };
        const complete = () => invoke(b, "projects.issue.update", input);
        await assert.rejects(complete(), { code: "not_mergeable" });
        await invoke(b, "projects.review.submit", {
          pullId: id,
          id: postId(),
          verdict: "approve",
          body: "Both changes",
          headSha,
          expectedDataVersion: 1,
        });
        const completion = await invoke(b, "projects.issue.completion", {
          threadId: base.branch,
        });
        assert.deepEqual(
          completion.pulls.map((p) => [
            p.pullId,
            p.headSha,
            p.expectedDataVersion,
          ]),
          [[id, headSha, 1]],
        );
        await assert.rejects(
          invoke(b, "projects.issue.update", {
            ...input,
            confirmMerges: [{ ...confirmation, expectedDataVersion: 2 }],
          }),
          { code: "pull_request_changed" },
        );
        ctx.setReadsEnabled(false);
        await assert.rejects(complete(), { code: "rdb_unavailable", status: 503 });
        assert.equal(gh.mergeCalls, 0);
        ctx.setReadsEnabled(true);
        await db.$client`alter table work_system_internal.data_pull_history add constraint interrupt_completion check(false) not valid`;
        try {
          await assert.rejects(complete());
        } finally {
          await db.$client`alter table work_system_internal.data_pull_history drop constraint interrupt_completion`;
        }
        const calls = gh.mergeCalls;
        assert.equal(calls, 1);
        assert.equal(
          (await db.$client`select name from public.people where id=1`)[0].name,
          "Existing",
        );
        assert.notEqual(
          (await invoke(b, "projects.issue.get", { threadId: base.branch }))
            .status,
          "completed",
        );
        if (editAfterGit) {
          await invoke(b, "projects.pull.refresh", { pullId: id });
          assert.equal((await info()).state, "files_merged");
          const snapshot = await ctx.snapshot();
          await ctx.command("local.data.discard", {
            ...ctx.scope,
            requestId: postId(),
            baseHash: snapshot.hash,
            changes: snapshot.changes.map(({ id, version }) => ({
              id,
              version,
            })),
          });
          await ctx.edit("1", { name: "Reviewed again" });
          await invoke(a, "pullRequest.addDataChanges", {
            pullRequestId: id,
            expectedDataVersion: 1,
            requestId: postId(),
            dataChanges: (await ctx.snapshot()).changes,
          });
          const apply = {
            pullRequestId: id,
            requestId: postId(),
            expectedDataVersion: 2,
            headSha,
          };
          await assert.rejects(invoke(b, "pullRequest.applyData", apply), {
            code: "not_mergeable",
          });
          await invoke(b, "projects.review.submit", {
            pullId: id,
            id: postId(),
            headSha,
            expectedDataVersion: 2,
            verdict: "approve",
            body: "Reviewed pending data",
          });
          await assert.rejects(
            invoke(b, "projects.issue.update", {
              ...input,
              confirmMerges: [{ ...confirmation, expectedDataVersion: 2 }],
            }),
            { code: "pull_request_changed" },
          );
          assert.equal(
            (await invoke(b, "pullRequest.applyData", apply)).state,
            "merged",
          );
          assert.equal(
            (await invoke(b, "projects.issue.get", { threadId: base.branch }))
              .status,
            "completed",
          );
        } else {
          const done = await complete();
          assert.equal(done.status, "completed");
          assert.deepEqual(await complete(), done);
        }
        assert.equal(gh.mergeCalls, calls);
        assert.equal((await info()).state, "merged");
        assert.equal(
          (await db.$client`select name from public.people where id=1`)[0].name,
          editAfterGit ? "Reviewed again" : "Approved data",
        );
        assert.equal(
          (await invoke(b, "dataHistory.list", { rdb: base.rdb })).items.length,
          1,
        );
      }),
  );

for (const withTable of [false, true]) {
  test(
    "DE-07 reviews a new schema " +
      (withTable ? "with its dependent table" : "alone"),
    async (t) =>
      withBranch(t, async (ctx) => {
        const { a, b, base, db, invoke } = ctx;
        const schema = 'Sales "West"',
          table = schema;
        const input = {
          rdb: base.rdb,
          branch: base.branch,
          local_changes: [],
          schema,
        };
        const calc = async () =>
          (await invoke(a, "schema.create", input)).changes[0];
        ctx.setReadsEnabled(false);
        await assert.rejects(calc(), { code: "rdb_unavailable", status: 503 });
        ctx.setReadsEnabled(true);
        const record = (proposal, seq) => {
          const { branch, ...rest } = proposal;
          assert.equal(branch, base.branch);
          return {
            ...rest,
            id: postId(),
            targetId: postId(),
            seq,
            version: 1,
            recordedBy: a.id,
            recordedAgent: null,
            recordedAt: new Date().toISOString(),
          };
        };
        const submit = (id, changes) =>
          invoke(a, "pullRequest.createData", {
            id,
            parentThreadId: base.branch,
            visibility: "public",
            body: "Create regional schema",
            pull_request: { draft: false, data_changes: changes },
          });
        const pullId = postId();
        for (const reserved of [
          "work_system",
          "work_system_internal",
          "work_system_ref",
          "work_system_demo",
          "pg_test",
          "information_schema",
        ])
          await assert.rejects(
            invoke(a, "schema.create", { ...input, schema: reserved }),
            { code: "invalid_input", message: "This schema name is reserved." },
          );
        if (!withTable) {
          const [{ name }] =
            await db.$client`select current_database() as name`;
          await db.$client`revoke create on database ${db.$client(name)} from ws_sql_writer`;
          try {
            await assert.rejects(calc(), {
              code: "sql_setup_required",
              message:
                "Database roles are required to run SQL or change the schema.",
            });
          } finally {
            await db.$client`grant create on database ${db.$client(name)} to ws_sql_writer`;
          }
        }
        const parent = record(await calc(), 1);
        const changes = [parent];
        if (withTable) {
          const tableInput = {
            ...input,
            table,
            columns: [{ name: "id", type: "integer", primaryKey: true }],
          };
          await assert.rejects(invoke(a, "table.create", tableInput), {
            code: "invalid_input",
          });
          const child = record(
            (
              await invoke(a, "table.create", {
                ...tableInput,
                local_changes: [parent],
              })
            ).changes[0],
            2,
          );
          assert.deepEqual(child.after.createdSchema, {
            id: parent.id,
            version: 1,
            targetId: parent.targetId,
          });
          for (const invalid of [
            [child],
            [parent, { ...child, seq: 0 }],
            [parent, { ...child, targetId: parent.targetId }],
            [
              parent,
              {
                ...child,
                after: {
                  ...child.after,
                  createdSchema: { ...child.after.createdSchema, version: 2 },
                },
              },
            ],
          ])
            await assert.rejects(submit(pullId, invalid), {
              code: "invalid_input",
            });
          changes.push(child);
        }
        const first = await submit(pullId, changes);
        assert.deepEqual(
          (await submit(pullId, changes)).dataUpload,
          first.dataUpload,
        );
        const names = async () =>
          (await invoke(b, "schema.list", { rdb: base.rdb })).schemas;
        assert.ok(!(await names()).some((s) => s.name === schema));
        const addr = { pullRequestId: pullId, rdb: base.rdb, schema };
        assert.deepEqual(
          (
            await invoke(b, "dataDiff.get", {
              ...addr,
              includeSchemaCreates: true,
            })
          ).changes,
          [parent],
        );
        if (withTable)
          assert.deepEqual(
            (
              await invoke(b, "dataDiff.get", {
                ...addr,
                table,
                includeTableCreates: true,
              })
            ).changes,
            [changes[1]],
          );
        const read = () =>
          invoke(b, "pullRequest.getDataChanges", {
            pullRequestId: pullId,
            includeConflicts: true,
          });
        const summary = await read();
        assert.equal(summary.databases[0].targets.length, changes.length);
        assert.equal(
          summary.databases[0].targets.find(
            (c) => c.targetId === parent.targetId,
          ).targetKind,
          "schema",
        );
        assert.ok(
          summary.databases[0].targets.every((c) => c.conflictCount === 0),
        );
        await approve(ctx, pullId, 1);
        const merge = () =>
          invoke(b, "pullRequest.merge", {
            pullRequestId: pullId,
            expectedDataVersion: 1,
          });
        await invoke(b, "rdb.leave", { rdbId: base.rdb });
        await assert.rejects(merge(), { code: "forbidden" });
        await invoke(b, "rdb.join", { rdbId: base.rdb });
        await db.$client`create schema "Sales ""West"""`;
        const before =
          await db.$client`select oid::text as id from pg_namespace where nspname=${schema}`;
        assert.equal((await read()).mergeBlock.code, "conflicts");
        await assert.rejects(merge(), { code: "not_mergeable" });
        assert.deepEqual(
          Array.from(
            await db.$client`select oid::text as id from pg_namespace where nspname=${schema}`,
          ),
          Array.from(before),
        );
        assert.equal(
          (await invoke(b, "dataHistory.list", { rdb: base.rdb, schema })).items
            .length,
          0,
        );
        await db.$client`drop schema "Sales ""West"""`;
        if (withTable) {
          await db.$client`alter table work_system_internal.data_pull_history add constraint fixture_block_history check(false) not valid`;
          try {
            await assert.rejects(merge());
            assert.equal(
              (
                await db.$client`select 1 from pg_namespace where nspname=${schema}`
              ).length,
              0,
            );
            assert.equal(
              (await invoke(b, "dataHistory.list", { rdb: base.rdb, schema }))
                .items.length,
              0,
            );
          } finally {
            await db.$client`alter table work_system_internal.data_pull_history drop constraint fixture_block_history`;
          }
        }
        const [{ seq }] =
          await db.$client`select max(sequence) as seq from work_system_internal.ws_event`;
        const [one, retry] = await Promise.all([merge(), merge()]);
        assert.deepEqual(one, retry);
        assert.equal(
          (await names()).find((s) => s.name === schema).table_count,
          withTable ? 1 : 0,
        );
        const events =
          await db.$client`select type from work_system_internal.ws_event where sequence>${seq} and type='rdb.schemaChanged'`;
        assert.equal(events.length, 1);
        const [owner] =
          await db.$client`select pg_get_userbyid(nspowner) as name,has_schema_privilege('ws_sql_reader',oid,'USAGE') as readable from pg_namespace where nspname=${schema}`;
        assert.deepEqual(
          { ...owner },
          { name: "ws_sql_writer", readable: true },
        );
        const history = await invoke(b, "dataHistory.get", {
          rdb: base.rdb,
          id: one.applyId,
        });
        assert.deepEqual(history.changes, changes);
        assert.equal(
          (await invoke(b, "dataHistory.list", { rdb: base.rdb, schema })).items
            .length,
          1,
        );
        if (withTable)
          assert.ok(
            (
              await invoke(b, "table.list", { rdb: base.rdb, schema })
            ).tables.some((c) => c.name === table),
          );
      }),
  );
}

test("DR-01 a child calculated from a published schema needs approval of their combined version", async (t) =>
  withBranch(t, async (ctx) => {
    const { a, b, base, db, invoke } = ctx;
    const input = {
      rdb: base.rdb,
      branch: base.branch,
      schema: "regional",
      local_changes: [],
    };
    const stamp = ({ branch, ...calculated }) => {
      assert.equal(branch, base.branch);
      return {
        ...calculated,
        id: postId(),
        targetId: postId(),
        version: 1,
        seq: 1,
        recordedAt: new Date().toISOString(),
        recordedBy: a.id,
        recordedAgent: null,
      };
    };
    const parent = stamp((await invoke(a, "schema.create", input)).changes[0]);
    const pullRequestId = postId();
    await invoke(a, "pullRequest.createData", {
      id: pullRequestId,
      parentThreadId: base.branch,
      body: "Create schema",
      visibility: "public",
      pull_request: { draft: false, data_changes: [parent] },
    });
    await approve(ctx, pullRequestId, 1);
    const child = stamp(
      (
        await invoke(a, "table.create", {
          ...input,
          table: "items",
          columns: [{ name: "id", type: "integer" }],
        })
      ).changes[0],
    );
    assert.deepEqual(child.after.createdSchema, {
      id: parent.id,
      version: parent.version,
      targetId: parent.targetId,
    });
    const add = {
      pullRequestId,
      requestId: postId(),
      expectedDataVersion: 1,
      dataChanges: [child],
    };
    const ack = await invoke(a, "pullRequest.addDataChanges", add);
    assert.equal(ack.dataVersion, 2);
    assert.deepEqual(await invoke(a, "pullRequest.addDataChanges", add), ack);
    const merge = () =>
      invoke(b, "pullRequest.merge", { pullRequestId, expectedDataVersion: 2 });
    await assert.rejects(merge(), { code: "not_mergeable" });
    assert.equal(
      (await db.$client`select to_regnamespace('regional') as oid`)[0].oid,
      null,
    );
    await approve(ctx, pullRequestId, 2);
    const result = await merge();
    const entry = await invoke(b, "dataHistory.get", {
      rdb: base.rdb,
      id: result.applyId,
    });
    assert.deepEqual(
      entry.changes.map((c) => [c.id, c.seq]),
      [
        [parent.id, 1],
        [child.id, 2],
      ],
    );
    assert.equal(
      (await db.$client`select to_regclass('regional.items')::text as tbl`)[0]
        .tbl,
      "regional.items",
    );
  }));

test("DR-09/10/11 a mixed review keeps actual row and cell anchors private across GitHub replay and a new data version", async (t) => {
  const { checkReviewDataComments } = await import(
    "./project-flow/review-data-comments.mjs"
  );
  await withMixedPull(t, checkReviewDataComments);
});

for (const combined of [false, true]) {
  test(
    "DR-04/05 attaches " +
      (combined
        ? "files and selected data atomically"
        : "only files to the original data review"),
    async (t) => {
      const opening = Promise.withResolvers(),
        release = Promise.withResolvers();
      let creates = 0;
      await withPushedIssueBranch(
        t,
        async (ctx, { headSha, gh, repo, before, git }) => {
          const {
            a,
            b,
            db,
            invoke,
            scope,
            base,
            projectId,
            transport,
            secret,
          } = ctx;
          // A separate project and RDB member may merge an approved data-only pull.
          const { signup } = await import(
            "../../apps/server/test/directory-session.fixture.mjs"
          );
          const c = await signup({ db }, "Third", base.rdb, secret);
          const [{ channelId }] = await db
            .select({ channelId: threads.channelId })
            .from(threads)
            .where(eq(threads.id, base.branch));
          await db
            .insert(projectMembers)
            .values({ projectId, userId: c.id, role: "member" });
          await db.insert(channelMembers).values({ channelId, userId: c.id });
          await db.insert(repositoryGrants).values({
            projectId,
            memberId: c.id,
            state: "granted",
            login: "third",
          });
          await invoke(c, "rdb.join", { rdbId: base.rdb });
          await ctx.edit("1", { name: "Data v1" });
          const initial = await ctx.snapshot();
          const first = await ctx.command("local.data.upload", {
            ...scope,
            baseHash: initial.hash,
            targetIds: [initial.changes[0].targetId],
            destination: "create_pull_request",
            body: "Keep this thread",
            draft: false,
          });
          const id = first.requestId,
            review = postId();
          await invoke(b, "thread.create", {
            id: review,
            parentThreadId: id,
            body: "Approved before files",
            review: { data_version: 1, verdict: "approve" },
          });
          const reviews = async () =>
            (
              await invoke(c, "pullRequest.getDataChanges", {
                pullRequestId: id,
                includeReviewState: true,
              })
            ).reviewState;
          assert.equal((await reviews()).approval, "current");
          assert.equal((await reviews()).mergeAllowed, true);
          if (combined) await ctx.edit("1", { name: "Data v2" });
          const dataChanges = (await ctx.snapshot()).changes;
          const input = {
            issueId: base.branch,
            pullId: id,
            requestId: postId(),
            expectedDataVersion: 1,
            headSha,
            ...(combined && { dataChanges }),
          };
          const send = (args = input) =>
            invoke(a, "projects.pull.attachFiles", args);
          if (combined) {
            ctx.setReadsEnabled(false);
            try {
              await assert.rejects(send(), { code: "rdb_unavailable", status: 503 });
              assert.equal(creates, 0);
              assert.equal((await reviews()).approval, "current");
            } finally {
              ctx.setReadsEnabled(true);
            }
          }
          await assert.rejects(send({ ...input, expectedDataVersion: 3 }), {
            code: "pull_request_changed",
          });
          await assert.rejects(send({ ...input, headSha: "f".repeat(40) }), {
            code: "pull_request_changed",
          });
          const info = () => invoke(b, "projects.pull.get", { pullId: id });
          transport.loseNextPostReply();
          const lost = assert.rejects(send(), { status: 503 });
          await Promise.race([
            opening.promise,
            lost.then(() => {
              throw Error("Attachment ended before reaching GitHub");
            }),
          ]);
          let crossed, draft;
          try {
            crossed = assert.rejects(
              invoke(c, "pullRequest.merge", {
                pullRequestId: id,
                expectedDataVersion: 1,
              }),
              { code: combined ? "pull_request_changed" : "not_mergeable" },
            );
            if (!combined)
              draft = invoke(b, "projects.pull.change", {
                pullId: id,
                action: "draft",
              });
            for (let i = 0; ; i++) {
              const [{ waiting }] =
                await db.$client`select count(*)::int as waiting from pg_stat_activity where datname=current_database() and cardinality(pg_blocking_pids(pid))>0`;
              if (waiting >= (combined ? 1 : 2)) break;
              assert.ok(
                i < 200,
                "The third member's merge must wait for the promotion",
              );
              await new Promise((r) => setTimeout(r, 10));
            }
            assert.equal(await repo.ref("main"), before);
          } finally {
            release.resolve();
          }
          const [, , changedState] = await Promise.all([lost, crossed, draft]);
          if (!combined) {
            assert.equal(changedState.state, "draft");
            assert.equal((await info()).state, "draft");
            assert.equal(
              (
                await invoke(b, "projects.pull.change", {
                  pullId: id,
                  action: "ready",
                })
              ).state,
              "open",
            );
          }
          const result = await send(),
            version = combined ? 2 : 1;
          assert.equal(result.pullId, id);
          assert.equal(result.headSha, headSha);
          assert.equal(result.dataVersion, version);
          if (combined)
            assert.deepEqual(result.dataUpload, {
              requestId: input.requestId,
              dataVersion: version,
              accepted: dataChanges.map(({ id, version }) => ({ id, version })),
            });
          else assert.equal(result.dataUpload, undefined);
          assert.deepEqual(await send(), result);
          assert.equal(creates, 1);
          assert.equal((await info()).number, result.number);
          await assert.rejects(send({ ...input, headSha: "f".repeat(40) }), {
            code: "pull_request_changed",
          });
          const timeline = await invoke(b, "projects.pull.timeline", {
            pullId: id,
          });
          const commits = timeline.activities.filter(
            (item) => item.kind === "commit" && item.headSha === headSha,
          );
          assert.equal(commits.length, 1);
          assert.equal(commits[0].commitMessage, "Mixed file");
          assert.equal((await reviews()).approval, "stale");
          assert.equal((await reviews()).latestReviews[0].threadId, review);
          assert.equal(
            (await invoke(b, "thread.get", { threadId: id })).thread.body,
            "Keep this thread",
          );
          assert.equal(
            (await invoke(b, "thread.get", { threadId: review })).thread.body,
            "Approved before files",
          );
          const merge = () =>
            invoke(b, "projects.pull.merge", {
              pullId: id,
              headSha,
              expectedDataVersion: version,
              method: "squash",
            });
          await assert.rejects(merge(), { code: "not_mergeable" });
          assert.equal(
            (await db.$client`select name from public.people where id=1`)[0]
              .name,
            "Existing",
          );
          assert.equal(
            (await invoke(b, "dataHistory.list", { rdb: base.rdb })).items
              .length,
            0,
          );
          await invoke(b, "projects.review.submit", {
            pullId: id,
            id: postId(),
            verdict: "approve",
            body: "Reviewed both",
            expectedDataVersion: version,
            headSha,
          });
          assert.equal((await reviews()).approval, "current");
          assert.equal((await merge()).state, "merged");
          assert.deepEqual(await send(), result);
          assert.equal(creates, 1);
          assert.equal(gh.mergeCalls, 1);
          assert.equal(
            (await git(repo.bare, "show", "main:mixed.md")).trim(),
            "approved file",
          );
          assert.equal(
            (await db.$client`select name from public.people where id=1`)[0]
              .name,
            combined ? "Data v2" : "Data v1",
          );
          const history = (
            await invoke(b, "dataHistory.list", { rdb: base.rdb })
          ).items;
          assert.equal(history.length, 1);
          assert.equal(history[0].pullRequest.id, id);
        },
        async (req, url) => {
          if (req.method === "POST" && url.pathname.endsWith("/pulls")) {
            creates++;
            opening.resolve();
            await release.promise;
          }
        },
      );
    },
  );
}

test("DR-04 recovers a draft attachment opened on GitHub before the command rolled back", async (t) =>
  withPushedIssueBranch(t, async (ctx, { gh, headSha }) => {
    const { a, b, scope, base, command, invoke } = ctx;
    await ctx.edit("1", { name: "Draft data" });
    const s = await ctx.snapshot();
    const { requestId: pullId } = await command("local.data.upload", {
      ...scope,
      baseHash: s.hash,
      targetIds: [s.changes[0].targetId],
      destination: "create_pull_request",
      body: "Author's draft",
      draft: true,
    });
    await invoke(b, "rdb.leave", { rdbId: base.rdb });
    const input = {
      pullId,
      issueId: base.branch,
      requestId: postId(),
      headSha,
      expectedDataVersion: 1,
    };
    const submit = (args = input) =>
      invoke(b, "projects.pull.attachFiles", args);
    await assert.rejects(submit({ ...input, dataChanges: s.changes }), {
      code: "forbidden",
    });
    gh.discovery.failCreateResponse = true;
    await assert.rejects(submit(), { code: "github_unreachable" });
    assert.equal(gh.changes.filter((x) => x.action === "create").length, 1);
    await assert.rejects(invoke(a, "projects.pull.get", { pullId }), {
      code: "not_found",
    });
    await assert.rejects(submit({ ...input, requestId: postId() }), {
      code: "conflict",
    });
    const result = await submit();
    assert.deepEqual(await submit(), result);
    assert.equal(gh.changes.filter((x) => x.action === "create").length, 1);
    assert.equal(result.dataVersion, 1);
    const pull = await invoke(a, "projects.pull.get", { pullId });
    assert.equal(pull.authorId, a.id);
    assert.equal(pull.state, "draft");
    assert.equal(
      (await invoke(a, "thread.get", { threadId: pullId })).thread.authorId,
      a.id,
    );
    await invoke(b, "rdb.join", { rdbId: base.rdb });
  }));

test("03 RV-13: a review requested on a data PR reaches GitHub when files are attached", async (t) =>
  withPushedIssueBranch(t, async (ctx, { headSha }) => {
    const { a, b, scope, base, command, invoke } = ctx;
    await ctx.edit("1", { name: "Requested data" });
    const s = await ctx.snapshot();
    const { requestId: pullId } = await command("local.data.upload", {
      ...scope,
      baseHash: s.hash,
      targetIds: [s.changes[0].targetId],
      destination: "create_pull_request",
      body: "Data first",
      draft: false,
    });
    await invoke(a, "pullRequest.requestDataReview", {
      pullRequestId: pullId,
      memberId: b.id,
      requestId: postId(),
      remove: false,
    });
    await invoke(a, "projects.pull.attachFiles", {
      pullId,
      issueId: base.branch,
      requestId: postId(),
      headSha,
      expectedDataVersion: 1,
    });
    const attached = await invoke(a, "projects.pull.get", { pullId });
    assert.deepEqual(attached.reviewers, ["flow-reviewer"]);
    assert.deepEqual(attached.requestedMemberIds, [b.id]);

    // Removing it on the PR also ends the request made before GitHub had it.
    await invoke(a, "projects.pull.requestReview", {
      pullId,
      memberId: b.id,
      remove: true,
    });
    const removed = await invoke(a, "projects.pull.get", { pullId });
    assert.deepEqual(removed.reviewers, []);
    assert.equal(removed.requestedMemberIds, undefined);
  }));

test("08 3.1 merges reviewed customer edits against the current member and original row", async (t) =>
  withBranch(t, async (ctx) => {
    const { a, b, command, db, invoke } = ctx;
    const { addr, relationOid, original, rows } = await createReviewedCustomers(
      ctx,
      [
        {
          name: "discussion",
          type: "text",
          nullable: true,
          references: {
            schema: "work_system",
            table: "threads",
            column: "id",
            onDelete: "SET NULL",
          },
        },
      ],
    );
    async function propose(values) {
      const { threadId: branch } = await invoke(a, "projects.issue.create", {
        channelId: ctx.channelId,
        title: "Update customer 2",
        body: "Review the recorded edit.",
      });
      const scope = { ...ctx.scope, branch };
      const snapshot = () => command("local.data.getChanges", scope);
      const input = {
        ...addr,
        branch,
        relationOid,
        local_changes: [],
        row_key: {
          kind: "primary",
          columns: [{ name: "id", type: "int8" }],
          oldValues: [{ type: "int8", text: "2" }],
        },
      };
      const opened = await invoke(a, "row.beginEdit", input);
      const { changes } = await invoke(a, "row.update", {
        ...input,
        ...opened,
        values,
      });
      await command("local.data.record", {
        ...scope,
        requestId: postId(),
        baseHash: (await snapshot()).hash,
        changes,
      });
      const local = await snapshot();
      const { requestId: pullRequestId } = await command("local.data.upload", {
        ...scope,
        baseHash: local.hash,
        targetIds: [local.changes[0].targetId],
        destination: "create_pull_request",
        draft: false,
        body: "Customer edit",
      });
      await approve(ctx, pullRequestId, 1);
      return (merger = b) =>
        invoke(merger, "pullRequest.merge", {
          pullRequestId,
          expectedDataVersion: 1,
        });
    }
    const historyCount = async () =>
      Number(
        (
          await db.$client`select count(*) from work_system_internal.data_pull_history`
        )[0].count,
      );
    const start = await historyCount();
    const status = await propose({ status: "inactive" });
    const first = await status();
    assert.equal(first.state, "merged");
    assert.deepEqual(await status(), first);
    assert.deepEqual((await original())[1].values, {
      ...rows[1].values,
      status: "inactive",
    });
    assert.equal(await historyCount(), start + 1);
    const owner = await propose({ owner_id: b.id });
    await invoke(b, "rdb.leave", { rdbId: addr.rdb });
    await assert.rejects(owner(), { code: "forbidden" });
    await assert.rejects(status(), { code: "forbidden" });
    assert.equal(await historyCount(), start + 1);
    await invoke(b, "rdb.join", { rdbId: addr.rdb });
    assert.equal((await original())[1].values.owner_id, a.id);
    const result = await owner();
    assert.deepEqual(await owner(), result);
    assert.equal((await original())[1].values.owner_id, b.id);
    const history = await invoke(b, "dataHistory.get", {
      rdb: addr.rdb,
      id: result.applyId,
    });
    assert.equal(history.actor.id, b.id);
    assert.equal(history.changes[0].after.owner_id.text, b.id);
    const discussion = postId();
    await invoke(a, "thread.create", {
      id: discussion,
      parentThreadId: ctx.base.branch,
      visibility: "private",
      body: "Author's private reference",
    });
    const link = await propose({ discussion });
    await assert.rejects(link(b), { code: "not_mergeable" });
    assert.equal((await original())[1].values.discussion, null);
    assert.equal(await historyCount(), start + 2);
    const linked = await link(a);
    assert.equal((await original())[1].values.discussion, discussion);
    assert.equal(
      (
        await invoke(a, "dataHistory.get", {
          rdb: addr.rdb,
          id: linked.applyId,
        })
      ).actor.id,
      a.id,
    );
    const unrelated = await propose({ status: "verified" });
    await unrelated(b);
    const verified = (await original())[1].values;
    assert.equal(verified.status, "verified");
    assert.equal(verified.discussion, discussion);
    const stale = await propose({ status: "inactive again" });
    const before = await original();
    await db.$client`with old as (delete from public.customers where id=2 returning *) insert into public.customers select * from old`;
    for (let attempt = 0; attempt < 2; attempt++) {
      assert.deepEqual(await owner(), result);
      await assert.rejects(stale(), { code: "not_mergeable" });
      assert.deepEqual(await original(), before);
      assert.equal(await historyCount(), start + 4);
    }
  }));

test("08 3.1 captures and previews row two of approved customers on the device", async (t) =>
  withBranch(t, async (ctx) => {
    const { addr, relationOid, rows, original } =
      await createReviewedCustomers(ctx);
    const { a, base, db, invoke, command, restart } = ctx;
    const { threadId: branch } = await invoke(a, "projects.issue.create", {
      channelId: ctx.channelId,
      title: "Edit approved customers",
      body: "Update the status on row 2.",
    });
    const scope = { ...ctx.scope, branch };
    const snapshot = () => command("local.data.getChanges", scope);
    const rowKey = {
      kind: "primary",
      columns: [{ name: "id", type: "int8" }],
      oldValues: [{ type: "int8", text: "2" }],
    };
    const input = {
      ...addr,
      relationOid,
      branch,
      row_key: rowKey,
      local_changes: [],
    };
    const opened = await invoke(a, "row.beginEdit", input);
    assert.ok(opened.originalRowId);
    assert.deepEqual(
      Object.fromEntries(
        Object.entries(opened.before).map(([k, v]) => [k, v.text]),
      ),
      rows[1].values,
    );
    const { changes } = await invoke(a, "row.update", {
      ...input,
      ...opened,
      values: { status: "inactive" },
    });
    assert.equal(changes[0].originalRowId, opened.originalRowId);
    await command("local.data.record", {
      ...scope,
      baseHash: (await snapshot()).hash,
      requestId: postId(),
      changes,
    });
    const saved = await snapshot();
    await restart();
    assert.equal((await snapshot()).hash, saved.hash);
    const again = await invoke(a, "row.beginEdit", {
      ...input,
      local_changes: saved.changes,
    });
    assert.equal(again.originalRowId, opened.originalRowId);
    assert.equal(again.before.status.text, "inactive");
    assert.deepEqual(await original(), rows);
    const previewInsert = await invoke(a, "row.insert", {
      ...addr,
      branch,
      local_changes: [],
      values: { name: "Preview only", status: "active", owner_id: a.id },
    });
    const proposed = previewInsert.changes[0].after;
    assert.equal(proposed.id.text, "6");
    assert.ok(Number.isFinite(Date.parse(proposed.created_at.text)));
    assert.deepEqual(await original(), rows);
    const changeOwner = (owner_id) =>
      invoke(a, "row.update", { ...input, ...opened, values: { owner_id } });
    assert.equal(
      (await changeOwner(ctx.b.id)).changes[0].after.owner_id.text,
      ctx.b.id,
    );
    await assert.rejects(changeOwner(randomUUID()), { code: "conflict" });
    const duplicate = await invoke(a, "row.update", {
      ...input,
      ...opened,
      values: { name: "Unique preview" },
    });
    const invalid = {
      ...saved.changes[0],
      after: { name: { type: "text", text: "Customer 1" } },
    };
    const replay = await invoke(a, "table.rows", {
      ...addr,
      branch,
      local_changes: [invalid],
    });
    assert.ok(replay.conflicts.includes(invalid.id));
    assert.deepEqual(
      (await original()).map((r) => r.values),
      rows.map((r) => r.values),
    );
    assert.equal(duplicate.changes[0].originalRowId, opened.originalRowId);

    const target = { schema: addr.schema, table: addr.table, relationOid };
    const capture = (who, id, expected) =>
      db.transaction((tx) =>
        captureOriginalRow(
          tx,
          { workspaceId: base.rdb, rdbId: base.rdb, memberId: who.id },
          target,
          { ...rowKey, oldValues: [{ type: "int8", text: id }] },
          expected,
        ),
      );
    await db.$client`update public.customers set status='moved' where id=2`;
    assert.equal(
      (await capture(a, "2", opened.originalRowId)).before.status.text,
      "moved",
    );
    await db.$client`update public.customers set id=12 where id=2`;
    assert.equal(
      (await capture(a, "12", opened.originalRowId)).before.status.text,
      "moved",
    );
    await db.$client`with old as (delete from public.customers where id=12 returning *) insert into public.customers select * from old`;
    await assert.rejects(capture(a, "12", opened.originalRowId), {
      code: "conflict",
    });
    assert.notEqual(
      (await capture(a, "12")).originalRowId,
      opened.originalRowId,
    );
    const replacement = await capture(a, "12");
    const [definition] =
      await db.$client`select pg_get_functiondef(tgfoid) as ddl
        from pg_trigger where tgrelid='public.customers'::regclass
        and tgname='ws_original_row_watch'`;
    await db.$client.unsafe(definition.ddl);
    await assert.rejects(capture(a, "12", replacement.originalRowId), {
      code: "conflict",
    });
    assert.notEqual(
      (await capture(a, "12")).originalRowId,
      replacement.originalRowId,
    );
    await invoke(ctx.b, "rdb.leave", { rdbId: base.rdb });
    await assert.rejects(capture(ctx.b, "12"), { code: "forbidden" });
    await invoke(ctx.b, "rdb.join", { rdbId: base.rdb });
  }));

test("08 3.1 creates before the first tracking pass and supports incoming foreign keys", async (t) =>
  withBranch(
    t,
    async (ctx) => {
      const { addr, relationOid, original } =
        await createReviewedCustomers(ctx);
      const pg = ctx.db.$client;
      assert.equal(
        (
          await pg`select from pg_event_trigger where evtname='ws_original_row_ddl'`
        ).length,
        0,
      );
      assert.equal((await original()).length, 5);
      const target = { schema: addr.schema, table: addr.table, relationOid };
      const scope = (who) => ({
        workspaceId: ctx.base.rdb,
        rdbId: ctx.base.rdb,
        memberId: who.id,
      });
      const key = {
        kind: "primary",
        columns: [{ name: "id", type: "int8" }],
        oldValues: [{ type: "int8", text: "2" }],
      };
      const capture = () =>
        ctx.db.transaction((tx) =>
          captureOriginalRow(tx, scope(ctx.a), target, key),
        );
      const prepare = (who) =>
        ctx.db.transaction((tx) =>
          prepareOriginalRowTracking(tx, scope(who), target),
        );
      await assert.rejects(capture(), { code: "conflict" });
      await assert.rejects(prepare(ctx.b), { code: "forbidden" });
      await prepare(ctx.a);
      assert.ok((await capture()).originalRowId);
      // The internal triggers for a referencing table are supported. The
      // database must still enforce the FK when the parent row is deleted.
      await pg`create table public.customer_child(id bigint references public.customers(id))`;
      await pg`insert into public.customer_child values (2)`;
      const parent = await capture();
      assert.equal(parent.before.id.text, "2");
      await assert.rejects(pg`delete from public.customers where id=2`, {
        code: "23503",
      });
      assert.equal((await capture()).originalRowId, parent.originalRowId);
    },
    { prepareTracking: false },
  ));

test("DQ-04/05 previews an Issue-wide SQL UPDATE of a proposed column before recording any rows", async (t) =>
  withBranch(t, async (ctx) => {
    const { a, b, base, db, invoke, command } = ctx;
    const { addr, relationOid, rows, original } =
      await createReviewedCustomers(ctx);
    const {
      thread: { channelId },
    } = await invoke(a, "thread.get", { threadId: base.branch });
    const { threadId: branch } = await invoke(a, "projects.issue.create", {
      channelId,
      title: "Segment customers",
      body: "Edit the reviewed customers",
    });
    const set = { ...addr, branch };
    const scope = { ...ctx.scope, branch };
    const snapshot = () => command("local.data.getChanges", scope);
    const listed = await invoke(a, "table.rows", {
      ...set,
      local_changes: [],
      includeEditSource: true,
    });
    assert.equal(listed.relationOid, relationOid);
    const selected = listed.rows.find((r) => r.values.id === "2");
    assert.ok(selected.editStamp);
    const rowInput = {
      ...set,
      row_key: selected.rowKey,
      relationOid: listed.relationOid,
      local_changes: [],
    };
    const observed = await invoke(a, "row.beginEdit", {
      ...rowInput,
      editStamp: selected.editStamp,
    });
    const update = await invoke(a, "row.update", {
      ...rowInput,
      before: observed.before,
      originalRowId: observed.originalRowId,
      values: { status: "inactive" },
    });
    const record = async (changes) =>
      command("local.data.record", {
        ...scope,
        baseHash: (await snapshot()).hash,
        requestId: postId(),
        changes,
      });
    await record(update.changes);
    const column = await invoke(a, "table.alter", {
      ...set,
      local_changes: (await snapshot()).changes,
      addColumn: { name: "segment", type: "text" },
    });
    await record(column.changes);
    const pending = await snapshot(),
      sql = "update customers set segment = 'smb'";
    const execute = (who, statement, local = pending.changes) =>
      invoke(who, "data.execute", {
        rdb: base.rdb,
        query_id: postId(),
        branch,
        local_changes: local,
        sql: statement,
      });
    ctx.setReadsEnabled(false);
    try {
      await assert.rejects(execute(a, sql), { code: "rdb_unavailable" });
      assert.deepEqual(await snapshot(), pending);
    } finally {
      ctx.setReadsEnabled(true);
    }
    assert.deepEqual(await original(), rows);
    await assert.rejects(execute(b, sql), { code: "invalid_input" });
    await assert.rejects(execute(a, sql + ";\ncommit"), {
      code: "invalid_input",
    });
    await assert.rejects(execute(a, sql + ";\nselect 1/0"), {
      code: "sql_error",
    });
    assert.deepEqual(await snapshot(), pending);
    const last = await execute(
      a,
      "update customers set segment='s;m'; select segment from customers order by id",
    );
    assert.deepEqual(
      last.rows,
      Array.from({ length: 5 }, () => ["s;m"]),
    );
    assert.equal(last.changes.length, 5);
    const rejected = await fetch(
      ctx.transport.origin + "/api/commands/data.execute",
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          cookie: a.state.headers.get("cookie"),
        },
        body: JSON.stringify({
          rdb: base.rdb,
          branch,
          local_changes: pending.changes,
          query_id: postId(),
          sql: sql + ";\ncommit",
        }),
      },
    );
    assert.equal(rejected.status, 400);
    const failure = await rejected.json();
    assert.equal(failure.error.code, "invalid_input");
    assert.equal(failure.error.details.statement_index, 2);
    assert.equal(failure.error.details.line, 2);
    await db.$client.begin(async (blocker) => {
      await blocker`lock table public.customers in row exclusive mode`;
      await assert.rejects(execute(a, sql), { code: "conflict" });
      await assert.rejects(
        execute(
          a,
          sql,
          pending.changes.filter((c) => c.op === "structure"),
        ),
        { code: "conflict" },
      );
    });
    assert.deepEqual(await snapshot(), pending);
    const query_id = postId();
    await db.$client.begin(async (blocker) => {
      await blocker`lock table work_system_internal.sql_viewer_key in access exclusive mode`;
      const running = assert.rejects(
        invoke(a, "data.execute", {
          rdb: base.rdb,
          branch,
          local_changes: pending.changes,
          query_id,
          sql,
        }),
        { code: "query_cancelled" },
      );
      for (let attempt = 0; ; attempt++) {
        const [{ waiting }] =
          await db.$client`select exists(select from pg_locks where relation='work_system_internal.sql_viewer_key'::regclass and not granted) as waiting`;
        if (waiting) break;
        assert.ok(
          attempt < 200,
          "SQL preview must be waiting for its signed reader",
        );
        await new Promise((r) => setTimeout(r, 10));
      }
      await invoke(b, "data.cancel", { query_id });
      await invoke(a, "data.cancel", { query_id });
      await running;
    });
    assert.deepEqual(await snapshot(), pending);
    const out = await execute(a, sql);
    assert.equal(out.changes.length, 5);
    const second = out.changes.find((c) => c.rowKey.oldValues[0].text === "2");
    assert.equal(second.originalRowId, observed.originalRowId);
    assert.equal(second.before.status.text, "inactive");
    for (const c of out.changes) {
      assert.deepEqual(c.before.segment, { type: "text", text: null });
      assert.deepEqual(c.after, { segment: { type: "text", text: "smb" } });
    }
    await record(out.changes);
    await ctx.restart();
    const saved = (await snapshot()).changes;
    const again = await execute(a, sql, saved);
    assert.deepEqual(again.changes, []);
    const revisit = await execute(
      a,
      "update customers set segment=upper(segment) where id=2 returning segment",
      saved,
    );
    assert.deepEqual(revisit.rows, [["SMB"]]);
    assert.equal(revisit.changes[0].originalRowId, observed.originalRowId);
    assert.equal(revisit.changes[0].before.segment.text, "smb");
    assert.equal(
      saved.filter((c) => c.after?.segment?.text === "smb").length,
      5,
    );
    assert.equal(
      saved.find((c) => c.originalRowId === observed.originalRowId).after.status
        .text,
      "inactive",
    );
    assert.deepEqual(await original(), rows);
    assert.equal(
      (await db.$client`select status from public.customers where id=2`)[0]
        .status,
      "active",
    );
    assert.equal(
      (
        await db.$client`select attname from pg_attribute where attrelid='public.customers'::regclass and attname='segment'`
      ).length,
      0,
    );
  }));

test("08 3.2–3.3 reads the device report, pinned original and published mixed PR with staged segment", async (t) => {
  const { checkStagedReport } = await import("./staged-report.fixture.mjs");
  return withPushedIssueBranch(t, (ctx, files) =>
    checkStagedReport(t, ctx, files),
  );
});

for (const scenario of [
  "device order",
  "an older published order",
  "a replaced row lifetime",
])
  test(`08 3.1/3.8 applies the five SQL edits and file in ${scenario}`, async (t) =>
    withPushedIssueBranch(t, async (ctx, { repo, git, before, headSha }) => {
      const { a, b, base, scope, invoke, command, snapshot } = ctx;
      const created = await invoke(a, "projects.issue.create", {
        channelId: ctx.channelId,
        title: "Set up customers",
        body: "Create the original table",
      });
      const setupScope = { ...scope, branch: created.threadId };
      const { rows, original, relationOid, addr } =
        await createReviewedCustomers({
          ...ctx,
          scope: setupScope,
          base: { ...base, branch: created.threadId },
          snapshot: () => command("local.data.getChanges", setupScope),
        });
      const editTarget = {
        ...addr,
        branch: base.branch,
        relationOid,
        local_changes: [],
        row_key: {
          kind: "primary",
          columns: [{ name: "id", type: "int8" }],
          oldValues: [{ type: "int8", text: "2" }],
        },
      };
      const observed = await invoke(a, "row.beginEdit", editTarget);
      async function record(changes) {
        return command("local.data.record", {
          ...scope,
          requestId: postId(),
          baseHash: (await snapshot()).hash,
          changes,
        });
      }
      await record(
        (
          await invoke(a, "row.update", {
            ...editTarget,
            before: observed.before,
            originalRowId: observed.originalRowId,
            values: { status: "inactive" },
          })
        ).changes,
      );
      await record(
        (
          await invoke(a, "table.alter", {
            ...addr,
            branch: base.branch,
            local_changes: (await snapshot()).changes,
            addColumn: { name: "segment", type: "text" },
          })
        ).changes,
      );
      const update = await invoke(a, "data.execute", {
        rdb: scope.rdb,
        branch: scope.branch,
        query_id: postId(),
        sql: "update customers set segment='smb'",
        local_changes: (await snapshot()).changes,
      });
      assert.equal(update.changes.length, 5);
      await record(update.changes);
      await ctx.restart();
      const proposed = (await snapshot()).changes;
      const addition = proposed.find((c) => c.op === "structure");
      const folded = proposed.find(
        (c) => c.op === "update" && c.rowKey.oldValues[0].text === "2",
      );
      assert.equal(folded.version, 2);
      assert(folded.seq > addition.seq);
      const submitted =
        scenario !== "device order"
          ? proposed
              .map((c) => (c.id === folded.id ? { ...c, seq: 1 } : c))
              .sort((a, b) => a.seq - b.seq)
          : proposed;
      const id = postId();
      const input = {
        id,
        requestId: postId(),
        headSha,
        issueId: base.branch,
        dataChanges: submitted,
        body: "Review customers and the file",
        draft: false,
      };
      const receipt = await invoke(a, "projects.pull.createMixed", input);
      assert.equal(receipt.pullId, id);
      assert.equal(receipt.dataUpload.dataVersion, 1);
      assert.equal(
        (await invoke(b, "projects.pull.get", { pullId: id })).headSha,
        headSha,
      );
      assert.deepEqual(await original(), rows);
      assert.equal(await repo.ref("main"), before);
      await invoke(b, "projects.review.submit", {
        id: postId(),
        pullId: id,
        headSha,
        expectedDataVersion: 1,
        verdict: "approve",
        body: "Reviewed the file, new column and customer rows",
      });
      const merge = () =>
        invoke(a, "projects.pull.merge", {
          pullId: id,
          headSha,
          expectedDataVersion: 1,
          method: "squash",
        });
      const summary = await invoke(b, "pullRequest.getDataChanges", {
        pullRequestId: id,
        includeConflicts: true,
        includeReviewState: true,
      });
      assert.equal(summary.reviewState.approval, "current");
      assert.equal(summary.mergeBlock, null);
      assert(
        summary.databases.every((d) =>
          d.targets.every((target) => target.conflictCount === 0),
        ),
      );
      const audit = () => invoke(b, "dataHistory.list", { rdb: scope.rdb });
      await ctx.db
        .$client`update public.customers set status='outside' where id=2`;
      const blocked = await invoke(b, "pullRequest.checkData", {
        pullRequestId: id,
      });
      assert.equal(blocked.mergeBlock.code, "conflicts");
      await assert.rejects(merge(), { code: "not_mergeable" });
      assert.equal(await repo.ref("main"), before);
      assert(
        !(await audit()).items.some((entry) => entry.pullRequest?.id === id),
      );
      assert.equal((await original())[1].values.status, "outside");
      await ctx.db
        .$client`update public.customers set status='active' where id=2`;
      if (scenario === "a replaced row lifetime") {
        await ctx.db
          .$client`with old as (delete from public.customers where id=2 returning *)
            insert into public.customers select * from old`;
        for (let attempt = 0; attempt < 2; attempt++) {
          assert.equal(
            (await invoke(b, "pullRequest.checkData", { pullRequestId: id }))
              .mergeBlock.code,
            "conflicts",
          );
          await assert.rejects(merge(), { code: "not_mergeable" });
          assert.deepEqual(await original(), rows);
          assert.equal(await repo.ref("main"), before);
          assert(
            !(await audit()).items.some(
              (entry) => entry.pullRequest?.id === id,
            ),
          );
        }
        return;
      }
      const merged = await merge();
      assert.equal(merged.state, "merged");
      assert.equal(
        (await git(repo.bare, "show", "main:mixed.md")).trim(),
        "approved file",
      );
      const result = (await original()).map((row) => row.values);
      assert.deepEqual(
        result,
        rows.map(({ values }) => ({
          ...values,
          segment: "smb",
          status: values.id === "2" ? "inactive" : values.status,
        })),
      );
      const histories = () => invoke(b, "dataHistory.list", { rdb: scope.rdb });
      const start = await histories();
      assert.equal(
        start.items.filter((item) => item.pullRequest?.id === id).length,
        1,
      );
      const history = await invoke(b, "dataHistory.get", {
        rdb: scope.rdb,
        id: start.items.find((item) => item.pullRequest?.id === id).id,
      });
      const byId = (a, b) => a.id.localeCompare(b.id);
      assert.deepEqual(
        [...history.changes].sort(byId),
        [...submitted].sort(byId),
      );
      const tip = await repo.ref("main");
      await merge();
      assert.equal(
        (
          await git(repo.bare, "rev-list", "--count", before + ".." + tip)
        ).trim(),
        "1",
      );
      assert.equal(await repo.ref("main"), tip);
      assert.deepEqual((await histories()).items, start.items);
    }));

test("physical Table editing binds the displayed row to its reader, branch and original lifetime", async (t) =>
  withBranch(t, checkPhysicalRowEdit));

test("08 9.1 and 9.2 Write with AI counts active customers and refuses an Original edit requiring review", async (t) => {
  const { checkCustomerChannelAgent } = await import(
    "./customer-channel-agent.fixture.mjs"
  );
  await checkCustomerChannelAgent(t, (run) => withBranch(t, run));
});

test("DR-22 applies only the pending external receipt after the Git merge", async (t) => {
  const { checkMixedRdbRecovery } = await import(
    "./project-flow/mixed-rdb-retry.mjs"
  );
  return withMixedPull(t, checkMixedRdbRecovery);
});

test("08 10.1 B reviews the Customer Entity with its proposed deals table and foreign-key row", (t) =>
  withBranch(t, (ctx) => checkCustomerEntity(ctx, approve)));

test("DV-05 a new Issue table leaves existing table rows, Show all and Entity detail readable", async (t) => {
  const { checkRowsBesideIssueTable } = await import(
    "./issue-structure-rows.fixture.mjs"
  );
  await withBranch(t, checkRowsBesideIssueTable);
});

test("DV-08 Issue descriptions, indexes and nullable column additions keep the table rows and Entity links readable", async (t) => {
  const { checkRowsWithOwnColumnAdds } = await import(
    "./issue-structure-rows.fixture.mjs"
  );
  await withBranch(t, checkRowsWithOwnColumnAdds);
});

test("DV-08 Issue column renames, a column drop and a table rename keep the table rows readable", async (t) => {
  const { checkRowsAfterRenamesAndDrop } = await import(
    "./issue-structure-rows.fixture.mjs"
  );
  await withBranch(t, checkRowsAfterRenamesAndDrop);
});

test("DV-08 a column added after values were written into an earlier added column keeps the rows readable", async (t) => {
  const { checkRowsAfterConsecutiveColumnAdds } = await import(
    "./issue-structure-rows.fixture.mjs"
  );
  await withBranch(t, checkRowsAfterConsecutiveColumnAdds);
});

test("DV-08 columns added with a default, NOT NULL, UNIQUE or a foreign key keep the rows readable", async (t) => {
  const { checkRowsAfterConstrainedColumnAdds } = await import(
    "./issue-structure-rows.fixture.mjs"
  );
  await withBranch(t, checkRowsAfterConstrainedColumnAdds);
});

test("DV-08 default, NULL and type changes keep the rows readable", async (t) => {
  const { checkRowsAfterColumnAlterations } = await import(
    "./issue-structure-rows.fixture.mjs"
  );
  await withBranch(t, checkRowsAfterColumnAlterations);
});

test("08 10.4 records and retries a reviewed Metric View from the device", (t) =>
  withBranch(t, (ctx) => checkDeviceMetricView(ctx, approve)));

test("08 10.2 two Entity readers get one key row, 20 related rows and their visible row threads", (t) =>
  withBranch(t, (ctx) => checkCustomerEntity(ctx, approve, checkEntityDetail)));

test("10.4 reviews the exact sales Metric View YAML and merges that version once", async (t) =>
  withBranch(t, (ctx) => checkSalesMetricPull(ctx, approve), {
    prepareTracking: false,
  }));

test("08 10.4 previews Issue sales by month before saving the Metric View", (t) =>
  withBranch(t, checkIssueMetricPreview));

test("08 10.4 previews existing deals using only the selected member's Issue rows", (t) =>
  withBranch(t, checkOriginalDealsPreview));

test("11.3 a mixed PR reader keeps the file Diff and sees only masked data activity", async (t) => {
  const { checkMixedPrivateReader } = await import(
    "./project-flow/mixed-private-reader.mjs"
  );
  await withMixedPull(t, checkMixedPrivateReader);
});

test("08 11.4 approved customer thread references", async (t) => {
  const { checkCustomerThreadReference } = await import(
    "./customer-thread-reference.fixture.mjs"
  );
  await withBranch(t, (ctx) => checkCustomerThreadReference(t, ctx, approve));
});

test("EN-04/10 manual Entity links follow the reviewed version and preserve automatic foreign keys", async (t) => {
  const { checkManualEntityLinks } = await import(
    "./manual-entity-links.fixture.mjs"
  );
  await withBranch(t, (ctx) => checkManualEntityLinks(ctx, approve));
});

async function schemaFixture(ctx, schema) {
  const { a, base, db, invoke, command, snapshot, scope } = ctx;
  await db.$client.begin(async (tx) => {
    await tx`set local role ws_sql_writer`;
    await tx`create schema ${tx(schema)}`;
    await tx`create table ${tx(schema)}.orders (id int primary key)`;
    await tx`insert into ${tx(schema)}.orders values (1)`;
  });
  const calc = async (name, extra) =>
    (
      await invoke(a, name, {
        rdb: base.rdb,
        branch: base.branch,
        local_changes: [],
        schema,
        ...extra,
      })
    ).changes;
  const record = async (changes) =>
    command("local.data.record", {
      ...scope,
      requestId: postId(),
      baseHash: (await snapshot()).hash,
      changes,
    });
  const exists = async (name) =>
    (
      await db.$client`select exists(select from pg_namespace where nspname=${name}) as found`
    )[0].found;
  const merge = async (targetIds) => {
    const { hash } = await snapshot();
    const { requestId: id } = await command("local.data.upload", {
      ...scope,
      baseHash: hash,
      targetIds,
      destination: "create_pull_request",
      draft: false,
      body: "Edit schema",
    });
    const summary = await invoke(ctx.b, "pullRequest.getDataChanges", {
      pullRequestId: id,
    });
    await approve(ctx, id, 1);
    await invoke(ctx.b, "pullRequest.merge", {
      pullRequestId: id,
      expectedDataVersion: 1,
    });
    return summary;
  };
  return { calc, record, exists, merge };
}

test("DE-07 a device-recorded schema rename survives restart and merges after review", async (t) =>
  withBranch(t, async (ctx) => {
    const { calc, record, exists, merge } = await schemaFixture(ctx, "sales");
    const [rename] = await calc("schema.rename", { newName: "revenue" });
    await record([rename]);
    // A second edit of the same schema on this branch is refused on the device.
    const [again] = await calc("schema.rename", { newName: "other" });
    await assert.rejects(record([again]), { code: "conflict" });
    await ctx.restart();
    const { changes } = await ctx.snapshot();
    assert.deepEqual(
      changes.map((c) => [c.targetKind, c.schemaName, c.after?.name]),
      [["schema", "sales", "revenue"]],
    );
    const summary = await merge([changes[0].targetId]);
    assert.equal(JSON.stringify(summary).includes(changes[0].targetId), true);
    assert.equal(await exists("sales"), false);
    assert.equal(await exists("revenue"), true);
    assert.equal((await ctx.snapshot()).changes.length, 0);
  }));

test("DE-08 selecting a device schema removal uploads its table removals too", async (t) =>
  withBranch(t, async (ctx) => {
    const { calc, record, exists, merge } = await schemaFixture(
      ctx,
      "archive_old",
    );
    const dropped = await calc("schema.drop");
    assert.deepEqual(
      dropped.map((c) => c.targetKind),
      ["table", "schema"],
    );
    await record(dropped);
    await ctx.restart();
    const { changes } = await ctx.snapshot();
    const schemaDrop = changes.find((c) => c.targetKind === "schema");
    const tableDrop = changes.find((c) => c.targetKind === "table");
    const summary = await merge([schemaDrop.targetId]);
    for (const c of [schemaDrop, tableDrop])
      assert.equal(JSON.stringify(summary).includes(c.targetId), true);
    assert.equal(await exists("archive_old"), false);
    assert.equal((await ctx.snapshot()).changes.length, 0);
  }));

test("P-272 every row path works on original tables of each supported column kind", async (t) => {
  const { checkOriginalColumnKinds } = await import(
    "./original-column-kinds.fixture.mjs"
  );
  await withBranch(t, checkOriginalColumnKinds);
});

test("P-279 the server tracks merged product tables before members edit their rows", async (t) => {
  const { checkProductTableTracking } = await import(
    "./row-tracking.fixture.mjs"
  );
  await withBranch(t, checkProductTableTracking, { prepareTracking: false });
});
