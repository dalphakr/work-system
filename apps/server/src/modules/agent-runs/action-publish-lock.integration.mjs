import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openDatabase } from "@work-system/db/connection";
import { members, user, workspaces } from "@work-system/db/schema/account";
import { agentRuns } from "@work-system/db/schema/agent-runs";
import {
  channelMembers,
  channels,
  threads,
} from "@work-system/db/schema/conversations";
import {
  projectIssues,
  projectMembers,
  projects,
  repositoryGrants,
} from "@work-system/db/schema/projects";
import { eq, sql } from "drizzle-orm";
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

async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), "ws action publish lock "));
  const { db, close } = await openDatabase(dir);
  t.after(async () => {
    await close();
    await rm(dir, { recursive: true, force: true });
  });
  const workspaceId = randomUUID(),
    owner = randomUUID(),
    projectId = randomUUID(),
    channelId = randomUUID(),
    parentId = randomUUID(),
    childId = randomUUID(),
    runRootId = randomUUID(),
    answerId = randomUUID(),
    runId = randomUUID(),
    agentId = randomUUID();
  const ownerActor = { workspaceId, memberId: owner, role: "owner" };
  const agentActor = {
    workspaceId,
    memberId: owner,
    role: "owner",
    agentId,
    runId,
  };
  await db.insert(workspaces).values({
    id: workspaceId,
    name: "Action publish locks",
  });
  await db
    .insert(user)
    .values({ id: owner, name: "Owner", email: "owner@example.test" });
  await db.insert(members).values({ id: owner, workspaceId, role: "owner" });
  await db.insert(projects).values({
    id: projectId,
    workspaceId,
    name: "Action publish locks",
    identifier: "ACT",
    repository: "example/fixture",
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
    login: "owner",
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
  await db.insert(threads).values([
    {
      id: parentId,
      channelId,
      authorId: owner,
      rootId: parentId,
      body: "Private parent",
      isPrivate: true,
      path: [],
    },
    {
      id: childId,
      channelId,
      authorId: owner,
      parentThreadId: parentId,
      rootId: parentId,
      body: "Private child issue",
      isPrivate: true,
      path: [parentId],
    },
    {
      id: runRootId,
      channelId,
      authorId: owner,
      rootId: runRootId,
      body: "Separate AI thread",
      isPrivate: true,
      agentPostKind: "thread",
      path: [],
    },
    {
      id: answerId,
      channelId,
      authorId: owner,
      parentThreadId: runRootId,
      rootId: runRootId,
      body: "Working",
      isPrivate: true,
      agentPostKind: "answer",
      path: [runRootId],
    },
  ]);
  await db.insert(projectIssues).values({
    threadId: childId,
    projectId,
    number: 1,
    title: "Private child issue",
  });
  await db.insert(agentRuns).values({
    id: runId,
    workspaceId,
    ownerId: owner,
    threadId: runRootId,
    projectId,
    answerId,
    deviceHash: "device-hash",
    deviceName: "Test Mac",
    harness: "codex",
    state: "running",
    startedAt: new Date().toISOString(),
  });
  const registry = makeRegistry();
  const runAs = (actor, name, input) =>
    db.transaction((tx) =>
      registry.commands.get(name).run(input, context(tx, actor)),
    );
  return {
    db,
    registry,
    ownerActor,
    agentActor,
    channelId,
    parentId,
    childId,
    runId,
    runOwner: (name, input) => runAs(ownerActor, name, input),
    runAgent: (name, input) => runAs(agentActor, name, input),
  };
}

// Holds parent FOR UPDATE (first lock of thread.publish), waits until the
// concurrent agent action preview blocks on a lock, then completes
// thread.publish(parent, scope="with_replies") in the same transaction.
// Any action preview that locks child BEFORE parent deadlocks (40P01).
async function crossPublishWithPreview(f, previewCommand) {
  let ready;
  const held = new Promise((done) => {
    ready = done;
  });
  const publishing = f.db.transaction(async (tx) => {
    await tx
      .select({ id: threads.id })
      .from(threads)
      .where(eq(threads.id, f.parentId))
      .for("update");
    ready();
    await waitForLockWait(f.db);
    return f.registry.commands
      .get("thread.publish")
      .run(
        { threadId: f.parentId, scope: "with_replies" },
        context(tx, f.ownerActor),
      );
  });
  await held;
  const results = await Promise.allSettled([publishing, previewCommand()]);
  for (const result of results)
    assert.equal(result.status, "fulfilled", failureCode(result));
  return results[1].value;
}

// Target 3a: agent-runs/public-actions.ts threadIsPublic (via thread.update
// preview) vs thread.publish(scope="with_replies").
test("previewing an agent thread edit on a private child while publishing its parent with replies does not deadlock", async (t) => {
  const f = await fixture(t);
  const preview = await crossPublishWithPreview(f, () =>
    f.runAgent("agentRun.previewAction", {
      runId: f.runId,
      callId: randomUUID(),
      command: "thread.update",
      input: { threadId: f.childId, body: "Edited by agent" },
    }),
  );
  // Publish ran first, so the preview observes the published parent and child.
  assert.equal(preview.requiresApproval, true);
});

// Target 3b: issues.ts registerIssueActions (via projects.issue.update preview)
// vs thread.publish(scope="with_replies").
test("previewing an agent issue update on a private child while publishing its parent with replies does not deadlock", async (t) => {
  const f = await fixture(t);
  const preview = await crossPublishWithPreview(f, () =>
    f.runAgent("agentRun.previewAction", {
      runId: f.runId,
      callId: randomUUID(),
      command: "projects.issue.update",
      input: { threadId: f.childId, priority: "high" },
    }),
  );
  assert.equal(preview.requiresApproval, true);
});

// Target 3c: thread.publish(scope="with_replies") must lock descendants in
// parent -> child order (cardinality(path), id), not bare id order.
test("publishing a private subtree locks descendants in parent-before-child order", async (t) => {
  const f = await fixture(t);
  // Choose deterministic UUIDs with grandchild < midChild so bare ORDER BY id
  // locks grandchild before midChild.
  const midChildId = "ffffffff-0000-4000-8000-000000000002";
  const grandchildId = "00000000-0000-4000-8000-000000000001";
  await f.db.insert(threads).values([
    {
      id: midChildId,
      channelId: f.channelId,
      authorId: f.ownerActor.memberId,
      parentThreadId: f.parentId,
      rootId: f.parentId,
      body: "Mid child",
      isPrivate: true,
      path: [f.parentId],
    },
    {
      id: grandchildId,
      channelId: f.channelId,
      authorId: f.ownerActor.memberId,
      parentThreadId: midChildId,
      rootId: f.parentId,
      body: "Grandchild",
      isPrivate: true,
      path: [f.parentId, midChildId],
    },
  ]);

  let ready;
  const held = new Promise((done) => {
    ready = done;
  });
  // Parent -> child transaction holding midChild and then locking grandchild.
  const parentThenChild = f.db.transaction(async (tx) => {
    await tx
      .select({ id: threads.id })
      .from(threads)
      .where(eq(threads.id, midChildId))
      .for("update");
    ready();
    await waitForLockWait(f.db);
    await tx
      .select({ id: threads.id })
      .from(threads)
      .where(eq(threads.id, grandchildId))
      .for("update");
  });
  await held;
  const results = await Promise.allSettled([
    parentThenChild,
    f.runOwner("thread.publish", {
      threadId: f.parentId,
      scope: "with_replies",
    }),
  ]);
  for (const result of results)
    assert.equal(result.status, "fulfilled", failureCode(result));
});
