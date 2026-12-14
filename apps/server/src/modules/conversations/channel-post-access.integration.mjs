import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openDatabase } from "@work-system/db/connection";
import { members, user, workspaces } from "@work-system/db/schema/account";
import {
  projectMembers,
  projects,
  repositoryGrants,
} from "@work-system/db/schema/projects";
import { and, eq } from "drizzle-orm";
import { makeRegistry } from "../../commands.js";
import { context } from "../../context.js";

// 02 P-06, 03 PJ-20: a project member waiting for repository access can't
// post, reply or react. canPost on channel.get and channel.list is the same
// check the writes run, so the web never offers a write the server refuses.
test("canPost matches the write check while repository access is not granted (02 P-06)", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "ws-channel-post-access-"));
  const { db, close } = await openDatabase(directory);
  t.after(async () => {
    await close();
    await rm(directory, { recursive: true, force: true });
  });

  const [workspace] = await db
    .insert(workspaces)
    .values({ name: "Post Access" })
    .returning();
  const workspaceId = workspace.id;
  const projectId = randomUUID();
  await db.insert(projects).values({
    id: projectId,
    workspaceId,
    name: "Core",
    identifier: "COR",
    repository: "fixture/core",
    repositoryId: "core-fixture",
    defaultBranch: "main",
    visibility: "private",
  });

  const registry = makeRegistry();
  async function member(name) {
    const memberId = randomUUID();
    const actor = { memberId, workspaceId, role: "member" };
    await db.insert(user).values({
      id: memberId,
      name,
      email: `${name.toLowerCase()}@example.test`,
    });
    await db
      .insert(members)
      .values({ id: memberId, workspaceId, role: "member" });
    await db
      .insert(projectMembers)
      .values({ projectId, userId: memberId, role: "member" });
    await db
      .insert(repositoryGrants)
      .values({ projectId, memberId, login: name, state: "granted" });
    return {
      id: memberId,
      run: (command, input = {}) =>
        db.transaction((tx) =>
          registry.commands.get(command).run(input, context(tx, actor)),
        ),
    };
  }
  const author = await member("Ava");
  const waiting = await member("Walt");
  const channel = await author.run("channel.create", {
    name: "design",
    projectId,
  });
  await waiting.run("channel.join", { channelId: channel.id });
  const root = await author.run("thread.create", {
    channelId: channel.id,
    body: "Kickoff",
  });
  const draft = await waiting.run("thread.create", {
    channelId: channel.id,
    body: "Draft",
    visibility: "private",
  });

  const grant = and(
    eq(repositoryGrants.projectId, projectId),
    eq(repositoryGrants.memberId, waiting.id),
  );
  const canPost = async () => {
    const view = await waiting.run("channel.get", { channelId: channel.id });
    const row = (await waiting.run("channel.list", { joinedOnly: true })).find(
      (item) => item.id === channel.id,
    );
    assert.equal(row.canPost, view.canPost);
    return view.canPost;
  };
  const writes = [
    () => waiting.run("thread.create", { channelId: channel.id, body: "Hi" }),
    () =>
      waiting.run("thread.create", { parentThreadId: root.id, body: "Reply" }),
    () => waiting.run("reaction.add", { threadId: root.id, emoji: "👍" }),
    () => waiting.run("thread.publish", { threadId: draft.id }),
  ];

  // Joined before the access fell back: every state but granted, and no
  // access row at all, refuses every write and reports canPost false.
  for (const state of ["pending", "failed", "revoke", "retained", null]) {
    if (state) await db.update(repositoryGrants).set({ state }).where(grant);
    else await db.delete(repositoryGrants).where(grant);
    assert.equal(await canPost(), false, `canPost with ${state}`);
    for (const write of writes)
      await assert.rejects(
        write(),
        (error) =>
          error.code === "repository_access_pending" && error.status === 403,
      );
    if (!state)
      await db.insert(repositoryGrants).values({
        projectId,
        memberId: waiting.id,
        login: "Walt",
        state: "granted",
      });
  }

  // Once access is granted the same writes go through.
  await db.update(repositoryGrants).set({ state: "granted" }).where(grant);
  assert.equal(await canPost(), true);
  for (const write of writes) await write();
});
