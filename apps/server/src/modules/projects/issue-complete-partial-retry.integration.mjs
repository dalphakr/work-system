import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openDatabase } from "@work-system/db/connection";
import {
  events,
  members,
  user,
  workspaces,
} from "@work-system/db/schema/account";
import {
  channelMembers,
  channels,
  threads,
} from "@work-system/db/schema/conversations";
import {
  githubAccounts,
  githubApps,
  issueCompletionMerges,
  issueCompletionReceipts,
  projectIssues,
  projectMembers,
  projectPulls,
  projects,
  pullActivities,
  repositoryGrants,
} from "@work-system/db/schema/projects";
import { asc, eq, sql } from "drizzle-orm";
import { startGithub } from "../../../../../tests/e2e/project-flow/github.ts";
import {
  baseBranch,
  createRepository,
  excludedPath,
  repositoryName,
  selectedPath,
} from "../../../../../tests/e2e/project-flow/repository.ts";
import { git } from "../../../../local/src/projects.ts";
import { makeRegistry } from "../../commands.ts";
import { afterRollback, commandContext, context } from "../../context.ts";
import { mergeInProgress } from "./merge-policy.ts";
import { syncGithubWebhook } from "./webhook-sync.ts";

async function oauthToken(github, who) {
  const verifier = `partial-retry-${who}-${randomUUID()}`;
  const challenge = createHash("sha256").update(verifier).digest("base64url");
  const code = github.code(who, challenge);
  const response = await fetch(`${github.url}/login/oauth/access_token`, {
    method: "POST",
    headers: {
      accept: "application/json",
      "content-type": "application/json",
    },
    body: JSON.stringify({
      client_id: github.config.clientId,
      client_secret: github.config.clientSecret,
      code,
      code_verifier: verifier,
    }),
  });
  assert.equal(response.status, 200);
  const { access_token } = await response.json();
  assert(access_token);
  return access_token;
}

