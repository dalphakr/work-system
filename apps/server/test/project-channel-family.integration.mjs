import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openDatabase } from "@work-system/db/connection";
import { models, workspaces } from "@work-system/db/schema/account";
import {
  projectMembers,
  projects,
  repositoryGrants,
} from "@work-system/db/schema/projects";
import { makeRegistry } from "../src/commands.ts";
import { listenToCommands } from "./command-http.fixture.mjs";
import { signup } from "./directory-session.fixture.mjs";

test("channel.get follows a new folder main at all depths without moving posts, events or personal display settings", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "channel-family-"));
  const host = await openDatabase(dir);
  t.after(async () => {
    await host.close();
    await rm(dir, { recursive: true, force: true });
  });
  const db = host.db,
    secret = randomBytes(32).toString("hex");
  const [{ id: workspaceId }] = await db
    .insert(workspaces)
    .values({ name: "Family" })
    .returning();
  const a = await signup(host, "Owner", workspaceId, secret),
    b = await signup(host, "Reader", workspaceId, secret);
  const projectId = randomUUID();
  await db.insert(projects).values({
    id: projectId,
    workspaceId,
    name: "Hierarchy",
    identifier: "HR",
    repository: "fixture/project",
    repositoryId: "1",
    defaultBranch: "main",
    visibility: "private",
  });
  for (const [who, role] of [
    [a, "owner"],
    [b, "member"],
  ]) {
    await db.insert(projectMembers).values({ projectId, userId: who.id, role });
    await db
      .insert(repositoryGrants)
      .values({ projectId, memberId: who.id, login: role, state: "granted" });
  }
  await db.insert(models).values({
    workspaceId,
    creatorId: a.id,
    modelId: "fixture",
    alias: "Fixture",
    baseUrl: "http://localhost",
    secret: "",
    keyLast4: "",
  });
  const { invoke } = await listenToCommands(t, db, makeRegistry(), secret);
  const create = (name, folderPath) =>
    invoke(a, "channel.create", { projectId, name, folderPath });
  const main = await create("First", ""),
    next = await create("Second", "");
  const docs = await create("Docs", "docs"),
    deep = await create("Deep", "docs/api/v1");
  const post = (c, body) =>
    invoke(a, "thread.create", { channelId: c.id, body });
  const get = (who, c) => invoke(who, "channel.get", { channelId: c.id });
  const events = async (who, c) =>
    (
      await invoke(who, "thread.listInChannel", {
        channelId: c.id,
        subChannels: "events",
      })
    ).events.map((e) => e.threadId);
  const ids = (rows) => rows.map((row) => row.id);
  // A file comment channel only becomes readable to someone who can read one of its posts.
  const file = { projectId, path: "docs/notes.md" };
  const { channelId: fileId } = await invoke(a, "fileChannel.ensure", file);
  const before = await post(deep, "Before change");
  const kept = await post(main, "Original main post");
  for (const who of [a, b]) {
    assert.deepEqual(ids((await get(who, main)).projectFamily.children), [
      deep.id,
      docs.id,
    ]);
    assert.deepEqual(ids((await get(who, deep)).projectFamily.parents), [
      docs.id,
      main.id,
    ]);
  }
  await assert.rejects(invoke(b, "channel.setMain", { channelId: next.id }), {
    status: 403,
  });
  await invoke(a, "channel.setMain", { channelId: next.id });
  const after = await post(deep, "After change");
  await invoke(a, "channel.setSubChannelDisplay", {
    channelId: next.id,
    mode: "threads",
  });
  for (const who of [a, b]) {
    const former = await get(who, main),
      current = await get(who, next);
    assert.equal(former.isMain, false);
    assert.deepEqual(former.projectFamily.children, []);
    assert.equal(current.isMain, true);
    assert.deepEqual(ids(current.projectFamily.children), [deep.id, docs.id]);
    assert.deepEqual(ids((await get(who, deep)).projectFamily.parents), [
      docs.id,
      next.id,
    ]);
    assert.equal(current.subChannelDisplay, who === a ? "threads" : "events");
    assert.deepEqual(await events(who, main), [before.id]);
    assert.deepEqual(await events(who, next), [after.id]);
    assert.equal(
      (await invoke(who, "thread.get", { threadId: kept.id })).thread.channelId,
      main.id,
    );
  }
  await invoke(a, "thread.create", {
    channelId: fileId,
    body: "Private note",
    visibility: "private",
    file,
  });
  assert.ok(ids((await get(a, next)).projectFamily.children).includes(fileId));
  assert.ok(!ids((await get(b, next)).projectFamily.children).includes(fileId));
});
