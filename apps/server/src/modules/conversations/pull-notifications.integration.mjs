import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openDatabase } from "@work-system/db/connection";
import { members, user, workspaces } from "@work-system/db/schema/account";
import {
  channelMembers,
  channels,
  notifications,
  threadFollows,
  threads,
} from "@work-system/db/schema/conversations";
import { dataOnlyPulls } from "@work-system/db/schema/data-pulls";
import {
  githubAccounts,
  githubApps,
  projectIssues,
  projectMembers,
  projectPulls,
  projects,
  repositoryGrants,
} from "@work-system/db/schema/projects";
import { and, eq } from "drizzle-orm";
import { startGithub } from "../../../../../tests/e2e/project-flow/github.ts";
import {
  createRepository,
  repositoryName,
} from "../../../../../tests/e2e/project-flow/repository.ts";
import { git } from "../../../../local/src/projects.ts";
import { makeRegistry } from "../../commands.js";
import { context } from "../../context.ts";
import { syncProjects } from "../projects/sync.ts";
import { syncGithubWebhook } from "../projects/webhook-sync.ts";
import { notifyPullActivities } from "./pull-notifications.ts";

async function setupFixture(t) {
  const dir = await mkdtemp(join(tmpdir(), "ws pull notifications "));
  const repository = await createRepository(dir);
  const github = await startGithub(repository);
  const { db, close } = await openDatabase(join(dir, "database"));
  t.after(async () => {
    await github.close();
    await close();
    await rm(dir, { recursive: true, force: true });
  });
  const fetchOriginal = globalThis.fetch;
  t.mock.method(globalThis, "fetch", (input, init) => {
    const url = new URL(input);
    return fetchOriginal(new URL(url.pathname + url.search, github.url), init);
  });

  const tokenFor = async (who) => {
    const verifier = "v".repeat(43);
    const challenge = createHash("sha256").update(verifier).digest("base64url");
    const code = github.code(who, challenge);
    const response = await fetch(
      "https://github.com/login/oauth/access_token",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          client_id: github.config.clientId,
          client_secret: github.config.clientSecret,
          code,
          code_verifier: verifier,
        }),
      },
    );
    const body = await response.json();
    assert.equal(typeof body.access_token, "string");
    return body.access_token;
  };

  const workspaceId = randomUUID();
  const projectId = randomUUID();
  const channelId = randomUUID();
  await db.insert(workspaces).values({ id: workspaceId, name: "Notices" });
  const people = {};
  for (const name of [
    "author",
    "reviewer",
    "watcher",
    "assignee",
    "bystander",
  ]) {
    const id = randomUUID();
    people[name] = id;
    await db.insert(user).values({ id, name, email: `${name}@example.test` });
    await db.insert(members).values({ id, workspaceId, role: "member" });
  }
  const actor = (memberId) => ({ workspaceId, memberId, role: "member" });
  await db.insert(githubApps).values({
    ...github.config,
    workspaceId,
    callback: "https://example.test/github/callback",
  });
  for (const [memberId, who, githubId] of [
    [people.author, "author", "711"],
    [people.reviewer, "reviewer", "712"],
    [people.watcher, "third", "713"],
  ]) {
    await db.insert(githubAccounts).values({
      workspaceId,
      memberId,
      githubId,
      login: github.login(who),
      token: await tokenFor(who),
    });
  }
  const original = await repository.ref("main");
  await db.insert(projects).values({
    id: projectId,
    workspaceId,
    name: "Notices",
    identifier: "FLOW",
    repository: repositoryName,
    repositoryId: "703",
    visibility: "private",
    defaultBranch: "main",
    filesCommitSha: original,
  });
  await db.insert(projectMembers).values(
    Object.values(people).map((userId) => ({
      projectId,
      userId,
      role: userId === people.author ? "owner" : "member",
    })),
  );
  await db.insert(repositoryGrants).values(
    Object.values(people).map((memberId) => ({
      projectId,
      memberId,
      login: memberId,
      state: "granted",
    })),
  );
  await db.insert(channels).values({
    id: channelId,
    workspaceId,
    projectId,
    type: "project",
    creatorId: people.author,
    name: "general",
  });
  await db
    .insert(channelMembers)
    .values(Object.values(people).map((userId) => ({ channelId, userId })));

  const registry = makeRegistry();
  const run = (memberId, name, input) =>
    db.transaction((tx) =>
      registry.commands.get(name).run(input, context(tx, actor(memberId))),
    );
  const notes = async (memberId, filter = "all") =>
    (await run(memberId, "notification.list", { filter })).map((n) => ({
      id: n.id,
      type: n.type,
      read: n.read,
      actor: n.actor.name,
      githubLogin: n.actor.github?.login ?? null,
      event: n.event,
    }));
  const count = async () => (await db.select().from(notifications)).length;
  const createIssue = async (
    number,
    branch,
    {
      assigneeId = people.assignee,
      followers = [people.reviewer, people.watcher],
      withCommit = false,
    } = {},
  ) => {
    const issueId = randomUUID();
    if (withCommit) {
      await git(repository.worktree, "checkout", "-B", branch, original);
      await writeFile(
        join(repository.worktree, "release notes.md"),
        `Change for ${branch}\n`,
      );
      await git(repository.worktree, "add", "--", "release notes.md");
      await git(repository.worktree, "commit", "-m", `Update for ${branch}`);
      await git(repository.worktree, "push", repository.bare, branch);
      await git(repository.worktree, "checkout", "main");
    } else {
      await git(repository.bare, "branch", branch, original);
    }
    await db.insert(threads).values({
      id: issueId,
      channelId,
      authorId: people.author,
      rootId: issueId,
      body: `Issue ${number}`,
      isPrivate: false,
      path: [],
      publishedAt: new Date().toISOString(),
    });
    await db.insert(projectIssues).values({
      threadId: issueId,
      projectId,
      number,
      title: `Issue ${number}`,
      branch,
      status: "todo",
      assigneeId,
    });
    if (followers.length) {
      await db.insert(threadFollows).values(
        followers.map((userId) => ({
          threadId: issueId,
          userId,
          following: true,
        })),
      );
    }
    return issueId;
  };
  const deliver = (pullNumber, event = "pull_request") =>
    db.transaction((tx) =>
      syncGithubWebhook(context(tx, actor(people.author)), {
        event,
        pullNumber,
        projectId,
      }),
    );

  return {
    db,
    repository,
    github,
    workspaceId,
    projectId,
    channelId,
    people,
    actor,
    run,
    notes,
    count,
    createIssue,
    deliver,
  };
}

