import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { cp, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import test from "node:test";
import { openDatabase } from "@work-system/db/connection";
import {
  defaultMigrationsDir,
  runMigrations,
  verifyMigrations,
} from "@work-system/db/migrate";
import {
  events,
  members,
  user,
  workspaces,
} from "@work-system/db/schema/account";
import { agentMentionReplies as mentions } from "@work-system/db/schema/agent-mention-replies";
import { cloudAgentRequests as approvals } from "@work-system/db/schema/cloud-agent-requests";
import { cloudAgents } from "@work-system/db/schema/cloud-agents";
import {
  channelAgents,
  channelMembers,
  channels,
  threads,
} from "@work-system/db/schema/conversations";
import {
  projectAccessJobs,
  projectCloudAgents,
  projectMembers,
  projects,
  repositoryGrants,
} from "@work-system/db/schema/projects";
import { cloudAgentCommands } from "@work-system/protocol/cloud-agents";
import {
  projectAgentCommands as c,
  managementCommands,
  projectCommands,
} from "@work-system/protocol/projects";
import { and, eq, sql } from "drizzle-orm";
import { agentCommands } from "../../agent-commands.ts";
import { context } from "../../context.ts";
import { Registry } from "../../registry.ts";
import { registerCloudAgents } from "../cloud-agents/index.ts";
import { ensureDefaultChannel } from "../conversations/channels.ts";
import { register } from "./index.ts";

const migration = "20270103T0100_project_cloud_agents";
const missing = { code: "not_found", status: 404 };
const forbidden = { code: "forbidden", status: 403 };
const ok = { ok: true };

async function fixture(t, upgrade = false) {
  const dir = await mkdtemp(join(tmpdir(), "project-agents-"));
  const migrationsDir = upgrade ? join(dir, "previous") : undefined;
  let host;
  t.after(async () => {
    try {
      await host?.close();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
  if (upgrade)
    await cp(defaultMigrationsDir, migrationsDir, {
      recursive: true,
      filter: (file) => basename(file) !== `${migration}.sql`,
    });
  host = await openDatabase(dir, undefined, { migrationsDir });
  const { db } = host;
  const registry = new Registry();
  register(registry);
  registerCloudAgents(registry);
  const [workspace] = await db
    .insert(workspaces)
    .values({ name: "Cloud Agent projects" })
    .returning();
  const workspaceId = workspace.id;
  async function person(role = "member", id = workspaceId, active = true) {
    const memberId = randomUUID();
    await db.insert(user).values({
      id: memberId,
      name: role,
      email: `${memberId}@example.test`,
    });
    await db
      .insert(members)
      .values({ id: memberId, workspaceId: id, role, active });
    return { memberId, workspaceId: id, role };
  }
  const owner = await person();
  const admin = await person();
  const member = await person();
  const connector = await person("owner");
  async function agent(alias, actor = connector, status = "connected") {
    const [row] = await db
      .insert(cloudAgents)
      .values({
        memberId: actor.memberId,
        workspaceId: actor.workspaceId,
        alias,
        service: "chatgpt_dot",
        status,
      })
      .returning({
        id: cloudAgents.id,
        alias: cloudAgents.alias,
        service: cloudAgents.service,
      });
    return row;
  }
  const dot = await agent("Dot");
  async function project(name, visibility = "private") {
    const projectId = randomUUID();
    await db.insert(projects).values({
      id: projectId,
      name,
      workspaceId,
      visibility,
      identifier: name.toUpperCase(),
      repository: `fixture/${name}`,
      repositoryId: projectId,
      defaultBranch: "main",
    });
    await db.insert(projectMembers).values([
      { projectId, userId: owner.memberId, role: "owner" },
      { projectId, userId: admin.memberId, role: "admin" },
      { projectId, userId: member.memberId, role: "member" },
    ]);
    const channel = await db.transaction((tx) =>
      ensureDefaultChannel(context(tx, owner), projectId),
    );
    return {
      ref: { projectId },
      channelId: channel.id,
      target: { projectId, cloudAgentId: dot.id },
    };
  }
  const run = (command, input, actor = owner, extra = {}) =>
    db.transaction((tx) =>
      registry.commands
        .get(command.name)
        .run(input, { ...context(tx, actor), ...extra }),
    );
  const list = async (ref, actor) => (await run(c.list, ref, actor)).agents;
  const visible = (actor, id) =>
    db.transaction((tx) => registry.visibility.get("project")(tx, actor, id));
  return {
    db,
    workspaceId,
    person,
    owner,
    admin,
    member,
    connector,
    agent,
    dot,
    project,
    run,
    list,
    visible,
  };
}

test("the upgrade preserves channel history without granting a project role", async (t) => {
  const { db, dot, agent, owner, project, run, list, connector } =
    await fixture(t, true);
  const { target, channelId, ref } = await project("Archive", "public");
  const other = await agent("Connected by project owner", owner);
  await db.insert(channelAgents).values({ channelId, cloudAgentId: dot.id });
  const pg = db.$client;
  assert.deepEqual((await runMigrations(pg)).applied, [migration]);
  await verifyMigrations(pg);
  assert.deepEqual((await runMigrations(pg)).applied, []);
  assert.deepEqual(await db.select().from(projectCloudAgents), []);
  assert.deepEqual(await list(ref), [
    { ...other, role: null },
    { ...dot, role: null },
  ]);
  assert.equal((await db.select().from(channelAgents)).length, 1);
  await assert.rejects(run(c.list, ref, connector), forbidden);
  await assert.rejects(
    pg`insert into work_system_internal.project_cloud_agents (project_id, cloud_agent_id, role)
       values (${ref.projectId}, ${dot.id}, 'owner')`,
    { code: "23514" },
  );
  await run(c.invite, target);
  assert.equal((await db.select().from(channelAgents)).length, 1);
  await assert.rejects(
    pg`insert into work_system_internal.project_cloud_agents (project_id, cloud_agent_id, role)
       values (${ref.projectId}, ${dot.id}, 'member')`,
    { code: "23505" },
  );
  await run(c.invite, { ...ref, cloudAgentId: other.id });
  await db.delete(cloudAgents).where(eq(cloudAgents.id, other.id));
  assert.equal((await db.select().from(projectCloudAgents)).length, 1);
  await run(managementCommands.archive, { ...ref, archived: true });
  assert.deepEqual(await list(ref), [{ ...dot, role: "member" }]);
  await assert.rejects(run(c.remove, target), forbidden);
  await assert.rejects(run(c.invite, target), forbidden);
  await assert.rejects(run(c.setRole, { ...target, role: "admin" }), forbidden);
  // Exercise the deletion cascades without requiring a GitHub installation.
  await db.transaction(async (tx) => {
    await tx.delete(channels).where(eq(channels.projectId, ref.projectId));
    await tx.delete(projects).where(eq(projects.id, ref.projectId));
  });
  assert.deepEqual(await db.select().from(projectCloudAgents), []);
  assert.deepEqual(await db.select().from(channelAgents), []);
  await assert.rejects(run(c.invite, target), missing);
});

test("project invitations and roles are human-managed, scoped and replay-safe", async (t) => {
  const {
    db,
    workspaceId,
    dot,
    agent,
    person,
    project,
    run,
    list,
    owner,
    admin,
    member,
    connector,
    visible,
  } = await fixture(t);
  const { ref, target, channelId } = await project("Private");
  const second = await project("Second");
  const other = await agent("Second Dot");
  const pending = await agent("Pending", connector, "pending");
  const disconnected = await agent("Disconnected", connector, "disconnected");
  const inactive = await agent(
    "Inactive",
    await person("member", workspaceId, false),
  );
  const [foreign] = await db
    .insert(workspaces)
    .values({ singleton: false, name: "Other" })
    .returning();
  const elsewhere = await agent("Elsewhere", await person("owner", foreign.id));
  for (const definition of Object.values(c)) {
    assert.equal(agentCommands.has(definition.name), false);
    assert.notEqual(definition.agentReadable, true);
  }
  const candidates = [
    { ...dot, role: null },
    { ...other, role: null },
  ];
  assert.deepEqual(await list(ref), candidates);
  assert.deepEqual(await list(ref, admin), candidates);
  assert.deepEqual(await list(ref, member), []);
  const directory = async () =>
    (await run(projectCommands.directory, {}, connector)).projects;
  const before = await directory();
  const count = async () =>
    (await run(projectCommands.directory, {}, owner)).projects.find(
      (p) => p.id === ref.projectId,
    ).memberCount;
  assert.equal(await count(), 3);
  assert.ok(before.some((p) => p.id === ref.projectId && !p.role));
  await assert.rejects(run(c.list, ref, connector), missing);
  await assert.rejects(run(c.invite, target, connector), missing);
  await assert.rejects(run(c.invite, target, member), forbidden);
  await assert.rejects(
    run(c.list, ref, { ...owner, agentId: dot.id }),
    forbidden,
  );
  await assert.rejects(
    run(c.invite, target, { ...owner, runId: randomUUID() }),
    forbidden,
  );
  await assert.rejects(
    run(c.invite, target, owner, { onBehalfOfCloudAgent: dot }),
    forbidden,
  );
  for (const invalid of [pending, disconnected, inactive, elsewhere])
    await assert.rejects(
      run(c.invite, { ...ref, cloudAgentId: invalid.id }),
      missing,
    );
  for (const [command, input] of [
    [c.invite, { ...target, role: "admin" }],
    [c.setRole, { ...target, role: "owner" }],
    [c.remove, { ...target, cloudAgentId: "invalid" }],
  ])
    await assert.rejects(run(command, input), { code: "invalid_input" });

  const humanRows = () =>
    db
      .select()
      .from(projectMembers)
      .orderBy(projectMembers.projectId, projectMembers.userId);
  const people = await humanRows();
  const promote = { ...target, role: "admin" };
  await assert.rejects(run(c.setRole, promote), missing);
  assert.deepEqual(
    await Promise.all([run(c.invite, target, admin), run(c.invite, target)]),
    [ok, ok],
  );
  const [joined] = await db.select().from(projectCloudAgents);
  assert.equal(joined.role, "member");
  assert.equal(await count(), 4);
  assert.ok(joined.joinedAt);
  assert.deepEqual(await list(ref, member), [{ ...dot, role: "member" }]);
  assert.deepEqual(await list(second.ref, member), []);
  assert.deepEqual(await directory(), before);
  assert.equal(await visible(connector, ref.projectId), false);
  assert.equal(await visible(member, ref.projectId), true);
  await assert.rejects(run(c.setRole, promote, admin), forbidden);
  assert.deepEqual(await run(c.setRole, promote), ok);
  await run(c.setRole, promote);
  await run(c.invite, target, admin);
  assert.deepEqual(await list(ref, member), [{ ...dot, role: "admin" }]);
  assert.deepEqual(await db.select().from(projectCloudAgents), [
    { ...joined, role: "admin" },
  ]);
  await assert.rejects(run(c.remove, target, admin), forbidden);
  await assert.rejects(
    run(c.setRole, { ...target, role: "member" }, admin),
    forbidden,
  );
  await assert.rejects(run(c.remove, target, member), forbidden);
  const [room] = await db.select().from(channelAgents);
  assert.equal(room.channelId, channelId);
  assert.equal(room.cloudAgentId, dot.id);
  await run(c.setRole, { ...target, role: "member" });
  await run(c.remove, target, admin);
  await run(c.remove, target, admin);
  await assert.rejects(run(c.setRole, promote), missing);
  assert.deepEqual(await db.select().from(channelAgents), []);
  assert.deepEqual(await list(ref, member), []);
  assert.equal(await count(), 3);
  assert.deepEqual(await humanRows(), people);
  assert.equal((await db.select().from(channelMembers)).length, 2);
  assert.deepEqual(await db.select().from(repositoryGrants), []);
  assert.deepEqual(await db.select().from(projectAccessJobs), []);
  const [unchanged] = await db
    .select()
    .from(cloudAgents)
    .where(eq(cloudAgents.id, dot.id));
  assert.equal(unchanged.permission, "user");
  const changes = await db.select().from(events).orderBy(events.sequence);
  assert.deepEqual(
    changes.map((e) => e.type),
    [
      "channel.memberJoined",
      "projects.membershipChanged",
      "projects.membershipChanged",
      "projects.membershipChanged",
      "channel.memberLeft",
      "projects.membershipChanged",
    ],
  );
  for (const event of changes.filter(
    (e) => e.type === "projects.membershipChanged",
  )) {
    assert.deepEqual(event.audience, { type: "project", id: ref.projectId });
    assert.deepEqual(event.payload, target);
  }
});

test("an inactive connector or disconnected identity cannot supply a stale invitation", async (t) => {
  const { db, project, owner, dot, connector, agent, list, run } =
    await fixture(t);
  const { ref, target } = await project("Connections");
  await run(c.invite, target);
  const promote = { ...target, role: "admin" };
  const active = (actor, value) =>
    db
      .update(members)
      .set({ active: value })
      .where(eq(members.id, actor.memberId));
  await active(owner, false);
  await assert.rejects(run(c.list, ref), forbidden);
  await assert.rejects(run(c.setRole, promote), forbidden);
  await active(owner, true);
  await active(connector, false);
  assert.deepEqual(await list(ref), []);
  await assert.rejects(run(c.setRole, promote), missing);
  await assert.rejects(run(c.invite, target), missing);
  await active(connector, true);
  assert.deepEqual(await list(ref), [{ ...dot, role: "member" }]);
  await run(cloudAgentCommands.disconnect, { id: dot.id }, connector);
  const replacement = await agent(dot.alias);
  assert.deepEqual(await list(ref), [{ ...replacement, role: null }]);
  await assert.rejects(run(c.invite, target), missing);
  await assert.rejects(run(c.setRole, promote), missing);
  await assert.rejects(run(c.remove, target), missing);
  await assert.rejects(
    run(c.setRole, { ...promote, cloudAgentId: replacement.id }),
    missing,
  );
});

test("removal revokes only this Agent's project channels, mentions and pending action cards", async (t) => {
  const {
    db,
    workspaceId,
    owner,
    connector,
    dot,
    agent,
    project,
    run,
    list,
    member,
  } = await fixture(t);
  const first = await project("First");
  const second = await project("Second");
  const other = await agent("Other");
  await run(c.invite, first.target);
  await run(c.invite, second.target);
  await run(c.invite, { ...first.ref, cloudAgentId: other.id });
  await run(c.setRole, { ...first.target, role: "admin" });
  const extra = randomUUID();
  await db.insert(channels).values({
    id: extra,
    type: "project",
    name: "Engineering",
    workspaceId,
    creatorId: owner.memberId,
    ...first.ref,
  });
  await db
    .insert(channelAgents)
    .values({ channelId: extra, cloudAgentId: dot.id });

  async function post(channelId) {
    const id = randomUUID();
    await db.insert(threads).values({
      id,
      rootId: id,
      path: [],
      channelId,
      authorId: owner.memberId,
      body: "Planning",
      isPrivate: false,
    });
    return id;
  }
  async function mention(channelId, agentId = dot.id, completed = false) {
    const requestId = randomUUID();
    const threadId = await post(channelId);
    await db.insert(mentions).values({
      requestId,
      threadId,
      workspaceId,
      agentId,
      memberId: connector.memberId,
      completed,
    });
    return { requestId, threadId };
  }
  async function card(
    channelId,
    kind,
    input,
    agentId = dot.id,
    status = "pending",
  ) {
    const { requestId } = await mention(channelId, agentId, true);
    const threadId = await post(channelId);
    const id = randomUUID();
    await db.insert(approvals).values({
      id,
      threadId,
      workspaceId,
      cloudAgentId: agentId,
      mentionRequestId: requestId,
      kind,
      input,
      status,
      reason: "Review",
    });
    return id;
  }
  const pending = await mention(extra);
  await mention(first.channelId, other.id);
  await mention(second.channelId);
  const canceled = [
    await card(first.channelId, "invitation.create", {}),
    await card(second.channelId, "project.archive", first.ref),
    await card(second.channelId, "channel.archive", { channelId: extra }),
    await card(second.channelId, "thread.delete", {
      threadId: pending.threadId,
    }),
    await card(second.channelId, "pull.merge", {
      projectScope: [{ id: first.ref.projectId }],
    }),
  ];
  const retained = [
    await card(second.channelId, "project.archive", second.ref),
    await card(first.channelId, "project.archive", first.ref, other.id),
  ];
  const answered = await card(
    extra,
    "project.archive",
    first.ref,
    dot.id,
    "denied",
  );
  const remove = { ...first.target, cloudAgentId: dot.id.toUpperCase() };
  // Events and all revocations roll back together.
  await assert.rejects(
    run(c.remove, remove, owner, {
      emit: async () => {
        throw new Error("Interrupted");
      },
    }),
    /Interrupted/,
  );
  assert.equal((await db.select().from(channelAgents)).length, 4);
  assert.equal(
    (await db.select().from(approvals).where(eq(approvals.status, "canceled")))
      .length,
    0,
  );
  await run(c.remove, remove);
  assert.deepEqual(await list(first.ref, member), [
    { ...other, role: "member" },
  ]);
  assert.deepEqual(await list(second.ref, member), [
    { ...dot, role: "member" },
  ]);
  const rooms = await db
    .select({ id: channelAgents.channelId, agent: channelAgents.cloudAgentId })
    .from(channelAgents);
  assert.deepEqual(
    rooms.filter((row) => row.agent === dot.id),
    [{ id: second.channelId, agent: dot.id }],
  );
  assert.deepEqual(
    rooms.filter((row) => row.agent === other.id),
    [{ id: first.channelId, agent: other.id }],
  );
  await run(c.invite, first.target);
  const receipts = await db.select().from(mentions);
  assert.deepEqual(
    receipts.filter((r) => r.cancelledAt).map((r) => r.requestId),
    [pending.requestId],
  );
  const cards = await db.select().from(approvals);
  const byStatus = (status) =>
    cards
      .filter((card) => card.status === status)
      .map((card) => card.id)
      .sort();
  assert.deepEqual(byStatus("canceled"), canceled.toSorted());
  assert.deepEqual(byStatus("pending"), retained.sort());
  assert.deepEqual(byStatus("denied"), [answered]);
  const changed = await db
    .select()
    .from(events)
    .where(eq(events.type, "cloudAgentRequest.changed"));
  assert.deepEqual(
    changed.map((event) => event.payload.id).sort(),
    canceled.toSorted(),
  );
  for (const event of changed)
    assert.deepEqual(event.audience, {
      type: "channel",
      id: event.payload.id === canceled[0] ? first.channelId : second.channelId,
    });
});

// Observe the actual lock wait in this test's isolated database. The winning
// transaction publishes while the invitation waits, as in an account change.
async function interleave(db, hold, command, finish) {
  let result;
  await db.transaction(async (tx) => {
    await hold(tx);
    result = command().then(
      (value) => ({ value }),
      (error) => ({ error }),
    );
    for (let i = 0; i < 200; i++) {
      const [row] = await tx.execute(sql`
        select exists (
          select from pg_locks
          where not granted
            and pg_backend_pid() = any(pg_blocking_pids(pid))
        ) as waiting
      `);
      if (row.waiting) return finish(tx);
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    assert.fail("The command did not wait for the conflicting transaction");
  });
  return result;
}

test("a waiting command rechecks the project manager and live connection before writing", async (t) => {
  const { db, project, admin, owner, dot, run } = await fixture(t);
  const { target, ref } = await project("Race");
  const demotion = await interleave(
    db,
    (tx) =>
      tx
        .select()
        .from(projects)
        .where(eq(projects.id, ref.projectId))
        .for("no key update"),
    () => run(c.invite, target, admin),
    async (tx) => {
      await tx
        .update(projectMembers)
        .set({ role: "member" })
        .where(
          and(
            eq(projectMembers.projectId, ref.projectId),
            eq(projectMembers.userId, admin.memberId),
          ),
        );
      await context(tx, owner).emit("projects.memberUpdated", ref, {
        type: "project",
        id: ref.projectId,
      });
    },
  );
  assert.equal(demotion.error?.code, "forbidden");
  const disconnect = await interleave(
    db,
    (tx) =>
      tx
        .select()
        .from(cloudAgents)
        .where(eq(cloudAgents.id, dot.id))
        .for("no key update"),
    () => run(c.invite, target),
    (tx) =>
      tx
        .update(cloudAgents)
        .set({ status: "disconnected" })
        .where(eq(cloudAgents.id, dot.id)),
  );
  assert.equal(disconnect.error?.code, "not_found");
  assert.deepEqual(await db.select().from(projectCloudAgents), []);
  assert.deepEqual(await db.select().from(channelAgents), []);
});
