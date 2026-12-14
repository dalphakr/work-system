import assert from "node:assert/strict";
import { test } from "node:test";
import { dataPullCommands } from "@work-system/protocol/data-pulls";
import { dataChangeRows } from "../src/features/projects/data-change-rows.ts";

const target = {
  targetId: "019d0010-4120-7000-8000-000000000001",
  targetKind: "table",
  schemaName: "sales",
  name: "customers",
  changeCount: 6,
  rowCounts: { added: 2, modified: 3, deleted: 1 },
  structureChanged: true,
  conflictCount: 1,
};
const readable = {
  access: "visible",
  rdbId: "private-warehouse",
  displayName: "Private warehouse",
  state: "conflicts",
  applyId: null,
  targets: [target],
};
const restricted = { access: "restricted" };
const rows = (databases) =>
  dataChangeRows(
    dataPullCommands.get.output.parse({ dataVersion: 4, databases }),
  );

test("a readable PR target retains separate row counts, schema and conflicts", () => {
  const r = rows([readable, restricted]);
  assert.deepEqual(r.targets, [
    {
      id: target.targetId,
      kind: "table",
      name: "customers",
      databaseName: "Private warehouse",
      schemaName: "sales",
      counts: target.rowCounts,
      schemaChanged: true,
      conflict: true,
    },
  ]);
  assert.deepEqual(r.status, [{ kind: "conflicts", count: 1 }]);
  assert.equal(r.hiddenChanges, true);
});

test("after losing database access only one opaque placeholder survives", () => {
  assert.equal(rows([readable]).targets.length, 1);
  const hidden = rows([restricted]);
  assert.deepEqual(hidden, { targets: [], status: [], hiddenChanges: true });
  assert.throws(() => rows([{ ...restricted, targets: [target] }]));
  assert.throws(() => rows([restricted, restricted]));
});

test("partially applied databases report their individual states without completing the PR", () => {
  const base = { ...readable, targets: [{ ...target, conflictCount: 0 }] };
  const r = rows([
    { ...base, state: "applied", displayName: "First" },
    { ...base, state: "failed", displayName: "Second" },
    restricted,
  ]);
  assert.deepEqual(r.status, [
    { kind: "applied", databaseName: "First" },
    { kind: "not-applied", databaseName: "Second" },
  ]);
  assert.ok(r.hiddenChanges);
});

test("data merge eligibility needs a decision for the displayed version and conceals inaccessible database IDs", async () => {
  const { dataMergeBlock, dataRequestId } = await import(
    "../src/features/projects/data-apply.ts"
  );
  const check = (mergeBlock, databases = [restricted], version = 4) =>
    dataMergeBlock(
      dataPullCommands.get.output.parse({
        dataVersion: 4,
        databases,
        mergeBlock,
      }),
      version,
    );
  assert.equal(check(null), undefined);
  assert.equal(check(undefined), "Data checks are unavailable");
  assert.equal(check(null, [restricted], 5), "Data checks are unavailable");
  assert.equal(check({ code: "conflicts" }), "Conflicts with original data");
  assert.equal(
    check({ code: "stale_approval" }),
    "Data changed after the last approval",
  );
  assert.equal(
    check({ code: "membership_required" }),
    "Only members of the database can merge its data changes",
  );
  assert.equal(
    check({ code: "membership_required", rdbId: readable.rdbId }, [readable]),
    "Only members of Private warehouse can merge its data changes",
  );
  assert.throws(() =>
    check({ code: "membership_required", rdbId: readable.rdbId }),
  );
  const requestId = dataRequestId();
  assert.notEqual(dataRequestId(), requestId);
  assert.ok(
    dataPullCommands.apply.input.safeParse({
      requestId,
      expectedDataVersion: 4,
      pullRequestId: "pr",
    }).success,
  );
});

