import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { threads } from "@work-system/db/schema/conversations";
import {
  githubAccounts,
  projectIssues,
  projectMembers,
  projectPulls,
  repositoryGrants,
} from "@work-system/db/schema/projects";
import { and, eq } from "drizzle-orm";

export async function exerciseUnavailableCommands({
  db,
  projectId,
  owner,
  member,
  ownerId,
  readerId,
  repoWrites,
  installation,
  remotes,
  deliver,
}) {
  const [pull] = await db
    .select()
    .from(projectPulls)
    .where(
      and(eq(projectPulls.projectId, projectId), eq(projectPulls.number, 11)),
    );
  const ref = { pullId: pull.threadId };
  const issue = { threadId: pull.issueId };
  const { thread } = await owner("thread.get", issue);
  for (const screen of [owner, member])
    await screen("channel.join", { channelId: thread.channelId });
  // Each caller also has a valid public issue with a branch and no existing PR.
  const readyIssue = randomUUID();
  await db.insert(threads).values({
    id: readyIssue,
    rootId: readyIssue,
    authorId: ownerId,
    channelId: thread.channelId,
    path: [],
    body: "Independent open issue",
    isPrivate: false,
    publishedAt: new Date().toISOString(),
  });
  await db.insert(projectIssues).values({
    threadId: readyIssue,
    projectId,
    number: 2,
    title: "Independent open issue",
    branch: "issue-two",
  });
  const grants = () =>
    db
      .select()
      .from(repositoryGrants)
      .where(eq(repositoryGrants.projectId, projectId))
      .orderBy(repositoryGrants.memberId);
  const initialGrants = await grants();
  const initialWrites = repoWrites.length;
  const { repository } = await owner("projects.get", { projectId });
  const message = `GitHub can't access ${repository}`;
  const posted = await member("thread.create", {
    channelId: thread.channelId,
    body: "Project conversation still available",
  });
  assert.equal(
    (await owner("thread.get", { threadId: posted.id })).thread.body,
    posted.body,
  );
  await owner("projects.issue.update", {
    threadId: readyIssue,
    priority: "high",
  });
  assert.equal(
    (await member("projects.issue.get", { threadId: readyIssue })).priority,
    "high",
  );
  const actual = [];
  const expected = [];
  for (const [screen, reviewer] of [
    [owner, readerId],
    [member, ownerId],
  ]) {
    assert.equal(
      (await screen("projects.github.checkRepository", { projectId }))
        .accessible,
      false,
    );
    assert.equal(
      (await screen("projects.issue.get", issue)).threadId,
      issue.threadId,
    );
    assert.equal(
      (await screen("channel.get", { channelId: thread.channelId })).projectId,
      projectId,
    );
    assert.equal((await screen("projects.pull.get", ref)).threadId, ref.pullId);
    const commands = [
      ["projects.issue.ensureBranch", issue],
      [
        "projects.pull.create",
        { id: randomUUID(), issueId: readyIssue, body: "Open PR" },
      ],
      ["projects.pull.refresh", ref],
      ["projects.pull.files", ref],
      ["projects.pull.change", { ...ref, action: "close" }],
      ["projects.pull.requestReview", { ...ref, memberId: reviewer }],
      ["projects.pull.mergeOptions", ref],
      [
        "projects.pull.merge",
        { ...ref, headSha: pull.headSha, method: "squash" },
      ],
    ];
    for (const [name, input] of commands) {
      const response = await screen.response(name, input);
      actual.push([
        name,
        response.status,
        response.value.error?.code,
        response.value.error?.message,
      ]);
      expected.push([name, 409, "github_repo_not_accessible", message]);
    }
  }
  assert.deepEqual(
    { replies: actual, writes: repoWrites.slice(initialWrites) },
    { replies: expected, writes: [] },
  );
  assert.deepEqual(await grants(), initialGrants);
  assert.equal((await owner("projects.issue.get", issue)).branch, null);
  assert.equal((await owner("projects.pull.get", ref)).state, "open");

  const [membership] = await db
    .delete(projectMembers)
    .where(
      and(
        eq(projectMembers.projectId, projectId),
        eq(projectMembers.userId, readerId),
      ),
    )
    .returning();
  try {
    for (const [name, input] of [
      ["projects.pull.refresh", ref],
      ["projects.issue.ensureBranch", issue],
    ]) {
      const denied = await member(name, input, 404);
      assert.equal(denied.error.code, "not_found");
      assert.ok(!denied.error.message.includes(repository));
    }
  } finally {
    await db.insert(projectMembers).values(membership);
  }
  installation.status = 200;
  await deliver(204, {
    event: "installation",
    payload: { action: "unsuspend", installation: { id: 702, app_id: 701 } },
  });
  remotes.set(`/repos/${repository}/git/ref/heads/issue-two`, {
    object: { sha: pull.headSha },
  });
  for (const screen of [owner, member]) {
    assert.equal(
      (await screen("projects.github.checkRepository", { projectId }))
        .accessible,
      true,
    );
    assert.equal(
      (await screen("projects.issue.ensureBranch", { threadId: readyIssue }))
        .branch,
      "issue-two",
    );
  }
  installation.status = 503;
  assert.equal(
    (await member("projects.issue.ensureBranch", { threadId: readyIssue }, 502))
      .error.code,
    "github_unreachable",
  );
  installation.status = 200;
  await db
    .update(githubAccounts)
    .set({ expiresAt: new Date(0) })
    .where(eq(githubAccounts.memberId, readerId));
  const expired = await member(
    "projects.pull.change",
    { ...ref, action: "close" },
    403,
  );
  assert.equal(expired.error.code, "github_account_expired");
  assert.equal(
    (await owner("projects.github.checkRepository", { projectId })).accessible,
    true,
  );
}
