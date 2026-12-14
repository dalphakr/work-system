import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { IssueActions } from "../../apps/local/src/issue-actions.ts";
import { postId } from "../../apps/local/src/post-id.ts";
import { recordRunChange } from "../../apps/local/src/run-data-record.ts";
import { Runtime } from "../../apps/local/src/runtime.ts";
import { openExternalRdbFixture } from "../../apps/server/test/external-rdb.fixture.mjs";
import { exerciseRowPreview } from "../../apps/server/test/row-preview.fixture.mjs";
import { rowDiffs } from "../../apps/web/src/features/structured-data/row-diffs.ts";
import {
  prepareOriginalRowTracking,
  trackOriginalTables,
} from "../../packages/db/src/original-row-edits.ts";
import { builtinRdbSettings } from "../../packages/db/src/schema/builtin-rdb.ts";
import {
  channelMembers,
  threads,
} from "../../packages/db/src/schema/conversations.ts";
import {
  projectIssues,
  projectMembers,
  repositoryGrants,
} from "../../packages/db/src/schema/projects.ts";
import { prepareSalesDeals, salesYaml } from "./issue-metric.fixture.mjs";

const { eq } = createRequire(
  new URL("../../apps/server/package.json", import.meta.url),
)("drizzle-orm");

async function withOriginal(t, exercise, { prepareTracking = true } = {}) {
  const dir = await mkdtemp(join(tmpdir(), "de14-device-"));
  const previous = process.env.WORK_SYSTEM_LOCAL_DATA_DIR;
  process.env.WORK_SYSTEM_LOCAL_DATA_DIR = dir;
  let runtime = new Runtime();
  t.after(async () => {
    await runtime.shutdown();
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
      branch: issueId,
      projectId,
      channelId,
      registry,
      transport,
    }) => {
      await db
        .insert(builtinRdbSettings)
        .values({ workspaceId: rdb, requireReview: false });
      const table = "people",
        schema = "public",
        branch = "original";
      const { tables } = await invoke(b, "table.list", { rdb, schema });
      const relationOid = tables.find((item) => item.name === table).oid;
      if (prepareTracking)
        await db.transaction((tx) =>
          prepareOriginalRowTracking(
            tx,
            {
              workspaceId: rdb,
              rdbId: rdb,
              memberId: a.id,
            },
            { schema, table, relationOid },
          ),
        );
      let scope;
      async function restart(who, origin = transport.origin) {
        await runtime.shutdown();
        runtime = new Runtime();
        scope = {
          rdb,
          branch,
          expectedMemberId: who.id,
          expectedWorkspaceId: rdb,
        };
        await runtime.parent({
          type: "bind",
          accountId: who.id,
          workspaceId: rdb,
          serverOrigin: origin,
          sessionCookie: who.state.headers.get("cookie"),
        });
      }
      const snapshot = () => runtime.command("local.data.getChanges", scope);
      const apply = (args) =>
        runtime.command("local.data.apply", { ...scope, ...args });
      const selection = (view) => ({
        requestId: postId(),
        baseHash: view.hash,
        targetIds: [view.changes[0].targetId],
      });
      const histories = async () =>
        (await invoke(a, "dataHistory.list", { rdb })).items;
      const rows = async () =>
        (
          await invoke(a, "data.query", {
            rdb,
            query_id: postId(),
            sql: "select name from public.people order by id",
          })
        ).rows;
      async function edit(name) {
        const view = await snapshot();
        const selector = {
          rdb,
          branch,
          schema,
          table,
          relationOid,
          local_changes: view.changes,
          row_key: {
            kind: "primary",
            columns: [{ name: "id", type: "int8" }],
            oldValues: [{ type: "int8", text: "1" }],
          },
        };
        const { conflicts, ...witness } = await invoke(
          b,
          "row.beginEdit",
          selector,
        );
        const { changes } = await invoke(
          b,
          name ? "row.update" : "row.delete",
          { ...selector, ...witness, ...(name && { values: { name } }) },
        );
        await runtime.command("local.data.record", {
          ...scope,
          requestId: postId(),
          baseHash: view.hash,
          changes,
        });
        return witness;
      }

      await exercise({
        a,
        b,
        db,
        invoke,
        rdb,
        registry,
        transport,
        schema,
        table,
        branch,
        relationOid,
        issueId,
        projectId,
        channelId,
        restart,
        snapshot,
        apply,
        selection,
        histories,
        rows,
        edit,
        device: () => runtime,
      });
    },
    true,
  );
}
test("a restarted registration recovers only the accepted original edits", async (t) => {
  await withOriginal(
    t,
    async ({
      a,
      b,
      db,
      invoke,
      rdb,
      transport,
      restart,
      snapshot,
      apply,
      selection,
      histories,
      rows,
      edit,
    }) => {
      await restart(b);
      const original = await edit("First");
      const first = selection(await snapshot());
      transport.loseNextPostReply();
      await assert.rejects(apply(first), { code: "unavailable" });
      assert.deepEqual(await rows(), [["First"]]);
      await restart(a);
      assert.deepEqual((await snapshot()).pendingApplies, []);
      await assert.rejects(apply({ requestId: first.requestId }), {
        code: "not_found",
      });
      await restart(b);
      assert.deepEqual((await snapshot()).pendingApplies, [
        { requestId: first.requestId, targetIds: first.targetIds },
      ]);
      const second = await edit("Later").catch(async (error) => {
        t.diagnostic(
          JSON.stringify({
            requestId: first.requestId,
            serverRows: await rows(),
            deviceAfterRestart: await snapshot(),
            code: error.code,
          }),
        );
        throw error;
      });
      assert.equal(second.originalRowId, original.originalRowId);
      const receipt = await apply({ requestId: first.requestId });
      assert.equal(receipt.state, "applied");
      const later = await snapshot();
      assert.equal(later.changes.length, 1);
      assert.equal(later.changes[0].after.name.text, "Later");
      assert.notEqual(later.changes[0].id, receipt.accepted[0].id);
      assert.deepEqual(await histories(), [receipt.history]);
      const next = await apply(selection(later));
      assert.equal(next.state, "applied");
      assert.deepEqual(await rows(), [["Later"]]);
      assert.deepEqual((await snapshot()).changes, []);

      await edit();
      const deletion = await snapshot();
      await db.$client`update public.people set name='Concurrent' where id=1`;
      const conflict = await apply(selection(deletion));
      assert.equal(conflict.state, "conflicts");
      assert.equal(conflict.conflicts[0].id, deletion.changes[0].id);
      assert.deepEqual((await snapshot()).changes, deletion.changes);
      assert.deepEqual(await rows(), [["Concurrent"]]);
      assert.deepEqual(await histories(), [next.history, receipt.history]);
      await invoke(b, "rdb.leave", { rdbId: rdb });
      await assert.rejects(apply(first), { code: "forbidden" });
      await invoke(b, "rdb.join", { rdbId: rdb });
      assert.deepEqual(await apply(first), receipt);
      assert.deepEqual((await snapshot()).changes, deletion.changes);
    },
  );
});
test("Check apply status reads missing, applied and conflict receipts without writing", async (t) => {
  await withOriginal(
    t,
    async ({
      a,
      b,
      db,
      registry,
      transport,
      restart,
      snapshot,
      apply,
      selection,
      histories,
      rows,
      edit,
      invoke,
      rdb,
      device,
    }) => {
      await restart(b);
      const status = (requestId) =>
        device().command("local.data.getApplyReceipt", {
          rdb,
          branch: "original",
          expectedWorkspaceId: rdb,
          expectedMemberId: b.id,
          requestId,
        });
      const review = (require_review) =>
        invoke(a, "rdb.update", { rdbId: rdb, require_review });
      const journal = async () => {
        const [counts] = await db.$client`select
        (select count(*)::int from work_system_internal.data_apply_request) as receipts,
        (select count(*)::int from work_system_internal.data_pull_history) as history,
        (select count(*)::int from work_system_internal.ws_event where type='data.changed') as events`;
        return counts;
      };

      await edit("Committed");
      const before = await snapshot();
      const first = selection(before);
      transport.beforeNextCommand("data.apply", () =>
        Response.json(
          {
            error: {
              code: "unavailable",
              message: "Disconnected before delivery.",
            },
          },
          { status: 503 },
        ),
      );
      await assert.rejects(apply(first), { code: "unavailable" });
      await restart(b);
      const pending = await snapshot();
      assert.deepEqual(pending.pendingApplies, [
        { requestId: first.requestId, targetIds: first.targetIds },
      ]);
      const initial = await journal();
      assert.deepEqual(initial, { receipts: 0, history: 0, events: 0 });
      await review(true);
      // Change policy between the device's click and the receipt lookup.
      transport.beforeNextCommand("data.getApplyReceipt", async () => {
        await review(false);
      });
      assert.deepEqual(await status(first.requestId), { receipt: null });
      assert.equal(
        (await invoke(a, "rdb.get", { rdbId: rdb })).require_review,
        false,
      );
      assert.deepEqual(await snapshot(), pending);
      assert.deepEqual(await journal(), initial);
      assert.deepEqual(await rows(), [["Existing"]]);

      // Read from another session of the same account before the real handler's
      // transaction commits. Once it commits, lose only the original response.
      const observer = await b.signInAgain(transport.origin);
      const command = registry.commands.get("data.apply");
      const original = command.run;
      let uncommitted;
      command.run = async (input, ctx) => {
        const result = await original(input, ctx);
        uncommitted = await invoke(observer, "data.getApplyReceipt", input);
        return result;
      };
      try {
        transport.loseNextPostReply();
        await assert.rejects(apply({ requestId: first.requestId }), {
          code: "unavailable",
        });
      } finally {
        command.run = original;
      }
      assert.deepEqual(uncommitted, { receipt: null });
      await restart(b);
      await edit("Keep pending");
      await review(true);
      const saved = await snapshot();
      // A policy refusal on replay says nothing about the earlier lost reply.
      await assert.rejects(apply({ requestId: first.requestId }), {
        code: "review_required",
      });
      assert.deepEqual(await snapshot(), saved);
      assert.equal(saved.pendingApplies[0].requestId, first.requestId);
      const sent = {
        rdb,
        requestId: first.requestId,
        dataChanges: before.changes,
      };
      assert.deepEqual(await invoke(a, "data.getApplyReceipt", sent), {
        receipt: null,
      });
      assert.deepEqual(
        await invoke(b, "data.getApplyReceipt", {
          ...sent,
          dataChanges: saved.changes,
        }),
        { receipt: null },
      );
      await invoke(b, "rdb.leave", { rdbId: rdb });
      await assert.rejects(status(first.requestId), { code: "forbidden" });
      assert.deepEqual(await snapshot(), saved);
      await invoke(b, "rdb.join", { rdbId: rdb });
      const { receipt } = await status(first.requestId);
      assert.equal(receipt.state, "applied");
      assert.deepEqual(
        receipt.accepted.map(({ id, version }) => ({ id, version })),
        before.changes.map(({ id, version }) => ({ id, version })),
      );
      const after = await snapshot();
      assert.deepEqual(after.pendingApplies, []);
      assert.equal(after.changes.length, 1);
      assert.equal(after.changes[0].after.name.text, "Keep pending");
      assert.deepEqual(await histories(), [receipt.history]);
      assert.deepEqual(await rows(), [["Committed"]]);
      assert.deepEqual(await journal(), { receipts: 1, history: 1, events: 1 });
      await assert.rejects(
        invoke(b, "data.apply", { ...sent, requestId: postId() }),
        { code: "review_required" },
      );

      // A committed conflict ends the pending request but keeps all device edits.
      await review(false);
      await db.$client`update public.people set name='Concurrent' where id=1`;
      const second = selection(after);
      transport.loseNextPostReply();
      await assert.rejects(apply(second), { code: "unavailable" });
      await review(true);
      const conflicts = (await status(second.requestId)).receipt;
      assert.equal(conflicts.state, "conflicts");
      assert.equal(conflicts.conflicts[0].id, after.changes[0].id);
      const final = await snapshot();
      assert.deepEqual(final.pendingApplies, []);
      assert.deepEqual(final.changes, after.changes);
      assert.deepEqual(await journal(), { receipts: 2, history: 1, events: 1 });
      assert.deepEqual(await rows(), [["Concurrent"]]);
    },
  );
});
async function recordAgentTurns(
  { a, device, invoke, rdb, schema, table, relationOid, branch = "original" },
  agentId,
  pk,
  names,
  expectedCount = 1,
) {
  const runId = randomUUID(),
    answerId = randomUUID(),
    deviceKey = randomBytes(32).toString("hex");
  const room = await invoke(a, "channel.create", {
    name: "Device recording " + runId,
  });
  const root = await invoke(a, "thread.create", {
    channelId: room.id,
    body: "Record two edits.",
  });
  await invoke(a, "agentRun.bind", {
    runId,
    answerId,
    threadId: root.id,
    deviceKey,
    agentName: "Data agent",
    deviceName: "QA",
    harness: "codex",
    startedAt: new Date().toISOString(),
  });
  const access = device().agents.actionAccess;
  const thread = { id: root.id, connectionId: agentId };
  const actions = new IssueActions(
    device().agents.store,
    thread,
    { id: runId, answerId },
    {
      ...access,
      delegate: async () =>
        (
          await invoke(a, "auth.delegate", {
            deviceKey,
            agentId,
            run: { id: runId, threadId: root.id, answerId, tools: [] },
          })
        ).token,
    },
    () => {},
  );
  const rowKey = {
    kind: "primary",
    columns: [{ name: "id", type: "int8" }],
    oldValues: [{ type: "int8", text: pk }],
  };
  // A run MCP without an upstream answers offline since #2205, so the turns
  // call the recording tool through the run's actions.
  for (const [i, name] of names.entries()) {
    const result = await actions.callData(i + 1, "row_update", {
      rdb,
      schema,
      table,
      branch,
      relationOid,
      row_key: rowKey,
      values: { name },
    });
    assert.equal(result.changeCount, expectedCount);
  }
  return runId;
}

test("the device attests the folded Agent version and replays its saved proof after restart", async (t) => {
  await withOriginal(
    t,
    async ({
      a,
      db,
      invoke,
      rdb,
      transport,
      schema,
      table,
      branch,
      relationOid,
      restart,
      snapshot,
      apply,
      selection,
      rows,
      device,
    }) => {
      await restart(a);
      const agentId = "de14-agent";
      const runId = await recordAgentTurns(
        { a, device, invoke, rdb, schema, table, relationOid },
        agentId,
        "1",
        ["Agent staged", "Final version"],
      );
      const folded = await snapshot();
      assert.equal(folded.changes[0].version, 2);
      assert.equal(folded.changes[0].recordedBy, a.id);
      assert.equal(folded.changes[0].recordedAgent, agentId);
      await db.$client`update work_system_internal.ws_agent_run set state='completed' where id=${runId}`;
      const confirmed = selection(folded);
      transport.loseNextPostReply();
      await assert.rejects(apply(confirmed), { code: "unavailable" });
      await restart(a);
      const acknowledged = await apply({ requestId: confirmed.requestId });
      assert.equal(acknowledged.history.actor.id, a.id);
      assert.deepEqual(acknowledged.accepted, [
        { id: folded.changes[0].id, version: 2 },
      ]);
      assert.equal(acknowledged.history.changes[0].recordedAgent, agentId);
      assert.deepEqual(await snapshot().then((x) => x.changes), []);
      assert.deepEqual(await rows(), [["Final version"]]);
    },
  );
});

test("original replay excludes the accepted bigint version and keeps the next version of its ID", async (t) => {
  await withOriginal(
    t,
    async ({
      b,
      invoke,
      rdb,
      schema,
      table,
      relationOid,
      restart,
      snapshot,
      selection,
      apply,
      rows,
      edit,
      device,
    }) => {
      await restart(b);
      await edit("Accepted");
      const [draft] = (await snapshot()).changes;
      // Initialize an old device record at the boundary without billions of edits.
      const version = 2 ** 31;
      device()
        .agents.store.db.prepare(
          "UPDATE working_data_changes SET data=json_set(data,'$.version',?) WHERE id=?",
        )
        .run(version, draft.id);
      const view = await snapshot();
      const [accepted] = view.changes;
      const receipt = await apply(selection(view));
      assert.deepEqual(receipt.accepted, [{ id: accepted.id, version }]);
      const selector = {
        rdb,
        branch: "original",
        schema,
        table,
        relationOid,
        row_key: {
          kind: "primary",
          columns: [{ name: "id", type: "int8" }],
          oldValues: [{ type: "int8", text: "1" }],
        },
      };
      const observe = async (local_changes) =>
        (await invoke(b, "row.beginEdit", { ...selector, local_changes }))
          .before.name.text;
      assert.equal(await observe([accepted]), "Accepted");
      const later = {
        ...accepted,
        version: version + 1,
        before: { ...accepted.before, ...accepted.after },
        after: { name: { type: "text", text: "Pending" } },
      };
      assert.equal(await observe([accepted, later]), "Pending");
      assert.deepEqual(await rows(), [["Accepted"]]);
      t.diagnostic(
        JSON.stringify({
          acceptedVersion: version,
          pendingVersion: later.version,
          replayed: "Pending",
          original: "Accepted",
        }),
      );
    },
  );
});

test("INSERT receipts bind only the original inserted lifetime after restart", async (t) => {
  await withOriginal(
    t,
    async ({
      b,
      db,
      rdb,
      invoke,
      transport,
      restart,
      snapshot,
      apply,
      device,
      histories,
    }) => {
      await db.$client.begin(async (tx) => {
        await tx`set local role ws_sql_writer`;
        await tx`create table public.untracked_people(id bigint primary key, name text not null)`;
      });
      await restart(b);
      const scope = {
        expectedMemberId: b.id,
        expectedWorkspaceId: rdb,
        rdb,
        branch: "original",
      };
      async function record(hash, changes) {
        await device().command("local.data.record", {
          ...scope,
          baseHash: hash,
          requestId: postId(),
          changes,
        });
      }
      const scenarios = [
        { id: "21", table: "people", kind: "same" },
        { id: "22", table: "people", kind: "replaced" },
        { id: "23", table: "untracked_people", kind: "untracked" },
      ];
      for (const { id, table, kind } of scenarios) {
        const draft = await snapshot();
        const base = { rdb, schema: "public", table, branch: "original" };
        const name = "Customer " + id;
        const inserted = await invoke(b, "row.insert", {
          ...base,
          local_changes: draft.changes,
          values: { id, name },
        });
        await record(draft.hash, inserted.changes);
        const staged = await snapshot();
        const insert = staged.changes.find(
          (c) => c.op === "insert" && c.after.id.text === id,
        );
        const first = {
          requestId: postId(),
          baseHash: staged.hash,
          targetIds: [insert.targetId],
        };
        const selector = {
          ...base,
          local_changes: staged.changes,
          relationOid: insert.relationOid,
          row_key: {
            kind: "primary",
            columns: [{ name: "id", type: "int8" }],
            oldValues: [{ type: "int8", text: id }],
          },
        };
        const { conflicts, ...witness } = await invoke(
          b,
          "row.beginEdit",
          selector,
        );
        assert.equal(witness.insertChangeId, insert.id);
        const update = await invoke(b, "row.update", {
          ...selector,
          ...witness,
          values: { name: "Updated " + id },
        });

        // A user already editing the staged INSERT saves while the ACK is unknown.
        transport.loseNextPostReply();
        await assert.rejects(apply(first), { code: "unavailable" });
        await restart(b);
        await record(staged.hash, update.changes);
        const before = await snapshot();
        const suffix = before.changes.find(
          (c) => c.insertChangeId === insert.id,
        );
        assert.ok(suffix);
        if (kind === "replaced") {
          await db.$client.begin(async (tx) => {
            await tx`delete from public.people where id=${id}`;
            await tx`insert into public.people(id,name) values(${id},${name})`;
          });
        }
        const receipt = await apply({ requestId: first.requestId });
        assert.equal(receipt.state, "applied");
        const [ack] = receipt.accepted;
        assert.equal(ack.id, insert.id);
        assert.equal(ack.version, insert.version);
        const recovered = await snapshot();
        assert.ok(!recovered.changes.some((c) => c.id === insert.id));
        const edit = recovered.changes.find((c) => c.id === suffix.id);
        assert.equal(edit.version, suffix.version);
        assert.deepEqual(edit.after, suffix.after);
        assert.equal(edit.originalRowId, ack.originalRowId);
        assert.equal(Boolean(ack.originalRowId), kind !== "untracked");
        assert.deepEqual(await apply({ requestId: first.requestId }), receipt);
        assert.deepEqual(await snapshot(), recovered);
        const submit = {
          requestId: postId(),
          baseHash: recovered.hash,
          targetIds: [edit.targetId],
        };
        const historyCount = (await histories()).length;
        if (kind === "untracked") {
          assert.equal(edit.insertChangeId, insert.id);
          await assert.rejects(apply(submit), { code: "conflict" });
        } else {
          assert.equal(edit.insertChangeId, undefined);
          const applied = await apply(submit);
          if (kind === "same") {
            assert.equal(applied.state, "applied");
            assert.deepEqual(await apply(submit), applied);
            assert.deepEqual((await snapshot()).changes, []);
          } else {
            assert.equal(applied.state, "conflicts");
            assert.deepEqual(
              applied.conflicts.map((c) => c.id),
              [edit.id],
            );
          }
        }
        if (kind !== "same") assert.deepEqual(await snapshot(), recovered);
        assert.equal(
          (await histories()).length,
          historyCount + (kind === "same" ? 1 : 0),
        );
        const result = await invoke(b, "data.query", {
          rdb,
          query_id: postId(),
          sql: "select name from public." + table + " where id=" + id,
        });
        assert.deepEqual(result.rows, [
          [kind === "same" ? "Updated " + id : name],
        ]);
        t.diagnostic(
          JSON.stringify({
            kind,
            insertAcknowledged: ack.version,
            witness: Boolean(ack.originalRowId),
            rows: result.rows,
            editPreserved: kind !== "same",
          }),
        );
      }
    },
  );
});

test("an open INSERT editor saves through row.update after the apply reply is lost", async (t) => {
  await withOriginal(
    t,
    async ({
      b,
      rdb,
      table,
      schema,
      branch,
      relationOid,
      invoke,
      transport,
      restart,
      snapshot,
      selection,
      apply,
      device,
      histories,
    }) => {
      await restart(b);
      const base = { rdb, schema, table, branch };
      const record = (view, changes) =>
        device().command("local.data.record", {
          rdb,
          branch,
          expectedMemberId: b.id,
          expectedWorkspaceId: rdb,
          requestId: postId(),
          baseHash: view.hash,
          changes,
        });
      const initial = await snapshot();
      const { changes } = await invoke(b, "row.insert", {
        ...base,
        local_changes: initial.changes,
        values: { id: "31", name: "Opened" },
      });
      await record(initial, changes);
      const staged = await snapshot();
      const selector = {
        ...base,
        relationOid,
        row_key: {
          kind: "primary",
          columns: [{ name: "id", type: "int8" }],
          oldValues: [{ type: "int8", text: "31" }],
        },
      };
      const { conflicts, ...witness } = await invoke(b, "row.beginEdit", {
        ...selector,
        local_changes: staged.changes,
      });
      assert.equal(witness.insertChangeId, staged.changes[0].id);
      const first = selection(staged);
      transport.loseNextPostReply();
      await assert.rejects(apply(first), { code: "unavailable", status: 503 });
      const readOriginal = async () =>
        (
          await invoke(b, "data.query", {
            rdb,
            query_id: postId(),
            sql: "select name from public.people where id=31",
          })
        ).rows;
      assert.deepEqual(await readOriginal(), [["Opened"]]);
      await restart(b);
      const current = await snapshot();
      assert.deepEqual(current.changes, staged.changes);
      assert.deepEqual(current.pendingApplies, [
        { requestId: first.requestId, targetIds: first.targetIds },
      ]);
      const input = {
        ...selector,
        ...witness,
        local_changes: current.changes,
        values: { name: "Typed after restart" },
      };
      const update = await invoke(b, "row.update", input).catch(
        async (error) => {
          t.diagnostic(
            JSON.stringify({
              first: first.requestId,
              applyStatus: 503,
              rowUpdateStatus: error.status,
              code: error.code,
              message: error.message,
              input,
              pendingApplies: (await snapshot()).pendingApplies,
              serverRows: await readOriginal(),
              historyCount: (await histories()).length,
            }),
          );
          throw error;
        },
      );
      await record(current, update.changes);
      const receipt = await apply({ requestId: first.requestId });
      const remaining = await snapshot();
      assert.equal(remaining.changes.length, 1);
      assert.ok(receipt.accepted[0].originalRowId);
      assert.equal(
        remaining.changes[0].originalRowId,
        receipt.accepted[0].originalRowId,
      );
      assert.equal((await apply(selection(remaining))).state, "applied");
      assert.deepEqual(await readOriginal(), [["Typed after restart"]]);
      assert.equal((await histories()).length, 2);
    },
  );
});

test("DE-05 resolves only the displayed original and the current device revision", async (t) => {
  await withOriginal(
    t,
    async ({
      b,
      db,
      rdb,
      branch,
      restart,
      snapshot,
      apply,
      selection,
      device,
      histories,
      rows,
      edit,
    }) => {
      const scope = {
        rdb,
        branch,
        expectedMemberId: b.id,
        expectedWorkspaceId: rdb,
      };
      const inspect = (row, requestId) =>
        device().command("local.data.getApplyConflict", {
          ...scope,
          changeId: row.id,
          version: row.version,
          ...(requestId && { requestId }),
        });
      const resolve = (view, choice) =>
        device().command("local.data.resolveApplyConflict", {
          ...scope,
          requestId: view.requestId,
          changeId: view.id,
          version: view.version,
          stamp: view.stamp,
          choice,
        });
      const original = (name) =>
        db.$client`update public.people set name=${name} where id=1`;
      await restart(b);
      await edit("Mine");
      const draft = await snapshot(),
        row = draft.changes[0];
      await original("B");
      const first = await apply(selection(draft));
      assert.equal(first.state, "conflicts");
      await restart(b);
      const opened = await inspect(row);
      assert.equal(opened.requestId, first.requestId);
      assert.deepEqual(
        opened.columns.map(({ name, current, recorded, mine }) => [
          name,
          current.text,
          recorded.text,
          mine.text,
        ]),
        [["name", "B", "Existing", "Mine"]],
      );
      // C arrived before the member chose. The displayed stamp cannot accept C.
      await original("C");
      await assert.rejects(resolve(opened, "keep_mine"), { code: "conflict" });
      assert.deepEqual((await snapshot()).changes, [row]);
      assert.deepEqual(await rows(), [["C"]]);
      const cView = await inspect(row);
      assert.notEqual(cView.stamp, opened.stamp);
      assert.equal(cView.columns[0].current.text, "C");

      // Also change the source AFTER a successful choice based on B.
      await original("B");
      const refreshed = await inspect(row);
      const keep = await resolve(refreshed, "keep_mine");
      assert.deepEqual(keep, {
        id: row.id,
        version: row.version + 1,
        removed: false,
      });
      await assert.rejects(resolve(refreshed, "keep_original"), {
        code: "conflict",
      });
      await restart(b);
      const rebased = await snapshot(),
        next = rebased.changes[0];
      assert.deepEqual(
        [
          next.id,
          next.version,
          next.originalRowId,
          next.before.name.text,
          next.after.name.text,
          next.recordedBy,
          next.recordedAgent,
        ],
        [row.id, row.version + 1, row.originalRowId, "B", "Mine", b.id, null],
      );
      assert.deepEqual(next.rowKey, row.rowKey);
      assert.deepEqual(next.before.id, row.before.id);
      await original("C");
      const raced = await apply(selection(rebased));
      assert.equal(raced.state, "conflicts");
      assert.deepEqual((await snapshot()).changes, [next]);
      assert.deepEqual(await rows(), [["C"]]);
      assert.equal((await histories()).length, 0);
      const current = await inspect(next, raced.requestId);
      assert.deepEqual(
        current.columns.map((col) => [
          col.current.text,
          col.recorded.text,
          col.mine.text,
        ]),
        [["C", "B", "Mine"]],
      );
      await resolve(current, "keep_mine");
      await restart(b);
      assert.equal((await apply(selection(await snapshot()))).state, "applied");
      assert.deepEqual(await rows(), [["Mine"]]);
      assert.equal((await histories()).length, 1);

      await edit("Next edit");
      const replaceDraft = await snapshot();
      await db.$client.begin(async (tx) => {
        await tx`delete from public.people where id=1`;
        await tx`insert into public.people(id,name) values(1,'Mine')`;
      });
      const replaced = await apply(selection(replaceDraft));
      assert.equal(replaced.state, "conflicts");
      const replacement = await inspect(
        replaceDraft.changes[0],
        replaced.requestId,
      );
      assert.deepEqual(replacement.choices, ["keep_original"]);
      await assert.rejects(resolve(replacement, "keep_mine"), {
        code: "conflict",
      });
      assert.deepEqual((await snapshot()).changes, replaceDraft.changes);
      await resolve(replacement, "keep_original");
      await restart(b);
      assert.deepEqual((await snapshot()).changes, []);
      assert.deepEqual(await rows(), [["Mine"]]);
      assert.equal((await histories()).length, 1);
      t.diagnostic(
        JSON.stringify({
          staleChoice: "rejected",
          confirmedBefore: "B",
          changedOriginal: "C",
          reapply: "conflicts",
          confirmedLater: "applied",
          replacement: replacement.kind,
        }),
      );
    },
  );
});

test("DH-03 retains only the original INSERT's inverse delete across a device restart", async (t) => {
  await withOriginal(
    t,
    async ({
      a,
      b,
      db,
      invoke,
      rdb,
      schema,
      table,
      branch,
      restart,
      snapshot,
      apply,
      selection,
      histories,
      device,
    }) => {
      await restart(b);
      const record = (view, changes) =>
        device().command("local.data.record", {
          rdb,
          branch,
          expectedMemberId: b.id,
          expectedWorkspaceId: rdb,
          requestId: postId(),
          baseHash: view.hash,
          changes,
        });
      const intact = { id: "41", name: "Still original" };
      const replaced = { id: "42", name: "Same key and value" };
      for (const values of [intact, replaced]) {
        const view = await snapshot();
        const { changes } = await invoke(b, "row.insert", {
          rdb,
          schema,
          table,
          branch,
          local_changes: view.changes,
          values,
        });
        await record(view, changes);
      }
      const staged = await snapshot();
      const applied = await apply({
        ...selection(staged),
        targetIds: staged.changes.map((change) => change.targetId),
      });
      assert.equal(applied.state, "applied");
      assert.equal(applied.history.changes.length, 2);
      const intactChange = applied.history.changes.find(
        (change) => change.after.id.text === intact.id,
      );
      const replacedChange = applied.history.changes.find(
        (change) => change.after.id.text === replaced.id,
      );
      assert.ok(intactChange && replacedChange);
      const originalRowId = applied.accepted.find(
        ({ id }) => id === intactChange.id,
      )?.originalRowId;
      assert.ok(originalRowId);
      await db.$client.begin(async (tx) => {
        await tx`delete from public.people where id=${replaced.id}`;
        await tx`insert into public.people(id,name) values(${replaced.id},${replaced.name})`;
      });

      const queryOriginal = async () =>
        (
          await invoke(a, "data.query", {
            rdb,
            query_id: postId(),
            sql: "select name from public.people order by id",
          })
        ).rows;
      const expectedRows = [["Existing"], [intact.name], [replaced.name]];
      assert.deepEqual(await queryOriginal(), expectedRows);

      const beforeRevert = await snapshot();
      assert.deepEqual(beforeRevert.changes, []);
      const inverse = await invoke(b, "dataHistory.revert", {
        id: applied.history.id,
        branch,
        local_changes: beforeRevert.changes,
      });
      assert.deepEqual(inverse.conflicts, [replacedChange.id]);
      assert.equal(inverse.changes.length, 1);
      assert.equal(inverse.changes[0].op, "delete");
      assert.equal(inverse.changes[0].originalRowId, originalRowId);
      assert.equal(inverse.changes[0].rowKey.oldValues[0].text, intact.id);
      await record(beforeRevert, inverse.changes);
      const saved = await snapshot();
      assert.equal(saved.changes.length, 1);
      assert.equal(saved.changes[0].originalRowId, originalRowId);
      assert.equal(saved.changes[0].rowKey.oldValues[0].text, intact.id);

      await restart(b);
      assert.deepEqual(await snapshot(), saved);
      assert.deepEqual(saved.pendingApplies, []);
      assert.deepEqual(await queryOriginal(), expectedRows);
      assert.deepEqual(
        (await histories()).map(({ id }) => id),
        [applied.history.id],
      );
      t.diagnostic(
        JSON.stringify({
          historyId: applied.history.id,
          conflictId: replacedChange.id,
          deviceDelete: {
            id: saved.changes[0].id,
            version: saved.changes[0].version,
          },
          originalRows: expectedRows,
        }),
      );
    },
  );
});

test("member-confirmed moves rebind Agent targets and retain both recordings through restart and apply", async (t) => {
  await withOriginal(t, async (ctx) => {
    const {
      device,
      invoke,
      rdb,
      issueId,
      db,
      a,
      restart,
      transport,
      apply,
      snapshot,
      rows,
    } = ctx;
    await restart(a);
    const scope = {
      rdb,
      expectedWorkspaceId: rdb,
      expectedMemberId: a.id,
      branch: "original",
    };
    const issue = { ...scope, branch: issueId };
    const run = (name, input) => device().command("local.data." + name, input);
    const read = (where) => run("getChanges", where);
    const getProof = (id) =>
      device()
        .agents.store.db.prepare(
          "SELECT proof FROM data_recording_proofs WHERE change_id=?",
        )
        .get(id)?.proof;
    async function confirmation(from, to, id) {
      const before = await read(from);
      return {
        ...from,
        requestId: postId(),
        baseHash: before.hash,
        destinationBranch: to.branch,
        destinationHash: (await read(to)).hash,
        changes: before.changes
          .filter((c) => c.id === id)
          .map(({ id, version }) => ({ id, version })),
      };
    }
    await db.$client`insert into public.people(id,name) values(2,'Other')`;
    const firstRun = await recordAgentTurns(ctx, "first-recorder", "1", [
      "First moved",
    ]);
    const first = (await snapshot()).changes[0],
      originalProof = getProof(first.id);
    const toIssue = await confirmation(scope, issue, first.id);
    assert.deepEqual(await run("move", toIssue), { changeCount: 0 });
    const issueProof = getProof(first.id);
    assert.notEqual(issueProof, originalProof);
    assert.equal(issueProof.split(".")[1], firstRun);
    await recordAgentTurns(ctx, "second-recorder", "2", ["Second stays"]);
    const destination = (await snapshot()).changes[0];
    const [otherTable] = (
      await invoke(a, "row.insert", {
        rdb,
        branch: "original",
        schema: "public",
        table: "compound_pk",
        values: { code: "Other", ordinal: "8", note: "Not selected" },
        local_changes: [destination],
      })
    ).changes;
    await run("record", {
      ...scope,
      requestId: postId(),
      baseHash: (await snapshot()).hash,
      changes: [otherTable],
    });
    assert.equal(first.seq, destination.seq);
    assert.notEqual(first.targetId, destination.targetId);
    const back = await confirmation(issue, scope, first.id);
    transport.beforeNextCommand("data.attestMovedRecordings", async () => {
      // The witness disappears after checkMove. Its pending version must not authorize a commit.
      const v = await snapshot();
      await run("discard", {
        ...scope,
        requestId: postId(),
        baseHash: v.hash,
        changes: [{ id: destination.id, version: destination.version }],
      });
    });
    await assert.rejects(run("move", back), { code: "conflict" });
    assert.deepEqual((await read(issue)).changes, [first]);
    assert.equal(getProof(first.id), issueProof);
    // Record a new witness on the same table with its own target.
    // The proof-bearing source must be rechecked against this newly confirmed snapshot.
    await recordAgentTurns(ctx, "second-recorder", "2", ["Second stays"], 2);
    const current = (await snapshot()).changes.find(
      (c) => c.recordedAgent === "second-recorder",
    );
    const retry = await confirmation(issue, scope, first.id);
    const sync = device().sync;
    const post = sync.post.bind(sync);
    let issued;
    sync.post = async (...args) => {
      const response = await post(...args);
      if (args[0] === "data.attestMovedRecordings") {
        issued = response;
        throw new Error("Lost issued move proof");
      }
      return response;
    };
    await assert.rejects(run("move", retry), /Lost issued move proof/);
    await restart(a);
    assert.equal(getProof(first.id), issueProof);
    assert.deepEqual(await run("move", retry), { changeCount: 0 });
    await restart(a);
    assert.deepEqual(await run("move", retry), { changeCount: 0 });
    assert.equal(getProof(first.id), issued.recordingProofs[first.id]);
    assert.deepEqual((await read(issue)).changes, []);
    const moved = await snapshot();
    const group = rowDiffs(moved.changes, "Workspace").find(
      (g) => g.target.id === current.targetId,
    );
    assert.deepEqual(group.rows.map((r) => r.values.id).sort(), ["1", "2"]);
    const changed = moved.changes.find((c) => c.id === first.id);
    assert.deepEqual(
      { ...changed, seq: first.seq, targetId: first.targetId },
      first,
    );
    const request = {
      requestId: postId(),
      baseHash: moved.hash,
      targetIds: [current.targetId],
    };
    transport.loseNextPostReply();
    await assert.rejects(apply(request), { code: "unavailable" });
    await restart(a);
    const receipt = await apply({ requestId: request.requestId });
    assert.equal(receipt.state, "applied");
    assert.deepEqual(
      receipt.history.changes.map((c) => c.recordedAgent).sort(),
      ["first-recorder", "second-recorder"],
    );
    assert.deepEqual(
      receipt.accepted.map((c) => c.id).sort(),
      [first.id, current.id].sort(),
    );
    assert.deepEqual(
      (await snapshot()).changes.map((c) => c.tableName),
      ["compound_pk"],
    );
    assert.deepEqual(await rows(), [["First moved"], ["Second stays"]]);
  });
});

