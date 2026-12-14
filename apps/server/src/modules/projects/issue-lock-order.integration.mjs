import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openDatabase } from "@work-system/db/connection";
import { members, user, workspaces } from "@work-system/db/schema/account";
import {
  channelMembers,
  channels,
  threads,
} from "@work-system/db/schema/conversations";
import {
  githubAccounts,
  githubApps,
  issueGenerationJobs,
  projectIssues,
  projectMembers,
  projectPulls,
  projects,
  repositoryGrants,
} from "@work-system/db/schema/projects";
import { eq, sql } from "drizzle-orm";
import { startGithub } from "../../../../../tests/e2e/project-flow/github.ts";
import {
  createRepository,
  repositoryName,
  selectedPath,
} from "../../../../../tests/e2e/project-flow/repository.ts";
import { git } from "../../../../local/src/projects.ts";
import { makeRegistry } from "../../commands.ts";
import { context } from "../../context.ts";
import { lockFilePaths } from "../file-comments/rename.ts";
import { startIssueGeneration } from "./issue-generation-jobs.ts";
import { refreshPull } from "./pulls.ts";
import { syncGithubWebhook } from "./webhook-sync.ts";

const delay = (ms) => new Promise((done) => setTimeout(done, ms));

// Waits until another session of this database is waiting on a lock in pg_locks.
async function waitForLockWait(db, blocker = null) {
  for (const started = Date.now(); Date.now() - started < 10_000; ) {
    const waiting = await db.execute(sql`
      select l.pid
      from pg_locks l
      join pg_stat_activity a on a.pid = l.pid
      where a.datname = current_database()
        and not l.granted
        and (${blocker}::int is null or ${blocker}::int = any(pg_blocking_pids(l.pid)))
    `);
    if (waiting.length) return;
    await delay(20);
  }
  throw new Error("The concurrent command never waited on a lock.");
}

function failureCode(result) {
  return String(
    result.reason?.cause?.code ??
      result.reason?.code ??
      result.reason?.message ??
      result.reason,
  );
}

async function authorToken(github) {
  const verifier = "lock-order-pkce-verifier";
  const challenge = createHash("sha256").update(verifier).digest("base64url");
  const code = github.code("author", challenge);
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

async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), "ws issue lock order "));
  const repository = await createRepository(dir);
  const github = await startGithub(repository);
  const { db, close } = await openDatabase(join(dir, "database"));
  t.after(async () => {
    await github.close();
    await close();
    await rm(dir, { recursive: true, force: true });
  });
  const token = await authorToken(github);
  let onFetch;
  const fetchOriginal = globalThis.fetch;
  t.mock.method(globalThis, "fetch", async (input, init) => {
    const url = new URL(input);
    assert.equal(url.hostname, "api.github.com");
    if (onFetch) await onFetch(url, init);
    return fetchOriginal(new URL(url.pathname + url.search, github.url), init);
  });
  const workspaceId = randomUUID(),
    owner = randomUUID(),
    projectId = randomUUID(),
    channelId = randomUUID(),
    issueId = randomUUID();
  const actor = { workspaceId, memberId: owner, role: "owner" };
  const branch = "flow-001-lock";
  await git(repository.bare, "branch", branch, await repository.ref("main"));
  await db.insert(workspaces).values({ id: workspaceId, name: "Issue locks" });
  await db
    .insert(user)
    .values({ id: owner, name: "Owner", email: "owner@example.test" });
  await db.insert(members).values({ id: owner, workspaceId, role: "owner" });
  await db.insert(githubApps).values({
    ...github.config,
    workspaceId,
    callback: "https://example.test/github/callback",
  });
  await db.insert(githubAccounts).values({
    workspaceId,
    memberId: owner,
    githubId: "711",
    login: github.login("author"),
    token,
  });
  await db.insert(projects).values({
    id: projectId,
    workspaceId,
    name: "Issue locks",
    identifier: "FLOW",
    repository: repositoryName,
    repositoryId: "703",
    visibility: "private",
    defaultBranch: "main",
  });
  await db
    .insert(projectMembers)
    .values({ projectId, userId: owner, role: "owner" });
  await db.insert(repositoryGrants).values({
    projectId,
    memberId: owner,
    login: github.login("author"),
    state: "granted",
  });
  await db.insert(channels).values({
    id: channelId,
    workspaceId,
    projectId,
    type: "project",
    creatorId: owner,
    name: "general",
  });
  await db.insert(channelMembers).values({ channelId, userId: owner });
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
    titlePending: true,
  });
  const registry = makeRegistry();
  const run = (name, input) =>
    db.transaction((tx) =>
      registry.commands.get(name).run(input, context(tx, actor)),
    );
  const deliver = (event) =>
    db.transaction((tx) =>
      syncGithubWebhook(context(tx, actor), { ...event, projectId }),
    );
  return {
    db,
    github,
    repository,
    actor,
    projectId,
    channelId,
    issueId,
    branch,
    registry,
    run,
    deliver,
    setFetchHook(hook) {
      onFetch = hook;
    },
  };
}

