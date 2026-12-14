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
import { and, eq, gt, inArray } from "drizzle-orm";
import { makeRegistry } from "../../commands.js";
import { context } from "../../context.js";
import { ensureDefaultChannel } from "./channels.ts";

test("participants can leave and rejoin default workspace and project channels while file and direct rules hold (01 C-03, C-06, C-07; 06 FC-04)", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "ws-default-leave-"));
  const { db, close } = await openDatabase(directory);
  t.after(async () => {
    await close();
    await rm(directory, { recursive: true, force: true });
  });

  const [workspace] = await db
    .insert(workspaces)
    .values({ name: "Default Leave" })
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
  async function member(name, role = "member") {
    const memberId = randomUUID();
    const actor = { memberId, workspaceId, role };
    await db
      .insert(user)
      .values({ id: memberId, name, email: `${name}@example.test` });
    await db.insert(members).values({ id: memberId, workspaceId, role });
    await db
      .insert(projectMembers)
      .values({ projectId, userId: memberId, role });
    await db
      .insert(repositoryGrants)
      .values({ projectId, memberId, login: name, state: "granted" });
    return {
      id: memberId,
      actor,
      run: (command, input = {}) =>
        db.transaction((tx) =>
          registry.commands.get(command).run(input, context(tx, actor)),
        ),
    };
  }

  const sequence = async () =>
    (
      await db
        .select({ sequence: workspaces.sequence })
        .from(workspaces)
        .where(eq(workspaces.id, workspaceId))
    )[0].sequence;
  const eventsSince = (after, types) =>
    db
      .select({
        type: events.type,
        payload: events.payload,
        audience: events.audience,
      })
      .from(events)
      .where(
        and(
          eq(events.workspaceId, workspaceId),
          gt(events.sequence, after),
          inArray(events.type, types),
        ),
      );
  const membershipRow = async (channelId, userId) => {
    const [row] = await db
      .select()
      .from(channelMembers)
      .where(
        and(
          eq(channelMembers.channelId, channelId),
          eq(channelMembers.userId, userId),
        ),
      );
    return row ?? null;
  };

  const creator = await member("creator", "owner");
  const peer = await member("peer");
  const third = await member("third");

  const [workspaceDefault, projectDefault] = await db.transaction(
    async (tx) => {
      const ctx = context(tx, creator.actor);
      return [
        await ensureDefaultChannel(ctx),
        await ensureDefaultChannel(ctx, projectId),
      ];
    },
  );

  // Workspace default channel: creator starts joined, peer does not (C-03).
  assert.equal(workspaceDefault.isDefault, true);
  assert.equal(
    (await peer.run("channel.list", { joinedOnly: true })).some(
      ({ id }) => id === workspaceDefault.id,
    ),
    false,
  );

  const creatorPost = await creator.run("thread.create", {
    channelId: workspaceDefault.id,
    body: "Creator hello in general",
  });
  await peer.run("channel.join", { channelId: workspaceDefault.id });
  await peer.run("thread.create", {
    channelId: workspaceDefault.id,
    body: "Peer reply before leave",
  });
  await creator.run("channel.markRead", { channelId: workspaceDefault.id });
  assert.ok(await membershipRow(workspaceDefault.id, creator.id));

  const beforeWorkspaceLeave = await sequence();
  assert.deepEqual(
    await creator.run("channel.leave", { channelId: workspaceDefault.id }),
    { ok: true },
  );

  const workspaceLeftEvents = await eventsSince(beforeWorkspaceLeave, [
    "channel.memberLeft",
  ]);
  assert.deepEqual(workspaceLeftEvents, [
    {
      type: "channel.memberLeft",
      payload: { channelId: workspaceDefault.id },
      audience: { type: "channel", id: workspaceDefault.id },
    },
  ]);

  // Sidebar omits general, read state is cleared, authored thread stays, posting is denied (C-07).
  assert.equal(
    (await creator.run("channel.list", { joinedOnly: true })).some(
      ({ id }) => id === workspaceDefault.id,
    ),
    false,
  );
  assert.equal(await membershipRow(workspaceDefault.id, creator.id), null);
  const afterLeaveView = await creator.run("channel.get", {
    channelId: workspaceDefault.id,
  });
  assert.equal(afterLeaveView.joined, false);
  assert.equal(afterLeaveView.canPost, false);
  assert.equal(afterLeaveView.lastReadAt, null);
  assert.equal(afterLeaveView.memberCount, 1);

  const feedAfterLeave = await creator.run("thread.listInChannel", {
    channelId: workspaceDefault.id,
  });
  assert.equal(
    feedAfterLeave.threads.some(({ id }) => id === creatorPost.id),
    true,
  );
  await assert.rejects(
    creator.run("thread.create", {
      channelId: workspaceDefault.id,
      body: "Cannot post after leaving",
    }),
    { status: 403 },
  );

  // While creator is out, peer posts. Rejoining starts lastReadAt at join time (C-06, R-01).
  await peer.run("thread.create", {
    channelId: workspaceDefault.id,
    body: "Posted while creator was away",
  });
  const beforeWorkspaceJoin = await sequence();
  const rejoinedWorkspace = await creator.run("channel.join", {
    channelId: workspaceDefault.id,
  });
  assert.equal(rejoinedWorkspace.joined, true);
  assert.equal(rejoinedWorkspace.canPost, true);
  assert.equal(rejoinedWorkspace.memberCount, 2);
  assert.equal(rejoinedWorkspace.unreadCount, 0);
  assert.ok(rejoinedWorkspace.lastReadAt);
  assert.ok(await membershipRow(workspaceDefault.id, creator.id));
  assert.equal(
    (await creator.run("channel.list", { joinedOnly: true })).some(
      ({ id }) => id === workspaceDefault.id,
    ),
    true,
  );
  assert.deepEqual(
    await eventsSince(beforeWorkspaceJoin, ["channel.memberJoined"]),
    [
      {
        type: "channel.memberJoined",
        payload: { channelId: workspaceDefault.id },
        audience: { type: "channel", id: workspaceDefault.id },
      },
    ],
  );

  // A post after rejoining becomes unread for creator.
  await peer.run("thread.create", {
    channelId: workspaceDefault.id,
    body: "Posted after creator rejoined",
  });
  assert.equal(
    (await creator.run("channel.get", { channelId: workspaceDefault.id }))
      .unreadCount,
    1,
  );

  // Project default channel follows the same leave/rejoin rule (C-03, C-06, C-07).
  const projectPost = await creator.run("thread.create", {
    channelId: projectDefault.id,
    body: "Project general post",
  });
  const beforeProjectLeave = await sequence();
  assert.deepEqual(
    await creator.run("channel.leave", { channelId: projectDefault.id }),
    { ok: true },
  );
  assert.deepEqual(
    await eventsSince(beforeProjectLeave, ["channel.memberLeft"]),
    [
      {
        type: "channel.memberLeft",
        payload: { channelId: projectDefault.id },
        audience: { type: "channel", id: projectDefault.id },
      },
    ],
  );
  assert.equal(
    (await creator.run("channel.list", { joinedOnly: true })).some(
      ({ id }) => id === projectDefault.id,
    ),
    false,
  );
  assert.equal(await membershipRow(projectDefault.id, creator.id), null);
  const projectAfterLeave = await creator.run("channel.get", {
    channelId: projectDefault.id,
  });
  assert.equal(projectAfterLeave.isDefault, true);
  assert.equal(projectAfterLeave.isMain, true);
  assert.equal(projectAfterLeave.joined, false);
  assert.equal(projectAfterLeave.canPost, false);
  // Project membership itself stays intact; only leaving the project removes all channels (03 PJ-13).
  const [stillProjectMember] = await db
    .select()
    .from(projectMembers)
    .where(
      and(
        eq(projectMembers.projectId, projectId),
        eq(projectMembers.userId, creator.id),
      ),
    );
  assert.ok(stillProjectMember);
  assert.equal(
    (
      await creator.run("thread.listInChannel", {
        channelId: projectDefault.id,
      })
    ).threads.some(({ id }) => id === projectPost.id),
    true,
  );

  const rejoinedProject = await creator.run("channel.join", {
    channelId: projectDefault.id,
  });
  assert.equal(rejoinedProject.joined, true);
  assert.equal(rejoinedProject.canPost, true);
  assert.ok(await membershipRow(projectDefault.id, creator.id));
  assert.equal(
    (await creator.run("channel.list", { joinedOnly: true })).some(
      ({ id }) => id === projectDefault.id,
    ),
    true,
  );

  // File comment channel still rejects leaving (06 FC-04).
  const fileAddress = { projectId, path: "README.md" };
  const ensured = await creator.run("fileChannel.ensure", fileAddress);
  await creator.run("thread.create", {
    channelId: ensured.channelId,
    file: fileAddress,
    body: "File comment",
  });
  await assert.rejects(
    creator.run("channel.leave", { channelId: ensured.channelId }),
    { status: 403, code: "forbidden" },
  );

  // 1:1 DM and self chat still reject leaving; group DM still uses leaveGroup.
  const directDm = await creator.run("dm.open", { memberId: peer.id });
  const selfDm = await creator.run("dm.open", { memberId: creator.id });
  await assert.rejects(
    creator.run("channel.leave", { channelId: directDm.id }),
    { status: 400, code: "invalid_input" },
  );
  await assert.rejects(creator.run("channel.leave", { channelId: selfDm.id }), {
    status: 400,
    code: "invalid_input",
  });

  const groupDm = await creator.run("dm.createGroup", {
    memberIds: [peer.id, third.id],
  });
  assert.deepEqual(
    await third.run("channel.leave", { channelId: groupDm.id }),
    { ok: true },
  );
  const groupFeed = await creator.run("thread.listInChannel", {
    channelId: groupDm.id,
  });
  assert.equal(
    groupFeed.threads.some(
      (row) => row.type === "activity" && row.body === "third left",
    ),
    true,
  );
});
