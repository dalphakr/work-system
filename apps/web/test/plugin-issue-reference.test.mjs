import assert from "node:assert/strict";
import test from "node:test";
import { CommandError } from "../src/api.ts";
import { readFileIssue } from "../src/features/plugins/issue-reference.ts";

const raw = "issue://FLOW-003";
const identifier = "FLOW-003";
const exact = {
  id: "right-thread",
  issue: { identifier, title: "Right" },
};
const decoy = {
  id: "other-thread",
  issue: { identifier: "FLOW-004", title: "Contains FLOW-003" },
};
const scope = new AbortController().signal;
const issue = { identifier, threadId: exact.id, title: "Right" };
const activeView = { state: "active" };

function page(hit, nextOffset = null) {
  return {
    results: [
      {
        authorId: null,
        authorName: "QA",
        authorAgent: null,
        channelId: "project",
        channelType: "project",
        location: "Project",
        publishedAt: null,
        createdAt: "2026-01-01",
        isPrivate: false,
        snippet: identifier,
        highlights: [],
        parent: null,
        pull: null,
        ...hit,
      },
    ],
    nextOffset,
    count: 2,
    countCapped: false,
  };
}

test("installed File Issue references use the exact identifier on later pages and recheck the signed view", async () => {
  const calls = [];
  const got = await readFileIssue(
    raw,
    "file-view",
    scope,
    () => true,
    async (command, input, signal) => {
      assert.equal(signal, scope);
      calls.push([command.name, input]);
      if (command.name === "plugin.viewStatus") return activeView;
      if (command.name === "search.threads")
        return input.offset === 0 ? page(decoy, 20) : page(exact);
      return issue;
    },
  );
  assert.equal(got, issue);
  assert.deepEqual(calls, [
    ["plugin.viewStatus", { viewId: "file-view" }],
    [
      "search.threads",
      { query: identifier, type: "issue", offset: 0, sort: "relevance" },
    ],
    [
      "search.threads",
      { query: identifier, type: "issue", offset: 20, sort: "relevance" },
    ],
    ["projects.issue.get", { threadId: exact.id }],
    ["plugin.viewStatus", { viewId: "file-view" }],
  ]);
  assert.equal(
    await readFileIssue(
      "issue://FLOW-003#extra",
      "file-view",
      scope,
      () => true,
      () => assert.fail("malformed target"),
    ),
    undefined,
  );
});

test("wrong-session view, access loss after search and superseded lookup all hide the Issue", async () => {
  assert.equal(
    await readFileIssue(
      raw,
      "file-view",
      scope,
      () => true,
      async (command) => {
        assert.equal(command.name, "plugin.viewStatus");
        throw new CommandError("forbidden", "Wrong session", 403);
      },
    ),
    undefined,
  );
  for (const last of ["missing", "renamed", "revoked-view"]) {
    let views = 0;
    const got = await readFileIssue(
      raw,
      "file-view",
      scope,
      () => true,
      async (command) => {
        if (command.name === "plugin.viewStatus") {
          if (++views === 2 && last === "revoked-view")
            throw new CommandError("not_found", "Closed view", 404);
          return activeView;
        }
        if (command.name === "search.threads") return page(exact);
        if (last === "missing")
          throw new CommandError("not_found", "Hidden Issue", 404);
        return last === "renamed"
          ? { ...issue, identifier: "NEXT-003" }
          : issue;
      },
    );
    assert.equal(got, undefined, last);
  }

  let current = true;
  const pending = await readFileIssue(
    raw,
    "file-view",
    scope,
    () => current,
    async (command) => {
      if (command.name === "plugin.viewStatus") return activeView;
      if (command.name === "search.threads") return page(exact);
      await Promise.resolve();
      current = false;
      return issue;
    },
  );
  assert.equal(pending, undefined);
});
