import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import test from "node:test";
import {
  conversationCommands,
  createDeviceDataPull,
} from "@work-system/protocol/conversations";
import {
  dataApply,
  getApplyConflict,
  getApplyReceipt,
} from "@work-system/protocol/data-apply";
import { dataPullCommands } from "@work-system/protocol/data-pulls";
import { attachFiles, createMixed } from "@work-system/protocol/mixed-pull";
import { dataRequestId as id } from "../src/features/projects/data-apply.ts";
import { tabletData } from "../src/ipad/data/index.ts";
import { digest, scopeOf } from "../src/ipad/files/access.ts";

const rdb = randomUUID(),
  member = randomUUID(),
  projectId = randomUUID(),
  branch = randomUUID();
const identity = { expectedWorkspaceId: rdb, expectedMemberId: member };
const original = { ...identity, rdb, branch: "original" };
const issue = { ...original, branch };
const at = "2026-12-29T01:00:00.000Z";
const cell = (text) => ({ type: "text", text });
const key = { type: "int8", text: "10" };
const edited = randomUUID();
function update(scope, from, to) {
  return {
    op: "update",
    rdbId: scope.rdb,
    branch: scope.branch,
    schemaName: "public",
    tableName: "people",
    relationOid: 90,
    structureReadAt: at,
    originalRowId: edited,
    rowKey: {
      kind: "primary",
      columns: [{ name: "id", type: "int8" }],
      oldValues: [key],
      newValues: [key],
    },
    before: { id: key, name: cell(from) },
    after: { name: cell(to) },
  };
}
function insert(scope, name) {
  return {
    op: "insert",
    rdbId: scope.rdb,
    branch: scope.branch,
    schemaName: "public",
    tableName: "people",
    relationOid: 90,
    structureReadAt: at,
    after: { id: key, name: cell(name) },
    primaryKey: ["id"],
  };
}
const cmd = (name, input, signal) =>
  tabletData(`local.data.${name}`, input, signal);
const read = (scope) => cmd("getChanges", scope);
const edit = async (scope, changes) => ({
  ...scope,
  changes,
  baseHash: (await read(scope)).hash,
  requestId: id(),
});
const save = async (scope, ...changes) =>
  cmd("record", await edit(scope, changes));
const versions = (rows) => rows.map(({ id, version }) => ({ id, version }));
function selection(scope, snapshot) {
  return {
    ...scope,
    baseHash: snapshot.hash,
    targetIds: [...new Set(snapshot.changes.map((c) => c.targetId))],
  };
}
const applyRequest = async () => ({
  ...selection(original, await read(original)),
  requestId: id(),
});
const refusal = (code, status = 403) =>
  Response.json({ error: { code, message: "Refused." } }, { status });
function applied(body) {
  return {
    state: "applied",
    requestId: body.requestId,
    accepted: versions(body.dataChanges),
    history: {
      id: randomUUID(),
      rdbId: body.rdb,
      actor: { id: member, name: "QA" },
      source: "apply",
      pullRequest: null,
      createdAt: at,
      changes: body.dataChanges,
    },
  };
}
function database(id) {
  return {
    id,
    name: "workspace",
    display_name: "Workspace",
    kind: id === rdb ? "builtin" : "postgres",
    visibility: "private",
    status: "available",
    my_role: "member",
    can_write: true,
    require_review: false,
    member_count: 2,
    sql_setup_required: false,
  };
}

