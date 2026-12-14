import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openDatabase } from "@work-system/db/connection";
import { members, user, workspaces } from "@work-system/db/schema/account";
import { channels, threads } from "@work-system/db/schema/conversations";
import {
  githubApps,
  githubDiscussionPosts,
  projectIssues,
  projectMembers,
  projectPulls,
  projects,
} from "@work-system/db/schema/projects";
import { eq, sql } from "drizzle-orm";
import { startGithub } from "../../../../../tests/e2e/project-flow/github.ts";
import {
  createRepository,
  repositoryName,
} from "../../../../../tests/e2e/project-flow/repository.ts";
import { git } from "../../../../local/src/projects.ts";
import { context } from "../../context.ts";
import { refreshDiscussions } from "./github-discussions.ts";
import { syncGithubWebhook } from "./webhook-sync.ts";

const delay = (ms) => new Promise((done) => setTimeout(done, ms));

// Waits until another session of this database is blocked on a row lock.
async function blockedOnLock(db) {
  for (const started = Date.now(); Date.now() - started < 10_000; ) {
    const waiting = await db.execute(
      sql`select pid from pg_stat_activity
        where datname = current_database() and wait_event_type = 'Lock'`,
    );
    if (waiting.length) return;
    await delay(20);
  }
  throw new Error("The command never waited on the held row.");
}

/**
 * Runs a concurrent transaction that takes `hold` first and emits once the
 * command waits on that row, as a member command locks a row and then emits.
 * The GitHub sync deadlocks (40P01) if it emitted before it waited.
 */
async function crossing(db, workspaceId, hold, command) {
  let ready;
  const held = new Promise((done) => {
    ready = done;
  });
  const other = db.transaction(async (tx) => {
    await hold(tx);
    ready();
    await blockedOnLock(db);
    await context(tx, {
      memberId: randomUUID(),
      workspaceId,
      role: "member",
    }).emit("thread.updated", {}, { type: "workspace", id: workspaceId });
  });
  await held;
  const results = await Promise.allSettled([other, command()]);
  for (const result of results)
    assert.equal(
      result.status,
      "fulfilled",
      String(result.reason?.cause?.code ?? result.reason?.code),
    );
}

// An open GitHub PR #1 on a public Issue with no Work System counterpart yet.
async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), "ws discussion lock "));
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
    assert.equal(url.hostname, "api.github.com");
    return fetchOriginal(new URL(url.pathname + url.search, github.url), init);
  });
  const workspaceId = randomUUID(),
    owner = randomUUID(),
    projectId = randomUUID(),
    channelId = randomUUID(),
    issueId = randomUUID();
  const actor = { workspaceId, memberId: owner, role: "member" };
  const branch = "flow-001-lock";
  await git(repository.bare, "branch", branch, await repository.ref("main"));
  await db.insert(workspaces).values({ id: workspaceId, name: "Lock order" });
  await db
    .insert(user)
    .values({ id: owner, name: "Owner", email: "owner@example.test" });
  await db.insert(members).values({ id: owner, workspaceId, role: "member" });
  await db.insert(githubApps).values({
    ...github.config,
    workspaceId,
    callback: "https://example.test/github/callback",
  });
  await db.insert(projects).values({
    id: projectId,
    workspaceId,
    name: "Lock order",
    identifier: "FLOW",
    repository: repositoryName,
    repositoryId: "703",
    visibility: "private",
    defaultBranch: "main",
  });
  await db
    .insert(projectMembers)
    .values({ projectId, userId: owner, role: "owner" });
  await db.insert(channels).values({
    id: channelId,
    workspaceId,
    projectId,
    type: "project",
    creatorId: owner,
    name: "general",
  });
  await db.insert(threads).values({
    id: issueId,
    channelId,
    authorId: owner,
    rootId: issueId,
    body: "Original issue",
    isPrivate: false,
    path: [],
    publishedAt: new Date().toISOString(),
  });
  await db.insert(projectIssues).values({
    threadId: issueId,
    projectId,
    number: 1,
    title: "Original issue",
    branch,
  });
  await github.openOnGithub(1, branch, { state: "open", actor: "outside" });
  const deliver = (event) =>
    db.transaction((tx) =>
      syncGithubWebhook(context(tx, actor), { ...event, projectId }),
    );
  const comment = (id, body) => {
    const at = new Date(Date.now() + id).toISOString();
    return {
      id,
      user: { id: 9001, login: "outside" },
      body,
      created_at: at,
      updated_at: at,
    };
  };
  // GitHub comments already imported as replies on the PR thread.
  const importReplies = async (count) => {
    await deliver({ event: "pull_request", pullNumber: 1 });
    for (let index = 0; index < count; index++)
      github.discussions.issueComments.push(
        comment(1001 + index, `Reply ${index}`),
      );
    await deliver({ event: "issue_comment", pullNumber: 1 });
    const bound = await db
      .select({ threadId: githubDiscussionPosts.threadId })
      .from(githubDiscussionPosts)
      .orderBy(githubDiscussionPosts.githubId);
    assert.equal(bound.length, count);
    const [pull] = await db
      .select({ id: projectPulls.threadId })
      .from(projectPulls);
    return { pullId: pull.id, replies: bound.map((row) => row.threadId) };
  };
  const editOnGithub = (index, body) => {
    const row = github.discussions.issueComments[index];
    row.body = body;
    row.updated_at = new Date(Date.now() + 60_000).toISOString();
  };
  // A comment GitHub listed ahead of the imported ones since the last sync.
  const postFirstOnGithub = (body) =>
    github.discussions.issueComments.unshift(comment(1000, body));
  const lockThread = (id) => (tx) =>
    tx
      .select({ id: threads.id })
      .from(threads)
      .where(eq(threads.id, id))
      .for("update");
  const bodies = async (ids) => {
    const rows = await db
      .select({ id: threads.id, body: threads.body })
      .from(threads);
    return ids.map((id) => rows.find((row) => row.id === id)?.body);
  };
  return {
    db,
    workspaceId,
    actor,
    issueId,
    deliver,
    importReplies,
    editOnGithub,
    postFirstOnGithub,
    lockThread,
    bodies,
  };
}

