import assert from "node:assert/strict";
import test from "node:test";
import type { IssueStatus } from "@work-system/protocol/projects";
import {
  type IssueEdit,
  type Links,
  recoverIssueEdit,
  refusalNotice,
  syncStoredStatus,
} from "../src/composer-issue-impact.ts";
import { issueChanges, issueValues } from "../src/issue-changes.ts";
import { canSaveIssue } from "../src/post-issue-links.ts";

const original = {
  threadId: "issue",
  title: "Adjust columns",
  status: "in_progress",
  priority: "low",
  assigneeId: "author",
  dueDate: "2027-01-04",
} as const;

const file = { threadId: "review", number: 15, state: "open" } as const;
const data = { threadId: "data", state: "open", dataVersion: 1 } as const;

test("a late file, data or mixed pull explains only its own guarded effect", () => {
  const cases: [IssueStatus, Links, string, string, string][] = [
    [
      "need_review",
      { pulls: [{ ...file, state: "draft" }] },
      "move DSH\u2011001 to Need review",
      "Moving it to Need review now also marks draft pull request #15 as ready for review",
      "review",
    ],
    [
      "closed",
      { pulls: [], dataPull: data },
      "close DSH\u2011001",
      "Closing it now also closes its pull request",
      "data",
    ],
    [
      "completed",
      { pulls: [{ ...file, dataVersion: 1 }] },
      "complete DSH\u2011001",
      "Completing it now also merges pull request #15 and applies its data changes",
      "review",
    ],
    [
      "completed",
      { pulls: [], dataPull: data },
      "complete DSH\u2011001",
      "Completing it now also applies the data changes in its pull request",
      "data",
    ],
    [
      "completed",
      { pulls: [{ ...file, state: "files_merged" }] },
      "complete DSH\u2011001",
      "Completing it now also applies the data changes in pull request #15",
      "review",
    ],
  ];
  for (const [status, links, action, consequence, threadId] of cases) {
    assert.deepEqual(
      refusalNotice(
        "linked_pull_change",
        status,
        "DSH-001",
        "In progress",
        true,
        links,
      ),
      {
        title: `Couldn't ${action}`,
        message: `This issue's pull requests changed after you opened it. ${consequence}, which the mobile app can't do. DSH\u2011001 is still In progress, so finish this in Work System on a computer.`,
        dismiss: "OK",
        threadId,
      },
    );
  }
});

test("an unsupported guard, missing read or ambiguous link never opens an inferred pull", () => {
  const older = refusalNotice(
    "issue_guard_unsupported",
    "completed",
    "DSH-001",
    "In progress",
    true,
    { pulls: [file] },
  );
  assert.equal(
    older.message,
    "This workspace's server needs an update before the mobile app can change this status. DSH\u2011001 is still In progress, so finish this in Work System on a computer.",
  );
  assert.equal(older.threadId, undefined);
  assert.equal(older.dismiss, "OK");
  for (const links of [
    undefined,
    { pulls: [] },
    { pulls: [file], dataPull: data },
  ]) {
    const notice = refusalNotice(
      "linked_pull_change",
      "closed",
      "DSH-001",
      undefined,
      false,
      links,
    );
    assert.equal(notice.threadId, undefined);
    assert.doesNotMatch(notice.message, /still|#|Try again|merges|closes/);
    assert.match(notice.message, /on a computer/);
  }
});

test("after a refusal only the explicit metadata correction can be saved", () => {
  const changes = {
    title: "Keep my title",
    dueDate: null,
    assigneeId: "peer",
    priority: "high",
  } as const;
  const edit: IssueEdit = {
    original,
    draft: { ...issueValues(original), ...changes, status: "completed" },
  };
  const restored = recoverIssueEdit(edit, "todo");
  assert.equal(restored.refused, "completed");
  assert.equal(restored.draft.status, "todo");
  assert.equal(edit.draft.status, "completed");
  const patch = issueChanges(restored.original, restored.draft);
  assert.deepEqual(patch, { threadId: original.threadId, ...changes });
  assert.equal(canSaveIssue({ status: true, edit: false }, patch), false);
  assert.equal(canSaveIssue({ status: true, edit: true }, patch), true);
  const changed = refusalNotice(
    "linked_pull_change",
    "completed",
    "DSH-001",
    "To-do",
    false,
    { pulls: [file] },
  );
  assert.match(changed.message, /is To-do, so finish/);
  assert.doesNotMatch(changed.message, /still/);
});

test("a teammate's live status remains untouched during recovery and subsequent edits", () => {
  const edit: IssueEdit = {
    original,
    draft: { ...issueValues(original), status: "closed" },
  };
  const pending = syncStoredStatus(edit, "need_review");
  assert.equal(pending.draft.status, "closed");
  const recovered = recoverIssueEdit(pending, "need_review");
  assert.equal(issueChanges(recovered.original, recovered.draft), null);
  const live = syncStoredStatus(recovered, "todo");
  assert.equal(live.draft.status, "todo");
  assert.deepEqual(
    issueChanges(live.original, { ...live.draft, title: "My edit" }),
    {
      threadId: "issue",
      title: "My edit",
    },
  );
});
