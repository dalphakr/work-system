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
import { eq } from "drizzle-orm";
import { context } from "../../context.ts";
import { Registry } from "../../registry.ts";
import { registerThreads } from "../conversations/threads.ts";
import { registerIssues } from "./issues.ts";

test("deleting an Issue thread removes the designation with it (03 IS-18)", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "issue thread delete "));
  const { db, close } = await openDatabase(dir);
  t.after(async () => {
    await close();
    await rm(dir, { recursive: true, force: true });
  });
  const [workspace] = await db
    .insert(workspaces)
    .values({ name: "Issue deletion" })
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
  let number = 0;
  async function post(body, parent, type = "thread") {
    const id = randomUUID();
    await db.insert(threads).values({
      id,
      channelId,
      rootId: parent?.rootId ?? id,
      parentThreadId: parent?.id,
      path: parent ? [...parent.path, parent.id] : [],
      body,
      type,
      authorId: memberId,
      isPrivate: false,
    });
    const [row] = await db.select().from(threads).where(eq(threads.id, id));
    return row;
  }
  async function issue(body) {
    const row = await post(body);
    await db
      .insert(projectIssues)
      .values({ threadId: row.id, projectId, number: ++number, title: body });
    return row;
  }
  const registry = new Registry();
  registerThreads(registry);
  registerIssues(registry);
  const remove = registry.commands.get("thread.delete");
  const run = (threadId) =>
    db.transaction((tx) => remove.run({ threadId }, context(tx, actor)));
  const read = (threadId) =>
    db.transaction((tx) =>
      registry.commands
        .get("projects.issue.get")
        .run({ threadId }, context(tx, actor)),
    );
  const designated = async (threadId) =>
    (
      await db
        .select()
        .from(projectIssues)
        .where(eq(projectIssues.threadId, threadId))
    ).length;
  const changes = async (threadId) =>
    (await db.select().from(events).where(eq(events.workspaceId, workspace.id)))
      .filter((e) => e.payload.threadId === threadId)
      .map((e) => e.type)
      .sort();

  const blocked = await issue("Has a pull request");
  await post("PR", blocked, "pr");
  assert.equal((await read(blocked.id)).hasPullRequests, true);
  await assert.rejects(run(blocked.id), { code: "issue_has_pull_requests" });
  const [kept] = await db
    .select()
    .from(threads)
    .where(eq(threads.id, blocked.id));
  assert.equal(kept.deletedAt, null);
  assert.equal(await designated(blocked.id), 1);
  assert.deepEqual(await changes(blocked.id), []);

  const plain = await issue("No pull requests");
  assert.equal((await read(plain.id)).hasPullRequests, false);
  assert.deepEqual(await run(plain.id), { ok: true });
  const [gone] = await db
    .select()
    .from(threads)
    .where(eq(threads.id, plain.id));
  assert.notEqual(gone.deletedAt, null);
  assert.equal(await designated(plain.id), 0);
  assert.deepEqual(await changes(plain.id), [
    "projects.issue.removed",
    "thread.deleted",
  ]);
});
