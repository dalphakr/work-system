import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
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
import { channels, threads } from "@work-system/db/schema/conversations";
import {
  projectIssues,
  projectMembers,
  projectPulls,
  projects,
  repositoryGrants,
} from "@work-system/db/schema/projects";
import { asc, eq, sql } from "drizzle-orm";
import { afterRollback, commandContext, context } from "../../context.ts";
import { Registry } from "../../registry.ts";
import { register } from "./index.ts";
import { lockMerge, mergeInProgress } from "./merge-policy.ts";

test("a failed merge announces its start and, after the rollback, its end", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "ws merge events "));
  const { db, close } = await openDatabase(join(dir, "database"));
  t.after(async () => {
    await close();
    await rm(dir, { recursive: true, force: true });
  });
  const workspaceId = randomUUID(),
    owner = randomUUID(),
    projectId = randomUUID(),
    channelId = randomUUID(),
    issueId = randomUUID(),
    pullId = randomUUID(),
    headSha = "a".repeat(40);
  const actor = { workspaceId, memberId: owner, role: "member" };
  await db.insert(workspaces).values({ id: workspaceId, name: "Merge events" });
  await db
    .insert(user)
    .values({ id: owner, name: "Owner", email: "owner@example.test" });
  await db.insert(members).values({ id: owner, workspaceId, role: "member" });
  await db.insert(projects).values({
    id: projectId,
    workspaceId,
    name: "Merge events",
    identifier: "FLOW",
    repository: "owner/repository",
    repositoryId: "703",
    visibility: "private",
    defaultBranch: "main",
  });
  await db
    .insert(projectMembers)
    .values({ projectId, userId: owner, role: "owner" });
  await db
    .insert(repositoryGrants)
    .values({ projectId, memberId: owner, login: "owner", state: "granted" });
  await db.insert(channels).values({
    id: channelId,
    workspaceId,
    projectId,
    type: "project",
    creatorId: owner,
    name: "general",
  });
  const publishedAt = new Date().toISOString();
  await db.insert(threads).values([
    {
      id: issueId,
      channelId,
      authorId: owner,
      rootId: issueId,
      body: "Issue",
      isPrivate: false,
      path: [],
      publishedAt,
    },
    {
      id: pullId,
      channelId,
      authorId: owner,
      parentId: issueId,
      rootId: issueId,
      body: "Pull request",
      isPrivate: false,
      path: [issueId],
      publishedAt,
    },
  ]);
  await db.insert(projectIssues).values({
    threadId: issueId,
    projectId,
    number: 1,
    title: "Issue",
    branch: "flow-001",
  });
  await db.insert(projectPulls).values({
    threadId: pullId,
    issueId,
    projectId,
    number: 7,
    authorId: owner,
    nodeId: "PR_7",
    title: "Pull request",
    url: "https://github.com/owner/repository/pull/7",
    state: "open",
    headSha,
    headBranch: "flow-001",
    baseBranch: "main",
    mergeability: "clean",
    additions: 1,
    deletions: 0,
    changedFiles: 1,
  });
  const registry = new Registry();
  register(registry);
  const mergeEvents = () =>
    db
      .select({ type: events.type, payload: events.payload })
      .from(events)
      .where(eq(events.workspaceId, workspaceId))
      .orderBy(asc(events.sequence));

  const merge = () => {
    const rollbacks = [];
    return db
      .transaction((tx) =>
        registry.commands
          .get("projects.pull.merge")
          .run({ pullId, headSha }, commandContext(db, tx, actor, rollbacks)),
      )
      .catch((error) => afterRollback(error, rollbacks, "projects.pull.merge"));
  };

  // A second request while another device merges announces nothing.
  await db.transaction(async (tx) => {
    await lockMerge(context(tx, actor), pullId);
    await assert.rejects(merge(), { code: "merge_in_progress" });
  });
  assert.deepEqual(await mergeEvents(), []);

  // The owner has no GitHub account, so the merge fails while it holds the lock.
  await assert.rejects(merge(), { code: "github_account_missing" });
  assert.deepEqual(await mergeEvents(), [
    { type: "projects.pull.mergeStarted", payload: { pullId, issueId } },
    { type: "projects.pull.mergeFinished", payload: { pullId, issueId } },
  ]);
  const [lock] = await db.execute(
    sql`select ${mergeInProgress(pullId)} as merging`,
  );
  assert.equal(lock.merging, false);
});
