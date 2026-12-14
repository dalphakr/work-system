import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openDatabase } from "@work-system/db/connection";
import { members, user, workspaces } from "@work-system/db/schema/account";
import { channels } from "@work-system/db/schema/conversations";
import {
  projectMembers,
  projects,
  repositoryGrants,
} from "@work-system/db/schema/projects";
import { eq } from "drizzle-orm";
import { makeRegistry } from "../../commands.js";
import { context } from "../../context.js";
import { ensureDefaultChannel } from "./channels.ts";

test("project channel views and file parents agree on the main channel in each folder", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "ws-folder-main-"));
  const { db, close } = await openDatabase(directory);
  t.after(async () => {
    await close();
    await rm(directory, { recursive: true, force: true });
  });
  const [workspace] = await db
    .insert(workspaces)
    .values({ name: "Folder fixture" })
    .returning();
  const workspaceId = workspace.id;
  const projectId = randomUUID();
  await db.insert(projects).values({
    id: projectId,
    workspaceId,
    name: "Design",
    identifier: "DES",
    repository: "fixture/project-folders",
    repositoryId: "folder-fixture",
    defaultBranch: "main",
    visibility: "private",
  });
  const registry = makeRegistry();
  async function member(name, inProject = true) {
    const memberId = randomUUID();
    const actor = { memberId, workspaceId, role: "member" };
    await db
      .insert(user)
      .values({ id: memberId, name, email: `${name}@example.test` });
    await db
      .insert(members)
      .values({ id: memberId, workspaceId, role: actor.role });
    if (inProject) {
      await db
        .insert(projectMembers)
        .values({ projectId, userId: memberId, role: "member" });
      await db
        .insert(repositoryGrants)
        .values({ projectId, memberId, login: name, state: "granted" });
    }
    return {
      actor,
      run: (name, input) =>
        db.transaction((tx) =>
          registry.commands.get(name).run(input, context(tx, actor)),
        ),
    };
  }
  const creator = await member("creator");
  const peer = await member("peer");
  const guest = await member("guest", false);
  const [workspaceDefault, projectDefault] = await db.transaction(
    async (tx) => {
      const ctx = context(tx, creator.actor);
      return [
        await ensureDefaultChannel(ctx),
        await ensureDefaultChannel(ctx, projectId),
      ];
    },
  );
  const create = (name, folderPath, account = creator) =>
    account.run("channel.create", { projectId, name, folderPath });
  const rootOther = await create("Root discussion", "");
  const workspaceOther = await creator.run("channel.create", {
    name: "Workspace discussion",
  });
  const design = await create("Design notes", "Design");
  const feedback = await create("Design feedback", "Design");
  assert.equal(rootOther.isMain, false);
  assert.equal(workspaceOther.isMain, false);
  assert.equal(design.isMain, true);
  assert.equal(design.isDefault, false);
  assert.equal(feedback.isMain, false);

  const inspect = (who, channelId) => who.run("channel.get", { channelId });
  const parents = async (who, path) =>
    (await who.run("fileChannel.get", { projectId, path })).parents.map(
      ({ id }) => id,
    );
  await peer.run("channel.join", { channelId: feedback.id });
  const joined = await peer.run("channel.list", { joinedOnly: true });
  const visible = await peer.run("channel.list", {});
  assert.equal(joined.find(({ id }) => id === feedback.id).isMain, false);
  assert(!joined.some(({ id }) => id === design.id));
  for (const [id, isDefault, isMain] of [
    [workspaceDefault.id, true, false],
    [workspaceOther.id, false, false],
    [projectDefault.id, true, true],
    [rootOther.id, false, false],
    [design.id, false, true],
    [feedback.id, false, false],
  ]) {
    const { isDefault: defaultValue, isMain: mainValue } = visible.find(
      (row) => row.id === id,
    );
    assert.deepEqual(
      { defaultValue, mainValue },
      { defaultValue: isDefault, mainValue: isMain },
    );
    const detail = await inspect(peer, id);
    assert.deepEqual(
      { isDefault: detail.isDefault, isMain: detail.isMain },
      { isDefault, isMain },
    );
  }
  assert.deepEqual(await parents(peer, "Design/Deep/notes.md"), [
    design.id,
    projectDefault.id,
  ]);
  await assert.rejects(inspect(guest, design.id), { status: 404 });
  await assert.rejects(parents(guest, "Design/notes.md"), { status: 404 });
  // 01 C-03, C-07: participants can leave default channels and rejoin them.
  await creator.run("channel.leave", { channelId: projectDefault.id });
  assert.deepEqual(
    {
      joined: (await inspect(creator, projectDefault.id)).joined,
      isDefault: (await inspect(creator, projectDefault.id)).isDefault,
      isMain: (await inspect(creator, projectDefault.id)).isMain,
    },
    { joined: false, isDefault: true, isMain: true },
  );
  await creator.run("channel.join", { channelId: projectDefault.id });
  assert.equal((await inspect(creator, projectDefault.id)).joined, true);
  await creator.run("channel.leave", { channelId: workspaceDefault.id });
  assert.equal((await inspect(creator, workspaceDefault.id)).joined, false);
  await creator.run("channel.join", { channelId: workspaceDefault.id });
  assert.equal((await inspect(creator, workspaceDefault.id)).joined, true);
  await creator.run("channel.leave", { channelId: design.id });
  assert.equal((await inspect(creator, design.id)).isMain, true);

  // Rows added before is_main existed have the column's default value.
  const [older, newer] = await db
    .insert(channels)
    .values(
      [
        {
          id: "older",
          name: "Existing first",
          createdAt: "2026-11-25T00:00:00.000Z",
        },
        {
          id: "newer",
          name: "Existing second",
          createdAt: "2026-11-26T00:00:00.000Z",
        },
      ].map((row) => ({
        ...row,
        workspaceId,
        projectId,
        folderPath: "Legacy",
        type: "project",
        creatorId: creator.actor.memberId,
      })),
    )
    .returning();
  assert.equal((await inspect(peer, older.id)).isMain, true);
  assert.equal((await inspect(peer, newer.id)).isMain, false);
  assert.equal((await create("Existing third", "Legacy")).isMain, false);
  assert.deepEqual(await parents(peer, "Legacy/notes.md"), [
    older.id,
    projectDefault.id,
  ]);
  await db
    .update(channels)
    .set({ archived: true })
    .where(eq(channels.id, older.id));
  assert.equal((await inspect(peer, older.id)).isMain, false);
  assert.deepEqual(await parents(peer, "Legacy/notes.md"), [
    newer.id,
    projectDefault.id,
  ]);

  const concurrent = await Promise.all([
    create("First parallel request", "Design/Parallel"),
    create("Second parallel request", "Design/Parallel", peer),
  ]);
  const elected = concurrent.filter(({ isMain }) => isMain);
  assert.equal(elected.length, 1);
  const listed = (await peer.run("channel.list", {})).filter(
    ({ folderPath, isMain }) => folderPath === "Design/Parallel" && isMain,
  );
  assert.deepEqual(
    listed.map(({ id }) => id),
    [elected[0].id],
  );
  assert.deepEqual(await parents(peer, "Design/Parallel/notes.md"), [
    elected[0].id,
    design.id,
    projectDefault.id,
  ]);
});
