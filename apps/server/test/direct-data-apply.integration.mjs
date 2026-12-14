import assert from "node:assert/strict";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import test from "node:test";
import { prepareOriginalRowTracking } from "@work-system/db/original-row-edits";
import { agentRuns } from "@work-system/db/schema/agent-runs";
import { threads } from "@work-system/db/schema/conversations";
import { dataPullHistory } from "@work-system/db/schema/data-pulls";
import { canonicalJson } from "@work-system/protocol/canonical-json";
import { matchesRecordingMove } from "@work-system/protocol/data-apply";
import { eq } from "drizzle-orm";
import { context } from "../src/context.ts";
import { requests } from "../src/modules/account/request.ts";
import { verifyIssueRecording } from "../src/modules/structured-data/recording-moves.ts";
import { mcpResponse } from "../src/mcp.ts";
import { branchChanges } from "../src/modules/structured-data/branch-changes.ts";
import { exerciseReviewPolicy } from "./rdb-review-policy.fixture.mjs";
import { exerciseRowPreview } from "./row-preview.fixture.mjs";

test("DE-14 commits original row changes, History and the exact device ACK together", async (t) => {
  await exerciseRowPreview(
    t,
    undefined,
    async (fixture) => {
      const { a, b, db, invoke, rdb, transport, registry } = fixture;
      const pg = db.$client;
      const uuid7 = async () => (await pg`select uuidv7()::text as id`)[0].id;
      const address = {
        rdb,
        schema: "public",
        table: "people",
        branch: "original",
        local_changes: [],
      };
      const targetId = await uuid7();
      let seq = 0;
      const stamp = (who, c) => {
        const { branch: _branch, primaryKey, ...fields } = c;
        return {
          ...fields,
          id: randomUUID(),
          targetId,
          seq: ++seq,
          version: 1,
          recordedBy: who.id,
          recordedAgent: null,
          recordedAt: new Date().toISOString(),
          targetKind: "table",
          ...(primaryKey?.length && {
            primaryKey: Object.fromEntries(
              primaryKey.map((n) => [n, c.after[n]]),
            ),
          }),
        };
      };
      const request = async (...changes) => ({
        rdb,
        requestId: await uuid7(),
        dataChanges: changes,
      });
      const apply = (who, input) => invoke(who, "data.apply", input);
      const status = (who, input) => invoke(who, "data.getApplyReceipt", input);
      const list = async () =>
        (await invoke(a, "dataHistory.list", { rdb })).items;
      const names = async () =>
        Array.from(
          await pg`select name from public.people order by id`,
          (r) => r.name,
        );
      const events = async () =>
        (
          await pg`select count(*)::int n from work_system_internal.ws_event where type='data.changed'`
        )[0].n;
      const review = (require_review) =>
        invoke(a, "rdb.update", { rdbId: rdb, require_review });
      assert.deepEqual(await review(true), {
        rdbId: rdb,
        require_review: true,
        changed: false,
      });
      await review(false);
      async function insert(who, name) {
        const {
          changes: [c],
        } = await invoke(who, "row.insert", { ...address, values: { name } });
        return stamp(who, c);
      }
      const c = await insert(b, "First");
      const first = await request(c);
      assert.deepEqual(await status(b, first), { receipt: null });
      const [one, two] = await exerciseReviewPolicy(fixture, () =>
        apply(b, first),
      );
      assert.deepEqual(one, two);
      assert.equal(one.state, "applied");
      assert.deepEqual(one.accepted, [{ id: c.id, version: 1 }]);
      assert.equal(one.history.source, "apply");
      assert.equal(one.history.pullRequest, null);
      assert.equal(one.history.actor.id, b.id);
      assert.deepEqual(await list(), [one.history]);
      assert.deepEqual(await names(), ["Existing", "First"]);
      assert.equal(await events(), 1);
      await assert.rejects(
        apply(b, { ...first, dataChanges: [{ ...c, version: 2 }] }),
        { code: "conflict" },
      );
      await assert.rejects(
        apply(a, { ...first, dataChanges: [{ ...c, recordedBy: a.id }] }),
        { code: "conflict" },
      );
      await invoke(b, "rdb.leave", { rdbId: rdb });
      await assert.rejects(apply(b, first), { code: "forbidden" });
      await assert.rejects(status(b, first), {
        code: "forbidden",
        status: 403,
      });
      await pg`update work_system_internal.builtin_rdb_settings set private = true where workspace_id = ${rdb}`;
      await assert.rejects(status(b, first), {
        code: "not_found",
        status: 404,
      });
      await pg`update work_system_internal.builtin_rdb_settings set private = false where workspace_id = ${rdb}`;
      await invoke(b, "rdb.join", { rdbId: rdb });
      await review(true);
      await assert.rejects(apply(b, first), { code: "review_required" });
      assert.deepEqual(await status(b, first), { receipt: one });
      assert.deepEqual(await status(a, first), { receipt: null });
      assert.deepEqual(
        await status(b, { ...first, dataChanges: [{ ...c, version: 2 }] }),
        { receipt: null },
      );
      await review(false);

      const second = await insert(b, "Second");
      const conflict = await request(second, {
        ...c,
        id: randomUUID(),
        seq: ++seq,
      });
      const failed = await apply(b, conflict);
      assert.deepEqual(await status(b, conflict), { receipt: failed });
      assert.equal(failed.state, "conflicts");
      assert.equal(failed.conflicts[0].id, conflict.dataChanges[1].id);
      assert.deepEqual(await apply(b, conflict), failed);
      assert.deepEqual(await names(), ["Existing", "First"]);
      assert.deepEqual(await list(), [one.history]);
      assert.equal(await events(), 1);
      // Exercise the exact revision/reader intersection on genuine apply and
      // conflict receipts. The device restart is covered by the Runtime suite.
      const pending = (who, local_changes) =>
        db.transaction((tx) =>
          branchChanges(
            { rdb, branch: "original", local_changes },
            context(tx, {
              workspaceId: rdb,
              memberId: who.id,
              role: who === a ? "owner" : "admin",
            }),
            undefined,
            "write",
          ),
        );
      const later = { ...c, version: 2 ** 33 };
      assert.deepEqual(await pending(b, [c, later, second]), [later, second]);
      assert.deepEqual(
        await pending(b, conflict.dataChanges),
        conflict.dataChanges,
      );
      const otherMember = { ...c, recordedBy: a.id };
      assert.deepEqual(await pending(a, [otherMember]), [otherMember]);
      await assert.rejects(pending(a, [c]), { code: "invalid_input" });
      const retry = await request(second);
      transport.loseNextPostReply();
      await assert.rejects(apply(b, retry), { status: 503 });
      const restored = await apply(b, retry);
      assert.deepEqual(await list(), [restored.history, one.history]);
      assert.deepEqual(await names(), ["Existing", "First", "Second"]);
      assert.equal(await events(), 2);

      const relationOid = c.relationOid;
      const key = {
        kind: "primary",
        columns: c.rowKey.columns,
        oldValues: c.rowKey.newValues,
      };
      await db.transaction((tx) =>
        prepareOriginalRowTracking(
          tx,
          { workspaceId: rdb, rdbId: rdb, memberId: a.id },
          { schema: "public", table: "people", relationOid },
        ),
      );
      const selector = { ...address, relationOid, row_key: key };
      async function edit(command, fields) {
        const observed = await invoke(b, "row.beginEdit", selector);
        const {
          changes: [change],
        } = await invoke(b, command, { ...selector, ...observed, ...fields });
        return stamp(b, change);
      }
      const update = await edit("row.update", { values: { name: "Updated" } });
      const updated = await apply(b, await request(update));
      assert.equal(updated.state, "applied");
      assert.deepEqual(await names(), ["Existing", "Updated", "Second"]);
      const deletion = await edit("row.delete", {});
      const deleted = await apply(b, await request(deletion));
      assert.equal(deleted.state, "applied");
      assert.deepEqual(await names(), ["Existing", "Second"]);
      assert.equal((await list()).length, 4);
      assert.equal(await events(), 4);

      // The structure writer is separate. Attach its stored DV-20 marker
      // for another table to the History of the actual delete above.
      const structure = {
        id: randomUUID(),
        targetId: await uuid7(),
        version: 1,
        seq: deletion.seq + 1,
        recordedAt: deletion.recordedAt,
        recordedBy: b.id,
        recordedAgent: null,
        rdbId: rdb,
        targetKind: "table",
        op: "structure",
        schemaName: "public",
        tableName: "old_accounts",
        name: "old_accounts",
        before: { name: "old_accounts" },
        after: null,
      };
      const setHistory = (changes) =>
        db
          .update(dataPullHistory)
          .set({ changes })
          .where(eq(dataPullHistory.id, deleted.history.id));
      const revertItem = (member) =>
        invoke(member, "dataHistory.revert", {
          id: deleted.history.id,
          branch: "original",
          local_changes: [],
        });
      await setHistory([
        deletion,
        { ...structure, keptValues: { kind: "rows", rows: [] } },
      ]);
      const retained = await revertItem(a);
      assert.deepEqual(retained.conflicts, [structure.id]);
      assert.deepEqual(
        retained.changes.map((c) => [c.op, c.after.name.text]),
        [["insert", "Updated"]],
      );
      await setHistory([
        deletion,
        { ...structure, keptValues: { kind: "not_kept", rowCount: 10001 } },
      ]);
      const previews = t.mock.method(fixture.overlay, "preview");
      for (const member of [a, b]) {
        await assert.rejects(revertItem(member), {
          code: "conflict",
          status: 409,
          message:
            "This change can't be reverted because the deleted data wasn't kept.",
        });
      }
      assert.equal(previews.mock.callCount(), 0);
      previews.mock.restore();
      assert.deepEqual(await names(), ["Existing", "Second"]);
      assert.equal(await events(), 4);
      await setHistory([deletion]);

      // Real run delegation, using the same registered commands as a device.
      const runId = randomUUID(),
        answerId = randomUUID(),
        deviceKey = randomBytes(32).toString("hex"),
        agentId = "data-agent";
      const room = await invoke(a, "channel.create", {
        name: "Data approvals",
      });
      const root = await invoke(a, "thread.create", {
        channelId: room.id,
        body: "Apply the selected data changes.",
      });
      await invoke(a, "agentRun.bind", {
        runId,
        answerId,
        deviceKey,
        threadId: root.id,
        startedAt: new Date().toISOString(),
        harness: "codex",
        agentName: "Data",
        deviceName: "Test",
      });
      const { token } = await invoke(a, "auth.delegate", {
        agentId,
        deviceKey,
        run: { id: runId, answerId, threadId: root.id, tools: [] },
      });
      const command = "data.apply",
        callId = randomUUID();
      const localChange = await insert(a, "Recorded by member");
      const input = await request(localChange);
      async function delegated(name, args) {
        const res = await fetch(transport.origin + "/api/commands/" + name, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: "Bearer " + token,
          },
          body: JSON.stringify(args),
        });
        return res.json();
      }
      await review(true);
      assert.equal(
        (await delegated(command, { ...input, callId })).error.code,
        "review_required",
      );
      await review(false);
      const firstCall = await delegated(command, { ...input, callId });
      assert.equal(firstCall.error.code, "confirmation_required");
      const confirmed = {
        ...input,
        confirm_token: firstCall.error.details.confirm_token,
        reason: "Apply the original rows requested by the owner.",
      };
      const card = await delegated("agentRun.previewAction", {
        runId,
        callId,
        command,
        input: confirmed,
      });
      assert.equal(card.requiresApproval, true);
      assert.equal(card.group, "data");
      assert.equal(card.effect.tables[0].insert, 1);
      assert.equal(
        (await delegated(command, { ...confirmed, callId })).error.code,
        "approval_required",
      );
      assert.equal((await list()).length, 4);
      await invoke(a, "agentRun.approveAction", {
        runId,
        callId,
        command,
        deviceKey,
        inputHash: card.inputHash,
        decision: "allow",
      });
      const applied = await delegated(command, { ...confirmed, callId });
      assert.equal(applied.state, "applied");
      assert.equal(applied.history.actor.id, a.id);
      assert.equal(applied.history.changes[0].recordedBy, a.id);
      assert.equal(applied.history.changes[0].recordedAgent, null);
      assert.deepEqual(
        await delegated(command, { ...confirmed, callId }),
        applied,
      );
      assert.equal((await list()).length, 5);
      assert.equal(await events(), 5);

      // The authenticated recording call takes the device's final, versioned
      // change. The member can apply and replay after the run has finished.
      const change = {
        ...(await insert(a, "Recorded by Agent")),
        recordedAgent: agentId,
        version: 3,
      };
      const attest = "data.attestRecordedChange";
      await assert.rejects(invoke(a, attest, { change }), {
        code: "forbidden",
      });
      for (const other of [
        { recordedAgent: "another-agent" },
        { recordedBy: b.id },
        { rdbId: randomUUID() },
      ]) {
        assert.ok(
          (await delegated(attest, { change: { ...change, ...other } })).error,
        );
      }
      const headers = new Headers({
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
      });
      const rpc = await mcpResponse(
        new Request("http://localhost/mcp", {
          method: "POST",
          headers,
          body: JSON.stringify({
            jsonrpc: "2.0",
            id: 1,
            method: "tools/call",
            params: {
              name: "data_attestRecordedChange",
              arguments: { change },
            },
          }),
        }),
        { ...a.state, headers },
        db,
        registry,
      );
      assert.equal(
        JSON.parse((await rpc.json()).result.content[0].text).error.code,
        "not_found",
      );
      const { proof } = await delegated(attest, { change });
      assert.equal(typeof proof, "string");
      await review(true);
      const actionCount = async () =>
        (
          await pg`select count(*)::int n from work_system_internal.ws_agent_action_call`
        )[0].n;
      const actionsBefore = await actionCount();
      const issueInput = { branch: fixture.branch, change };
      const branchEdit = {
        ...change,
        op: "update",
        id: randomUUID(),
        insertChangeId: change.id,
        before: change.after,
        after: { name: { type: "text", text: "Edited in branch" } },
        rowKey: { ...change.rowKey, oldValues: change.rowKey.newValues },
      };
      const { proof: branchEditProof } = await delegated(attest, {
        ...issueInput,
        change: branchEdit,
      });
      assert.ok(branchEditProof);
      const { proof: issueProof } = await delegated(attest, issueInput);
      assert.ok(issueProof.startsWith(`issue1.${runId}.${fixture.branch}.`));
      assert.deepEqual(await delegated(attest, issueInput), {
        proof: issueProof,
      });
      assert.equal(
        (await delegated(attest, { change })).error.code,
        "review_required",
      );
      assert.equal(
        (await delegated(attest, { ...issueInput, branch: randomUUID() })).error
          .code,
        "not_found",
      );
      assert.equal(
        (
          await delegated(attest, {
            ...issueInput,
            change: { ...change, recordedAgent: "other" },
          })
        ).error.code,
        "forbidden",
      );
      await db
        .update(threads)
        .set({ authorId: b.id, isPrivate: true })
        .where(eq(threads.id, fixture.branch));
      try {
        assert.equal(
          (await delegated(attest, issueInput)).error.code,
          "not_found",
        );
      } finally {
        await db
          .update(threads)
          .set({ authorId: a.id, isPrivate: false })
          .where(eq(threads.id, fixture.branch));
      }
      assert.equal(await actionCount(), actionsBefore);
      await review(false);
      await assert.rejects(
        apply(a, {
          ...(await request(branchEdit)),
          recordingProofs: { [branchEdit.id]: branchEditProof },
        }),
        { code: "invalid_input" },
      );
      const returnedProof = await exerciseRecordingMove(
        fixture,
        change,
        proof,
        uuid7,
        issueProof,
      );
      const recordingProofs = { [change.id]: proof };
      const signed = { ...(await request(change)), recordingProofs };
      await db
        .update(agentRuns)
        .set({ state: "completed" })
        .where(eq(agentRuns.id, runId));
      assert.equal(
        (await delegated(attest, { change })).error.code,
        "forbidden",
      );
      await assert.rejects(apply(a, await request(change)), {
        code: "forbidden",
      });
      for (const other of [
        { version: 4 },
        { recordedAgent: "other" },
        {
          after: { ...change.after, name: { type: "text", text: "different" } },
        },
      ]) {
        await assert.rejects(
          apply(a, { ...signed, dataChanges: [{ ...change, ...other }] }),
          { code: "forbidden" },
        );
      }
      const newId = randomUUID();
      await assert.rejects(
        apply(a, {
          ...signed,
          dataChanges: [{ ...change, id: newId }],
          recordingProofs: { [newId]: proof },
        }),
        { code: "forbidden" },
      );
      await assert.rejects(
        apply(b, { ...signed, dataChanges: [{ ...change, recordedBy: b.id }] }),
        { code: "forbidden" },
      );
      assert.equal(
        (await delegated(attest, issueInput)).error.code,
        "forbidden",
      );
      await assert.rejects(
        apply(a, { ...signed, recordingProofs: { [change.id]: issueProof } }),
        { code: "forbidden" },
      );
      const openEditor = {
        ...selector,
        row_key: { ...key, oldValues: change.rowKey.newValues },
        local_changes: [change],
      };
      const opened = await invoke(a, "row.beginEdit", openEditor);
      assert.equal(opened.insertChangeId, change.id);
      const deletionInput = { ...openEditor, ...opened };
      // The member applies with the final original-branch proof, then can
      // recover the identical accepted change using its original recording.
      transport.loseNextPostReply();
      await assert.rejects(
        apply(a, {
          ...signed,
          recordingProofs: { [change.id]: returnedProof },
        }),
        { status: 503 },
      );
      const replay = await apply(a, signed);
      assert.deepEqual(await status(a, signed), { receipt: replay });
      await assert.rejects(status(a, { ...signed, recordingProofs: {} }), {
        code: "forbidden",
      });
      assert.deepEqual(replay, await apply(a, signed));
      const inserted = await invoke(a, "row.beginEdit", {
        ...selector,
        row_key: { ...key, oldValues: change.rowKey.newValues },
      });
      assert.equal(typeof inserted.originalRowId, "string");
      assert.deepEqual(replay.accepted, [
        { id: change.id, version: 3, originalRowId: inserted.originalRowId },
      ]);
      assert.equal("originalRowId" in replay.history.changes[0], false);
      assert.equal(replay.history.actor.id, a.id);
      assert.equal(replay.history.changes[0].recordedAgent, agentId);
      assert.equal(replay.history.changes[0].recordedBy, a.id);
      // 08 DA-06 (P-274): another member sees the run's Agent name.
      const [remembered] =
        await pg`select agent_name from work_system_internal.data_recording_agent where member_id = ${a.id} and agent_id = ${agentId}`;
      assert.equal(remembered.agent_name, "Data");
      const recordedId = replay.history.changes[0].id;
      const seenByB = (await invoke(b, "dataHistory.list", { rdb })).items.find(
        (item) => item.changes.some((entry) => entry.id === recordedId),
      );
      assert.deepEqual(seenByB.recordedAgentNames, { [recordedId]: "Data" });
      // The editor was opened before the apply. Both update and delete use
      // the same gate; the device suite exercises row.update after restart.
      const calculated = await invoke(a, "row.delete", deletionInput);
      assert.equal(calculated.changes[0].originalRowId, inserted.originalRowId);
      assert.equal(calculated.changes[0].insertChangeId, undefined);
      const rejected = { status: 409, code: "conflict" };
      await assert.rejects(
        invoke(b, "row.delete", { ...deletionInput, local_changes: [] }),
        rejected,
      );
      await assert.rejects(
        invoke(a, "row.delete", {
          ...deletionInput,
          before: { ...opened.before, name: { type: "text", text: "stale" } },
        }),
        rejected,
      );
      await assert.rejects(
        invoke(b, "row.delete", {
          ...selector,
          row_key: { ...key, oldValues: second.rowKey.newValues },
          before: second.after,
          insertChangeId: second.id,
          local_changes: [second],
        }),
        rejected,
      );
      const revert = (who, id) =>
        invoke(who, "dataHistory.revert", {
          id,
          branch: "original",
          local_changes: [],
        });
      // B can revert A's proven INSERT. Revert itself makes no original write.
      const reverse = await revert(b, replay.history.id);
      assert.deepEqual(reverse.conflicts, []);
      assert.equal(reverse.changes.length, 1);
      assert.equal(reverse.changes[0].op, "delete");
      assert.equal(reverse.changes[0].originalRowId, inserted.originalRowId);
      assert.deepEqual(reverse.changes[0].before, change.after);
      const unproven = await revert(a, restored.history.id);
      assert.deepEqual(unproven, { changes: [], conflicts: [second.id] });
      const preparedDelete = await request(stamp(b, reverse.changes[0]));
      await pg.begin(async (conn) => {
        const [old] =
          await conn`delete from public.people where name='Recorded by Agent' returning id::text,name`;
        await conn`insert into public.people(id,name) values (${old.id},${old.name})`;
      });
      await assert.rejects(invoke(a, "row.delete", deletionInput), rejected);
      assert.deepEqual(await revert(a, replay.history.id), {
        changes: [],
        conflicts: [change.id],
      });
      const staleReverse = await apply(b, preparedDelete);
      assert.equal(staleReverse.state, "conflicts");
      assert.equal(
        staleReverse.conflicts[0].id,
        preparedDelete.dataChanges[0].id,
      );
      const history = await list();
      assert.equal(history.length, 6);
      // History reads add the run's Agent name; the apply receipt doesn't.
      assert.deepEqual(history[0], {
        ...replay.history,
        recordedAgentNames: { [recordedId]: "Data" },
      });
      assert.deepEqual(history[1], applied.history);
      assert.equal(await events(), 6);
      assert.deepEqual(await names(), [
        "Existing",
        "Second",
        "Recorded by member",
        "Recorded by Agent",
      ]);
    },
    true,
  );
});

