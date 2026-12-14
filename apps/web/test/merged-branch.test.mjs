import assert from "node:assert/strict";
import test from "node:test";
import {
  cleanupMergedBranch,
  observeMerge,
} from "../src/features/projects/merged-branch.ts";

test("03 SY-02 / MG-08: rollback, revoked access, stale events and replays never authorize extra Git work", async (t) => {
  const saved = globalThis.window;
  t.after(() => {
    if (saved === undefined) delete globalThis.window;
    else globalThis.window = saved;
  });
  globalThis.window = {
    workSystemLocal: {
      discovery: async () => ({
        baseUrl: "http://127.0.0.1:12345",
        token: "fixture",
      }),
    },
  };
  const identity = { workspaceId: "workspace", memberId: "alice" };
  const project = {
    id: "project",
    role: "member",
    access: "granted",
    archived: false,
    repository: "example/notes",
    defaultBranch: "main",
    name: "Notes",
    identifier: "APP",
    visibility: "private",
    members: [],
  };
  const issue = {
    projectId: project.id,
    threadId: "issue",
    identifier: "APP-103",
    branch: "app-103",
    title: "Report",
    status: "need_review",
    priority: "none",
    assigneeId: null,
    dueDate: null,
  };
  const pull = {
    threadId: "pull",
    projectId: project.id,
    issueId: issue.threadId,
    title: "Notes",
    number: 123,
    authorId: null,
    url: "https://example.invalid/pulls/123",
    state: "open",
    headSha: "a".repeat(40),
    headBranch: issue.branch,
    baseBranch: "main",
    mergeability: "unknown",
    reviewers: [],
    requestedMemberIds: [],
    additions: 1,
    deletions: 0,
    changedFiles: 1,
    lastSyncedAt: "now",
    updatedAt: "now",
  };
  const changed = {
    type: "projects.pull.updated",
    payload: { threadId: "pull", issueId: "issue", headSha: "b".repeat(40) },
  };
  const finished = {
    type: "projects.pull.mergeFinished",
    payload: { pullId: "pull", issueId: "issue" },
  };
  const client = { invalidateQueries: async () => {} };
  const calls = [];
  let denied = false;
  const lifetime = new AbortController();
  t.mock.method(globalThis, "fetch", async (url, options) => {
    const name = String(url).split("/").at(-1);
    if (name === "local.cleanupMerged") {
      calls.push(JSON.parse(options.body));
      return Response.json({ outcome: "deferred" });
    }
    if (denied)
      return Response.json(
        { error: { code: "forbidden", message: "Access denied" } },
        { status: 403 },
      );
    const result = {
      "projects.pull.get": pull,
      "projects.issue.get": issue,
      "projects.get": project,
    }[name];
    assert.ok(result, name);
    return Response.json(result);
  });
  const receive = (event) =>
    observeMerge(client, undefined, identity, event, lifetime.signal);
  await receive(changed);
  await receive(finished);
  pull.state = "files_merged";
  denied = true;
  await assert.rejects(receive(changed), (e) => e.code === "forbidden");
  denied = false;
  project.access = "revoke";
  await receive(changed);
  project.access = "granted";
  await receive({
    ...finished,
    payload: { ...finished.payload, issueId: "other" },
  });
  issue.branch = "app-104";
  await receive(changed);
  issue.branch = pull.headBranch;
  assert.deepEqual(calls, []);
  await Promise.all([receive(changed), receive(finished), receive(changed)]);
  pull.state = "merged";
  await receive(changed);
  await cleanupMergedBranch(client, undefined, identity, issue, {
    pullId: pull.threadId,
    branch: pull.headBranch,
    headSha: pull.headSha,
  });
  assert.deepEqual(calls, [
    {
      projectId: "project",
      branch: "app-103",
      issueKey: "APP-103",
      headSha: "a".repeat(40),
      expectedMemberId: "alice",
      expectedWorkspaceId: "workspace",
    },
  ]);
  pull.headSha = "c".repeat(40);
  const late = receive(changed);
  lifetime.abort();
  await assert.rejects(late, { name: "AbortError" });
  assert.equal(calls.length, 1);
});
