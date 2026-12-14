import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openDatabase } from "@work-system/db/connection";
import { members, user, workspaces } from "@work-system/db/schema/account";
import { agentMentionReplies } from "@work-system/db/schema/agent-mention-replies";
import {
  channelMembers,
  channels,
  threads,
} from "@work-system/db/schema/conversations";
import {
  githubAccounts,
  githubApps,
  githubDiscussionPosts,
  inlineComments,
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
  selectedContent,
  selectedPath,
} from "../../../../../tests/e2e/project-flow/repository.ts";
import { postId } from "../../../../local/src/post-id.ts";
import { privatePull } from "../../../../local/src/private-pull.ts";
import { git } from "../../../../local/src/projects.ts";
import { makeRegistry } from "../../commands.ts";
import { context } from "../../context.ts";
import { requests } from "../account/request.ts";
import { lockPullRows } from "./pulls.ts";
import { syncGithubWebhook } from "./webhook-sync.ts";

const delay = (ms) => new Promise((done) => setTimeout(done, ms));

// Waits until another session of this database is waiting on a lock in pg_locks.
async function waitForLockWait(db) {
  for (const started = Date.now(); Date.now() - started < 10_000; ) {
    const waiting = await db.execute(sql`
      select l.pid
      from pg_locks l
      join pg_stat_activity a on a.pid = l.pid
      where a.datname = current_database()
        and not l.granted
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
  const verifier = "pull-review-lock-pkce-verifier";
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

async function fixture(t, { withCommit = false } = {}) {
  const dir = await mkdtemp(join(tmpdir(), "ws pull review lock "));
  const repository = await createRepository(dir);
  const branch = "flow-001-lock";
  if (withCommit) {
    await git(repository.worktree, "checkout", "-b", branch);
    await writeFile(join(repository.worktree, selectedPath), selectedContent);
    await git(repository.worktree, "add", "--", selectedPath);
    await git(repository.worktree, "commit", "-m", "Update release notes");
    await git(repository.worktree, "push", repository.bare, branch);
  } else {
    await git(repository.bare, "branch", branch, await repository.ref("main"));
  }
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
    const override = await onFetch?.(url, init);
    if (override instanceof Response) return override;
    return fetchOriginal(new URL(url.pathname + url.search, github.url), init);
  });
  const workspaceId = randomUUID(),
    owner = randomUUID(),
    projectId = randomUUID(),
    channelId = randomUUID(),
    issueId = randomUUID();
  const actor = { workspaceId, memberId: owner, role: "owner" };
  await db.insert(workspaces).values({ id: workspaceId, name: "Review locks" });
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
    name: "Review locks",
    identifier: "FLOW",
    repository: repositoryName,
    repositoryId: "703",
    visibility: "private",
    defaultBranch: "main",
    lastIssueNumber: 1,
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
  const openPull = () =>
    run("projects.pull.create", {
      id: randomUUID(),
      issueId,
      body: "Review lock PR",
      draft: false,
      sendToChannel: false,
    });
  return {
    db,
    dir,
    github,
    repository,
    actor,
    projectId,
    channelId,
    issueId,
    branch,
    run,
    deliver,
    openPull,
    setFetchHook(hook) {
      onFetch = hook;
    },
  };
}

// Holds project_issues first, waits until the concurrent command blocks on a
// lock, then acquires the rest of lockPullRows (project_pulls -> PR & child
// threads). Any command that locks a PR descendant before project_issues
// deadlocks (40P01) here.
async function crossWithLockPullRows(f, pullId, command) {
  let ready;
  const held = new Promise((done) => {
    ready = done;
  });
  const syncer = f.db.transaction(async (tx) => {
    await tx
      .select({ id: projectIssues.threadId })
      .from(projectIssues)
      .where(eq(projectIssues.threadId, f.issueId))
      .for("update");
    ready();
    await waitForLockWait(f.db);
    await lockPullRows(context(tx, f.actor), pullId);
  });
  await held;
  const results = await Promise.allSettled([syncer, command()]);
  for (const result of results)
    assert.equal(result.status, "fulfilled", failureCode(result));
  return results[1].value;
}

test("PR-07 and PR-10 reserve the Issue before mutating the checkout or sending its branch", async (t) => {
  const f = await fixture(t);
  const { worktree, bare, transport } = f.repository;
  await git(worktree, "switch", "-c", f.branch);
  await git(worktree, "config", "core.sshCommand", '"' + transport + '"');
  const previous = process.env.WORK_SYSTEM_E2E_BARE_REPO;
  process.env.WORK_SYSTEM_E2E_BARE_REPO = bare;
  t.after(() => {
    if (previous === undefined) delete process.env.WORK_SYSTEM_E2E_BARE_REPO;
    else process.env.WORK_SYSTEM_E2E_BARE_REPO = previous;
  });
  const first = randomUUID(),
    second = randomUUID();
  const target = postId();
  const selection = {
    branch: f.branch,
    paths: [selectedPath],
    message: "QA file publication",
  };
  for (const id of [first, second])
    await f.run("projects.pull.createPrivate", {
      id,
      issueId: f.issueId,
      branch: f.branch,
      draft: false,
      title: selection.message,
      paths: selection.paths,
      body: "QA private draft",
      ...(id === second && { data_targets: [target] }),
    });
  const device = (character) => {
    const deviceKey = character.repeat(64);
    return {
      deviceKey,
      deviceId: createHash("sha256").update(deviceKey).digest("hex"),
    };
  };
  const ownDevice = device("a");
  const reserve =
    (
      threadId,
      proof = ownDevice,
      dataTargets = threadId === second ? [target] : [],
    ) =>
    (branch, paths) =>
      requests.run(
        { sessionId: "desktop-fixture", headers: new Headers() },
        () =>
          f.run("projects.pull.reservePrivatePublication", {
            ...proof,
            threadId,
            projectId: f.projectId,
            branch,
            paths,
            dataTargets,
          }),
      );
  const mapping = {
    projectId: f.projectId,
    root: worktree,
    repository: repositoryName,
    projectPath: "",
  };
  const prepare = (id, gate = reserve(id)) =>
    privatePull(f.dir, mapping, worktree, id, selection, gate);
  const push = (id) =>
    privatePull(f.dir, mapping, worktree, id, undefined, reserve(id));
  await writeFile(join(worktree, selectedPath), selectedContent);
  const baseline = await f.repository.ref(f.branch);
  await assert.rejects(prepare(second, reserve(second, ownDevice, [])), {
    code: "pull_request_changed",
  });
  assert.equal((await git(worktree, "rev-parse", "HEAD")).trim(), baseline);
  let reachedPreflight, finishPreflight;
  const atPreflight = new Promise((resolve) => {
    reachedPreflight = resolve;
  });
  const canContinue = new Promise((resolve) => {
    finishPreflight = resolve;
  });
  f.setFetchHook(async (url) => {
    if (!url.pathname.endsWith("/pulls")) return;
    reachedPreflight();
    await canContinue;
  });
  const firstAttempt = prepare(first);
  await Promise.race([atPreflight, firstAttempt]);
  const otherAttempt = assert.rejects(
    reserve(second)(f.branch, selection.paths),
    { code: "pull_publication_in_progress" },
  );
  try {
    await waitForLockWait(f.db);
  } finally {
    finishPreflight();
  }
  const prepared = await firstAttempt;
  await otherAttempt;
  f.setFetchHook(undefined);
  assert.equal(await f.repository.ref(f.branch), baseline);
  await assert.rejects(reserve(first, device("b"))(f.branch, selection.paths), {
    code: "pull_publication_in_progress",
  });
  await assert.rejects(f.openPull(), { code: "pull_publication_in_progress" });
  await writeFile(
    join(worktree, selectedPath),
    "Unpublished synthetic QA edit.\n",
  );
  await assert.rejects(prepare(second), {
    code: "pull_publication_in_progress",
  });
  const sent = await push(first);
  assert.equal(sent.sha, prepared.sha);
  const publication = {
    threadId: first,
    expectedHeadSha: sent.sha,
    expectedPaths: selection.paths,
    publicationId: sent.publicationId,
  };
  const publicPost = await f.run("thread.publish", publication);
  assert.equal(publicPost.isPrivate, false);
  assert.deepEqual(await push(first), sent);
  assert.equal((await f.run("thread.publish", publication)).id, first);
  await assert.rejects(prepare(second), { code: "open_pull_request_exists" });
  assert.equal((await git(worktree, "rev-parse", "HEAD")).trim(), prepared.sha);
  assert.equal(await f.repository.ref(f.branch), prepared.sha);
  assert.match(await git(worktree, "status", "--porcelain"), /notes\.md/);
  assert.equal(
    await git(bare, "show", f.branch + ":" + selectedPath),
    selectedContent,
  );
  assert.equal(
    (await f.run("projects.pull.privateDraft", { threadId: second })).issueId,
    f.issueId,
  );
});

// Target 1a: private-reviews.ts lockDraft vs lockPullRows.
test("saving a private review draft while lockPullRows runs does not deadlock", async (t) => {
  const f = await fixture(t, { withCommit: true });
  const pull = await f.openPull();
  const draftId = randomUUID();
  await f.run("projects.review.savePrivate", {
    pullId: pull.threadId,
    id: draftId,
    headSha: pull.headSha,
    verdict: "comment",
    body: "Initial draft",
    comments: [],
    expectedVersion: 0,
  });
  const saved = await crossWithLockPullRows(f, pull.threadId, () =>
    f.run("projects.review.savePrivate", {
      pullId: pull.threadId,
      id: draftId,
      headSha: pull.headSha,
      verdict: "comment",
      body: "Updated draft",
      comments: [],
      expectedVersion: 1,
    }),
  );
  assert.equal(saved.version, 2);
  assert.equal(saved.body, "Updated draft");
});

// Target 1b: threads.ts thread.publish -> preparePrivateReviewPublication vs lockPullRows.
test("publishing a private review draft via thread.publish while lockPullRows runs does not deadlock", async (t) => {
  const f = await fixture(t, { withCommit: true });
  const pull = await f.openPull();
  const draftId = randomUUID();
  await f.run("projects.review.savePrivate", {
    pullId: pull.threadId,
    id: draftId,
    headSha: pull.headSha,
    verdict: "comment",
    body: "Ready to publish",
    comments: [],
    expectedVersion: 0,
  });
  const published = await crossWithLockPullRows(f, pull.threadId, () =>
    f.run("thread.publish", {
      threadId: draftId,
      scope: "thread_only",
    }),
  );
  assert.equal(published.isPrivate, false);
});

// Target 2a: inline-reply.ts publishInlineReviewReply (via thread.create) vs lockPullRows.
test("posting a public reply to an inline review comment while lockPullRows runs does not deadlock", async (t) => {
  const f = await fixture(t, { withCommit: true });
  const pull = await f.openPull();
  const reviewId = randomUUID();
  await f.run("projects.review.submit", {
    pullId: pull.threadId,
    id: reviewId,
    headSha: pull.headSha,
    verdict: "comment",
    body: "Review with inline comment",
    comments: [
      {
        path: selectedPath,
        line: 1,
        side: "RIGHT",
        body: "Check this line",
      },
    ],
  });
  const [comment] = await f.db.select().from(inlineComments);
  assert(comment);

  const reply = await crossWithLockPullRows(f, pull.threadId, () =>
    f.run("thread.create", {
      parentThreadId: comment.threadId,
      body: "Public inline reply",
      visibility: "public",
    }),
  );
  assert.equal(reply.parentThreadId, comment.threadId);
  const bindings = await f.db
    .select()
    .from(githubDiscussionPosts)
    .where(eq(githubDiscussionPosts.threadId, reply.id));
  assert.equal(bindings.length, 1);
});

// Target 2b: inline-reply.ts publishInlineReviewReply (via thread.publish) vs lockPullRows.
test("publishing a private reply under an inline review comment while lockPullRows runs does not deadlock", async (t) => {
  const f = await fixture(t, { withCommit: true });
  const pull = await f.openPull();
  const reviewId = randomUUID();
  await f.run("projects.review.submit", {
    pullId: pull.threadId,
    id: reviewId,
    headSha: pull.headSha,
    verdict: "comment",
    body: "Review with inline comment",
    comments: [
      {
        path: selectedPath,
        line: 1,
        side: "RIGHT",
        body: "Check this line",
      },
    ],
  });
  const [comment] = await f.db.select().from(inlineComments);
  assert(comment);
  const privateReply = await f.run("thread.create", {
    parentThreadId: comment.threadId,
    body: "Private inline reply",
    visibility: "private",
  });
  assert.equal(privateReply.isPrivate, true);

  const published = await crossWithLockPullRows(f, pull.threadId, () =>
    f.run("thread.publish", {
      threadId: privateReply.id,
      scope: "thread_only",
    }),
  );
  assert.equal(published.isPrivate, false);
  const bindings = await f.db
    .select()
    .from(githubDiscussionPosts)
    .where(eq(githubDiscussionPosts.threadId, privateReply.id));
  assert.equal(bindings.length, 1);
});

// Target 4: webhook-sync.ts syncTarget (projects -> threads) vs projects.issue.create nested Issue (threads -> projects).
test("importing a GitHub PR via webhook while creating a nested Issue does not deadlock", async (t) => {
  const f = await fixture(t);
  await f.github.openOnGithub(1, f.branch, { state: "open", actor: "outside" });
  let pausedInFetch;
  const inFetch = new Promise((done) => {
    pausedInFetch = done;
  });
  let releaseFetch;
  const resumeFetch = new Promise((done) => {
    releaseFetch = done;
  });
  let paused = false;
  f.setFetchHook(async (url) => {
    if (!paused && url.pathname.endsWith("/pulls/1")) {
      paused = true;
      pausedInFetch();
      await resumeFetch;
    }
  });
  const delivering = f.deliver({ event: "pull_request", pullNumber: 1 });
  try {
    await Promise.race([
      inFetch,
      delivering.then(() => {
        throw new Error("webhook finished before /pulls/1 fetch");
      }),
    ]);
    const creating = f.run("projects.issue.create", {
      channelId: f.channelId,
      parentThreadId: f.issueId,
      body: "Nested issue",
      title: "Nested issue",
    });
    // Before fix, creating locks threads(issueId) and blocks on projects(projectId).
    // After fix, webhook does not lock projects so creating finishes right away.
    await Promise.race([waitForLockWait(f.db), creating]);
    releaseFetch();
    const results = await Promise.allSettled([delivering, creating]);
    for (const result of results)
      assert.equal(result.status, "fulfilled", failureCode(result));
  } finally {
    releaseFetch();
  }
  assert.equal((await f.db.select().from(projectPulls)).length, 1);
  assert.equal((await f.db.select().from(projectIssues)).length, 2);
});

// Target 5: pulls.ts pullAccess(write=false) should not hold FOR UPDATE on project_pulls.
test("reading pull files via pullAccess(write=false) does not hold FOR UPDATE on project_pulls", async (t) => {
  const f = await fixture(t, { withCommit: true });
  const pull = await f.openPull();
  let pausedInFiles;
  const inFiles = new Promise((done) => {
    pausedInFiles = done;
  });
  let releaseFiles;
  const resumeFiles = new Promise((done) => {
    releaseFiles = done;
  });
  let paused = false;
  f.setFetchHook(async (url) => {
    if (!paused && url.pathname.endsWith(`/pulls/${pull.number}/files`)) {
      paused = true;
      pausedInFiles();
      await resumeFiles;
    }
  });
  const reading = f.run("projects.pull.files", { pullId: pull.threadId });
  let probe;
  try {
    await Promise.race([
      inFiles,
      reading.then(() => {
        throw new Error("projects.pull.files finished before /files fetch");
      }),
    ]);
    probe = await f.db
      .select({ id: projectPulls.threadId })
      .from(projectPulls)
      .where(eq(projectPulls.threadId, pull.threadId))
      .for("update", { noWait: true })
      .then(() => null)
      .catch((error) => error?.cause?.code ?? error?.code);
    releaseFiles();
    const result = await reading;
    assert.equal(result.files.length, 1);
  } finally {
    releaseFiles();
  }
  assert.equal(
    probe,
    null,
    `expected no row lock on project_pulls during projects.pull.files, got ${probe}`,
  );
});

test("RV-10 authenticates an inline Agent reply and recovers one publication after local rollback", async (t) => {
  const f = await fixture(t, { withCommit: true });
  const pull = await f.openPull();
  await f.run("projects.review.submit", {
    pullId: pull.threadId,
    id: randomUUID(),
    headSha: pull.headSha,
    verdict: "comment",
    body: "Review",
    comments: [
      { path: selectedPath, line: 1, side: "RIGHT", body: "Inline root" },
    ],
  });
  const [comment] = await f.db.select().from(inlineComments);
  const commands = makeRegistry().commands;
  const requestId = randomUUID(),
    agentId = randomUUID();
  const { workspaceId, memberId } = f.actor;
  const identity = {
    workspaceId,
    memberId,
    agentId,
    name: "Verified fixture Agent",
  };
  const grant = { accountId: "711", repositoryId: "703" };
  const human = await f.db.transaction((tx) =>
    commands.get("thread.create").run(
      {
        parentThreadId: comment.threadId,
        body: "@fixture please reply",
        visibility: "public",
      },
      {
        ...context(tx, f.actor),
        resolveAgentMentions: async () => [{ requestId, memberId, agentId }],
      },
    ),
  );
  assert.equal(f.github.replies.length, 1);
  const readReceipt = async () =>
    (
      await f.db
        .select()
        .from(agentMentionReplies)
        .where(eq(agentMentionReplies.requestId, requestId))
    )[0];
  const { deliveryId } = await readReceipt();
  const postIn = (tx, body, scope) =>
    commands.get("thread.replyToAgentMention").run(
      { requestId, body },
      {
        ...context(tx, { ...f.actor, agentId }),
        authenticatedMentionAgent: { ...identity, githubInlineReply: scope },
      },
    );
  const post = (scope, body = "retry") =>
    f.db.transaction((tx) => postIn(tx, body, scope));
  const assertPending = async () => {
    const receipt = await readReceipt();
    assert.equal(receipt.completed, false);
    assert.equal(receipt.replyId, null);
    assert.deepEqual(
      await f.db
        .select({ id: threads.id })
        .from(threads)
        .where(eq(threads.id, deliveryId)),
      [],
    );
  };
  await assert.rejects(post(undefined), { code: "forbidden" });
  await assert.rejects(post({ ...grant, repositoryId: "other" }), {
    code: "forbidden",
  });
  await assert.rejects(post({ ...grant, accountId: "712" }), {
    code: "forbidden",
  });
  f.setFetchHook((url) =>
    url.pathname === "/user" ? Response.json({ id: 712 }) : undefined,
  );
  await assert.rejects(post(grant), { code: "forbidden" });
  f.setFetchHook(undefined);
  const [account] = await f.db
    .delete(githubAccounts)
    .where(eq(githubAccounts.memberId, memberId))
    .returning();
  await assert.rejects(post(grant), { code: "github_account_missing" });
  await f.db.insert(githubAccounts).values(account);
  let rejected = 0;
  f.setFetchHook((url, init) => {
    if (init?.method === "POST" && url.pathname.endsWith("/replies")) {
      rejected++;
      return Response.json({ message: "Write rejected" }, { status: 403 });
    }
  });
  await assert.rejects(post(grant), { code: "github_error" });
  assert.equal(rejected, 1);
  assert.equal(f.github.replies.length, 1);
  await assertPending();
  f.setFetchHook(undefined);
  await crossWithLockPullRows(f, pull.threadId, () =>
    assert.rejects(
      f.db.transaction(async (tx) => {
        const saved = await postIn(tx, "First accepted body", grant);
        assert.equal(saved.id, deliveryId);
        throw Error("simulate local rollback");
      }),
      /simulate local rollback/,
    ),
  );
  assert.equal(f.github.replies.length, 2);
  const remote = f.github.replies[1];
  assert.equal(String(remote.in_reply_to_id), comment.githubCommentId);
  assert(
    remote.body.endsWith(
      `First accepted body\n\n<!-- work-system-inline-reply:${deliveryId} -->`,
    ),
  );
  await assertPending();
  await f.deliver({
    event: "pull_request_review_comment",
    pullNumber: pull.number,
  });
  await assertPending();
  assert.deepEqual(
    await f.db
      .select({ id: githubDiscussionPosts.threadId })
      .from(githubDiscussionPosts)
      .where(eq(githubDiscussionPosts.githubId, String(remote.id))),
    [],
  );
  let retryPosts = 0;
  f.setFetchHook((url, init) => {
    if (init?.method === "POST" && url.pathname.endsWith("/replies"))
      retryPosts++;
  });
  const recovered = await post(grant, "Different text on redelivery");
  assert.equal(recovered.id, deliveryId);
  assert.equal(recovered.parentThreadId, human.id);
  assert.equal(recovered.body, "First accepted body");
  assert.equal(recovered.authorAgent, identity.name);
  assert.equal((await post(grant)).id, deliveryId);
  assert.equal(f.github.replies.length, 2);
  assert.equal(retryPosts, 0);
  const receipt = await readReceipt();
  assert.equal(receipt.completed, true);
  assert.equal(receipt.replyId, recovered.id);
  const bindings = await f.db
    .select()
    .from(githubDiscussionPosts)
    .where(eq(githubDiscussionPosts.threadId, deliveryId));
  assert.deepEqual(
    bindings.map((b) => b.githubId),
    [String(remote.id)],
  );
  const children = await f.run("thread.listReplies", { threadId: human.id });
  assert.deepEqual(
    children.threads.map((p) => [p.id, p.authorAgent]),
    [[deliveryId, identity.name]],
  );
  t.diagnostic(
    JSON.stringify({
      requestId,
      deliveryId,
      githubReplyId: remote.id,
      parentThreadId: human.id,
      githubRoot: remote.in_reply_to_id,
      agentReplies: children.threads.length,
      externalAgentPosts: f.github.replies.length - 1,
    }),
  );
});
// 03 RV-05: a Comment without inline comments is a PR comment on GitHub and a
// reply here. GitHub's delivery binds to that reply, and a lost response is
// recovered under the sender's ID instead of being copied.
test("a Comment without inline comments goes to GitHub as a PR comment once", async (t) => {
  const realFetch = globalThis.fetch;
  const f = await fixture(t, { withCommit: true });
  const pull = await f.openPull();
  const replies = async () =>
    (
      await f.db
        .select({ id: threads.id, body: threads.body, type: threads.type })
        .from(threads)
        .where(eq(threads.parentThreadId, pull.threadId))
        .orderBy(threads.createdAt)
    )
      .filter((row) => row.type !== "activity")
      .map((row) => [row.id, row.body]);
  const comment = {
    pullId: pull.threadId,
    id: randomUUID(),
    headSha: pull.headSha,
    verdict: "comment",
    body: "Plain comment",
    comments: [],
  };
  assert.deepEqual(await f.run("projects.review.submit", comment), {
    threadId: comment.id,
  });
  assert.deepEqual(await f.run("projects.review.submit", comment), {
    threadId: comment.id,
  });
  const sent = f.github.discussions.issueComments;
  assert.equal(sent.length, 1);
  assert.ok(sent[0].body.endsWith("\nPlain comment"));
  assert.deepEqual(
    (await f.run("projects.pull.timeline", { pullId: pull.threadId })).reviews,
    [],
  );
  await f.deliver({ event: "issue_comment", pullNumber: pull.number });
  assert.deepEqual(await replies(), [[comment.id, "Plain comment"]]);

  let lose = true;
  f.setFetchHook(async (url, init) => {
    if (!lose || init?.method !== "POST" || !url.pathname.endsWith("/comments"))
      return;
    lose = false;
    await realFetch(new URL(url.pathname + url.search, f.github.url), init);
    return new Response("{}", { status: 502 });
  });
  const lost = { ...comment, id: randomUUID(), body: "Second comment" };
  await assert.rejects(f.run("projects.review.submit", lost));
  await f.deliver({ event: "issue_comment", pullNumber: pull.number });
  assert.deepEqual(await f.run("projects.review.submit", lost), {
    threadId: lost.id,
  });
  assert.equal(sent.length, 2);
  assert.deepEqual(await replies(), [
    [comment.id, "Plain comment"],
    [lost.id, "Second comment"],
  ]);
});

test("a published file review acknowledges the same submission and preserves a changed draft", async (t) => {
  const f = await fixture(t, { withCommit: true });
  const pull = await f.openPull();
  // The PR is attributed to a different member so the reviewer can change verdicts.
  await f.db
    .update(projectPulls)
    .set({ authorId: null })
    .where(eq(projectPulls.threadId, pull.threadId));
  const review = {
    pullId: pull.threadId,
    id: randomUUID(),
    headSha: pull.headSha,
    verdict: "comment",
    body: "First review",
    comments: [
      {
        path: selectedPath,
        line: 1,
        side: "RIGHT",
        hunk: "",
        body: "Check this line",
      },
    ],
  };
  const submit = (input) => f.run("projects.review.submit", input);
  assert.deepEqual(await submit(review), { threadId: review.id });
  const writes = [];
  f.setFetchHook((url, init) => {
    if (init?.method === "POST" && url.pathname.includes("/reviews"))
      writes.push(url.pathname);
  });
  assert.deepEqual(await submit(review), { threadId: review.id });
  await assert.rejects(submit({ ...review, body: "Different draft" }), {
    code: "review_already_submitted",
  });
  await assert.rejects(submit({ ...review, verdict: "request_changes" }), {
    code: "review_already_submitted",
  });
  assert.deepEqual(writes, []);
  const updated = {
    ...review,
    id: randomUUID(),
    body: "Different draft",
  };
  assert.deepEqual(await submit(updated), { threadId: updated.id });
  assert.equal(writes.length, 1);
});

test("a sent PR comment ID cannot acknowledge a different body or verdict", async (t) => {
  const f = await fixture(t, { withCommit: true });
  const pull = await f.openPull();
  await f.db
    .update(projectPulls)
    .set({ authorId: null })
    .where(eq(projectPulls.threadId, pull.threadId));
  const comment = {
    pullId: pull.threadId,
    id: randomUUID(),
    headSha: pull.headSha,
    verdict: "comment",
    body: "First comment",
    comments: [],
  };
  const submit = (input) => f.run("projects.review.submit", input);
  assert.deepEqual(await submit(comment), { threadId: comment.id });
  assert.deepEqual(await submit(comment), { threadId: comment.id });
  await assert.rejects(submit({ ...comment, body: "Other comment" }), {
    code: "review_already_submitted",
  });
  await assert.rejects(submit({ ...comment, verdict: "request_changes" }), {
    code: "review_already_submitted",
  });
});