async function setupTwoPullIssue(t) {
  const dir = await mkdtemp(join(tmpdir(), "ws issue partial retry "));
  const repository = await createRepository(dir);
  const github = await startGithub(repository);
  const { db, close } = await openDatabase(join(dir, "database"));
  t.after(async () => {
    await github.close();
    await close();
    await rm(dir, { recursive: true, force: true });
  });

  const authorToken = await oauthToken(github, "author");
  const reviewerToken = await oauthToken(github, "reviewer");
  const fetchOriginal = globalThis.fetch;
  const mergeAttempts = [];
  let githubRequests = 0;

  t.mock.method(globalThis, "fetch", (input, init) => {
    const url = new URL(input);
    assert.equal(url.hostname, "api.github.com");
    githubRequests++;
    const match =
      init?.method === "PUT"
        ? new RegExp(`^/repos/${repositoryName}/pulls/(\\d+)/merge$`).exec(
            url.pathname,
          )
        : null;
    if (match) mergeAttempts.push(Number(match[1]));
    return fetchOriginal(new URL(url.pathname + url.search, github.url), init);
  });

  const workspaceId = randomUUID();
  const authorId = randomUUID();
  const reviewerId = randomUUID();
  const projectId = randomUUID();
  const channelId = randomUUID();
  const issueId = randomUUID();
  const branch = "flow-001";
  const initialMain = await repository.ref(baseBranch);

  const author = { workspaceId, memberId: authorId, role: "owner" };
  const reviewer = { workspaceId, memberId: reviewerId, role: "member" };

  await db
    .insert(workspaces)
    .values({ id: workspaceId, name: "Partial retry" });
  await db.insert(user).values([
    { id: authorId, name: "Author", email: "author@example.test" },
    { id: reviewerId, name: "Reviewer", email: "reviewer@example.test" },
  ]);
  await db.insert(members).values([
    { id: authorId, workspaceId, role: "owner" },
    { id: reviewerId, workspaceId, role: "member" },
  ]);
  await db.insert(githubApps).values({
    ...github.config,
    workspaceId,
    callback: "https://example.test/github/callback",
  });
  await db.insert(githubAccounts).values([
    {
      workspaceId,
      memberId: authorId,
      githubId: "711",
      login: github.login("author"),
      token: authorToken,
    },
    {
      workspaceId,
      memberId: reviewerId,
      githubId: "712",
      login: github.login("reviewer"),
      token: reviewerToken,
    },
  ]);
  await db.insert(projects).values({
    id: projectId,
    workspaceId,
    name: "Partial retry",
    identifier: "FLOW",
    repository: repositoryName,
    repositoryId: "703",
    visibility: "private",
    defaultBranch: baseBranch,
    filesCommitSha: initialMain,
  });
  await db.insert(projectMembers).values([
    { projectId, userId: authorId, role: "owner" },
    { projectId, userId: reviewerId, role: "member" },
  ]);
  await db.insert(repositoryGrants).values([
    {
      projectId,
      memberId: authorId,
      login: github.login("author"),
      state: "granted",
    },
    {
      projectId,
      memberId: reviewerId,
      login: github.login("reviewer"),
      state: "granted",
    },
  ]);
  await db.insert(channels).values({
    id: channelId,
    workspaceId,
    projectId,
    type: "project",
    creatorId: authorId,
    name: "general",
  });
  await db.insert(channelMembers).values([
    { channelId, userId: authorId },
    { channelId, userId: reviewerId },
  ]);
  await db.insert(threads).values({
    id: issueId,
    channelId,
    authorId,
    rootId: issueId,
    body: "Issue with two linked PRs",
    isPrivate: false,
    path: [],
    publishedAt: new Date().toISOString(),
  });
  await db.insert(projectIssues).values({
    threadId: issueId,
    projectId,
    number: 1,
    title: "Issue with two linked PRs",
    status: "need_review",
    branch,
  });

  // Commit 1 -> PR #1 targeting main, imported onto the Issue, then retargeted to release.
  await git(repository.worktree, "checkout", "-b", branch);
  await writeFile(
    join(repository.worktree, selectedPath),
    "First PR change.\n",
  );
  await git(repository.worktree, "add", "--", selectedPath);
  await git(repository.worktree, "commit", "-m", "First PR change");
  await git(repository.worktree, "push", repository.bare, branch);
  const firstHead = await repository.ref(branch);
  const firstNumber = await github.openPull("author", branch, baseBranch);

  await db.transaction((tx) =>
    syncGithubWebhook(context(tx, author), {
      event: "pull_request",
      projectId,
      pullNumber: firstNumber,
    }),
  );

  // Retarget PR #1 to release so GitHub allows a second open PR from the same branch to main.
  await git(repository.bare, "update-ref", "refs/heads/release", initialMain);
  github.retarget("release", firstNumber);

  // Commit 2 -> PR #2 targeting main, imported onto the same Issue.
  await writeFile(
    join(repository.worktree, excludedPath),
    "Second PR change.\n",
  );
  await git(repository.worktree, "add", "--", excludedPath);
  await git(repository.worktree, "commit", "-m", "Second PR change");
  await git(repository.worktree, "push", repository.bare, branch);
  const secondHead = await repository.ref(branch);
  const secondNumber = await github.openPull("reviewer", branch, baseBranch);

  await db.transaction((tx) =>
    syncGithubWebhook(context(tx, author), {
      event: "pull_request",
      projectId,
      pullNumber: secondNumber,
    }),
  );

  const registry = makeRegistry();
  const run = (actor, name, input) => {
    const rollbacks = [];
    const command = registry.commands.get(name);
    assert(command, `Unknown command ${name}`);
    return db
      .transaction((tx) =>
        command.run(input, commandContext(db, tx, actor, rollbacks)),
      )
      .catch((error) => afterRollback(error, rollbacks, name));
  };

  const completion = await run(reviewer, "projects.issue.completion", {
    threadId: issueId,
  });
  assert.deepEqual(
    completion.pulls.map((pr) => ({
      number: pr.number,
      headSha: pr.headSha,
    })),
    [
      { number: firstNumber, headSha: firstHead },
      { number: secondNumber, headSha: secondHead },
    ],
  );

  const confirmMerges = completion.pulls.map(
    ({ pullId, headSha, expectedDataVersion }) => ({
      pullId,
      headSha,
      expectedDataVersion,
    }),
  );

  return {
    db,
    github,
    workspaceId,
    author,
    reviewer,
    issueId,
    firstPullId: completion.pulls[0].pullId,
    secondPullId: completion.pulls[1].pullId,
    firstNumber,
    secondNumber,
    firstHead,
    secondHead,
    confirmMerges,
    run,
    mergeAttemptsFor: (number) =>
      mergeAttempts.filter((candidate) => candidate === number).length,
    successfulMerges: () =>
      github.changes
        .filter((change) => change.action === "merge")
        .map((change) => change.input.sha),
    githubRequestCount: () => githubRequests,
  };
}