test("an Issue PR retains its device recorders after a lost upload and private re-edit", async (t) => {
  await withOriginal(t, async (ctx) => {
    const {
      device,
      a,
      b,
      db,
      invoke,
      rdb,
      projectId,
      channelId,
      issueId,
      restart,
      transport,
    } = ctx;
    for (const who of [a, b]) {
      await db.insert(projectMembers).values({
        projectId,
        userId: who.id,
        role: who === a ? "owner" : "member",
      });
      await db.insert(repositoryGrants).values({
        projectId,
        memberId: who.id,
        login: who === a ? "author" : "reviewer",
        state: "granted",
      });
      await db.insert(channelMembers).values({ channelId, userId: who.id });
    }
    await db
      .update(projectIssues)
      .set({ branch: "flow-1" })
      .where(eq(projectIssues.threadId, issueId));
    await db.$client`insert into public.people(id,name) values(2,'Second original')`;
    await restart(a);
    const original = {
      rdb,
      branch: "original",
      expectedWorkspaceId: rdb,
      expectedMemberId: a.id,
    };
    const issue = { ...original, branch: issueId };
    const run = (n, body) => device().command("local.data." + n, body);
    const read = () => run("getChanges", issue);
    const issueCtx = { ...ctx, branch: issueId };
    await recordAgentTurns(issueCtx, "issue-recorder", "1", [
      "Staged",
      "Issue edit",
    ]);
    const first = await read();
    assert.equal(first.changes[0].version, 2);
    assert.equal(first.changes[0].before.name.text, "Existing");
    await recordAgentTurns(ctx, "original-recorder", "2", ["Moved edit"]);
    const o = await run("getChanges", original);
    await run("move", {
      ...original,
      requestId: postId(),
      baseHash: o.hash,
      destinationBranch: issueId,
      destinationHash: first.hash,
      changes: o.changes.map(({ id, version }) => ({ id, version })),
    });
    const staged = await read();
    const { changes } = await invoke(a, "row.insert", {
      rdb,
      branch: issueId,
      schema: "public",
      table: "people",
      values: { id: "3", name: "Member edit" },
      local_changes: staged.changes,
    });
    await run("record", {
      ...issue,
      requestId: postId(),
      baseHash: staged.hash,
      changes,
    });
    const selected = await read(),
      targetIds = [first.changes[0].targetId];
    assert.equal(selected.changes.length, 3);
    assert.ok(
      selected.changes.every(
        (c) => c.targetId === targetIds[0] && c.recordedBy === a.id,
      ),
    );
    const create = {
      ...issue,
      targetIds,
      baseHash: selected.hash,
      destination: "create_pull_request",
      draft: false,
      body: "Recorded on device",
      title: "Issue recordings",
    };
    transport.loseNextPostReply();
    await assert.rejects(run("upload", create), { code: "unavailable" });
    await restart(a);
    const pendingProofs = () =>
      device()
        .agents.store.db.prepare(
          "SELECT proofs FROM data_pull_recording_proofs",
        )
        .all();
    const [pending] = pendingProofs();
    const proofs = JSON.parse(pending.proofs);
    assert.deepEqual(
      Object.keys(proofs).sort(),
      selected.changes
        .filter((c) => c.recordedAgent !== null)
        .map((c) => c.id)
        .sort(),
    );
    assert.ok(proofs[first.changes[0].id].startsWith("issue1."));
    assert.ok(proofs[o.changes[0].id].startsWith("move1."));
    await recordAgentTurns(
      issueCtx,
      "after-upload-recorder",
      "1",
      ["Edited after upload"],
      4,
    );
    const ack = await run("upload", create);
    assert.deepEqual(
      ack.accepted,
      selected.changes.map(({ id, version }) => ({ id, version })),
    );
    assert.deepEqual(pendingProofs(), []);
    const remaining = await read();
    assert.equal(remaining.changes.length, 1);
    assert.equal(remaining.changes[0].before.name.text, "Issue edit");
    assert.equal(remaining.changes[0].after.name.text, "Edited after upload");
    const pullRequestId = ack.requestId;
    const diff = () =>
      invoke(b, "dataDiff.get", {
        pullRequestId,
        rdb,
        schema: "public",
        table: "people",
      });
    assert.deepEqual((await diff()).changes, selected.changes);
    const add = {
      ...issue,
      targetIds,
      baseHash: remaining.hash,
      destination: "add_to_pull_request",
      pullRequestId,
      expectedDataVersion: 1,
    };
    transport.loseNextPostReply();
    await assert.rejects(run("upload", add), { code: "unavailable" });
    await restart(a);
    assert.equal((await run("upload", add)).dataVersion, 2);
    assert.deepEqual((await read()).changes, []);
    const published = (await diff()).changes;
    assert.deepEqual(
      published.map((c) => [c.after.name.text, c.recordedAgent]).sort(),
      [
        ["Edited after upload", "after-upload-recorder"],
        ["Member edit", null],
        ["Moved edit", "original-recorder"],
      ],
    );
    await invoke(b, "thread.create", {
      id: postId(),
      parentThreadId: pullRequestId,
      body: "Reviewed",
      review: { verdict: "approve", data_version: 2 },
    });
    const merged = await invoke(b, "pullRequest.merge", {
      pullRequestId,
      expectedDataVersion: 2,
    });
    const history = await invoke(b, "dataHistory.get", {
      rdb,
      id: merged.applyId,
    });
    assert.equal(history.actor.id, b.id);
    assert.deepEqual(history.changes, published);
    assert.ok(history.changes.every((c) => c.recordedBy === a.id));
  });
});

async function withRecordedCheckout(t, exercise) {
  const { git } = await import("../../apps/local/src/lifetime.ts");
  const { startReadHarness, deviceConnection } = await import(
    "../../apps/local/test/fixtures/run-data-reader.mjs"
  );
  const { mkdir, realpath } = await import("node:fs/promises");
  const dir = await realpath(await mkdtemp(join(tmpdir(), "data-read-")));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const start = await startReadHarness(t, dir);
  await withOriginal(t, async (ctx) => {
    const {
      a,
      b,
      db,
      rdb,
      projectId,
      channelId,
      issueId,
      device,
      restart,
      rows,
      histories,
    } = ctx;
    const connection = await deviceConnection(t, ctx.transport.origin);
    for (const who of [a, b]) {
      await db.insert(projectMembers).values({
        projectId,
        userId: who.id,
        role: who === a ? "owner" : "member",
      });
      await db.insert(repositoryGrants).values({
        projectId,
        memberId: who.id,
        login: who === a ? "author" : "reader",
        state: "granted",
      });
      await db.insert(channelMembers).values({ channelId, userId: who.id });
    }
    await db
      .update(projectIssues)
      .set({ branch: "flow-1" })
      .where(eq(projectIssues.threadId, issueId));
    await restart(b, connection.origin);
    const originalBefore = await rows(),
      historyBefore = await histories();
    const memberCtx = { ...ctx, a: b };
    await recordAgentTurns(memberCtx, "reader-original", "1", [
      "Private Original",
    ]);
    await recordAgentTurns(
      { ...memberCtx, branch: issueId },
      "reader-issue",
      "1",
      ["Private Issue"],
    );
    const view = (branch, member = b) =>
      device().command("local.data.getChanges", {
        rdb,
        expectedWorkspaceId: rdb,
        expectedMemberId: member.id,
        branch,
      });
    const expectedOriginal = await view("original"),
      expectedIssue = await view(issueId);
    const publicShape = ({ changes, hash }) => ({ changes, hash });
    const root = join(dir, "repo");
    await mkdir(root);
    await git(root, "init", "-b", "main");
    await git(
      root,
      "remote",
      "add",
      "origin",
      "https://github.com/test/flow.git",
    );
    await device().command("local.connectFolder", {
      projectId,
      repository: "test/flow",
      method: "existing",
      defaultBranch: "main",
      ...(await device().projects.grant(root)),
    });
    await git(
      root,
      "-c",
      "user.email=qa@example.test",
      "-c",
      "user.name=QA",
      "commit",
      "--allow-empty",
      "-m",
      "base",
    );
    await git(root, "switch", "-c", "flow-1");
    const read = async (run, args) => {
      const reply = await run.rpc("tools/call", {
        name: "data_list_local_changes",
        arguments: { rdb, ...args },
      });
      return JSON.parse(reply.content[0].text);
    };
    await exercise({
      ...ctx,
      connection,
      start,
      deviceConnection,
      git,
      root,
      read,
      publicShape,
      view,
      expectedIssue,
      expectedOriginal,
      originalBefore,
      historyBefore,
    });
  });
}

test("a device preserves column identity from calculation through selected PR history", async (t) => {
  await withRecordedCheckout(
    t,
    async ({
      a,
      b,
      device,
      invoke,
      view,
      rdb,
      issueId,
      restart,
      connection,
      expectedIssue,
    }) => {
      const address = { rdb, schema: "public", table: "compound_pk" };
      const scope = {
        rdb,
        branch: issueId,
        expectedWorkspaceId: rdb,
        expectedMemberId: b.id,
      };
      const snapshot = () => view(issueId);
      const calculate = async (column) =>
        (
          await invoke(b, "comment.set", {
            ...address,
            branch: issueId,
            local_changes: (await snapshot()).changes,
            column,
            description: "Directory",
          })
        ).changes[0];
      const record = async (change) =>
        device().command("local.data.record", {
          ...scope,
          baseHash: (await snapshot()).hash,
          requestId: postId(),
          changes: [change],
        });
      const pr = await device().command("local.data.upload", {
        ...scope,
        baseHash: expectedIssue.hash,
        targetIds: [expectedIssue.changes[0].targetId],
        destination: "create_pull_request",
        title: "Document the compound key",
        body: "Review the Issue changes",
        draft: false,
      });
      const table = await calculate(undefined);
      await record(table);
      const note = await calculate("note");
      const before = await snapshot();
      for (const column of [
        undefined,
        { ...note.after.column, name: "ordinal" },
        { ...note.after.column, number: note.after.column.number + 1 },
        { ...note.after.column, tableDescription: "Another table description" },
      ]) {
        await assert.rejects(
          record({ ...note, after: { ...note.after, column } }),
        );
      }
      assert.deepEqual(await snapshot(), before);
      await record(note);
      const saved = await snapshot();
      const selected = saved.changes.filter(
        (c) => c.tableName === address.table,
      );
      assert.equal(selected.length, 2);
      assert.equal(selected[0].targetId, selected[1].targetId);
      assert.equal(selected[0].before.column, undefined);
      assert.deepEqual(selected[1].before.column, {
        name: "note",
        number: 3,
        tableDescription: "Directory",
      });
      assert.deepEqual(
        selected.map((c) => c.after.description),
        ["Directory", "Directory"],
      );
      await restart(b, connection.origin);
      assert.deepEqual(await snapshot(), saved);
      const ack = await device().command("local.data.upload", {
        ...scope,
        baseHash: saved.hash,
        targetIds: [selected[0].targetId],
        destination: "add_to_pull_request",
        pullRequestId: pr.requestId,
        expectedDataVersion: 1,
      });
      assert.equal(ack.dataVersion, 2);
      assert.deepEqual(
        ack.accepted,
        selected.map(({ id, version }) => ({ id, version })),
      );
      assert.deepEqual((await snapshot()).changes, []);
      const published = selected.map((c, index) => ({ ...c, seq: index + 2 }));
      const diff = {
        ...address,
        pullRequestId: pr.requestId,
        includeTableEdits: true,
      };
      assert.deepEqual((await invoke(a, "dataDiff.get", diff)).changes, [
        published[0],
      ]);
      assert.deepEqual(
        (await invoke(a, "dataDiff.get", { ...diff, includeColumnEdits: true }))
          .changes,
        published,
      );
      const describe = () => invoke(a, "table.describe", address);
      const original = await describe();
      assert.equal(original.description, null);
      assert.equal(
        original.columns.find((c) => c.name === "note").description,
        null,
      );
      await invoke(a, "thread.create", {
        id: postId(),
        parentThreadId: pr.requestId,
        body: "Reviewed",
        review: { verdict: "approve", data_version: 2 },
      });
      const merged = await invoke(a, "pullRequest.merge", {
        pullRequestId: pr.requestId,
        expectedDataVersion: 2,
      });
      assert.deepEqual(
        (await invoke(a, "dataHistory.get", { rdb, id: merged.applyId }))
          .changes,
        [...expectedIssue.changes, ...published],
      );
      const current = await describe();
      assert.equal(current.description, "Directory");
      assert.equal(
        current.columns.find((c) => c.name === "note").description,
        "Directory",
      );
    },
  );
});

test("a device uploads calculated column and table renames after restart", async (t) => {
  await withRecordedCheckout(
    t,
    async ({
      a,
      b,
      rdb,
      issueId,
      device,
      view,
      invoke,
      restart,
      connection,
      expectedIssue,
    }) => {
      const scope = {
        rdb,
        branch: issueId,
        expectedMemberId: b.id,
        expectedWorkspaceId: rdb,
      };
      const addr = { rdb, schema: "public", table: "compound_pk" };
      const snapshot = () => view(issueId);
      const pr = await device().command("local.data.upload", {
        ...scope,
        baseHash: expectedIssue.hash,
        targetIds: [expectedIssue.changes[0].targetId],
        destination: "create_pull_request",
        title: "Review names",
        body: "Review the data changes",
        draft: false,
      });
      const renamedTable = "Customer keys",
        renamedColumn = "Customer note";
      for (const [command, args] of [
        ["table.alter", { column: "note", newName: renamedColumn }],
        ["table.rename", { newName: renamedTable }],
      ]) {
        const current = await snapshot();
        const { changes } = await invoke(b, command, {
          ...addr,
          branch: issueId,
          local_changes: current.changes,
          ...args,
        });
        const record = (changes) =>
          device().command("local.data.record", {
            ...scope,
            requestId: postId(),
            baseHash: current.hash,
            changes,
          });
        const edit = changes[0];
        await assert.rejects(
          record([
            {
              ...edit,
              after: {
                ...edit.after,
                relationOid: edit.before.relationOid + 1,
              },
            },
          ]),
        );
        await record(changes);
      }
      const saved = await snapshot();
      assert.equal(saved.changes.length, 2);
      const [column, table] = saved.changes;
      assert.equal(column.before.columnNumber, 3);
      assert.equal(column.after.columnNumber, 3);
      assert.equal(table.before.columnNumber, undefined);
      assert.equal(column.targetId, table.targetId);
      await restart(b, connection.origin);
      assert.deepEqual(await snapshot(), saved);
      const ack = await device().command("local.data.upload", {
        ...scope,
        baseHash: saved.hash,
        targetIds: [table.targetId],
        destination: "add_to_pull_request",
        pullRequestId: pr.requestId,
        expectedDataVersion: 1,
      });
      assert.equal(ack.dataVersion, 2);
      assert.deepEqual(
        ack.accepted,
        saved.changes.map(({ id, version }) => ({ id, version })),
      );
      const diff = { ...addr, pullRequestId: pr.requestId };
      assert.deepEqual((await invoke(a, "dataDiff.get", diff)).changes, []);
      const published = saved.changes.map((c, index) => ({
        ...c,
        seq: index + 2,
      }));
      assert.deepEqual(
        (await invoke(a, "dataDiff.get", { ...diff, includeRenames: true }))
          .changes,
        published,
      );
      assert.ok(
        (await invoke(a, "table.describe", addr)).columns.some(
          (c) => c.name === "note",
        ),
      );
      await invoke(a, "thread.create", {
        id: postId(),
        parentThreadId: pr.requestId,
        body: "Reviewed",
        review: { verdict: "approve", data_version: 2 },
      });
      const merged = await invoke(a, "pullRequest.merge", {
        pullRequestId: pr.requestId,
        expectedDataVersion: 2,
      });
      assert.deepEqual(
        (await invoke(a, "dataHistory.get", { rdb, id: merged.applyId }))
          .changes,
        [...expectedIssue.changes, ...published],
      );
      assert.ok(
        (
          await invoke(a, "table.describe", { ...addr, table: renamedTable })
        ).columns.some((c) => c.name === renamedColumn),
      );
    },
  );
});

test("a column rename on the published table name keeps the selected PR target", async (t) => {
  await withRecordedCheckout(
    t,
    async ({
      a,
      b,
      rdb,
      issueId,
      device,
      view,
      invoke,
      restart,
      connection,
      expectedIssue,
    }) => {
      const scope = {
        rdb,
        branch: issueId,
        expectedMemberId: b.id,
        expectedWorkspaceId: rdb,
      };
      const addr = { rdb, schema: "public", table: "compound_pk" };
      const newTable = "Customer keys",
        newColumn = "Customer note";
      const snapshot = () => view(issueId);
      async function edit(command, args) {
        const current = await snapshot();
        const { changes } = await invoke(b, command, {
          ...addr,
          branch: issueId,
          local_changes: current.changes,
          includeTargetId: true,
          ...args,
        });
        const record = (changes) =>
          device().command("local.data.record", {
            ...scope,
            requestId: postId(),
            baseHash: current.hash,
            changes,
          });
        if (command === "table.alter") {
          assert.ok(changes[0].targetId);
          await assert.rejects(
            record([
              { ...changes[0], targetId: expectedIssue.changes[0].targetId },
            ]),
            { code: "conflict" },
          );
          assert.deepEqual(await snapshot(), current);
        }
        await record(changes);
        const saved = await snapshot();
        return {
          saved,
          change: saved.changes.find((c) => c.op === "structure"),
        };
      }
      const first = await edit("table.rename", { newName: newTable });
      const pr = await device().command("local.data.upload", {
        ...scope,
        baseHash: first.saved.hash,
        targetIds: [first.change.targetId],
        destination: "create_pull_request",
        title: "Rename the table",
        body: "Review the name",
        draft: false,
      });
      await restart(b, connection.origin);
      assert.deepEqual((await snapshot()).changes, expectedIssue.changes);
      const second = await edit("table.alter", {
        table: newTable,
        column: "note",
        newName: newColumn,
      });
      assert.equal(second.change.tableName, newTable);
      assert.equal(
        second.change.before.relationOid,
        first.change.before.relationOid,
      );
      assert.equal(second.change.targetId, first.change.targetId);
      const ack = await device().command("local.data.upload", {
        ...scope,
        baseHash: second.saved.hash,
        targetIds: [second.change.targetId],
        destination: "add_to_pull_request",
        pullRequestId: pr.requestId,
        expectedDataVersion: 1,
      });
      assert.equal(ack.dataVersion, 2);
      assert.deepEqual((await snapshot()).changes, expectedIssue.changes);
      const diff = (table) =>
        invoke(a, "dataDiff.get", {
          ...addr,
          table,
          pullRequestId: pr.requestId,
          includeRenames: true,
        });
      for (const name of [addr.table, newTable]) {
        assert.deepEqual(
          (await diff(name)).changes.map((c) => c.id),
          [first.change.id, second.change.id],
        );
      }
      await invoke(a, "thread.create", {
        id: postId(),
        parentThreadId: pr.requestId,
        body: "Reviewed",
        review: { verdict: "approve", data_version: 2 },
      });
      const merged = await invoke(a, "pullRequest.merge", {
        pullRequestId: pr.requestId,
        expectedDataVersion: 2,
      });
      const history = await invoke(a, "dataHistory.get", {
        rdb,
        id: merged.applyId,
      });
      assert.deepEqual(
        history.changes.map((c) => [c.id, c.targetId]),
        [
          [first.change.id, first.change.targetId],
          [second.change.id, first.change.targetId],
        ],
      );
    },
  );
});

test("a device uploads a selected table description after restart and keeps the later edit", async (t) => {
  await withRecordedCheckout(
    t,
    async ({
      a,
      b,
      rdb,
      issueId,
      invoke,
      device,
      view,
      restart,
      connection,
      transport,
      expectedOriginal,
      expectedIssue,
    }) => {
      const address = { rdb, schema: "public", table: "people" };
      const scope = {
        rdb,
        branch: issueId,
        expectedWorkspaceId: rdb,
        expectedMemberId: b.id,
      };
      const snapshot = () => view(issueId);
      async function record(description, table = address.table) {
        const saved = await snapshot();
        const { changes } = await invoke(b, "comment.set", {
          ...address,
          table,
          branch: issueId,
          local_changes: saved.changes,
          description,
        });
        const request = {
          ...scope,
          requestId: postId(),
          baseHash: saved.hash,
          changes,
        };
        await device().command("local.data.record", request);
        await device().command("local.data.record", request);
        return changes[0];
      }
      const proposed = await record("Directory of customers");
      const mixed = await snapshot();
      for (const after of [
        { ...proposed.after, relationOid: proposed.before.relationOid + 1 },
        { ...proposed.after, definitionHash: "0".repeat(64) },
      ]) {
        await assert.rejects(
          device().command("local.data.record", {
            ...scope,
            requestId: postId(),
            baseHash: mixed.hash,
            changes: [{ ...proposed, after }],
          }),
        );
      }
      assert.deepEqual(await snapshot(), mixed);
      const comment = mixed.changes.find((c) => c.op === "structure");
      assert.equal(comment.targetId, expectedIssue.changes[0].targetId);
      assert.deepEqual(comment.before, proposed.before);
      assert.deepEqual(comment.after, proposed.after);
      assert.equal(comment.recordedAgent, null);
      await restart(a, connection.origin);
      assert.deepEqual((await view(issueId, a)).changes, []);
      await restart(b, connection.origin);
      assert.deepEqual(await snapshot(), mixed);
      const initial = {
        ...scope,
        baseHash: mixed.hash,
        targetIds: [comment.targetId],
        destination: "create_pull_request",
        title: "Review customers",
        body: "Table and row changes",
        draft: false,
      };
      const pr = await device().command("local.data.upload", initial);
      assert.equal(pr.accepted.length, 2);
      const reviewer = () =>
        invoke(a, "dataDiff.get", {
          ...address,
          pullRequestId: pr.requestId,
          includeTableEdits: true,
        });
      assert.deepEqual(
        (await reviewer()).changes.find((c) => c.op === "structure"),
        comment,
      );
      await record("New description");
      await record("Keep this edit on the device", "compound_pk");
      const next = await snapshot();
      const unselected = next.changes.find(
        (c) => c.tableName === "compound_pk",
      );
      const submitted = next.changes.find((c) => c.tableName === address.table);
      assert.notEqual(unselected.targetId, submitted.targetId);
      const add = {
        ...scope,
        baseHash: next.hash,
        targetIds: [submitted.targetId],
        destination: "add_to_pull_request",
        pullRequestId: pr.requestId,
        expectedDataVersion: 1,
      };
      transport.loseNextPostReply();
      await assert.rejects(device().command("local.data.upload", add), {
        code: "unavailable",
      });
      await restart(b, connection.origin);
      await record(null);
      const ack = await device().command("local.data.upload", add);
      assert.equal(ack.dataVersion, 2);
      assert.deepEqual(ack.accepted, [
        { id: submitted.id, version: submitted.version },
      ]);
      const remaining = (await snapshot()).changes;
      assert.equal(remaining.length, 2);
      assert.deepEqual(
        remaining.find((c) => c.id === unselected.id),
        unselected,
      );
      const later = remaining.find((c) => c.tableName === address.table);
      assert.deepEqual(later.before, submitted.after);
      assert.equal(later.after.description, null);
      assert.ok(
        (await reviewer()).changes.some(
          (c) =>
            c.op === "structure" && c.after.description === "New description",
        ),
      );
      assert.equal(
        (await invoke(a, "table.describe", address)).description,
        comment.before.description,
      );
      assert.deepEqual(await view("original"), expectedOriginal);
    },
  );
});

test("a harness reads its registration's verified Issue and Original changes across disconnect, restart and revocation", {
  timeout: 60000,
}, async (t) => {
  await withRecordedCheckout(t, async (ctx) => {
    const {
      a,
      b,
      invoke,
      db,
      rdb,
      projectId,
      channelId,
      issueId,
      device,
      restart,
      rows,
      histories,
      connection,
      start,
      deviceConnection,
      git,
      root,
      read,
      publicShape,
      view,
      expectedIssue,
      expectedOriginal,
      originalBefore,
      historyBefore,
    } = ctx;
    connection.online = false;
    let agent = await start(device(), channelId, projectId, "file");
    const listed = (await agent.rpc("tools/list")).tools.find(
      (t) => t.name === "data_list_local_changes",
    );
    assert.equal(listed.annotations.readOnlyHint, true);
    // A fresh recording authorizes the first offline call, including the
    // implicit branch. No earlier invocation of the read tool is involved.
    assert.deepEqual(await read(agent, {}), publicShape(expectedIssue));
    agent.finish();
    // Reopen a pre-feature registration. Only its exact-version signed rows
    // can supply initial authorization. Unsigned local rows confer no rights.
    device().agents.store.db.exec(
      "DROP TABLE data_read_access; DROP TABLE data_checkout_issues; DROP TABLE data_issue_projects",
    );
    await restart(b, connection.origin);
    agent = await start(device(), channelId, projectId);
    assert.equal((await read(agent, {})).error.code, "unavailable");
    assert.deepEqual(
      await read(agent, { branch: issueId }),
      publicShape(expectedIssue),
    );
    assert.deepEqual(
      await read(agent, { branch: "original" }),
      publicShape(expectedOriginal),
    );
    assert.equal(
      (await read(agent, { branch: randomUUID() })).error.code,
      "unavailable",
    );
    connection.online = true;
    assert.deepEqual(await read(agent, {}), publicShape(expectedIssue));
    connection.online = false;
    assert.deepEqual(await read(agent, {}), publicShape(expectedIssue));
    connection.online = true;
    await git(root, "switch", "main");
    assert.deepEqual(await read(agent, {}), publicShape(expectedOriginal));
    const { token } = await invoke(b, "auth.delegate", {
      agentId: device().agents.connection("codex"),
    });
    const other = await start(device(), randomUUID(), undefined, "dm", token);
    assert.deepEqual(await read(other, {}), publicShape(expectedOriginal));
    assert.deepEqual(
      await read(other, { branch: issueId }),
      publicShape(expectedIssue),
    );
    assert.deepEqual(
      await read(other, { rdb: "workspace" }),
      publicShape(expectedOriginal),
    );
    assert.equal(
      (await read(other, { rdb: randomUUID() })).error.code,
      "not_found",
    );
    assert.equal(
      (await read(other, { expectedMemberId: a.id })).error.code,
      "invalid_input",
    );
    const { threads } = await import(
      "../../packages/db/src/schema/conversations.ts"
    );
    await db
      .update(threads)
      .set({ isPrivate: true })
      .where(eq(threads.id, issueId));
    await git(root, "switch", "flow-1");
    // The server no longer resolves this checkout. A lost follow-up cannot
    // revive the old mapping and disclose the Issue's local edits.
    ctx.transport.beforeNextCommand("projects.issue.get", () =>
      Response.json(
        { error: { code: "unavailable", message: "Interrupted" } },
        { status: 503 },
      ),
    );
    assert.equal((await read(agent, {})).error.code, "unavailable");
    assert.equal(
      (await read(other, { branch: issueId })).error.code,
      "not_found",
    );
    connection.online = false;
    assert.equal(
      (await read(other, { branch: issueId })).error.code,
      "unavailable",
    );
    assert.deepEqual(await read(other, {}), publicShape(expectedOriginal));
    connection.online = true;
    await db
      .update(threads)
      .set({ isPrivate: false })
      .where(eq(threads.id, issueId));
    assert.deepEqual(
      await read(other, { branch: issueId }),
      publicShape(expectedIssue),
    );
    await invoke(b, "rdb.leave", { rdbId: rdb });
    const refusedWrite = await other.rpc("tools/call", {
      name: "row_insert",
      arguments: {
        rdb,
        branch: issueId,
        schema: "public",
        table: "people",
        values: { name: "Rejected" },
      },
    });
    assert.equal(
      JSON.parse(refusedWrite.content[0].text).error.code,
      "forbidden",
    );
    connection.online = false;
    assert.equal((await read(other, {})).error.code, "unavailable");
    connection.online = true;
    assert.equal(
      (await read(other, { branch: issueId })).error.code,
      "forbidden",
    );
    connection.online = false;
    assert.equal(
      (await read(other, { branch: issueId })).error.code,
      "unavailable",
    );
    assert.equal((await read(other, {})).error.code, "unavailable");
    assert.deepEqual(await view(issueId), expectedIssue);
    assert.deepEqual(await view("original"), expectedOriginal);
    agent.finish();
    other.finish();
    await restart(a, connection.origin);
    const otherRegistration = await start(device(), randomUUID());
    assert.equal(
      (await read(otherRegistration, { branch: issueId })).error.code,
      "unavailable",
    );
    connection.online = true;
    assert.deepEqual(
      (await read(otherRegistration, { branch: issueId })).changes,
      [],
    );
    otherRegistration.finish();
    await invoke(b, "rdb.join", { rdbId: rdb });
    const separateOrigin = await deviceConnection(t, ctx.transport.origin);
    await restart(b, separateOrigin.origin);
    separateOrigin.online = false;
    const separate = await start(device(), randomUUID());
    assert.equal(
      (await read(separate, { branch: issueId })).error.code,
      "unavailable",
    );
    separateOrigin.online = true;
    assert.deepEqual((await read(separate, { branch: issueId })).changes, []);
    separate.finish();
    const signedInAgain = await b.signInAgain(ctx.transport.origin);
    await restart(signedInAgain, connection.origin);
    connection.online = false;
    const reopened = await start(device(), randomUUID());
    assert.equal(
      (await read(reopened, { branch: issueId })).error.code,
      "unavailable",
    );
    assert.deepEqual(await view(issueId), expectedIssue);
    assert.deepEqual(await rows(), originalBefore);
    assert.deepEqual(await histories(), historyBefore);
    connection.online = true;
    assert.deepEqual(
      await read(reopened, { branch: issueId }),
      publicShape(expectedIssue),
    );
    await invoke(signedInAgain, "auth.signOut", {});
    assert.equal(
      (await read(reopened, { branch: issueId })).error.code,
      "unauthenticated",
    );
    connection.online = false;
    assert.equal(
      (await read(reopened, { branch: issueId })).error.code,
      "unavailable",
    );
    reopened.finish();
    assert.deepEqual(await view(issueId), expectedIssue);
  });
});

test("removing a readable Issue designation restores Original for the same checkout after restart", {
  timeout: 60000,
}, async (t) => {
  await withRecordedCheckout(
    t,
    async ({
      a,
      b,
      invoke,
      db,
      projectId,
      channelId,
      issueId,
      device,
      restart,
      connection,
      start,
      git,
      root,
      read,
      publicShape,
      view,
      expectedIssue,
      expectedOriginal,
    }) => {
      let agent = await start(device(), channelId, projectId);
      assert.notEqual(expectedIssue.hash, expectedOriginal.hash);
      assert.deepEqual(await read(agent, {}), publicShape(expectedIssue));
      await invoke(a, "projects.issue.remove", { threadId: issueId });
      // A hidden retained post also returns 404 for issue.get; that result
      // alone cannot authorize falling back to Original.
      const { threads } = await import(
        "../../packages/db/src/schema/conversations.ts"
      );
      await db
        .update(threads)
        .set({ isPrivate: true })
        .where(eq(threads.id, issueId));
      assert.equal((await read(agent, {})).error.code, "not_found");
      connection.online = false;
      assert.equal((await read(agent, {})).error.code, "unavailable");
      assert.equal(
        (await read(agent, { branch: issueId })).error.code,
        "unavailable",
      );

      await db
        .update(threads)
        .set({ isPrivate: false })
        .where(eq(threads.id, issueId));
      connection.online = true;
      const { thread } = await invoke(b, "thread.get", { threadId: issueId });
      assert.equal(thread.id, issueId);
      assert.equal(thread.isIssue, false);
      assert.equal(thread.deletedAt, null);
      assert.deepEqual(await read(agent, {}), publicShape(expectedOriginal));
      assert.equal(
        (await read(agent, { branch: issueId })).error.code,
        "not_found",
      );
      connection.online = false;
      assert.deepEqual(await read(agent, {}), publicShape(expectedOriginal));
      agent.finish();
      await restart(b, connection.origin);
      assert.equal(
        (await git(root, "branch", "--show-current")).trim(),
        "flow-1",
      );
      agent = await start(device(), channelId, projectId);
      assert.deepEqual(await read(agent, {}), publicShape(expectedOriginal));
      assert.equal(
        (await read(agent, { branch: issueId })).error.code,
        "unavailable",
      );
      assert.deepEqual(await view(issueId), expectedIssue);
      assert.deepEqual(await view("original"), expectedOriginal);
      agent.finish();
    },
  );
});

test("DX-05 DA-04 external Agent DDL stays on its device, checks the calculation, and cancels without changing the source", {
  timeout: 120000,
}, async (t) => {
  await withRecordedCheckout(
    t,
    async ({
      a,
      b,
      invoke,
      start,
      device,
      issueId,
      rdb,
      channelId,
      projectId,
      view,
      expectedIssue,
    }) => {
      const fixture = await openExternalRdbFixture();
      t.after(fixture.close);
      const pg = fixture.warehouse;
      await pg`create table sales.qa60_seed(id integer primary key)`;
      await pg`alter table sales.qa60_seed owner to qa_writer`;
      await pg`grant select on sales.qa60_seed to qa_reader`;
      const { rdbId } = await invoke(a, "rdb.connect", {
        name: "ddl60",
        display_name: "DDL test",
        connection: fixture.writer,
        visibility: "private",
        included_schemas: ["sales"],
      });
      await invoke(a, "rdb.addMembers", { rdbId, memberIds: [b.id] });
      const scope = {
        expectedWorkspaceId: rdb,
        expectedMemberId: b.id,
        branch: issueId,
        rdb: rdbId,
      };
      const snapshot = () => device().command("local.data.getChanges", scope);
      const untouched = async () => {
        const [row] =
          await pg`select to_regnamespace('qa60_area') is null as absent,
          to_regclass('sales.qa60_sql') is null as missing,
          (select count(*) from information_schema.columns where table_schema='sales' and table_name='qa60_seed')::int as columns`;
        assert.deepEqual(
          { ...row },
          { absent: true, missing: true, columns: 1 },
        );
        assert.deepEqual(await view(issueId), expectedIssue);
        assert.deepEqual(
          (
            await device().command("local.data.getChanges", {
              ...scope,
              branch: "original",
            })
          ).changes,
          [],
        );
      };
      const empty = await snapshot();
      const agentId = device().agents.connection("codex");
      const { token } = await invoke(b, "auth.delegate", { agentId });
      const agent = await start(
        device(),
        channelId,
        projectId,
        "project",
        token,
      );
      const call = (name, fields) =>
        agent.rpc("tools/call", {
          name,
          arguments: { rdb: rdbId, branch: issueId, ...fields },
        });
      const ok = async (name, fields) => {
        const answer = await call(name, fields);
        assert.equal(answer.isError, undefined, JSON.stringify(answer.content));
      };
      try {
        const store = device().agents.store;
        const thread = store.thread(agent.threadId);
        const [run] = store.runs(thread.id);
        const access = device().agents.actionAccess;
        const proposal = { rdb: rdbId, branch: issueId, schema: "qa60_area" };
        const abort = new AbortController();
        let calculated;
        await assert.rejects(
          recordRunChange(
            store,
            { memberId: b.id, workspaceId: rdb },
            { runId: run.id, agentId },
            "schema_create",
            proposal,
            async (name, body) => {
              const result = await invoke(b, name, body);
              if (name === "schema.create") {
                calculated = result;
                abort.abort();
              }
              return result;
            },
            async () => assert.fail("A cancelled change must not be attested."),
            abort.signal,
          ),
          { name: "AbortError" },
        );
        assert.ok(calculated.calculationProofs[0]);
        assert.deepEqual(await snapshot(), empty);
        await untouched();
        await ok("schema_create", { schema: "qa60_area" });
        const {
          changes: [created],
        } = await snapshot();
        const signal = AbortSignal.timeout(15000);
        const delegated = await access.delegate(run, thread, signal);
        const { branch, ...preview } = calculated.changes[0];
        const attest = (fields) =>
          access.call(
            delegated,
            "data.attestRecordedChange",
            {
              change: { ...created, ...preview, ...fields },
              branch,
              calculationProof: calculated.calculationProofs[0],
            },
            signal,
          );
        assert.ok(
          (await attest({})).proof.startsWith(
            "issue1." + run.id + "." + issueId + ".",
          ),
        );
        await assert.rejects(attest({ rdbId: rdb }), { code: "forbidden" });
        await assert.rejects(attest({ recordedBy: a.id }), {
          code: "forbidden",
        });
        await ok("table_create", {
          schema: "qa60_area",
          table: "qa60_new",
          columns: [{ name: "id", type: "integer", primaryKey: true }],
        });
        await ok("table_alter", {
          schema: "sales",
          table: "qa60_seed",
          addColumn: { name: "note", type: "text" },
        });
        await ok("data_execute", {
          sql: "create table sales.qa60_sql (id integer primary key)",
        });
        const staged = await snapshot();
        assert.equal(staged.changes.length, 4);
        assert.ok(
          staged.changes.every(
            (c) =>
              c.op === "structure" &&
              c.rdbId === rdbId &&
              c.recordedAgent === agentId &&
              c.recordedBy === b.id,
          ),
        );
        assert.equal(staged.changes[1].after.createdSchema.id, created.id);
        assert.equal(staged.changes[2].after.column.name, "note");
        await untouched();
        await device().command("local.data.discard", {
          ...scope,
          requestId: postId(),
          baseHash: staged.hash,
          changes: staged.changes.map(({ id, version }) => ({ id, version })),
        });
        assert.deepEqual(await snapshot(), empty);
        await invoke(a, "rdb.update", { rdbId, connection: fixture.reader });
        assert.equal(
          (await call("schema_create", { schema: "readonly_area" })).isError,
          true,
        );
        await invoke(a, "rdb.update", { rdbId, connection: fixture.writer });
        await invoke(a, "rdb.removeMember", { rdbId, memberId: b.id });
        assert.equal(
          (await call("schema_create", { schema: "removed_area" })).isError,
          true,
        );
        assert.deepEqual(await snapshot(), empty);
        await untouched();
      } finally {
        agent.finish();
      }
    },
  );
});

test("DA-04/06 an Agent edits a private external Issue row only on this device and loses access on removal", {
  timeout: 60000,
}, async (t) => {
  await withRecordedCheckout(
    t,
    async ({
      a,
      b,
      invoke,
      start,
      device,
      issueId,
      rdb,
      channelId,
      projectId,
      view,
      expectedIssue,
    }) => {
      const warehouse = await openExternalRdbFixture();
      t.after(warehouse.close);
      const { rdbId } = await invoke(a, "rdb.connect", {
        name: "warehouse",
        display_name: "Warehouse",
        connection: warehouse.writer,
        visibility: "private",
        included_schemas: ["sales"],
      });
      await invoke(a, "rdb.addMembers", { rdbId, memberIds: [b.id] });
      const table = { rdb: rdbId, schema: "sales", table: "orders" };
      const { rows, relationOid } = await invoke(b, "table.rows", table);
      const row = rows.find((r) => r.values.id === "1");
      const { token } = await invoke(b, "auth.delegate", {
        agentId: device().agents.connection("codex"),
      });
      const agent = await start(
        device(),
        channelId,
        projectId,
        "project",
        token,
      );
      try {
        const store = device().agents.store;
        const run = store.runs(agent.threadId).at(-1);
        const scope = { expectedWorkspaceId: rdb, expectedMemberId: b.id };
        const log = () =>
          device().command("local.data.getRunRowLog", {
            ...scope,
            threadId: agent.threadId,
            runId: run.id,
            answerId: run.answerId,
          });
        const snapshot = (branch) =>
          device().command("local.data.getChanges", {
            ...scope,
            branch,
            rdb: rdbId,
          });
        const edit = (database = "warehouse", label = "Device") =>
          agent.rpc("tools/call", {
            name: "row_update",
            arguments: {
              ...table,
              rdb: database,
              relationOid,
              row_key: row.rowKey,
              values: { label },
            },
          });
        assert.equal((await edit(randomUUID())).isError, true);
        assert.deepEqual((await snapshot(issueId)).changes, []);
        const result = await edit();
        assert.equal(result.isError, undefined, JSON.stringify(result.content));
        const recorded = await snapshot(issueId);
        assert.equal(recorded.changes.length, 1);
        const [change] = recorded.changes;
        assert.equal(change.recordedAgent, device().agents.connection("codex"));
        assert.equal(change.recordedBy, b.id);
        assert.equal(change.rdbId, rdbId);
        assert.equal(change.after.label.text, "Device");
        assert.deepEqual((await snapshot("original")).changes, []);
        assert.deepEqual(await view(issueId), expectedIssue);
        assert.deepEqual(
          (await invoke(b, "table.rows", table)).rows.find(
            (r) => r.values.id === "1",
          ).values,
          row.values,
        );
        const { entries } = await log();
        assert.equal(entries.length, 1);
        assert.equal(entries[0].database, "warehouse");
        assert.equal(entries[0].issueKey, "FLOW-001");
        const [diff] = rowDiffs(recorded.changes, entries[0].database);
        assert.equal(diff.target.databaseName, "warehouse");
        assert.equal(diff.target.schemaName, "sales");
        assert.equal(diff.target.name, "orders");
        assert.equal(diff.rows[0].values.id, "1");
        assert.equal(diff.rows[0].values.label, "Device");
        assert.equal(diff.rows[0].previousValues.label, "first");
        await assert.rejects(
          device().command("local.data.getRunRowLog", {
            ...scope,
            expectedMemberId: a.id,
            threadId: agent.threadId,
            runId: run.id,
            answerId: run.answerId,
          }),
          { code: "wrong_account" },
        );
        const insert = await agent.rpc("tools/call", {
          name: "data_execute",
          arguments: {
            rdb: rdbId,
            branch: issueId,
            sql: "insert into sales.orders(id, label) values(4, 'Private')",
          },
        });
        assert.equal(insert.isError, undefined, JSON.stringify(insert.content));
        const both = await snapshot(issueId);
        assert.equal(both.changes.length, 2);
        assert.equal(both.changes[1].recordedAgent, change.recordedAgent);
        assert.equal((await log()).entries.length, 2);
        assert.equal((await invoke(b, "table.rows", table)).rows.length, 3);
        await invoke(a, "rdb.update", { rdbId, connection: warehouse.reader });
        assert.equal((await edit(rdbId, "Read-only")).isError, true);
        assert.deepEqual(await snapshot(issueId), both);
        await invoke(a, "rdb.update", { rdbId, connection: warehouse.writer });
        await invoke(a, "rdb.removeMember", { rdbId, memberId: b.id });
        assert.deepEqual((await log()).entries, []);
        assert.equal((await edit(rdbId, "Removed")).isError, true);
        assert.deepEqual(await snapshot(issueId), both);
        // A fresh grant restores the prior private diff without replaying a write.
        await invoke(a, "rdb.addMembers", { rdbId, memberIds: [b.id] });
        assert.equal((await log()).entries.length, 2);
        assert.deepEqual(await snapshot(issueId), both);
        assert.deepEqual(await view(issueId), expectedIssue);
      } finally {
        agent.finish();
      }
    },
  );
});

