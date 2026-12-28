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
import { channelMembers } from "@work-system/db/schema/conversations";
import {
  projectMembers,
  projects,
  repositoryGrants,
} from "@work-system/db/schema/projects";
import { takesTwoSteps } from "@work-system/protocol/agent-runs";
import { and, eq, gt, inArray } from "drizzle-orm";
import { makeRegistry } from "../../commands.js";
import { context } from "../../context.js";
import { lockProjectChannels } from "./folder-main.js";

async function fixture(t) {
  const directory = await mkdtemp(join(tmpdir(), "ws-channel-lifecycle-"));
  const { db, close } = await openDatabase(directory);
  t.after(async () => {
    await close();
    await rm(directory, { recursive: true, force: true });
  });

  const [workspace] = await db
    .insert(workspaces)
    .values({ name: "Channel Lifecycle" })
    .returning();
  const workspaceId = workspace.id;
  const projectId = randomUUID();
  await db.insert(projects).values({
    id: projectId,
    workspaceId,
    name: "Docs",
    identifier: "DOC",
    repository: "fixture/docs",
    repositoryId: "docs-fixture",
    defaultBranch: "main",
    visibility: "public",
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
      actor,
      run: (command, input = {}) =>
        db.transaction((tx) =>
          registry.commands.get(command).run(input, context(tx, actor)),
        ),
      within: (tx, command, input = {}) =>
        registry.commands.get(command).run(input, context(tx, actor)),
    };
  }
  return { db, workspaceId, projectId, member };
}

