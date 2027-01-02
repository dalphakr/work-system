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
  models,
  passwordResets,
  session,
  user,
  workspaces,
} from "@work-system/db/schema/account";
import { agentActionCalls, agentRuns } from "@work-system/db/schema/agent-runs";
import {
  channelMembers,
  channels,
  threads,
} from "@work-system/db/schema/conversations";
import {
  projectAccessJobs,
  projectMembers,
  projects,
  repositoryGrants,
} from "@work-system/db/schema/projects";
import { and, eq, sql } from "drizzle-orm";
import { agentCommands } from "../../agent-commands.ts";
import { context } from "../../context.ts";
import { Registry } from "../../registry.ts";
import {
  executeDelegatedAction,
  registerActionApproval,
} from "../agent-runs/actions.ts";
import { deviceHash } from "../agent-runs/device.ts";
import { registerPublicActions } from "../agent-runs/public-actions.ts";
import { registerMembership } from "../projects/membership.ts";
import { registerMembers } from "./members.ts";
import { requests } from "./request.ts";

const plan = "member.deactivationPlan";
const deactivate = "member.deactivate";
const target = { memberId: "former" };
const assignment = (projectId, memberId) => ({ projectId, memberId });
const invalid = { code: "invalid_project_owner", status: 409 };
const invalidInput = { code: "invalid_input", status: 400 };
const forbidden = { code: "forbidden", status: 403 };
const candidate = (id) => ({ id, name: id, email: `${id}@example.test` });

async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), "ws owner changes "));
  const { db, close } = await openDatabase(dir);
  t.after(async () => {
    await close();
    await rm(dir, { recursive: true, force: true });
  });
  const registry = new Registry();
  registerMembers(registry);
  registerMembership(registry);
  const workspaceId = randomUUID();
  await db.insert(workspaces).values({ id: workspaceId, name: "Handover" });
  const person = async (
    id,
    role = "member",
    active = true,
    workspace = workspaceId,
  ) => {
    await db.insert(user).values(candidate(id));
    await db
      .insert(members)
      .values({ id, workspaceId: workspace, role, active });
    return { memberId: id, workspaceId: workspace, role };
  };
  const owner = await person("owner", "owner");
  const admin = await person("manager", "admin");
  const former = await person("former");
  const first = await person("first");
  await person("second");
  const participant = async (projectId, userId, role = "member") => {
    await db.insert(projectMembers).values({ projectId, userId, role });
  };
  const project = async (id, visibility = "public", archived = false) => {
    await db.insert(projects).values({
      id,
      workspaceId,
      name: `Project ${id}`,
      identifier: id.toUpperCase(),
      repository: `fixture/${id}`,
      repositoryId: id,
      defaultBranch: "main",
      visibility,
      archived,
    });
    await participant(id, "former", "owner");
  };
  const run = (command, args, actor = admin, extra) =>
    db.transaction((tx) =>
      registry.commands
        .get(command)
        .run(args, { ...context(tx, actor), ...extra }),
    );
  const owners = () =>
    db
      .select({
        projectId: projectMembers.projectId,
        memberId: projectMembers.userId,
      })
      .from(projectMembers)
      .where(eq(projectMembers.role, "owner"))
      .orderBy(projectMembers.projectId);
  return {
    db,
    registry,
    workspaceId,
    owner,
    admin,
    former,
    first,
    person,
    participant,
    project,
    run,
    owners,
  };
}