test("DA-06 opens only the recording registration's authorized row-change work log", {
  timeout: 60000,
}, async (t) => {
  await withRecordedCheckout(
    t,
    async ({
      a,
      b,
      start,
      device,
      restart,
      connection,
      deviceConnection,
      transport,
      db,
      issueId,
      rdb,
      invoke,
    }) => {
      const room = await invoke(b, "channel.create", {
        name: "DA-06 work log",
      });
      const { token } = await invoke(b, "auth.delegate", {
        agentId: device().agents.connection("codex"),
      });
      const agent = await start(device(), room.id, undefined, "dm", token);
      const store = device().agents.store;
      const root = store.list()[0];
      const run = store.runs(root.id).at(-1);
      const ref = {
        expectedWorkspaceId: rdb,
        expectedMemberId: b.id,
        threadId: root.id,
        runId: run.id,
        answerId: run.answerId,
      };
      const read = () => device().command("local.data.getRunRowLog", ref);
      try {
        for (const branch of [issueId, "original"]) {
          const result = await agent.rpc("tools/call", {
            name: "row_insert",
            arguments: {
              rdb,
              branch,
              schema: "public",
              table: "people",
              values: { name: "Private row " + branch },
            },
          });
          assert.equal(
            result.isError,
            undefined,
            JSON.stringify(result.content),
          );
          assert.ok(JSON.parse(result.content[0].text).changeCount > 1);
        }
        const { entries } = await read();
        assert.deepEqual(
          entries.map((e) => [e.branch, e.count, e.schema, e.table]),
          [
            [issueId, 1, "public", "people"],
            ["original", 1, "public", "people"],
          ],
        );
        assert.ok(entries.every((e) => e.database === "workspace"));
        assert.equal(entries[0].issueKey, "FLOW-001");
        assert.equal(JSON.stringify(entries).includes("Private row"), false);
        await assert.rejects(
          device().command("local.data.getRunRowLog", {
            ...ref,
            answerId: randomUUID(),
          }),
          { code: "not_found" },
        );
      } finally {
        agent.finish();
      }
      await restart(b, connection.origin);
      assert.equal((await read()).entries.length, 2);
      const separate = await deviceConnection(t, transport.origin);
      await restart(b, separate.origin);
      await assert.rejects(read(), { code: "not_found" });
      await restart(a, connection.origin);
      await assert.rejects(read(), { code: "wrong_account" });
      await assert.rejects(
        device().command("local.data.getRunRowLog", {
          ...ref,
          expectedMemberId: a.id,
        }),
        { code: "not_found" },
      );
      await restart(b, connection.origin);
      const { threads } = await import(
        "../../packages/db/src/schema/conversations.ts"
      );
      await db
        .update(threads)
        .set({ isPrivate: true })
        .where(eq(threads.id, issueId));
      assert.deepEqual(
        (await read()).entries.map((e) => e.branch),
        ["original"],
      );
      await db
        .update(threads)
        .set({ isPrivate: false })
        .where(eq(threads.id, issueId));
      await invoke(a, "projects.issue.remove", { threadId: issueId });
      const retained = (await read()).entries.find((e) => e.branch === issueId);
      assert.equal(retained.retained, true);
      assert.equal(retained.issueKey, undefined);
      await invoke(b, "rdb.leave", { rdbId: rdb });
      assert.deepEqual((await read()).entries, []);
      await invoke(b, "rdb.join", { rdbId: rdb });
    },
  );
});

test("a harness can discard only the confirmed private selection on this device", {
  timeout: 60000,
}, async (t) => {
  await withRecordedCheckout(t, async (ctx) => {
    const {
      a,
      b,
      rdb,
      issueId,
      channelId,
      projectId,
      device,
      connection,
      start,
      root,
      git,
      view,
      expectedIssue,
      expectedOriginal,
      restart,
      edit,
      apply,
      selection,
      transport,
      rows,
      histories,
      historyBefore,
      originalBefore,
    } = ctx;
    const name = "data_discard_local_changes";
    const reason = "The owner asked to discard the selected local edits.";
    const call = async (run, args) => {
      const result = await run.rpc("tools/call", {
        name,
        arguments: { rdb, ...args },
      });
      return JSON.parse(result.content[0].text);
    };
    async function preview(run, args) {
      const { error } = await call(run, args);
      assert.equal(error.code, "confirmation_required");
      assert.ok(error.confirm_token);
      return error;
    }
    const all = { scope: { kind: "all" } };
    const selected = {
      branch: "original",
      scope: { kind: "changes", ids: [expectedOriginal.changes[0].id] },
    };
    connection.online = false;
    const agent = await start(device(), channelId, projectId);
    const tool = (await agent.rpc("tools/list")).tools.find(
      (tool) => tool.name === name,
    );
    assert.equal(tool.annotations.destructiveHint, true);
    const issue = await preview(agent, all);
    assert.equal(issue.effect.branch, issueId);
    assert.equal(issue.effect.selectedCount, 1);
    assert.ok(!JSON.stringify(issue.effect).includes("Private Issue"));
    assert.deepEqual(await view(issueId), expectedIssue);
    assert.equal(
      (
        await call(agent, {
          ...all,
          confirm_token: issue.confirm_token,
          reason: " ",
        })
      ).error.code,
      "invalid_input",
    );
    await git(root, "switch", "main");
    connection.online = true;
    const changedBranch = await preview(agent, {
      ...all,
      confirm_token: issue.confirm_token,
      reason,
    });
    assert.equal(changedBranch.effect.branch, "original");
    assert.deepEqual(await view("original"), expectedOriginal);
    const first = await preview(agent, selected);
    await edit("Re-edited before discard");
    const edited = await view("original");
    assert.ok(edited.changes[0].version > expectedOriginal.changes[0].version);
    const fresh = await preview(agent, {
      ...selected,
      confirm_token: first.confirm_token,
      reason,
    });
    assert.notEqual(fresh.confirm_token, first.confirm_token);
    const parallelRun = await start(device(), randomUUID());
    const crossRun = await preview(parallelRun, {
      ...selected,
      confirm_token: fresh.confirm_token,
      reason,
    });
    assert.notEqual(crossRun.confirm_token, fresh.confirm_token);
    parallelRun.finish();
    assert.deepEqual(await view("original"), edited);
    const altered = await preview(agent, {
      ...selected,
      scope: { kind: "table", targetId: edited.changes[0].targetId },
      confirm_token: fresh.confirm_token,
      reason,
    });
    assert.notEqual(altered.confirm_token, fresh.confirm_token);
    // A pending request can appear without changing the snapshot hash.
    transport.beforeNextCommand("data.apply", () =>
      Response.json(
        { error: { code: "unavailable", message: "Offline" } },
        { status: 503 },
      ),
    );
    await assert.rejects(apply(selection(edited)), { code: "unavailable" });
    const pending = await view("original");
    assert.equal(pending.hash, edited.hash);
    assert.equal(pending.pendingApplies.length, 1);
    assert.equal(
      (
        await call(agent, {
          ...selected,
          confirm_token: fresh.confirm_token,
          reason,
        })
      ).error.code,
      "conflict",
    );
    assert.deepEqual(await view("original"), pending);

    const extra = await ctx.invoke(b, "row.insert", {
      rdb,
      branch: issueId,
      schema: "public",
      table: "people",
      values: { id: "901", name: "Only this local edit" },
      local_changes: expectedIssue.changes,
    });
    await device().command("local.data.record", {
      rdb,
      branch: issueId,
      expectedWorkspaceId: rdb,
      expectedMemberId: b.id,
      requestId: postId(),
      baseHash: expectedIssue.hash,
      changes: extra.changes,
    });
    const both = await view(issueId);
    const added = both.changes.find(
      (c) => c.id !== expectedIssue.changes[0].id,
    );
    assert.ok(added);
    const onlyExtra = {
      branch: issueId,
      scope: { kind: "changes", ids: [added.id] },
    };
    const one = await preview(agent, onlyExtra);
    assert.equal(one.effect.selectedCount, 1);
    assert.deepEqual(
      await call(agent, {
        ...onlyExtra,
        confirm_token: one.confirm_token,
        reason,
      }),
      { changeCount: 1 },
    );
    assert.deepEqual(await view(issueId), expectedIssue);
    await git(root, "switch", "flow-1");
    connection.online = false;
    const table = {
      scope: { kind: "table", targetId: expectedIssue.changes[0].targetId },
    };
    const tablePreview = await preview(agent, table);
    assert.deepEqual(
      await call(agent, {
        ...table,
        confirm_token: tablePreview.confirm_token,
        reason,
      }),
      { changeCount: 0 },
    );
    assert.equal((await view(issueId)).changes.length, 0);
    assert.deepEqual(await view("original"), pending);
    connection.online = true;
    await recordAgentTurns(
      { ...ctx, a: b, branch: issueId },
      "private-edit-for-upload",
      "1",
      ["Pending Issue edit"],
    );
    const forUpload = await view(issueId);
    const uploadPreview = await preview(agent, all);
    transport.beforeNextCommand("pullRequest.createData", () =>
      Response.json(
        { error: { code: "unavailable", message: "Offline" } },
        { status: 503 },
      ),
    );
    await assert.rejects(
      device().command("local.data.upload", {
        expectedMemberId: b.id,
        expectedWorkspaceId: rdb,
        rdb,
        branch: issueId,
        targetIds: [forUpload.changes[0].targetId],
        baseHash: forUpload.hash,
        destination: "create_pull_request",
        draft: false,
        title: "Fixture",
        body: "Pending",
      }),
      { code: "unavailable" },
    );
    assert.equal(
      (
        await call(agent, {
          ...all,
          confirm_token: uploadPreview.confirm_token,
          reason,
        })
      ).error.code,
      "conflict",
    );
    assert.deepEqual(await view(issueId), forUpload);
    await ctx.invoke(b, "rdb.leave", { rdbId: rdb });
    assert.equal(
      (
        await call(agent, {
          ...all,
          confirm_token: uploadPreview.confirm_token,
          reason,
        })
      ).error.code,
      "forbidden",
    );
    connection.online = false;
    assert.equal(
      (
        await call(agent, {
          ...all,
          confirm_token: uploadPreview.confirm_token,
          reason,
        })
      ).error.code,
      "unavailable",
    );
    assert.deepEqual(await view(issueId), forUpload);
    agent.finish();
    connection.online = true;
    await restart(a, connection.origin);
    const other = await start(device(), randomUUID());
    const foreign = await call(other, {
      ...selected,
      confirm_token: fresh.confirm_token,
      reason,
    });
    assert.ok(foreign.error);
    assert.equal((await view("original", a)).changes.length, 0);
    other.finish();
    await restart(b, connection.origin);
    assert.deepEqual(await view(issueId), forUpload);
    assert.deepEqual(await view("original"), pending);
    assert.deepEqual(await rows(), originalBefore);
    assert.deepEqual(await histories(), historyBefore);
    await ctx.invoke(b, "rdb.join", { rdbId: rdb });
  });
});

test("a device Agent records a new Issue table for the selected PR", {
  timeout: 60000,
}, async (t) => {
  await withRecordedCheckout(t, async (ctx) => {
    const {
      a,
      b,
      rdb,
      channelId,
      projectId,
      issueId,
      device,
      start,
      view,
      restart,
      invoke,
      connection,
      db,
      expectedIssue,
      expectedOriginal,
    } = ctx;
    const { token: upstream } = await invoke(b, "auth.delegate", {
      agentId: device().agents.connection("codex"),
    });
    const agent = await start(
      device(),
      channelId,
      projectId,
      "project",
      upstream,
    );
    const catalog = (await agent.rpc("tools/list")).tools;
    assert.ok(
      catalog.some((t) => t.name === "row_insert"),
      "online writing tools available",
    );
    const listed = catalog.filter((t) => t.name === "table_create");
    assert.equal(listed.length, 1, "table_create must be offered exactly once");
    assert.equal(listed[0].inputSchema.properties.local_changes, undefined);
    const args = {
      rdb,
      branch: issueId,
      schema: "public",
      table: "agent_customers",
      columns: [
        { name: "id", type: "bigint", primaryKey: true },
        { name: "joined", type: "timestamptz" },
      ],
    };
    const rpc = async (args) => {
      const reply = await agent.rpc("tools/call", {
        name: "table_create",
        arguments: args,
      });
      return JSON.parse(reply.content[0].text);
    };
    assert.deepEqual(await rpc(args), {
      changeCount: expectedIssue.changes.length + 1,
    });
    const snapshot = await view(issueId);
    const proposed = snapshot.changes.find((c) => c.tableName === args.table);
    assert.equal(proposed.op, "structure");
    assert.equal(proposed.recordedBy, b.id);
    assert.ok(proposed.recordedAgent);
    assert.equal(proposed.after.columns[1].type, "timestamp with time zone");
    assert.deepEqual(await view("original"), expectedOriginal);
    const thread = device().agents.store.thread(agent.threadId);
    const [run] = device().agents.store.runs(thread.id);
    const access = device().agents.actionAccess;
    const signal = AbortSignal.timeout(15000);
    const token = await access.delegate(run, thread, signal);
    const calcInput = {
      ...args,
      table: "attestation_probe",
      local_changes: [],
    };
    const oldResponse = await invoke(b, "table.create", calcInput);
    assert.deepEqual(Object.keys(oldResponse), ["changes"]);
    const preview = await invoke(b, "table.create", {
      ...calcInput,
      recordingRunId: run.id,
    });
    const { branch: _, ...definition } = preview.changes[0];
    const probe = {
      ...proposed,
      ...definition,
      id: postId(),
      targetId: postId(),
    };
    const attestation = {
      change: probe,
      branch: issueId,
      calculationProof: preview.calculationProof,
    };
    const attest = (input) =>
      access.call(token, "data.attestRecordedChange", input, signal);
    const { proof } = await attest(attestation);
    assert.ok(proof.startsWith("issue1." + run.id + "." + issueId + "."));
    const denied = { code: "forbidden" };
    await assert.rejects(attest({ change: probe, branch: issueId }), denied);
    for (const change of [
      { ...probe, structureReadAt: new Date(0).toISOString() },
      {
        ...probe,
        after: { ...probe.after, description: "Changed after calculation" },
      },
      { ...probe, recordedBy: a.id },
      { ...probe, recordedAgent: "not-this-agent" },
      { ...probe, targetKind: "schema", tableName: undefined },
      { ...probe, op: "structure", before: probe.after },
    ])
      await assert.rejects(attest({ ...attestation, change }), denied);
    await assert.rejects(
      attest({ ...attestation, branch: "original" }),
      denied,
    );
    const forOtherRun = await invoke(b, "table.create", {
      ...calcInput,
      recordingRunId: randomUUID(),
    });
    const forOtherMember = await invoke(a, "table.create", {
      ...calcInput,
      recordingRunId: run.id,
    });
    for (const foreign of [forOtherRun, forOtherMember]) {
      const { branch: _, ...calculated } = foreign.changes[0];
      await assert.rejects(
        attest({
          ...attestation,
          change: { ...probe, ...calculated },
          calculationProof: foreign.calculationProof,
        }),
        denied,
      );
    }
    await invoke(b, "rdb.leave", { rdbId: rdb });
    await assert.rejects(attest(attestation), denied);
    await invoke(b, "rdb.join", { rdbId: rdb });
    agent.finish();
    await restart(a, connection.origin);
    assert.deepEqual((await view(issueId, a)).changes, []);
    await restart(b, connection.origin);
    assert.deepEqual(await view(issueId), snapshot);
    const scope = {
      rdb,
      branch: issueId,
      expectedWorkspaceId: rdb,
      expectedMemberId: b.id,
    };
    const upload = (args) =>
      device().command("local.data.upload", { ...scope, ...args });
    const pr = await upload({
      baseHash: snapshot.hash,
      targetIds: [expectedIssue.changes[0].targetId],
      destination: "create_pull_request",
      title: "Review device edits",
      body: "Table proposal follows.",
      draft: false,
    });
    const remaining = await view(issueId);
    assert.deepEqual(remaining.changes, [proposed]);
    const add = {
      baseHash: remaining.hash,
      targetIds: [proposed.targetId],
      destination: "add_to_pull_request",
      pullRequestId: pr.requestId,
      expectedDataVersion: 1,
    };
    for (const tampered of [
      { ...probe, id: postId() },
      { ...probe, version: probe.version + 1 },
      {
        ...probe,
        after: { ...probe.after, description: "Different submission" },
      },
    ]) {
      await assert.rejects(
        invoke(b, "pullRequest.addDataChanges", {
          pullRequestId: pr.requestId,
          requestId: postId(),
          expectedDataVersion: 1,
          dataChanges: [tampered],
          recordingProofs: { [tampered.id]: proof },
        }),
        { code: "forbidden" },
      );
    }
    ctx.transport.loseNextPostReply();
    await assert.rejects(upload(add), { code: "unavailable" });
    await restart(b, connection.origin);
    assert.deepEqual((await view(issueId)).changes, [proposed]);
    const receipt = await upload(add);
    assert.equal(receipt.dataVersion, 2);
    assert.deepEqual(receipt.accepted, [
      { id: proposed.id, version: proposed.version },
    ]);
    assert.deepEqual((await view(issueId)).changes, []);
    const diff = await invoke(a, "dataDiff.get", {
      rdb,
      pullRequestId: pr.requestId,
      schema: "public",
      table: args.table,
      includeTableCreates: true,
    });
    assert.deepEqual(diff.changes, [proposed]);
    assert.equal(
      (
        await db.$client`select to_regclass('public.agent_customers') as original`
      )[0].original,
      null,
    );
    const defaulted = await start(
      device(),
      channelId,
      projectId,
      "project",
      upstream,
    );
    const { branch: _explicit, ...implicit } = args;
    const recordImplicit = async (table) => {
      const result = await defaulted.rpc("tools/call", {
        name: "table_create",
        arguments: { ...implicit, table },
      });
      assert.ok(!result.isError, result.content[0].text);
    };
    await recordImplicit("checkout_issue_table");
    assert.equal(
      (await view(issueId)).changes[0].tableName,
      "checkout_issue_table",
    );
    await ctx.git(ctx.root, "switch", "main");
    await recordImplicit("checkout_original_table");
    assert.ok(
      (await view("original")).changes.some(
        (c) => c.tableName === "checkout_original_table",
      ),
    );
    defaulted.finish();
  });
});

// 08 DA-04, 9-7: every structure command is a recording tool. The server
// proves each calculated change for the run, and the Issue PR accepts it.
test("a device Agent records schema, comment, index and column changes for the selected PR", {
  timeout: 60000,
}, async (t) => {
  await withRecordedCheckout(t, async (ctx) => {
    const {
      b,
      rdb,
      channelId,
      projectId,
      issueId,
      device,
      start,
      view,
      invoke,
    } = ctx;
    const { token: upstream } = await invoke(b, "auth.delegate", {
      agentId: device().agents.connection("codex"),
    });
    const agent = await start(
      device(),
      channelId,
      projectId,
      "project",
      upstream,
    );
    const catalog = (await agent.rpc("tools/list")).tools;
    for (const name of [
      "schema_create",
      "schema_rename",
      "schema_drop",
      "table_rename",
      "table_drop",
      "index_create",
      "index_drop",
      "comment_set",
      "dataHistory_revert",
    ]) {
      const tool = catalog.find((item) => item.name === name);
      assert.ok(tool, name);
      assert.equal(tool.inputSchema.properties.local_changes, undefined);
      assert.equal(tool.inputSchema.properties.recordingRunId, undefined);
    }
    const call = async (name, args) => {
      const reply = await agent.rpc("tools/call", {
        name,
        arguments: { rdb, branch: issueId, ...args },
      });
      assert.ok(!reply.isError, reply.content[0].text);
      return JSON.parse(reply.content[0].text);
    };
    const before = await view(issueId);
    await call("schema_create", { schema: "agent_area" });
    await call("comment_set", {
      schema: "public",
      table: "compound_pk",
      description: "Codes the Agent described",
    });
    await call("index_create", {
      schema: "public",
      table: "compound_pk",
      index: "compound_pk_note_idx",
      columns: ["note"],
    });
    await call("table_alter", {
      schema: "public",
      table: "compound_unique",
      column: "code",
      newName: "label",
    });
    const recorded = await view(issueId);
    const added = recorded.changes.filter(
      (change) => !before.changes.some((prior) => prior.id === change.id),
    );
    assert.equal(added.length, 4);
    for (const change of added) {
      assert.equal(change.op, "structure");
      assert.equal(change.recordedBy, b.id);
      assert.ok(change.recordedAgent);
    }
    const comment = added.find(
      (change) => change.after?.description === "Codes the Agent described",
    );
    assert.ok(comment);

    // The proof binds the calculated change to this run and member.
    const thread = device().agents.store.thread(agent.threadId);
    const [run] = device().agents.store.runs(thread.id);
    const access = device().agents.actionAccess;
    const signal = AbortSignal.timeout(15000);
    const token = await access.delegate(run, thread, signal);
    const calculated = await invoke(b, "comment.set", {
      rdb,
      branch: issueId,
      schema: "public",
      table: "compound_pk",
      description: "A second description",
      local_changes: [],
      recordingRunId: run.id,
    });
    assert.equal(calculated.calculationProofs.length, 1);
    const { branch: _branch, ...calculation } = calculated.changes[0];
    const probe = {
      ...comment,
      ...calculation,
      id: postId(),
      targetId: postId(),
    };
    const attest = (change) =>
      access.call(
        token,
        "data.attestRecordedChange",
        {
          change,
          branch: issueId,
          calculationProof: calculated.calculationProofs[0],
        },
        signal,
      );
    const { proof } = await attest(probe);
    assert.ok(proof.startsWith(`issue1.${run.id}.${issueId}.`));
    for (const tampered of [
      { ...probe, after: { ...probe.after, description: "Changed later" } },
      { ...probe, schemaName: "agent_area" },
    ])
      await assert.rejects(attest(tampered), { code: "forbidden" });
    agent.finish();

    const receipt = await device().command("local.data.upload", {
      rdb,
      branch: issueId,
      expectedWorkspaceId: rdb,
      expectedMemberId: b.id,
      baseHash: recorded.hash,
      targetIds: [...new Set(added.map((change) => change.targetId))],
      destination: "create_pull_request",
      title: "Agent structure changes",
      body: "Recorded by the Agent",
      draft: false,
    });
    const accepted = new Set(receipt.accepted.map((change) => change.id));
    for (const change of added) assert.ok(accepted.has(change.id), change.name);
  });
});

test("an MCP run creates an Issue table and adds its first signed row before upload", async (t) => {
  await withRecordedCheckout(
    t,
    async ({
      a,
      b,
      rdb,
      channelId,
      projectId,
      issueId,
      device,
      start,
      view,
      restart,
      invoke,
      connection,
      expectedIssue,
    }) => {
      const { token } = await invoke(b, "auth.delegate", {
        agentId: device().agents.connection("codex"),
      });
      const agent = await start(
        device(),
        channelId,
        projectId,
        "project",
        token,
      );
      const addr = { rdb, schema: "public", table: "agent_new_rows" };
      const base = { ...addr, branch: issueId };
      const call = (name, fields) =>
        agent.rpc("tools/call", { name, arguments: { ...base, ...fields } });
      const created = await call("table_create", {
        columns: [
          { name: "id", type: "bigint", primaryKey: true },
          { name: "name", type: "text" },
        ],
      });
      assert.ok(!created.isError, created.content[0].text);
      const before = await view(issueId);
      const table = before.changes.find((c) => c.tableName === addr.table);
      const ref = {
        id: table.id,
        version: table.version,
        targetId: table.targetId,
      };
      const values = { id: "7", name: "First" };
      const stale = await call("row_insert", {
        values,
        createdTable: { ...ref, version: ref.version + 1 },
      });
      assert.equal(stale.isError, true);
      assert.equal(JSON.parse(stale.content[0].text).error.code, "conflict");
      assert.deepEqual(await view(issueId), before);
      const inserted = await call("row_insert", { values });
      assert.ok(!inserted.isError, inserted.content[0].text);
      const saved = await view(issueId);
      const row = saved.changes.find(
        (c) => c.tableName === addr.table && c.op === "insert",
      );
      assert.deepEqual(row.createdTable, ref);
      assert.equal(row.relationOid, undefined);
      assert.equal(row.targetId, table.targetId);
      assert.equal(row.recordedBy, b.id);
      assert.ok(table.recordedAgent);
      assert.equal(row.recordedAgent, table.recordedAgent);
      const runId = device().agents.store.runs(agent.threadId)[0].id;
      const proofs = device()
        .agents.store.db.prepare(
          "SELECT change_id,proof FROM data_recording_proofs WHERE change_id IN (?, ?)",
        )
        .all(table.id, row.id);
      assert.equal(proofs.length, 2);
      assert.ok(
        proofs.every((entry) =>
          entry.proof.startsWith("issue1." + runId + "." + issueId + "."),
        ),
      );
      const recordingProofs = Object.fromEntries(
        proofs.map((p) => [p.change_id, p.proof]),
      );
      // The Agent's proof binds the row to its Issue, so Original refuses it.
      await assert.rejects(
        invoke(b, "data.apply", {
          rdb,
          requestId: postId(),
          dataChanges: [row],
          recordingProofs: { [row.id]: recordingProofs[row.id] },
        }),
        { code: "forbidden" },
      );
      await assert.rejects(
        invoke(b, "pullRequest.createData", {
          id: postId(),
          parentThreadId: issueId,
          visibility: "public",
          body: "Altered recorded values",
          pull_request: {
            draft: false,
            data_changes: [
              table,
              {
                ...row,
                after: {
                  ...row.after,
                  name: { ...row.after.name, text: "Changed" },
                },
              },
            ],
            recordingProofs,
          },
        }),
        { code: "forbidden" },
      );
      agent.finish();
      await restart(a, connection.origin);
      assert.deepEqual((await view(issueId, a)).changes, []);
      await restart(b, connection.origin);
      assert.deepEqual(await view(issueId), saved);
      const pr = await device().command("local.data.upload", {
        rdb,
        branch: issueId,
        expectedMemberId: b.id,
        expectedWorkspaceId: rdb,
        baseHash: saved.hash,
        targetIds: [table.targetId],
        destination: "create_pull_request",
        title: "Review the new table",
        body: "Create the table with its first row",
        draft: false,
      });
      assert.deepEqual(
        pr.accepted,
        [table, row].map(({ id, version }) => ({ id, version })),
      );
      assert.deepEqual((await view(issueId)).changes, expectedIssue.changes);
      const pullRequestId = pr.requestId;
      const diff = await invoke(a, "dataDiff.get", {
        ...addr,
        pullRequestId,
        includeTableCreates: true,
        includeCreatedTableRefs: true,
      });
      assert.deepEqual(diff.changes, [table, row]);
      await assert.rejects(invoke(a, "table.rows", addr), {
        code: "not_found",
      });
      await invoke(a, "thread.create", {
        id: postId(),
        parentThreadId: pullRequestId,
        body: "Reviewed",
        review: { verdict: "approve", data_version: 1 },
      });
      const merged = await invoke(a, "pullRequest.merge", {
        pullRequestId,
        expectedDataVersion: 1,
      });
      const history = await invoke(a, "dataHistory.get", {
        rdb,
        id: merged.applyId,
      });
      assert.deepEqual(
        history.changes.map((c) => [
          c.id,
          c.targetId,
          c.recordedBy,
          c.recordedAgent,
        ]),
        [table, row].map((c) => [
          c.id,
          table.targetId,
          b.id,
          table.recordedAgent,
        ]),
      );
      assert.equal(
        (await invoke(a, "table.rows", addr)).rows[0].values.name,
        "First",
      );
    },
  );
});

test("a device uploads the selected customers column with its pending row", async (t) => {
  await withRecordedCheckout(
    t,
    async ({
      a,
      b,
      db,
      rdb,
      issueId,
      expectedIssue,
      invoke,
      view,
      device,
      restart,
      connection,
    }) => {
      await db.$client.begin(async (tx) => {
        await tx`set local role ws_sql_writer`;
        await tx`create table public.customers (id integer primary key)`;
        await tx`insert into public.customers values (1),(2)`;
      });
      const addr = { rdb, schema: "public", table: "customers" };
      const scope = {
        rdb,
        branch: issueId,
        expectedWorkspaceId: rdb,
        expectedMemberId: b.id,
      };
      const snapshot = () => view(issueId);
      const record = (current, changes) =>
        device().command("local.data.record", {
          ...scope,
          baseHash: current.hash,
          requestId: postId(),
          changes,
        });
      const calculate = (name, current, args) =>
        invoke(b, name, {
          ...addr,
          branch: issueId,
          local_changes: current.changes,
          ...args,
        });
      const row = await calculate("row.insert", expectedIssue, {
        values: { id: "3" },
      });
      await record(expectedIssue, row.changes);
      const before = await snapshot();
      const pendingRow = before.changes.find(
        (c) => c.tableName === "customers",
      );
      const {
        changes: [add],
      } = await calculate("table.alter", before, {
        addColumn: {
          name: "segment",
          type: "text",
          nullable: false,
          defaultValue: "'smb'",
        },
        includeTargetId: true,
      });
      assert.equal(add.targetId, pendingRow.targetId);
      assert.equal(add.before.column, null);
      assert.equal(add.after.column.nullable, false);
      assert.equal(add.after.column.defaultValue, "'smb'");
      await assert.rejects(
        record(before, [
          {
            ...add,
            after: { ...add.after, relationOid: add.after.relationOid + 1 },
          },
        ]),
      );
      assert.deepEqual(await snapshot(), before);
      await record(before, [add]);
      const saved = await snapshot();
      const selected = saved.changes.filter((c) => c.tableName === "customers");
      assert.equal(selected.length, 2);
      assert.deepEqual(selected[1].after, add.after);
      assert.equal(selected[1].targetId, pendingRow.targetId);
      await restart(b, connection.origin);
      assert.deepEqual(await snapshot(), saved);
      const pr = await device().command("local.data.upload", {
        ...scope,
        baseHash: saved.hash,
        targetIds: [pendingRow.targetId],
        destination: "create_pull_request",
        body: "Review customers segment",
        draft: false,
      });
      assert.deepEqual(
        pr.accepted,
        selected.map(({ id, version }) => ({ id, version })),
      );
      assert.deepEqual((await snapshot()).changes, expectedIssue.changes);
      const pullRequestId = pr.requestId;
      const diff = await invoke(a, "dataDiff.get", {
        ...addr,
        pullRequestId,
        includeColumnAdds: true,
      });
      assert.deepEqual(diff.changes, selected);
      const rows = async () =>
        (
          await invoke(a, "table.rows", {
            ...addr,
            sort: { column: "id", direction: "asc" },
          })
        ).rows.map((r) => r.values);
      assert.deepEqual(await rows(), [{ id: "1" }, { id: "2" }]);
      await invoke(a, "thread.create", {
        id: postId(),
        parentThreadId: pullRequestId,
        body: "Reviewed",
        review: { verdict: "approve", data_version: 1 },
      });
      const merged = await invoke(a, "pullRequest.merge", {
        pullRequestId,
        expectedDataVersion: 1,
      });
      assert.deepEqual(
        await rows(),
        ["1", "2", "3"].map((id) => ({ id, segment: "smb" })),
      );
      assert.deepEqual(
        (await invoke(a, "dataHistory.get", { rdb, id: merged.applyId }))
          .changes,
        selected,
      );
      const column = (await invoke(a, "table.describe", addr)).columns.find(
        (c) => c.name === "segment",
      );
      assert.equal(column.nullable, false);
    },
  );
});

test("a device preserves column defaults and nullability across separate approved edits", async (t) => {
  await withRecordedCheckout(
    t,
    async ({
      a,
      b,
      db,
      rdb,
      issueId,
      expectedIssue,
      invoke,
      view,
      device,
      restart,
      connection,
    }) => {
      await db.$client.begin(async (tx) => {
        await tx`set local role ws_sql_writer`;
        await tx`create table public.customers (id integer primary key, segment text default 'old')`;
        await tx`insert into public.customers values (1, 'kept')`;
      });
      const addr = { rdb, schema: "public", table: "customers" };
      const scope = {
        rdb,
        branch: issueId,
        expectedWorkspaceId: rdb,
        expectedMemberId: b.id,
      };
      const snapshot = () => view(issueId);
      const column = async () =>
        (await invoke(a, "table.describe", addr)).columns.find(
          (c) => c.name === "segment",
        );
      const approve = (id, version) =>
        invoke(a, "thread.create", {
          id: postId(),
          parentThreadId: id,
          body: "Reviewed",
          review: { verdict: "approve", data_version: version },
        });
      async function record(alterColumn) {
        const current = await snapshot();
        const calc = await invoke(b, "table.alter", {
          ...addr,
          branch: issueId,
          local_changes: current.changes,
          column: "segment",
          alterColumn,
          includeTargetId: true,
        });
        const store = (changes) =>
          device().command("local.data.record", {
            ...scope,
            baseHash: current.hash,
            requestId: postId(),
            changes,
          });
        const [change] = calc.changes;
        await assert.rejects(
          store([
            {
              ...change,
              after: {
                ...change.after,
                column: {
                  ...change.after.column,
                  number: change.after.column.number + 1,
                },
              },
            },
          ]),
        );
        assert.deepEqual(await snapshot(), current);
        await store(calc.changes);
        return (await snapshot()).changes.findLast(
          (c) => c.tableName === addr.table,
        );
      }
      const first = await record({ defaultValue: "'new'" });
      assert.equal(first.after.column.nullable, first.before.column.nullable);
      const second = await record({ nullable: false });
      assert.equal(
        second.after.column.defaultValue,
        second.before.column.defaultValue,
      );
      assert.equal(second.targetId, first.targetId);
      assert.deepEqual(second.before, first.after);
      const saved = await snapshot();
      await restart(b, connection.origin);
      assert.deepEqual(await snapshot(), saved);
      const upload = async (change, body) =>
        device().command("local.data.upload", {
          ...scope,
          baseHash: (await snapshot()).hash,
          targetIds: [change.targetId],
          destination: "create_pull_request",
          body,
          draft: false,
        });
      const pr = await upload(first, "Set the default and require a value");
      assert.deepEqual(
        pr.accepted,
        [first, second].map(({ id, version }) => ({ id, version })),
      );
      assert.deepEqual((await snapshot()).changes, expectedIssue.changes);
      const diff = await invoke(a, "dataDiff.get", {
        ...addr,
        pullRequestId: pr.requestId,
        includeColumnAlterations: true,
      });
      assert.deepEqual(diff.changes, [first, second]);
      const original = await column();
      assert.match(original.default_value, /old/);
      assert.equal(original.nullable, true);
      await approve(pr.requestId, 1);
      const merged = await invoke(a, "pullRequest.merge", {
        pullRequestId: pr.requestId,
        expectedDataVersion: 1,
      });
      assert.deepEqual(
        (await invoke(a, "dataHistory.get", { rdb, id: merged.applyId }))
          .changes,
        [first, second],
      );
      assert.match((await column()).default_value, /new/);
      assert.equal((await column()).nullable, false);
      await invoke(a, "projects.issue.update", {
        threadId: issueId,
        status: "todo",
      });
      const dropped = await record({ defaultValue: "" });
      assert.equal(dropped.after.column.defaultValue, null);
      assert.equal(dropped.after.column.nullable, false);
      const loosened = await record({ nullable: true });
      assert.equal(loosened.after.column.defaultValue, null);
      assert.equal(loosened.targetId, dropped.targetId);
      assert.deepEqual(loosened.before, dropped.after);
      const clear = await upload(
        dropped,
        "Drop the default and allow NULL values",
      );
      await approve(clear.requestId, 1);
      await invoke(a, "pullRequest.merge", {
        pullRequestId: clear.requestId,
        expectedDataVersion: 1,
      });
      const final = await column();
      assert.equal(final.default_value, null);
      assert.equal(final.nullable, true);
      assert.equal(
        (await invoke(a, "table.rows", addr)).rows[0].values.segment,
        "kept",
      );
    },
  );
});

