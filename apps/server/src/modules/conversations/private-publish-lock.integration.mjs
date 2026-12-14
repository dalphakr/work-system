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
} from "../../../../../tests/e2e/project-flow/repository.ts";
import { git } from "../../../../local/src/projects.ts";
import { makeRegistry } from "../../commands.ts";
import { context } from "../../context.ts";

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
  const verifier = "private-publish-lock-verifier";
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
  const dir = await mkdtemp(join(tmpdir(), "ws private publish lock "));
  const repository = await createRepository(dir);
  const github = await startGithub(repository);
  const { db, close } = await openDatabase(join(dir, "database"));
  t.after(async () => {
    await github.close();
    await close();
    await rm(dir, { recursive: true, force: true });
  });
  const token = await authorToken(github);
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
    issueId = randomUUID(),
    prId = randomUUID();
  const actor = { workspaceId, memberId: owner, role: "owner" };
  const branch = "flow-001-private";
  const headSha = await repository.ref("main");
  await git(repository.bare, "branch", branch, headSha);
  await db.insert(workspaces).values({
    id: workspaceId,
    name: "Private publish locks",
  });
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
    name: "Private publish locks",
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
  // Private AI-root Issue with a Private PR child authored by the same member.
  await db.insert(threads).values({
    id: issueId,
    channelId,
    authorId: owner,
    rootId: issueId,
    body: "Private issue",
    isPrivate: true,
    agentPostKind: "thread",
    path: [],
  });
  await db.insert(projectIssues).values({
    threadId: issueId,
    projectId,
    number: 1,
    title: "Private issue",
    branch,
  });
  const registry = makeRegistry();
  const run = (name, input) =>
    db.transaction((tx) =>
      registry.commands.get(name).run(input, context(tx, actor)),
    );
  await run("projects.pull.createPrivate", {
    id: prId,
    issueId,
    branch,
    body: "Private PR body",
    paths: ["README.md"],
    draft: true,
  });
  return { db, channelId, issueId, prId, headSha, run };
}

// thread.syncPrivate (private-sync.ts -> postingParent) and aiThread.sendPrompt
// lock the AI-root parent before the leaf PR row. thread.publish on a private
// PR used to lock the leaf PR first and the parent second, deadlocking (40P01).
test("publishing a private PR while a parent->leaf transaction holds its parent does not deadlock", async (t) => {
  const f = await fixture(t);
  let ready;
  const held = new Promise((done) => {
    ready = done;
  });
  const parentThenLeaf = f.db.transaction(async (tx) => {
    await tx
      .select({ id: threads.id })
      .from(threads)
      .where(eq(threads.id, f.issueId))
      .for("update");
    ready();
    await waitForLockWait(f.db);
    await tx
      .select({ id: threads.id })
      .from(threads)
      .where(eq(threads.id, f.prId))
      .for("update");
  });
  await held;
  const results = await Promise.allSettled([
    parentThenLeaf,
    f.run("thread.publish", {
      threadId: f.prId,
      scope: "thread_only",
      expectedHeadSha: f.headSha,
      draft: true,
    }),
  ]);
  for (const result of results)
    assert.equal(result.status, "fulfilled", failureCode(result));
  const published = await f.db
    .select({ id: threads.id, isPrivate: threads.isPrivate })
    .from(threads)
    .orderBy(threads.id);
  assert.equal(
    published.every((row) => !row.isPrivate),
    true,
  );
  assert.equal((await f.db.select().from(projectPulls)).length, 1);
});

// Verify that thread.syncPrivate on a reply under the private PR indeed locks
// parent (AI root) -> leaf (PR).
test("syncing a private reply under a private PR locks the parent before the PR", async (t) => {
  const f = await fixture(t);
  let ready;
  const held = new Promise((done) => {
    ready = done;
  });
  let release;
  const resume = new Promise((done) => {
    release = done;
  });
  const holdingPr = f.db.transaction(async (tx) => {
    await tx
      .select({ id: threads.id })
      .from(threads)
      .where(eq(threads.id, f.prId))
      .for("update");
    ready();
    await waitForLockWait(f.db);
    // Confirm syncPrivate holds the parent row lock while blocked on prId
    // by attempting a NOWAIT lock on the parent from a separate session.
    const probe = await f.db
      .execute(
        sql`select id from ${threads} where id = ${f.issueId} for update nowait`,
      )
      .then(() => null)
      .catch((error) => error?.cause?.code ?? error?.code);
    assert.equal(probe, "55P03");
    release();
  });
  await held;
  const syncing = f.run("thread.syncPrivate", {
    id: randomUUID(),
    channelId: f.channelId,
    parentThreadId: f.prId,
    body: "Check this draft",
    kind: "prompt",
    revision: 1,
  });
  await resume;
  const results = await Promise.allSettled([holdingPr, syncing]);
  for (const result of results)
    assert.equal(result.status, "fulfilled", failureCode(result));
});

// Publishing the private parent with scope="with_replies" rejects immediately
// when a private PR child exists (unpublishedPull check runs before locking
// descendants), so it never deadlocks with publishing the private PR.
test("publishing a private PR and publishing its private parent with replies do not deadlock", async (t) => {
  const f = await fixture(t);
  const [parentResult, leafResult] = await Promise.allSettled([
    f.run("thread.publish", {
      threadId: f.issueId,
      scope: "with_replies",
    }),
    f.run("thread.publish", {
      threadId: f.prId,
      scope: "thread_only",
      expectedHeadSha: f.headSha,
      draft: true,
    }),
  ]);
  assert.equal(leafResult.status, "fulfilled", failureCode(leafResult));
  // Parent either hits invalid_input (saw private PR) or succeeds as a no-op
  // (after PR already published the parent). Neither may fail with 40P01.
  if (parentResult.status === "rejected") {
    assert.equal(parentResult.reason?.code, "invalid_input");
  }
});