test("channel managers archive, restore and move channels and project owners choose the folder's main channel (01 C-10, C-26, C-27, D-37)", async (t) => {
  const { db, workspaceId, projectId, member } = await fixture(t);
  const fails = (promise, code) =>
    assert.rejects(promise, (error) => error.code === code);
  const sequence = async () =>
    (
      await db
        .select({ sequence: workspaces.sequence })
        .from(workspaces)
        .where(eq(workspaces.id, workspaceId))
    )[0].sequence;
  const updatedSince = async (after) =>
    (
      await db
        .select({ payload: events.payload })
        .from(events)
        .where(
          and(
            eq(events.workspaceId, workspaceId),
            gt(events.sequence, after),
            inArray(events.type, ["channel.updated"]),
          ),
        )
        .orderBy(events.sequence)
    ).map((row) => row.payload.channelId);
  const isMain = async (viewer, channel) =>
    (await viewer.run("channel.get", { channelId: channel.id })).isMain;
  const participants = async (channelId) =>
    (
      await db
        .select({ id: channelMembers.userId, at: channelMembers.lastReadAt })
        .from(channelMembers)
        .where(eq(channelMembers.channelId, channelId))
    )
      .map((row) => `${row.id}@${new Date(row.at).toISOString()}`)
      .sort();

  // Workspace and project roles are set apart on purpose (D-22).
  const owner = await member("Olivia", "member", "owner");
  const projectAdmin = await member("Pia", "member", "admin");
  const maker = await member("Mason", "member", "member");
  const plain = await member("Paul", "member", "member");
  const wsAdmin = await member("Wendy", "admin", "member");

  const general = await owner.run("channel.create", {
    name: "general-docs",
    projectId,
  });
  const docs = await maker.run("channel.create", {
    name: "문서",
    projectId,
    folderPath: "docs",
  });
  const translation = await maker.run("channel.create", {
    name: "번역",
    projectId,
    folderPath: "docs",
  });
  await plain.run("channel.join", { channelId: translation.id });
  assert.equal(await isMain(plain, docs), true);
  assert.equal(await isMain(plain, translation), false);

  // Set as main channel: the project's owners and admins only (C-26, D-22).
  // A channel's creator and a workspace Admin can't.
  for (const who of [plain, maker, wsAdmin])
    await fails(
      who.run("channel.setMain", { channelId: translation.id }),
      "forbidden",
    );
  let before = await sequence();
  const chosen = await owner.run("channel.setMain", {
    channelId: translation.id,
  });
  assert.equal(chosen.isMain, true);
  assert.equal(await isMain(plain, docs), false);
  assert.deepEqual(await updatedSince(before), [translation.id, docs.id]);
  before = await sequence();
  await projectAdmin.run("channel.setMain", { channelId: translation.id });
  assert.deepEqual(await updatedSince(before), [], "already main");

  // Archive: channel managers only. The main channel hands the folder to the
  // earliest created channel left (C-10, C-26).
  await plain.run("channel.markRead", { channelId: translation.id });
  await fails(
    plain.run("channel.archive", { channelId: translation.id }),
    "forbidden",
  );
  assert.equal(takesTwoSteps("channel.archive", {}), true);
  assert.equal(takesTwoSteps("channel.unarchive", {}), false);
  before = await sequence();
  const archived = await maker.run("channel.archive", {
    channelId: translation.id,
  });
  assert.equal(archived.archived, true);
  assert.equal(archived.isMain, false);
  assert.equal(await isMain(plain, docs), true);
  assert.deepEqual(await updatedSince(before), [translation.id, docs.id]);
  before = await sequence();
  await maker.run("channel.archive", { channelId: translation.id });
  assert.deepEqual(await updatedSince(before), [], "already archived");
  const listed = (await plain.run("channel.list", {})).map(({ id }) => id);
  assert.ok(!listed.includes(translation.id), "gone from the sidebar");
  const directory = await plain.run("channel.list", { archived: true });
  const archiveTime = directory.find(
    ({ id }) => id === translation.id,
  )?.archivedAt;
  assert.ok(archiveTime, "the archived room has a recorded archive time");
  assert.equal(new Date(archiveTime).toISOString(), archiveTime);
  assert.equal(archived.archivedAt, archiveTime);
  const archivedDetails = await plain.run("channel.get", {
    channelId: translation.id,
  });
  assert.equal(archivedDetails.archivedAt, archiveTime);
  assert.ok(
    directory
      .filter((room) => !room.archived)
      .every((room) => !Object.hasOwn(room, "archivedAt")),
  );

  // In an archived channel, account-only actions go on and changes are
  // refused (C-10, D-37).
  await plain.run("channel.markRead", { channelId: translation.id });
  await plain.run("channel.setNotificationLevel", {
    channelId: translation.id,
    level: "mentions",
  });
  await plain.run("channel.setNotificationLevel", {
    channelId: translation.id,
    level: "all",
  });
  await fails(
    plain.run("thread.create", {
      channelId: translation.id,
      body: "Still here?",
      visibility: "public",
    }),
    "forbidden",
  );
  await fails(
    wsAdmin.run("channel.join", { channelId: translation.id }),
    "forbidden",
  );
  await fails(
    maker.run("channel.update", { channelId: translation.id, name: "Old" }),
    "forbidden",
  );
  await fails(
    maker.run("channel.addMembers", {
      channelId: translation.id,
      memberIds: [wsAdmin.id],
    }),
    "forbidden",
  );
  await fails(
    maker.run("channel.move", { channelId: translation.id, folderPath: "x" }),
    "forbidden",
  );
  await fails(
    owner.run("channel.setMain", { channelId: translation.id }),
    "forbidden",
  );

  // With every channel of a folder archived the folder has no main channel. A
  // channel restored there becomes main; one restored next to a main channel
  // doesn't, even when it is older (C-26, D-40).
  await maker.run("channel.archive", { channelId: docs.id });
  assert.equal(await isMain(plain, docs), false);
  const readBefore = await participants(translation.id);
  before = await sequence();
  const restored = await maker.run("channel.unarchive", {
    channelId: translation.id,
  });
  assert.equal(restored.archived, false);
  assert.equal(restored.isMain, true);
  assert.equal(Object.hasOwn(restored, "archivedAt"), false);
  const activeDetails = await plain.run("channel.get", {
    channelId: restored.id,
  });
  assert.equal(Object.hasOwn(activeDetails, "archivedAt"), false);
  const activeInDirectory = (
    await plain.run("channel.list", { archived: true })
  ).find(({ id }) => id === restored.id);
  assert.ok(activeInDirectory);
  assert.equal(Object.hasOwn(activeInDirectory, "archivedAt"), false);
  assert.deepEqual(await updatedSince(before), [translation.id]);
  assert.deepEqual(
    await participants(translation.id),
    readBefore,
    "participants and read positions come back as they were",
  );
  await projectAdmin.run("channel.unarchive", { channelId: docs.id });
  assert.equal(await isMain(plain, docs), false);
  assert.equal(await isMain(plain, translation), true);
  before = await sequence();
  await maker.run("channel.unarchive", { channelId: docs.id });
  assert.deepEqual(await updatedSince(before), [], "already restored");

  // Move to folder: channel managers only (C-27). The main channel moving out
  // hands its folder on, and a channel moving into an empty folder becomes its
  // main channel. A folder with a main channel keeps it.
  await fails(
    plain.run("channel.move", { channelId: translation.id, folderPath: "" }),
    "forbidden",
  );
  before = await sequence();
  const moved = await maker.run("channel.move", {
    channelId: translation.id,
    folderPath: "",
  });
  assert.equal(moved.folderPath, "");
  assert.equal(moved.isMain, false);
  assert.equal(await isMain(plain, general), true);
  assert.equal(await isMain(plain, docs), true);
  assert.deepEqual(await updatedSince(before), [translation.id, docs.id]);
  const api = await maker.run("channel.move", {
    channelId: docs.id,
    folderPath: "docs/api",
  });
  assert.equal(api.isMain, true, "an empty folder takes the channel as main");
  before = await sequence();
  await maker.run("channel.move", {
    channelId: docs.id,
    folderPath: "docs/api",
  });
  assert.deepEqual(await updatedSince(before), [], "same folder");
  await fails(
    maker.run("channel.move", { channelId: docs.id, folderPath: "../out" }),
    "invalid_input",
  );

  // Workspace channels: the creator and the workspace Owner and Admins (C-09).
  const ops = await maker.run("channel.create", { name: "Ops" });
  await fails(plain.run("channel.archive", { channelId: ops.id }), "forbidden");
  assert.equal(
    (await wsAdmin.run("channel.archive", { channelId: ops.id })).archived,
    true,
  );
  assert.equal(
    (await maker.run("channel.unarchive", { channelId: ops.id })).archived,
    false,
  );
  await fails(
    maker.run("channel.move", { channelId: ops.id, folderPath: "docs" }),
    "invalid_input",
  );
  await fails(
    owner.run("channel.setMain", { channelId: ops.id }),
    "invalid_input",
  );
  const dm = await plain.run("dm.open", { memberId: maker.id });
  await fails(
    plain.run("channel.archive", { channelId: dm.id }),
    "invalid_input",
  );

  // An archived project's channels only read, but the read position and the
  // notification level stay the member's (D-37). Restoring, moving and
  // choosing the main channel are changes too.
  await maker.run("channel.archive", { channelId: docs.id });
  // A file comment pane counts anyone who can read it (C-02).
  const readme = { projectId, path: "README.md" };
  const pane = await maker.run("fileChannel.ensure", readme);
  await maker.run("thread.create", {
    channelId: pane.channelId,
    file: readme,
    body: "File comment",
  });
  await db
    .update(projects)
    .set({ archived: true })
    .where(eq(projects.id, projectId));
  await fails(
    maker.run("channel.archive", { channelId: translation.id }),
    "project_archived",
  );
  await fails(
    owner.run("channel.setMain", { channelId: general.id }),
    "project_archived",
  );
  await fails(
    maker.run("channel.unarchive", { channelId: docs.id }),
    "project_archived",
  );
  await fails(
    maker.run("channel.move", {
      channelId: translation.id,
      folderPath: "docs",
    }),
    "project_archived",
  );
  await plain.run("channel.markRead", { channelId: translation.id });
  await plain.run("channel.setNotificationLevel", {
    channelId: translation.id,
    level: "muted",
  });
  await plain.run("channel.markRead", { channelId: pane.channelId });
  // 05 UR-11: file comment channels have no channel notification level.
  await fails(
    plain.run("channel.setNotificationLevel", {
      channelId: pane.channelId,
      level: "muted",
    }),
    "invalid_input",
  );
  await fails(
    plain.run("thread.create", {
      channelId: pane.channelId,
      file: readme,
      body: "Another comment",
    }),
    "project_archived",
  );
});

