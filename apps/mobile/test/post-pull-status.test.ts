import assert from "node:assert/strict";
import test from "node:test";
import { QueryClient } from "@tanstack/react-query";
import type { Database, Summary } from "../src/post-data-read.ts";
import {
  publicDiscussions,
  threadDiscussion,
} from "../src/post-issue-links.ts";
import {
  pullHeading,
  pullStatus,
  showConflictLine,
} from "../src/post-pull-status.ts";

const calls: string[] = [];
const phone = {
  workSystemReceive(_message: string) {},
  WorkSystemMobile: {
    postMessage(message: string) {
      calls.push(JSON.parse(message).id);
    },
  },
};
Object.defineProperty(globalThis, "window", {
  value: phone,
  configurable: true,
});
const { Workspace } = await import("../src/api.ts");
const { summaryRows, summaryQuery, summaryPush } = await import(
  "../src/post-data-read.ts"
);

const database = (state: Database["state"], id = state): Database => ({
  access: "visible",
  rdbId: id,
  displayName: id,
  state,
  applyId: null,
  targets: [],
});
const restricted = { access: "restricted" } as const;
const review: NonNullable<Summary["reviewState"]> = {
  state: "open",
  latestReviews: [],
  canReview: [],
  changesRequested: false,
  approval: "current",
  mergeBlockReason: null,
  mergeAllowed: true,
};

test("progress replaces a review, without overriding a draft or a terminal pull", () => {
  const rows = (states: Database["state"][]) =>
    summaryRows({ dataVersion: 1, databases: states.map((s) => database(s)) });
  for (const stage of [
    "draft",
    "closed",
    "merged",
    "changes-requested",
    "ready-for-review",
    "ready-to-merge",
    "review-required",
    "merging",
    "conflicts",
    "data-conflicts",
    "checks-failing",
    "checks-running",
    "blocked",
  ] as const)
    assert.equal(pullStatus(stage, rows(["pending"])).state, stage);
  const busy = rows(["applied", "applying", "failed"]);
  for (const stage of ["draft", "closed", "merged"] as const)
    assert.equal(pullStatus(stage, busy).state, stage);
  assert.equal(pullStatus("changes-requested", busy).state, "merging");
  assert.equal(pullStatus("ready-to-merge", rows(["failed"])).state, "failed");
  assert.equal(
    pullStatus("ready-for-review", rows(["applied", "failed"])).state,
    "partial-failure",
  );
  assert.equal(
    pullStatus("review-required", rows(["applied", "conflicts"])).state,
    "data-conflicts",
  );
});

test("file and data results retain their separate meanings across the same read", () => {
  const current = {
    dataVersion: 4,
    databases: [database("pending")],
    reviewState: review,
  };
  const rows = (data: Summary) => summaryRows(data, "files_merged");
  assert.deepEqual(pullStatus("data-not-applied"), {
    filesMerged: true,
    state: "data-not-applied",
  });
  assert.deepEqual(pullStatus("ready-for-review", rows(current)), {
    filesMerged: true,
    state: "approved",
  });
  assert.equal(
    rows(current).hint?.replaceAll("\u00a0", " "),
    "pending can be applied with Apply data changes on desktop.",
  );
  const waiting = rows({
    ...current,
    reviewState: {
      ...review,
      awaitingApproval: { rdbIds: ["pending"], restricted: false },
    },
  });
  assert.equal(pullStatus("data-not-applied", waiting).state, "approval");
  assert.equal(waiting.hint, null);
  for (const [state, expected] of [
    ["failed", "partial-failure"],
    ["conflicts", "data-conflicts"],
    ["applying", "applying"],
    ["pending", "partial"],
  ] as const) {
    const changes = rows({
      ...current,
      databases: [database("applied"), database(state)],
    });
    assert.deepEqual(pullStatus("data-not-applied", changes), {
      filesMerged: true,
      state: expected,
    });
  }
  const partial = {
    dataVersion: 4,
    databases: [database("applied"), restricted],
  };
  assert.equal(
    pullStatus("ready-for-review", summaryRows(partial)).state,
    "partial",
  );
  assert.deepEqual(summaryRows(partial).hidden, []);
  assert.deepEqual(rows(partial).hidden, []);
  assert.deepEqual(summaryRows(partial, "closed").hidden, []);
  assert.equal(
    rows(partial).hint?.replaceAll("\u00a0", " "),
    "The remaining changes can be applied with Apply data changes on desktop.",
  );
  assert.equal(pullStatus("data-not-applied", rows(partial)).state, "partial");
  const unknown = rows({ dataVersion: 4, databases: [restricted] });
  assert.equal(
    pullStatus("data-not-applied", unknown).state,
    "data-not-applied",
  );
  assert.equal(unknown.hint, null);
});