test("each owned project needs an explicit eligible successor and failures roll back the whole account change", async (t) => {
  const { db, workspaceId, project, participant, run, owners } =
    await fixture(t);
  const ids = ["archived", "private", "public"];
  await project("archived", "public", true);
  await project("private", "private");
  await project("public");
  for (const id of ids) {
    if (id !== "public") await participant(id, "manager", "admin");
    await participant(id, "first", "admin");
    await participant(id, "second");
  }
  const expiresAt = new Date(Date.now() + 60000);
  await db
    .insert(session)
    .values({ id: "fixture", token: "fixture", userId: "former", expiresAt });
  await db
    .insert(passwordResets)
    .values({ ...target, hash: "fixture", expiresAt });
  await db.insert(models).values({
    workspaceId,
    creatorId: "former",
    scope: "personal",
    modelId: "fixture",
    alias: "Fixture",
    baseUrl: "http://localhost",
    secret: "",
    keyLast4: "",
  });
  assert.deepEqual(await run(plan, target), {
    projects: ids.map((id) => ({
      id,
      name: `Project ${id}`,
      identifier: id.toUpperCase(),
      candidates:
        id === "public"
          ? [candidate("first"), candidate("second")]
          : [candidate("first"), candidate("manager"), candidate("second")],
    })),
  });
  const choices = [
    assignment("archived", "second"),
    assignment("private", "first"),
    assignment("public", "second"),
  ];
  await assert.rejects(run(deactivate, target), {
    code: "project_owners_required",
  });
  for (const projectOwners of [[], choices])
    await assert.rejects(
      run(deactivate, { ...target, projectOwners }),
      invalidInput,
    );
  for (const projectOwners of [
    choices.slice(1),
    [...choices, choices[1]],
    [choices[0], choices[0], choices[2]],
    [...choices, assignment("extra", "first")],
    [assignment("unknown", "first"), ...choices.slice(1)],
    [assignment("archived", "former"), ...choices.slice(1)],
    [assignment("archived", "absent"), ...choices.slice(1)],
    [assignment("archived", "owner"), ...choices.slice(1)],
    [...choices.slice(0, 2), assignment("public", "owner")],
  ]) {
    await assert.rejects(
      run(deactivate, { ...target, expectedActive: true, projectOwners }),
      invalid,
    );
  }
  assert.deepEqual(
    await owners(),
    ids.map((id) => assignment(id, "former")),
  );
  assert.equal((await run("member.get", target)).active, true);
  for (const table of [session, passwordResets, models])
    assert.equal(await db.$count(table), 1);
  for (const table of [events, projectAccessJobs])
    assert.equal(await db.$count(table), 0);
  const result = await run(deactivate, {
    ...target,
    expectedActive: true,
    projectOwners: choices.toReversed(),
  });
  assert.equal(result.active, false);
  assert.deepEqual(await owners(), choices);
  for (const table of [session, passwordResets, models])
    assert.equal(await db.$count(table), 0);
  assert.equal(
    await db.$count(
      projectAccessJobs,
      eq(projectAccessJobs.memberId, "former"),
    ),
    3,
  );
  const changes = await db.select().from(events).orderBy(events.sequence);
  assert.deepEqual(
    changes
      .slice(0, 3)
      .map(({ type, audience, payload }) => ({ type, audience, payload })),
    choices.map(({ projectId, memberId }) => ({
      type: "projects.ownerChanged",
      audience: { type: "project", id: projectId },
      payload: { projectId, ownerId: memberId },
    })),
  );
  assert.equal(changes.length, 4);
  assert.equal(changes[3].type, "member.updated");
  assert.deepEqual(changes[3].payload, result);
  for (const [status, included] of [
    ["active", false],
    ["deactivated", true],
    ["all", true],
  ]) {
    const list = await run("member.list", { status });
    assert.equal(
      list.members.some((m) => m.id === "former"),
      included,
    );
  }
  assert.deepEqual(await run(plan, target), { projects: [] });
  assert.equal((await run("member.reactivate", target)).active, true);
  assert.deepEqual(await owners(), choices);
  assert.equal(
    await db.$count(
      projectMembers,
      and(
        eq(projectMembers.userId, "former"),
        eq(projectMembers.role, "member"),
      ),
    ),
    3,
  );
  await assert.rejects(
    run(deactivate, {
      ...target,
      expectedActive: true,
      projectOwners: choices,
    }),
    invalid,
  );
  assert.equal((await run(deactivate, target)).active, false);
});