// 05 NT-02, NT-03, NT-04, NT-06, NT-10, UR-03: Work System PR lifecycle,
// reviewers, public & private reviews, ST-07 completion, and failed merge.
test("Work System PR lifecycle, reviews, reviewers and Issue status notify once", async (t) => {
  const f = await setupFixture(t);
  const { author, reviewer, watcher, assignee, bystander } = f.people;
  const issueId = await f.createIssue(1, "flow-001-lifecycle", {
    withCommit: true,
  });

  // 1. Direct Issue status change tells assignee and followers, not actor or bystander.
  await f.run(reviewer, "projects.issue.update", {
    threadId: issueId,
    status: "in_progress",
  });
  for (const recipient of [assignee, watcher]) {
    const list = await f.notes(recipient);
    assert.equal(list.length, 1);
    assert.deepEqual(list[0].event, {
      type: "issue_status_changed",
      issueId: "FLOW-001",
      status: "In progress",
    });
    assert.equal(list[0].actor, "reviewer");
  }
  assert.deepEqual(await f.notes(reviewer), []);
  assert.deepEqual(await f.notes(bystander), []);

  // 2. Simultaneous assignee + status update keeps higher-priority issue_assigned for new assignee.
  await f.run(author, "projects.issue.update", {
    threadId: issueId,
    assigneeId: watcher,
    status: "todo",
  });
  assert.equal((await f.notes(watcher))[0].type, "issue_assigned");
  assert.deepEqual((await f.notes(reviewer))[0].event, {
    type: "issue_status_changed",
    issueId: "FLOW-001",
    status: "To-do",
  });
  // Restore assignee and have them unfollow the Issue so we verify non-following
  // assignee receives issue_status_changed while followers receive PR notices.
  await f.run(author, "projects.issue.update", {
    threadId: issueId,
    assigneeId: assignee,
  });
  await f.run(assignee, "thread.unfollow", { threadId: issueId });

  // 3. Draft PR creation via Work System: followers get reply/thread_activity once (not
  //    duplicated with draft_opened or issue_status_changed), non-following assignee gets
  //    issue_status_changed (In progress), and idempotent retry notifies nobody.
  const pullId = randomUUID();
  const created = await f.run(author, "projects.pull.create", {
    id: pullId,
    issueId,
    body: "Initial draft PR",
    draft: true,
    sendToChannel: false,
  });
  const afterCreateCount = await f.count();
  await f.run(author, "projects.pull.create", {
    id: pullId,
    issueId,
    body: "Initial draft PR",
    draft: true,
    sendToChannel: false,
  });
  assert.equal(await f.count(), afterCreateCount);
  const reviewerAfterCreate = await f.notes(reviewer);
  assert.equal(reviewerAfterCreate.length, 2); // To-do + PR post
  assert.equal(reviewerAfterCreate[0].type, "thread_activity");
  assert.deepEqual(reviewerAfterCreate[0].event, {
    type: "thread_activity",
    pullRequestFor: "FLOW-001",
  });
  const assigneeAfterCreate = await f.notes(assignee);
  assert.deepEqual(assigneeAfterCreate[0].event, {
    type: "issue_status_changed",
    issueId: "FLOW-001",
    status: "In progress",
  });
  assert.deepEqual(await f.notes(author), []);
  assert.deepEqual(await f.notes(bystander), []);

  // 4. Draft -> Ready for review: followers get pr_activity once, assignee gets Need review.
  await f.run(author, "projects.pull.change", { pullId, action: "ready" });
  assert.deepEqual((await f.notes(watcher))[0].event, {
    type: "pr_activity",
    activity: "ready_for_review",
  });
  assert.deepEqual((await f.notes(assignee))[0].event, {
    type: "issue_status_changed",
    issueId: "FLOW-001",
    status: "Need review",
  });

  // 5. UR-03: reading the PR marks observed pr_activity read, while a subsequent
  //    activity remains unread even if an older detailNoticeKeys receipt is sent.
  const initialDetail = await f.run(watcher, "thread.get", {
    threadId: pullId,
  });
  assert.ok(initialDetail.detailNoticeKeys.length >= 1);
  await f.run(watcher, "thread.markRead", {
    threadId: pullId,
    lastVisibleReplyId: null,
    detailNoticeKeys: initialDetail.detailNoticeKeys,
  });
  assert.equal((await f.notes(watcher))[0].read, true);

  // 6. Request reviewer (who also follows the PR): requested reviewer gets review_requested
  //    once (over pr_activity), other follower gets pr_activity with member display name.
  await f.run(author, "projects.pull.requestReview", {
    pullId,
    memberId: reviewer,
    remove: false,
  });
  const reviewerReq = await f.notes(reviewer);
  assert.equal(reviewerReq[0].type, "review_requested");
  assert.equal(reviewerReq[0].actor, "author");
  const watcherReq = await f.notes(watcher);
  assert.deepEqual(watcherReq[0].event, {
    type: "pr_activity",
    activity: "review_requested",
    reviewer: "reviewer",
  });
  // Stale receipt cannot mark the new pr_activity read (UR-03).
  await f.run(watcher, "thread.markRead", {
    threadId: pullId,
    lastVisibleReplyId: null,
    detailNoticeKeys: initialDetail.detailNoticeKeys,
  });
  assert.equal((await f.notes(watcher))[0].read, false);

  // 7. Remove review request -> pr_activity for PR followers, actor excluded.
  await f.run(author, "projects.pull.requestReview", {
    pullId,
    memberId: reviewer,
    remove: true,
  });
  assert.deepEqual((await f.notes(watcher))[0].event, {
    type: "pr_activity",
    activity: "review_request_removed",
    reviewer: "reviewer",
  });
  assert.deepEqual((await f.notes(reviewer))[0].event, {
    type: "pr_activity",
    activity: "review_request_removed",
    reviewer: "reviewer",
  });
  assert.deepEqual(await f.notes(author), []);

  // 8. Re-request reviewer -> review_requested again.
  await f.run(author, "projects.pull.requestReview", {
    pullId,
    memberId: reviewer,
    remove: false,
  });
  assert.equal((await f.notes(reviewer))[0].type, "review_requested");

  // 9. Public review (request_changes) -> PR author gets pr_reviewed once over reply.
  await f.run(reviewer, "projects.review.submit", {
    id: randomUUID(),
    pullId,
    headSha: created.headSha,
    verdict: "request_changes",
    body: "Please tighten validation",
    comments: [],
  });
  const authorReviews = await f.notes(author);
  assert.equal(authorReviews.length, 1);
  assert.deepEqual(authorReviews[0].event, {
    type: "pr_reviewed",
    result: "changes_requested",
  });
  assert.equal(authorReviews[0].actor, "reviewer");
  assert.equal((await f.notes(watcher))[0].type, "thread_activity");

  // 10. Review mentioning PR author -> mention wins over pr_reviewed (NT-03).
  await f.run(reviewer, "projects.review.submit", {
    id: randomUUID(),
    pullId,
    headSha: created.headSha,
    verdict: "comment",
    body: `Ping [@author](member://${author})`,
    comments: [],
  });
  const authorAfterMention = await f.notes(author);
  assert.equal(authorAfterMention.length, 2);
  assert.equal(authorAfterMention[0].type, "mention");

  // 11. Private review save & publish (NT-06, NT-03): no notice while private,
  //     then pr_reviewed (approved) wins over reply on publish.
  const privateReviewId = randomUUID();
  const countBeforePrivate = await f.count();
  await f.run(reviewer, "projects.review.savePrivate", {
    id: privateReviewId,
    pullId,
    expectedVersion: 0,
    headSha: created.headSha,
    verdict: "approve",
    body: "Looks good now",
    comments: [],
  });
  assert.equal(await f.count(), countBeforePrivate);
  await f.run(reviewer, "projects.review.publishPrivate", {
    id: privateReviewId,
    pullId,
    expectedVersion: 1,
    scope: "thread_only",
    includeWorkLogs: false,
  });
  const authorAfterPrivatePublish = await f.notes(author);
  assert.equal(authorAfterPrivatePublish.length, 3);
  assert.deepEqual(authorAfterPrivatePublish[0].event, {
    type: "pr_reviewed",
    result: "approved",
  });
  assert.equal(authorAfterPrivatePublish[0].actor, "reviewer");

  // 12. Close and reopen PR via Work System.
  await f.run(author, "projects.pull.change", { pullId, action: "close" });
  assert.deepEqual((await f.notes(watcher))[0].event, {
    type: "pr_activity",
    activity: "closed",
  });
  assert.deepEqual((await f.notes(assignee))[0].event, {
    type: "issue_status_changed",
    issueId: "FLOW-001",
    status: "In progress",
  });
  await f.run(author, "projects.pull.change", { pullId, action: "reopen" });
  assert.deepEqual((await f.notes(watcher))[0].event, {
    type: "pr_activity",
    activity: "reopened",
  });
  assert.deepEqual((await f.notes(assignee))[0].event, {
    type: "issue_status_changed",
    issueId: "FLOW-001",
    status: "Need review",
  });

  // 13. Failed merge via Issue completion creates zero notifications (NT-10, ST-09).
  const countBeforeFailedMerge = await f.count();
  f.github.failNextMerge(created.number);
  await assert.rejects(() =>
    f.run(author, "projects.issue.update", {
      threadId: issueId,
      status: "completed",
      requestId: randomUUID(),
      confirmMerges: [{ pullId, headSha: created.headSha, method: "squash" }],
    }),
  );
  assert.equal(await f.count(), countBeforeFailedMerge);

  // 14. Successful Issue completion merge (ST-07): PR followers get one pr_activity
  //     (merged) without duplicate issue_status_changed, non-follower assignee gets Completed.
  const watcherBeforeMerge = (await f.notes(watcher)).length;
  await f.run(author, "projects.issue.update", {
    threadId: issueId,
    status: "completed",
    requestId: randomUUID(),
    confirmMerges: [{ pullId, headSha: created.headSha, method: "squash" }],
  });
  const watcherAfterMerge = await f.notes(watcher);
  assert.equal(watcherAfterMerge.length, watcherBeforeMerge + 1);
  assert.deepEqual(watcherAfterMerge[0].event, {
    type: "pr_activity",
    activity: "merged",
  });
  assert.deepEqual((await f.notes(assignee))[0].event, {
    type: "issue_status_changed",
    issueId: "FLOW-001",
    status: "Completed",
  });
  assert.deepEqual(await f.notes(bystander), []);
});

