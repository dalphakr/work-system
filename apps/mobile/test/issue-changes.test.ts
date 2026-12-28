import assert from "node:assert/strict";
import test from "node:test";
import type { Workspace } from "../src/api.ts";
import {
  issueChanges,
  issueValues,
  saveIssueChanges,
} from "../src/issue-changes.ts";

const issue = {
  threadId: "topic",
  title: "Q2 targets",
  status: "need_review",
  priority: "high",
  assigneeId: "owner",
  dueDate: "2026-06-04",
} as const;

test("a rename never resubmits a review status, even if a draft pull arrived while typing", () => {
  assert.deepEqual(issueChanges(issue, { ...issue, title: "  Q3 targets  " }), {
    threadId: "topic",
    title: "Q3 targets",
  });
  assert.equal(issueChanges(issue, { ...issue, title: " Q2 targets " }), null);
  const draft = issueValues(issue);
  draft.assigneeId = null;
  draft.dueDate = null;
  assert.deepEqual(issueChanges(issue, draft), {
    threadId: "topic",
    assigneeId: null,
    dueDate: null,
  });
  draft.dueDate = issue.dueDate;
  draft.assigneeId = issue.assigneeId;
  assert.equal(issueChanges(issue, draft), null);
});

test("losing a transition race leaves edits intact until an explicit correction", async () => {
  const calls: unknown[] = [];
  const reason = Object.assign(new Error("A pull request would change."), {
    status: 409,
    code: "linked_pull_change",
  });
  const api = {
    call: async (command: { name: string }, request: unknown) => {
      assert.equal(command.name, "projects.issue.update");
      calls.push(request);
      if (calls.length === 1) throw reason;
      return { ...issue, priority: "low" };
    },
  } as Pick<Workspace, "call">;
  const draft = issueValues(issue);
  assert.equal(await saveIssueChanges(api, issue, draft), null);
  draft.status = "completed";
  draft.priority = "low";
  await assert.rejects(
    saveIssueChanges(api, issue, draft),
    (e) => e === reason,
  );
  assert.deepEqual(calls, [
    { threadId: "topic", priority: "low", status: "completed" },
  ]);
  assert.equal(draft.status, "completed");
  assert.equal(draft.priority, "low");
  draft.status = issue.status;
  const result = await saveIssueChanges(api, issue, draft);
  assert.equal(result?.priority, "low");
  assert.deepEqual(calls[1], { threadId: "topic", priority: "low" });
  assert.equal(calls.length, 2);
});