function retainedColumnDevice({
  a,
  b,
  db,
  rdb,
  issueId,
  expectedIssue,
  invoke,
  view,
  device,
  restart,
  connection,
}) {
  const scope = {
    rdb,
    branch: issueId,
    expectedWorkspaceId: rdb,
    expectedMemberId: b.id,
  };
  const addr = { rdb, schema: "public", table: "customers" };
  const snapshot = () => view(issueId);
  const record = async (changes) =>
    device().command("local.data.record", {
      ...scope,
      requestId: postId(),
      baseHash: (await snapshot()).hash,
      changes,
    });
  const values = async () =>
    Array.from(
      await db.$client`select segment::text as segment from public.customers order by id`,
      (row) => row.segment,
    );
  const columns = async () =>
    (await invoke(a, "table.describe", addr)).columns.map((c) => c.name);
  async function submit(calculated, diffOptions, otherSelected = []) {
    await record(calculated.changes);
    const saved = await snapshot();
    await restart(b, connection.origin);
    assert.deepEqual(await snapshot(), saved);
    const change = saved.changes.find(
      (c) => c.tableName === "customers" && c.op === "structure",
    );
    const {
      branch,
      targetId: proposedTarget,
      ...fields
    } = calculated.changes[0];
    assert.equal(branch, issueId);
    if (proposedTarget) assert.equal(change.targetId, proposedTarget);
    for (const [key, value] of Object.entries(fields))
      assert.deepEqual(change[key], value, key);
    assert.equal(change.recordedBy, b.id);
    const uploaded = await device().command("local.data.upload", {
      ...scope,
      baseHash: saved.hash,
      targetIds: [change.targetId],
      destination: "create_pull_request",
      body: "Review the customers table changes",
      draft: false,
    });
    const selected = [...otherSelected, change];
    assert.deepEqual(
      uploaded.accepted,
      selected.map(({ id, version }) => ({ id, version })),
    );
    assert.deepEqual((await snapshot()).changes, expectedIssue.changes);
    const diff = await invoke(a, "dataDiff.get", {
      ...addr,
      pullRequestId: uploaded.requestId,
      ...diffOptions,
    });
    assert.deepEqual(diff.changes, selected);
    await invoke(a, "thread.create", {
      id: postId(),
      parentThreadId: uploaded.requestId,
      body: "Reviewed retained values",
      review: { verdict: "approve", data_version: 1 },
    });
    return {
      change,
      merge: () =>
        invoke(a, "pullRequest.merge", {
          pullRequestId: uploaded.requestId,
          expectedDataVersion: 1,
        }),
    };
  }
  return { scope, addr, snapshot, record, values, columns, submit };
}

test("a device records retained column values and the separate restore receipt", async (t) => {
  await withRecordedCheckout(t, async (ctx) => {
    const { a, b, db, rdb, issueId, invoke } = ctx;
    await db.$client.begin(async (tx) => {
      await tx`set local role ws_sql_writer`;
      await tx`create table public.customers(id bigint primary key, segment text)`;
      await tx`grant select on public.customers to ws_sql_reader`;
      await tx`insert into public.customers values(1,'gold'),(2,null),(3,'private')`;
    });
    const { addr, snapshot, record, values, columns, submit } =
      retainedColumnDevice(ctx);
    const page = await invoke(b, "table.rows", {
      ...addr,
      branch: issueId,
      local_changes: (await snapshot()).changes,
    });
    const previewDrop = () =>
      snapshot().then((current) =>
        invoke(b, "table.alter", {
          ...addr,
          branch: issueId,
          local_changes: current.changes,
          dropColumn: "segment",
          includeTargetId: true,
        }),
      );
    const relationOid = (await previewDrop()).changes[0].before.relationOid;
    await db.transaction((tx) =>
      prepareOriginalRowTracking(
        tx,
        { workspaceId: rdb, rdbId: rdb, memberId: a.id },
        { ...addr, relationOid },
      ),
    );
    const selector = {
      ...addr,
      branch: issueId,
      local_changes: (await snapshot()).changes,
      relationOid,
      row_key: page.rows[0].rowKey,
    };
    const { conflicts, ...witness } = await invoke(
      b,
      "row.beginEdit",
      selector,
    );
    await record(
      (
        await invoke(b, "row.update", {
          ...selector,
          ...witness,
          values: { segment: "edited" },
        })
      ).changes,
    );
    const beforeDrop = await snapshot();
    const earlier = beforeDrop.changes.find((c) => c.tableName === "customers");
    assert.equal(earlier.after.segment.text, "edited");
    const drop = await previewDrop();
    assert.deepEqual(
      drop.changes[0].keptValues.rows.map((row) => row.values.segment),
      ["gold", null, "private"],
    );
    const wrongTable = structuredClone(drop.changes);
    wrongTable[0].keptValues.rows[0].tableName = "people";
    await assert.rejects(record(wrongTable));
    assert.deepEqual(await snapshot(), beforeDrop);
    const first = await submit(drop, { includeColumnDrops: true });
    assert.equal(first.change.targetId, earlier.targetId);
    assert.deepEqual(await values(), ["gold", null, "private"]);
    const removed = await first.merge();
    assert.deepEqual(await columns(), ["id"]);
    await db.$client`delete from public.customers where id=3`;
    await db.$client`insert into public.customers values (3)`;
    await invoke(a, "projects.issue.update", {
      threadId: issueId,
      status: "todo",
    });
    const inverse = await invoke(b, "dataHistory.revert", {
      id: removed.applyId,
      branch: issueId,
      local_changes: (await snapshot()).changes,
      includeColumnDrops: true,
    });
    assert.equal(inverse.changes[0].before.historyId, removed.applyId);
    assert.equal(inverse.changes[0].before.changeId, first.change.id);
    assert.deepEqual(inverse.changes[0].before.skipped, [2]);
    const second = await submit(inverse, { includeColumnDrops: true });
    assert.deepEqual(await columns(), ["id"]);
    const restored = await second.merge();
    assert.deepEqual(await values(), ["gold", null, null]);
    assert.deepEqual(
      (await invoke(a, "dataHistory.get", { rdb, id: restored.applyId }))
        .changes,
      [second.change],
    );
  });
});

test("a device reviews retained varchar narrowing and an independently recorded restore", async (t) => {
  await withRecordedCheckout(t, async (ctx) => {
    const { db, b, a, invoke, issueId, rdb } = ctx;
    const { scope, addr, snapshot, record, values, submit } =
      retainedColumnDevice(ctx);
    const flags = { includeRetainedTypeChanges: true };
    await db.$client.begin(async (c) => {
      await c`set local role ws_sql_writer`;
      await c`create table public.customers(id int primary key,segment varchar(8))`;
      await c`insert into public.customers values(1,'김서울AB'),(2,null),(3,'바꾸기전')`;
    });
    const before = await snapshot();
    const calc = await invoke(b, "table.alter", {
      ...addr,
      branch: issueId,
      local_changes: before.changes,
      column: "segment",
      alterColumn: { type: "varchar(3)" },
      retainValues: true,
      includeTargetId: true,
    });
    const comment = await invoke(b, "comment.set", {
      ...addr,
      branch: issueId,
      local_changes: before.changes,
      column: "segment",
      description: "Pending description",
    });
    await record(comment.changes);
    const concurrent = await snapshot();
    await assert.rejects(
      ctx.device().command("local.data.record", {
        ...scope,
        requestId: postId(),
        baseHash: before.hash,
        changes: calc.changes,
      }),
      { code: "conflict" },
    );
    // Recalculate against the pending description. P-283 preserves both
    // edits while the obsolete calculation above remains non-recordable.
    const narrowed = await invoke(b, "table.alter", {
      ...addr,
      branch: issueId,
      local_changes: concurrent.changes,
      column: "segment",
      alterColumn: { type: "varchar(3)" },
      retainValues: true,
      includeTargetId: true,
    });
    await record(narrowed.changes);
    const stacked = await snapshot();
    assert.deepEqual(stacked.changes.slice(0, -1), concurrent.changes);
    const tableEdits = stacked.changes.filter(
      (c) => c.tableName === "customers",
    );
    assert.equal(tableEdits.length, 2);
    assert.equal(tableEdits[0].after.description, "Pending description");
    assert.equal(tableEdits[1].targetId, tableEdits[0].targetId);
    assert.deepEqual(
      tableEdits[1].keptValues.rows.map((row) => row.values.segment),
      await values(),
    );
    await ctx.restart(b, ctx.connection.origin);
    assert.deepEqual(await snapshot(), stacked);
    await ctx.device().command("local.data.discard", {
      ...scope,
      requestId: postId(),
      baseHash: stacked.hash,
      changes: tableEdits.map(({ id, version }) => ({ id, version })),
    });
    assert.deepEqual(await snapshot(), before);
    const forged = structuredClone(calc.changes);
    forged[0].after.appliedVersions = forged[0].before.versions;
    await assert.rejects(record(forged));
    assert.deepEqual(await snapshot(), before);
    const first = await submit(calc, flags);
    assert.deepEqual(
      first.change.keptValues.rows.map((r) => r.values.segment),
      await values(),
    );
    assert.equal(Object.hasOwn(first.change.after, "appliedVersions"), false);
    const merged = await first.merge();
    const [history] = (
      await invoke(a, "dataHistory.get", { rdb, id: merged.applyId })
    ).changes;
    assert.equal(history.id, first.change.id);
    assert.equal(history.after.appliedVersions.length, 3);
    assert.deepEqual(await values(), ["김서울", null, "바꾸기"]);
    await db.$client`delete from public.customers where id=3`;
    await db.$client`insert into public.customers values(3,'새행')`;
    await invoke(a, "projects.issue.update", {
      threadId: issueId,
      status: "todo",
    });
    const inverse = await invoke(b, "dataHistory.revert", {
      id: merged.applyId,
      branch: issueId,
      local_changes: (await snapshot()).changes,
      ...flags,
    });
    const second = await submit(inverse, flags);
    assert.equal(second.change.before.historyId, merged.applyId);
    assert.equal(second.change.before.changeId, first.change.id);
    assert.deepEqual(second.change.before.skipped, [2]);
    assert.deepEqual(await values(), ["김서울", null, "새행"]);
    await second.merge();
    assert.deepEqual(await values(), ["김서울AB", null, "새행"]);
    await invoke(a, "projects.issue.update", {
      threadId: issueId,
      status: "todo",
    });
    const widen = await invoke(b, "table.alter", {
      ...addr,
      branch: issueId,
      local_changes: (await snapshot()).changes,
      column: "segment",
      alterColumn: { type: "varchar(12)" },
      includeTargetId: true,
    });
    assert.equal(Object.hasOwn(widen.changes[0], "keptValues"), false);
    const strippedNarrow = structuredClone(widen.changes);
    strippedNarrow[0].after.column.type = "character varying(2)";
    await assert.rejects(record(strippedNarrow));
    const widened = await submit(widen, { includeColumnTypeChanges: true });
    await widened.merge();
    assert.equal(
      (await invoke(a, "table.describe", addr)).columns.find(
        (c) => c.name === "segment",
      ).type,
      "character varying(12)",
    );
    assert.deepEqual(await values(), ["김서울AB", null, "새행"]);
  });
});

test("a recorded physical table drop survives restart and restores only through a reviewed pull", async (t) => {
  await withRecordedCheckout(t, async (ctx) => {
    const { db, a, b, rdb, issueId, invoke } = ctx;
    const { scope, addr, snapshot, record, values, submit } =
      retainedColumnDevice(ctx);
    const flags = { includeTableDrops: true };
    await db.$client.begin(async (c) => {
      await c`set local role ws_sql_writer`;
      await c`create table public.customers(id integer primary key, segment text)`;
      await c`grant select on public.customers to ws_sql_reader`;
      await c`insert into public.customers values (1,'원본'),(2,null)`;
    });
    // Removing an unpublished device-only table discards the proposal.
    const create = await invoke(b, "table.create", {
      ...addr,
      table: "pending_customers",
      branch: issueId,
      local_changes: (await snapshot()).changes,
      columns: [{ name: "id", type: "integer", primaryKey: true }],
    });
    await record(create.changes);
    const pending = await snapshot();
    const staged = pending.changes.find(
      (c) => c.tableName === "pending_customers",
    );
    await assert.rejects(
      invoke(b, "table.drop", {
        ...addr,
        table: "pending_customers",
        branch: issueId,
        local_changes: pending.changes,
      }),
      { code: "conflict" },
    );
    assert.deepEqual(await snapshot(), pending);
    await ctx.device().command("local.data.discard", {
      ...scope,
      requestId: postId(),
      baseHash: pending.hash,
      changes: [{ id: staged.id, version: staged.version }],
    });
    assert.deepEqual(await snapshot(), ctx.expectedIssue);
    const edit = await invoke(b, "row.insert", {
      ...addr,
      branch: issueId,
      local_changes: (await snapshot()).changes,
      values: { id: "3", segment: "local" },
    });
    await record(edit.changes);
    const previous = await snapshot();
    const row = previous.changes.find((c) => c.tableName === "customers");
    const drop = await invoke(b, "table.drop", {
      ...addr,
      branch: issueId,
      local_changes: previous.changes,
      includeTargetId: true,
    });
    assert.equal(drop.changes[0].targetId, row.targetId);
    const forged = structuredClone(drop.changes);
    forged[0].keptValues.rows[0].tableName = "unrelated";
    await assert.rejects(record(forged));
    assert.deepEqual(await snapshot(), previous);
    const first = await submit(drop, flags);
    assert.equal(first.change.targetId, row.targetId);
    assert.deepEqual(
      first.change.keptValues.rows.map((r) => r.values),
      [
        { id: "1", segment: "원본" },
        { id: "2", segment: null },
      ],
    );
    assert.deepEqual(await values(), ["원본", null]);
    const removed = await first.merge();
    const exists = async () =>
      (
        await db.$client`select to_regclass('public.customers')::text as name`
      )[0].name;
    assert.equal(await exists(), null);
    await invoke(a, "projects.issue.update", {
      threadId: issueId,
      status: "todo",
    });
    const inverse = await invoke(b, "dataHistory.revert", {
      id: removed.applyId,
      branch: issueId,
      local_changes: (await snapshot()).changes,
      ...flags,
    });
    const second = await submit(inverse, flags);
    assert.equal(second.change.before.historyId, removed.applyId);
    assert.equal(second.change.before.changeId, first.change.id);
    assert.equal(await exists(), null);
    await second.merge();
    assert.deepEqual(await values(), ["원본", null]);
  });
});

test("a device preserves index column order and the observed OID across restart and selected upload", async (t) => {
  await withRecordedCheckout(t, async (ctx) => {
    const { a, b, db, invoke, issueId, rdb } = ctx;
    const { addr, snapshot, record, submit, values } =
      retainedColumnDevice(ctx);
    await db.$client.begin(async (tx) => {
      await tx`set local role ws_sql_writer`;
      await tx`create table public.customers(id int primary key,segment text)`;
      await tx`grant select on public.customers to ws_sql_reader`;
      await tx`insert into public.customers values(1,'original')`;
    });
    const input = async () => ({
      ...addr,
      branch: issueId,
      local_changes: (await snapshot()).changes,
    });
    const insert = await invoke(b, "row.insert", {
      ...(await input()),
      values: { id: "2", segment: "recorded" },
    });
    await record(insert.changes);
    const pending = (await snapshot()).changes.find(
      (c) => c.tableName === addr.table,
    );
    const index = "by segment and id",
      columns = ["segment", "id"];
    const indexInput = async () => ({
      ...(await input()),
      index,
      includeTargetId: true,
    });
    const calc = await invoke(b, "index.create", {
      ...(await indexInput()),
      columns,
    });
    assert.equal(calc.changes[0].targetId, pending.targetId);
    const flags = { includeTableIndexes: true };
    const created = await submit(calc, flags, [pending]);
    assert.deepEqual(created.change.after.index, { name: index, columns });
    const physical = async () =>
      (
        await db.$client`select i.indexrelid::bigint::float8 as oid from pg_index i join pg_class x on x.oid=i.indexrelid where i.indrelid='public.customers'::regclass and x.relname=${index}`
      )[0]?.oid;
    assert.equal(await physical(), undefined);
    await created.merge();
    assert.deepEqual(await values(), ["original", "recorded"]);
    const oid = await physical();
    assert.ok(oid > 0);
    await invoke(a, "projects.issue.update", {
      threadId: issueId,
      status: "todo",
    });
    const calcDrop = await invoke(b, "index.drop", await indexInput());
    assert.deepEqual(calcDrop.changes[0].before.index, {
      name: index,
      columns,
      indexOid: oid,
    });
    const removed = await submit(calcDrop, flags);
    assert.equal(await physical(), oid);
    const applied = await removed.merge();
    assert.equal(await physical(), undefined);
    assert.deepEqual(await values(), ["original", "recorded"]);
    assert.deepEqual(
      (await invoke(a, "dataHistory.get", { rdb, id: applied.applyId }))
        .changes,
      [removed.change],
    );
  });
});

test("a device uploads the exact preceding schema when its same-named child table is selected", async (t) => {
  await withRecordedCheckout(
    t,
    async ({
      a,
      b,
      db,
      rdb,
      issueId,
      expectedIssue,
      view,
      device,
      restart,
      connection,
      invoke,
    }) => {
      const schema = "Regional Sales";
      const scope = {
        rdb,
        branch: issueId,
        expectedMemberId: b.id,
        expectedWorkspaceId: rdb,
      };
      const snapshot = () => view(issueId);
      const input = async () => ({
        rdb,
        branch: issueId,
        schema,
        local_changes: (await snapshot()).changes,
      });
      const record = async (changes) =>
        device().command("local.data.record", {
          ...scope,
          baseHash: (await snapshot()).hash,
          requestId: postId(),
          changes,
        });
      const proposal = await invoke(b, "schema.create", await input());
      await record(proposal.changes);
      const state = await snapshot();
      const parent = state.changes.find(
        (c) => c.targetKind === "schema" && c.name === schema,
      );
      assert.equal(parent.tableName, undefined);
      assert.equal(parent.version, 1);
      assert.equal(parent.recordedBy, b.id);
      const {
        changes: [table],
      } = await invoke(b, "table.create", {
        ...(await input()),
        table: schema,
        columns: [{ name: "id", type: "integer", primaryKey: true }],
      });
      const ref = table.after.createdSchema;
      assert.deepEqual(ref, {
        id: parent.id,
        version: parent.version,
        targetId: parent.targetId,
      });
      await assert.rejects(
        record([
          {
            ...table,
            after: {
              ...table.after,
              createdSchema: { ...ref, version: ref.version + 1 },
            },
          },
        ]),
        { code: "conflict" },
      );
      assert.deepEqual(await snapshot(), state);
      await record([table]);
      const saved = await snapshot();
      const child = saved.changes.find(
        (c) => c.targetKind === "table" && c.tableName === schema,
      );
      assert.notEqual(child.targetId, parent.targetId);
      assert.ok(parent.seq < child.seq);
      await restart(b, connection.origin);
      assert.deepEqual(await snapshot(), saved);
      const upload = {
        ...scope,
        baseHash: saved.hash,
        targetIds: [child.targetId],
        destination: "create_pull_request",
        draft: false,
        body: "Create regional schema and table",
      };
      const receipt = await device().command("local.data.upload", upload);
      assert.deepEqual(
        receipt.accepted,
        [parent, child].map(({ id, version }) => ({ id, version })),
      );
      assert.deepEqual(
        await device().command("local.data.upload", upload),
        receipt,
      );
      assert.deepEqual((await snapshot()).changes, expectedIssue.changes);
      const addr = { rdb, schema, pullRequestId: receipt.requestId };
      assert.deepEqual(
        (
          await invoke(a, "dataDiff.get", {
            ...addr,
            includeSchemaCreates: true,
          })
        ).changes,
        [parent],
      );
      assert.deepEqual(
        (
          await invoke(a, "dataDiff.get", {
            ...addr,
            table: schema,
            includeTableCreates: true,
          })
        ).changes,
        [child],
      );
      const exists = async () =>
        (
          await db.$client`select exists(select 1 from pg_namespace where nspname=${schema}) as present`
        )[0].present;
      assert.equal(await exists(), false);
      await invoke(a, "thread.create", {
        id: postId(),
        parentThreadId: addr.pullRequestId,
        body: "Reviewed both targets",
        review: { verdict: "approve", data_version: 1 },
      });
      await invoke(a, "pullRequest.merge", {
        pullRequestId: addr.pullRequestId,
        expectedDataVersion: 1,
      });
      assert.equal(await exists(), true);
      assert.deepEqual(
        (await invoke(a, "table.rows", { rdb, schema, table: schema })).rows,
        [],
      );
    },
  );
});

test("a device adds a child after its selected schema was uploaded alone", async (t) => {
  await withRecordedCheckout(
    t,
    async ({
      a,
      b,
      rdb,
      issueId,
      view,
      device,
      restart,
      connection,
      invoke,
    }) => {
      const schema = "Parent First",
        table = "people";
      const scope = {
        rdb,
        branch: issueId,
        expectedMemberId: b.id,
        expectedWorkspaceId: rdb,
      };
      const snapshot = () => view(issueId);
      const input = async () => ({
        rdb,
        branch: issueId,
        schema,
        local_changes: (await snapshot()).changes,
      });
      const record = async (response) =>
        device().command("local.data.record", {
          ...scope,
          baseHash: (await snapshot()).hash,
          requestId: postId(),
          changes: response.changes,
        });
      await record(await invoke(b, "schema.create", await input()));
      const ready = await snapshot(),
        parent = ready.changes.find((c) => c.targetKind === "schema");
      const first = await device().command("local.data.upload", {
        ...scope,
        baseHash: ready.hash,
        targetIds: [parent.targetId],
        destination: "create_pull_request",
        body: "Review schema first",
        draft: false,
      });
      assert.deepEqual(first.accepted, [{ id: parent.id, version: 1 }]);
      await restart(b, connection.origin);
      const result = await invoke(b, "table.create", {
        ...(await input()),
        table,
        columns: [{ name: "id", type: "integer", primaryKey: true }],
      });
      assert.deepEqual(result.changes[0].after.createdSchema, {
        id: parent.id,
        version: parent.version,
        targetId: parent.targetId,
      });
      await record(result);
      const next = await snapshot(),
        child = next.changes.find(
          (c) => c.tableName === table && c.schemaName === schema,
        );
      const second = await device().command("local.data.upload", {
        ...scope,
        baseHash: next.hash,
        targetIds: [child.targetId],
        destination: "add_to_pull_request",
        pullRequestId: first.requestId,
        expectedDataVersion: 1,
      });
      assert.equal(second.dataVersion, 2);
      assert.deepEqual(second.accepted, [{ id: child.id, version: 1 }]);
      const src = { rdb, pullRequestId: first.requestId, schema };
      assert.deepEqual(
        (
          await invoke(a, "dataDiff.get", {
            ...src,
            includeSchemaCreates: true,
          })
        ).changes,
        [parent],
      );
      assert.deepEqual(
        (
          await invoke(a, "dataDiff.get", {
            ...src,
            table,
            includeTableCreates: true,
          })
        ).changes,
        [{ ...child, seq: parent.seq + 1 }],
      );
    },
  );
});

async function mixedDeviceProject(t, ctx) {
  const { device, a, b, git, projectId } = ctx;
  const { startGithub } = await import("./project-flow/github.ts");
  const { createRepository, repositoryName } = await import(
    "./project-flow/repository.ts"
  );
  const { projects } = await import("../../packages/db/src/schema/projects.ts");
  const dir = await mkdtemp(join(tmpdir(), "device-mixed-"));
  const oldData = process.env.WORK_SYSTEM_DATA_DIR,
    oldRemote = process.env.WORK_SYSTEM_E2E_BARE_REPO;
  t.after(async () => {
    if (oldData === undefined) delete process.env.WORK_SYSTEM_DATA_DIR;
    else process.env.WORK_SYSTEM_DATA_DIR = oldData;
    if (oldRemote === undefined) delete process.env.WORK_SYSTEM_E2E_BARE_REPO;
    else process.env.WORK_SYSTEM_E2E_BARE_REPO = oldRemote;
    await rm(dir, { recursive: true, force: true });
  });
  process.env.WORK_SYSTEM_DATA_DIR = dir;
  const repo = await createRepository(dir),
    root = repo.worktree,
    remote = repo.bare,
    gh = await startGithub(repo);
  t.after(() => gh.close());
  const actualFetch = globalThis.fetch;
  t.mock.method(globalThis, "fetch", (input, init) => {
    const req = new Request(input, init),
      url = new URL(req.url);
    if (["github.com", "api.github.com"].includes(url.hostname))
      return actualFetch(new Request(gh.url + url.pathname + url.search, req));
    assert.ok(["127.0.0.1", "localhost"].includes(url.hostname));
    return actualFetch(req);
  });
  await ctx.db
    .update(projects)
    .set({
      repository: repositoryName,
      repositoryId: "703",
      repositoryInstalled: true,
    })
    .where(eq(projects.id, projectId));
  await ctx.invoke(a, "projects.github.configure", {
    ...gh.config,
    callback: new URL("/github/callback", ctx.transport.origin).href,
  });
  for (const [member, actor] of [
    [b, "author"],
    [a, "reviewer"],
  ]) {
    const url = new URL(
      (await ctx.invoke(member, "projects.github.authorize", {})).url,
    );
    await ctx.invoke(member, "projects.github.connect", {
      state: url.searchParams.get("state"),
      code: gh.code(actor, url.searchParams.get("code_challenge")),
    });
  }
  await git(root, "checkout", "-b", "flow-1");
  process.env.WORK_SYSTEM_E2E_BARE_REPO = remote;
  await git(root, "config", "core.sshCommand", JSON.stringify(repo.transport));
  await device().command("local.connectFolder", {
    projectId,
    repository: repositoryName,
    defaultBranch: "main",
    method: "existing",
    ...(await device().projects.grant(root)),
  });
  return repo;
}

for (const [editState, alreadyEditing] of [
  ["open edit", true],
  ["new edit", false],
]) {
  test(`a restarted device retries one mixed PR after a lost response with a subsequent edit (${editState})`, async (t) => {
    await withRecordedCheckout(t, async (ctx) => {
      const {
        device,
        view,
        b,
        a,
        projectId,
        issueId,
        rdb,
        git,
        restart,
        connection,
      } = ctx;
      const { writeFile } = await import("node:fs/promises");
      const repo = await mixedDeviceProject(t, ctx),
        root = repo.worktree;
      await writeFile(join(root, "include.md"), "include\n");
      await writeFile(join(root, "exclude.md"), "exclude\n");
      const attemptId = postId(),
        binding = { projectId, expectedMemberId: b.id, threadId: attemptId };
      const prepared = await device().command("local.preparePullCommit", {
        ...binding,
        branch: "flow-1",
        paths: ["include.md"],
        message: "Mixed review",
      });
      const before = await view(issueId),
        [row] = before.changes;
      // An editor can finish calculating just before a submit whose reply is lost.
      let openEdit;
      if (alreadyEditing) {
        const { kind, columns, oldValues } = row.rowKey;
        const selector = {
          rdb,
          branch: issueId,
          schema: row.schemaName,
          table: row.tableName,
          relationOid: row.relationOid,
          row_key: { kind, columns, oldValues },
          local_changes: before.changes,
        };
        const { conflicts, ...opened } = await ctx.invoke(
          b,
          "row.beginEdit",
          selector,
        );
        assert.deepEqual(conflicts ?? [], []);
        openEdit = (
          await ctx.invoke(b, "row.update", {
            ...selector,
            ...opened,
            values: { name: "Later" },
          })
        ).changes;
      }
      const input = {
        rdb,
        branch: issueId,
        expectedMemberId: b.id,
        expectedWorkspaceId: rdb,
        baseHash: before.hash,
        targetIds: [row.targetId],
        destination: "create_mixed_pull_request",
        projectId,
        attemptId,
        headSha: prepared.sha,
        body: "Review files and data",
        draft: false,
      };
      const upload = (args = input) =>
        device().command("local.data.upload", args);
      await assert.rejects(upload(), { code: "changes_changed" });
      const pushed = await device().command("local.pushPullCommit", binding);
      assert.equal(pushed.sha, prepared.sha);
      assert.deepEqual(
        await repo.changedPaths(await repo.ref("main"), pushed.sha),
        ["include.md"],
      );
      await assert.rejects(upload({ ...input, headSha: "0".repeat(40) }), {
        code: "changes_changed",
      });
      let firstBody,
        calls = 0;
      function acceptMixed(runtime, loseReply) {
        const post = runtime.sync.post.bind(runtime.sync);
        runtime.sync.post = async (name, body, ...rest) => {
          if (name !== "projects.pull.createMixed")
            return post(name, body, ...rest);
          calls++;
          if (!firstBody) firstBody = structuredClone(body);
          assert.deepEqual(body, firstBody);
          assert.equal(body.id, attemptId);
          assert.equal(body.headSha, pushed.sha);
          assert.deepEqual(body.dataChanges, before.changes);
          assert.ok(body.recordingProofs[row.id]);
          const value = await post(name, body, ...rest);
          if (loseReply)
            throw Object.assign(new Error("Reply lost"), {
              code: "unavailable",
            });
          return value;
        };
      }
      acceptMixed(device(), true);
      await assert.rejects(upload(), { code: "unavailable" });
      const published = await ctx.invoke(a, "projects.pull.get", {
        pullId: attemptId,
      });
      assert.equal(published.headSha, pushed.sha);
      assert.equal(published.dataVersion, 1);
      await restart(a, connection.origin);
      await assert.rejects(upload(), { code: "wrong_account" });
      await restart(b, connection.origin);
      if (alreadyEditing) {
        await device().command("local.data.record", {
          rdb,
          branch: issueId,
          expectedMemberId: b.id,
          expectedWorkspaceId: rdb,
          baseHash: before.hash,
          requestId: postId(),
          changes: openEdit,
        });
      } else {
        await recordAgentTurns(
          { ...ctx, a: b, branch: issueId },
          "reader-issue",
          "1",
          ["Later"],
          2,
        );
      }
      const later = await view(issueId);
      assert.equal(later.changes.at(-1).after.name.text, "Later");
      acceptMixed(device(), false);
      await assert.rejects(upload({ ...input, baseHash: later.hash }), {
        code: "conflict",
      });
      const receipt = await upload();
      assert.equal(receipt.pullId, attemptId);
      assert.equal(receipt.headSha, pushed.sha);
      assert.deepEqual(receipt.dataUpload.accepted, [
        { id: row.id, version: row.version },
      ]);
      assert.equal(
        (await view(issueId)).changes.at(-1).after.name.text,
        "Later",
      );
      assert.deepEqual(await upload(), receipt);
      assert.equal(calls, 2);
      if (!alreadyEditing) {
        await ctx.invoke(a, "projects.review.submit", {
          pullId: attemptId,
          id: postId(),
          verdict: "approve",
          body: "Checked both changes",
          headSha: pushed.sha,
          expectedDataVersion: 1,
        });
        const approval = async () =>
          (
            await ctx.invoke(a, "pullRequest.getDataChanges", {
              pullRequestId: attemptId,
              includeReviewState: true,
            })
          ).reviewState.approval;
        assert.equal(await approval(), "current");
        const suffix = await view(issueId);
        const next = await device().command("local.data.upload", {
          rdb,
          branch: issueId,
          expectedWorkspaceId: rdb,
          expectedMemberId: b.id,
          baseHash: suffix.hash,
          targetIds: [row.targetId],
          destination: "add_to_pull_request",
          pullRequestId: attemptId,
          expectedDataVersion: 1,
        });
        assert.equal(next.dataVersion, 2);
        assert.deepEqual(
          next.accepted,
          suffix.changes.map(({ id, version }) => ({ id, version })),
        );
        assert.deepEqual((await view(issueId)).changes, []);
        const pr = await ctx.invoke(a, "projects.pull.get", {
          pullId: attemptId,
        });
        assert.equal(pr.headSha, pushed.sha);
        assert.equal(pr.dataVersion, 2);
        assert.equal(await approval(), "stale");
      }
      assert.deepEqual(
        (await view("original")).changes,
        ctx.expectedOriginal.changes,
      );
      assert.equal(
        (await git(root, "status", "--porcelain", "--", "exclude.md")).trim(),
        "?? exclude.md",
      );
    });
  });
}

for (const includeData of [false, true]) {
  test(`a device attaches the first selected file to its existing data PR thread (data selected: ${includeData})`, async (t) => {
    await withRecordedCheckout(t, async (ctx) => {
      const { a, b, device, view, rdb, issueId, projectId, invoke, git } = ctx;
      const scope = {
        rdb,
        branch: issueId,
        expectedMemberId: b.id,
        expectedWorkspaceId: rdb,
      };
      const before = await view(issueId);
      const data = await device().command("local.data.upload", {
        ...scope,
        baseHash: before.hash,
        targetIds: [before.changes[0].targetId],
        destination: "create_pull_request",
        body: "Original data PR",
        draft: false,
      });
      const pullId = data.requestId;
      const reviewId = postId();
      await invoke(a, "thread.create", {
        id: reviewId,
        parentThreadId: pullId,
        body: "Check the data",
        review: { verdict: "approve", data_version: data.dataVersion },
      });
      const reviewState = async () =>
        (
          await invoke(a, "pullRequest.getDataChanges", {
            pullRequestId: pullId,
            includeReviewState: true,
          })
        ).reviewState;
      assert.equal((await reviewState()).approval, "current");
      await invoke(b, "pullRequest.requestDataReview", {
        pullRequestId: pullId,
        memberId: a.id,
        requestId: postId(),
        remove: false,
      });
      await recordAgentTurns(
        { ...ctx, a: b, branch: issueId },
        "reader-issue",
        "1",
        [includeData ? "Selected data" : "Not selected"],
      );
      const staged = await view(issueId);
      const repo = await mixedDeviceProject(t, ctx),
        root = repo.worktree;
      const { writeFile } = await import("node:fs/promises");
      await writeFile(join(root, "chosen.md"), "Chosen file\n");
      await writeFile(join(root, "later.md"), "Excluded file\n");
      const attemptId = postId(),
        binding = { projectId, expectedMemberId: b.id, threadId: attemptId };
      await device().command("local.preparePullCommit", {
        ...binding,
        branch: "flow-1",
        paths: ["chosen.md"],
        message: "First file",
      });
      const { sha } = await device().command("local.pushPullCommit", binding);
      assert.deepEqual(await repo.changedPaths(await repo.ref("main"), sha), [
        "chosen.md",
      ]);
      assert.equal(
        (await git(root, "status", "--porcelain", "--", "later.md")).trim(),
        "?? later.md",
      );
      const input = {
        pullId,
        issueId,
        requestId: attemptId,
        headSha: sha,
        expectedDataVersion: data.dataVersion,
      };
      const [row] = staged.changes;
      const submission = {
        ...scope,
        baseHash: staged.hash,
        targetIds: [row.targetId],
        destination: "attach_files_to_pull_request",
        projectId,
        pullRequestId: pullId,
        attemptId,
        headSha: sha,
        expectedDataVersion: data.dataVersion,
      };
      const attach = () =>
        includeData
          ? device().command("local.data.upload", submission)
          : invoke(b, "projects.pull.attachFiles", input);
      const fetchHttp = globalThis.fetch;
      let firstRequest,
        partialAck = false,
        loseOnce = true,
        commits = 0;
      t.mock.method(globalThis, "fetch", async (resource, init) => {
        const response = await fetchHttp(resource, init);
        const url = new URL(
          resource instanceof Request ? resource.url : resource,
        );
        assert.notEqual(
          url.pathname,
          "/api/commands/pullRequest.addDataChanges",
        );
        if (
          url.pathname !== "/api/commands/projects.pull.attachFiles" ||
          !response.ok
        )
          return response;
        const submitted = JSON.parse(init.body);
        if (!firstRequest) firstRequest = structuredClone(submitted);
        assert.deepEqual(submitted, firstRequest);
        if (includeData) {
          assert.deepEqual(submitted.dataChanges, [row]);
          assert.ok(submitted.recordingProofs[row.id]);
        } else {
          assert.equal(submitted.dataChanges, undefined);
        }
        commits++;
        if (partialAck) {
          const reply = await response.json();
          reply.dataUpload.accepted = [];
          partialAck = false;
          return Response.json(reply);
        }
        if (!loseOnce) return response;
        loseOnce = false;
        await response.arrayBuffer();
        return Response.json(
          {
            error: {
              code: "unavailable",
              message: "Response lost after commit",
            },
          },
          { status: 503 },
        );
      });
      await assert.rejects(attach(), { code: "unavailable", status: 503 });
      assert.equal(commits, 1);
      const otherRead = await invoke(a, "projects.pull.get", { pullId });
      assert.equal(otherRead.threadId, pullId);
      assert.equal(otherRead.headSha, sha);
      const version = includeData ? 2 : 1;
      assert.equal(otherRead.dataVersion, version);
      assert.deepEqual(otherRead.requestedMemberIds, [a.id]);
      await ctx.restart(b, ctx.connection.origin);
      assert.deepEqual(
        await device().command("local.pushPullCommit", binding),
        {
          branch: "flow-1",
          sha,
        },
      );
      if (includeData) {
        await recordAgentTurns(
          { ...ctx, a: b, branch: issueId },
          "reader-issue",
          "1",
          ["Later edit"],
          2,
        );
        const changed = await view(issueId);
        partialAck = true;
        await assert.rejects(attach(), { code: "conflict" });
        assert.deepEqual(await view(issueId), changed);
        await assert.rejects(
          device().command("local.data.upload", {
            ...submission,
            baseHash: changed.hash,
          }),
          { code: "conflict" },
        );
      }
      const replayed = await attach();
      assert.equal(replayed.pullId, pullId);
      assert.equal(replayed.headSha, sha);
      assert.equal(replayed.dataVersion, version);
      assert.equal(replayed.number, otherRead.number);
      assert.equal(commits, includeData ? 3 : 2);
      if (includeData) {
        assert.deepEqual(replayed.dataUpload, {
          requestId: attemptId,
          dataVersion: version,
          accepted: [{ id: row.id, version: row.version }],
        });
        const { changes } = await view(issueId);
        assert.equal(changes.length, 1);
        assert.equal(changes[0].after.name.text, "Later edit");
        await ctx.restart(b, ctx.connection.origin);
        assert.deepEqual(await attach(), replayed);
        assert.equal(commits, 3);
      } else {
        assert.equal(replayed.dataUpload, undefined);
        assert.deepEqual(await view(issueId), staged);
      }
      const { thread } = await invoke(a, "thread.get", { threadId: pullId });
      assert.equal(thread.body, "Original data PR");
      assert.equal(
        (await invoke(a, "thread.get", { threadId: reviewId })).thread.body,
        "Check the data",
      );
      assert.notEqual((await reviewState()).approval, "current");
      await assert.rejects(
        invoke(b, "projects.pull.attachFiles", {
          ...input,
          headSha: "0".repeat(40),
        }),
      );
      assert.equal(
        (await invoke(a, "projects.pull.get", { pullId })).number,
        otherRead.number,
      );
    });
  });
}