test("a sole owner cannot be deactivated until another active project member is selected, independent of GitHub", async (t) => {
  const { db, person, project, participant, run, owners } = await fixture(t);
  await project("solo");
  const empty = async () => {
    const result = await run(plan, target);
    assert.deepEqual(result.projects[0].candidates, []);
    await assert.rejects(run(deactivate, target), {
      code: "project_owners_required",
    });
    assert.equal((await run("member.get", target)).active, true);
    assert.deepEqual(await owners(), [assignment("solo", "former")]);
  };
  await empty();
  const foreign = randomUUID();
  await db
    .insert(workspaces)
    .values({ id: foreign, name: "Other", singleton: false });
  await person("outside", "member", true, foreign);
  await person("inactive", "member", false);
  await participant("solo", "outside");
  await participant("solo", "inactive");
  await empty();
  const choose = (id) =>
    run(deactivate, {
      ...target,
      expectedActive: true,
      projectOwners: [assignment("solo", id)],
    });
  for (const id of ["outside", "inactive", "second"])
    await assert.rejects(choose(id), invalid);
  await participant("solo", "first");
  await db.update(projects).set({ archived: true, repositoryInstalled: false });
  await participant("solo", "manager");
  const pending = {
    projectId: "solo",
    memberId: "first",
    login: "first",
    state: "pending",
    invitation: 42,
  };
  await db.insert(repositoryGrants).values(pending);
  assert.deepEqual((await run(plan, target)).projects[0].candidates, [
    candidate("first"),
    candidate("manager"),
  ]);
  assert.equal((await choose("first")).active, false);
  assert.deepEqual(await owners(), [assignment("solo", "first")]);
  const [unchanged] = await db.select().from(repositoryGrants);
  assert.equal(unchanged.state, "pending");
  assert.equal(unchanged.invitation, 42);
  assert.equal(
    await db.$count(projectAccessJobs, eq(projectAccessJobs.memberId, "first")),
    0,
  );
});

test("hidden projects and stale manager or approval data cannot be used to read or replace owners", async (t) => {
  const { db, owner, admin, former, first, project, participant, run, owners } =
    await fixture(t);
  await project("secret", "private", true);
  await participant("secret", "first");
  const args = {
    ...target,
    expectedActive: true,
    projectOwners: [assignment("secret", "first")],
  };
  for (const actor of [owner, admin, former, first]) {
    for (const [command, input] of [
      [plan, target],
      [deactivate, args],
    ]) {
      await assert.rejects(run(command, input, actor), (error) => {
        assert.equal(error.code, "forbidden");
        assert.doesNotMatch(error.message, /secret|first|example\.test/i);
        return true;
      });
    }
  }
  await participant("secret", "manager", "admin");
  for (const memberId of ["owner", "manager"]) {
    for (const command of [plan, deactivate])
      await assert.rejects(run(command, { memberId }), forbidden);
  }
  const delegated = { ...admin, agentId: randomUUID(), runId: randomUUID() };
  assert.equal(agentCommands.has(plan), false);
  await assert.rejects(run(plan, target, delegated), forbidden);
  await assert.rejects(run(deactivate, args, delegated), forbidden);
  await assert.rejects(
    run(deactivate, args, delegated, {
      approvedAction: {
        command: deactivate,
        callId: "test",
        effect: { command: deactivate, input: target },
      },
    }),
    forbidden,
  );
  await assert.rejects(
    run(deactivate, args, delegated, {
      approvedAction: {
        command: deactivate,
        callId: "test",
        effect: { command: deactivate, input: args },
      },
    }),
    forbidden,
  );
  await assert.rejects(
    run(deactivate, args, admin, {
      onBehalfOfCloudAgent: { id: "test", alias: "Agent" },
    }),
    forbidden,
  );
  await db
    .update(members)
    .set({ role: "admin" })
    .where(eq(members.id, "former"));
  await assert.rejects(run(plan, target), forbidden);
  await assert.rejects(run(deactivate, args), forbidden);
  await db
    .update(members)
    .set({ role: "member" })
    .where(eq(members.role, "admin"));
  await assert.rejects(run(plan, target), forbidden);
  await assert.rejects(run(deactivate, args), forbidden);
  assert.deepEqual(await owners(), [assignment("secret", "former")]);
  assert.equal(await db.$count(events), 0);
});

