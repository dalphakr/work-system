import assert from "node:assert/strict";
import test from "node:test";
import { CommandError } from "../src/api.ts";
import {
  metricViewCommentsLocation,
  metricViewLocation,
} from "../src/features/structured-data/location.ts";
import {
  beginHistoryCheck,
  finishHistoryCheck,
  historyAccessOf,
  issueVisitAffected,
} from "../src/history-access.ts";
import { checkHistoryLocations } from "../src/history-checks.ts";
import { fresh, serialize } from "../src/layout.ts";
import { browserLocation, browserUrl } from "../src/location-url.ts";

const origin = "https://work.example.test";
const issueKey = "PRA-003";
const branch = "636af3c4-1a29-49f1-8453-d085a1e352a9";
const rdb = "ca0fdf65-80a3-4abc-bfa5-2bab1ab76923";
const database = {
  id: rdb,
  name: "workspace",
  display_name: "Workspace",
  kind: "builtin",
  visibility: "private",
  status: "available",
  my_role: "member",
  can_write: true,
  require_review: true,
};

test("Metric View addresses round-trip the Issue and preserve the existing Original and Comments addresses", (t) => {
  const previous = globalThis.window;
  globalThis.window = { location: new URL(origin) };
  t.after(() => {
    globalThis.window = previous;
  });
  const original = metricViewLocation("upstream/%", "quarterly sales");
  const issue = metricViewLocation("upstream/%", "quarterly sales", issueKey);
  const comments = metricViewCommentsLocation("upstream/%", "quarterly sales");
  const path = "/data/upstream%2F%25/metrics/quarterly%20sales";
  for (const [location, address] of [
    [original, path],
    [issue, `${path}?branch=${issueKey}`],
    [comments, `${path}/comments`],
  ]) {
    assert.equal(browserUrl(location).href, origin + address);
    assert.deepEqual(browserLocation(new URL(address, origin)), location);
  }
  for (const invalid of [
    `${path}?branch=`,
    `${path}?branch=${issueKey}&branch=${issueKey}`,
    `${path}?branch=${issueKey}&row=1`,
    `${path}/comments?branch=${issueKey}`,
    `/data/upstream%2F%25/metrics?branch=${issueKey}`,
  ]) {
    assert.equal(browserLocation(new URL(invalid, origin)), undefined);
  }
});

test("Metric History reads the exact Issue and the current registration before restoring a private title", async () => {
  const location = {
    ...metricViewLocation("workspace", "sales", issueKey),
    title: "sales",
  };
  const state = fresh(location);
  const change = {
    id: "019b84aa-fde1-7c14-b72d-ccbeb7aa3611",
    version: 1,
    seq: 1,
    rdbId: rdb,
    op: "metric_view",
    targetKind: "metric_view",
    targetId: "019b84aa-fde1-7c14-b72d-ccbeb7aa3612",
    name: "sales",
    before: null,
    after: { yaml: "label: Monthly revenue" },
    recordedBy: "author",
    recordedAgent: null,
    recordedAt: "2026-12-04T01:00:00.000Z",
  };
  let permitted = true;
  const check = async (member) => {
    beginHistoryCheck(state);
    await checkHistoryLocations(
      { workspace: { id: rdb }, member: { id: member } },
      [location],
      new AbortController().signal,
      (targets, flags) =>
        finishHistoryCheck(state, state.historyAccess.epoch, targets, flags),
      {
        desktop: () => true,
        posts: async () => [],
        local: async (name, input) => {
          assert.ok(permitted);
          assert.equal(name, "local.data.getChanges");
          assert.deepEqual(input, {
            rdb,
            branch,
            expectedMemberId: member,
            expectedWorkspaceId: rdb,
          });
          return {
            changes: member === "author" ? [change] : [],
            hash: "a".repeat(64),
          };
        },
        remote: async (name, input) => {
          if (name === "rdb.list") return { rdbs: [database] };
          if (name === "search.threads") {
            assert.deepEqual(input, {
              query: issueKey,
              type: "issue",
              offset: 0,
            });
            return {
              count: 1,
              countCapped: false,
              nextOffset: null,
              results: [
                {
                  id: branch,
                  authorId: "author",
                  authorName: "Author",
                  authorAgent: null,
                  channelId: "channel",
                  channelType: "project",
                  location: "Project",
                  publishedAt: null,
                  createdAt: change.recordedAt,
                  isPrivate: true,
                  snippet: issueKey,
                  highlights: [],
                  parent: null,
                  issue: {
                    identifier: permitted ? issueKey : "PRA-002",
                    title: "Issue",
                  },
                  pull: null,
                },
              ],
            };
          }
          assert.ok(permitted);
          if (name === "metricView.get") {
            assert.deepEqual(input, {
              rdb,
              branch,
              name: "sales",
              local_changes: member === "author" ? [change] : [],
            });
            if (member !== "author")
              throw new CommandError(
                "not_found",
                "Metric View not found.",
                404,
              );
            return {
              yaml: change.after.yaml,
              definition: null,
              validation: "invalid",
              errors: [],
            };
          }
          assert.equal(name, "navigation.checkLocations");
          assert.deepEqual(input, {
            locations: [{ kind: "issue", id: branch }],
          });
          return { readable: [true] };
        },
      },
    );
    return historyAccessOf(state.historyAccess, location);
  };
  assert.equal(await check("author"), undefined);
  assert.equal(issueVisitAffected(location, branch), true);
  assert.equal(await check("reader"), "denied");
  assert.ok(!serialize(state).includes('"title":"sales"'));
  permitted = false;
  assert.equal(await check("author"), "denied");
});