test("08 9.3 the project Agent adds a column and fills it on the current device Issue", async (t) => {
  await withRecordedCheckout(
    t,
    async ({
      a,
      b,
      rdb,
      issueId,
      projectId,
      channelId,
      device,
      start,
      invoke,
      view,
      restart,
      connection,
      transport,
      expectedOriginal,
      expectedIssue,
      db,
    }) => {
      await db.$client.begin(async (tx) => {
        await tx`set local role ws_sql_writer`;
        await tx`create table public.customers (id bigint primary key, name text not null)`;
        await tx`insert into public.customers values (1,'First'),(2,'Second')`;
      });
      const [{ relationOid }] =
        await db.$client`select 'public.customers'::regclass::oid::int as "relationOid"`;
      await db.transaction((tx) =>
        prepareOriginalRowTracking(
          tx,
          { workspaceId: rdb, rdbId: rdb, memberId: a.id },
          { schema: "public", table: "customers", relationOid },
        ),
      );
      const human = await invoke(b, "row.insert", {
        rdb,
        branch: issueId,
        schema: "public",
        table: "people",
        local_changes: expectedIssue.changes,
        values: { id: "77", name: "Member edit" },
      });
      await device().command("local.data.record", {
        rdb,
        branch: issueId,
        expectedWorkspaceId: rdb,
        expectedMemberId: b.id,
        requestId: postId(),
        baseHash: expectedIssue.hash,
        changes: human.changes,
      });
      const agentName = "QA Data reviewer";
      const { token } = await invoke(b, "auth.delegate", {
        agentId: device().agents.connection("codex"),
      });
      const agent = await start(
        device(),
        channelId,
        projectId,
        "project",
        token,
        agentName,
      );
      const call = async (name, input) => {
        const response = await agent.rpc("tools/call", {
          name,
          arguments: { rdb, ...input },
        });
        assert.ok(!response.isError, response.content[0].text);
        return JSON.parse(response.content[0].text);
      };
      const tools = (await agent.rpc("tools/list", {})).tools;
      assert.equal(tools.filter((t) => t.name === "table_alter").length, 1);
      assert.equal(tools.filter((t) => t.name === "data_execute").length, 1);
      await call("table_alter", {
        schema: "public",
        table: "customers",
        addColumn: { name: "segment", type: "text" },
      });
      await call("data_execute", {
        sql: "update public.customers set segment='active'",
      });
      const result = await view(issueId);
      const addition = result.changes.find(
        (c) => c.after?.column?.name === "segment",
      );
      const rows = result.changes.filter(
        (c) => c.op === "update" && c.after.segment?.text === "active",
      );
      assert.ok(addition);
      assert.equal(rows.length, 2);
      assert.deepEqual(
        result.recordedRowNames,
        Object.fromEntries(
          [addition, ...rows].map((change) => [change.id, agentName]),
        ),
      );
      assert.ok(
        result.changes.some(
          (c) =>
            c.recordedAgent === null && c.after?.name?.text === "Member edit",
        ),
      );
      const groups = rowDiffs(rows, "Workspace");
      assert.equal(groups.length, 1);
      assert.equal(groups[0].target.id, addition.targetId);
      assert.equal(groups[0].target.counts.modified, 2);
      assert.deepEqual(
        groups[0].rows
          .map((row) => [
            row.values.id,
            row.previousValues.segment,
            row.values.segment,
          ])
          .sort(),
        [
          ["1", null, "active"],
          ["2", null, "active"],
        ],
      );
      for (const row of rows) {
        assert.equal(addition.targetId, row.targetId);
        assert.equal(addition.recordedBy, b.id);
        assert.equal(
          addition.recordedAgent,
          device().agents.connection("codex"),
        );
        assert.equal(row.recordedAgent, addition.recordedAgent);
      }
      assert.deepEqual(await view("original"), expectedOriginal);
      const draft = {
        rdb,
        branch: issueId,
        schema: "public",
        table: "customers",
        addColumn: { name: "segment", type: "text" },
        local_changes: expectedIssue.changes,
      };
      const ordinary = await invoke(b, "table.alter", draft);
      assert.equal(ordinary.calculationProof, undefined);
      const run = device().agents.store.runs(agent.threadId)[0];
      const access = device().agents.actionAccess;
      const signal = AbortSignal.timeout(10000);
      const runToken = await access.delegate(
        run,
        device().agents.store.thread(agent.threadId),
        signal,
      );
      const attest = (change, calculationProof) =>
        access.call(
          runToken,
          "data.attestRecordedChange",
          { change, branch: issueId, calculationProof },
          signal,
        );
      const preview = await invoke(b, "table.alter", {
        ...draft,
        recordingRunId: run.id,
      });
      const { branch: _branch, ...definition } = preview.changes[0];
      const proposed = { ...addition, ...definition };
      await attest(proposed, preview.calculationProof);
      await assert.rejects(
        attest(
          {
            ...proposed,
            after: {
              ...proposed.after,
              column: { ...proposed.after.column, name: "another" },
            },
          },
          preview.calculationProof,
        ),
        { code: "forbidden" },
      );
      await assert.rejects(attest(proposed, undefined), { code: "forbidden" });
      const readLog = () =>
        device().command("local.data.getRunRowLog", {
          expectedWorkspaceId: rdb,
          expectedMemberId: b.id,
          threadId: agent.threadId,
          runId: run.id,
          answerId: run.answerId,
        });
      const { entries } = await readLog();
      assert.deepEqual(
        entries.map((e) => [e.branch, e.issueKey, e.schema, e.table, e.count]),
        [[issueId, "FLOW-001", "public", "customers", 2]],
      );
      const { checkRecordedIssueDiff } = await import(
        "../../apps/web/test/agent-issue-diff.fixture.mjs"
      );
      await checkRecordedIssueDiff(
        entries[0],
        readLog,
        () => view(issueId),
        agentName,
      );
      if (process.env.WORK_SYSTEM_ISSUE_COLUMN_BROWSER_OUTPUT) {
        const { checkIssueDiffInChromium } = await import(
          "./agent-issue-column-browser.fixture.mjs"
        );
        await checkIssueDiffInChromium({
          transport,
          origin: connection.origin,
          runtime: device(),
          member: b,
          threadId: agent.threadId,
          runId: run.id,
          agentName,
          output: process.env.WORK_SYSTEM_ISSUE_COLUMN_BROWSER_OUTPUT,
        });
      }
      assert.equal(
        (
          await invoke(a, "table.describe", {
            rdb,
            schema: "public",
            table: "customers",
          })
        ).columns.some((c) => c.name === "segment"),
        false,
      );
      await invoke(b, "rdb.leave", { rdbId: rdb });
      const denied = await agent.rpc("tools/call", {
        name: "table_alter",
        arguments: {
          rdb,
          branch: issueId,
          schema: "public",
          table: "customers",
          addColumn: { name: "denied", type: "text" },
        },
      });
      assert.ok(denied.isError);
      assert.deepEqual(await view(issueId), result);
      assert.deepEqual((await readLog()).entries, []);
      await invoke(b, "rdb.join", { rdbId: rdb });
      agent.finish();
      await restart(a, connection.origin);
      const other = await view(issueId, a);
      assert.equal(other.changes.length, 0);
      assert.equal(other.recordedRowNames, undefined);
      await restart(b, connection.origin);
      assert.deepEqual(await view(issueId), result);
    },
  );
});

test("08 9.4 the device presents its signed original edit for confirmation and applies the approved version once", {
  timeout: 120000,
}, async (t) => {
  await withRecordedCheckout(
    t,
    async ({
      a,
      b,
      rdb,
      projectId,
      channelId,
      device,
      start,
      invoke,
      view,
      histories,
      rows,
      transport,
      connection,
    }) => {
      const before = await rows();
      const history = await histories();
      const token = (
        await invoke(b, "auth.delegate", {
          agentId: device().agents.connection("codex"),
        })
      ).token;
      const agent = await start(
        device(),
        channelId,
        projectId,
        "project",
        token,
        "QA Data reviewer",
      );
      const tools = (await agent.rpc("tools/list")).tools;
      const applyTool = tools.find((tool) => tool.name === "data_apply");
      assert.ok(applyTool);
      assert.equal(applyTool.inputSchema.properties.recordingProofs, undefined);
      const call = async (name, args, rpcId) => {
        const result = await agent.rpc(
          "tools/call",
          { name, arguments: args },
          rpcId,
        );
        return JSON.parse(result.content[0].text);
      };
      const edited = await call("data_execute", {
        rdb,
        branch: "original",
        sql: "update public.people set name='Corrected name' where id=1",
      });
      assert.ok(!edited.error, JSON.stringify(edited.error));
      const { changes } = await view("original");
      const change = changes.find(
        (c) => c.after?.name?.text === "Corrected name",
      );
      assert.ok(change?.recordedAgent);
      const input = { requestId: postId(), rdb, dataChanges: [change] };
      const altered = await call("data_apply", {
        ...input,
        dataChanges: [{ ...change, version: change.version + 1 }],
      });
      assert.equal(altered.error?.code, "conflict");
      const first = await call("data_apply", input);
      assert.equal(
        first.error?.code,
        "confirmation_required",
        JSON.stringify(first.error),
      );
      assert.equal(typeof first.error.confirm_token, "string");
      assert.equal(first.error.effect.tables[0].update, 1);
      assert.equal(JSON.stringify(first).includes("recordingProofs"), false);
      assert.deepEqual((await view("original")).pendingApplies, []);
      assert.equal(
        (
          await call("data_apply", {
            ...input,
            confirm_token: first.error.confirm_token,
            reason: "",
          })
        ).error.code,
        "invalid_input",
      );
      assert.deepEqual(await rows(), before);
      const confirmed = {
        ...input,
        confirm_token: first.error.confirm_token,
        reason: "Apply the requested correction to the customer name.",
      };
      const confirmedRpcId = 900;
      const accepted = call("data_apply", confirmed, confirmedRpcId);
      const run = device().agents.store.runs(agent.threadId)[0];
      const until = Date.now() + 6000;
      let card;
      while (!card && Date.now() < until) {
        const read = await device().command("local.agent.read", {
          threadId: agent.threadId,
        });
        card = read.requests.find(
          (request) => request.method === "workSystem/action/requestApproval",
        );
        if (!card) await new Promise((resolve) => setTimeout(resolve, 20));
      }
      assert.ok(card, "No approval card");
      assert.equal(card.params.effect.title, "Apply changes to Workspace?");
      assert.equal(
        card.params.effect.tables[0].sample[0].after.name.text,
        "Corrected name",
      );
      assert.equal(
        card.params.effect.tables[0].sample[0].before.name.text,
        "Existing",
      );
      assert.deepEqual(await rows(), before);
      const decision = {
        threadId: agent.threadId,
        runId: run.id,
        requestId: card.requestId,
        responseId: randomUUID(),
        result: { decision: "allow" },
        expectedMemberId: b.id,
      };
      transport.loseNextPostReply();
      const driver = process.env.WORK_SYSTEM_QA_DATA_APPLY_DRIVER;
      if (driver) {
        const { approveDataApply } = await import(driver);
        await approveDataApply({
          t,
          transport,
          origin: connection.origin,
          runtime: device(),
          member: b,
          otherMember: a,
          rdb,
          threadId: agent.threadId,
          run,
          card,
          before,
          rows,
          histories,
        });
      } else await device().command("local.agent.respond", decision);
      const lost = await accepted;
      assert.equal(lost.error?.code, "unavailable", JSON.stringify(lost));
      assert.equal((await histories()).length, history.length + 1);
      assert.ok(
        (await view("original")).changes.some((c) => c.id === change.id),
      );
      const result = await call("data_apply", confirmed, confirmedRpcId);
      assert.equal(result.state, "applied", JSON.stringify(result.error));
      assert.equal(result.history.actor.id, b.id);
      assert.equal(
        result.history.changes[0].recordedAgent,
        change.recordedAgent,
      );
      assert.deepEqual(result.accepted, [
        { id: change.id, version: change.version },
      ]);
      assert.equal((await histories()).length, history.length + 1);
      assert.equal(
        (await view("original")).changes.some((c) => c.id === change.id),
        false,
      );
      assert.deepEqual(await rows(), [["Corrected name"]]);
      assert.deepEqual(
        await call("data_apply", confirmed, confirmedRpcId),
        result,
      );
      assert.equal((await histories()).length, history.length + 1);
      agent.finish();
    },
  );
});

test("08 DA-03 an Agent applies selected structure after confirming Table and Schema names", {
  timeout: 120000,
}, async (t) => {
  await withRecordedCheckout(
    t,
    async ({
      a,
      b,
      db,
      rdb,
      projectId,
      channelId,
      device,
      start,
      invoke,
      view,
      histories,
      rows,
      transport,
      connection,
      apply,
    }) => {
      const scope = {
        rdb,
        branch: "original",
        expectedWorkspaceId: rdb,
        expectedMemberId: b.id,
      };
      const record = async (command, input) => {
        const { hash, changes: local_changes } = await view("original");
        const { changes } = await invoke(b, command, {
          ...scopeInput,
          ...input,
          local_changes,
        });
        await device().command("local.data.record", {
          ...scope,
          requestId: postId(),
          baseHash: hash,
          changes,
        });
      };
      const scopeInput = { rdb, branch: "original" };
      const columns = [{ name: "id", type: "bigint", primaryKey: true }];
      await record("schema.create", { schema: "archive" });
      await record("table.create", {
        schema: "archive",
        table: "old_accounts",
        columns,
      });
      await record("table.create", {
        schema: "public",
        table: "refunds",
        columns,
      });
      await record("table.create", {
        schema: "public",
        table: "customer_codes",
        columns,
      });
      const isPreparation = (c) =>
        c.schemaName === "archive" ||
        ["refunds", "customer_codes"].includes(c.tableName);
      const preparation = await view("original");
      assert.equal(
        (
          await apply({
            requestId: postId(),
            baseHash: preparation.hash,
            targetIds: preparation.changes
              .filter(isPreparation)
              .map((c) => c.targetId),
          })
        ).state,
        "applied",
      );
      await db.$client.unsafe(
        "insert into public.customer_codes (id) select generate_series(1, 6)",
      );
      const generatedRows = async () =>
        (
          await invoke(a, "data.query", {
            rdb,
            query_id: postId(),
            sql: "select id, generated_id from public.customer_codes order by id",
          })
        ).rows;
      const hasSchema = async () =>
        (await invoke(a, "schema.list", { rdb })).schemas.some(
          (s) => s.name === "archive",
        );
      const publicTables = async () =>
        (await invoke(a, "table.list", { rdb, schema: "public" })).tables.map(
          (c) => c.name,
        );
      assert.equal(await hasSchema(), true);
      assert.ok((await publicTables()).includes("refunds"));

      const { token } = await invoke(b, "auth.delegate", {
        agentId: device().agents.connection("codex"),
      });
      const agent = await start(
        device(),
        channelId,
        projectId,
        "project",
        token,
        "QA Data reviewer",
      );
      const { tools } = await agent.rpc("tools/list");
      const applyTool = tools.find((tool) => tool.name === "data_apply");
      assert.ok(applyTool);
      assert.equal(applyTool.inputSchema.properties.recordingProofs, undefined);
      const call = async (name, args) => {
        const result = await agent.rpc("tools/call", { name, arguments: args });
        return JSON.parse(result.content[0].text);
      };
      for (const answer of [
        await call("data_execute", {
          ...scopeInput,
          sql: "update public.people set name='Corrected name' where id=1",
        }),
        await call("table_create", {
          ...scopeInput,
          schema: "public",
          table: "accounts",
          columns,
        }),
        await call("table_alter", {
          ...scopeInput,
          schema: "public",
          table: "customer_codes",
          addColumn: {
            name: "generated_id",
            type: "integer",
            nullable: false,
            defaultValue: "generated by default as identity",
          },
        }),
      ])
        assert.ok(!answer.error, JSON.stringify(answer));
      await record("schema.drop", { schema: "archive" });
      await record("table.drop", { schema: "public", table: "refunds" });
      const { changes } = await view("original");
      const selected = changes.filter(
        (c) =>
          isPreparation(c) ||
          c.tableName === "accounts" ||
          c.after?.name?.text === "Corrected name",
      );
      assert.equal(selected.length, 6);
      assert.equal(selected.filter((c) => c.recordedAgent).length, 3);
      const generated = selected.find((c) => c.tableName === "customer_codes");
      const generatedValues = generated.after.backfill.rows;
      assert.equal(generatedValues.length, 6);
      const selection = { rdb, dataChanges: selected };
      const run = device().agents.store.runs(agent.threadId)[0];
      const stage = async () => {
        const input = { ...selection, requestId: postId() };
        const first = await call("data_apply", input);
        assert.equal(
          first.error?.code,
          "confirmation_required",
          JSON.stringify(first),
        );
        const existing = new Set(
          (
            await device().command("local.agent.read", {
              threadId: agent.threadId,
            })
          ).requests.map((request) => request.requestId),
        );
        const result = call("data_apply", {
          ...input,
          confirm_token: first.error.confirm_token,
          reason:
            "Apply the new accounts table and the correction, and remove the obsolete data.",
        });
        let card;
        const until = Date.now() + 6000;
        while (!card && Date.now() < until) {
          card = (
            await device().command("local.agent.read", {
              threadId: agent.threadId,
            })
          ).requests.find(
            (request) =>
              request.method === "workSystem/action/requestApproval" &&
              !existing.has(request.requestId),
          );
          if (!card) await new Promise((resolve) => setTimeout(resolve, 20));
        }
        assert.ok(card, "No approval card");
        assert.deepEqual(card.params.effect.structureChanges, [
          "Create table public.accounts",
          "Add column generated_id to public.customer_codes",
        ]);
        assert.equal(
          card.params.effect.structure.find((c) => c.kind === "addColumn").after
            .backfill,
          undefined,
        );
        assert.deepEqual(card.params.effect.backfills, [
          {
            id: generated.id,
            schema: "public",
            table: "customer_codes",
            column: "generated_id",
            count: 6,
            sample: generatedValues.slice(0, 5).map(({ rowKey, value }) => ({
              key: { id: rowKey.oldValues[0] },
              value,
            })),
          },
        ]);
        assert.deepEqual(card.params.effect.irreversible, [
          "Delete schema archive and its table",
          "Delete table public.refunds",
        ]);
        assert.deepEqual(
          card.params.effect.deletions.map((entry) => entry.name),
          ["archive", "refunds"],
        );
        assert.deepEqual(card.choices, ["call", "deny"]);
        return { result, card };
      };
      const respond = (card, result) =>
        device().command("local.agent.respond", {
          threadId: agent.threadId,
          runId: run.id,
          requestId: card.requestId,
          responseId: randomUUID(),
          expectedMemberId: b.id,
          result,
        });
      const before = await rows();
      const historyBefore = (await histories()).length;
      const denied = await stage();
      await respond(denied.card, { decision: "deny" });
      assert.equal((await denied.result).error?.code, "approval_denied");
      assert.equal(await hasSchema(), true);
      assert.ok((await publicTables()).includes("refunds"));
      assert.deepEqual(await rows(), before);
      assert.equal((await histories()).length, historyBefore);
      const setReview = (require_review) =>
        invoke(a, "rdb.update", { rdbId: rdb, require_review });
      await setReview(true);
      assert.equal(
        (await call("data_apply", { ...selection, requestId: postId() })).error
          ?.code,
        "review_required",
      );
      await setReview(false);

      const { card, result } = await stage();
      await assert.rejects(
        respond(card, {
          decision: "allow",
          scope: "call",
          deletionNames: ["archive", "Refunds"],
        }),
        { code: "invalid_input" },
      );
      assert.equal(await hasSchema(), true);
      const driver = process.env.WORK_SYSTEM_QA_DATA_APPLY_DRIVER;
      if (driver) {
        const { approveDataApply } = await import(driver);
        await approveDataApply({
          transport,
          origin: connection.origin,
          runtime: device(),
          member: b,
          otherMember: a,
          rdb,
          threadId: agent.threadId,
          run,
          card,
          before,
          rows,
          histories,
          structure: card.params.effect,
          applyResult: result,
        });
      } else {
        await respond(card, {
          decision: "allow",
          scope: "call",
          deletionNames: ["archive", "refunds"],
        });
      }
      const applied = await result;
      assert.equal(applied.state, "applied", JSON.stringify(applied));
      assert.equal(await hasSchema(), false);
      const tables = await publicTables();
      assert.ok(!tables.includes("refunds"));
      assert.ok(tables.includes("accounts"));
      assert.deepEqual(await rows(), [["Corrected name"]]);
      const expectedGeneratedRows = generatedValues
        .map(({ rowKey, value }) => [rowKey.oldValues[0].text, value.text])
        .sort(([left], [right]) => Number(left) - Number(right));
      assert.deepEqual(await generatedRows(), expectedGeneratedRows);
      assert.equal((await histories()).length, historyBefore + 1);
      const history = await invoke(a, "dataHistory.get", {
        rdb,
        id: applied.history.id,
      });
      assert.equal(history.actor.id, b.id);
      assert.deepEqual(
        history.changes.map((c) => [
          c.id,
          c.version,
          c.recordedBy,
          c.recordedAgent,
        ]),
        selected.map((c) => [c.id, c.version, b.id, c.recordedAgent]),
      );
      assert.ok(
        (await view("original")).changes.every(
          (c) => !selected.some((s) => s.id === c.id),
        ),
      );
      agent.finish();
    },
  );
});

test("08 DA-04 a device Agent records an Entity edit on the current Issue for the selected PR", {
  timeout: 90000,
}, async (t) => {
  await withRecordedCheckout(
    t,
    async ({
      a,
      b,
      rdb,
      issueId,
      projectId,
      channelId,
      device,
      start,
      invoke,
      view,
      restart,
      connection,
      expectedOriginal,
      expectedIssue,
      db,
    }) => {
      await db.$client.begin(async (tx) => {
        await tx`set local role ws_sql_writer`;
        await tx`create table public.customers (id bigint primary key, name text not null)`;
        await tx`create table public.orders (id bigint primary key, buyer bigint not null)`;
      });
      const { token } = await invoke(b, "auth.delegate", {
        agentId: device().agents.connection("codex"),
      });
      const agent = await start(
        device(),
        channelId,
        projectId,
        "project",
        token,
      );
      const catalog = (await agent.rpc("tools/list", {})).tools;
      for (const name of ["entity_save", "entity_link", "entity_unlink"]) {
        const listed = catalog.filter((tool) => tool.name === name);
        assert.equal(listed.length, 1, name + " must be offered once");
        assert.equal(listed[0].inputSchema.properties.local_changes, undefined);
        assert.equal(
          listed[0].inputSchema.properties.recordingRunId,
          undefined,
        );
      }
      const call = async (name, input) => {
        const reply = await agent.rpc("tools/call", {
          name,
          arguments: { rdb, branch: issueId, ...input },
        });
        assert.ok(!reply.isError, reply.content[0].text);
        return JSON.parse(reply.content[0].text);
      };
      const definition = {
        display_name: "Customer",
        description: "",
        synonyms: [],
        key_schema: "public",
        key_table: "customers",
        key_columns: ["id"],
        label_column: "name",
      };
      await call("entity_save", { name: "customer", definition });
      const saved = (await view(issueId)).changes.find(
        (c) => c.op === "entity",
      );
      await call("entity_link", {
        name: "customer",
        entityId: saved.after.id,
        schema_name: "public",
        table_name: "orders",
        columns: ["buyer"],
      });
      const recorded = await view(issueId);
      const entities = recorded.changes.filter((c) => c.op === "entity");
      assert.equal(entities.length, 2);
      const [created, entity] = entities;
      assert.equal(entity.targetId, created.targetId);
      assert.notEqual(entity.id, created.id);
      for (const change of entities) {
        assert.equal(change.recordedBy, b.id);
        assert.equal(change.recordedAgent, device().agents.connection("codex"));
      }
      assert.equal(created.before, null);
      assert.deepEqual(entity.before, created.after);
      assert.match(entity.after.yaml, /buyer/);
      assert.deepEqual(await view("original"), expectedOriginal);

      const run = device().agents.store.runs(agent.threadId)[0];
      const access = device().agents.actionAccess;
      const signal = AbortSignal.timeout(15000);
      const runToken = await access.delegate(
        run,
        device().agents.store.thread(agent.threadId),
        signal,
      );
      const attest = (input) =>
        access.call(runToken, "data.attestRecordedChange", input, signal);
      const draft = {
        rdb,
        branch: issueId,
        local_changes: [],
        name: "probe",
        definition,
      };
      assert.equal(
        (await invoke(b, "entity.save", draft)).calculationProof,
        undefined,
      );
      const preview = await invoke(b, "entity.save", {
        ...draft,
        recordingRunId: run.id,
      });
      const { branch: _branch, ...calculated } = preview.changes[0];
      const probe = {
        ...entity,
        ...calculated,
        id: postId(),
        targetId: postId(),
      };
      const attestation = {
        change: probe,
        branch: issueId,
        calculationProof: preview.calculationProof,
      };
      const { proof } = await attest(attestation);
      assert.ok(proof.startsWith("issue1." + run.id + "." + issueId + "."));
      const denied = { code: "forbidden" };
      await assert.rejects(attest({ change: probe, branch: issueId }), denied);
      await assert.rejects(
        attest({
          ...attestation,
          change: {
            ...probe,
            after: { ...probe.after, yaml: probe.after.yaml + "# tampered" },
          },
        }),
        { code: "invalid_input" },
      );
      for (const change of [
        { ...probe, recordedBy: a.id },
        { ...probe, recordedAgent: "not-this-agent" },
      ])
        await assert.rejects(attest({ ...attestation, change }), denied);
      const forOtherRun = await invoke(b, "entity.save", {
        ...draft,
        recordingRunId: randomUUID(),
      });
      const forOtherMember = await invoke(a, "entity.save", {
        ...draft,
        recordingRunId: run.id,
      });
      for (const foreign of [forOtherRun, forOtherMember]) {
        const { branch: _, ...other } = foreign.changes[0];
        await assert.rejects(
          attest({
            ...attestation,
            change: { ...probe, ...other },
            calculationProof: foreign.calculationProof,
          }),
          denied,
        );
      }
      await invoke(b, "rdb.leave", { rdbId: rdb });
      const revoked = await agent.rpc("tools/call", {
        name: "entity_save",
        arguments: { rdb, branch: issueId, name: "revoked", definition },
      });
      assert.ok(revoked.isError);
      assert.deepEqual(await view(issueId), recorded);
      await invoke(b, "rdb.join", { rdbId: rdb });
      agent.finish();

      await restart(a, connection.origin);
      assert.deepEqual((await view(issueId, a)).changes, []);
      await restart(b, connection.origin);
      assert.deepEqual(await view(issueId), recorded);
      const scope = {
        rdb,
        branch: issueId,
        expectedWorkspaceId: rdb,
        expectedMemberId: b.id,
      };
      const pr = await device().command("local.data.upload", {
        ...scope,
        baseHash: recorded.hash,
        targetIds: [entity.targetId],
        destination: "create_pull_request",
        title: "Add the Customer Entity",
        body: "Agent Entity edit",
        draft: false,
      });
      assert.deepEqual(
        pr.accepted,
        entities.map(({ id, version }) => ({ id, version })),
      );
      assert.deepEqual(
        (await view(issueId)).changes.map((c) => c.id),
        expectedIssue.changes.map((c) => c.id),
      );
      const diff = await invoke(a, "dataDiff.get", {
        rdb,
        pullRequestId: pr.requestId,
        schema: "public",
        entity: "customer",
      });
      assert.deepEqual(diff.changes, entities);
      assert.deepEqual((await invoke(a, "entity.list", { rdb })).entities, []);
    },
  );
});

test("08 DA-04 a device Agent records Metric View edits on the current Issue for the selected PR", {
  timeout: 90000,
}, async (t) => {
  await withRecordedCheckout(
    t,
    async ({
      a,
      b,
      rdb,
      issueId,
      projectId,
      channelId,
      device,
      start,
      invoke,
      view,
      restart,
      connection,
      expectedOriginal,
      expectedIssue,
      db,
    }) => {
      await prepareSalesDeals({ db });
      const { token } = await invoke(b, "auth.delegate", {
        agentId: device().agents.connection("codex"),
      });
      const agent = await start(
        device(),
        channelId,
        projectId,
        "project",
        token,
      );
      const catalog = (await agent.rpc("tools/list", {})).tools;
      for (const name of ["metric_view_save", "metric_view_delete"]) {
        const listed = catalog.filter((tool) => tool.name === name);
        assert.equal(listed.length, 1, name + " must be offered once");
        for (const hidden of [
          "local_changes",
          "recordingRunId",
          "includeTargetId",
        ])
          assert.equal(listed[0].inputSchema.properties[hidden], undefined);
      }
      const call = async (name, input) => {
        const reply = await agent.rpc("tools/call", {
          name,
          arguments: { rdb, branch: issueId, ...input },
        });
        assert.ok(!reply.isError, reply.content[0].text);
        return JSON.parse(reply.content[0].text);
      };
      const draftYaml = salesYaml.replace("label: Revenue", "label: Draft");
      await call("metric_view_save", { name: "sales", yaml: draftYaml });
      await call("metric_view_save", { name: "sales", yaml: salesYaml });
      await call("metric_view_save", {
        name: "draft_only",
        yaml: draftYaml.replace("revenue:", "draft_revenue:"),
      });
      await call("metric_view_delete", { name: "draft_only" });
      const agentId = device().agents.connection("codex");
      const agentChanges = (await view(issueId)).changes.filter(
        (c) => c.op === "metric_view" && c.name === "sales",
      );
      // Agent edits keep the server-calculated YAML as separate versions.
      assert.equal(agentChanges.length, 2);
      const [created, edited] = agentChanges;
      assert.equal(created.before, null);
      assert.deepEqual(created.after, { yaml: draftYaml });
      assert.deepEqual(edited.before, created.after);
      assert.deepEqual(edited.after, { yaml: salesYaml });
      assert.equal(edited.targetId, created.targetId);
      for (const change of agentChanges) {
        assert.equal(change.recordedBy, b.id);
        assert.equal(change.recordedAgent, agentId);
      }
      const removed = (await view(issueId)).changes.filter(
        (c) => c.name === "draft_only",
      );
      assert.deepEqual(
        removed.map((c) => [c.before === null, c.after === null]),
        [
          [true, false],
          [false, true],
        ],
      );

      // A member's later edit stays separate from the Agent's attested versions.
      const memberYaml = salesYaml.replace(
        "label: Revenue",
        "label: Member revenue",
      );
      const before = await view(issueId);
      const memberCalc = await invoke(b, "metricView.save", {
        rdb,
        branch: issueId,
        local_changes: before.changes,
        name: "sales",
        yaml: memberYaml,
        includeTargetId: true,
      });
      assert.equal(memberCalc.calculationProof, undefined);
      await device().command("local.data.record", {
        rdb,
        branch: issueId,
        expectedWorkspaceId: rdb,
        expectedMemberId: b.id,
        requestId: postId(),
        baseHash: before.hash,
        changes: memberCalc.changes,
      });
      const recorded = await view(issueId);
      const sales = recorded.changes.filter(
        (c) => c.op === "metric_view" && c.name === "sales",
      );
      assert.deepEqual(sales.slice(0, 2), agentChanges);
      assert.equal(sales.length, 3);
      assert.equal(sales[2].recordedAgent, null);
      assert.equal(sales[2].targetId, created.targetId);
      assert.deepEqual(sales[2].before, edited.after);
      assert.deepEqual(await view("original"), expectedOriginal);

      const run = device().agents.store.runs(agent.threadId)[0];
      const access = device().agents.actionAccess;
      const signal = AbortSignal.timeout(15000);
      const runToken = await access.delegate(
        run,
        device().agents.store.thread(agent.threadId),
        signal,
      );
      const attest = (input) =>
        access.call(runToken, "data.attestRecordedChange", input, signal);
      const draft = {
        rdb,
        branch: issueId,
        local_changes: [],
        name: "probe",
        yaml: salesYaml.replace("revenue:", "probe_revenue:"),
      };
      const preview = await invoke(b, "metricView.save", {
        ...draft,
        recordingRunId: run.id,
      });
      const { branch: _branch, ...calculated } = preview.changes[0];
      const probe = {
        ...edited,
        ...calculated,
        id: postId(),
        targetId: postId(),
      };
      const attestation = {
        change: probe,
        branch: issueId,
        calculationProof: preview.calculationProof,
      };
      const { proof } = await attest(attestation);
      assert.ok(proof.startsWith("issue1." + run.id + "." + issueId + "."));
      const denied = { code: "forbidden" };
      await assert.rejects(attest({ change: probe, branch: issueId }), denied);
      for (const change of [
        { ...probe, after: { yaml: probe.after.yaml + "# tampered\n" } },
        { ...probe, before: { yaml: salesYaml } },
        { ...probe, recordedBy: a.id },
        { ...probe, recordedAgent: "not-this-agent" },
      ])
        await assert.rejects(attest({ ...attestation, change }), denied);
      const forOtherRun = await invoke(b, "metricView.save", {
        ...draft,
        recordingRunId: randomUUID(),
      });
      const forOtherMember = await invoke(a, "metricView.save", {
        ...draft,
        recordingRunId: run.id,
      });
      for (const foreign of [forOtherRun, forOtherMember]) {
        const { branch: _, ...other } = foreign.changes[0];
        await assert.rejects(
          attest({
            ...attestation,
            change: { ...probe, ...other },
            calculationProof: foreign.calculationProof,
          }),
          denied,
        );
      }
      await invoke(b, "rdb.leave", { rdbId: rdb });
      const revoked = await agent.rpc("tools/call", {
        name: "metric_view_save",
        arguments: { rdb, branch: issueId, name: "revoked", yaml: salesYaml },
      });
      assert.ok(revoked.isError);
      assert.deepEqual(await view(issueId), recorded);
      await invoke(b, "rdb.join", { rdbId: rdb });
      agent.finish();

      await restart(a, connection.origin);
      assert.deepEqual((await view(issueId, a)).changes, []);
      await restart(b, connection.origin);
      assert.deepEqual(await view(issueId), recorded);
      const pr = await device().command("local.data.upload", {
        rdb,
        branch: issueId,
        expectedWorkspaceId: rdb,
        expectedMemberId: b.id,
        baseHash: recorded.hash,
        targetIds: [created.targetId],
        destination: "create_pull_request",
        title: "Add sales revenue",
        body: "Agent Metric View edit",
        draft: false,
      });
      assert.deepEqual(
        pr.accepted,
        sales.map(({ id, version }) => ({ id, version })),
      );
      assert.deepEqual(
        (await view(issueId)).changes.map((c) => c.id),
        [...expectedIssue.changes, ...removed].map((c) => c.id),
      );
      const pullRequestId = pr.requestId;
      const diff = await invoke(a, "dataDiff.get", {
        rdb,
        pullRequestId,
        metric_view: "sales",
      });
      assert.deepEqual(
        diff.changes.map((c) => [c.id, c.version, c.recordedAgent, c.after]),
        sales.map((c) => [c.id, c.version, c.recordedAgent, c.after]),
      );
      await invoke(a, "thread.create", {
        id: postId(),
        parentThreadId: pullRequestId,
        body: "Reviewed",
        review: { verdict: "approve", data_version: 1 },
      });
      const merged = await invoke(a, "pullRequest.merge", {
        pullRequestId,
        expectedDataVersion: 1,
      });
      const history = await invoke(a, "dataHistory.get", {
        rdb,
        id: merged.applyId,
      });
      assert.deepEqual(
        history.changes.map((c) => [c.id, c.recordedBy, c.recordedAgent]),
        sales.map((c) => [c.id, b.id, c.recordedAgent]),
      );
      const saved = await invoke(a, "metricView.get", {
        rdb,
        branch: "original",
        local_changes: [],
        name: "sales",
      });
      assert.equal(saved.yaml, memberYaml);
    },
  );
});

test("08 DV-14 a member moves signed Agent definition edits to Original and applies them", {
  timeout: 90000,
}, async (t) => {
  await withRecordedCheckout(
    t,
    async ({
      a,
      b,
      rdb,
      issueId,
      projectId,
      channelId,
      device,
      start,
      invoke,
      view,
      restart,
      connection,
      db,
    }) => {
      await prepareSalesDeals({ db });
      await db.$client.begin(async (tx) => {
        await tx`set local role ws_sql_writer`;
        await tx`create table public.buyers (id bigint primary key, name text not null)`;
      });
      const agentId = device().agents.connection("codex");
      const { token } = await invoke(b, "auth.delegate", { agentId });
      const agent = await start(
        device(),
        channelId,
        projectId,
        "project",
        token,
      );
      const call = async (name, input) => {
        const reply = await agent.rpc("tools/call", {
          name,
          arguments: { rdb, branch: issueId, ...input },
        });
        assert.ok(!reply.isError, reply.content[0].text);
      };
      await call("metric_view_save", { name: "sales", yaml: salesYaml });
      await call("entity_save", {
        name: "buyer",
        definition: {
          display_name: "Buyer",
          description: "",
          synonyms: [],
          key_schema: "public",
          key_table: "buyers",
          key_columns: ["id"],
          label_column: "name",
        },
      });
      agent.finish();
      const issue = await view(issueId);
      const signed = issue.changes.filter(
        (c) => c.op === "entity" || c.op === "metric_view",
      );
      assert.deepEqual(
        signed.map((c) => [c.op, c.recordedAgent]),
        [
          ["metric_view", agentId],
          ["entity", agentId],
        ],
      );
      const signedIds = new Set(signed.map((c) => c.id));
      const proofOf = (c) =>
        device()
          .agents.store.db.prepare(
            "SELECT proof FROM data_recording_proofs WHERE change_id=? AND version=?",
          )
          .get(c.id, c.version).proof;
      const order = (changes) =>
        changes.map(({ id, version, seq, targetId }) => ({
          id,
          version,
          seq,
          targetId,
        }));

      // The server binds only this member's exact recordings and their targets.
      const original = await view("original");
      const plan = (recordings) => {
        let seq = Math.max(0, ...original.changes.map((c) => c.seq));
        return {
          rdb,
          requestId: postId(),
          expectedWorkspaceId: rdb,
          expectedMemberId: b.id,
          source: {
            branch: issueId,
            baseHash: issue.hash,
            finalOrder: order(
              issue.changes.filter((c) => !signedIds.has(c.id)),
            ),
          },
          destination: {
            branch: "original",
            baseHash: original.hash,
            finalOrder: [
              ...order(original.changes),
              ...order(
                recordings.map(({ change }) => ({ ...change, seq: ++seq })),
              ),
            ],
          },
          recordings: recordings.map((r) => ({ from: "source", ...r })),
        };
      };
      const recordings = signed.map((change) => ({
        change,
        proof: proofOf(change),
      }));
      const attested = await invoke(
        b,
        "data.attestMovedRecordings",
        plan(recordings),
      );
      assert.deepEqual(
        Object.keys(attested.recordingProofs).sort(),
        [...signedIds].sort(),
      );
      const [metric, entity] = recordings;
      const tamperedYaml = {
        ...metric,
        change: {
          ...metric.change,
          after: { yaml: salesYaml.replace("label: Revenue", "label: Other") },
        },
      };
      await assert.rejects(
        invoke(b, "data.attestMovedRecordings", plan([tamperedYaml])),
        { code: "forbidden" },
      );
      const swappedProof = { ...entity, proof: metric.proof };
      await assert.rejects(
        invoke(b, "data.attestMovedRecordings", plan([swappedProof])),
        { code: "forbidden" },
      );
      const regrouped = plan([entity]);
      regrouped.destination.finalOrder.at(-1).targetId = postId();
      await assert.rejects(invoke(b, "data.attestMovedRecordings", regrouped), {
        code: "invalid_input",
      });
      await assert.rejects(
        invoke(a, "data.attestMovedRecordings", {
          ...plan(recordings),
          expectedMemberId: a.id,
        }),
        { code: "forbidden" },
      );

      await device().command("local.data.move", {
        rdb,
        expectedWorkspaceId: rdb,
        expectedMemberId: b.id,
        branch: issueId,
        requestId: postId(),
        baseHash: issue.hash,
        destinationBranch: "original",
        destinationHash: original.hash,
        changes: signed.map(({ id, version }) => ({ id, version })),
      });
      await restart(b, connection.origin);
      assert.ok(
        (await view(issueId)).changes.every((c) => !signedIds.has(c.id)),
      );
      const moved = await view("original");
      const kept = moved.changes.filter((c) => signedIds.has(c.id));
      const withoutSeq = ({ seq: _seq, ...change }) => change;
      assert.deepEqual(kept.map(withoutSeq), signed.map(withoutSeq));
      for (const change of kept)
        assert.ok(proofOf(change).startsWith("move1."));

      const receipt = await device().command("local.data.apply", {
        rdb,
        expectedWorkspaceId: rdb,
        expectedMemberId: b.id,
        branch: "original",
        requestId: postId(),
        baseHash: moved.hash,
        targetIds: kept.map((c) => c.targetId),
      });
      assert.equal(receipt.state, "applied");
      assert.deepEqual(
        receipt.history.changes
          .map((c) => [c.id, c.recordedBy, c.recordedAgent])
          .sort(),
        signed.map((c) => [c.id, b.id, agentId]).sort(),
      );
      assert.deepEqual(
        (await view("original")).changes.map((c) => c.id),
        original.changes.map((c) => c.id),
      );
      const saved = await invoke(a, "metricView.get", {
        rdb,
        branch: "original",
        local_changes: [],
        name: "sales",
      });
      assert.equal(saved.yaml, salesYaml);
    },
  );
});

