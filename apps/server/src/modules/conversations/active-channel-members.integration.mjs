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
import { projectMembers, projects } from "@work-system/db/schema/projects";
import { eq } from "drizzle-orm";
import { makeRegistry } from "../../commands.ts";
import { context } from "../../context.ts";
import { ensureDefaultChannel } from "./channels.ts";

test("channel rosters and directory counts follow deactivation and reactivation without losing history", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "active-channel-members-"));
  const { db, close } = await openDatabase(dir);
  t.after(async () => {
    await close();
    await rm(dir, { recursive: true, force: true });
  });
  const registry = makeRegistry();
  const [{ id: workspaceId }] = await db
    .insert(workspaces)
    .values({ name: "Roster" })
    .returning();
  const projectId = randomUUID();
  await db.insert(projects).values({
    id: projectId,
    workspaceId,
    identifier: "APP",
    name: "App",
    repository: "fixture/app",
    repositoryId: "app",
    defaultBranch: "main",
    visibility: "private",
  });
  async function person(name, role) {
    const memberId = randomUUID();
    const actor = { memberId, workspaceId, role };
    await db
      .insert(user)
      .values({ id: memberId, name, email: `${name}@example.test` });
    await db.insert(members).values({ id: memberId, workspaceId, role });
    await db
      .insert(projectMembers)
      .values({ projectId, userId: memberId, role });
    const run = (command, input = {}) =>
      db.transaction((tx) =>
        registry.commands.get(command).run(input, context(tx, actor)),
      );
    return { actor, run };
  }
  const owner = await person("Alex", "owner");
  const peer = await person("Robin", "member");
  const memberId = peer.actor.memberId;
  const ids = [owner.actor.memberId, memberId];
  // No repository grants are needed to count existing participants.
  const rooms = await db.transaction(async (tx) => {
    const ctx = context(tx, owner.actor);
    return [
      await ensureDefaultChannel(ctx, null, ids),
      await ensureDefaultChannel(ctx, projectId, ids),
    ];
  });
  const solo = await peer.run("channel.create", { name: "Solo" });
  const dm = await owner.run("dm.open", { memberId });
  const post = await peer.run("thread.create", {
    channelId: rooms[0].id,
    body: "Keep this note",
  });
  const names = (people) => people.map((person) => person.name);
  async function check(active) {
    const expected = active ? ["Alex", "Robin"] : ["Alex"];
    const directory = await owner.run("channel.list");
    const search = await owner.run("search.channels", { query: "general" });
    assert.equal(search.count, 2);
    for (const { id: channelId } of rooms) {
      const detail = await owner.run("channel.get", { channelId });
      const list = await owner.run("channel.listMembers", { channelId });
      assert.deepEqual(names(detail.participants), expected);
      assert.deepEqual(names(list), expected);
      assert.equal(detail.memberCount, expected.length);
      for (const rows of [directory, search.results])
        assert.equal(
          rows.find((row) => row.id === channelId)?.memberCount,
          expected.length,
        );
    }
    assert.equal(
      directory.find((row) => row.id === solo.id)?.memberCount,
      active ? 1 : 0,
    );
    for (const command of ["projects.browse", "projects.directory"]) {
      const result = await owner.run(command);
      assert.equal(result.projects[0].memberCount, expected.length);
      assert.equal(result.projects[0].defaultChannelId, rooms[1].id);
    }
    const people = await owner.run("search.members", { query: "Robin" });
    assert.deepEqual(names(people.members), active ? ["Robin"] : []);
    const direct = await owner.run("channel.get", { channelId: dm.id });
    assert.equal(direct.canPost, active);
    assert.equal(direct.name, active ? "Robin" : "Robin (deactivated)");
    assert.deepEqual(names(direct.participants), ["Alex", "Robin"]);
    assert.deepEqual(
      names(await owner.run("channel.mentionable", { channelId: dm.id })),
      expected,
    );
  }

  await check(true);
  await owner.run("member.deactivate", { memberId });
  await check(false);
  const changed = await owner.run("channel.update", {
    channelId: rooms[0].id,
    description: "Workspace news",
  });
  assert.equal(changed.memberCount, 1);
  const inactive = await owner.run("member.list", { status: "deactivated" });
  assert.deepEqual(names(inactive.members), ["Robin"]);
  const history = await owner.run("search.threads", {
    query: "Keep this note",
    author: memberId,
  });
  assert.equal(history.results[0].id, post.id);
  assert.equal(history.results[0].authorName, "Robin");
  await assert.rejects(
    owner.run("thread.create", { channelId: dm.id, body: "No delivery" }),
    { code: "forbidden" },
  );
  await owner.run("member.reactivate", { memberId });
  await check(true);
  const updates = await db
    .select({ payload: events.payload, audience: events.audience })
    .from(events)
    .where(eq(events.type, "member.updated"))
    .orderBy(events.sequence);
  assert.deepEqual(
    updates.map(({ payload, audience }) => [
      payload.id,
      payload.active,
      audience.type,
    ]),
    [
      [memberId, false, "workspace"],
      [memberId, true, "workspace"],
    ],
  );
});