test("03 3.1-j: partial multi-PR failure retries with the same requestId and rejects other requestIds", async (t) => {
  const ctx = await setupTwoPullIssue(t);
  const {
    db,
    github,
    workspaceId,
    author,
    reviewer,
    issueId,
    firstPullId,
    secondPullId,
    firstNumber,
    secondNumber,
    firstHead,
    secondHead,
    confirmMerges,
    run,
  } = ctx;

  const requestId = randomUUID();

  // Fail only the second PR merge; the first PR succeeds on GitHub before rollback.
  github.failNextMerge(secondNumber);
  await assert.rejects(
    run(reviewer, "projects.issue.update", {
      threadId: issueId,
      status: "completed",
      requestId,
      confirmMerges,
    }),
    { code: "github_unreachable", status: 502 },
  );

  // First PR merged on GitHub; second failed; DB transaction rolled back.
  assert.equal(ctx.mergeAttemptsFor(firstNumber), 1);
  assert.equal(ctx.mergeAttemptsFor(secondNumber), 1);
  assert.equal(github.mergeCalls, 2);
  assert.deepEqual(ctx.successfulMerges(), [firstHead]);

  const issueAfterFailure = await run(author, "projects.issue.get", {
    threadId: issueId,
  });
  assert.equal(issueAfterFailure.status, "need_review");
  assert.equal(issueAfterFailure.endedAt, null);

  assert.equal(
    (await run(author, "projects.pull.get", { pullId: firstPullId })).state,
    "open",
  );
  assert.equal(
    (await run(author, "projects.pull.get", { pullId: secondPullId })).state,
    "open",
  );

  const recordedMerges = await db
    .select()
    .from(issueCompletionMerges)
    .where(eq(issueCompletionMerges.issueId, issueId));
  assert.deepEqual(recordedMerges, [
    {
      pullId: firstPullId,
      issueId,
      memberId: reviewer.memberId,
      requestId,
      headSha: firstHead,
    },
  ]);

  const receiptsAfterFailure = await db
    .select()
    .from(issueCompletionReceipts)
    .where(eq(issueCompletionReceipts.requestId, requestId));
  assert.equal(receiptsAfterFailure.length, 0);

  // Merge progress events bracket the failed attempt and release advisory locks.
  const mergeEvents = await db
    .select({ type: events.type, payload: events.payload })
    .from(events)
    .where(eq(events.workspaceId, workspaceId))
    .orderBy(asc(events.sequence));
  assert.deepEqual(
    mergeEvents.filter(
      (event) =>
        event.type === "projects.pull.mergeStarted" ||
        event.type === "projects.pull.mergeFinished",
    ),
    [
      {
        type: "projects.pull.mergeStarted",
        payload: { pullId: firstPullId, issueId },
      },
      {
        type: "projects.pull.mergeStarted",
        payload: { pullId: secondPullId, issueId },
      },
      {
        type: "projects.pull.mergeFinished",
        payload: { pullId: firstPullId, issueId },
      },
      {
        type: "projects.pull.mergeFinished",
        payload: { pullId: secondPullId, issueId },
      },
    ],
  );
  for (const pullId of [firstPullId, secondPullId]) {
    const [lock] = await db.execute(
      sql`select ${mergeInProgress(pullId)} as merging`,
    );
    assert.equal(lock.merging, false);
  }

  // #1358 request_id rules: a different requestId, missing requestId, or another member is rejected.
  await assert.rejects(
    run(reviewer, "projects.issue.update", {
      threadId: issueId,
      status: "completed",
      requestId: randomUUID(),
      confirmMerges,
    }),
    { code: "pull_request_changed", status: 409 },
  );
  await assert.rejects(
    run(reviewer, "projects.issue.update", {
      threadId: issueId,
      status: "completed",
      confirmMerges,
    }),
    { code: "pull_request_changed", status: 409 },
  );
  await assert.rejects(
    run(author, "projects.issue.update", {
      threadId: issueId,
      status: "completed",
      requestId,
      confirmMerges,
    }),
    { code: "pull_request_changed", status: 409 },
  );

  // None of those rejected retries triggered any remote merge call.
  assert.equal(ctx.mergeAttemptsFor(firstNumber), 1);
  assert.equal(ctx.mergeAttemptsFor(secondNumber), 1);
  assert.equal(github.mergeCalls, 2);
  assert.deepEqual(ctx.successfulMerges(), [firstHead]);
  assert.equal(
    (await run(author, "projects.issue.get", { threadId: issueId })).status,
    "need_review",
  );

  // Retrying with the same requestId and member merges only the second PR and completes the Issue.
  const completed = await run(reviewer, "projects.issue.update", {
    threadId: issueId,
    status: "completed",
    requestId,
    confirmMerges,
  });
  assert.equal(completed.status, "completed");
  assert.ok(completed.endedAt);

  // PR #1 was never merged a second time; each PR succeeded on GitHub exactly once.
  assert.equal(ctx.mergeAttemptsFor(firstNumber), 1);
  assert.equal(ctx.mergeAttemptsFor(secondNumber), 2);
  assert.equal(github.mergeCalls, 3);
  assert.deepEqual(ctx.successfulMerges(), [firstHead, secondHead]);

  for (const pullId of [firstPullId, secondPullId]) {
    assert.equal(
      (await run(author, "projects.pull.get", { pullId })).state,
      "merged",
    );
    const mergedActivities = await db
      .select()
      .from(pullActivities)
      .where(eq(pullActivities.pullId, pullId));
    const mergedRow = mergedActivities.find((row) => row.kind === "merged");
    assert.ok(mergedRow, `Expected merged activity for ${pullId}`);
    assert.equal(mergedRow.actorId, reviewer.memberId);
    assert.equal(mergedRow.details?.byIssueStatus, true);
  }

  // Replaying the same completed requestId returns the stored result without calling GitHub.
  const requestsBeforeReplay = ctx.githubRequestCount();
  const replayed = await run(reviewer, "projects.issue.update", {
    threadId: issueId,
    status: "completed",
    requestId,
    confirmMerges,
  });
  assert.deepEqual(replayed, completed);
  assert.equal(ctx.githubRequestCount(), requestsBeforeReplay);
  assert.equal(github.mergeCalls, 3);

  // Reusing the completed requestId with another member or different confirmation fails with 409 conflict.
  await assert.rejects(
    run(author, "projects.issue.update", {
      threadId: issueId,
      status: "completed",
      requestId,
      confirmMerges,
    }),
    { code: "conflict", status: 409 },
  );
  await assert.rejects(
    run(reviewer, "projects.issue.update", {
      threadId: issueId,
      status: "completed",
      requestId,
      confirmMerges: [confirmMerges[1]],
    }),
    { code: "conflict", status: 409 },
  );
  assert.equal(ctx.githubRequestCount(), requestsBeforeReplay);
  assert.deepEqual(github.failures, []);
});