async function exerciseRecordingMove(
  { a, b, branch, invoke, rdb, db },
  change,
  proof,
  uuid7,
  issueProof,
) {
  const command = "data.attestMovedRecordings";
  const hash = (value) =>
    createHash("sha256").update(canonicalJson(value)).digest("hex");
  const seq = change.seq + 1;
  const entry = {
    id: change.id,
    seq,
    version: change.version,
    targetId: change.targetId,
  };
  const plan = {
    requestId: await uuid7(),
    rdb,
    expectedWorkspaceId: rdb,
    expectedMemberId: a.id,
    source: { branch: "original", baseHash: hash([change]), finalOrder: [] },
    destination: { branch, baseHash: hash([]), finalOrder: [entry] },
    recordings: [{ from: "source", change, proof }],
  };
  // A destination group is a local table identity, separate from the row key.
  const witness = {
    ...change,
    id: randomUUID(),
    seq: 0,
    targetId: await uuid7(),
    recordedAgent: null,
  };
  const retarget = {
    ...plan,
    requestId: await uuid7(),
    destination: {
      branch,
      baseHash: hash([witness]),
      finalOrder: [
        {
          id: witness.id,
          seq: 0,
          version: witness.version,
          targetId: witness.targetId,
        },
        { ...entry, targetId: witness.targetId },
      ],
    },
    destinationWitnesses: [{ change: witness }],
  };
  const grouped = await invoke(a, command, retarget);
  assert.ok(
    matchesRecordingMove(
      grouped.recordingProofs[change.id],
      retarget.requestId,
      hash(retarget),
      branch,
    ),
  );
  for (const destinationWitnesses of [
    [],
    [{ change: { ...witness, relationOid: witness.relationOid + 1 } }],
    [
      { change: witness },
      { change: { ...witness, id: randomUUID(), targetId: await uuid7() } },
    ],
    [
      { change: witness },
      { change: { ...witness, id: randomUUID(), tableName: "other" } },
    ],
  ]) {
    await assert.rejects(
      invoke(a, command, { ...retarget, destinationWitnesses }),
      { code: "invalid_input" },
    );
  }
  for (const fields of [
    { recordedBy: b.id },
    { rdbId: randomUUID() },
    { recordedAgent: change.recordedAgent },
  ]) {
    await assert.rejects(
      invoke(a, command, {
        ...retarget,
        destinationWitnesses: [{ change: { ...witness, ...fields } }],
      }),
      { code: "forbidden" },
    );
  }
  await assert.rejects(
    invoke(a, command, {
      ...retarget,
      destinationWitnesses: [
        { change: { ...witness, version: witness.version + 1 } },
      ],
    }),
    { code: "invalid_input" },
  );
  const receipt = await invoke(a, command, plan);
  assert.deepEqual(await invoke(a, command, plan), receipt);
  assert.equal(receipt.planHash, hash(plan));
  assert.deepEqual(Object.keys(receipt.recordingProofs), [change.id]);
  const ticket = receipt.recordingProofs[change.id];
  assert.ok(matchesRecordingMove(ticket, plan.requestId, hash(plan), branch));
  assert.ok(!matchesRecordingMove(ticket, await uuid7(), hash(plan), branch));
  assert.ok(!matchesRecordingMove(ticket, plan.requestId, hash([]), branch));
  assert.ok(
    !matchesRecordingMove(ticket, plan.requestId, hash(plan), "original"),
  );
  const moved = { ...change, seq };
  // Exercise the shared PR verifier before the downstream PR code normalizes
  // its uploaded changes. Proofs are issued through the authenticated HTTP API.
  await db.transaction(async (tx) =>
    requests.run(a.state, () => {
      const ctx = context(tx, { workspaceId: rdb, memberId: a.id });
      verifyIssueRecording(ctx, branch, change, issueProof);
      verifyIssueRecording(ctx, branch, moved, ticket);
      for (const [target, body, supplied] of [
        [branch, change, proof],
        [randomUUID(), change, issueProof],
        [randomUUID(), moved, ticket],
        [branch, { ...change, version: change.version + 1 }, issueProof],
        [branch, moved, issueProof],
        [branch, { ...change, recordedBy: b.id }, issueProof],
        [branch, { ...change, rdbId: randomUUID() }, issueProof],
        [
          branch,
          {
            ...change,
            after: {
              ...change.after,
              name: { type: "text", text: "different" },
            },
          },
          issueProof,
        ],
      ])
        assert.throws(() => verifyIssueRecording(ctx, target, body, supplied), {
          code: "forbidden",
        });
    }),
  );
  const back = {
    ...plan,
    requestId: await uuid7(),
    source: { branch, baseHash: hash([moved]), finalOrder: [] },
    destination: {
      branch: "original",
      baseHash: hash([]),
      finalOrder: [{ ...entry, seq: change.seq }],
    },
    recordings: [{ from: "source", change: moved, proof: ticket }],
  };
  const groupedChange = { ...moved, targetId: witness.targetId };
  const groupedReturn = {
    ...back,
    destination: {
      ...back.destination,
      finalOrder: [{ ...entry, targetId: witness.targetId }],
    },
    source: { ...back.source, baseHash: hash([witness, groupedChange]) },
    recordings: [
      {
        from: "source",
        change: groupedChange,
        proof: grouped.recordingProofs[change.id],
      },
    ],
  };
  assert.equal(
    (await invoke(a, command, groupedReturn)).planHash,
    hash(groupedReturn),
  );
  await assert.rejects(
    invoke(a, command, {
      ...groupedReturn,
      recordings: [
        {
          from: "source",
          change: moved,
          proof: grouped.recordingProofs[change.id],
        },
      ],
    }),
    { code: "forbidden" },
  );
  for (const recording of [
    { change, proof }, // A legacy original proof cannot attest an Issue row.
    { change, proof: ticket }, // Previous seq, same ID and version.
    { change: { ...moved, targetId: await uuid7() }, proof: ticket },
    { change: moved, proof: ticket.replace(plan.requestId, back.requestId) },
    { change: moved, proof: ticket.replace(hash(plan), hash([])) },
  ]) {
    await assert.rejects(
      invoke(a, command, {
        ...back,
        recordings: [{ from: "source", ...recording }],
      }),
      { code: "forbidden" },
    );
  }
  await assert.rejects(
    invoke(b, command, { ...back, expectedMemberId: b.id }),
    { code: "forbidden" },
  );
  await assert.rejects(
    invoke(a, "data.apply", {
      rdb,
      requestId: await uuid7(),
      dataChanges: [moved],
      recordingProofs: { [change.id]: ticket },
    }),
    { code: "forbidden" },
  );
  const returned = await invoke(a, command, back);
  assert.ok(
    matchesRecordingMove(
      returned.recordingProofs[change.id],
      back.requestId,
      hash(back),
      "original",
    ),
  );
  return returned.recordingProofs[change.id];
}
