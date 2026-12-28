import assert from "node:assert/strict";
import test from "node:test";
import {
  canSaveIssue,
  currentDiscussion,
  issueAccess,
  issueDue,
  publicDiscussions,
} from "../src/post-issue-links.ts";

const file = {
  threadId: "file",
  issueId: "issue",
  projectId: "project",
  number: 18,
  url: "https://github.com/team/repo/pull/18",
};
const summary = {
  threadId: file.threadId,
  issueId: file.issueId,
  headSha: "head",
  isPrivate: false,
  baseBranch: "main",
  state: "checks-running",
} as const;
const data = {
  ...summary,
  threadId: "orders",
  headSha: null,
  state: "ready-for-review",
  dataVersion: 1,
} as const;

test("a new data discussion supersedes a closed file pull without inheriting its number or link", () => {
  const rows = publicDiscussions("issue", "project", {
    pulls: [file],
    replySummaries: [
      { ...summary, state: "closed" },
      data,
      { ...summary, threadId: "private", isPrivate: true },
    ],
  });
  const active = currentDiscussion(rows);
  assert.equal(active?.threadId, "orders");
  assert.equal(active?.name, "Pull request");
  assert.equal(active?.label, "Waiting for review");
  assert.equal(active?.filesUrl, undefined);
  assert.equal(active?.number, undefined);
  assert.equal(rows.length, 2);
});

test("a mixed reply keeps its own discussion and points only to the matching files page", () => {
  const rows = publicDiscussions("issue", "project", {
    pulls: [{ ...file, threadId: "unrelated", number: 21 }, file],
    replySummaries: [{ ...summary, state: "data-not-applied", dataVersion: 2 }],
  });
  assert.equal(rows.length, 1);
  assert.equal(rows[0]?.threadId, file.threadId);
  assert.equal(rows[0]?.filesUrl, `${file.url}/files`);
  assert.equal(rows[0]?.label, "Data not applied");
  assert.equal(rows[0]?.mixed, true);
});

test("private, foreign and unconfirmed threads never contribute a label or link", () => {
  for (const replySummaries of [
    undefined,
    [{ ...summary, isPrivate: true }],
    [{ ...summary, issueId: "other" }],
  ]) {
    assert.deepEqual(
      publicDiscussions("issue", "project", { pulls: [file], replySummaries }),
      [],
    );
  }
  assert.deepEqual(
    publicDiscussions("issue", "other", {
      pulls: [file],
      replySummaries: [summary],
    }),
    [],
  );
  const rows = publicDiscussions("issue", "project", {
    pulls: [file],
    replySummaries: [summary, data],
  });
  assert.equal(currentDiscussion(rows), undefined);
  assert.equal(rows[0]?.label, "Checks are running");
});

test("a malformed GitHub address does not displace a public Work System discussion", () => {
  for (const url of [
    "",
    "https://example.test/team/repo/pull/18",
    "https://github.com/team/repo/pull/19",
    "https://name@github.com/team/repo/pull/18",
  ]) {
    const row = currentDiscussion(
      publicDiscussions("issue", "project", {
        pulls: [{ ...file, url }],
        replySummaries: [summary],
      }),
    );
    assert.equal(row?.filesUrl, undefined);
    assert.equal(row?.threadId, file.threadId);
  }
});

test("due dates use local calendar boundaries and stop warning when work ends", () => {
  const today = new Date(2026, 11, 30, 23, 59);
  const issue = { status: "in_progress", dueDate: "2027-01-01" } as const;
  assert.deepEqual(issueDue(issue, today), {
    tone: "soon",
    label: "Jan 1",
    spoken: "Due soon: Jan 1",
  });
  assert.equal(
    issueDue({ ...issue, dueDate: "2027-01-02" }, today)?.tone,
    undefined,
  );
  const past = { ...issue, dueDate: "2026-12-29" };
  assert.equal(issueDue(past, today)?.tone, "overdue");
  for (const status of ["closed", "completed"] as const)
    assert.equal(issueDue({ ...past, status }, today)?.tone, undefined);
  assert.equal(issueDue({ ...issue, dueDate: null }), undefined);
});

test("channel posting and identity never grant project edits or removal", () => {
  const issue = { projectId: "p", canRemove: true };
  const member = {
    id: "p",
    name: "Team",
    role: "member",
    archived: false,
    access: "granted",
  } as const;
  assert.equal(issueAccess(issue, undefined).edit, false);
  assert.equal(
    issueAccess(issue, [{ ...member, role: null }]).nonMemberProject,
    "Team",
  );
  assert.equal(
    issueAccess(issue, [{ ...member, archived: true }]).status,
    false,
  );
  assert.equal(
    issueAccess({ ...issue, isPrivate: true }, [member]).edit,
    false,
  );
  assert.equal(
    issueAccess({ ...issue, canRemove: false }, [member]).remove,
    false,
  );
  assert.equal(issueAccess(issue, [{ ...member, role: "admin" }]).remove, true);
  const pending = [{ ...member, access: "pending" }] as const;
  assert.equal(issueAccess(issue, pending).status, false);
  const standalone = issueAccess(
    { ...issue, hasStandaloneDataPull: true },
    pending,
  );
  assert.equal(standalone.status, true);
  assert.equal(standalone.edit, false);
  assert.equal(standalone.remove, false);
});

test("losing repository access never silently discards part of an issue patch", () => {
  const full = { edit: true, status: true };
  const limited = { edit: false, status: true };
  const none = { edit: false, status: false };
  assert.equal(canSaveIssue(limited, { status: "need_review" }), true);
  assert.equal(canSaveIssue(none, { status: "need_review" }), false);
  assert.equal(canSaveIssue(full, null), false);
  for (const fields of [
    { priority: "low" as const },
    { assigneeId: null },
    { dueDate: null },
    { title: "Plans" },
  ]) {
    const patch = { status: "closed" as const, ...fields };
    assert.equal(canSaveIssue(limited, fields), false);
    assert.equal(canSaveIssue(limited, patch), false);
    assert.equal(canSaveIssue(full, patch), true);
  }
});