// issue-generation-jobs.ts finish() and issues.ts issueContext() lock the
// Issue's thread row first and project_issues second. importGithubPull must
// take those two rows in the same order (threads -> project_issues) so an
// incoming PR webhook cannot deadlock (40P01) with Issue writes or generation.
test("importing a GitHub PR while an Issue write holds its thread does not deadlock", async (t) => {
  const f = await fixture(t);
  await f.github.openOnGithub(1, f.branch, { state: "open", actor: "outside" });
  let ready;
  const held = new Promise((done) => {
    ready = done;
  });
  const issueWriter = f.db.transaction(async (tx) => {
    await tx
      .select({ id: threads.id })
      .from(threads)
      .where(eq(threads.id, f.issueId))
      .for("update");
    ready();
    await waitForLockWait(f.db);
    await tx
      .select({ id: projectIssues.threadId })
      .from(projectIssues)
      .where(eq(projectIssues.threadId, f.issueId))
      .for("update");
  });
  await held;
  const results = await Promise.allSettled([
    issueWriter,
    f.deliver({ event: "pull_request", pullNumber: 1 }),
  ]);
  for (const result of results)
    assert.equal(result.status, "fulfilled", failureCode(result));
  assert.equal((await f.db.select().from(projectPulls)).length, 1);
});

// pullAccess() and lockPullRows() lock project_issues before project_pulls.
// projects.issue.update used to lock only threads in issueContext(), then lock
// project_pulls in applyIssueChange(), and only afterwards update
// project_issues, deadlocking (40P01) with refreshPull and PR write commands.
test("updating an Issue with a draft PR while refreshing the PR does not deadlock", async (t) => {
  const f = await fixture(t);
  const pull = await f.run("projects.pull.create", {
    id: randomUUID(),
    issueId: f.issueId,
    body: "Draft PR",
    draft: true,
    sendToChannel: false,
  });
  assert.equal(pull.state, "draft");

  let pausedInGithub;
  const inGithub = new Promise((done) => {
    pausedInGithub = done;
  });
  let releaseGithub;
  const resumeGithub = new Promise((done) => {
    releaseGithub = done;
  });
  let paused = false;
  f.setFetchHook(async (url) => {
    if (!paused && url.pathname === "/graphql") {
      paused = true;
      pausedInGithub();
      await resumeGithub;
    }
  });

  const updating = f.run("projects.issue.update", {
    threadId: f.issueId,
    status: "need_review",
  });
  try {
    await Promise.race([
      inGithub,
      updating.then(() => {
        throw new Error("issue.update finished before /graphql");
      }),
    ]);
    const refreshing = f.db.transaction((tx) =>
      refreshPull(context(tx, f.actor), pull.threadId),
    );
    await waitForLockWait(f.db);
    releaseGithub();

    const results = await Promise.allSettled([updating, refreshing]);
    for (const result of results)
      assert.equal(result.status, "fulfilled", failureCode(result));
  } finally {
    releaseGithub();
  }
  const [updatedIssue] = await f.db
    .select()
    .from(projectIssues)
    .where(eq(projectIssues.threadId, f.issueId));
  assert.equal(updatedIssue.status, "need_review");
});