test("08 DV-14 a member moves an Agent's new table and added column to another Issue and uploads them", {
  timeout: 120000,
}, async (t) => {
  await withRecordedCheckout(
    t,
    async ({
      a,
      b,
      rdb,
      issueId,
      projectId,
      channelId,
      device,
      start,
      invoke,
      view,
      restart,
      connection,
      db,
    }) => {
      await db.$client.begin(async (tx) => {
        await tx`set local role ws_sql_writer`;
        await tx`create table public.customers (id bigint primary key, name text not null)`;
        await tx`insert into public.customers values (1,'First'),(2,'Second')`;
      });
      const [{ relationOid }] =
        await db.$client`select 'public.customers'::regclass::oid::int as "relationOid"`;
      await db.transaction((tx) =>
        prepareOriginalRowTracking(
          tx,
          { workspaceId: rdb, rdbId: rdb, memberId: a.id },
          { schema: "public", table: "customers", relationOid },
        ),
      );
      const otherIssue = randomUUID();
      await db.insert(threads).values({
        id: otherIssue,
        isPrivate: false,
        rootId: otherIssue,
        path: [],
        authorId: a.id,
        channelId,
        body: "Second issue",
      });
      await db.insert(projectIssues).values({
        threadId: otherIssue,
        projectId,
        number: 2,
        title: "Second issue",
        branch: "flow-2",
      });

      const agentId = device().agents.connection("codex");
      const { token } = await invoke(b, "auth.delegate", { agentId });
      const agent = await start(
        device(),
        channelId,
        projectId,
        "project",
        token,
      );
      const call = async (name, input) => {
        const reply = await agent.rpc("tools/call", {
          name,
          arguments: { rdb, branch: issueId, ...input },
        });
        assert.ok(!reply.isError, reply.content[0].text);
      };
      await call("table_create", {
        schema: "public",
        table: "agent_moved",
        columns: [
          { name: "id", type: "bigint", primaryKey: true },
          { name: "name", type: "text" },
        ],
      });
      await call("row_insert", {
        schema: "public",
        table: "agent_moved",
        values: { id: "7", name: "Moved" },
      });
      await call("table_alter", {
        schema: "public",
        table: "customers",
        addColumn: { name: "segment", type: "text" },
      });
      await call("data_execute", {
        sql: "update public.customers set segment='active' where id=1",
      });
      agent.finish();

      const issue = await view(issueId);
      const signed = issue.changes.filter((c) => c.recordedAgent === agentId);
      const created = signed.find(
        (c) => c.op === "structure" && c.tableName === "agent_moved",
      );
      const addition = signed.find((c) => c.after?.column?.name === "segment");
      assert.ok(created && addition);
      assert.equal(signed.length, 4);
      const signedIds = new Set(signed.map((c) => c.id));
      const proofOf = (c) =>
        device()
          .agents.store.db.prepare(
            "SELECT proof FROM data_recording_proofs WHERE change_id=? AND version=?",
          )
          .get(c.id, c.version).proof;
      const order = (changes) =>
        changes.map(({ id, version, seq, targetId }) => ({
          id,
          version,
          seq,
          targetId,
        }));

      // The member's own customers row already groups that table on the destination.
      const emptyTarget = await view(otherIssue);
      const human = await invoke(b, "row.insert", {
        rdb,
        branch: otherIssue,
        schema: "public",
        table: "customers",
        local_changes: emptyTarget.changes,
        values: { id: "3", name: "Third" },
      });
      await device().command("local.data.record", {
        rdb,
        branch: otherIssue,
        expectedWorkspaceId: rdb,
        expectedMemberId: b.id,
        requestId: postId(),
        baseHash: emptyTarget.hash,
        changes: human.changes,
      });
      const target = await view(otherIssue);
      const humanRow = target.changes.find((c) => c.tableName === "customers");
      const customersTarget = humanRow.targetId;
      assert.notEqual(customersTarget, addition.targetId);
      const plan = (branch, destination, recordings) => {
        let seq = Math.max(0, ...destination.changes.map((c) => c.seq));
        return {
          rdb,
          requestId: postId(),
          expectedWorkspaceId: rdb,
          expectedMemberId: b.id,
          source: {
            branch: issueId,
            baseHash: issue.hash,
            finalOrder: order(
              issue.changes.filter((c) => !signedIds.has(c.id)),
            ),
          },
          destination: {
            branch,
            baseHash: destination.hash,
            finalOrder: [
              ...order(destination.changes),
              ...order(
                recordings.map(({ change }) => ({ ...change, seq: ++seq })),
              ),
            ],
          },
          recordings: recordings.map((r) => ({ from: "source", ...r })),
        };
      };
      const recordings = signed.map((change) => ({
        change,
        proof: proofOf(change),
      }));
      const attested = await invoke(
        b,
        "data.attestMovedRecordings",
        plan(otherIssue, target, recordings),
      );
      assert.deepEqual(
        Object.keys(attested.recordingProofs).sort(),
        [...signedIds].sort(),
      );
      const tableOnly = recordings.filter(
        ({ change }) => change.id === created.id,
      );
      const renamed = {
        ...tableOnly[0],
        change: {
          ...created,
          after: { ...created.after, name: "renamed" },
          name: "renamed",
          tableName: "renamed",
        },
      };
      await assert.rejects(
        invoke(
          b,
          "data.attestMovedRecordings",
          plan(otherIssue, target, [renamed]),
        ),
        { code: "forbidden" },
      );
      await assert.rejects(
        invoke(a, "data.attestMovedRecordings", {
          ...plan(otherIssue, target, recordings),
          expectedMemberId: a.id,
        }),
        { code: "forbidden" },
      );

      await device().command("local.data.move", {
        rdb,
        expectedWorkspaceId: rdb,
        expectedMemberId: b.id,
        branch: issueId,
        requestId: postId(),
        baseHash: issue.hash,
        destinationBranch: otherIssue,
        destinationHash: target.hash,
        changes: signed.map(({ id, version }) => ({ id, version })),
      });
      await restart(b, connection.origin);
      assert.ok(
        (await view(issueId)).changes.every((c) => !signedIds.has(c.id)),
      );
      const moved = await view(otherIssue);
      const kept = moved.changes.filter((c) => signedIds.has(c.id));
      // Customers recordings join the destination group. The new table keeps its own.
      const expectedTarget = (c) =>
        c.tableName === "customers" ? customersTarget : c.targetId;
      const withoutSeq = ({ seq: _seq, ...change }) => change;
      assert.deepEqual(
        kept.map(withoutSeq).sort((x, y) => x.id.localeCompare(y.id)),
        signed
          .map((c) => withoutSeq({ ...c, targetId: expectedTarget(c) }))
          .sort((x, y) => x.id.localeCompare(y.id)),
      );
      for (const change of kept)
        assert.ok(proofOf(change).startsWith("move1."));

      const pr = await device().command("local.data.upload", {
        rdb,
        branch: otherIssue,
        expectedMemberId: b.id,
        expectedWorkspaceId: rdb,
        baseHash: moved.hash,
        targetIds: [created.targetId, customersTarget],
        destination: "create_pull_request",
        title: "Moved Agent tables",
        body: "Created and changed by the Agent on the first Issue",
        draft: false,
      });
      assert.deepEqual(
        pr.accepted.map(({ id }) => id).sort(),
        [...signedIds, humanRow.id].sort(),
      );
      assert.ok(
        (await view(otherIssue)).changes.every((c) => !signedIds.has(c.id)),
      );
      const diff = await invoke(a, "dataDiff.get", {
        rdb,
        schema: "public",
        table: "agent_moved",
        pullRequestId: pr.requestId,
        includeTableCreates: true,
        includeCreatedTableRefs: true,
      });
      assert.deepEqual(
        diff.changes.map((c) => [c.id, c.recordedBy, c.recordedAgent]),
        signed
          .filter((c) => c.tableName === "agent_moved")
          .map((c) => [c.id, b.id, agentId]),
      );
      await invoke(a, "thread.create", {
        id: postId(),
        parentThreadId: pr.requestId,
        body: "Reviewed",
        review: { verdict: "approve", data_version: 1 },
      });
      const merged = await invoke(a, "pullRequest.merge", {
        pullRequestId: pr.requestId,
        expectedDataVersion: 1,
      });
      const history = await invoke(a, "dataHistory.get", {
        rdb,
        id: merged.applyId,
      });
      assert.deepEqual(
        history.changes
          .map((c) => [c.id, c.recordedBy, c.recordedAgent])
          .sort(),
        [
          ...signed.map((c) => [c.id, b.id, agentId]),
          [humanRow.id, b.id, null],
        ].sort(),
      );
      const rows = await invoke(a, "table.rows", {
        rdb,
        schema: "public",
        table: "customers",
      });
      assert.deepEqual(
        rows.rows.map((r) => [r.values.id, r.values.segment]).sort(),
        [
          ["1", "active"],
          ["2", null],
          ["3", null],
        ],
      );
    },
  );
});

// 08 DE-14 (P-276 phase 1): a device applies a new schema and its table on
// Original with Require review off, then adds rows after a restart.
test("a device applies a new schema and table on Original, then rows after a restart", async (t) => {
  await withOriginal(
    t,
    async ({
      a,
      b,
      invoke,
      rdb,
      restart,
      snapshot,
      apply,
      histories,
      device,
    }) => {
      await restart(a);
      const scope = {
        rdb,
        branch: "original",
        expectedMemberId: a.id,
        expectedWorkspaceId: rdb,
      };
      const record = async (command, input) => {
        const view = await snapshot();
        const { changes } = await invoke(a, command, {
          rdb,
          branch: "original",
          local_changes: view.changes,
          ...input,
        });
        await device().command("local.data.record", {
          ...scope,
          requestId: postId(),
          baseHash: view.hash,
          changes,
        });
        return changes[0];
      };
      await record("schema.create", { schema: "crm" });
      await record("table.create", {
        schema: "crm",
        table: "leads",
        columns: [
          {
            name: "id",
            type: "bigint",
            primaryKey: true,
            defaultValue: "generated by default as identity",
          },
          { name: "name", type: "text" },
        ],
      });
      const recorded = await snapshot();
      assert.deepEqual(
        recorded.changes.map((c) => c.targetKind),
        ["schema", "table"],
      );
      const before = (await histories()).length;
      // Selecting the table brings its new schema, as the PR upload does.
      const tableTarget = recorded.changes[1].targetId;
      const selection = {
        requestId: postId(),
        baseHash: recorded.hash,
        targetIds: [tableTarget],
      };
      const receipt = await apply(selection);
      assert.equal(receipt.state, "applied");
      assert.deepEqual(
        receipt.accepted.map((c) => c.id),
        recorded.changes.map((c) => c.id),
      );
      assert.deepEqual((await snapshot()).changes, []);
      assert.equal((await histories()).length, before + 1);
      // The other member sees the new table on Original.
      assert.deepEqual(
        (await invoke(b, "table.list", { rdb, schema: "crm" })).tables.map(
          (item) => item.name,
        ),
        ["leads"],
      );
      // Sending the same request again returns the same receipt.
      assert.deepEqual(
        await apply({ requestId: selection.requestId }),
        receipt,
      );
      assert.equal((await histories()).length, before + 1);

      await restart(a);
      await record("row.insert", {
        schema: "crm",
        table: "leads",
        values: { name: "Kim" },
      });
      const withRow = await snapshot();
      const rowReceipt = await apply({
        requestId: postId(),
        baseHash: withRow.hash,
        targetIds: [withRow.changes[0].targetId],
      });
      assert.equal(rowReceipt.state, "applied");
      assert.deepEqual(
        (
          await invoke(b, "table.rows", { rdb, schema: "crm", table: "leads" })
        ).rows.map((r) => r.values.name),
        ["Kim"],
      );
      assert.equal((await histories()).length, before + 2);
    },
  );
});

test("P-279 members and agents learn why rows wait for tracking, then edit them", async (t) => {
  await withOriginal(
    t,
    async ({
      a,
      b,
      db,
      invoke,
      rdb,
      schema,
      table,
      relationOid,
      restart,
      device,
      rows,
    }) => {
      await restart(a);
      const pending =
        /Editing existing rows is being set up for this table\. Try again in a minute\./;
      const described = () =>
        invoke(b, "table.describe", { rdb, schema, table }).then(
          (d) => d.row_editing,
        );
      assert.equal(await described(), "pending");
      await assert.rejects(
        invoke(b, "row.beginEdit", {
          rdb,
          branch: "original",
          schema,
          table,
          relationOid,
          local_changes: [],
          row_key: {
            kind: "primary",
            columns: [{ name: "id", type: "int8" }],
            oldValues: [{ type: "int8", text: "1" }],
          },
        }),
        { code: "conflict", message: pending },
      );
      await assert.rejects(
        invoke(b, "data.execute", {
          rdb,
          branch: "original",
          query_id: postId(),
          local_changes: [],
          sql: "update public.people set name='Sql' where id=1",
        }),
        { code: "conflict", message: pending },
      );
      const ctx = { a, device, invoke, rdb, schema, table, relationOid };
      await assert.rejects(
        recordAgentTurns(ctx, "p279-agent", "1", ["Too early"]),
        pending,
      );
      const pass = await trackOriginalTables(db.$client);
      assert.equal(pass.fence, "created");
      assert.ok(pass.tracked >= 1);
      assert.equal(await described(), "supported");
      await recordAgentTurns(ctx, "p279-agent", "1", ["Agent edit"]);
      assert.deepEqual(await rows(), [["Existing"]]);
    },
    { prepareTracking: false },
  );
});

// P-279: without a GitHub App, Apply changes is how a workspace makes tables.
// The applier attaches row tracking, so the applied rows edit and delete.
test("P-279 an applied new table on Original edits and deletes its applied rows", async (t) => {
  await withOriginal(
    t,
    async ({
      a,
      b,
      db,
      invoke,
      rdb,
      restart,
      snapshot,
      apply,
      histories,
      device,
    }) => {
      // The server's startup pass creates the global fence before members act.
      assert.equal((await trackOriginalTables(db.$client)).fence, "created");
      await restart(a);
      const scope = {
        rdb,
        branch: "original",
        expectedMemberId: a.id,
        expectedWorkspaceId: rdb,
      };
      const record = async (command, input) => {
        const view = await snapshot();
        const { conflicts, ...output } = await invoke(a, command, {
          rdb,
          branch: "original",
          local_changes: view.changes,
          ...input,
        });
        await device().command("local.data.record", {
          ...scope,
          requestId: postId(),
          baseHash: view.hash,
          changes: output.changes,
        });
      };
      const applyAll = async () => {
        const view = await snapshot();
        const receipt = await apply({
          requestId: postId(),
          baseHash: view.hash,
          targetIds: [...new Set(view.changes.map((c) => c.targetId))],
        });
        assert.equal(receipt.state, "applied");
        assert.deepEqual((await snapshot()).changes, []);
      };
      const table = "p279_leads";
      const before = (await histories()).length;
      await record("table.create", {
        schema: "public",
        table,
        columns: [
          {
            name: "id",
            type: "bigint",
            primaryKey: true,
            defaultValue: "generated by default as identity",
          },
          { name: "name", type: "text" },
        ],
      });
      await applyAll();
      const described = await invoke(b, "table.describe", {
        rdb,
        schema: "public",
        table,
      });
      assert.equal(described.row_editing, "supported");
      await record("row.insert", {
        schema: "public",
        table,
        values: { name: "Kim" },
      });
      await applyAll();
      const { tables } = await invoke(a, "table.list", {
        rdb,
        schema: "public",
      });
      const relationOid = tables.find((item) => item.name === table).oid;
      const readRows = async () =>
        (
          await invoke(b, "table.rows", {
            rdb,
            branch: "original",
            schema: "public",
            table,
            local_changes: [],
          })
        ).rows;
      const [row] = await readRows();
      const selector = {
        rdb,
        branch: "original",
        schema: "public",
        table,
        relationOid,
        row_key: row.rowKey,
      };
      const observe = async () => {
        const { conflicts, ...witness } = await invoke(a, "row.beginEdit", {
          ...selector,
          local_changes: (await snapshot()).changes,
        });
        assert.equal(conflicts?.length ?? 0, 0);
        return witness;
      };
      await record("row.update", {
        ...selector,
        ...(await observe()),
        values: { name: "Lee" },
      });
      await applyAll();
      assert.deepEqual(
        (await readRows()).map((r) => r.values.name),
        ["Lee"],
      );
      const edited = (await readRows())[0];
      selector.row_key = edited.rowKey;
      await record("row.delete", { ...selector, ...(await observe()) });
      await applyAll();
      assert.deepEqual(await readRows(), []);
      assert.equal((await histories()).length, before + 4);
    },
    { prepareTracking: false },
  );
});

// ③ A table another table refers to (the product's New table reference)
// keeps row tracking. Members add, edit and delete its rows. A delete or key
// change of a row that original rows refer to is refused like PostgreSQL does
// (NO ACTION), or with a reason when the FK would cascade.
test("③ rows of a referenced table add, edit and delete", async (t) => {
  await withOriginal(
    t,
    async ({ a, b, db, invoke, rdb, restart, snapshot, apply, device }) => {
      assert.equal((await trackOriginalTables(db.$client)).fence, "created");
      await restart(a);
      const scope = {
        rdb,
        branch: "original",
        expectedMemberId: a.id,
        expectedWorkspaceId: rdb,
      };
      const record = async (command, input) => {
        const view = await snapshot();
        const { conflicts, ...output } = await invoke(a, command, {
          rdb,
          branch: "original",
          local_changes: view.changes,
          ...input,
        });
        await device().command("local.data.record", {
          ...scope,
          requestId: postId(),
          baseHash: view.hash,
          changes: output.changes,
        });
      };
      const applyAll = async () => {
        const view = await snapshot();
        const receipt = await apply({
          requestId: postId(),
          baseHash: view.hash,
          targetIds: [...new Set(view.changes.map((c) => c.targetId))],
        });
        assert.equal(receipt.state, "applied");
        assert.deepEqual((await snapshot()).changes, []);
      };
      const id = {
        name: "id",
        type: "bigint",
        primaryKey: true,
        defaultValue: "generated by default as identity",
      };
      await record("table.create", {
        schema: "public",
        table: "accounts",
        columns: [id, { name: "name", type: "text" }],
      });
      await applyAll();
      await record("row.insert", {
        schema: "public",
        table: "accounts",
        values: { name: "Acme" },
      });
      await applyAll();
      await record("table.create", {
        schema: "public",
        table: "deals",
        columns: [
          id,
          {
            name: "account_id",
            type: "bigint",
            references: {
              schema: "public",
              table: "accounts",
              column: "id",
              onDelete: "NO ACTION",
            },
          },
          { name: "title", type: "text" },
        ],
      });
      await applyAll();
      const readRows = async (table) =>
        (
          await invoke(b, "table.rows", {
            rdb,
            branch: "original",
            schema: "public",
            table,
            local_changes: [],
          })
        ).rows;
      const [acme] = await readRows("accounts");
      await record("row.insert", {
        schema: "public",
        table: "deals",
        values: { account_id: acme.values.id, title: "Renewal" },
      });
      await applyAll();
      for (const table of ["accounts", "deals"])
        assert.equal(
          (await invoke(b, "table.describe", { rdb, schema: "public", table }))
            .row_editing,
          "supported",
        );
      const { tables } = await invoke(a, "table.list", {
        rdb,
        schema: "public",
      });
      const selector = (table, row) => ({
        rdb,
        branch: "original",
        schema: "public",
        table,
        relationOid: tables.find((item) => item.name === table).oid,
        row_key: row.rowKey,
      });
      const observe = async (target) => {
        const { conflicts, ...witness } = await invoke(a, "row.beginEdit", {
          ...target,
          local_changes: (await snapshot()).changes,
        });
        assert.equal(conflicts?.length ?? 0, 0);
        return witness;
      };
      const account = selector("accounts", acme);
      await record("row.update", {
        ...account,
        ...(await observe(account)),
        values: { name: "Acme Corp" },
      });
      await applyAll();
      await record("row.insert", {
        schema: "public",
        table: "accounts",
        values: { name: "Globex" },
      });
      await applyAll();
      assert.deepEqual(
        (await readRows("accounts")).map((r) => r.values.name),
        ["Acme Corp", "Globex"],
      );
      const globex = (await readRows("accounts"))[1];
      await record("table.create", {
        schema: "public",
        table: "notes",
        columns: [
          id,
          {
            name: "account_id",
            type: "bigint",
            references: {
              schema: "public",
              table: "accounts",
              column: "id",
              onDelete: "CASCADE",
            },
          },
        ],
      });
      await applyAll();
      await record("row.insert", {
        schema: "public",
        table: "notes",
        values: { account_id: globex.values.id },
      });
      await applyAll();
      const refers = /^Rows in other tables refer to this row\.$/;
      const witness = await observe(account);
      await assert.rejects(
        invoke(a, "row.delete", {
          ...account,
          ...witness,
          local_changes: (await snapshot()).changes,
        }),
        { code: "conflict", message: refers },
      );
      await assert.rejects(
        invoke(a, "row.update", {
          ...account,
          ...witness,
          local_changes: (await snapshot()).changes,
          values: { id: "99" },
        }),
        { code: "conflict", message: refers },
      );
      await record("row.insert", {
        schema: "public",
        table: "accounts",
        values: { name: "Initech" },
      });
      await applyAll();
      const initech = (await readRows("accounts")).find(
        (r) => r.values.name === "Initech",
      );
      const initechTarget = selector("accounts", initech);
      await record("row.update", {
        ...initechTarget,
        ...(await observe(initechTarget)),
        values: { id: "99" },
      });
      await applyAll();
      const moved = (await readRows("accounts")).find(
        (r) => r.values.name === "Initech",
      );
      assert.equal(moved.values.id, "99");
      const movedTarget = selector("accounts", moved);
      await record("row.delete", {
        ...movedTarget,
        ...(await observe(movedTarget)),
      });
      await applyAll();
      const sql = await invoke(b, "data.execute", {
        rdb,
        branch: "original",
        query_id: postId(),
        local_changes: [],
        sql: "update public.accounts set name='Acme Inc' where name='Acme Corp'",
      });
      assert.equal(sql.changes.length, 1);
      const [deal] = await readRows("deals");
      const dealTarget = selector("deals", deal);
      await record("row.update", {
        ...dealTarget,
        ...(await observe(dealTarget)),
        values: { title: "Upsell" },
      });
      await applyAll();
      assert.deepEqual(
        (await readRows("deals")).map((r) => r.values.title),
        ["Upsell"],
      );
      const upsell = selector("deals", (await readRows("deals"))[0]);
      await record("row.delete", { ...upsell, ...(await observe(upsell)) });
      await applyAll();
      // No deal refers to Acme any more, so Acme deletes.
      await record("row.delete", { ...account, ...(await observe(account)) });
      await applyAll();
      assert.deepEqual(
        (await readRows("accounts")).map((r) => r.values.name),
        ["Globex"],
      );
      // P-284. Unlike the RESTRICT case above, the related note must be
      // recorded with its account and removed only when both edits apply.
      const globexTarget = selector("accounts", globex);
      await record("row.delete", {
        ...globexTarget,
        ...(await observe(globexTarget)),
      });
      const pending = (await snapshot()).changes;
      assert.deepEqual(pending.map((c) => [c.tableName, c.op]).sort(), [
        ["accounts", "delete"],
        ["notes", "delete"],
      ]);
      assert.equal((await readRows("accounts")).length, 1);
      assert.equal((await readRows("notes")).length, 1);
      await applyAll();
      assert.deepEqual(await readRows("accounts"), []);
      assert.deepEqual(await readRows("notes"), []);
    },
    { prepareTracking: false },
  );
});

// 08 DE-07 (P-276 phase 2): a device applies a column edit and a table removal
// on Original after a restart.
test("a device applies a column edit and a table removal on Original", async (t) => {
  await withOriginal(
    t,
    async ({
      a,
      b,
      invoke,
      rdb,
      restart,
      snapshot,
      apply,
      histories,
      device,
    }) => {
      await restart(a);
      const scope = {
        rdb,
        branch: "original",
        expectedMemberId: a.id,
        expectedWorkspaceId: rdb,
      };
      const record = async (command, input) => {
        const view = await snapshot();
        const { changes } = await invoke(a, command, {
          rdb,
          branch: "original",
          local_changes: view.changes,
          ...input,
        });
        await device().command("local.data.record", {
          ...scope,
          requestId: postId(),
          baseHash: view.hash,
          changes,
        });
        return changes;
      };
      const applyAll = async () => {
        const view = await snapshot();
        const receipt = await apply({
          requestId: postId(),
          baseHash: view.hash,
          targetIds: [...new Set(view.changes.map((c) => c.targetId))],
        });
        assert.equal(receipt.state, "applied");
        assert.deepEqual((await snapshot()).changes, []);
        return receipt;
      };
      await record("table.create", {
        schema: "public",
        table: "leads",
        columns: [
          {
            name: "id",
            type: "bigint",
            primaryKey: true,
            defaultValue: "generated by default as identity",
          },
          { name: "name", type: "text" },
        ],
      });
      await applyAll();
      await record("row.insert", {
        schema: "public",
        table: "leads",
        values: { name: "Kim" },
      });
      await applyAll();
      const before = (await histories()).length;

      await record("table.alter", {
        schema: "public",
        table: "leads",
        addColumn: { name: "tier", type: "text", defaultValue: "'basic'" },
      });
      await restart(a);
      assert.deepEqual(
        (await snapshot()).changes.map((c) => c.targetKind),
        ["table"],
      );
      await applyAll();
      assert.deepEqual(
        (
          await invoke(b, "table.rows", {
            rdb,
            schema: "public",
            table: "leads",
          })
        ).rows.map((r) => [r.values.name, r.values.tier]),
        [["Kim", "basic"]],
      );
      assert.equal((await histories()).length, before + 1);

      await record("table.drop", { schema: "public", table: "leads" });
      await applyAll();
      assert.deepEqual(
        (await invoke(b, "table.list", { rdb, schema: "public" })).tables
          .map((item) => item.name)
          .filter((name) => name === "leads"),
        [],
      );
      assert.equal((await histories()).length, before + 2);
    },
  );
});

// 08 DV-14, DE-14 (P-276 phase 3): a member moves an Agent's new table, its row,
// an added column and that column's value to Original and applies them there.
test("08 DV-14 a member moves an Agent's new table and added column to Original and applies them", {
  timeout: 120000,
}, async (t) => {
  await withRecordedCheckout(
    t,
    async ({
      a,
      b,
      rdb,
      issueId,
      projectId,
      channelId,
      device,
      start,
      invoke,
      view,
      restart,
      connection,
      db,
    }) => {
      await invoke(a, "rdb.update", { rdbId: rdb, require_review: false });
      await db.$client.begin(async (tx) => {
        await tx`set local role ws_sql_writer`;
        await tx`create table public.customers (id bigint primary key, name text not null)`;
        await tx`insert into public.customers values (1,'First'),(2,'Second')`;
      });
      const [{ relationOid }] =
        await db.$client`select 'public.customers'::regclass::oid::int as "relationOid"`;
      await db.transaction((tx) =>
        prepareOriginalRowTracking(
          tx,
          { workspaceId: rdb, rdbId: rdb, memberId: a.id },
          { schema: "public", table: "customers", relationOid },
        ),
      );
      const agentId = device().agents.connection("codex");
      const { token } = await invoke(b, "auth.delegate", { agentId });
      const agent = await start(
        device(),
        channelId,
        projectId,
        "project",
        token,
      );
      const call = async (name, input) => {
        const reply = await agent.rpc("tools/call", {
          name,
          arguments: { rdb, branch: issueId, ...input },
        });
        assert.ok(!reply.isError, reply.content[0].text);
      };
      await call("table_create", {
        schema: "public",
        table: "agent_moved",
        columns: [
          { name: "id", type: "bigint", primaryKey: true },
          { name: "name", type: "text" },
        ],
      });
      await call("row_insert", {
        schema: "public",
        table: "agent_moved",
        values: { id: "7", name: "Moved" },
      });
      await call("table_alter", {
        schema: "public",
        table: "customers",
        addColumn: { name: "segment", type: "text" },
      });
      await call("data_execute", {
        sql: "update public.customers set segment='active' where id=1",
      });
      agent.finish();

      const issue = await view(issueId);
      const signed = issue.changes.filter((c) => c.recordedAgent === agentId);
      assert.equal(signed.length, 4);
      const signedIds = new Set(signed.map((c) => c.id));
      const proofOf = (c) =>
        device()
          .agents.store.db.prepare(
            "SELECT proof FROM data_recording_proofs WHERE change_id=? AND version=?",
          )
          .get(c.id, c.version).proof;
      const original = await view("original");
      await device().command("local.data.move", {
        rdb,
        expectedWorkspaceId: rdb,
        expectedMemberId: b.id,
        branch: issueId,
        requestId: postId(),
        baseHash: issue.hash,
        destinationBranch: "original",
        destinationHash: original.hash,
        changes: signed.map(({ id, version }) => ({ id, version })),
      });
      await restart(b, connection.origin);
      assert.ok(
        (await view(issueId)).changes.every((c) => !signedIds.has(c.id)),
      );
      const moved = await view("original");
      const kept = moved.changes.filter((c) => signedIds.has(c.id));
      assert.equal(kept.length, 4);
      for (const change of kept)
        assert.ok(proofOf(change).startsWith("move1."));

      const before = (await invoke(a, "dataHistory.list", { rdb })).items
        .length;
      const receipt = await device().command("local.data.apply", {
        rdb,
        expectedWorkspaceId: rdb,
        expectedMemberId: b.id,
        branch: "original",
        requestId: postId(),
        baseHash: moved.hash,
        targetIds: [...new Set(kept.map((c) => c.targetId))],
      });
      assert.equal(receipt.state, "applied");
      assert.deepEqual(
        receipt.history.changes
          .map((c) => [c.id, c.recordedBy, c.recordedAgent])
          .sort(),
        signed.map((c) => [c.id, b.id, agentId]).sort(),
      );
      assert.equal(
        (await invoke(a, "dataHistory.list", { rdb })).items.length,
        before + 1,
      );
      assert.deepEqual(
        (await view("original")).changes.map((c) => c.id),
        original.changes.map((c) => c.id),
      );
      // The other member reads both tables on Original.
      assert.deepEqual(
        (
          await invoke(a, "table.rows", {
            rdb,
            schema: "public",
            table: "agent_moved",
          })
        ).rows.map((r) => [r.values.id, r.values.name]),
        [["7", "Moved"]],
      );
      assert.deepEqual(
        (
          await invoke(a, "table.rows", {
            rdb,
            schema: "public",
            table: "customers",
          })
        ).rows
          .map((r) => [r.values.id, r.values.segment])
          .sort(),
        [
          ["1", "active"],
          ["2", null],
        ],
      );
    },
  );
});