test("03 3.1-j: retry after sync marked the first PR merged still merges only the remaining PR", async (t) => {
  const ctx = await setupTwoPullIssue(t);
  const {
    github,
    author,
    reviewer,
    issueId,
    firstPullId,
    secondPullId,
    firstNumber,
    secondNumber,
    firstHead,
    secondHead,
    confirmMerges,
    run,
  } = ctx;

  const requestId = randomUUID();

  github.failNextMerge(secondNumber);
  await assert.rejects(
    run(reviewer, "projects.issue.update", {
      threadId: issueId,
      status: "completed",
      requestId,
      confirmMerges,
    }),
    { code: "github_unreachable", status: 502 },
  );
  assert.equal(ctx.mergeAttemptsFor(firstNumber), 1);
  assert.equal(ctx.mergeAttemptsFor(secondNumber), 1);

  // A background refresh records PR #1 as merged before the retry arrives.
  await run(author, "projects.pull.refresh", { pullId: firstPullId });
  assert.equal(
    (await run(author, "projects.pull.get", { pullId: firstPullId })).state,
    "merged",
  );
  assert.equal(
    (await run(author, "projects.pull.get", { pullId: secondPullId })).state,
    "open",
  );

  // Different requestId or another member is still rejected without touching PR #2.
  await assert.rejects(
    run(reviewer, "projects.issue.update", {
      threadId: issueId,
      status: "completed",
      requestId: randomUUID(),
      confirmMerges,
    }),
    { code: "pull_request_changed", status: 409 },
  );
  await assert.rejects(
    run(author, "projects.issue.update", {
      threadId: issueId,
      status: "completed",
      requestId,
      confirmMerges,
    }),
    { code: "pull_request_changed", status: 409 },
  );
  assert.equal(github.mergeCalls, 2);

  // Same requestId and member accepts the already-synced first PR and merges only the second PR.
  const completed = await run(reviewer, "projects.issue.update", {
    threadId: issueId,
    status: "completed",
    requestId,
    confirmMerges,
  });
  assert.equal(completed.status, "completed");
  assert.equal(ctx.mergeAttemptsFor(firstNumber), 1);
  assert.equal(ctx.mergeAttemptsFor(secondNumber), 2);
  assert.equal(github.mergeCalls, 3);
  assert.deepEqual(ctx.successfulMerges(), [firstHead, secondHead]);
  assert.equal(
    (await run(author, "projects.pull.get", { pullId: firstPullId })).state,
    "merged",
  );
  assert.equal(
    (await run(author, "projects.pull.get", { pullId: secondPullId })).state,
    "merged",
  );
  assert.deepEqual(github.failures, []);
});

