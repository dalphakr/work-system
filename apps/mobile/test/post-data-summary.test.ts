import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
import { QueryClient, QueryObserver } from "@tanstack/react-query";
import type { Database, Summary } from "../src/post-data-read.ts";

const calls: { id: string; body: unknown; name: string }[] = [];
const cancelled = new Set<string>();
const phone = {
  workSystemReceive(_packet: string) {},
  WorkSystemMobile: {
    postMessage(json: string) {
      const packet = JSON.parse(json);
      if (packet.op === "cancel") cancelled.add(packet.id);
      else calls.push(packet);
    },
  },
};
Object.defineProperty(globalThis, "window", {
  value: phone,
  configurable: true,
});
const { Workspace } = await import("../src/api.ts");
const {
  disclosure,
  changeBadge,
  summaryRows,
  rowDetails,
  moreLabel,
  summaryQuery,
  summaryPush,
} = await import("../src/post-data-read.ts");

const warehouse: Database = {
  access: "visible",
  displayName: "Warehouse",
  rdbId: "warehouse",
  state: "applied",
  applyId: "01945005-b398-7fed-ae00-4560c44fb78f",
  targets: [
    {
      targetId: "01945005-b398-7fed-ae00-4560c44fb78a",
      name: "orders",
      schemaName: "sales",
      targetKind: "table",
      changeCount: 12483,
      rowCounts: { added: 12480, modified: 3, deleted: 0 },
      structureChanged: true,
      conflictCount: 0,
    },
  ],
};
const billing: Database = {
  ...warehouse,
  displayName: "Billing",
  rdbId: "billing",
  state: "failed",
  applyId: null,
  targets: warehouse.targets.map((row) => ({
    ...row,
    targetKind: "schema",
    name: "archive",
    schemaName: "archive",
    rowCounts: { added: 0, modified: 0, deleted: 0 },
    changeCount: 1,
  })),
};
const mixed: Summary = {
  dataVersion: 4,
  databases: [warehouse, billing, { access: "restricted" }],
};

test("only visible targets contribute to the disclosure, spoken paths and apply receipts", () => {
  const rows = summaryRows(mixed);
  assert.equal(rows.restricted, true);
  assert.equal(rows.total, 2);
  assert.deepEqual(
    rows.groups.map(({ db }) => db.displayName),
    ["Warehouse", "Billing"],
  );
  assert.deepEqual(
    rows.groups.map(({ notices }) => notices),
    [["applied"], ["failed"]],
  );
  const first = rows.groups[0]?.db.targets[0];
  const second = rows.groups[1]?.db.targets[0];
  assert.ok(first && second);
  const details = rowDetails(first);
  assert.equal(
    details.spoken,
    "orders, table, sales, 12,480 rows added, 3 rows changed, structure changed",
  );
  assert.deepEqual(
    details.counts.map((count) => count.sign),
    ["+", "~"],
  );
  assert.equal(rowDetails(second).spoken, "archive, schema, structure changed");
  assert.equal(changeBadge(first), "Structure");
  assert.equal(changeBadge(second), "Structure");
  for (const targetKind of ["metric_view", "entity"] as const) {
    const column: Database["targets"][number] = { ...second, targetKind };
    assert.equal(changeBadge(column), "Definition");
    assert.match(rowDetails(column).spoken, /definition changed/);
  }
  assert.equal(changeBadge({ ...first, structureChanged: false }), null);
  assert.equal(rows.failures, 1);
  assert.equal(
    rows.hint?.replaceAll("\u00a0", " "),
    "Billing can be applied with Merge pull request on desktop.",
  );
  assert.deepEqual([1, 50, 1235, 1185].map(moreLabel), [
    "Show 1 more",
    "Show 50 more",
    "Show 50 more of 1,235",
    "Show 50 more of 1,185",
  ]);
});