const delay = (ms) => new Promise((done) => setTimeout(done, ms));

// storeFolderMain updates other channels' rows in a folder. Every folder change
// takes the project lock before any channel row, so a command that holds the
// project and goes on to a channel row is never waited on by a command that
// locked that row first (40P01). A command that read a channel's folder before
// another command moved it still takes the one project lock, never a second
// folder lock while holding the first.
test("crossing folder changes take the project before the channel row and don't deadlock (01 C-26, C-27)", async (t) => {
  const { db, projectId, member } = await fixture(t);
  const owner = await member("Olivia", "member", "owner");
  const create = (name, folderPath) =>
    owner.run("channel.create", { name, projectId, folderPath });
  const isMain = async (channel) =>
    (await owner.run("channel.get", { channelId: channel.id })).isMain;
  const folderOf = async (channel) =>
    (await owner.run("channel.get", { channelId: channel.id })).folderPath;

  // Runs `started` in a transaction and resolves once it has run, before any
  // other call starts. `command` runs in the same transaction 400 ms later,
  // then it commits; `done` settles with it.
  async function holding(started, command, input) {
    let ready;
    const held = new Promise((resolve) => {
      ready = resolve;
    });
    const done = db.transaction(async (tx) => {
      await started(tx);
      ready();
      await delay(400);
      return command ? owner.within(tx, command, input) : undefined;
    });
    await Promise.race([held, done]);
    return { done };
  }
  // Takes the project lock first, as the command itself does.
  const afterProject = (command, input) =>
    holding(
      (tx) => lockProjectChannels(context(tx, owner.actor), projectId),
      command,
      input,
    );
  async function allSucceed(...calls) {
    const results = await Promise.allSettled(calls);
    for (const result of results)
      assert.equal(
        result.status,
        "fulfilled",
        String(result.reason?.cause?.code ?? result.reason?.code),
      );
  }

  // Archiving the main channel X hands the folder to Y while Y is chosen.
  const x = await create("x", "notes");
  const y = await create("y", "notes");
  assert.equal(await isMain(x), true);
  const choosing = await afterProject("channel.setMain", { channelId: y.id });
  await allSucceed(
    choosing.done,
    owner.run("channel.archive", { channelId: x.id }),
  );
  assert.equal(await isMain(y), true);

  // Two main channels move into each other's folder.
  const p = await create("p", "a");
  const left = await create("left", "a");
  const q = await create("q", "b");
  const moving = await afterProject("channel.move", {
    channelId: p.id,
    folderPath: "b",
  });
  await allSucceed(
    moving.done,
    owner.run("channel.move", { channelId: q.id, folderPath: "a" }),
  );
  assert.equal(await isMain(left), true, "a keeps the channel left behind");
  assert.equal(await isMain(p), true, "b passes to p once q left");
  assert.equal(await isMain(q), false, "a already had a main channel");

  // While M moves from d to c uncommitted, archiving M still reads it in d and
  // moving N from c to d reads c. Both run once the move commits.
  const m = await create("m", "d");
  const n = await create("n", "c");
  const movingM = await holding((tx) =>
    owner.within(tx, "channel.move", { channelId: m.id, folderPath: "c" }),
  );
  await allSucceed(
    movingM.done,
    owner.run("channel.archive", { channelId: m.id }),
    owner.run("channel.move", { channelId: n.id, folderPath: "d" }),
  );
  assert.equal(await folderOf(m), "c");
  assert.equal(
    (await owner.run("channel.get", { channelId: m.id })).archived,
    true,
  );
  assert.equal(await folderOf(n), "d");
});