test("03 ST-07 / #1358: external merge of the first PR is rejected without merging the second PR", async (t) => {
  const ctx = await setupTwoPullIssue(t);
  const {
    github,
    author,
    reviewer,
    issueId,
    firstNumber,
    secondNumber,
    secondPullId,
    confirmMerges,
    run,
  } = ctx;

  // PR #1 was merged externally on GitHub, not by this completion request.
  await github.mergeExternally(firstNumber);

  await assert.rejects(
    run(reviewer, "projects.issue.update", {
      threadId: issueId,
      status: "completed",
      requestId: randomUUID(),
      confirmMerges,
    }),
    { code: "pull_request_changed", status: 409 },
  );

  // Neither PR was merged by the server and the Issue stays open.
  assert.equal(ctx.mergeAttemptsFor(firstNumber), 0);
  assert.equal(ctx.mergeAttemptsFor(secondNumber), 0);
  assert.equal(github.mergeCalls, 0);
  assert.deepEqual(ctx.successfulMerges(), []);
  assert.equal(
    (await run(author, "projects.issue.get", { threadId: issueId })).status,
    "need_review",
  );
  assert.equal(
    (await run(author, "projects.pull.get", { pullId: secondPullId })).state,
    "open",
  );
  assert.deepEqual(github.failures, []);
});
