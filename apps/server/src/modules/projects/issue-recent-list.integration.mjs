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
  projectIssues,
  projectMembers,
  projects,
} from "@work-system/db/schema/projects";
import { context } from "../../context.ts";
import { Registry } from "../../registry.ts";
import { registerIssues } from "./issues.ts";

test("recent open issues list only visible open issues, newest change first", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "recent issues "));
  const { db, close } = await openDatabase(dir);
  t.after(async () => {
    await close();
    await rm(dir, { recursive: true, force: true });
  });
  const [workspace] = await db
    .insert(workspaces)
    .values({ name: "Recent issues" })
    .returning();
  async function member(name) {
    const memberId = randomUUID();
    await db
      .insert(user)
      .values({ id: memberId, name, email: `${name}@example.test` });
    await db
      .insert(members)
      .values({ id: memberId, workspaceId: workspace.id, role: "member" });
    return { memberId, workspaceId: workspace.id, role: "member" };
  }
  const a = await member("Author"),
    b = await member("Reader");
  let number = 0;
  async function project(identifier, visibility, memberIds) {
    const projectId = randomUUID(),
      channelId = randomUUID();
    await db.insert(projects).values({
      id: projectId,
      workspaceId: workspace.id,
      name: identifier,
      identifier,
      repository: `example/${identifier}`,
      repositoryId: identifier,
      defaultBranch: "main",
      visibility,
    });
    if (memberIds.length)
      await db
        .insert(projectMembers)
        .values(
          memberIds.map((userId) => ({ projectId, userId, role: "member" })),
        );
    await db.insert(channels).values({
      id: channelId,
      workspaceId: workspace.id,
      projectId,
      type: "project",
      name: "general",
      creatorId: a.memberId,
    });
    return { projectId, channelId };
  }
  async function issue(where, title, minutesAgo, extras = {}, status = "todo") {
    const id = randomUUID();
    const at = new Date(Date.now() - minutesAgo * 60_000).toISOString();
    await db.insert(threads).values({
      id,
      channelId: where.channelId,
      rootId: id,
      path: [],
      body: title,
      authorId: a.memberId,
      isPrivate: false,
      createdAt: at,
      publishedAt: at,
      ...extras,
    });
    await db.insert(projectIssues).values({
      threadId: id,
      projectId: where.projectId,
      number: ++number,
      title,
      status,
    });
  }
  const open = await project("OPEN", "public", [a.memberId]);
  const closed = await project("TEAM", "private", [a.memberId]);
  await issue(open, "Old", 30);
  await issue(open, "Edited", 40, {
    editedAt: new Date(Date.now() - 60_000).toISOString(),
  });
  await issue(open, "New", 5);
  await issue(open, "Done", 1, {}, "completed");
  await issue(open, "Dropped", 1, {}, "closed");
  await issue(open, "Private", 2, { isPrivate: true });
  await issue(closed, "Team only", 3);

  const registry = new Registry();
  registerIssues(registry);
  const list = registry.commands.get("projects.issue.list");
  const titles = async (actor) =>
    (
      await db.transaction((tx) =>
        list.run(
          { open: true, order: "recent", limit: 10 },
          context(tx, actor),
        ),
      )
    ).issues.map((i) => i.title);

  assert.deepEqual(await titles(a), [
    "Edited",
    "Private",
    "Team only",
    "New",
    "Old",
  ]);
  assert.deepEqual(await titles(b), ["Edited", "New", "Old"]);
});