// P-284 2a: referenced parent row delete and key update are judged against the
// data branch's actual state (including child deletes/edits/inserts on the same
// Issue branch, PR + local layering, and staged new tables). Original stays
// untouched until a second member approves and merges the PR.
test("P-284 2a branch-aware referenced row delete and key update with PR approval and merge", async (t) => {
  await withRecordedCheckout(
    t,
    async ({ a, b, db, rdb, issueId, device, invoke, view }) => {
      await db.$client.begin(async (tx) => {
        await tx`set local role ws_sql_writer`;
        await tx`
          create table public.p284_accounts (
            id bigint generated by default as identity primary key,
            name text not null
          )`;
        await tx`
          create table public.p284_deals (
            id bigint generated by default as identity primary key,
            account_id bigint references public.p284_accounts(id) on delete no action on update no action,
            title text not null
          )`;
        await tx`
          create table public.p284_restrict (
            id bigint generated by default as identity primary key,
            account_id bigint references public.p284_accounts(id) on delete restrict on update restrict
          )`;
        await tx`
          create table public.p284_cascade (
            id bigint generated by default as identity primary key,
            account_id bigint references public.p284_accounts(id) on delete cascade on update cascade
          )`;
        await tx`
          create table public.p284_setnull (
            id bigint generated by default as identity primary key,
            account_id bigint references public.p284_accounts(id) on delete set null on update set null
          )`;
        await tx`
          create table public.p284_setdefault (
            id bigint generated by default as identity primary key,
            account_id bigint default 1 references public.p284_accounts(id) on delete set default on update set default
          )`;
        await tx`
          insert into public.p284_accounts(id, name) values
            (1, 'Acme'),
            (2, 'Globex'),
            (3, 'Soylent'),
            (4, 'Umbrella'),
            (5, 'Wayne'),
            (6, 'Stark'),
            (7, 'Initech')`;
        await tx`select setval(pg_get_serial_sequence('public.p284_accounts', 'id'), 7, true)`;
        await tx`insert into public.p284_deals(id, account_id, title) values (10, 1, 'Renewal'), (11, 6, 'Mixed')`;
        await tx`select setval(pg_get_serial_sequence('public.p284_deals', 'id'), 11, true)`;
        await tx`insert into public.p284_restrict(id, account_id) values (20, 2)`;
        await tx`select setval(pg_get_serial_sequence('public.p284_restrict', 'id'), 20, true)`;
        await tx`insert into public.p284_cascade(id, account_id) values (30, 3), (31, 6)`;
        await tx`select setval(pg_get_serial_sequence('public.p284_cascade', 'id'), 31, true)`;
        await tx`insert into public.p284_setnull(id, account_id) values (40, 4)`;
        await tx`select setval(pg_get_serial_sequence('public.p284_setnull', 'id'), 40, true)`;
        await tx`insert into public.p284_setdefault(id, account_id) values (50, 5)`;
        await tx`select setval(pg_get_serial_sequence('public.p284_setdefault', 'id'), 50, true)`;
        await tx`grant select on public.p284_accounts, public.p284_deals, public.p284_restrict, public.p284_cascade, public.p284_setnull, public.p284_setdefault to ws_sql_reader`;
      });
      await trackOriginalTables(db.$client);
      await invoke(a, "rdb.refreshStructure", { rdbId: rdb });
      await invoke(a, "rdb.update", { rdbId: rdb, require_review: true });

      const scope = {
        rdb,
        branch: issueId,
        expectedMemberId: b.id,
        expectedWorkspaceId: rdb,
      };
      const { tables } = await invoke(b, "table.list", {
        rdb,
        schema: "public",
      });
      const oidOf = (name) => tables.find((item) => item.name === name).oid;
      const readOriginal = async (table) =>
        (
          await invoke(a, "table.rows", {
            rdb,
            branch: "original",
            schema: "public",
            table,
            local_changes: [],
          })
        ).rows;
      const readIssue = async (table) =>
        (
          await invoke(b, "table.rows", {
            rdb,
            branch: issueId,
            schema: "public",
            table,
            local_changes: (await view(issueId)).changes,
          })
        ).rows;
      const selector = (table, row) => ({
        rdb,
        branch: issueId,
        schema: "public",
        table,
        relationOid: oidOf(table),
        row_key: row.rowKey,
      });
      const observe = async (target) => {
        const { conflicts, ...witness } = await invoke(b, "row.beginEdit", {
          ...target,
          local_changes: (await view(issueId)).changes,
        });
        assert.equal(conflicts?.length ?? 0, 0);
        return witness;
      };
      const record = async (command, input) => {
        const snap = await view(issueId);
        const output = await invoke(b, command, {
          rdb,
          branch: issueId,
          local_changes: snap.changes,
          ...input,
        });
        await device().command("local.data.record", {
          ...scope,
          requestId: postId(),
          baseHash: snap.hash,
          changes: output.changes,
        });
        return output;
      };

      const accountById = async (id) =>
        (await readIssue("p284_accounts")).find((r) => r.values.id === id);

      const noActionMsg = /^Rows in other tables refer to this row\.$/;

      // 1. NO ACTION, RESTRICT, and mixed (NO ACTION + CASCADE) refusals.
      // Pure CASCADE, SET NULL, SET DEFAULT calculate parent + child changes (P-284 2b).
      for (const id of ["1", "2", "6"]) {
        const target = selector("p284_accounts", await accountById(id));
        const witness = await observe(target);
        await assert.rejects(
          invoke(b, "row.delete", {
            ...target,
            ...witness,
            local_changes: (await view(issueId)).changes,
          }),
          { code: "conflict", message: noActionMsg },
        );
        await assert.rejects(
          invoke(b, "row.update", {
            ...target,
            ...witness,
            local_changes: (await view(issueId)).changes,
            values: { id: String(Number(id) + 900) },
          }),
          { code: "conflict", message: noActionMsg },
        );
      }
      for (const [id, childTable, delOp, updOp] of [
        ["3", "p284_cascade", "delete", "update"],
        ["4", "p284_setnull", "update", "update"],
        ["5", "p284_setdefault", "update", "update"],
      ]) {
        const target = selector("p284_accounts", await accountById(id));
        const witness = await observe(target);
        const delRes = await invoke(b, "row.delete", {
          ...target,
          ...witness,
          local_changes: (await view(issueId)).changes,
        });
        assert.equal(delRes.changes.length, 2);
        assert.equal(delRes.changes[0].tableName, childTable);
        assert.equal(delRes.changes[0].op, delOp);
        assert.equal(delRes.changes[1].tableName, "p284_accounts");
        assert.equal(delRes.changes[1].op, "delete");
        assert.deepEqual(
          delRes.changes[0].cascadeGroups,
          delRes.changes[1].cascadeGroups,
        );
        assert.equal(delRes.changes[0].cascadeGroups?.length, 1);

        const updRes = await invoke(b, "row.update", {
          ...target,
          ...witness,
          local_changes: (await view(issueId)).changes,
          values: { id: String(Number(id) + 900) },
        });
        assert.equal(updRes.changes.length, 2);
        assert.ok(
          updRes.changes.some(
            (c) => c.tableName === childTable && c.op === updOp,
          ),
        );
        assert.ok(
          updRes.changes.some(
            (c) => c.tableName === "p284_accounts" && c.op === "update",
          ),
        );
        assert.deepEqual(
          updRes.changes[0].cascadeGroups,
          updRes.changes[1].cascadeGroups,
        );
      }

      // 2. Branch-inserted child blocks deleting/rekeying an unreferenced parent,
      // and removing that branch-inserted child allows it again.
      await record("row.insert", {
        schema: "public",
        table: "p284_deals",
        values: { account_id: "7", title: "Branch deal" },
      });
      const initech = selector("p284_accounts", await accountById("7"));
      const initechWitness = await observe(initech);
      await assert.rejects(
        invoke(b, "row.delete", {
          ...initech,
          ...initechWitness,
          local_changes: (await view(issueId)).changes,
        }),
        { code: "conflict", message: noActionMsg },
      );
      const branchDealRow = (await readIssue("p284_deals")).find(
        (r) => r.values.title === "Branch deal",
      );
      const branchDealTarget = selector("p284_deals", branchDealRow);
      await record("row.delete", {
        ...branchDealTarget,
        ...(await observe(branchDealTarget)),
      });

      // 3. Staged new table on the branch referencing Initech blocks parent delete
      // until the staged child row is removed.
      await record("table.create", {
        schema: "public",
        table: "p284_staged_child",
        columns: [
          {
            name: "id",
            type: "bigint",
            primaryKey: true,
            defaultValue: "generated by default as identity",
          },
          {
            name: "account_id",
            type: "bigint",
            references: {
              schema: "public",
              table: "p284_accounts",
              column: "id",
              onDelete: "NO ACTION",
            },
          },
        ],
      });
      const stagedCreate = (await view(issueId)).changes.find(
        (c) => c.op === "structure" && c.tableName === "p284_staged_child",
      );
      const createdTable = {
        id: stagedCreate.id,
        version: stagedCreate.version,
        targetId: stagedCreate.targetId,
      };
      await record("row.insert", {
        schema: "public",
        table: "p284_staged_child",
        createdTable,
        values: { account_id: "7" },
      });
      await assert.rejects(
        invoke(b, "row.delete", {
          ...initech,
          ...(await observe(initech)),
          local_changes: (await view(issueId)).changes,
        }),
        { code: "conflict", message: noActionMsg },
      );
      const stagedSnap = await view(issueId);
      const stagedRowChange = stagedSnap.changes.find(
        (c) => c.op === "insert" && c.tableName === "p284_staged_child",
      );
      await device().command("local.data.discard", {
        ...scope,
        requestId: postId(),
        baseHash: stagedSnap.hash,
        changes: [
          { id: stagedRowChange.id, version: stagedRowChange.version },
          { id: stagedCreate.id, version: stagedCreate.version },
        ],
      });

      // 4. Edit parent first, then delete child, then delete parent on the SAME
      // Issue branch (exercises foldRowChange seq advancement + branch state).
      const acmeTarget = selector("p284_accounts", await accountById("1"));
      await record("row.update", {
        ...acmeTarget,
        ...(await observe(acmeTarget)),
        values: { name: "Acme Edited" },
      });
      const deal10 = selector(
        "p284_deals",
        (await readIssue("p284_deals")).find((r) => r.values.id === "10"),
      );
      await record("row.delete", { ...deal10, ...(await observe(deal10)) });
      await record("row.delete", {
        ...acmeTarget,
        ...(await observe(acmeTarget)),
      });

      // 5. Repoint RESTRICT child FK to NULL, then update parent's referenced key.
      const restrict20 = selector(
        "p284_restrict",
        (await readIssue("p284_restrict")).find((r) => r.values.id === "20"),
      );
      await record("row.update", {
        ...restrict20,
        ...(await observe(restrict20)),
        values: { account_id: null },
      });
      const globexTarget = selector("p284_accounts", await accountById("2"));
      await record("row.update", {
        ...globexTarget,
        ...(await observe(globexTarget)),
        values: { id: "200" },
      });

      // 6. Delete CASCADE child first on the same branch, then delete its parent.
      const cascade30 = selector(
        "p284_cascade",
        (await readIssue("p284_cascade")).find((r) => r.values.id === "30"),
      );
      await record("row.delete", {
        ...cascade30,
        ...(await observe(cascade30)),
      });
      const soylentTarget = selector("p284_accounts", await accountById("3"));
      await record("row.delete", {
        ...soylentTarget,
        ...(await observe(soylentTarget)),
      });

      // 7. Original is completely untouched before PR merge (member A reads Original).
      assert.deepEqual(
        (await readOriginal("p284_accounts")).map((r) => [
          r.values.id,
          r.values.name,
        ]),
        [
          ["1", "Acme"],
          ["2", "Globex"],
          ["3", "Soylent"],
          ["4", "Umbrella"],
          ["5", "Wayne"],
          ["6", "Stark"],
          ["7", "Initech"],
        ],
      );
      assert.equal((await readOriginal("p284_deals")).length, 2);
      assert.equal(
        (await readOriginal("p284_restrict"))[0].values.account_id,
        "2",
      );
      assert.equal((await readOriginal("p284_cascade")).length, 2);

      // 8. Upload PR v1 with deals/accounts/restrict/cascade changes + setnull child delete.
      const setnull40 = selector(
        "p284_setnull",
        (await readIssue("p284_setnull")).find((r) => r.values.id === "40"),
      );
      await record("row.delete", {
        ...setnull40,
        ...(await observe(setnull40)),
      });
      const uploadSnap = await view(issueId);
      const selectedTargets = [
        ...new Set(
          uploadSnap.changes
            .filter((c) => c.tableName?.startsWith("p284_"))
            .map((c) => c.targetId),
        ),
      ];
      const pr = await device().command("local.data.upload", {
        ...scope,
        baseHash: uploadSnap.hash,
        targetIds: selectedTargets,
        destination: "create_pull_request",
        title: "P-284 branch referenced deletes",
        body: "Delete children before parents",
        draft: false,
      });

      // 9. PR + local layering: setnull40 delete is now in PR v1; locally delete Umbrella (id=4).
      const umbrellaTarget = selector("p284_accounts", await accountById("4"));
      await record("row.delete", {
        ...umbrellaTarget,
        ...(await observe(umbrellaTarget)),
      });
      const v2Snap = await view(issueId);
      const v2Targets = [
        ...new Set(
          v2Snap.changes
            .filter((c) => c.tableName === "p284_accounts")
            .map((c) => c.targetId),
        ),
      ];
      const added = await device().command("local.data.upload", {
        ...scope,
        baseHash: v2Snap.hash,
        targetIds: v2Targets,
        destination: "add_to_pull_request",
        pullRequestId: pr.requestId,
        expectedDataVersion: 1,
      });
      assert.equal(added.dataVersion, 2);

      // 10. PR conflict check reports 0 conflicts (only review_required before approval)
      // and Original is still untouched.
      const checked = await invoke(a, "pullRequest.checkData", {
        pullRequestId: pr.requestId,
      });
      assert.deepEqual(checked.mergeBlock, { code: "review_required" });
      assert.ok(
        checked.databases[0].targets.every((t) => t.conflictCount === 0),
      );
      assert.equal((await readOriginal("p284_accounts")).length, 7);

      // 11. Second member (A) approves, checkData reports no mergeBlock, and A merges.
      await invoke(a, "thread.create", {
        id: postId(),
        parentThreadId: pr.requestId,
        body: "Looks good",
        review: { verdict: "approve", data_version: 2 },
      });
      assert.equal(
        (
          await invoke(a, "pullRequest.checkData", {
            pullRequestId: pr.requestId,
          })
        ).mergeBlock,
        null,
      );
      const merged = await invoke(a, "pullRequest.merge", {
        pullRequestId: pr.requestId,
        expectedDataVersion: 2,
      });
      assert.ok(merged.applyId);

      // 12. Verify Original reflects every merged change cleanly.
      assert.deepEqual(
        (await readOriginal("p284_accounts"))
          .map((r) => [r.values.id, r.values.name])
          .sort((x, y) => Number(x[0]) - Number(y[0])),
        [
          ["5", "Wayne"],
          ["6", "Stark"],
          ["7", "Initech"],
          ["200", "Globex"],
        ],
      );
      assert.deepEqual(
        (await readOriginal("p284_deals")).map((r) => r.values.id),
        ["11"],
      );
      assert.deepEqual(
        (await readOriginal("p284_restrict")).map((r) => [
          r.values.id,
          r.values.account_id,
        ]),
        [["20", null]],
      );
      assert.deepEqual(
        (await readOriginal("p284_cascade")).map((r) => r.values.id),
        ["31"],
      );
      assert.deepEqual(await readOriginal("p284_setnull"), []);
      const history = await invoke(a, "dataHistory.get", {
        rdb,
        id: merged.applyId,
      });
      assert.equal(history.changes.length, 8);

      // 13. dataHistory.revert on an inserted parent row conflicts while a child
      // refers to it, and succeeds once that child is deleted on the branch.
      await invoke(a, "rdb.update", { rdbId: rdb, require_review: false });
      const origSnap1 = await view("original");
      const insParent = await invoke(b, "row.insert", {
        rdb,
        branch: "original",
        schema: "public",
        table: "p284_accounts",
        values: { name: "RevertTarget" },
        local_changes: origSnap1.changes,
      });
      await device().command("local.data.record", {
        rdb,
        branch: "original",
        expectedMemberId: b.id,
        expectedWorkspaceId: rdb,
        requestId: postId(),
        baseHash: origSnap1.hash,
        changes: insParent.changes,
      });
      const origSnap2 = await view("original");
      const insParentChange = origSnap2.changes.find(
        (c) => c.tableName === "p284_accounts",
      );
      const appliedParent = await device().command("local.data.apply", {
        rdb,
        branch: "original",
        expectedMemberId: b.id,
        expectedWorkspaceId: rdb,
        requestId: postId(),
        baseHash: origSnap2.hash,
        targetIds: [insParentChange.targetId],
      });
      assert.equal(appliedParent.state, "applied");
      const revertAccount = (await readOriginal("p284_accounts")).find(
        (r) => r.values.name === "RevertTarget",
      );
      await db.$client.begin(async (tx) => {
        await tx`set local role ws_sql_writer`;
        await tx`insert into public.p284_deals(id, account_id, title) values (99, ${revertAccount.values.id}::bigint, 'Blocks revert')`;
      });
      const blockedRevert = await invoke(b, "dataHistory.revert", {
        id: appliedParent.history.id,
        branch: "original",
        local_changes: (await view("original")).changes,
      });
      assert.equal(blockedRevert.changes.length, 0);
      assert.deepEqual(blockedRevert.conflicts, [insParentChange.id]);
      const blockingDeal = selector(
        "p284_deals",
        (await readOriginal("p284_deals")).find((r) => r.values.id === "99"),
      );
      const blockingDealOrig = { ...blockingDeal, branch: "original" };
      const dealWitness = await invoke(b, "row.beginEdit", {
        ...blockingDealOrig,
        local_changes: (await view("original")).changes,
      });
      const delDeal = await invoke(b, "row.delete", {
        ...blockingDealOrig,
        originalRowId: dealWitness.originalRowId,
        before: dealWitness.before,
        local_changes: (await view("original")).changes,
      });
      const origSnap3 = await view("original");
      await device().command("local.data.record", {
        rdb,
        branch: "original",
        expectedMemberId: b.id,
        expectedWorkspaceId: rdb,
        requestId: postId(),
        baseHash: origSnap3.hash,
        changes: delDeal.changes,
      });
      const allowedRevert = await invoke(b, "dataHistory.revert", {
        id: appliedParent.history.id,
        branch: "original",
        local_changes: (await view("original")).changes,
      });
      assert.equal(allowedRevert.changes.length, 1);
      assert.equal(allowedRevert.changes[0].op, "delete");
      assert.deepEqual(allowedRevert.conflicts, []);
    },
  );
});

// P-284 2a: when a referenced parent delete fails at Apply or PR merge time
// (either NO ACTION 23503 or unrecorded CASCADE guard), zero partial changes
// are committed and no child row is cascade-mutated.
test("P-284 2a failure leaves zero partial apply on direct Apply and PR merge", async (t) => {
  await withRecordedCheckout(
    t,
    async ({ a, b, db, rdb, issueId, device, invoke, view }) => {
      await db.$client.begin(async (tx) => {
        await tx`set local role ws_sql_writer`;
        await tx`
          create table public.p284_parent (
            id bigint generated by default as identity primary key,
            name text not null
          )`;
        await tx`
          create table public.p284_child_noaction (
            id bigint generated by default as identity primary key,
            parent_id bigint references public.p284_parent(id) on delete no action
          )`;
        await tx`
          create table public.p284_child_cascade (
            id bigint generated by default as identity primary key,
            parent_id bigint references public.p284_parent(id) on delete cascade
          )`;
        await tx`
          insert into public.p284_parent(id, name) values
            (1, 'Bystander'),
            (2, 'TargetNoAction'),
            (3, 'TargetCascade')`;
        await tx`select setval(pg_get_serial_sequence('public.p284_parent', 'id'), 3, true)`;
        await tx`grant select on public.p284_parent, public.p284_child_noaction, public.p284_child_cascade to ws_sql_reader`;
      });
      await trackOriginalTables(db.$client);
      await invoke(a, "rdb.refreshStructure", { rdbId: rdb });
      await invoke(a, "rdb.update", { rdbId: rdb, require_review: false });

      const { tables } = await invoke(b, "table.list", {
        rdb,
        schema: "public",
      });
      const oidOf = (name) => tables.find((item) => item.name === name).oid;
      const readOriginal = async (table) =>
        (
          await invoke(a, "table.rows", {
            rdb,
            branch: "original",
            schema: "public",
            table,
            local_changes: [],
          })
        ).rows;
      const selector = (branch, table, row) => ({
        rdb,
        branch,
        schema: "public",
        table,
        relationOid: oidOf(table),
        row_key: row.rowKey,
      });
      const recordOn = async (branch, command, input) => {
        const snap = await view(branch);
        const output = await invoke(b, command, {
          rdb,
          branch,
          local_changes: snap.changes,
          ...input,
        });
        await device().command("local.data.record", {
          rdb,
          branch,
          expectedMemberId: b.id,
          expectedWorkspaceId: rdb,
          requestId: postId(),
          baseHash: snap.hash,
          changes: output.changes,
        });
      };
      const observeOn = async (branch, target) => {
        const { conflicts, ...witness } = await invoke(b, "row.beginEdit", {
          ...target,
          local_changes: (await view(branch)).changes,
        });
        assert.equal(conflicts?.length ?? 0, 0);
        return witness;
      };

      // Part A: Direct Apply with concurrent NO ACTION child row -> 0 partial apply.
      const rows1 = await readOriginal("p284_parent");
      const bystander = selector("original", "p284_parent", rows1[0]);
      const targetNA = selector("original", "p284_parent", rows1[1]);
      await recordOn("original", "row.update", {
        ...bystander,
        ...(await observeOn("original", bystander)),
        values: { name: "ShouldRollbackNA" },
      });
      await recordOn("original", "row.delete", {
        ...targetNA,
        ...(await observeOn("original", targetNA)),
      });
      // Concurrent insert of NO ACTION child row on Original before Apply.
      await db.$client.begin(async (tx) => {
        await tx`set local role ws_sql_writer`;
        await tx`insert into public.p284_child_noaction(id, parent_id) values (100, 2)`;
      });
      const snapA = await view("original");
      const targetsA = [
        ...new Set(
          snapA.changes
            .filter((c) => c.tableName === "p284_parent")
            .map((c) => c.targetId),
        ),
      ];
      const receiptA = await device().command("local.data.apply", {
        rdb,
        branch: "original",
        expectedMemberId: b.id,
        expectedWorkspaceId: rdb,
        requestId: postId(),
        baseHash: snapA.hash,
        targetIds: targetsA,
      });
      assert.equal(receiptA.state, "conflicts");
      // Bystander was NOT partially updated and TargetNoAction was NOT deleted.
      assert.deepEqual(
        (await readOriginal("p284_parent")).map((r) => [
          r.values.id,
          r.values.name,
        ]),
        [
          ["1", "Bystander"],
          ["2", "TargetNoAction"],
          ["3", "TargetCascade"],
        ],
      );
      // Discard failed original changes before Part B.
      const discardA = await view("original");
      await device().command("local.data.discard", {
        rdb,
        branch: "original",
        expectedMemberId: b.id,
        expectedWorkspaceId: rdb,
        requestId: postId(),
        baseHash: discardA.hash,
        changes: discardA.changes
          .filter((c) => c.tableName === "p284_parent")
          .map(({ id, version }) => ({ id, version })),
      });

      // Part B: Direct Apply with concurrent CASCADE child row -> 0 partial apply
      // AND child row is NOT silently cascade-deleted.
      const rows2 = await readOriginal("p284_parent");
      const bystander2 = selector("original", "p284_parent", rows2[0]);
      const targetCas = selector("original", "p284_parent", rows2[2]);
      await recordOn("original", "row.update", {
        ...bystander2,
        ...(await observeOn("original", bystander2)),
        values: { name: "ShouldRollbackCascade" },
      });
      await recordOn("original", "row.delete", {
        ...targetCas,
        ...(await observeOn("original", targetCas)),
      });
      await db.$client.begin(async (tx) => {
        await tx`set local role ws_sql_writer`;
        await tx`insert into public.p284_child_cascade(id, parent_id) values (200, 3)`;
      });
      const snapB = await view("original");
      const targetsB = [
        ...new Set(
          snapB.changes
            .filter((c) => c.tableName === "p284_parent")
            .map((c) => c.targetId),
        ),
      ];
      const receiptB = await device().command("local.data.apply", {
        rdb,
        branch: "original",
        expectedMemberId: b.id,
        expectedWorkspaceId: rdb,
        requestId: postId(),
        baseHash: snapB.hash,
        targetIds: targetsB,
      });
      assert.equal(receiptB.state, "conflicts");
      assert.deepEqual(
        (await readOriginal("p284_parent")).map((r) => [
          r.values.id,
          r.values.name,
        ]),
        [
          ["1", "Bystander"],
          ["2", "TargetNoAction"],
          ["3", "TargetCascade"],
        ],
      );
      assert.deepEqual(
        (await readOriginal("p284_child_cascade")).map((r) => r.values.id),
        ["200"],
      );

      // Part C: PR checkData and merge detect concurrent CASCADE child row and
      // roll back with 0 partial apply and no unrecorded cascade.
      await db.$client.begin(async (tx) => {
        await tx`set local role ws_sql_writer`;
        await tx`delete from public.p284_child_cascade where id = 200`;
      });
      await invoke(a, "rdb.update", { rdbId: rdb, require_review: true });
      const rows3 = await readOriginal("p284_parent");
      const bystanderIssue = selector(issueId, "p284_parent", rows3[0]);
      const targetCasIssue = selector(issueId, "p284_parent", rows3[2]);
      await recordOn(issueId, "row.update", {
        ...bystanderIssue,
        ...(await observeOn(issueId, bystanderIssue)),
        values: { name: "ShouldRollbackPR" },
      });
      await recordOn(issueId, "row.delete", {
        ...targetCasIssue,
        ...(await observeOn(issueId, targetCasIssue)),
      });
      const snapC = await view(issueId);
      const targetsC = [
        ...new Set(
          snapC.changes
            .filter((c) => c.tableName === "p284_parent")
            .map((c) => c.targetId),
        ),
      ];
      const pr = await device().command("local.data.upload", {
        rdb,
        branch: issueId,
        expectedMemberId: b.id,
        expectedWorkspaceId: rdb,
        baseHash: snapC.hash,
        targetIds: targetsC,
        destination: "create_pull_request",
        title: "P-284 concurrent cascade check",
        body: "Delete unreferenced parent",
        draft: false,
      });
      const preCheck = await invoke(a, "pullRequest.checkData", {
        pullRequestId: pr.requestId,
      });
      assert.deepEqual(preCheck.mergeBlock, { code: "review_required" });
      assert.ok(
        preCheck.databases[0].targets.every((t) => t.conflictCount === 0),
      );
      // Concurrently insert a CASCADE child row on Original before PR merge.
      await db.$client.begin(async (tx) => {
        await tx`set local role ws_sql_writer`;
        await tx`insert into public.p284_child_cascade(id, parent_id) values (201, 3)`;
      });
      const rechecked = await invoke(a, "pullRequest.checkData", {
        pullRequestId: pr.requestId,
      });
      assert.deepEqual(rechecked.mergeBlock, { code: "conflicts" });
      assert.equal(rechecked.databases[0].targets[0].conflictCount, 1);
      await invoke(a, "thread.create", {
        id: postId(),
        parentThreadId: pr.requestId,
        body: "Approved before conflict",
        review: { verdict: "approve", data_version: 1 },
      });
      await assert.rejects(
        invoke(a, "pullRequest.merge", {
          pullRequestId: pr.requestId,
          expectedDataVersion: 1,
        }),
        { code: "not_mergeable", message: "Conflicts with original data" },
      );
      assert.deepEqual(
        (await readOriginal("p284_parent")).map((r) => [
          r.values.id,
          r.values.name,
        ]),
        [
          ["1", "Bystander"],
          ["2", "TargetNoAction"],
          ["3", "TargetCascade"],
        ],
      );
      assert.deepEqual(
        (await readOriginal("p284_child_cascade")).map((r) => r.values.id),
        ["201"],
      );
    },
  );
});

// P-284 2b Slice 1: Parent DELETE + Child ON DELETE CASCADE vertical slice:
// device record -> target bundling -> two-member PR -> Diff -> approve ->
// merge (retry idempotent) -> History -> Revert -> re-merge -> concurrent child
// safety rollback.
test("P-284 2b Slice 1: parent delete cascades child delete end-to-end (PR, Diff, History, Revert, concurrency)", async (t) => {
  await withRecordedCheckout(
    t,
    async ({
      a,
      b,
      db,
      rdb,
      projectId,
      channelId,
      issueId,
      device,
      invoke,
      view,
    }) => {
      const { threads } = await import(
        "../../packages/db/src/schema/conversations.ts"
      );
      const { projectIssues } = await import(
        "../../packages/db/src/schema/projects.ts"
      );
      let nextIssueNumber = 10;
      const createIssue = async (title) => {
        const id = postId();
        await db.insert(threads).values({
          id,
          isPrivate: false,
          rootId: id,
          path: [],
          authorId: b.id,
          channelId,
          body: title,
        });
        await db.insert(projectIssues).values({
          threadId: id,
          projectId,
          number: nextIssueNumber++,
          title,
        });
        return id;
      };
      await db.$client.begin(async (tx) => {
        await tx`set local role ws_sql_writer`;
        await tx`
          create table public.p284b_accounts (
            id bigint generated by default as identity primary key,
            name text not null
          )`;
        await tx`
          create table public.p284b_orders (
            id bigint generated by default as identity primary key,
            account_id bigint not null references public.p284b_accounts(id) on delete cascade,
            label text not null
          )`;
        await tx`
          create table public.p284b_notes (
            id bigint generated by default as identity primary key,
            body text not null
          )`;
        await tx`insert into public.p284b_accounts(id, name) values (1, 'Acme'), (2, 'Globex')`;
        await tx`select setval(pg_get_serial_sequence('public.p284b_accounts', 'id'), 2, true)`;
        await tx`insert into public.p284b_orders(id, account_id, label) values (10, 1, 'Order A'), (11, 1, 'Order B'), (12, 2, 'Order C')`;
        await tx`select setval(pg_get_serial_sequence('public.p284b_orders', 'id'), 12, true)`;
        await tx`insert into public.p284b_notes(id, body) values (100, 'Independent')`;
        await tx`select setval(pg_get_serial_sequence('public.p284b_notes', 'id'), 100, true)`;
        await tx`grant select on public.p284b_accounts, public.p284b_orders, public.p284b_notes to ws_sql_reader`;
      });
      await trackOriginalTables(db.$client);
      await invoke(a, "rdb.refreshStructure", { rdbId: rdb });
      await invoke(a, "rdb.update", { rdbId: rdb, require_review: true });

      const { deviceTargetSelectionGraph, toggleExcludedTargetSelection } =
        await import("@work-system/protocol/device-data");

      const { tables } = await invoke(b, "table.list", {
        rdb,
        schema: "public",
      });
      const oidOf = (name) => tables.find((item) => item.name === name).oid;
      const readOriginal = async (table) =>
        (
          await invoke(a, "table.rows", {
            rdb,
            branch: "original",
            schema: "public",
            table,
            local_changes: [],
          })
        ).rows;
      const readIssue = async (table, branch = issueId) =>
        (
          await invoke(b, "table.rows", {
            rdb,
            branch,
            schema: "public",
            table,
            local_changes: (await view(branch)).changes,
          })
        ).rows;
      const scopeFor = (branch = issueId) => ({
        rdb,
        branch,
        expectedMemberId: b.id,
        expectedWorkspaceId: rdb,
      });
      const observe = async (table, row, branch = issueId) => {
        const target = {
          rdb,
          branch,
          schema: "public",
          table,
          relationOid: oidOf(table),
          row_key: row.rowKey,
        };
        const { conflicts, ...witness } = await invoke(b, "row.beginEdit", {
          ...target,
          local_changes: (await view(branch)).changes,
        });
        assert.equal(conflicts?.length ?? 0, 0);
        return { target, witness };
      };

      // 1. Delete Account(1) -> automatically calculates Order(10), Order(11) deletes + Account(1) delete.
      const acmeRow = (await readIssue("p284b_accounts")).find(
        (r) => r.values.id === "1",
      );
      const { target: acmeTarget, witness: acmeWitness } = await observe(
        "p284b_accounts",
        acmeRow,
      );
      const snap1 = await view(issueId);
      const delOut = await invoke(b, "row.delete", {
        ...acmeTarget,
        ...acmeWitness,
        local_changes: snap1.changes,
      });
      assert.equal(delOut.changes.length, 3);
      assert.deepEqual(
        delOut.changes.map((c) => [
          c.tableName,
          c.op,
          c.rowKey.oldValues[0].text,
        ]),
        [
          ["p284b_orders", "delete", "10"],
          ["p284b_orders", "delete", "11"],
          ["p284b_accounts", "delete", "1"],
        ],
      );
      const groupIds = delOut.changes.map((c) => c.cascadeGroups);
      assert.equal(groupIds[0]?.length, 1);
      assert.deepEqual(groupIds[0], groupIds[1]);
      assert.deepEqual(groupIds[0], groupIds[2]);

      await device().command("local.data.record", {
        ...scopeFor(),
        requestId: postId(),
        baseHash: snap1.hash,
        changes: delOut.changes,
      });

      // Also record an unrelated change on p284b_notes to verify independent target selection.
      const noteRow = (await readIssue("p284b_notes")).find(
        (r) => r.values.id === "100",
      );
      const { target: noteTarget, witness: noteWitness } = await observe(
        "p284b_notes",
        noteRow,
      );
      const snap2 = await view(issueId);
      const noteOut = await invoke(b, "row.update", {
        ...noteTarget,
        ...noteWitness,
        local_changes: snap2.changes,
        values: { body: "Updated note" },
      });
      await device().command("local.data.record", {
        ...scopeFor(),
        requestId: postId(),
        baseHash: snap2.hash,
        changes: noteOut.changes,
      });

      // Branch table views reflect both parent and cascaded child deletions; Original untouched.
      assert.deepEqual(
        (await readIssue("p284b_accounts"))
          .filter((r) => r.branch_status !== "deleted")
          .map((r) => r.values.id),
        ["2"],
      );
      assert.deepEqual(
        (await readIssue("p284b_orders"))
          .filter((r) => r.branch_status !== "deleted")
          .map((r) => r.values.id),
        ["12"],
      );
      assert.equal((await readOriginal("p284b_accounts")).length, 2);
      assert.equal((await readOriginal("p284b_orders")).length, 3);

      // 2. Verify target bundling (select/exclude cause & child together; notes stays independent).
      const snap3 = await view(issueId);
      const accountsTargetId = snap3.changes.find(
        (c) => c.tableName === "p284b_accounts",
      ).targetId;
      const ordersTargetId = snap3.changes.find(
        (c) => c.tableName === "p284b_orders",
      ).targetId;
      const notesTargetId = snap3.changes.find(
        (c) => c.tableName === "p284b_notes",
      ).targetId;
      const graph = deviceTargetSelectionGraph(snap3.changes);
      const excludedFromParent = toggleExcludedTargetSelection(
        [],
        graph,
        accountsTargetId,
        false,
      );
      assert.deepEqual(
        [...excludedFromParent].sort(),
        [accountsTargetId, ordersTargetId].sort(),
      );
      const excludedFromChild = toggleExcludedTargetSelection(
        [],
        graph,
        ordersTargetId,
        false,
      );
      assert.deepEqual(
        [...excludedFromChild].sort(),
        [accountsTargetId, ordersTargetId].sort(),
      );
      assert.deepEqual(
        toggleExcludedTargetSelection(
          excludedFromChild,
          graph,
          accountsTargetId,
          true,
        ),
        [],
      );
      assert.deepEqual(
        toggleExcludedTargetSelection([], graph, notesTargetId, false),
        [notesTargetId],
      );

      // 3. Upload passing ONLY accountsTargetId -> device expands to include ordersTargetId (not notes).
      const pr = await device().command("local.data.upload", {
        ...scopeFor(),
        baseHash: snap3.hash,
        targetIds: [accountsTargetId],
        destination: "create_pull_request",
        title: "P-284 2b cascade delete PR",
        body: "Delete Acme and cascade its orders",
        draft: false,
      });
      // Notes remains on device; accounts + orders were uploaded and cleared.
      assert.deepEqual(
        (await view(issueId)).changes
          .filter((c) => c.tableName?.startsWith("p284b_"))
          .map((c) => c.tableName),
        ["p284b_notes"],
      );

      // 4. Member A inspects PR summary + Diff for both parent and child tables.
      const summary = await invoke(a, "pullRequest.getDataChanges", {
        pullRequestId: pr.requestId,
        includeConflicts: true,
        includeReviewState: true,
      });
      const dbTargets = summary.databases[0].targets;
      assert.deepEqual(
        dbTargets
          .map((t) => [t.name, t.rowCounts.deleted, t.conflictCount])
          .sort(),
        [
          ["p284b_accounts", 1, 0],
          ["p284b_orders", 2, 0],
        ],
      );
      const ordersDiff = await invoke(a, "dataDiff.get", {
        pullRequestId: pr.requestId,
        rdb,
        schema: "public",
        table: "p284b_orders",
        includeConflicts: true,
      });
      assert.equal(ordersDiff.changes.length, 2);
      assert.deepEqual(ordersDiff.changes.map((c) => c.before.id.text).sort(), [
        "10",
        "11",
      ]);
      assert.equal(ordersDiff.conflicts?.length ?? 0, 0);

      // 5. Member A approves and merges (plus idempotent retry check).
      await invoke(a, "thread.create", {
        id: postId(),
        parentThreadId: pr.requestId,
        body: "Approved cascade delete",
        review: { verdict: "approve", data_version: 1 },
      });
      const merged = await invoke(a, "pullRequest.merge", {
        pullRequestId: pr.requestId,
        expectedDataVersion: 1,
      });
      const mergedRetry = await invoke(a, "pullRequest.merge", {
        pullRequestId: pr.requestId,
        expectedDataVersion: 1,
      });
      assert.equal(mergedRetry.applyId, merged.applyId);

      assert.deepEqual(
        (await readOriginal("p284b_accounts")).map((r) => r.values.id),
        ["2"],
      );
      assert.deepEqual(
        (await readOriginal("p284b_orders")).map((r) => r.values.id),
        ["12"],
      );

      // 6. History shows the merge entry under BOTH parent and child tables.
      const accountsHist = await invoke(a, "dataHistory.list", {
        rdb,
        schema: "public",
        table: "p284b_accounts",
      });
      const ordersHist = await invoke(a, "dataHistory.list", {
        rdb,
        schema: "public",
        table: "p284b_orders",
      });
      assert.equal(accountsHist.items[0].id, merged.applyId);
      assert.equal(ordersHist.items[0].id, merged.applyId);
      const fullHist = await invoke(a, "dataHistory.get", {
        rdb,
        id: merged.applyId,
      });
      assert.equal(fullHist.changes.length, 3);

      // 7. Revert the History entry on a fresh Issue branch, approve & merge -> restores parent + both child rows!
      const issue2 = await createIssue("Revert cascade delete");
      const revSnap0 = await view(issue2);
      const revOut = await invoke(b, "dataHistory.revert", {
        id: merged.applyId,
        branch: issue2,
        local_changes: revSnap0.changes,
      });
      assert.deepEqual(revOut.conflicts, []);
      assert.deepEqual(
        revOut.changes.map((c) => [c.tableName, c.op, c.after.id.text]),
        [
          ["p284b_accounts", "insert", "1"],
          ["p284b_orders", "insert", "11"],
          ["p284b_orders", "insert", "10"],
        ],
      );
      // Reverted parent + child rows share a fresh cascadeGroup for bundled upload.
      assert.equal(revOut.changes[0].cascadeGroups?.length, 1);
      assert.deepEqual(
        revOut.changes[0].cascadeGroups,
        revOut.changes[1].cascadeGroups,
      );
      assert.deepEqual(
        revOut.changes[0].cascadeGroups,
        revOut.changes[2].cascadeGroups,
      );

      await device().command("local.data.record", {
        ...scopeFor(issue2),
        requestId: postId(),
        baseHash: revSnap0.hash,
        changes: revOut.changes,
      });
      const revSnap1 = await view(issue2);
      const revAccountsTarget = revSnap1.changes.find(
        (c) => c.tableName === "p284b_accounts",
      ).targetId;
      const revPr = await device().command("local.data.upload", {
        ...scopeFor(issue2),
        baseHash: revSnap1.hash,
        targetIds: [revAccountsTarget],
        destination: "create_pull_request",
        title: "Revert cascade delete PR",
        body: "Restore Acme and its two orders",
        draft: false,
      });
      await invoke(a, "thread.create", {
        id: postId(),
        parentThreadId: revPr.requestId,
        body: "Approved revert",
        review: { verdict: "approve", data_version: 1 },
      });
      await invoke(a, "pullRequest.merge", {
        pullRequestId: revPr.requestId,
        expectedDataVersion: 1,
      });
      assert.deepEqual(
        (await readOriginal("p284b_accounts"))
          .map((r) => [r.values.id, r.values.name])
          .sort(),
        [
          ["1", "Acme"],
          ["2", "Globex"],
        ],
      );
      assert.deepEqual(
        (await readOriginal("p284b_orders"))
          .map((r) => [r.values.id, r.values.account_id, r.values.label])
          .sort(),
        [
          ["10", "1", "Order A"],
          ["11", "1", "Order B"],
          ["12", "2", "Order C"],
        ],
      );

      // 8. Concurrent unrecorded child row inserted before merge blocks merge and rolls back everything!
      const issue3 = await createIssue("Concurrent child safety");
      const globexRow = (await readIssue("p284b_accounts", issue3)).find(
        (r) => r.values.id === "2",
      );
      const { target: globexTarget, witness: globexWitness } = await observe(
        "p284b_accounts",
        globexRow,
        issue3,
      );
      const snap3a = await view(issue3);
      const delGlobex = await invoke(b, "row.delete", {
        ...globexTarget,
        ...globexWitness,
        local_changes: snap3a.changes,
      });
      assert.equal(delGlobex.changes.length, 2);
      await device().command("local.data.record", {
        ...scopeFor(issue3),
        requestId: postId(),
        baseHash: snap3a.hash,
        changes: delGlobex.changes,
      });
      const snap3b = await view(issue3);
      const pr3 = await device().command("local.data.upload", {
        ...scopeFor(issue3),
        baseHash: snap3b.hash,
        targetIds: [
          snap3b.changes.find((c) => c.tableName === "p284b_accounts").targetId,
        ],
        destination: "create_pull_request",
        title: "Delete Globex",
        body: "Delete Globex and Order C",
        draft: false,
      });
      await invoke(a, "thread.create", {
        id: postId(),
        parentThreadId: pr3.requestId,
        body: "Approved",
        review: { verdict: "approve", data_version: 1 },
      });
      // Concurrent insert of Order(13, account_id=2) directly into Original!
      await db.$client.begin(async (tx) => {
        await tx`set local role ws_sql_writer`;
        await tx`insert into public.p284b_orders(id, account_id, label) values (13, 2, 'Concurrent order')`;
      });
      const check3 = await invoke(a, "pullRequest.checkData", {
        pullRequestId: pr3.requestId,
      });
      assert.deepEqual(check3.mergeBlock, { code: "conflicts" });
      await assert.rejects(
        invoke(a, "pullRequest.merge", {
          pullRequestId: pr3.requestId,
          expectedDataVersion: 1,
        }),
        { code: "not_mergeable" },
      );
      // Rollback preserved BOTH Order(12), Order(13), and Account(2)!
      assert.deepEqual(
        (await readOriginal("p284b_accounts")).map((r) => r.values.id).sort(),
        ["1", "2"],
      );
      assert.deepEqual(
        (await readOriginal("p284b_orders")).map((r) => r.values.id).sort(),
        ["10", "11", "12", "13"],
      );
    },
  );
});