// A member replying to or editing the second reply locks it and then emits
// while the poller applies both GitHub edits.
test("refreshing GitHub comments while a member holds a later reply does not deadlock", async (t) => {
  const f = await fixture(t);
  const { pullId, replies } = await f.importReplies(2);
  f.editOnGithub(0, "Reply 0 edited");
  f.editOnGithub(1, "Reply 1 edited");
  await crossing(f.db, f.workspaceId, f.lockThread(replies[1]), () =>
    f.db.transaction((tx) => refreshDiscussions(context(tx, f.actor), pullId)),
  );
  assert.deepEqual(await f.bodies(replies), [
    "Reply 0 edited",
    "Reply 1 edited",
  ]);
});

// Creating the new reply records its channel event, which takes the workspace
// row at once (recordChannelEvent), before the edit reaches the held reply.
test("a new GitHub comment and an edit to a held reply in one refresh do not deadlock", async (t) => {
  const f = await fixture(t);
  const { pullId, replies } = await f.importReplies(1);
  f.editOnGithub(0, "Reply 0 edited");
  f.postFirstOnGithub("New reply");
  await crossing(f.db, f.workspaceId, f.lockThread(replies[0]), () =>
    f.db.transaction((tx) => refreshDiscussions(context(tx, f.actor), pullId)),
  );
  assert.deepEqual(await f.bodies(replies), ["Reply 0 edited"]);
  const bound = await f.db.select().from(githubDiscussionPosts);
  assert.equal(bound.length, 2);
});

// The delivery refreshes the stale PR snapshot (projects.pull.updated) before
// it reads the comments.
test("a comment delivery after a PR change does not deadlock with a member holding the reply", async (t) => {
  const f = await fixture(t);
  const { pullId, replies } = await f.importReplies(1);
  await f.db
    .update(projectPulls)
    .set({ mergeability: "blocked" })
    .where(eq(projectPulls.threadId, pullId));
  f.editOnGithub(0, "Reply 0 edited");
  await crossing(f.db, f.workspaceId, f.lockThread(replies[0]), () =>
    f.deliver({ event: "issue_comment", pullNumber: 1 }),
  );
  assert.deepEqual(await f.bodies(replies), ["Reply 0 edited"]);
  const [pull] = await f.db
    .select({ mergeability: projectPulls.mergeability })
    .from(projectPulls);
  assert.notEqual(pull.mergeability, "blocked");
});

// projects.pull.change and other PR writes lock the Issue row and then emit.
// Importing a new PR emits its thread before it references that Issue row.
test("importing a GitHub PR while a member writes to its Issue does not deadlock", async (t) => {
  const f = await fixture(t);
  await crossing(
    f.db,
    f.workspaceId,
    (tx) =>
      tx
        .select({ id: projectIssues.threadId })
        .from(projectIssues)
        .where(eq(projectIssues.threadId, f.issueId))
        .for("update"),
    () => f.deliver({ event: "pull_request", pullNumber: 1 }),
  );
  assert.equal((await f.db.select().from(projectPulls)).length, 1);
});
