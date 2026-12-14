import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { dataChange } from "@work-system/protocol/data-pulls";
import { prepareRunDataApply } from "../src/device-data-apply.ts";
import { LocalError } from "../src/http.ts";
import { postId } from "../src/post-id.ts";
import { PrivateStore } from "../src/private-store.ts";
import { Runtime } from "../src/runtime.ts";

test("original apply recovers the reviewed selection after an ACK loss, keeping new edits and other registrations separate", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "ws-direct-apply-"));
  const old = process.env.WORK_SYSTEM_LOCAL_DATA_DIR;
  process.env.WORK_SYSTEM_LOCAL_DATA_DIR = dir;
  const owner = randomUUID(),
    workspace = randomUUID(),
    rdb = workspace;
  const scope = {
    expectedMemberId: owner,
    expectedWorkspaceId: workspace,
    rdb,
    branch: "original",
  };
  const editedRow = randomUUID();
  const requests = new Map();
  const bodies = [];
  const lookups = [];
  let refuseNextApply;
  let refuseNextWith;
  let visible = false;
  let lose = true,
    rejectRows = false,
    wrongAck = false,
    denied = false,
    pause;
  const server = createServer(async (req, res) => {
    res.setHeader("Content-Type", "application/json");
    const lookup = req.url === "/api/commands/data.getApplyReceipt";
    if (!lookup && req.url !== "/api/commands/data.apply") {
      res.writeHead(404);
      res.end("{}");
      return;
    }
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const input = JSON.parse(Buffer.concat(chunks).toString());
    (lookup ? lookups : bodies).push(input);
    if (denied) {
      res.writeHead(403);
      res.end(
        JSON.stringify({
          error: { code: "forbidden", message: "Access revoked." },
        }),
      );
      return;
    }
    if (!lookup && refuseNextWith) {
      const [status, code] = refuseNextWith;
      refuseNextWith = undefined;
      res.writeHead(status);
      res.end(JSON.stringify({ error: { code, message: "Refused." } }));
      return;
    }
    if (!lookup && refuseNextApply) {
      const refuse = refuseNextApply;
      refuseNextApply = undefined;
      await refuse();
      res.writeHead(409);
      res.end(
        JSON.stringify({
          error: {
            code: "review_required",
            message: "Use an Issue branch to make this change.",
          },
        }),
      );
      return;
    }
    let saved = requests.get(input.requestId);
    if (lookup) {
      if (saved) assert.deepEqual(input, saved.input);
      res.end(
        JSON.stringify({ receipt: visible ? (saved?.outcome ?? null) : null }),
      );
      return;
    }
    if (saved) assert.deepEqual(input, saved.input);
    else {
      const outcome = rejectRows
        ? {
            requestId: input.requestId,
            state: "conflicts",
            conflicts: [
              { id: input.dataChanges[0].id, reason: "original_changed" },
            ],
          }
        : {
            requestId: input.requestId,
            state: "applied",
            accepted: input.dataChanges.map(({ id, version }) => ({
              id,
              version,
            })),
            history: {
              id: randomUUID(),
              rdbId: rdb,
              actor: { id: owner, name: "QA" },
              createdAt: new Date().toISOString(),
              source: "apply",
              pullRequest: null,
              changes: input.dataChanges,
            },
          };
      saved = { input, outcome };
      requests.set(input.requestId, saved);
    }
    if (lose) {
      lose = false;
      res.destroy();
      return;
    }
    if (pause) {
      pause.enter();
      await pause.wait;
    }
    res.end(
      JSON.stringify(
        wrongAck ? { ...saved.outcome, accepted: [] } : saved.outcome,
      ),
    );
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const origin = "http://127.0.0.1:" + server.address().port;
  const bind = (runtime, id) =>
    runtime.parent({
      type: "bind",
      accountId: id,
      workspaceId: workspace,
      serverOrigin: origin,
      sessionCookie: "test=fixture",
    });
  let rt = new Runtime();
  t.after(async () => {
    await rt.shutdown();
    server.closeAllConnections();
    await new Promise((r) => server.close(r));
    if (old === undefined) delete process.env.WORK_SYSTEM_LOCAL_DATA_DIR;
    else process.env.WORK_SYSTEM_LOCAL_DATA_DIR = old;
    await rm(dir, { recursive: true, force: true });
  });
  const switchAccount = async (id) => {
    await rt.shutdown();
    rt = new Runtime();
    await bind(rt, id);
  };
  await bind(rt, owner);
  const read = (s = scope) => rt.command("local.data.getChanges", s);
  const apply = (input) =>
    rt.command("local.data.apply", { ...scope, ...input });
  const check = (input) =>
    rt.command("local.data.getApplyReceipt", { ...scope, ...input });
  const save = async (changes) =>
    rt.command("local.data.record", {
      ...scope,
      requestId: postId(),
      baseHash: (await read()).hash,
      changes,
    });
  const id = { type: "int8", text: "1" };
  const change = (before, after) => ({
    op: "update",
    rdbId: rdb,
    branch: "original",
    schemaName: "public",
    tableName: "people",
    relationOid: 90,
    structureReadAt: new Date().toISOString(),
    originalRowId: editedRow,
    rowKey: {
      kind: "primary",
      columns: [{ name: "id", type: "int8" }],
      oldValues: [id],
      newValues: [id],
    },
    before: { id, name: { type: "text", text: before } },
    after: { name: { type: "text", text: after } },
  });
  await save([
    change("Old", "Approved"),
    {
      op: "insert",
      rdbId: rdb,
      branch: "original",
      schemaName: "public",
      tableName: "notes",
      relationOid: 91,
      structureReadAt: new Date().toISOString(),
      after: { id, name: { type: "text", text: "Initial" } },
      primaryKey: ["id"],
    },
  ]);
  const initial = await read(),
    target = initial.changes.find((c) => c.tableName === "people").targetId;
  const requestId = postId(),
    selection = { baseHash: initial.hash, targetIds: [target], requestId };
  await assert.rejects(apply({ ...selection, branch: randomUUID() }));
  await assert.rejects(apply({ ...selection, baseHash: "0".repeat(64) }), {
    code: "conflict",
  });
  assert.equal(bodies.length, 0);
  await assert.rejects(apply(selection));
  assert.equal(requests.size, 1);
  await rt.shutdown();
  rt = new Runtime();
  await bind(rt, owner);
  assert.deepEqual((await read()).pendingApplies, [
    { requestId, targetIds: [target] },
  ]);
  await save([change("Approved", "Later")]);
  const edited = await read();
  assert.equal(edited.changes.length, 3);
  const suffix = edited.changes.find((c) => c.after.name?.text === "Later");
  assert.notEqual(suffix.id, bodies[0].dataChanges[0].id);
  await assert.rejects(apply({ ...selection, baseHash: edited.hash }), {
    code: "conflict",
  });
  await assert.rejects(
    apply({ ...selection, baseHash: edited.hash, requestId: postId() }),
    { code: "conflict" },
  );
  const discard = (view, rows) =>
    rt.command("local.data.discard", {
      ...scope,
      baseHash: view.hash,
      requestId: postId(),
      changes: rows.map(({ id, version }) => ({ id, version })),
    });
  await assert.rejects(discard(initial, initial.changes), { code: "conflict" });
  await assert.rejects(discard(edited, edited.changes), { code: "conflict" });
  assert.deepEqual(await read(), edited);
  wrongAck = true;
  await assert.rejects(apply({ requestId }), { code: "conflict" });
  assert.deepEqual(await read(), edited);
  wrongAck = false;
  const other = randomUUID();
  await switchAccount(other);
  const otherScope = { ...scope, expectedMemberId: other };
  assert.deepEqual((await read(otherScope)).pendingApplies, []);
  await assert.rejects(apply({ requestId }), { code: "wrong_account" });
  await assert.rejects(
    rt.command("local.data.apply", { ...otherScope, requestId }),
    { code: "not_found" },
  );
  await switchAccount(owner);
  const applyCalls = bodies.length;
  await assert.rejects(check({ requestId: postId() }), { code: "not_found" });
  await assert.rejects(check(selection));
  assert.equal(lookups.length, 0);
  assert.deepEqual(await check({ requestId }), { receipt: null });
  assert.deepEqual(await read(), edited);
  visible = true;
  denied = true;
  await assert.rejects(check({ requestId }), { code: "forbidden" });
  assert.deepEqual(await read(), edited);
  denied = false;
  const recovered = await check({ requestId });
  assert.equal(recovered.receipt.state, "applied");
  assert.deepEqual(lookups.at(-1), bodies[0]);
  assert.equal(bodies.length, applyCalls);
  const receipt = await apply({ requestId });
  assert.equal(receipt.state, "applied");
  assert.deepEqual(bodies[0], bodies.at(-1));
  denied = true;
  await assert.rejects(apply(selection), { code: "forbidden" });
  denied = false;
  assert.deepEqual(await apply(selection), receipt);
  const remaining = await read();
  assert.deepEqual(remaining.pendingApplies, []);
  assert.deepEqual(
    remaining.changes.map((c) => c.id).sort(),
    [initial.changes.find((c) => c.tableName === "notes").id, suffix.id].sort(),
  );
  rejectRows = true;
  const next = { ...selection, baseHash: remaining.hash, requestId: postId() };
  lose = true;
  await assert.rejects(apply(next));
  assert.deepEqual((await read()).pendingApplies, [
    { requestId: next.requestId, targetIds: next.targetIds },
  ]);
  const conflictCalls = bodies.length;
  const { receipt: conflict } = await check({ requestId: next.requestId });
  assert.equal(bodies.length, conflictCalls);
  assert.deepEqual(conflict.conflicts, [
    { id: suffix.id, reason: "original_changed" },
  ]);
  assert.deepEqual(await read(), remaining);
  assert.deepEqual(await apply({ requestId: next.requestId }), conflict);
  rejectRows = false;
  let enter, release;
  const started = new Promise((r) => {
    enter = r;
  });
  pause = {
    enter,
    wait: new Promise((r) => {
      release = r;
    }),
  };
  const finalId = postId();
  const flight = assert.rejects(apply({ ...next, requestId: finalId }));
  await started;
  await switchAccount(other);
  release();
  pause = undefined;
  await flight;
  await switchAccount(owner);
  assert.deepEqual((await read()).changes, remaining.changes);
  const final = await apply({ requestId: finalId });
  assert.deepEqual(final.accepted, [
    { id: suffix.id, version: suffix.version },
  ]);
  assert.deepEqual(
    (await read()).changes.map((c) => c.tableName),
    ["notes"],
  );

  const notes = await read();
  const insert = notes.changes[0];
  const insertRequest = {
    requestId: postId(),
    baseHash: notes.hash,
    targetIds: [insert.targetId],
  };
  const refusedId = postId();
  refuseNextApply = async () => {};
  await assert.rejects(apply({ ...insertRequest, requestId: refusedId }), {
    code: "review_required",
  });
  await switchAccount(owner);
  const callsBeforeRetry = bodies.length;
  await assert.rejects(apply({ requestId: refusedId }), {
    code: "review_required",
  });
  assert.equal(bodies.length, callsBeforeRetry);
  assert.deepEqual(await read(), notes);

  // A second delivery can commit while the first refusal is in flight.
  const entered = Promise.withResolvers();
  const releaseRefusal = Promise.withResolvers();
  refuseNextApply = async () => {
    entered.resolve();
    await releaseRefusal.promise;
  };
  const firstRefusal = assert.rejects(apply(insertRequest), {
    code: "review_required",
  });
  await entered.promise;
  try {
    lose = true;
    await assert.rejects(apply({ requestId: insertRequest.requestId }));
  } finally {
    releaseRefusal.resolve();
  }
  await firstRefusal;
  assert.deepEqual((await read()).pendingApplies, [
    { requestId: insertRequest.requestId, targetIds: insertRequest.targetIds },
  ]);
  await switchAccount(owner);
  const { originalRowId, ...edit } = change("Initial", "Revised");
  await save([
    {
      ...edit,
      tableName: insert.tableName,
      relationOid: insert.relationOid,
      before: insert.after,
      insertChangeId: insert.id,
    },
  ]);
  const insertAck = await apply({ requestId: insertRequest.requestId });
  assert.deepEqual(insertAck.accepted, [
    { id: insert.id, version: insert.version },
  ]);
  const preserved = await read();
  assert.equal(preserved.changes.length, 1);
  assert.equal(preserved.changes[0].insertChangeId, insert.id);
  assert.equal(preserved.changes[0].originalRowId, undefined);
  assert.equal(preserved.changes[0].after.name.text, "Revised");

  // A conclusive refusal closes the request, so the rows can be discarded.
  await save([change("Later", "Final")]);
  const kept = await read();
  const people = kept.changes.find((c) => c.tableName === "people");
  const keptRequest = {
    baseHash: kept.hash,
    targetIds: [people.targetId],
  };
  refuseNextWith = [400, "invalid_input"];
  await assert.rejects(apply({ ...keptRequest, requestId: postId() }), {
    code: "invalid_input",
  });
  assert.deepEqual((await read()).pendingApplies, []);
  // A refused redelivery may follow a delivery that already committed.
  const lostId = postId();
  lose = true;
  await assert.rejects(apply({ ...keptRequest, requestId: lostId }));
  refuseNextWith = [403, "forbidden"];
  await assert.rejects(apply({ requestId: lostId }), { code: "forbidden" });
  assert.deepEqual((await read()).pendingApplies, [
    { requestId: lostId, targetIds: keptRequest.targetIds },
  ]);
  assert.equal((await apply({ requestId: lostId })).state, "applied");
  assert.deepEqual(
    (await read()).changes.map((c) => c.id),
    [preserved.changes[0].id],
  );

  // An Agent's data_apply refused by the server closes its request the same way.
  await save([change("Final", "Agent")]);
  const forAgent = (await read()).changes.find((c) => c.tableName === "people");
  await rt.shutdown();
  // Other registrations have their own stores; open the one holding this edit.
  const stores = (await readdir(dir, { recursive: true }))
    .filter((f) => f.endsWith("private.sqlite"))
    .map((f) => new PrivateStore(join(dir, dirname(f))));
  const store = stores.find((s) =>
    s.db
      .prepare("SELECT 1 FROM working_data_changes WHERE id=?")
      .get(forAgent.id),
  );
  for (const other of stores) if (other !== store) other.db.close();
  const agentApply = prepareRunDataApply(
    store,
    { workspaceId: workspace, memberId: owner },
    { rdb, requestId: postId(), dataChanges: [dataChange.parse(forAgent)] },
  );
  await assert.rejects(
    agentApply.execute(
      async () => {
        throw new LocalError("invalid_input", "Refused.", 400);
      },
      () => true,
    ),
    { code: "invalid_input" },
  );
  store.db.close();
  rt = new Runtime();
  await bind(rt, owner);
  const afterAgent = await read();
  assert.deepEqual(afterAgent.pendingApplies, []);
  assert.equal(
    afterAgent.changes.find((c) => c.id === forAgent.id)?.version,
    forAgent.version,
  );
});