// P-284 2b Slice 2a: Key update ON UPDATE CASCADE (single & multi-level,
// folded user edit, branch-inserted child, post-merge revert safety),
// ON DELETE/UPDATE SET NULL & SET DEFAULT, 3-level & diamond cascades,
// multi-level RESTRICT refusal, and real constraint violations during cascade.
test("P-284 2b Slice 2a: key update, multi-level, diamond, SET NULL, SET DEFAULT, constraints, and Revert", async (t) => {
  await withRecordedCheckout(
    t,
    async ({
      a,
      b,
      db,
      rdb,
      projectId,
      channelId,
      issueId,
      device,
      invoke,
      view,
    }) => {
      const { threads } = await import(
        "../../packages/db/src/schema/conversations.ts"
      );
      const { projectIssues } = await import(
        "../../packages/db/src/schema/projects.ts"
      );
      let nextIssueNumber = 30;
      const createIssue = async (title) => {
        const id = postId();
        await db.insert(threads).values({
          id,
          isPrivate: false,
          rootId: id,
          path: [],
          authorId: b.id,
          channelId,
          body: title,
        });
        await db.insert(projectIssues).values({
          threadId: id,
          projectId,
          number: nextIssueNumber++,
          title,
        });
        return id;
      };

      await db.$client.begin(async (tx) => {
        await tx`set local role ws_sql_writer`;
        // 3-level hierarchy: orgs -> teams -> members (DELETE CASCADE & UPDATE CASCADE)
        await tx`
          create table public.p284c_orgs (
            id bigint generated by default as identity primary key,
            code text not null unique,
            name text not null
          )`;
        await tx`
          create table public.p284c_teams (
            id bigint generated by default as identity primary key,
            org_id bigint not null references public.p284c_orgs(id) on delete cascade on update cascade,
            org_code text unique references public.p284c_orgs(code) on delete set null on update cascade,
            title text not null
          )`;
        await tx`
          create table public.p284c_members (
            id bigint generated by default as identity primary key,
            team_id bigint not null references public.p284c_teams(id) on delete cascade,
            team_code text references public.p284c_teams(org_code) on delete set null on update cascade,
            label text not null
          )`;
        // Multi-level RESTRICT blocker on teams
        await tx`
          create table public.p284c_locks (
            id bigint generated by default as identity primary key,
            team_id bigint not null references public.p284c_teams(id) on delete restrict on update restrict
          )`;
        // SET NULL and SET DEFAULT child tables
        await tx`
          create table public.p284c_setnull (
            id bigint generated by default as identity primary key,
            org_id bigint references public.p284c_orgs(id) on delete set null on update set null
          )`;
        await tx`
          create table public.p284c_setdefault (
            id bigint generated by default as identity primary key,
            org_id bigint default 999 references public.p284c_orgs(id) on delete set default on update set default
          )`;
        // Constraint violation tables: NOT NULL + SET NULL, invalid DEFAULT + SET DEFAULT
        await tx`
          create table public.p284c_bad_setnull (
            id bigint generated by default as identity primary key,
            org_id bigint not null references public.p284c_orgs(id) on delete set null
          )`;
        await tx`
          create table public.p284c_bad_setdefault (
            id bigint generated by default as identity primary key,
            org_id bigint not null default 77777 references public.p284c_orgs(id) on delete set default
          )`;
        // Diamond cascade: d_root -> d_left, d_right (CASCADE) -> d_leaf (both SET NULL)
        await tx`create table public.p284c_d_root (id bigint primary key, name text not null)`;
        await tx`create table public.p284c_d_left (id bigint primary key, root_id bigint not null references public.p284c_d_root(id) on delete cascade)`;
        await tx`create table public.p284c_d_right (id bigint primary key, root_id bigint not null references public.p284c_d_root(id) on delete cascade)`;
        await tx`create table public.p284c_d_leaf (id bigint primary key, left_id bigint references public.p284c_d_left(id) on delete set null, right_id bigint references public.p284c_d_right(id) on delete set null)`;

        await tx`insert into public.p284c_orgs(id, code, name) values
          (1, 'ORG1', 'Alpha'),
          (2, 'ORG2', 'Beta'),
          (3, 'ORG3', 'Gamma'),
          (4, 'ORG4', 'Locked'),
          (5, 'ORG5', 'BadNull'),
          (6, 'ORG6', 'BadDefault'),
          (999, 'DEFAULT', 'Fallback')`;
        await tx`select setval(pg_get_serial_sequence('public.p284c_orgs', 'id'), 999, true)`;
        await tx`insert into public.p284c_teams(id, org_id, org_code, title) values
          (10, 1, 'ORG1', 'Team Alpha'),
          (20, 2, 'ORG2', 'Team Beta'),
          (40, 4, 'ORG4', 'Team Locked')`;
        await tx`select setval(pg_get_serial_sequence('public.p284c_teams', 'id'), 40, true)`;
        await tx`insert into public.p284c_members(id, team_id, team_code, label) values
          (100, 10, 'ORG1', 'Alice'),
          (200, 20, 'ORG2', 'Bob')`;
        await tx`select setval(pg_get_serial_sequence('public.p284c_members', 'id'), 200, true)`;
        await tx`insert into public.p284c_locks(id, team_id) values (400, 40)`;
        await tx`select setval(pg_get_serial_sequence('public.p284c_locks', 'id'), 400, true)`;
        await tx`insert into public.p284c_setnull(id, org_id) values (301, 3), (302, 2)`;
        await tx`select setval(pg_get_serial_sequence('public.p284c_setnull', 'id'), 302, true)`;
        await tx`insert into public.p284c_setdefault(id, org_id) values (311, 3), (312, 2)`;
        await tx`select setval(pg_get_serial_sequence('public.p284c_setdefault', 'id'), 312, true)`;
        await tx`insert into public.p284c_bad_setnull(id, org_id) values (501, 5)`;
        await tx`insert into public.p284c_bad_setdefault(id, org_id) values (601, 6)`;
        await tx`insert into public.p284c_d_root(id, name) values (1, 'R1')`;
        await tx`insert into public.p284c_d_left(id, root_id) values (10, 1)`;
        await tx`insert into public.p284c_d_right(id, root_id) values (20, 1)`;
        await tx`insert into public.p284c_d_leaf(id, left_id, right_id) values (30, 10, 20)`;

        await tx`grant select on public.p284c_orgs, public.p284c_teams, public.p284c_members, public.p284c_locks, public.p284c_setnull, public.p284c_setdefault, public.p284c_bad_setnull, public.p284c_bad_setdefault, public.p284c_d_root, public.p284c_d_left, public.p284c_d_right, public.p284c_d_leaf to ws_sql_reader`;
      });
      await trackOriginalTables(db.$client);
      await invoke(a, "rdb.refreshStructure", { rdbId: rdb });
      await invoke(a, "rdb.update", { rdbId: rdb, require_review: true });

      const { tables } = await invoke(b, "table.list", {
        rdb,
        schema: "public",
      });
      const oidOf = (name) => tables.find((item) => item.name === name).oid;
      const readOriginal = async (table) =>
        (
          await invoke(a, "table.rows", {
            rdb,
            branch: "original",
            schema: "public",
            table,
            local_changes: [],
          })
        ).rows;
      const readBranch = async (table, branch) =>
        (
          await invoke(b, "table.rows", {
            rdb,
            branch,
            schema: "public",
            table,
            local_changes: (await view(branch)).changes,
          })
        ).rows;
      const observe = async (table, row, branch) => {
        const target = {
          rdb,
          branch,
          schema: "public",
          table,
          relationOid: oidOf(table),
          row_key: row.rowKey,
        };
        const { conflicts, ...witness } = await invoke(b, "row.beginEdit", {
          ...target,
          local_changes: (await view(branch)).changes,
        });
        assert.equal(conflicts?.length ?? 0, 0);
        return { target, witness };
      };
      const recordChanges = async (branch, changes) => {
        const snap = await view(branch);
        await device().command("local.data.record", {
          rdb,
          branch,
          expectedMemberId: b.id,
          expectedWorkspaceId: rdb,
          requestId: postId(),
          baseHash: snap.hash,
          changes,
        });
      };

      // --- A. Multi-level RESTRICT refusal (Org 4 -> Team 40 CASCADE -> Lock 400 RESTRICT) ---
      const org4 = (await readBranch("p284c_orgs", issueId)).find(
        (r) => r.values.id === "4",
      );
      const obs4 = await observe("p284c_orgs", org4, issueId);
      await assert.rejects(
        invoke(b, "row.delete", {
          ...obs4.target,
          ...obs4.witness,
          local_changes: (await view(issueId)).changes,
        }),
        {
          code: "conflict",
          message: /^Rows in other tables refer to this row\.$/,
        },
      );

      // --- B. Real constraint violations during cascade (NOT NULL + SET NULL; missing DEFAULT + SET DEFAULT) ---
      const org5 = (await readBranch("p284c_orgs", issueId)).find(
        (r) => r.values.id === "5",
      );
      const obs5 = await observe("p284c_orgs", org5, issueId);
      await assert.rejects(
        invoke(b, "row.delete", {
          ...obs5.target,
          ...obs5.witness,
          local_changes: (await view(issueId)).changes,
        }),
        (err) =>
          err.code === "conflict" &&
          !/Rows in other tables refer to this row\./.test(err.message),
      );
      const org6 = (await readBranch("p284c_orgs", issueId)).find(
        (r) => r.values.id === "6",
      );
      const obs6 = await observe("p284c_orgs", org6, issueId);
      await assert.rejects(
        invoke(b, "row.delete", {
          ...obs6.target,
          ...obs6.witness,
          local_changes: (await view(issueId)).changes,
        }),
        (err) =>
          err.code === "conflict" &&
          !/Rows in other tables refer to this row\./.test(err.message),
      );

      // --- C. 3-level DELETE CASCADE + ON DELETE SET NULL + ON DELETE SET DEFAULT + Diamond cascade ---
      // 1) Delete Org 1 -> cascades Team 10 + Member 100
      const org1 = (await readBranch("p284c_orgs", issueId)).find(
        (r) => r.values.id === "1",
      );
      const obs1 = await observe("p284c_orgs", org1, issueId);
      const del1 = await invoke(b, "row.delete", {
        ...obs1.target,
        ...obs1.witness,
        local_changes: (await view(issueId)).changes,
      });
      assert.deepEqual(
        del1.changes.map((c) => [c.tableName, c.op]),
        [
          ["p284c_members", "delete"],
          ["p284c_teams", "delete"],
          ["p284c_orgs", "delete"],
        ],
      );
      await recordChanges(issueId, del1.changes);

      // 2) Delete Org 3 -> cascades SET NULL on p284c_setnull(301) and SET DEFAULT (999) on p284c_setdefault(311)
      const org3 = (await readBranch("p284c_orgs", issueId)).find(
        (r) => r.values.id === "3",
      );
      const obs3 = await observe("p284c_orgs", org3, issueId);
      const del3 = await invoke(b, "row.delete", {
        ...obs3.target,
        ...obs3.witness,
        local_changes: (await view(issueId)).changes,
      });
      assert.equal(del3.changes.length, 3);
      const setNullChange = del3.changes.find(
        (c) => c.tableName === "p284c_setnull",
      );
      const setDefChange = del3.changes.find(
        (c) => c.tableName === "p284c_setdefault",
      );
      assert.equal(setNullChange.op, "update");
      assert.equal(setNullChange.after.org_id.text, null);
      assert.equal(setDefChange.op, "update");
      assert.equal(setDefChange.after.org_id.text, "999");
      assert.equal(del3.changes[2].tableName, "p284c_orgs");
      await recordChanges(issueId, del3.changes);

      // 3) Diamond delete: d_root(1) -> d_left(10), d_right(20) deleted, d_leaf(30) single UPDATE (left_id=NULL, right_id=NULL)
      const dRoot1 = (await readBranch("p284c_d_root", issueId)).find(
        (r) => r.values.id === "1",
      );
      const obsDRoot = await observe("p284c_d_root", dRoot1, issueId);
      const delDiamond = await invoke(b, "row.delete", {
        ...obsDRoot.target,
        ...obsDRoot.witness,
        local_changes: (await view(issueId)).changes,
      });
      assert.equal(delDiamond.changes.length, 4);
      const leafChange = delDiamond.changes.find(
        (c) => c.tableName === "p284c_d_leaf",
      );
      assert.equal(leafChange.op, "update");
      assert.equal(leafChange.after.left_id.text, null);
      assert.equal(leafChange.after.right_id.text, null);
      assert.equal(delDiamond.changes[3].tableName, "p284c_d_root");
      await recordChanges(issueId, delDiamond.changes);

      // Upload, approve, merge PR1!
      const snapC = await view(issueId);
      const p284cTargets = [
        ...new Set(
          snapC.changes
            .filter((c) => c.tableName?.startsWith("p284c_"))
            .map((c) => c.targetId),
        ),
      ];
      const prC = await device().command("local.data.upload", {
        rdb,
        branch: issueId,
        expectedMemberId: b.id,
        expectedWorkspaceId: rdb,
        baseHash: snapC.hash,
        targetIds: p284cTargets,
        destination: "create_pull_request",
        title: "P-284 2b multi-level + SET NULL/DEFAULT + diamond",
        body: "Verify 3-level, SET NULL, SET DEFAULT, diamond",
        draft: false,
      });
      await invoke(a, "thread.create", {
        id: postId(),
        parentThreadId: prC.requestId,
        body: "Approve PR1",
        review: { verdict: "approve", data_version: 1 },
      });
      const mergedC = await invoke(a, "pullRequest.merge", {
        pullRequestId: prC.requestId,
        expectedDataVersion: 1,
      });
      assert.deepEqual(
        (await readOriginal("p284c_setnull"))
          .map((r) => [r.values.id, r.values.org_id])
          .sort(),
        [
          ["301", null],
          ["302", "2"],
        ],
      );
      assert.deepEqual(
        (await readOriginal("p284c_setdefault"))
          .map((r) => [r.values.id, r.values.org_id])
          .sort(),
        [
          ["311", "999"],
          ["312", "2"],
        ],
      );
      assert.deepEqual(
        (await readOriginal("p284c_d_leaf")).map((r) => [
          r.values.id,
          r.values.left_id,
          r.values.right_id,
        ]),
        [["30", null, null]],
      );
      assert.equal((await readOriginal("p284c_d_root")).length, 0);

      // Revert PR1 completely -> restores Org 1 + Team 10 + Member 100, Org 3 + setnull(301->3) + setdefault(311->3), and diamond!
      const revIssueC = await createIssue("Revert PR1");
      const revC = await invoke(b, "dataHistory.revert", {
        id: mergedC.applyId,
        branch: revIssueC,
        local_changes: [],
      });
      assert.deepEqual(revC.conflicts, []);
      assert.equal(revC.changes.length, 10);
      await recordChanges(revIssueC, revC.changes);
      const revSnapC = await view(revIssueC);
      const revPrC = await device().command("local.data.upload", {
        rdb,
        branch: revIssueC,
        expectedMemberId: b.id,
        expectedWorkspaceId: rdb,
        baseHash: revSnapC.hash,
        targetIds: [...new Set(revSnapC.changes.map((c) => c.targetId))],
        destination: "create_pull_request",
        title: "Revert PR1",
        body: "Restore 3-level, SET NULL, SET DEFAULT, diamond",
        draft: false,
      });
      await invoke(a, "thread.create", {
        id: postId(),
        parentThreadId: revPrC.requestId,
        body: "Approve revert PR1",
        review: { verdict: "approve", data_version: 1 },
      });
      await invoke(a, "pullRequest.merge", {
        pullRequestId: revPrC.requestId,
        expectedDataVersion: 1,
      });
      assert.deepEqual(
        (await readOriginal("p284c_members"))
          .map((r) => [r.values.id, r.values.team_id, r.values.team_code])
          .sort(),
        [
          ["100", "10", "ORG1"],
          ["200", "20", "ORG2"],
        ],
      );
      assert.deepEqual(
        (await readOriginal("p284c_setnull"))
          .map((r) => [r.values.id, r.values.org_id])
          .sort(),
        [
          ["301", "3"],
          ["302", "2"],
        ],
      );
      assert.deepEqual(
        (await readOriginal("p284c_setdefault"))
          .map((r) => [r.values.id, r.values.org_id])
          .sort(),
        [
          ["311", "3"],
          ["312", "2"],
        ],
      );
      assert.deepEqual(
        (await readOriginal("p284c_d_leaf")).map((r) => [
          r.values.id,
          r.values.left_id,
          r.values.right_id,
        ]),
        [["30", "10", "20"]],
      );

      // --- D. Key Update Cascades (ON UPDATE CASCADE 2-level + ON UPDATE SET NULL + ON UPDATE SET DEFAULT + folded user edit + branch-inserted child) ---
      const updIssue = await createIssue("Key update cascades");
      // Folded user edit on Team 20 BEFORE parent key update
      const team20 = (await readBranch("p284c_teams", updIssue)).find(
        (r) => r.values.id === "20",
      );
      const obsTeam20 = await observe("p284c_teams", team20, updIssue);
      const editTeam20 = await invoke(b, "row.update", {
        ...obsTeam20.target,
        ...obsTeam20.witness,
        local_changes: (await view(updIssue)).changes,
        values: { title: "Team Beta Renamed" },
      });
      await recordChanges(updIssue, editTeam20.changes);

      // Branch-inserted child on p284c_teams referencing Org 2 (id=2)
      const insTeam = await invoke(b, "row.insert", {
        rdb,
        branch: updIssue,
        schema: "public",
        table: "p284c_teams",
        local_changes: (await view(updIssue)).changes,
        values: { org_id: "2", title: "Branch New Team" },
      });
      await recordChanges(updIssue, insTeam.changes);

      // Now update Org 2: id 2 -> 202 AND code 'ORG2' -> 'ORG202'!
      // Triggers:
      //  - p284c_setnull(302): org_id 2 -> NULL (ON UPDATE SET NULL)
      //  - p284c_setdefault(312): org_id 2 -> 999 (ON UPDATE SET DEFAULT)
      //  - p284c_orgs(2): id 2 -> 202, code ORG2 -> ORG202
      //  - p284c_teams(20): org_id 2 -> 202, org_code ORG2 -> ORG202 (folds with title edit!)
      //  - p284c_teams(branch insert): org_id 2 -> 202 (folds into INSERT with seq > Org update!)
      //  - p284c_members(200): team_code ORG2 -> ORG202 (2nd-level ON UPDATE CASCADE!)
      const org2 = (await readBranch("p284c_orgs", updIssue)).find(
        (r) => r.values.id === "2",
      );
      const obsOrg2 = await observe("p284c_orgs", org2, updIssue);
      const updOrg2 = await invoke(b, "row.update", {
        ...obsOrg2.target,
        ...obsOrg2.witness,
        local_changes: (await view(updIssue)).changes,
        values: { id: "202", code: "ORG202" },
      });
      assert.equal(updOrg2.changes.length, 6);
      await recordChanges(updIssue, updOrg2.changes);

      // Branch table.rows reads on child tables see the cascaded new parent keys cleanly (0 conflicts)!
      const branchTeams = await readBranch("p284c_teams", updIssue);
      const team20Branch = branchTeams.find((r) => r.values.id === "20");
      assert.equal(team20Branch.values.org_id, "202");
      assert.equal(team20Branch.values.org_code, "ORG202");
      assert.equal(team20Branch.values.title, "Team Beta Renamed");
      const branchNewTeam = branchTeams.find(
        (r) => r.values.title === "Branch New Team",
      );
      assert.equal(branchNewTeam.values.org_id, "202");
      const branchMember200 = (
        await readBranch("p284c_members", updIssue)
      ).find((r) => r.values.id === "200");
      assert.equal(branchMember200.values.team_code, "ORG202");

      // Upload using ONLY orgs targetId -> device expands the entire connected cascade bundle!
      const snapUpd = await view(updIssue);
      const orgsTargetId = snapUpd.changes.find(
        (c) => c.tableName === "p284c_orgs",
      ).targetId;
      const prUpd = await device().command("local.data.upload", {
        rdb,
        branch: updIssue,
        expectedMemberId: b.id,
        expectedWorkspaceId: rdb,
        baseHash: snapUpd.hash,
        targetIds: [orgsTargetId],
        destination: "create_pull_request",
        title: "P-284 2b ON UPDATE cascades",
        body: "2-level UPDATE CASCADE + SET NULL + SET DEFAULT + folded edit",
        draft: false,
      });
      assert.equal((await view(updIssue)).changes.length, 0);

      // PR checkData has 0 conflicts across all 5 tables!
      const checkUpd = await invoke(a, "pullRequest.checkData", {
        pullRequestId: prUpd.requestId,
      });
      assert.deepEqual(checkUpd.mergeBlock, { code: "review_required" });
      assert.equal(checkUpd.databases[0].targets.length, 5);
      assert.ok(
        checkUpd.databases[0].targets.every((t) => t.conflictCount === 0),
      );

      // Approve and merge (plus retry idempotency)
      await invoke(a, "thread.create", {
        id: postId(),
        parentThreadId: prUpd.requestId,
        body: "Approve update cascades",
        review: { verdict: "approve", data_version: 1 },
      });
      const mergedUpd = await invoke(a, "pullRequest.merge", {
        pullRequestId: prUpd.requestId,
        expectedDataVersion: 1,
      });
      const mergedUpdRetry = await invoke(a, "pullRequest.merge", {
        pullRequestId: prUpd.requestId,
        expectedDataVersion: 1,
      });
      assert.equal(mergedUpdRetry.applyId, mergedUpd.applyId);

      // Verify Original reflects ALL 5 tables accurately!
      const origTeams = await readOriginal("p284c_teams");
      assert.equal(
        origTeams.find((r) => r.values.id === "20").values.org_id,
        "202",
      );
      assert.equal(
        origTeams.find((r) => r.values.id === "20").values.org_code,
        "ORG202",
      );
      assert.equal(
        origTeams.find((r) => r.values.id === "20").values.title,
        "Team Beta Renamed",
      );
      assert.equal(
        origTeams.find((r) => r.values.title === "Branch New Team").values
          .org_id,
        "202",
      );
      assert.equal(
        (await readOriginal("p284c_members")).find((r) => r.values.id === "200")
          .values.team_code,
        "ORG202",
      );
      assert.equal(
        (await readOriginal("p284c_setnull")).find((r) => r.values.id === "302")
          .values.org_id,
        null,
      );
      assert.equal(
        (await readOriginal("p284c_setdefault")).find(
          (r) => r.values.id === "312",
        ).values.org_id,
        "999",
      );

      // Revert the ON UPDATE CASCADE History entry -> restores Org 2, Team 20 (including title!), Member 200, setnull 302, setdefault 312, and deletes branch-inserted team!
      const revUpdIssue = await createIssue("Revert update cascades");
      const revUpd = await invoke(b, "dataHistory.revert", {
        id: mergedUpd.applyId,
        branch: revUpdIssue,
        local_changes: [],
      });
      assert.deepEqual(revUpd.conflicts, []);
      assert.equal(revUpd.changes.length, 6);
      await recordChanges(revUpdIssue, revUpd.changes);
      const snapRevUpd = await view(revUpdIssue);
      const prRevUpd = await device().command("local.data.upload", {
        rdb,
        branch: revUpdIssue,
        expectedMemberId: b.id,
        expectedWorkspaceId: rdb,
        baseHash: snapRevUpd.hash,
        targetIds: [...new Set(snapRevUpd.changes.map((c) => c.targetId))],
        destination: "create_pull_request",
        title: "Revert ON UPDATE cascades",
        body: "Restore all keys and child rows",
        draft: false,
      });
      await invoke(a, "thread.create", {
        id: postId(),
        parentThreadId: prRevUpd.requestId,
        body: "Approve revert update cascades",
        review: { verdict: "approve", data_version: 1 },
      });
      await invoke(a, "pullRequest.merge", {
        pullRequestId: prRevUpd.requestId,
        expectedDataVersion: 1,
      });
      assert.ok(
        (await readOriginal("p284c_orgs")).some(
          (r) => r.values.id === "2" && r.values.code === "ORG2",
        ),
      );
      const restoredTeam20 = (await readOriginal("p284c_teams")).find(
        (r) => r.values.id === "20",
      );
      assert.equal(restoredTeam20.values.org_id, "2");
      assert.equal(restoredTeam20.values.org_code, "ORG2");
      assert.equal(restoredTeam20.values.title, "Team Beta");
      assert.equal(
        (await readOriginal("p284c_teams")).some(
          (r) => r.values.title === "Branch New Team",
        ),
        false,
      );
      assert.equal(
        (await readOriginal("p284c_members")).find((r) => r.values.id === "200")
          .values.team_code,
        "ORG2",
      );
      assert.equal(
        (await readOriginal("p284c_setnull")).find((r) => r.values.id === "302")
          .values.org_id,
        "2",
      );
      assert.equal(
        (await readOriginal("p284c_setdefault")).find(
          (r) => r.values.id === "312",
        ).values.org_id,
        "2",
      );
    },
  );
});

// P-284 2b Slice 2b: Original Apply (Require review off) bundled Apply selected,
// retry idempotency, conflict rollback on concurrent child insert (both DELETE
// and UPDATE CASCADE), permissions/visibility, untracked/keyless child guard,
// and DV-09 10,000-row branch limit.
test("P-284 2b Slice 2b: Original Apply, retry, concurrency rollback, permissions, untracked child, DV-09 limit", async (t) => {
  await withRecordedCheckout(
    t,
    async ({ a, b, db, rdb, device, invoke, view }) => {
      await db.$client.begin(async (tx) => {
        await tx`set local role ws_sql_writer`;
        await tx`create table public.p284d_parents (id bigint primary key, name text not null)`;
        await tx`create table public.p284d_children (id bigint primary key, parent_id bigint not null references public.p284d_parents(id) on delete cascade on update cascade, label text not null)`;
        await tx`create table public.p284d_other (id bigint primary key, note text not null)`;
        // Keyless child table (no PK / UNIQUE): unreferenced parent delete allowed, referenced parent delete refused!
        await tx`create table public.p284d_keyless_child (parent_id bigint references public.p284d_parents(id) on delete cascade, tag text)`;

        await tx`insert into public.p284d_parents(id, name) values (1, 'P1'), (2, 'P2'), (3, 'P3'), (4, 'P4_Keyless')`;
        await tx`insert into public.p284d_children(id, parent_id, label) values (10, 1, 'C1'), (20, 2, 'C2'), (30, 3, 'C3')`;
        await tx`insert into public.p284d_other(id, note) values (100, 'Untouched')`;
        await tx`insert into public.p284d_keyless_child(parent_id, tag) values (4, 'NoKey')`;
        await tx`grant select on public.p284d_parents, public.p284d_children, public.p284d_other, public.p284d_keyless_child to ws_sql_reader`;
      });
      await trackOriginalTables(db.$client);
      await invoke(a, "rdb.refreshStructure", { rdbId: rdb });
      await invoke(a, "rdb.update", { rdbId: rdb, require_review: false });

      const { tables } = await invoke(b, "table.list", {
        rdb,
        schema: "public",
      });
      const oidOf = (name) => tables.find((item) => item.name === name).oid;
      const readOrig = async (table) =>
        (
          await invoke(a, "table.rows", {
            rdb,
            branch: "original",
            schema: "public",
            table,
            local_changes: [],
          })
        ).rows;
      const readDevOrig = async (table) =>
        (
          await invoke(b, "table.rows", {
            rdb,
            branch: "original",
            schema: "public",
            table,
            includeEditSource: true,
            local_changes: (await view("original")).changes,
          })
        ).rows;
      const origScope = {
        rdb,
        branch: "original",
        expectedMemberId: b.id,
        expectedWorkspaceId: rdb,
      };
      const observeOrig = async (table, row) => {
        const target = {
          rdb,
          branch: "original",
          schema: "public",
          table,
          relationOid: oidOf(table),
          row_key: row.rowKey,
        };
        const { conflicts, ...witness } = await invoke(b, "row.beginEdit", {
          ...target,
          local_changes: (await view("original")).changes,
        });
        assert.equal(conflicts?.length ?? 0, 0);
        return { target, witness };
      };
      const recordOrig = async (changes) => {
        const snap = await view("original");
        await device().command("local.data.record", {
          ...origScope,
          requestId: postId(),
          baseHash: snap.hash,
          changes,
        });
      };

      // 1. Keyless child guard: deleting P4 (referenced by keyless child) is refused; deleting P1 (no keyless child) succeeds!
      const p4 = (await readDevOrig("p284d_parents")).find(
        (r) => r.values.id === "4",
      );
      const obsP4 = await observeOrig("p284d_parents", p4);
      await assert.rejects(
        invoke(b, "row.delete", {
          ...obsP4.target,
          ...obsP4.witness,
          local_changes: (await view("original")).changes,
        }),
        { code: "invalid_input" },
      );

      // 2. Original Apply: record P1 DELETE (cascades C1) + P2 UPDATE 2->200 (cascades C2) + independent p284d_other edit.
      const p1 = (await readDevOrig("p284d_parents")).find(
        (r) => r.values.id === "1",
      );
      const obsP1 = await observeOrig("p284d_parents", p1);
      const delP1 = await invoke(b, "row.delete", {
        ...obsP1.target,
        ...obsP1.witness,
        local_changes: (await view("original")).changes,
      });
      await recordOrig(delP1.changes);

      const p2 = (await readDevOrig("p284d_parents")).find(
        (r) => r.values.id === "2",
      );
      const obsP2 = await observeOrig("p284d_parents", p2);
      const updP2 = await invoke(b, "row.update", {
        ...obsP2.target,
        ...obsP2.witness,
        local_changes: (await view("original")).changes,
        values: { id: "200" },
      });
      await recordOrig(updP2.changes);

      const other100 = (await readDevOrig("p284d_other")).find(
        (r) => r.values.id === "100",
      );
      const obsOther = await observeOrig("p284d_other", other100);
      const updOther = await invoke(b, "row.update", {
        ...obsOther.target,
        ...obsOther.witness,
        local_changes: (await view("original")).changes,
        values: { note: "Stays local" },
      });
      await recordOrig(updOther.changes);

      // Apply selected with ONLY parents targetId -> expands to include children targetId, leaves p284d_other local!
      const snapA = await view("original");
      const parentsTarget = snapA.changes.find(
        (c) => c.tableName === "p284d_parents",
      ).targetId;
      const reqId = postId();
      const applied = await device().command("local.data.apply", {
        ...origScope,
        requestId: reqId,
        baseHash: snapA.hash,
        targetIds: [parentsTarget],
      });
      assert.equal(applied.state, "applied");
      assert.equal(applied.accepted.length, 4);
      // Idempotent retry with same requestId returns exact same receipt without re-applying!
      const appliedRetry = await device().command("local.data.apply", {
        ...origScope,
        requestId: reqId,
      });
      assert.equal(appliedRetry.state, "applied");
      assert.equal(appliedRetry.history.id, applied.history.id);

      // p284d_other stayed on device; Original has P1+C1 deleted and P2+C2 updated to 200!
      assert.deepEqual(
        (await view("original")).changes
          .filter((c) => c.tableName?.startsWith("p284d_"))
          .map((c) => c.tableName),
        ["p284d_other"],
      );
      assert.deepEqual(
        (await readOrig("p284d_parents"))
          .map((r) => r.values.id)
          .sort((x, y) => Number(x) - Number(y)),
        ["3", "4", "200"],
      );
      assert.deepEqual(
        (await readOrig("p284d_children"))
          .map((r) => [r.values.id, r.values.parent_id])
          .sort((x, y) => Number(x[0]) - Number(y[0])),
        [
          ["20", "200"],
          ["30", "3"],
        ],
      );

      // Revert Original Apply History entry directly on Original and apply!
      const revOrig = await invoke(b, "dataHistory.revert", {
        id: applied.history.id,
        branch: "original",
        local_changes: (await view("original")).changes,
      });
      assert.deepEqual(revOrig.conflicts, []);
      assert.equal(revOrig.changes.length, 4);
      await recordOrig(revOrig.changes);
      const snapRev = await view("original");
      const revApplied = await device().command("local.data.apply", {
        ...origScope,
        requestId: postId(),
        baseHash: snapRev.hash,
        targetIds: [
          snapRev.changes.find((c) => c.tableName === "p284d_parents").targetId,
        ],
      });
      assert.equal(revApplied.state, "applied");
      assert.deepEqual(
        (await readOrig("p284d_parents"))
          .map((r) => r.values.id)
          .sort((x, y) => Number(x) - Number(y)),
        ["1", "2", "3", "4"],
      );
      assert.deepEqual(
        (await readOrig("p284d_children"))
          .map((r) => [r.values.id, r.values.parent_id])
          .sort((x, y) => Number(x[0]) - Number(y[0])),
        [
          ["10", "1"],
          ["20", "2"],
          ["30", "3"],
        ],
      );

      // 3. Concurrent unrecorded child row before Original Apply of ON UPDATE CASCADE -> conflicts & rolls back ALL rows!
      const p3 = (await readDevOrig("p284d_parents")).find(
        (r) => r.values.id === "3",
      );
      const obsP3 = await observeOrig("p284d_parents", p3);
      const updP3 = await invoke(b, "row.update", {
        ...obsP3.target,
        ...obsP3.witness,
        local_changes: (await view("original")).changes,
        values: { id: "300" },
      });
      await recordOrig(updP3.changes);
      // Insert unrecorded C31 referencing P3=3 directly into Original!
      await db.$client.begin(async (tx) => {
        await tx`set local role ws_sql_writer`;
        await tx`insert into public.p284d_children(id, parent_id, label) values (31, 3, 'Concurrent')`;
      });
      const snapFail = await view("original");
      const failRes = await device().command("local.data.apply", {
        ...origScope,
        requestId: postId(),
        baseHash: snapFail.hash,
        targetIds: [
          snapFail.changes.find((c) => c.tableName === "p284d_parents")
            .targetId,
        ],
      });
      assert.equal(failRes.state, "conflicts");
      // ZERO mutations in Original: P3 is still 3, C30 is still 3, C31 is still 3!
      assert.equal(
        (await readOrig("p284d_parents")).some((r) => r.values.id === "3"),
        true,
      );
      assert.equal(
        (await readOrig("p284d_parents")).some((r) => r.values.id === "300"),
        false,
      );
      assert.deepEqual(
        (await readOrig("p284d_children"))
          .filter((r) => r.values.id === "30" || r.values.id === "31")
          .map((r) => [r.values.id, r.values.parent_id])
          .sort(),
        [
          ["30", "3"],
          ["31", "3"],
        ],
      );

      // 4. Post-merge child safety on Revert: a child added AFTER merge referencing
      //    the updated parent key must cause Revert to conflict instead of mutating
      //    a row outside the History entry.
      const snapToDiscard = await view("original");
      await device().command("local.data.discard", {
        ...origScope,
        requestId: postId(),
        baseHash: snapToDiscard.hash,
        changes: snapToDiscard.changes
          .filter(
            (c) =>
              c.tableName === "p284d_parents" ||
              c.tableName === "p284d_children",
          )
          .map((c) => ({ id: c.id, version: c.version })),
      });
      const p2PostRow = (await readDevOrig("p284d_parents")).find(
        (r) => r.values.id === "2",
      );
      const obsP2Post = await observeOrig("p284d_parents", p2PostRow);
      const updP2Post = await invoke(b, "row.update", {
        ...obsP2Post.target,
        ...obsP2Post.witness,
        local_changes: (await view("original")).changes,
        values: { id: "250" },
      });
      await recordOrig(updP2Post.changes);
      const snapP2Post = await view("original");
      const appliedP2Post = await device().command("local.data.apply", {
        ...origScope,
        requestId: postId(),
        baseHash: snapP2Post.hash,
        targetIds: [
          snapP2Post.changes.find((c) => c.tableName === "p284d_parents")
            .targetId,
        ],
      });
      assert.equal(appliedP2Post.state, "applied");
      // Insert a post-merge child referencing P2=250 (NOT part of appliedP2Post History).
      await db.$client.begin(async (tx) => {
        await tx`set local role ws_sql_writer`;
        await tx`insert into public.p284d_children(id, parent_id, label) values (251, 250, 'PostMerge')`;
      });
      const revPostMerge = await invoke(b, "dataHistory.revert", {
        id: appliedP2Post.history.id,
        branch: "original",
        local_changes: [],
      });
      assert.ok(revPostMerge.conflicts.length > 0);
      assert.equal(
        revPostMerge.changes.some((c) => c.tableName === "p284d_children"),
        false,
      );

      // 5. Permissions & visibility: leaving RDB blocks cascade row.delete (403);
      //    private RDB returns not_found/forbidden for non-members.
      await invoke(b, "rdb.leave", { rdbId: rdb });
      await assert.rejects(
        invoke(b, "row.delete", {
          ...obsP1.target,
          ...obsP1.witness,
          local_changes: [],
        }),
        { code: "forbidden" },
      );
      await invoke(a, "rdb.update", { rdbId: rdb, visibility: "private" });
      await assert.rejects(
        invoke(b, "row.delete", {
          ...obsP1.target,
          ...obsP1.witness,
          local_changes: [],
        }),
        (err) => err.code === "not_found" || err.code === "forbidden",
      );
      await invoke(a, "rdb.update", { rdbId: rdb, visibility: "public" });
      await invoke(b, "rdb.join", { rdbId: rdb });

      // 6. DV-09 10,000-row branch limit + untracked child table refusal
      await db.$client.begin(async (tx) => {
        await tx`set local role ws_sql_writer`;
        await tx`create table public.p284d_lim_parent (id bigint primary key)`;
        await tx`create table public.p284d_lim_child (id bigint primary key, parent_id bigint not null references public.p284d_lim_parent(id) on delete cascade)`;
        await tx`insert into public.p284d_lim_parent(id) values (1), (2), (3)`;
        await tx`insert into public.p284d_lim_child(id, parent_id) select g, 1 from generate_series(1, 5) g`;
        await tx`grant select on public.p284d_lim_parent, public.p284d_lim_child to ws_sql_reader`;
      });
      await trackOriginalTables(db.$client);
      // Add an UNTRACKED child table referencing p284d_lim_parent(id) = 2 (no trackOriginalTables call!)
      await db.$client.begin(async (tx) => {
        await tx`set local role ws_sql_writer`;
        await tx`create table public.p284d_untracked_child (id bigint primary key, parent_id bigint not null references public.p284d_lim_parent(id) on delete cascade)`;
        await tx`insert into public.p284d_untracked_child(id, parent_id) values (99, 2)`;
        await tx`grant select on public.p284d_untracked_child to ws_sql_reader`;
      });
      await invoke(a, "rdb.refreshStructure", { rdbId: rdb });
      const limTables = (
        await invoke(b, "table.list", { rdb, schema: "public" })
      ).tables;
      const limParentOid = limTables.find(
        (item) => item.name === "p284d_lim_parent",
      ).oid;
      const limRows = (
        await invoke(b, "table.rows", {
          rdb,
          branch: "original",
          schema: "public",
          table: "p284d_lim_parent",
          local_changes: [],
        })
      ).rows;
      const limParentRow = limRows.find((r) => r.values.id === "1");
      const limParentRow2 = limRows.find((r) => r.values.id === "2");
      const limParentRow3 = limRows.find((r) => r.values.id === "3");
      // Untracked child row blocks cascading delete of parent 2, while unreferenced parent 3 succeeds!
      const limTarget2 = {
        rdb,
        branch: "original",
        schema: "public",
        table: "p284d_lim_parent",
        relationOid: limParentOid,
        row_key: limParentRow2.rowKey,
      };
      const limWitness2 = await invoke(b, "row.beginEdit", {
        ...limTarget2,
        local_changes: [],
      });
      await assert.rejects(
        invoke(b, "row.delete", {
          ...limTarget2,
          originalRowId: limWitness2.originalRowId,
          before: limWitness2.before,
          local_changes: [],
        }),
        (err) => err.code === "invalid_input" || err.code === "conflict",
      );
      const limTarget3 = {
        rdb,
        branch: "original",
        schema: "public",
        table: "p284d_lim_parent",
        relationOid: limParentOid,
        row_key: limParentRow3.rowKey,
      };
      const limWitness3 = await invoke(b, "row.beginEdit", {
        ...limTarget3,
        local_changes: [],
      });
      const delUnref3 = await invoke(b, "row.delete", {
        ...limTarget3,
        originalRowId: limWitness3.originalRowId,
        before: limWitness3.before,
        local_changes: [],
      });
      assert.equal(delUnref3.changes.length, 1);

      const limTarget = {
        rdb,
        branch: "original",
        schema: "public",
        table: "p284d_lim_parent",
        relationOid: limParentOid,
        row_key: limParentRow.rowKey,
      };
      const limWitness = await invoke(b, "row.beginEdit", {
        ...limTarget,
        local_changes: [],
      });
      // Build 9,995 synthetic distinct branch inserts on another table so 9,995 + 1 parent + 5 children = 10,001 > 10,000!
      const fillerTarget = postId();
      const fillerChanges = Array.from({ length: 9995 }, (_, idx) => ({
        op: "insert",
        id: postId(),
        version: 1,
        seq: idx + 1,
        rdbId: rdb,
        targetKind: "table",
        targetId: fillerTarget,
        recordedBy: b.id,
        recordedAgent: null,
        recordedAt: "2026-12-06T00:00:00.000Z",
        schemaName: "public",
        tableName: "p284d_other",
        relationOid: oidOf("p284d_other"),
        primaryKey: { id: { type: "int8", text: String(1000 + idx) } },
        after: {
          id: { type: "int8", text: String(1000 + idx) },
          note: { type: "text", text: "filler" },
        },
      }));
      await assert.rejects(
        invoke(b, "row.delete", {
          ...limTarget,
          originalRowId: limWitness.originalRowId,
          before: limWitness.before,
          local_changes: fillerChanges,
        }),
        {
          code: "too_many_changes",
          message: "Data changes are limited to 10,000 rows per branch.",
        },
      );
      // With 9,994 filler rows (9,994 + 6 = 10,000 <= 10,000), it succeeds!
      const exactLimit = await invoke(b, "row.delete", {
        ...limTarget,
        originalRowId: limWitness.originalRowId,
        before: limWitness.before,
        local_changes: fillerChanges.slice(0, 9994),
      });
      assert.equal(exactLimit.changes.length, 6);
    },
  );
});