test("agent previews and approvals allow only the legacy member-only command", async (t) => {
  const { db, workspaceId, registry, admin, run } = await fixture(t);
  registerPublicActions(registry);
  registerActionApproval(registry);
  const channelId = randomUUID(),
    rootId = randomUUID(),
    answerId = randomUUID();
  const actor = { ...admin, agentId: randomUUID(), runId: randomUUID() };
  const deviceKey = "a".repeat(64);
  await db.insert(channels).values({
    id: channelId,
    workspaceId,
    creatorId: admin.memberId,
    type: "workspace",
    name: "General",
  });
  await db.insert(channelMembers).values({ channelId, userId: admin.memberId });
  const post = { channelId, rootId, authorId: admin.memberId, isPrivate: true };
  await db.insert(threads).values([
    {
      ...post,
      id: rootId,
      body: "Workspace settings",
      path: [],
      agentPostKind: "thread",
    },
    {
      ...post,
      id: answerId,
      parentThreadId: rootId,
      body: "Working",
      path: [rootId],
      agentPostKind: "answer",
    },
  ]);
  await db.insert(agentRuns).values({
    id: actor.runId,
    workspaceId,
    ownerId: admin.memberId,
    threadId: rootId,
    answerId,
    deviceHash: deviceHash(deviceKey),
    deviceName: "Fixture",
    harness: "codex",
    state: "running",
    startedAt: new Date().toISOString(),
  });
  const call = {
    runId: actor.runId,
    callId: randomUUID(),
    command: deactivate,
  };
  const request = { secret: randomUUID() };
  const preview = (input) =>
    requests.run(request, () =>
      run("agentRun.previewAction", { ...call, input }, actor),
    );
  const projectOwners = [assignment("private", "first")];
  for (const extra of [
    { projectOwners },
    { expectedActive: true, projectOwners },
    { expectedActive: false, projectOwners },
    { expectedActive: true, projectOwners: [] },
    { expectedActive: false },
  ]) {
    await assert.rejects(preview({ ...target, ...extra }), {
      name: "ZodError",
    });
  }
  assert.equal(await db.$count(agentActionCalls), 0);
  let confirmation;
  await assert.rejects(preview(target), (error) => {
    assert.equal(error.code, "confirmation_required");
    confirmation = error.httpDetails.confirm_token;
    return true;
  });
  const confirmed = {
    ...target,
    confirm_token: confirmation,
    reason: "Deactivate the selected member.",
  };
  const card = await preview(confirmed);
  assert.equal(card.requiresApproval, true);
  assert.deepEqual(card.effect, { command: deactivate, input: target });
  await run("agentRun.approveAction", {
    ...call,
    deviceKey,
    inputHash: card.inputHash,
    decision: "allow",
  });
  const result = await requests.run(request, () =>
    db.transaction((tx) =>
      executeDelegatedAction(registry, context(tx, actor), deactivate, {
        ...confirmed,
        callId: call.callId,
      }),
    ),
  );
  assert.equal(result.active, false);
});

test("the transfer hint is private to current managers who can perform the entire repair", async (t) => {
  const { db, owner, admin, first, project, participant, run } =
    await fixture(t);
  const hints = async (viewer, input = { includeDeactivated: true }) =>
    (await run("member.list", input, viewer)).members
      .filter((row) => Object.hasOwn(row, "needsOwnerTransfer"))
      .map((row) => [row.id, row.needsOwnerTransfer]);
  const needed = [["former", true]];
  await project("public");
  await participant("public", "first");
  assert.deepEqual(await hints(admin), []);
  await db
    .update(members)
    .set({ active: false })
    .where(eq(members.id, "former"));
  assert.deepEqual(await hints(admin, { status: "active" }), []);
  assert.deepEqual(await hints(admin, { status: "deactivated" }), needed);
  assert.deepEqual(await hints(owner, { status: "all" }), needed);
  assert.deepEqual(await hints(first), []);
  assert.deepEqual(await hints({ ...owner, agentId: randomUUID() }), []);
  await project("private", "private", true);
  assert.deepEqual(await hints(admin), []);
  assert.deepEqual(await hints(owner), []);
  await participant("private", "manager");
  await participant("private", "owner");
  assert.deepEqual(await hints(admin), needed);
  await db
    .update(members)
    .set({ role: "admin" })
    .where(eq(members.id, "former"));
  assert.deepEqual(await hints(admin), []);
  assert.deepEqual(await hints(owner), needed);
  await db
    .update(members)
    .set({ active: false })
    .where(eq(members.id, "owner"));
  assert.deepEqual(await hints(owner), []);
  await assert.rejects(run(plan, target, owner), forbidden);
  await assert.rejects(run(deactivate, target, owner), forbidden);
  await db.update(members).set({ active: true }).where(eq(members.id, "owner"));
  const selections = [
    assignment("public", "first"),
    assignment("private", "manager"),
  ];
  const result = await run(
    deactivate,
    {
      ...target,
      expectedActive: false,
      projectOwners: selections,
    },
    owner,
  );
  assert.equal(result.active, false);
  assert.equal(result.role, "admin");
  assert.deepEqual(await hints(owner), []);
  assert.equal(
    await db.$count(
      projectMembers,
      and(
        eq(projectMembers.projectId, "public"),
        eq(projectMembers.userId, "owner"),
      ),
    ),
    0,
  );
});