test("a delayed file read cannot replace a newer public title or another thread's link", () => {
  const file = {
    threadId: "thread",
    issueId: "issue",
    projectId: "project",
    number: 15,
    title: "A title that wraps ".repeat(20).trim(),
    state: "files_merged",
    updatedAt: "2026-12-26T10:00:00Z",
    url: "https://github.com/team/repository/pull/15",
    dataVersion: 4,
  } as const;
  const [row] = publicDiscussions("issue", "project", {
    pulls: [file],
    replySummaries: [
      {
        ...file,
        state: "data-not-applied",
        isPrivate: false,
        headSha: "sha",
        baseBranch: "main",
      },
    ],
  });
  assert.ok(row);
  const older = {
    ...file,
    title: "Earlier",
    updatedAt: "2026-12-26T09:59:00Z",
    dataVersion: 3,
  };
  const link = threadDiscussion(row, older);
  assert.equal(link?.name, "Pull request #15");
  assert.equal(link?.file?.title, file.title);
  assert.equal(link?.filesUrl, `${file.url}/files`);
  assert.equal(link?.dataVersion, 4);
  for (const change of [
    { threadId: "next" },
    { issueId: "next" },
    { projectId: "next" },
    { number: 16 },
  ])
    assert.equal(threadDiscussion(row, { ...file, ...change }), undefined);
  assert.equal(
    pullHeading("Original description", file.title).title,
    file.title,
  );
  assert.equal(pullHeading(file.title, file.title).promote, true);
  assert.equal(
    pullHeading("# Heading\n\nOriginal description", "Heading").title,
    undefined,
  );
  assert.equal(
    pullHeading(
      "[Campaign](https://example.test)",
      "Campaign",
      "https://mobile.example.test",
    ).promote,
    true,
  );
  assert.equal(pullHeading("Visible post").promote, true);
  assert.equal(
    pullHeading("First paragraph\n\nSecond paragraph").promote,
    false,
  );
});

test("a concurrent version update joins the public read and revocation removes the status evidence", async (t) => {
  const api = new Workspace("https://mobile.example.test", "ios");
  const cache = new QueryClient();
  t.after(() => {
    cache.clear();
    api.dispose();
  });
  const first = summaryQuery(api, "original", 0);
  const latest = summaryQuery(api, "original", 4);
  const reads = [cache.fetchQuery(first), cache.fetchQuery(latest)];
  assert.equal(calls.length, 1);
  const body: Summary = {
    dataVersion: 4,
    databases: [database("applying"), restricted],
  };
  phone.workSystemReceive(
    JSON.stringify({ id: calls[0], value: { status: 200, body } }),
  );
  assert.deepEqual(await Promise.all(reads), [body, body]);
  assert.equal(
    cache.getQueryData(summaryQuery(api, "other", 4).queryKey),
    undefined,
  );
  summaryPush(cache, first.queryKey, {
    type: "rdb.accessRevoked",
    payload: { rdbId: "applying" },
  });
  const visible = cache.getQueryData(latest.queryKey);
  assert.ok(visible && "databases" in visible);
  assert.equal(
    pullStatus("ready-for-review", summaryRows(visible)).state,
    "ready-for-review",
  );
  assert.equal(summaryRows(visible).total, 0);
});

test("a visible conflict keeps the review stage and counts the affected objects only once", () => {
  const db = database("pending");
  db.targets = (
    ["table", "table", "schema", "metric_view", "entity"] as const
  ).map((targetKind, i) => ({
    targetId: String(i),
    name: `t${i}`,
    schemaName: "sales",
    rowCounts: { added: 0, modified: 0, deleted: 1 },
    targetKind,
    structureChanged: false,
    changeCount: 3,
    conflictCount: i === 0 ? 3 : i === 3 ? 0 : 1,
  }));
  const data = { dataVersion: 1, databases: [db, restricted] };
  const open = summaryRows(data, "open");
  for (const stage of [
    "ready-for-review",
    "review-required",
    "draft",
    "changes-requested",
  ] as const) {
    const { state } = pullStatus(stage, open);
    assert.equal(state, stage);
    assert.equal(showConflictLine(state, open), true);
  }
  for (const stage of ["closed", "merged", "data-conflicts"] as const) {
    assert.equal(showConflictLine(stage, open), false);
  }
  assert.equal(
    open.hint?.replaceAll("\u00a0", " "),
    "6 conflicts in 2 tables, 1 schema, and 1 entity must be resolved on desktop before merging.",
  );
  assert.equal(summaryRows(data, "closed").hint, null);
  const applied = summaryRows(data, "files_merged");
  assert.match(applied.hint ?? "", /before the data can be applied\.$/);
  assert.equal(pullStatus("data-not-applied", applied).state, "data-conflicts");
  const receipt = summaryRows(
    { ...data, databases: [database("conflicts"), restricted] },
    "files_merged",
  );
  assert.equal(receipt.conflictSummary, null);
  assert.equal(
    receipt.hint?.replaceAll("\u00a0", " "),
    "Conflicts must be resolved on desktop before the data can be applied.",
  );
});