function fixture(t) {
  const state = {
    revision: null,
    value: null,
    member,
    session: member,
    writeCount: 0,
    calls: [],
    server: {},
    disk: new Map(),
  };
  const errors = [];
  t.after(() => assert.deepEqual(errors, []));
  t.mock.method(globalThis, "fetch", async (url, options) => {
    try {
      const body = JSON.parse(options.body);
      assert.equal(options.credentials, "same-origin");
      assert.ok(!("deviceId" in body) && !("deviceKey" in body));
      if (url === "/__ipad/journal") {
        assert.equal(body.expectedWorkspaceId, rdb);
        if ("value" in body) {
          await state.beforeWrite?.(body);
          if (body.expectedMemberId !== state.member)
            return refusal("wrong_account");
          if (body.expectedRevision !== state.revision)
            return refusal("conflict", 409);
          state.value = body.value;
          state.revision = String(++state.writeCount);
        }
        return Response.json({
          value: {
            workspaceId: rdb,
            memberId: state.member,
            revision: state.revision,
            value: state.value,
          },
        });
      }
      if (url === "/__ipad/checkout")
        return Response.json({ value: state.access });
      if (url === "/__ipad/disk") {
        assert.equal(body.lease, state.access.lease);
        const value = state.disk.get(body.path);
        if (!value) return refusal("ENOENT", 404);
        return Response.json({
          value:
            body.op === "readFile"
              ? Buffer.from(value).toString("base64")
              : { type: "file", size: value.length, mode: 33188 },
        });
      }
      assert.match(url, /^\/api\/commands\//);
      const name = url.split("/").at(-1);
      state.calls.push({ name, body });
      let result;
      if (state.server[name]) result = await state.server[name](body);
      else if (name === "me.get")
        result = {
          workspace: { id: rdb },
          member: { id: state.session, active: true },
        };
      else if (name === "rdb.get") result = database(body.rdbId);
      else if (name === "rdb.list") result = { rdbs: [database(rdb)] };
      else if (name === "projects.issue.get")
        result = {
          threadId: body.threadId,
          projectId,
          branch: "is-10",
          title: "Inventory",
          status: "in_progress",
          identifier: "IS-10",
          priority: "low",
          dueDate: null,
          assigneeId: null,
        };
      else assert.fail(`Unexpected request to ${name}`);
      return result instanceof Response ? result : Response.json(result);
    } catch (error) {
      errors.push(error.message);
      throw error;
    }
  });
  return state;
}

test("immutable local snapshots, exact edit replay, fold, stale discard and two writers", async (t) => {
  const state = fixture(t);
  const first = await edit(original, [update(original, "Old", "A")]);
  assert.equal(first.baseHash, createHash("sha256").update("[]").digest("hex"));
  await cmd("record", first);
  assert.deepEqual(await cmd("record", first), { changeCount: 1 });
  assert.equal(state.writeCount, 1);
  await assert.rejects(
    cmd("record", { ...first, changes: [insert(original, "B")] }),
    { code: "conflict" },
  );
  const before = await read(original);
  const b = await edit(original, [update(original, "A", "B")]);
  const c = { ...b, requestId: id(), changes: [update(original, "A", "C")] };
  const raced = await Promise.allSettled([cmd("record", b), cmd("record", c)]);
  assert.equal(raced.filter((r) => r.status === "fulfilled").length, 1);
  assert.equal(raced.find((r) => r.reason)?.reason.code, "conflict");
  const now = await read(original);
  assert.equal(now.changes.length, 1);
  assert.equal(now.changes[0].version, 2);
  assert.equal(now.changes[0].before.name.text, "Old");
  assert.equal(now.changes[0].recordedAgent, null);
  await assert.rejects(
    cmd("discard", {
      ...original,
      requestId: id(),
      baseHash: before.hash,
      changes: versions(before.changes),
    }),
    { code: "conflict" },
  );
  assert.deepEqual((await cmd("listBranches", {})).branches, [
    {
      rdbId: rdb,
      branch: "original",
      changeCount: 1,
      oldestAt: now.changes[0].recordedAt,
    },
  ]);
  const discard = {
    ...original,
    requestId: id(),
    baseHash: now.hash,
    changes: versions(now.changes),
  };
  await cmd("discard", discard);
  assert.deepEqual(await cmd("discard", discard), { changeCount: 0 });
  assert.deepEqual((await read(original)).changes, []);
});

test("a cell saved during permission checks refreshes the change list and its branches", async (t) => {
  const state = fixture(t);
  await save(original, update(original, "Old", "A"));
  const pending = await edit(original, [update(original, "A", "B")]);
  state.server["rdb.get"] = async () => {
    delete state.server["rdb.get"];
    await cmd("record", pending);
    return database(rdb);
  };
  const refreshed = await read(original);
  assert.equal(refreshed.changes[0].version, 2);
  assert.equal(refreshed.changes[0].after.name.text, "B");
  assert.equal(state.writeCount, 2);

  state.server["rdb.list"] = async () => {
    delete state.server["rdb.list"];
    await save(issue, insert(issue, "Added on issue"));
    return { rdbs: [database(rdb)] };
  };
  const { branches } = await cmd("listBranches", identity);
  assert.deepEqual(
    branches.map((item) => item.branch).sort(),
    ["original", branch].sort(),
  );
  assert.equal(state.writeCount, 3);
});

test("refreshing a moving snapshot rechecks access once and never replays an edit", async (t) => {
  const state = fixture(t);
  await save(original, update(original, "Old", "A"));
  const pending = await edit(original, [update(original, "A", "B")]);
  state.server["rdb.get"] = async () => {
    delete state.server["rdb.get"];
    await cmd("record", pending);
    state.server["rdb.get"] = () => refusal("forbidden");
    return database(rdb);
  };
  await assert.rejects(read(original), { code: "forbidden" });
  let checks = 0;
  state.server["rdb.get"] = () => {
    ++checks;
    state.revision = String(Number(state.revision) + 1);
    return database(rdb);
  };
  await assert.rejects(read(original), { code: "conflict" });
  assert.equal(checks, 2);
  assert.equal(state.writeCount, 2);
});

test("a schema, table and dependent row bind to this batch and travel together to a data PR", async (t) => {
  const state = fixture(t);
  const ref = () => ({ id: id(), version: 1, targetId: id() });
  const structural = {
    op: "structure",
    branch,
    rdbId: rdb,
    schemaName: "sales",
    structureReadAt: at,
    before: null,
  };
  const table = {
    ...structural,
    name: "budget",
    tableName: "budget",
    targetKind: "table",
    after: {
      name: "budget",
      description: "",
      createdSchema: ref(),
      columns: [
        {
          name: "id",
          type: "integer",
          defaultValue: "",
          nullable: false,
          primaryKey: true,
          unique: false,
        },
      ],
    },
  };
  const row = {
    op: "insert",
    branch,
    rdbId: rdb,
    schemaName: "sales",
    tableName: "budget",
    createdTable: ref(),
    structureReadAt: at,
    after: { id: { type: "int4", text: "1" } },
    primaryKey: ["id"],
  };
  await save(
    issue,
    {
      ...structural,
      name: "sales",
      targetKind: "schema",
      after: { name: "sales" },
    },
    table,
    row,
  );
  const snapshot = await read(issue);
  const [schema, created, added] = snapshot.changes;
  assert.equal(created.after.createdSchema.id, schema.id);
  assert.equal(added.createdTable.id, created.id);
  assert.equal(added.targetId, created.targetId);
  const upload = {
    ...issue,
    destination: "create_pull_request",
    baseHash: snapshot.hash,
    targetIds: [added.targetId],
    body: "Add the budget",
    draft: true,
  };
  state.server[createDeviceDataPull.name] = (body) => {
    createDeviceDataPull.input.parse(body);
    assert.deepEqual(body.pull_request.data_changes, snapshot.changes);
    return {
      id: body.id,
      type: "pr",
      dataUpload: {
        requestId: body.id,
        dataVersion: 1,
        accepted: versions(snapshot.changes),
      },
    };
  };
  const receipt = await cmd("upload", upload);
  assert.deepEqual(await cmd("upload", upload), receipt);
  assert.equal(
    state.calls.filter((c) => c.name === createDeviceDataPull.name).length,
    1,
  );
  assert.equal((await read(issue)).changes.length, 0);
});

test("a move checks the destination, rolls back both branches on failure and uses a single receipt", async (t) => {
  const state = fixture(t);
  await save(original, update(original, "A", "B"));
  await save(issue, update(issue, "B", "C"));
  const a = await read(original),
    b = await read(issue);
  const move = {
    ...issue,
    baseHash: b.hash,
    changes: versions(b.changes),
    requestId: id(),
    destinationBranch: "original",
    destinationHash: a.hash,
  };
  state.server["dataBranch.checkMove"] = () => ({ rowCount: 10001 });
  await assert.rejects(cmd("move", move), { code: "too_many_changes" });
  assert.deepEqual(await read(original), a);
  assert.deepEqual(await read(issue), b);
  state.server["dataBranch.checkMove"] = (body) => {
    assert.equal(body.local_changes.length, 1);
    assert.equal(body.local_changes[0].before.name.text, "A");
    assert.equal(body.local_changes[0].after.name.text, "C");
    return { rowCount: 1 };
  };
  await cmd("move", move);
  assert.deepEqual(await cmd("move", move), { changeCount: 0 });
  assert.equal(
    (await read(original)).changes[0].targetId,
    a.changes[0].targetId,
  );
  assert.deepEqual((await read(issue)).changes, []);
});

test("the real dispatcher and built-in query reader see the same account-scoped snapshot", async (t) => {
  const state = fixture(t);
  const { tabletCommand } = await import("../src/ipad/dispatch.ts");
  const { tabletPluginSnapshot } = await import(
    "../src/ipad/plugin-files/snapshot.ts"
  );
  await tabletCommand(
    "local.data.record",
    await edit(issue, [insert(issue, "Draft")]),
  );
  const snapshot = await tabletPluginSnapshot(issue);
  assert.deepEqual(snapshot, await read(issue));
  assert.equal(snapshot.changes[0].after.name.text, "Draft");
  state.server["rdb.get"] = () => ({ ...database(rdb), my_role: null });
  await assert.rejects(tabletPluginSnapshot(issue), { code: "forbidden" });
  state.member = randomUUID();
  await assert.rejects(read(issue), { code: "wrong_account" });
  state.member = member;
  delete state.server["rdb.get"];
  assert.deepEqual(await read(issue), snapshot);
  state.value.rows[0].change.recordedBy = randomUUID();
  await assert.rejects(read(issue), { code: "invalid_store" });
  assert.equal(state.writeCount, 1);
});

test("a lost apply, a retry refusal and an invalid receipt do not clear later edits", async (t) => {
  const state = fixture(t);
  await save(original, update(original, "Before", "Approved"));
  const intent = await applyRequest();
  const ref = { ...original, requestId: intent.requestId };
  let sent;
  state.server[dataApply.name] = (body) => {
    dataApply.input.parse(body);
    assert.equal(state.value.applies[0].state, "pending");
    sent = body;
    return refusal("server_unreachable", 503);
  };
  await assert.rejects(cmd("apply", intent), { code: "server_unreachable" });
  await save(original, update(original, "Approved", "Later"));
  const pending = await read(original);
  assert.equal(pending.changes.length, 2);
  assert.deepEqual(pending.pendingApplies, [
    { requestId: intent.requestId, targetIds: intent.targetIds },
  ]);
  await assert.rejects(
    cmd("discard", {
      ...original,
      requestId: id(),
      baseHash: pending.hash,
      changes: versions(sent.dataChanges),
    }),
    { code: "conflict" },
  );
  state.server[dataApply.name] = (body) => {
    assert.deepEqual(body, sent);
    return refusal("review_required", 409);
  };
  await assert.rejects(cmd("apply", ref), { code: "review_required" });
  state.server[getApplyReceipt.name] = (body) => {
    getApplyReceipt.input.parse(body);
    assert.deepEqual(body, sent);
    return { receipt: { ...applied(sent), accepted: [] } };
  };
  await assert.rejects(cmd("getApplyReceipt", ref), { code: "conflict" });
  assert.deepEqual(await read(original), pending);
  state.server[getApplyReceipt.name] = () => ({ receipt: applied(sent) });
  const { receipt } = await cmd("getApplyReceipt", ref);
  assert.equal(receipt.state, "applied");
  const latest = await read(original);
  assert.deepEqual(latest.pendingApplies, []);
  assert.deepEqual(latest.changes, pending.changes.slice(1));
});

test("a delayed insert acknowledgement transfers the server row witness only to its dependent edit", async (t) => {
  const state = fixture(t);
  await save(original, insert(original, "New"));
  const intent = await applyRequest();
  const confirmed = randomUUID();
  state.server[dataApply.name] = async (body) => {
    const change = update(original, "New", "Later");
    delete change.originalRowId;
    change.insertChangeId = body.dataChanges[0].id;
    await save(original, change);
    const response = applied(body);
    response.accepted[0].originalRowId = confirmed;
    return response;
  };
  await cmd("apply", intent);
  const { changes } = await read(original);
  assert.equal(changes.length, 1);
  assert.equal(changes[0].after.name.text, "Later");
  assert.equal(changes[0].originalRowId, confirmed);
  assert.equal(changes[0].insertChangeId, undefined);
});

test("conflict resolution rechecks the actual stamp and a fresh version before recording a new before image", async (t) => {
  const state = fixture(t);
  await save(original, update(original, "Old", "Mine"));
  const intent = await applyRequest();
  state.server[dataApply.name] = (body) => ({
    requestId: body.requestId,
    state: "conflicts",
    conflicts: [{ id: body.dataChanges[0].id, reason: "original_changed" }],
  });
  const result = await cmd("apply", intent);
  const row = {
    ...original,
    changeId: result.conflicts[0].id,
    version: 1,
    requestId: intent.requestId,
  };
  let stamp = "a".repeat(64);
  state.server[getApplyConflict.name] = (body) => {
    getApplyConflict.input.parse(body);
    return {
      kind: "update_update",
      id: row.changeId,
      version: 1,
      stamp,
      choices: ["keep_original", "keep_mine"],
      columns: [
        {
          name: "name",
          current: cell("Server"),
          recorded: cell("Old"),
          mine: cell("Mine"),
        },
      ],
    };
  };
  const first = await cmd("getApplyConflict", row);
  stamp = "b".repeat(64);
  const pick = { ...row, choice: "keep_mine" };
  await assert.rejects(
    cmd("resolveApplyConflict", { ...pick, stamp: first.stamp }),
    { code: "conflict" },
  );
  await cmd("resolveApplyConflict", { ...pick, stamp });
  const changed = (await read(original)).changes[0];
  assert.equal(changed.version, 2);
  assert.equal(changed.before.name.text, "Server");
  assert.equal(changed.after.name.text, "Mine");
  await assert.rejects(cmd("getApplyConflict", row), { code: "conflict" });
});

test("session expiry, cancellation, review policy and access denial protect the unsent selection", async (t) => {
  const state = fixture(t);
  await save(original, insert(original, "Unsynced"));
  const intent = await applyRequest();
  state.session = randomUUID();
  await assert.rejects(cmd("apply", intent), { code: "wrong_account" });
  state.session = member;
  state.server["rdb.get"] = () => ({ ...database(rdb), require_review: true });
  await assert.rejects(cmd("apply", intent), { code: "review_required" });
  delete state.server["rdb.get"];
  state.server[dataApply.name] = () => refusal("forbidden");
  await assert.rejects(cmd("apply", intent), { code: "forbidden" });
  assert.deepEqual((await read(original)).pendingApplies, []);
  const controller = new AbortController();
  const retry = await applyRequest();
  state.server[dataApply.name] = (body) => {
    controller.abort();
    return applied(body);
  };
  await assert.rejects(cmd("apply", retry, controller.signal), {
    name: "AbortError",
  });
  assert.equal(
    (await read(original)).pendingApplies[0].requestId,
    retry.requestId,
  );
  state.server[getApplyReceipt.name] = (body) => {
    state.member = randomUUID();
    return { receipt: applied(body) };
  };
  await assert.rejects(
    cmd("getApplyReceipt", { ...original, requestId: retry.requestId }),
    { code: "wrong_account" },
  );
  assert.equal(state.value.rows.length, 1);
});

function pushFixture(state, attemptId, headSha, publicationId) {
  const repo = {
    projectId,
    origin: "https://test.invalid",
    workspaceId: rdb,
    memberId: member,
    repository: "test/stock",
    defaultBranch: "main",
  };
  state.access = { identity: repo, writable: true, lease: "test" };
  state.disk.set("/repo/.git/HEAD", "ref: refs/heads/is-10\n");
  state.disk.set(
    "/repo/.git/config",
    '[remote "origin"]\n\turl = https://github.com/test/stock.git\n',
  );
  const path = `/repo/.git/work-system-publish-${digest([attemptId])}`;
  state.disk.set(
    path,
    JSON.stringify({
      scope: scopeOf(repo),
      branch: "is-10",
      sha: headSha,
      pushed: true,
      private: !!publicationId,
      publicationId,
      selection: digest([]),
    }),
  );
}
for (const mode of ["data only", "pushed commit"]) {
  test(`private ${mode} draft verifies origin and publishes the exact request after a lost reply`, async (t) => {
    const state = fixture(t);
    await save(issue, insert(issue, "Selected"));
    const snapshot = await read(issue);
    const threadId = id(),
      target = snapshot.changes[0].targetId;
    const pushed = mode === "pushed commit";
    const draft = {
      ...identity,
      id: threadId,
      issueId: branch,
      branch: pushed ? "is-10" : "",
      paths: [],
      body: "Budget",
      draft: true,
      data_targets: [target],
    };
    const ref = { ...identity, threadId, issueId: branch };
    const headSha = "a".repeat(40);
    const publicationId = "b".repeat(64);
    const publish = {
      ...identity,
      destination: "publish_private_pull_request",
      pullRequestId: threadId,
      projectId,
      branch,
      selections: [{ rdb, baseHash: snapshot.hash, targetIds: [target] }],
      scope: "with_replies",
      draft: true,
      includeWorkLogs: false,
      expectedPaths: [],
      ...(pushed && { expectedHeadSha: headSha, publicationId }),
    };
    await assert.rejects(cmd("upload", publish), { code: "conflict" });
    await assert.rejects(
      cmd("createPrivatePull", { ...draft, data_targets: [id()] }),
      { code: "conflict" },
    );
    state.server["projects.pull.createPrivate"] = (body) => {
      assert.equal(body.expectedMemberId, undefined);
      assert.equal(body.data_changes, undefined);
      assert.deepEqual(body.data_targets, [target]);
      return { threadId: randomUUID() };
    };
    await assert.rejects(cmd("createPrivatePull", draft), {
      code: "conflict",
    });
    state.server["projects.pull.privateDraft"] = () =>
      refusal("not_found", 404);
    assert.deepEqual(await cmd("privatePullOrigin", ref), { local: false });
    state.server["projects.pull.createPrivate"] = () => ({ threadId });
    await cmd("createPrivatePull", draft);
    assert.deepEqual(await cmd("privatePullOrigin", ref), { local: true });
    if (pushed) {
      pushFixture(state, threadId, headSha, publicationId);
      await assert.rejects(
        cmd("upload", { ...publish, publicationId: "c".repeat(64) }),
        { code: "changes_changed" },
      );
    }
    let sent;
    state.server["thread.publish"] = (body) => {
      conversationCommands.publishThread.input.parse(body);
      assert.equal(body.includeWorkLogs, false);
      assert.deepEqual(body.data_changes, snapshot.changes);
      if (!sent) {
        sent = body;
        return refusal("server_unreachable", 503);
      }
      assert.deepEqual(body, sent);
      return {
        id: threadId,
        type: "pr",
        isPrivate: false,
        dataUpload: {
          requestId: body.request_id,
          dataVersion: 1,
          accepted: versions(body.data_changes),
        },
      };
    };
    await assert.rejects(cmd("upload", publish), {
      code: "server_unreachable",
    });
    assert.deepEqual(await read(issue), snapshot);
    const done = await cmd("upload", publish);
    assert.equal(done.requestId, sent.request_id);
    assert.deepEqual((await read(issue)).changes, []);
  });
}

test("a missing create receipt is reconciled before adding just the new edit to the same pull", async (t) => {
  const state = fixture(t);
  await save(issue, update(issue, "A", "B"));
  let receipt;
  state.server[createDeviceDataPull.name] = (body) => {
    receipt = {
      requestId: body.id,
      dataVersion: 1,
      accepted: versions(body.pull_request.data_changes),
    };
    return refusal("server_unreachable", 503);
  };
  await assert.rejects(
    cmd("upload", {
      ...selection(issue, await read(issue)),
      destination: "create_pull_request",
      body: "Budget",
      draft: false,
    }),
    { code: "server_unreachable" },
  );
  await save(issue, update(issue, "B", "C"));
  state.server[dataPullCommands.receipts.name] = (body) => {
    assert.deepEqual(body.requestIds, [receipt.requestId]);
    return { receipts: [receipt] };
  };
  state.server[dataPullCommands.add.name] = (body) => {
    dataPullCommands.add.input.parse(body);
    assert.equal(body.dataChanges.length, 1);
    assert.equal(body.dataChanges[0].before.name.text, "B");
    return {
      requestId: body.requestId,
      dataVersion: 2,
      accepted: versions(body.dataChanges),
    };
  };
  const result = await cmd("upload", {
    ...selection(issue, await read(issue)),
    destination: "add_to_pull_request",
    pullRequestId: receipt.requestId,
    expectedDataVersion: 1,
  });
  assert.equal(result.dataVersion, 2);
  assert.deepEqual((await read(issue)).changes, []);
});

for (const mode of ["create", "attach"]) {
  test(`${mode} mixed PR verifies the iPad checkout, pushed SHA and combined acknowledgement`, async (t) => {
    const state = fixture(t);
    await save(issue, insert(issue, "Mango"));
    const input = {
      ...selection(issue, await read(issue)),
      projectId,
      attemptId: id(),
      headSha: "f".repeat(40),
      ...(mode === "create"
        ? {
            destination: "create_mixed_pull_request",
            draft: false,
            body: "Updated",
            sendToChannel: false,
          }
        : {
            destination: "attach_files_to_pull_request",
            pullRequestId: randomUUID(),
            expectedDataVersion: 4,
          }),
    };
    pushFixture(state, input.attemptId, input.headSha);
    await assert.rejects(cmd("upload", { ...input, headSha: "a".repeat(40) }), {
      code: "changes_changed",
    });
    state.access.writable = false;
    await assert.rejects(cmd("upload", input), { code: "forbidden" });
    state.access.writable = true;
    const command = mode === "create" ? createMixed : attachFiles;
    let wrong = true;
    state.server[command.name] = (body) => {
      command.input.parse(body);
      const dataVersion = mode === "create" ? 1 : 5;
      const dataUpload = {
        requestId: body.requestId,
        dataVersion,
        accepted: versions(body.dataChanges),
      };
      return {
        pullId: body.id ?? body.pullId,
        headSha: wrong ? "b".repeat(40) : body.headSha,
        dataUpload,
        ...(mode === "attach" && { dataVersion, number: 283 }),
      };
    };
    await assert.rejects(cmd("upload", input), { code: "conflict" });
    assert.equal((await read(issue)).changes.length, 1);
    wrong = false;
    const result = await cmd("upload", input);
    assert.equal(result.headSha, input.headSha);
    assert.deepEqual(await cmd("upload", input), result);
    assert.deepEqual((await read(issue)).changes, []);
  });
}

test("published table verification never overwrites an edit committed by another window", async (t) => {
  const state = fixture(t);
  const createdTable = { id: id(), version: 1, targetId: id() };
  const row = insert(issue, "Apple");
  delete row.relationOid;
  row.createdTable = createdTable;
  const intent = await edit(issue, [row]);
  state.server["dataBranch.verifyCreatedTables"] = async (body) => {
    assert.deepEqual(body, {
      rdb,
      branch,
      memberId: member,
      tables: [{ ...createdTable, schema: "public", table: "people" }],
    });
    await save(issue, insert(issue, "Other window"));
    return { verified: true };
  };
  await assert.rejects(cmd("record", intent), { code: "conflict" });
  const after = await read(issue);
  assert.deepEqual(
    after.changes.map((c) => c.after.name.text),
    ["Other window"],
  );
  state.server["dataBranch.verifyCreatedTables"] = () =>
    refusal("not_found", 404);
  await assert.rejects(save(issue, row), { code: "not_found" });
  assert.deepEqual(await read(issue), after);
});

test("multi-database selections require every membership and an exact response for both databases", async (t) => {
  const state = fixture(t);
  const external = { ...issue, rdb: randomUUID() };
  await save(external, insert(external, "From Postgres"));
  await save(issue, insert(issue, "Workspace"));
  const selections = await Promise.all(
    [issue, external].map(async (scope) => {
      const { rdb, baseHash, targetIds } = selection(scope, await read(scope));
      return { rdb, baseHash, targetIds };
    }),
  );
  const input = {
    ...identity,
    branch,
    destination: "create_pull_request",
    body: "Monthly review",
    draft: false,
    selections,
  };
  state.server["rdb.get"] = ({ rdbId }) =>
    rdbId === external.rdb ? refusal("forbidden") : database(rdbId);
  await assert.rejects(cmd("upload", input), { code: "forbidden" });
  assert.equal(state.value.uploads.length, 0);
  delete state.server["rdb.get"];
  let partial = true;
  state.server[createDeviceDataPull.name] = (body) => {
    const changes = body.pull_request.data_changes;
    assert.equal(changes.length, 2);
    const accepted = versions(partial ? changes.slice(0, 1) : changes);
    return {
      id: body.id,
      type: "pr",
      dataUpload: { requestId: body.id, dataVersion: 1, accepted },
    };
  };
  await assert.rejects(cmd("upload", input), { code: "conflict" });
  assert.equal(state.value.rows.length, 2);
  partial = false;
  await cmd("upload", { ...input, selections: selections.toReversed() });
  assert.equal(state.value.rows.length, 0);
});

test("an invalid pending payload cannot be sent even with an otherwise valid registration", async (t) => {
  const state = fixture(t);
  await save(original, insert(original, "Approved"));
  const intent = await applyRequest();
  state.server[dataApply.name] = () => refusal("cancelled", 499);
  await assert.rejects(cmd("apply", intent), { code: "cancelled" });
  state.value.applies[0].changes[0].after.name.text = "Corrupted";
  await assert.rejects(
    cmd("apply", { ...original, requestId: intent.requestId }),
    { code: "invalid_store" },
  );
  assert.equal(state.calls.filter((c) => c.name === dataApply.name).length, 1);
});

test("reopening an interrupted private draft checks the author's server selection without creating a second draft", async (t) => {
  const state = fixture(t);
  await save(issue, insert(issue, "Offline"));
  const threadId = id(),
    target = (await read(issue)).changes[0].targetId;
  const draft = {
    ...identity,
    id: threadId,
    issueId: branch,
    branch: "",
    paths: [],
    body: "Marketing",
    draft: true,
    data_targets: [target],
  };
  const ref = { ...identity, threadId, issueId: branch };
  state.server["projects.pull.createPrivate"] = () =>
    refusal("server_unreachable", 503);
  await assert.rejects(cmd("createPrivatePull", draft), {
    code: "server_unreachable",
  });
  const serverDraft = {
    projectId,
    issueId: branch,
    branch: "",
    title: "Marketing",
    paths: [],
    draft: true,
  };
  state.server["projects.pull.privateDraft"] = () => ({
    ...serverDraft,
    data_targets: [id()],
  });
  assert.deepEqual(await cmd("privatePullOrigin", ref), { local: false });
  state.server["projects.pull.privateDraft"] = () => ({
    ...serverDraft,
    data_targets: [target],
  });
  assert.deepEqual(await cmd("privatePullOrigin", ref), { local: true });
  assert.equal(
    state.calls.filter((c) => c.name === "projects.pull.createPrivate").length,
    1,
  );
  assert.equal(state.value.rows.length, 1);
});