test("self, peer and owner management attempts fail before locking their sessions", async (t) => {
  const { db, registry, admin, person } = await fixture(t);
  await person("peer", "admin");
  const protectedIds = [admin.memberId, "peer", "owner"];
  await db.insert(session).values(
    protectedIds.map((userId) => ({
      id: randomUUID(),
      userId,
      token: randomUUID(),
      expiresAt: new Date(Date.now() + 60000),
    })),
  );
  await db.transaction(async (holding) => {
    await holding.select({ id: session.id }).from(session).for("update");
    await db.transaction(async (tx) => {
      await tx.execute(sql`set local lock_timeout = '2s'`);
      for (const memberId of protectedIds)
        await assert.rejects(
          registry.commands
            .get(deactivate)
            .run({ memberId }, context(tx, admin)),
          forbidden,
        );
    });
  });
});

test("a guarded project repair keeps the old member inactive", async (t) => {
  const { db, admin, project, participant, run, owners } = await fixture(t);
  await project("boodl", "private");
  await participant("boodl", "manager", "admin");
  await participant("boodl", "first");
  await db
    .update(members)
    .set({ active: false })
    .where(eq(members.id, "former"));
  const args = {
    ...target,
    expectedActive: false,
    projectOwners: [assignment("boodl", "first")],
  };
  const unguarded = { ...target, projectOwners: args.projectOwners };
  await assert.rejects(run(deactivate, unguarded), invalidInput);
  await assert.rejects(
    run(
      deactivate,
      args,
      { ...admin, agentId: randomUUID() },
      {
        approvedAction: {
          command: deactivate,
          callId: "test",
          effect: { command: deactivate, input: args },
        },
      },
    ),
    forbidden,
  );
  assert.equal((await run("member.get", target)).active, false);
  assert.deepEqual((await run(plan, target)).projects[0].candidates, [
    candidate("first"),
    candidate("manager"),
  ]);
  await assert.rejects(run(deactivate, target), {
    code: "project_owners_required",
  });
  await assert.rejects(run(deactivate, { ...args, expectedActive: true }), {
    code: "conflict",
  });
  assert.equal((await run(deactivate, args)).active, false);
  assert.deepEqual(await owners(), args.projectOwners);
  const { members: inactive } = await run("member.list", {
    status: "deactivated",
  });
  assert.equal(inactive.length, 1);
  assert.equal(Object.hasOwn(inactive[0], "needsOwnerTransfer"), false);
  assert.equal(await db.$count(projectAccessJobs), 0);
  assert.deepEqual(
    (await db.select().from(events)).map((e) => e.type),
    ["projects.ownerChanged"],
  );
});

test("a stale repair cannot deactivate a reactivated project owner even when the assignment is still valid", async (t) => {
  const { db, project, participant, run, owners } = await fixture(t);
  await project("boodl");
  await participant("boodl", "first");
  await db
    .update(members)
    .set({ active: false })
    .where(eq(members.id, "former"));
  const {
    projects: [owned],
  } = await run(plan, target);
  const projectOwners = [assignment(owned.id, owned.candidates[0].id)];
  await run("member.reactivate", target);
  await assert.rejects(
    run(deactivate, { ...target, projectOwners }),
    invalidInput,
  );
  await assert.rejects(
    run(deactivate, { ...target, expectedActive: false, projectOwners }),
    { code: "conflict" },
  );
  assert.equal((await run("member.get", target)).active, true);
  assert.deepEqual(await owners(), [assignment("boodl", "former")]);
  assert.equal(
    await db.$count(events, eq(events.type, "projects.ownerChanged")),
    0,
  );
});