test("a private database vanishes during a pull refresh and cannot return through a delayed response or failed retry", async (t) => {
  const cache = new QueryClient();
  const api = new Workspace("https://mobile.example.test", "ios");
  const options = summaryQuery(api, "pull", 4);
  const key = options.queryKey;
  const observer = new QueryObserver(cache, options);
  const stop = observer.subscribe(() => {});
  t.after(() => {
    stop();
    cache.clear();
    api.dispose();
  });
  const current = () => cache.getQueryData(key);
  async function respond(index: number, body: unknown, status = 200) {
    const call = calls[index];
    assert.ok(call);
    assert.equal(call.name, "pullRequest.getDataChanges");
    assert.deepEqual(call.body, {
      pullRequestId: "pull",
      includeReviewState: true,
      includeConflicts: true,
    });
    phone.workSystemReceive(
      JSON.stringify({ id: call.id, value: { status, body } }),
    );
    await setImmediate();
  }

  await respond(0, mixed);
  assert.deepEqual(current(), mixed);
  const pullEvent = (threadId: string) => ({
    type: "projects.pull.updated",
    payload: { threadId },
  });
  summaryPush(cache, key, pullEvent("another"));
  assert.equal(calls.length, 1);
  summaryPush(cache, key, pullEvent("pull"));
  const delayed = calls[1];
  assert.ok(delayed);
  summaryPush(cache, key, {
    type: "rdb.accessRevoked",
    payload: { rdbId: warehouse.rdbId },
  });
  assert.ok(cancelled.has(delayed.id));
  const sanitized = {
    dataVersion: 4,
    databases: [billing, { access: "restricted" }],
  };
  assert.deepEqual(current(), sanitized);
  await respond(1, mixed);
  assert.deepEqual(current(), sanitized);

  const retry = () => observer.refetch({ cancelRefetch: false });
  void retry();
  void retry();
  await respond(
    2,
    { error: { code: "busy", message: "The database is busy." } },
    503,
  );
  assert.equal(calls.length, 3);
  assert.deepEqual(current(), sanitized);
  void retry();
  await respond(
    3,
    { error: { code: "forbidden", message: "Access denied." } },
    403,
  );
  assert.doesNotMatch(JSON.stringify(current()), /billing|warehouse/i);
  void retry();
  await respond(4, { error: { code: "busy", message: "Still busy." } }, 503);
  assert.doesNotMatch(JSON.stringify(current()), /billing|warehouse/i);
  void retry();
  await respond(5, { ...mixed, dataVersion: 3 });
  assert.equal(
    observer.getCurrentResult().error?.message,
    "The pull request has changed.",
  );
  assert.doesNotMatch(JSON.stringify(current()), /billing|warehouse/i);
  void retry();
  await respond(6, { ...mixed, dataVersion: 5 });
  assert.deepEqual(current(), { ...mixed, dataVersion: 5 });
  void retry();
  await respond(7, mixed);
  assert.deepEqual(current(), { ...mixed, dataVersion: 5 });
  summaryPush(cache, key, {
    type: "rdb.updated",
    payload: { rdbId: "billing" },
  });
  assert.deepEqual(current(), { checking: true });
  void retry();
  await respond(
    8,
    { error: { code: "not_found", message: "Command not found." } },
    404,
  );
  assert.equal(current(), null);
});