// issue-generation-jobs.ts finish() and projects.issue.update both lock
// threads -> project_issues -> issue_generation_jobs, so deadline expiry and
// Issue updates serialize without deadlocking.
test("issue generation expiry and projects.issue.update serialize without deadlocking", async (t) => {
  const f = await fixture(t);
  await f.db.insert(issueGenerationJobs).values({
    threadId: f.issueId,
    memberId: f.actor.memberId,
    fields: ["title", "priority"],
    prompt: "Original issue",
    deadline: new Date(Date.now() - 1000),
  });
  const errors = [];
  t.mock.method(console, "error", (...args) => errors.push(args.join(" ")));
  let ready;
  const held = new Promise((done) => {
    ready = done;
  });
  let release;
  const resume = new Promise((done) => {
    release = done;
  });
  // Hold the thread lock while starting the expiry loop so finish() queues on
  // threads behind the writer, then finish the Issue update in the same tx.
  const updating = f.db.transaction(async (tx) => {
    await tx
      .select({ id: threads.id })
      .from(threads)
      .where(eq(threads.id, f.issueId))
      .for("update");
    ready();
    await resume;
    return f.registry.commands
      .get("projects.issue.update")
      .run({ threadId: f.issueId, priority: "high" }, context(tx, f.actor));
  });
  await held;
  const stop = startIssueGeneration(f.db, context);
  try {
    await waitForLockWait(f.db);
    release();
    await updating;
  } finally {
    await stop();
  }
  assert.deepEqual(errors, []);
  const [issue] = await f.db
    .select()
    .from(projectIssues)
    .where(eq(projectIssues.threadId, f.issueId));
  assert.equal(issue.priority, "high");
  assert.equal(issue.titlePending, false);
});

for (const operation of ["file reply", "Issue reply", "Issue status change"]) {
  test(`first import of a merged PR commits alongside a member's ${operation}`, async (t) => {
    const f = await fixture(t);
    const renamed = "published notes.md";
    const file = { projectId: f.projectId, path: selectedPath };
    await f.deliver({ event: "push", ref: "refs/heads/main" });
    const { channelId } = await f.run("fileChannel.ensure", file);
    const root = await f.run("thread.create", {
      channelId,
      file,
      body: "Before rename",
    });
    const repo = f.repository;
    await git(repo.worktree, "checkout", "-b", f.branch);
    await git(repo.worktree, "mv", selectedPath, renamed);
    await git(repo.worktree, "commit", "-m", "Rename notes");
    await git(repo.worktree, "push", repo.bare, f.branch);
    const mergeSha = await repo.merge(await repo.ref(f.branch), "merge");
    await f.github.openOnGithub(1, f.branch, {
      state: "merged",
      actor: "outside",
    });
    assert.equal((await f.db.select().from(projectPulls)).length, 0);

    const delivery = () => f.deliver({ event: "pull_request", pullNumber: 1 });
    let importing;
    const replyId = randomUUID();
    try {
      await f.db.transaction(async (tx) => {
        const ctx = context(tx, f.actor);
        if (operation === "file reply")
          await lockFilePaths(ctx, f.projectId, [selectedPath]);
        else
          await tx
            .select({ id: threads.id })
            .from(threads)
            .where(eq(threads.id, f.issueId))
            .for("update");

        // Do not write until the import is blocked by this specific backend.
        const [{ pid }] = await tx.execute(sql`select pg_backend_pid() as pid`);
        importing = delivery();
        await Promise.race([
          waitForLockWait(f.db, pid),
          importing.then(() =>
            assert.fail("Import finished before the lock crossing"),
          ),
        ]);
        if (operation !== "Issue status change") {
          await f.registry.commands.get("thread.create").run(
            {
              id: replyId,
              ...(operation === "file reply"
                ? { file, parentThreadId: root.id }
                : { parentThreadId: f.issueId }),
              body: "During import",
            },
            ctx,
          );
        } else {
          const result = await f.registry.commands
            .get("projects.issue.update")
            .run({ threadId: f.issueId, status: "in_progress" }, ctx);
          assert.equal(result.status, "in_progress");
        }
      });
    } finally {
      await importing;
    }

    const [pull] = await f.db.select().from(projectPulls);
    assert.equal(pull.issueId, f.issueId);
    assert.equal(pull.state, "merged");
    assert.equal(
      (await f.db.select().from(projectIssues))[0].status,
      "completed",
    );
    assert.equal(
      (await f.db.select().from(projects))[0].filesCommitSha,
      mergeSha,
    );
    const moved = await f.run("fileChannel.ensure", { ...file, path: renamed });
    assert.equal(moved.channelId, root.channelId);
    if (operation !== "Issue status change") {
      const [reply] = await f.db
        .select()
        .from(threads)
        .where(eq(threads.id, replyId));
      assert.equal(
        reply.parentThreadId,
        operation === "file reply" ? root.id : f.issueId,
      );
      assert.equal(
        reply.channelId,
        operation === "file reply" ? moved.channelId : f.channelId,
      );
    }
  });
}
