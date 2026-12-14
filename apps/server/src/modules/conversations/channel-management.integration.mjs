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
import { channelMembers, channels } from "@work-system/db/schema/conversations";
import {
  projectMembers,
  projects,
  repositoryGrants,
} from "@work-system/db/schema/projects";
import { and, eq, gt, inArray } from "drizzle-orm";
import { makeRegistry } from "../../commands.js";
import { context } from "../../context.js";

test("channel managers rename channels, participants add eligible people and anyone who can see a channel lists its participants (01 C-05, C-08, C-09, C-10)", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "ws-channel-manage-"));
  const { db, close } = await openDatabase(directory);
  t.after(async () => {
    await close();
    await rm(directory, { recursive: true, force: true });
  });

  const [workspace] = await db
    .insert(workspaces)
    .values({ name: "Channel Management" })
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
  async function member(name, role, projectRole) {
    const memberId = randomUUID();
    const actor = { memberId, workspaceId, role };
    await db.insert(user).values({
      id: memberId,
      name,
      email: `${name.toLowerCase()}@example.test`,
    });
    await db.insert(members).values({ id: memberId, workspaceId, role });
    if (projectRole) {
      await db
        .insert(projectMembers)
        .values({ projectId, userId: memberId, role: projectRole });
      await db
        .insert(repositoryGrants)
        .values({ projectId, memberId, login: name, state: "granted" });
    }
    return {
      id: memberId,
      run: (command, input = {}) =>
        db.transaction((tx) =>
          registry.commands.get(command).run(input, context(tx, actor)),
        ),
    };
  }
  const fails = (promise, code) =>
    assert.rejects(promise, (error) => error.code === code);
  const sequence = async () =>
    (
      await db
        .select({ sequence: workspaces.sequence })
        .from(workspaces)
        .where(eq(workspaces.id, workspaceId))
    )[0].sequence;
  const eventsSince = (after, types) =>
    db
      .select({ type: events.type, payload: events.payload })
      .from(events)
      .where(
        and(
          eq(events.workspaceId, workspaceId),
          gt(events.sequence, after),
          inArray(events.type, types),
        ),
      );
  const joined = async (channelId) =>
    (
      await db
        .select({ id: channelMembers.userId })
        .from(channelMembers)
        .where(eq(channelMembers.channelId, channelId))
    )
      .map((row) => row.id)
      .sort();

  // Workspace roles and project roles are set apart on purpose (C-09).
  const wsAdmin = await member("Wendy", "admin", "member");
  const owner = await member("Olivia", "member", "owner");
  const maker = await member("Mason", "member", "member");
  const plain = await member("Paul", "member", "member");
  const later = await member("Lena", "member", "member");
  const outsider = await member("Oscar", "member", null);
  const gone = await member("Gina", "member", "member");
  // A project member whose repository access is still pending (02 P-06).
  const waiting = await member("Walt", "member", "member");
  await db
    .update(repositoryGrants)
    .set({ state: "pending" })
    .where(
      and(
        eq(repositoryGrants.projectId, projectId),
        eq(repositoryGrants.memberId, waiting.id),
      ),
    );
  await db
    .update(members)
    .set({ active: false })
    .where(eq(members.id, gone.id));

  // Workspace channel: its creator and the workspace Owner and Admins manage it.
  const ops = await maker.run("channel.create", { name: "Ops" });
  await plain.run("channel.join", { channelId: ops.id });
  const canManage = async (who, channelId) =>
    (await who.run("channel.get", { channelId })).canManage;
  assert.deepEqual(
    [
      await canManage(maker, ops.id),
      await canManage(wsAdmin, ops.id),
      await canManage(plain, ops.id),
    ],
    [true, true, false],
  );
  await fails(
    plain.run("channel.update", { channelId: ops.id, name: "Mine" }),
    "forbidden",
  );
  const before = await sequence();
  assert.equal(
    (
      await wsAdmin.run("channel.update", {
        channelId: ops.id,
        name: "Operations",
      })
    ).name,
    "Operations",
  );
  assert.deepEqual(await eventsSince(before, ["channel.updated"]), [
    { type: "channel.updated", payload: { channelId: ops.id } },
  ]);
  const updated = await maker.run("channel.update", {
    channelId: ops.id,
    description: "Runbooks and incidents",
  });
  assert.equal(updated.name, "Operations");
  assert.equal(updated.description, "Runbooks and incidents");
  // A change of case on its own name is fine.
  assert.equal(
    (
      await maker.run("channel.update", {
        channelId: ops.id,
        name: "operations",
      })
    ).name,
    "operations",
  );
  await fails(
    maker.run("channel.update", { channelId: ops.id, name: "" }),
    "invalid_input",
  );

  // Names don't repeat ignoring case, archived channels included (C-05).
  await maker.run("channel.create", { name: "News" });
  const old = await maker.run("channel.create", { name: "Old Room" });
  await db
    .update(channels)
    .set({ archived: true })
    .where(eq(channels.id, old.id));
  for (const name of ["NEWS", "old room"])
    await assert.rejects(
      maker.run("channel.update", { channelId: ops.id, name }),
      (error) =>
        error.code === "name_taken" &&
        error.status === 409 &&
        error.message === "A channel with this name already exists.",
    );
  // An archived channel only reads, for its managers too (C-10).
  assert.equal(await canManage(maker, old.id), true);
  await fails(
    maker.run("channel.update", { channelId: old.id, name: "Older" }),
    "forbidden",
  );
  await fails(
    maker.run("channel.addMembers", {
      channelId: old.id,
      memberIds: [plain.id],
    }),
    "forbidden",
  );
  // A project channel may share a workspace channel's name.
  const projectNews = await maker.run("channel.create", {
    name: "news",
    projectId,
  });
  assert.equal(projectNews.name, "news");

  // Project channel: its creator while in the project, and the project's owner
  // and admins. A workspace Admin with a member role in the project can't.
  const design = await maker.run("channel.create", {
    name: "Design",
    projectId,
  });
  await plain.run("channel.join", { channelId: design.id });
  await wsAdmin.run("channel.join", { channelId: design.id });
  assert.deepEqual(
    [
      await canManage(maker, design.id),
      await canManage(owner, design.id),
      await canManage(wsAdmin, design.id),
      await canManage(plain, design.id),
    ],
    [true, true, false, false],
  );
  for (const who of [plain, wsAdmin])
    await fails(
      who.run("channel.update", { channelId: design.id, name: "Mine" }),
      "forbidden",
    );
  assert.equal(
    (
      await owner.run("channel.update", {
        channelId: design.id,
        name: "Design Review",
      })
    ).name,
    "Design Review",
  );
  await fails(
    owner.run("channel.update", { channelId: design.id, name: "NEWS" }),
    "name_taken",
  );
  assert.equal(
    (
      await maker.run("channel.update", {
        channelId: design.id,
        description: "UI",
      })
    ).description,
    "UI",
  );
  // A creator who left the project no longer manages its channel. In a public
  // project they still see it.
  await db
    .delete(projectMembers)
    .where(
      and(
        eq(projectMembers.projectId, projectId),
        eq(projectMembers.userId, maker.id),
      ),
    );
  await fails(
    maker.run("channel.update", { channelId: design.id, name: "Back" }),
    "not_found",
  );
  await db
    .update(projects)
    .set({ visibility: "public" })
    .where(eq(projects.id, projectId));
  await fails(
    maker.run("channel.update", { channelId: design.id, name: "Back" }),
    "forbidden",
  );
  await db
    .update(projects)
    .set({ visibility: "private" })
    .where(eq(projects.id, projectId));
  await db
    .insert(projectMembers)
    .values({ projectId, userId: maker.id, role: "member" });

  // Adding people: one who may not join turns the whole request away and comes
  // back in details.memberIds (C-08). Outside a private project counts, and so
  // does a project member whose repository access is pending (02 P-06).
  await assert.rejects(
    plain.run("channel.addMembers", {
      channelId: design.id,
      memberIds: [later.id, outsider.id, waiting.id, gone.id],
    }),
    (error) =>
      error.code === "member_unavailable" &&
      error.status === 409 &&
      JSON.stringify(error.httpDetails) ===
        JSON.stringify({ memberIds: [outsider.id, waiting.id, gone.id] }),
  );
  assert.deepEqual(
    await joined(design.id),
    [maker.id, plain.id, wsAdmin.id].sort(),
  );
  await fails(
    plain.run("channel.addMembers", {
      channelId: design.id,
      memberIds: [later.id],
      share_history: true,
    }),
    "invalid_input",
  );
  await fails(
    plain.run("channel.addMembers", {
      channelId: design.id,
      memberIds: [later.id, later.id],
    }),
    "invalid_input",
  );
  // Only participants add people.
  await fails(
    owner.run("channel.addMembers", {
      channelId: design.id,
      memberIds: [later.id],
    }),
    "forbidden",
  );
  const beforeAdd = await sequence();
  const added = await plain.run("channel.addMembers", {
    channelId: design.id,
    memberIds: [later.id],
  });
  assert.equal(added.memberCount, 4);
  assert.deepEqual(await eventsSince(beforeAdd, ["channel.memberJoined"]), [
    { type: "channel.memberJoined", payload: { channelId: design.id } },
  ]);
  const laterView = await later.run("channel.get", { channelId: design.id });
  assert.equal(laterView.joined, true);
  assert.ok(laterView.lastReadAt, "the added time is where reading starts");
  assert.ok(
    (await later.run("channel.list", { joinedOnly: true })).some(
      ({ id }) => id === design.id,
    ),
  );
  // Someone already in the channel stays as they are, without another event.
  const beforeAgain = await sequence();
  await plain.run("channel.addMembers", {
    channelId: design.id,
    memberIds: [later.id],
  });
  assert.deepEqual(
    await eventsSince(beforeAgain, ["channel.memberJoined"]),
    [],
  );
  // In a workspace channel everyone active may join.
  await maker.run("channel.addMembers", {
    channelId: ops.id,
    memberIds: [outsider.id],
  });
  await fails(
    maker.run("channel.addMembers", {
      channelId: ops.id,
      memberIds: [gone.id],
    }),
    "member_unavailable",
  );

  // Participants by name, for anyone who can see the channel.
  const list = await outsider.run("channel.listMembers", { channelId: ops.id });
  assert.deepEqual(
    list.map((person) => person.name),
    ["Mason", "Oscar", "Paul"],
  );
  assert.deepEqual(list[0], {
    id: maker.id,
    name: "Mason",
    email: "mason@example.test",
    avatar: null,
    active: true,
  });
  await fails(
    outsider.run("channel.listMembers", { channelId: design.id }),
    "not_found",
  );
  assert.deepEqual(
    (await owner.run("channel.listMembers", { channelId: design.id })).map(
      (person) => person.name,
    ),
    ["Lena", "Mason", "Paul", "Wendy"],
  );

  // An archived project's channels only read (C-10).
  await db
    .update(projects)
    .set({ archived: true })
    .where(eq(projects.id, projectId));
  assert.equal(await canManage(owner, design.id), false);
  await fails(
    owner.run("channel.update", { channelId: design.id, name: "Archived" }),
    "project_archived",
  );
  await fails(
    plain.run("channel.addMembers", {
      channelId: design.id,
      memberIds: [maker.id],
    }),
    "project_archived",
  );
  assert.equal(
    (await owner.run("channel.listMembers", { channelId: design.id })).length,
    4,
  );

  // A 1:1 DM still takes neither command.
  const dm = await plain.run("dm.open", { memberId: later.id });
  assert.equal(await canManage(plain, dm.id), false);
  const group = await plain.run("dm.createGroup", {
    memberIds: [later.id, maker.id],
  });
  assert.equal(await canManage(later, group.id), true);
  await fails(
    plain.run("channel.update", { channelId: dm.id, name: "Pair" }),
    "invalid_input",
  );
  await fails(
    plain.run("channel.addMembers", {
      channelId: dm.id,
      memberIds: [maker.id],
      share_history: true,
    }),
    "invalid_input",
  );
});