// The lifecycle commands hold the channel row until their events are written.
// They take it "for no key update", so a transaction that has already written
// an event and then posts in the channel (its foreign-key check locks the
// channel row "for key share") doesn't wait on them while they wait on its
// event row (40P01). Recording a sub-channel event to a parent channel checks
// the parent the same way (01 C-23).
test("posting in a channel while it is archived doesn't deadlock (01 C-10)", async (t) => {
  const { db, projectId, member } = await fixture(t);
  const owner = await member("Olivia", "member", "owner");
  const notes = await owner.run("channel.create", {
    name: "notes",
    projectId,
    folderPath: "notes",
  });
  const topic = await owner.run("thread.create", {
    channelId: notes.id,
    body: "Topic",
  });
  let ready;
  const held = new Promise((resolve) => {
    ready = resolve;
  });
  const posting = db.transaction(async (tx) => {
    await owner.within(tx, "reaction.add", { threadId: topic.id, emoji: "👍" });
    ready();
    await delay(400);
    return owner.within(tx, "thread.create", {
      channelId: notes.id,
      body: "Last word",
    });
  });
  await held;
  const results = await Promise.allSettled([
    posting,
    owner.run("channel.archive", { channelId: notes.id }),
  ]);
  for (const result of results)
    assert.equal(
      result.status,
      "fulfilled",
      String(result.reason?.cause?.code ?? result.reason?.code),
    );
  assert.equal(
    (await owner.run("channel.get", { channelId: notes.id })).archived,
    true,
  );
});
