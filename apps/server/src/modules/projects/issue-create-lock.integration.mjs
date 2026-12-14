import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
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
  projectAccessJobs,
  projectIssues,
  projectMembers,
  projects,
  repositoryGrants,
} from "@work-system/db/schema/projects";
import { eq, sql } from "drizzle-orm";
import { afterRollback, context } from "../../context.ts";
import { Registry } from "../../registry.ts";
import { registerIssues } from "./issues.ts";

const delay = (ms) => new Promise((done) => setTimeout(done, ms));

async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), "issue create lock "));
  const { db, close } = await openDatabase(dir);
  t.after(async () => {
    await close();
    await rm(dir, { recursive: true, force: true });
  });
  const [workspace] = await db
    .insert(workspaces)
    .values({ name: "Issue lock order" })
    .returning();
  const memberId = randomUUID();
  await db
    .insert(user)
    .values({ id: memberId, name: "Author", email: "author@example.test" });
  await db
    .insert(members)
    .values({ id: memberId, workspaceId: workspace.id, role: "member" });
  const actor = { memberId, workspaceId: workspace.id, role: "member" };
  const projectId = randomUUID(),
    channelId = randomUUID();
  await db.insert(projects).values({
    id: projectId,
    workspaceId: workspace.id,
    name: "Flow",
    identifier: "FLOW",
    repository: "example/fixture",
    repositoryId: "fixture",
    defaultBranch: "main",
    visibility: "private",
  });
  await db
    .insert(projectMembers)
    .values({ projectId, userId: memberId, role: "member" });
  await db.insert(repositoryGrants).values({
    projectId,
    memberId,
    login: "author",
    state: "granted",
  });
  await db.insert(channels).values({
    id: channelId,
    workspaceId: workspace.id,
    projectId,
    type: "project",
    name: "general",
    creatorId: memberId,
  });
  await db.insert(channelMembers).values({ channelId, userId: memberId });
  const registry = new Registry();
  registerIssues(registry);
  const create = registry.commands.get("projects.issue.create");
  const createIssue = (input) =>
    db.transaction((tx) =>
      create.run(
        { channelId, body: "Lock order", ...input },
        context(tx, actor),
      ),
    );
  return { db, actor, workspace, projectId, createIssue };
}

/**
 * Starts `work` in its own transaction and resolves once `hold` ran, so the
 * Issue is created while that transaction still holds its first lock.
 */
async function holding(db, hold, work) {
  let ready;
  const held = new Promise((done) => {
    ready = done;
  });
  const running = db.transaction(async (tx) => {
    await hold(tx);
    ready();
    await delay(400);
    await work(tx);
  });
  await held;
  return running;
}

async function bothSucceed(first, second) {
  const results = await Promise.allSettled([first, second]);
  for (const result of results)
    assert.equal(
      result.status,
      "fulfilled",
      String(result.reason?.cause?.code ?? result.reason?.code),
    );
  return results.map((result) => result.value);
}

// The project poller (default files, webhook sync) locks a project row and
// then emits. projects.issue.create must take the project before it emits,
// or the two wait on each other and one fails with a deadlock (40P01).
test("creating an Issue while the poller holds its project does not deadlock", async (t) => {
  const { db, actor, projectId, createIssue } = await fixture(t);
  for (let round = 0; round < 3; round++) {
    const poller = holding(
      db,
      (tx) =>
        tx
          .select({ id: projects.id })
          .from(projects)
          .where(eq(projects.id, projectId))
          .for("no key update"),
      (tx) =>
        context(tx, actor).emit(
          "file.treeChanged",
          { projectId, commitSha: "c".repeat(40), paths: [] },
          { type: "project", id: projectId },
        ),
    );
    const [, created] = await bothSucceed(
      poller,
      createIssue({ title: `Round ${round}` }),
    );
    assert.equal(created.identifier, `FLOW-00${round + 1}`);
  }
  const rows = await db
    .select({ number: projectIssues.number })
    .from(projectIssues)
    .innerJoin(threads, eq(threads.id, projectIssues.threadId))
    .where(eq(projectIssues.projectId, projectId));
  assert.deepEqual(rows.map((row) => row.number).sort(), [1, 2, 3]);
});

// projects.pull.create and the GitHub PR import emit first and then insert a
// row that references the project. That foreign key check must not wait on
// the Issue's project lock while the Issue waits on their event.
test("creating an Issue while a PR is saved after its event does not deadlock", async (t) => {
  const { db, actor, workspace, projectId, createIssue } = await fixture(t);
  const pull = holding(
    db,
    (tx) =>
      context(tx, actor).emit(
        "projects.pull.created",
        { projectId },
        { type: "project", id: projectId },
      ),
    (tx) =>
      tx
        .insert(projectAccessJobs)
        .values({ projectId, memberId: actor.memberId }),
  );
  await bothSucceed(pull, createIssue({ title: "Beside a PR" }));
});

// projects.issue.attach locks the thread and then counts the project. A
// nested Issue under that thread must take the thread before the project.
test("creating a nested Issue while its parent becomes an Issue does not deadlock", async (t) => {
  const { db, projectId, createIssue } = await fixture(t);
  const parent = await createIssue({ title: "Parent" });
  const attach = holding(
    db,
    (tx) =>
      tx
        .select({ id: threads.id })
        .from(threads)
        .where(eq(threads.id, parent.threadId))
        .for("update"),
    (tx) =>
      tx
        .update(projects)
        .set({ lastIssueNumber: sql`${projects.lastIssueNumber}` })
        .where(eq(projects.id, projectId)),
  );
  const [, nested] = await bothSucceed(
    attach,
    createIssue({ title: "Nested", parentThreadId: parent.threadId }),
  );
  assert.equal(nested.identifier, "FLOW-002");
});

test("a failed command logs only the database SQLSTATE", async (t) => {
  const { db } = await fixture(t);
  const logged = t.mock.method(console, "error", () => {});
  const failure = await db.execute(sql`select 1/0`).catch((error) => error);
  await assert.rejects(afterRollback(failure, [], "test.divide"));
  assert.deepEqual(logged.mock.calls[0]?.arguments, [
    "Command test.divide failed with SQLSTATE 22012",
  ]);
  const posix = Object.assign(new Error("write EPIPE"), { code: "EPIPE" });
  await assert.rejects(afterRollback(posix, [], "test.pipe"));
  assert.equal(logged.mock.callCount(), 1);
});
