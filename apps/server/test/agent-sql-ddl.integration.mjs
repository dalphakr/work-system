import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import test from "node:test";
import { channelMembers } from "@work-system/db/schema/conversations";
import { projectMembers } from "@work-system/db/schema/projects";
import { exerciseRowPreview } from "./row-preview.fixture.mjs";

// 08 DA-04: an Agent's data.execute DDL, views included, is recorded with the
// server's proof of each calculated structure change, without approval.
test("DA-04 proves each structure change of an Agent's data.execute batch", async (t) => {
  await exerciseRowPreview(
    t,
    undefined,
    async ({ a, b, db, invoke, rdb, transport, branch, projectId, channelId }) => {
      const pg = db.$client;
      const uuid7 = async () => (await pg`select uuidv7()::text as id`)[0].id;
      await db
        .insert(projectMembers)
        .values({ projectId, userId: a.id, role: "member" })
        .onConflictDoNothing();
      await db
        .insert(channelMembers)
        .values({ channelId, userId: a.id })
        .onConflictDoNothing();
      await invoke(a, "rdb.update", { rdbId: rdb, require_review: false });

      const runId = randomUUID(),
        answerId = randomUUID(),
        deviceKey = randomBytes(32).toString("hex"),
        agentId = "data-agent";
      const room = await invoke(a, "channel.create", { name: "Agent DDL" });
      const root = await invoke(a, "thread.create", {
        channelId: room.id,
        body: "Create the reporting view.",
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
      const delegated = async (name, args) =>
        (
          await fetch(transport.origin + "/api/commands/" + name, {
            method: "POST",
            headers: {
              "content-type": "application/json",
              authorization: "Bearer " + token,
            },
            body: JSON.stringify(args),
          })
        ).json();
      const execute = async (sql, target = "original", extra = {}) =>
        invoke(a, "data.execute", {
          rdb,
          branch: target,
          query_id: await uuid7(),
          sql,
          local_changes: [],
          ...extra,
        });
      let seq = 0;
      const record = async ({ branch: _branch, ...change }) => ({
        ...change,
        id: randomUUID(),
        targetId: change.targetId ?? (await uuid7()),
        seq: ++seq,
        version: 1,
        recordedBy: a.id,
        recordedAgent: agentId,
        recordedAt: new Date().toISOString(),
      });
      const attest = (change, calculationProof, target) =>
        delegated("data.attestRecordedChange", {
          change,
          ...(calculationProof && { calculationProof }),
          ...(target && { branch: target }),
        });

      const batch =
        "create table public.agent_items (id int primary key, name text);\n" +
        "alter table public.people add column nick text;\n" +
        "create view public.agent_names as select i.id, i.name, p.nick from public.agent_items i join public.people p on p.id = i.id;";
      // A member's SQL editor run gets no proofs.
      assert.equal(
        (await execute(batch)).calculationProofs,
        undefined,
      );
      const calculated = await execute(batch, "original", {
        recordingRunId: runId,
      });
      assert.deepEqual(
        calculated.changes.map((c) => c.op),
        ["structure", "structure", "structure"],
      );
      assert.equal(calculated.changes[2].after.kind, "view");
      assert.equal(calculated.calculationProofs.length, 3);
      const recorded = [];
      for (const change of calculated.changes) recorded.push(await record(change));
      const recordingProofs = {};
      for (const [i, change] of recorded.entries()) {
        const { proof } = await attest(change, calculated.calculationProofs[i]);
        assert.ok(proof.startsWith(`${runId}.`));
        recordingProofs[change.id] = proof;
      }
      const view = recorded[2];
      // Each proof covers only its own calculated change.
      assert.ok((await attest(view, calculated.calculationProofs[0])).error);
      assert.ok((await attest(view)).error);
      assert.ok(
        (
          await attest(
            {
              ...view,
              after: { ...view.after, query: "SELECT 1 AS id" },
            },
            calculated.calculationProofs[2],
          )
        ).error,
      );
      // DA-03: the recorded batch applies to Original like the member's own.
      assert.equal(
        (
          await invoke(a, "data.apply", {
            rdb,
            requestId: await uuid7(),
            dataChanges: recorded,
            recordingProofs,
          })
        ).state,
        "applied",
      );
      assert.deepEqual(
        (
          await invoke(b, "data.query", {
            rdb,
            query_id: await uuid7(),
            sql: "select count(*)::int from public.agent_names",
          })
        ).rows,
        [["0"]],
      );
      // DE-09: a later batch renames and removes the view in order.
      const removal = await execute(
        "alter view public.agent_names rename to agent_people;\ndrop view public.agent_people;",
      );
      assert.deepEqual(
        removal.changes.map((c) => [c.before?.name, c.after?.name ?? null]),
        [
          ["agent_names", "agent_people"],
          ["agent_people", null],
        ],
      );
      await assert.rejects(execute("select 1;\ndrop view public.missing_view;"), {
        code: "sql_error",
      });

      // On an Issue branch the device names a schema the batch creates by its
      // own change, and the proof still holds.
      const issueBatch = await execute(
        "create schema agent_s;\ncreate table agent_s.notes (id int primary key);\ncreate view agent_s.note_ids as select id from agent_s.notes;",
        branch,
        { recordingRunId: runId },
      );
      assert.equal(issueBatch.changes.length, 3);
      const [schema, table, issueView] = await Promise.all(
        issueBatch.changes.map(record),
      );
      table.after = {
        ...table.after,
        createdSchema: {
          id: schema.id,
          version: schema.version,
          targetId: schema.targetId,
        },
      };
      for (const [i, change] of [schema, table, issueView].entries()) {
        const { proof } = await attest(
          change,
          issueBatch.calculationProofs[i],
          branch,
        );
        assert.ok(proof.startsWith(`issue1.${runId}.${branch}.`));
      }
    },
    true,
  );
});