// 05 NT-02, NT-03, NT-04, NT-05, NT-06, NT-10: GitHub webhooks, duplicate delivery,
// unlinked & linked GitHub actor attribution, mixed PR files_merged -> merged,
// private PR publication, and access revocation.
test("GitHub sync, mixed PR files_merged, private PR publish, and access revocation", async (t) => {
  const f = await setupFixture(t);
  const { author, reviewer, watcher, assignee, bystander } = f.people;

  // 1. Unlinked GitHub actor opens PR on GitHub -> both PR post notice and
  //    issue_status_changed show the GitHub login; duplicate webhook + poll notify nobody.
  const issue1 = await f.createIssue(1, "flow-001-gh-external");
  await f.github.openOnGithub(91, "flow-001-gh-external", { actor: "outside" });
  await f.deliver(91);
  const afterOpen = await f.count();
  await f.deliver(91);
  await syncProjects(f.db, context, false, () => false, false);
  assert.equal(await f.count(), afterOpen);

  const reviewerOpened = await f.notes(reviewer);
  assert.equal(reviewerOpened.length, 1);
  assert.equal(reviewerOpened[0].type, "thread_activity");
  assert.equal(reviewerOpened[0].actor, "external-bot");
  assert.equal(reviewerOpened[0].githubLogin, "external-bot");
  const assigneeOpened = await f.notes(assignee);
  assert.equal(assigneeOpened.length, 1);
  assert.deepEqual(assigneeOpened[0].event, {
    type: "issue_status_changed",
    issueId: "FLOW-001",
    status: "Need review",
  });
  assert.equal(assigneeOpened[0].actor, "external-bot");
  assert.equal(assigneeOpened[0].githubLogin, "external-bot");
  assert.deepEqual(await f.notes(bystander), []);

  // 2. Mixed PR (dataVersion = 1) merged on GitHub enters files_merged:
  //    PR followers get pr_activity(files_merged) with external-bot actor,
  //    Issue is NOT Completed, and duplicate webhook + poll create no duplicates.
  const [mixedPull] = await f.db
    .select()
    .from(projectPulls)
    .where(eq(projectPulls.issueId, issue1));
  await f.db
    .update(projectPulls)
    .set({ dataVersion: 1 })
    .where(eq(projectPulls.threadId, mixedPull.threadId));
  await f.db.insert(dataOnlyPulls).values({
    threadId: mixedPull.threadId,
    issueId: issue1,
    title: mixedPull.title,
    state: "open",
    version: 1,
    changes: [],
    requestHash: "mixed-test-hash",
  });
  await f.github.openOnGithub(91, "flow-001-gh-external", {
    actor: "outside",
    state: "merged",
  });
  await f.deliver(91);
  const afterFilesMerged = await f.count();
  await f.deliver(91);
  await syncProjects(f.db, context, false, () => false, false);
  assert.equal(await f.count(), afterFilesMerged);

  const [pullState] = await f.db
    .select({ state: projectPulls.state })
    .from(projectPulls)
    .where(eq(projectPulls.threadId, mixedPull.threadId));
  assert.equal(pullState.state, "files_merged");
  const [issueState] = await f.db
    .select({ status: projectIssues.status })
    .from(projectIssues)
    .where(eq(projectIssues.threadId, issue1));
  assert.equal(issueState.status, "need_review");
  assert.deepEqual((await f.notes(reviewer))[0].event, {
    type: "pr_activity",
    activity: "files_merged",
  });
  assert.equal((await f.notes(reviewer))[0].actor, "external-bot");
  assert.equal((await f.notes(assignee)).length, 1); // No Completed status yet!

  // Once data changes are applied, PR transitions files_merged -> merged and Issue -> Completed.
  await f.db
    .update(dataOnlyPulls)
    .set({ state: "merged" })
    .where(eq(dataOnlyPulls.threadId, mixedPull.threadId));
  await f.deliver(91);
  const afterFullMerge = await f.count();
  await f.deliver(91);
  assert.equal(await f.count(), afterFullMerge);
  assert.deepEqual((await f.notes(reviewer))[0].event, {
    type: "pr_activity",
    activity: "merged",
  });
  assert.equal((await f.notes(reviewer)).length, 3); // thread_activity + files_merged + merged
  assert.deepEqual((await f.notes(assignee))[0].event, {
    type: "issue_status_changed",
    issueId: "FLOW-001",
    status: "Completed",
  });

  // 3. GitHub timeline actor resolution (linked member excluded, unlinked shown)
  //    and external GitHub review (pr_reviewed with GitHub actor, deduped on replay).
  const issue2 = await f.createIssue(2, "flow-002-timeline");
  const pull2Id = randomUUID();
  await f.run(author, "projects.pull.create", {
    id: pull2Id,
    issueId: issue2,
    body: "PR #1 for timeline checks",
    draft: false,
    sendToChannel: false,
  });
  // Request watcher on GitHub as linked member `reviewer` (id 712):
  // `reviewer` must NOT be notified (NT-04), `watcher` gets review_requested with actor "reviewer".
  const requestAt = new Date(Date.now() + 1000).toISOString();
  f.github.externalRequests.users.push({
    id: 713,
    login: f.github.login("third"),
    avatar_url: "https://avatars.example.test/713",
  });
  f.github.externalRequests.changedAt = requestAt;
  f.github.externalRequests.history.push({
    event: "review_requested",
    created_at: requestAt,
    actor: { id: 712, login: f.github.login("reviewer") },
    requested_reviewer: { login: f.github.login("third") },
  });
  const reviewerCountBefore = (await f.notes(reviewer)).length;
  await f.deliver(1);
  assert.equal((await f.notes(reviewer)).length, reviewerCountBefore);
  const watcherAfterGhReq = await f.notes(watcher);
  assert.equal(watcherAfterGhReq[0].type, "review_requested");
  assert.equal(watcherAfterGhReq[0].actor, "reviewer");

  // External GitHub review by unlinked user -> PR author gets pr_reviewed once.
  f.github.externalReview(99901, "external-bot", "APPROVED", 1);
  await f.deliver(1, "pull_request_review");
  const afterExtReview = await f.count();
  await f.deliver(1, "pull_request_review");
  assert.equal(await f.count(), afterExtReview);
  const authorNotes = await f.notes(author);
  assert.deepEqual(authorNotes[0].event, {
    type: "pr_reviewed",
    result: "approved",
  });
  assert.equal(authorNotes[0].actor, "external-bot");
  assert.equal(authorNotes[0].githubLogin, "external-bot");

  // Multi-commit push = 1 notice; force push = 1 notice.
  const outside = { id: "99901", login: "external-bot", avatarUrl: null };
  await f.db.transaction((tx) =>
    notifyPullActivities(context(tx, f.actor(author)), pull2Id, [
      {
        id: randomUUID(),
        kind: "commit",
        actorId: null,
        details: { commitMessage: "One", githubActor: outside },
      },
      {
        id: randomUUID(),
        kind: "commit",
        actorId: null,
        details: { commitMessage: "Two", githubActor: outside },
      },
    ]),
  );
  assert.deepEqual((await f.notes(reviewer))[0].event, {
    type: "pr_activity",
    activity: "pushed",
    commits: 2,
  });
  await f.db.transaction((tx) =>
    notifyPullActivities(context(tx, f.actor(author)), pull2Id, [
      {
        id: randomUUID(),
        kind: "force_push",
        actorId: null,
        details: { githubActor: outside },
      },
    ]),
  );
  assert.deepEqual((await f.notes(reviewer))[0].event, {
    type: "pr_activity",
    activity: "force_pushed",
  });

  // 4. Private PR publication under a public Issue (NT-06, NT-03):
  //    zero notices while private; exactly ONE notice (thread_activity) to Issue
  //    follower and ONE issue_status_changed to non-following assignee on publish.
  const issue3 = await f.createIssue(3, "flow-003-private-pr");
  const privatePrId = randomUUID();
  const countBeforePrivatePr = await f.count();
  await f.run(author, "projects.pull.createPrivate", {
    id: privatePrId,
    issueId: issue3,
    branch: "flow-003-private-pr",
    body: "Private PR draft",
    draft: false,
    paths: [],
  });
  assert.equal(await f.count(), countBeforePrivatePr);
  const reviewerBeforePub = (await f.notes(reviewer)).length;
  const assigneeBeforePub = (await f.notes(assignee)).length;
  await f.run(author, "thread.publish", {
    threadId: privatePrId,
    scope: "thread_only",
    expectedHeadSha: await f.repository.ref("flow-003-private-pr"),
    draft: false,
    includeWorkLogs: false,
  });
  const reviewerAfterPub = await f.notes(reviewer);
  assert.equal(reviewerAfterPub.length, reviewerBeforePub + 1);
  assert.equal(reviewerAfterPub[0].type, "thread_activity");
  assert.deepEqual(reviewerAfterPub[0].event, {
    type: "thread_activity",
    pullRequestFor: "FLOW-003",
  });
  const assigneeAfterPub = await f.notes(assignee);
  assert.equal(assigneeAfterPub.length, assigneeBeforePub + 1);
  assert.deepEqual(assigneeAfterPub[0].event, {
    type: "issue_status_changed",
    issueId: "FLOW-003",
    status: "Need review",
  });

  // 5. Access revocation and member deactivation (NT-05):
  //    removed member loses visibility of prior notifications and receives no new ones;
  //    deactivated member receives no new ones.
  const priorNoticeId = (await f.notes(watcher))[0].id;
  await f.db
    .delete(projectMembers)
    .where(
      and(
        eq(projectMembers.projectId, f.projectId),
        eq(projectMembers.userId, watcher),
      ),
    );
  await f.db
    .update(members)
    .set({ active: false })
    .where(eq(members.id, assignee));

  assert.deepEqual(await f.notes(watcher), []);
  assert.equal(
    (await f.run(watcher, "unread.getSummary", {})).notifications,
    0,
  );
  await assert.rejects(() =>
    f.run(watcher, "notification.get", { id: priorNoticeId }),
  );

  const watcherDbBefore = (
    await f.db
      .select()
      .from(notifications)
      .where(eq(notifications.userId, watcher))
  ).length;
  const assigneeDbBefore = (
    await f.db
      .select()
      .from(notifications)
      .where(eq(notifications.userId, assignee))
  ).length;
  await f.run(author, "projects.issue.update", {
    threadId: issue3,
    status: "in_progress",
  });
  assert.equal(
    (
      await f.db
        .select()
        .from(notifications)
        .where(eq(notifications.userId, watcher))
    ).length,
    watcherDbBefore,
  );
  assert.equal(
    (
      await f.db
        .select()
        .from(notifications)
        .where(eq(notifications.userId, assignee))
    ).length,
    assigneeDbBefore,
  );
  // Active follower with access still receives the status update.
  assert.deepEqual((await f.notes(reviewer))[0].event, {
    type: "issue_status_changed",
    issueId: "FLOW-003",
    status: "In progress",
  });
});