test("a lost apply reply replays its ID and an acknowledged partial application allows a new attempt", async () => {
  const { applyDataVersion } = await import(
    "../src/features/projects/data-apply.ts"
  );
  const pending = new Map(),
    attempts = [],
    replies = new Map(),
    applied = new Set();
  const storage = {
    getItem: (key) => pending.get(key) ?? null,
    setItem: (key, id) => pending.set(key, id),
    removeItem: (key) => pending.delete(key),
  };
  const connection = {
    session: { workspace: { id: "ws" }, member: { id: "member" } },
    async command(definition, input) {
      assert.equal(definition.name, "pullRequest.applyData");
      const { requestId, expectedDataVersion } = definition.input.parse(input);
      attempts.push(requestId);
      assert.equal(expectedDataVersion, 4);
      if (replies.has(requestId)) return replies.get(requestId);
      const destination = applied.size === 0 ? "first" : "second";
      applied.add(destination);
      const result = definition.output.parse({
        dataVersion: 4,
        state: applied.size === 1 ? "files_merged" : "merged",
        databases: ["first", "second"].map((id) => ({
          access: "visible",
          rdbId: id,
          displayName: id,
          state: applied.has(id) ? "applied" : "failed",
          applyId: applied.has(id) ? requestId : null,
          targets: [],
        })),
      });
      replies.set(requestId, result);
      if (attempts.length === 1) throw Error("Reply lost");
      return result;
    },
  };
  const apply = () => applyDataVersion(connection, "pull", 4, storage);
  await assert.rejects(apply, /Reply lost/);
  assert.equal((await apply()).state, "files_merged");
  assert.equal((await apply()).state, "merged");
  assert.deepEqual([...applied], ["first", "second"]);
  assert.equal(attempts[0], attempts[1]);
  assert.notEqual(attempts[1], attempts[2]);
  assert.equal(pending.size, 0);
});
test("each RDB awaiting approval and each one the viewer's approval doesn't count for gets a line (08 DR-12, P-308)", () => {
  const rdbId = "019d0010-4120-7000-8000-0000000000aa";
  const database = {
    ...readable,
    rdbId,
    state: "pending",
    targets: [{ ...target, conflictCount: 0 }],
  };
  const reviewState = (state, extra) => ({
    state,
    latestReviews: [],
    approval: "none",
    changesRequested: false,
    canReview: [],
    mergeAllowed: false,
    mergeBlockReason: "review_required",
    ...extra,
  });
  const review = (state) =>
    dataChangeRows(
      dataPullCommands.get.output.parse({
        dataVersion: 4,
        databases: [database, restricted],
        reviewState: reviewState(state, {
          awaitingApproval: { rdbIds: [rdbId], restricted: true },
          uncountedApproval: { rdbIds: [rdbId], restricted: true },
        }),
      }),
    ).status;
  assert.deepEqual(review("open"), [
    { kind: "needs-approval", databaseName: "Private warehouse" },
    { kind: "needs-approval" },
    { kind: "approval-not-counted", databaseName: "Private warehouse" },
    { kind: "approval-not-counted" },
  ]);
  assert.deepEqual(review("merged"), []);
});

test("a missing approval shows Review required for every viewer before membership blocks the merge (08 DR-12, 03 PT-02)", async () => {
  const { dataMergeBlock, dataStatusBlock } = await import(
    "../src/features/projects/data-apply.ts"
  );
  const rdbId = readable.rdbId;
  const summary = (review, mergeBlock) =>
    dataPullCommands.get.output.parse({
      dataVersion: 4,
      databases: [readable],
      mergeBlock,
      reviewState: {
        state: "open",
        latestReviews: [],
        approval: "none",
        changesRequested: false,
        canReview: [],
        mergeAllowed: false,
        mergeBlockReason: "membership_required",
        ...review,
      },
    });
  const nonMember = { code: "membership_required", rdbId };
  const awaiting = summary(
    { awaitingApproval: { rdbIds: [rdbId], restricted: false } },
    nonMember,
  );
  assert.equal(dataStatusBlock(awaiting, 4), "review_required");
  assert.equal(dataMergeBlock(awaiting, 4), "Review required");
  const stale = summary(
    {
      approval: "stale",
      awaitingApproval: { rdbIds: [rdbId], restricted: false },
    },
    nonMember,
  );
  assert.equal(dataStatusBlock(stale, 4), "stale_approval");
  // Approved by a member: the status stays, only the merge button is off.
  const approved = summary({ approval: "current" }, nonMember);
  assert.equal(dataStatusBlock(approved, 4), undefined);
  assert.equal(
    dataMergeBlock(approved, 4),
    "Only members of Private warehouse can merge its data changes",
  );
  // A member who requested changes still sees Review required first.
  const changes = summary(
    {
      changesRequested: true,
      mergeBlockReason: "changes_requested",
      awaitingApproval: { rdbIds: [rdbId], restricted: false },
    },
    null,
  );
  assert.equal(dataStatusBlock(changes, 4), "review_required");
  assert.equal(dataStatusBlock(awaiting, 5), undefined);
});

test("only a checked pending database gains a positive application status", () => {
  const builtin = {
    ...readable,
    rdbId: "workspace",
    state: "pending",
    targets: [{ ...target, conflictCount: 0 }],
  };
  const external = { ...builtin, rdbId: "external", displayName: "External" };
  const summary = dataPullCommands.get.output.parse({
    dataVersion: 4,
    databases: [builtin, external, restricted],
  });
  assert.deepEqual(dataChangeRows(summary).status, []);
  assert.deepEqual(
    dataChangeRows(summary, { checkedDatabase: "workspace" }).status,
    [{ kind: "can-apply", databaseName: builtin.displayName }],
  );
  assert.deepEqual(
    dataChangeRows(summary, {
      checkedDatabase: "workspace",
      showUnconfirmed: true,
    }),
    {
      targets: dataChangeRows(summary).targets,
      hiddenChanges: true,
      status: [
        { kind: "can-apply", databaseName: builtin.displayName },
        { kind: "unconfirmed", databaseName: external.displayName },
      ],
    },
  );
  assert.deepEqual(dataChangeRows(summary, { showUnconfirmed: true }).status, [
    { kind: "unconfirmed", databaseName: builtin.displayName },
    { kind: "unconfirmed", databaseName: external.displayName },
  ]);
  const changed = {
    ...summary,
    databases: [{ ...builtin, targets: [target] }, external, restricted],
  };
  assert.deepEqual(
    dataChangeRows(changed, { checkedDatabase: "workspace" }).status,
    [{ kind: "conflicts", count: 1 }],
  );
});