test("the optional review read only falls back on the matching unknown key", async () => {
  const api = new Workspace("https://mobile.example.test", "android");
  const cache = new QueryClient();
  try {
    for (const [i, key] of [
      "includeReviewState",
      "includeConflicts",
      "unrelated",
    ].entries()) {
      const start = calls.length;
      const pending = cache.fetchQuery(summaryQuery(api, "doc", i));
      const original = calls[start];
      assert.ok(original);
      assert.deepEqual(original.body, {
        pullRequestId: "doc",
        includeReviewState: true,
        includeConflicts: true,
      });
      const rejected =
        key === "unrelated"
          ? assert.rejects(pending, /Invalid input/)
          : undefined;
      phone.workSystemReceive(
        JSON.stringify({
          id: original.id,
          value: {
            status: 400,
            body: {
              error: {
                code: "invalid_input",
                message: "Invalid input",
                details: {
                  inputIssues: [
                    { path: "", message: `Unrecognized key: "${key}"` },
                  ],
                },
              },
            },
          },
        }),
      );
      if (rejected) {
        await rejected;
        assert.equal(calls.length, start + 1);
        continue;
      }
      await setImmediate();
      const retry = calls[start + 1];
      assert.ok(retry);
      assert.equal(retry.name, "pullRequest.getDataChanges");
      assert.deepEqual(retry.body, {
        pullRequestId: "doc",
        ...(key === "includeConflicts" ? { includeReviewState: true } : {}),
      });
      phone.workSystemReceive(
        JSON.stringify({ id: retry.id, value: { status: 200, body: mixed } }),
      );
      assert.deepEqual(await pending, mixed);
      assert.equal(calls.length, start + 2);
    }
  } finally {
    cache.clear();
  }
});

test("database notices use only the visible review result and current permissions", () => {
  const review: NonNullable<Summary["reviewState"]> = {
    state: "open",
    canReview: ["approve"],
    approval: "stale",
    mergeAllowed: false,
    changesRequested: false,
    mergeBlockReason: "stale_approval",
    latestReviews: [],
    awaitingApproval: { rdbIds: ["billing"], restricted: true },
  };
  const current: Summary = {
    ...mixed,
    databases: [
      warehouse,
      { ...billing, state: "pending" },
      { access: "restricted" },
    ],
    reviewState: review,
  };
  const rows = summaryRows(current);
  assert.equal(rows.total, 2);
  assert.deepEqual(rows.groups[1]?.notices, ["approval"]);
  assert.deepEqual(rows.hidden, ["other-approval"]);
  assert.equal(rows.hint, "You can approve this on desktop.");
  assert.equal(rows.stale, true);
  assert.deepEqual(
    summaryRows({ ...current, reviewState: { ...review, canReview: [] } })
      .groups[1]?.notices,
    ["other-approval"],
  );
  assert.equal(summaryRows(current, "closed").hint, null);
  assert.equal(
    summaryRows({ ...current, reviewState: { ...review, canReview: [] } }).hint,
    null,
  );
  const merged = summaryRows(
    { ...current, reviewState: undefined },
    "files_merged",
  );
  assert.deepEqual(merged.groups[1]?.notices, ["not-applied"]);
  assert.deepEqual(merged.hidden, []);
  const privateOnly = summaryRows({
    dataVersion: 1,
    databases: [{ access: "restricted" }],
  });
  assert.equal(privateOnly.total, 0);
  assert.deepEqual(privateOnly.groups, []);
  assert.equal(privateOnly.hint, null);
  assert.deepEqual(privateOnly.hidden, []);
});

test("disclosure keeps all conflicting objects in server order and never leaves one hidden", () => {
  const base = warehouse.targets[0];
  assert.ok(base);
  const targets = Array.from({ length: 57 }, (_, index) => ({
    ...base,
    name: String(index),
    conflictCount: index % 9 === 2 ? index + 1 : 0,
  }));
  const start = disclosure(targets);
  assert.deepEqual(
    start.visible.map((row) => row.name),
    ["2", "11", "20", "29", "38", "47", "56"],
  );
  assert.equal(start.initial, 7);
  assert.equal(start.remaining, 50);
  assert.equal(targets[0]?.name, "0");
  assert.equal(moreLabel(51), "Show 51 more");
  assert.equal(disclosure(targets.slice(0, 6)).remaining, 0);
  assert.equal(disclosure(targets.slice(0, 7)).remaining, 2);
  assert.equal(disclosure(targets, 56).remaining, 0);
  const all = disclosure(targets, 57);
  assert.equal(all.visible.length, 57);
  assert.equal(all.visible[7]?.name, "0");
  assert.equal(all.visible.at(-1)?.name, "55");
});
