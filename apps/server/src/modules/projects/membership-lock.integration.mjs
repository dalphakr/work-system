import assert from "node:assert/strict";
import { generateKeyPairSync, randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openDatabase } from "@work-system/db/connection";
import {
  delegatedSessions,
  members,
  session,
  user,
  workspaces,
} from "@work-system/db/schema/account";
import {
  githubAccounts,
  githubApps,
  githubChallenges,
  projectMembers,
  projects,
  repositoryGrants,
} from "@work-system/db/schema/projects";
import { and, eq, or, sql } from "drizzle-orm";
import { context } from "../../context.ts";
import { Registry } from "../../registry.ts";
import { hash, principal } from "../account/auth.ts";
import { registerMembers } from "../account/members.ts";
import { registerMembership } from "./membership.ts";

const delay = (ms) => new Promise((done) => setTimeout(done, ms));

// Member M owns two private projects that also have member S, has a linked
// GitHub account with a pending connect challenge and holds an outstanding
// managed invitation on each.
async function fixture(t, beforeHead) {
  const dir = await mkdtemp(join(tmpdir(), "membership lock order "));
  const { db, close } = await openDatabase(dir);
  t.after(async () => {
    await close();
    await rm(dir, { recursive: true, force: true });
  });
  const [workspace] = await db
    .insert(workspaces)
    .values({ name: "Membership lock order" })
    .returning();
  const admin = randomUUID(),
    owner = randomUUID(),
    successor = randomUUID();
  for (const [id, name, role] of [
    [admin, "Admin", "owner"],
    [owner, "Owner", "member"],
    [successor, "Successor", "member"],
  ]) {
    await db
      .insert(user)
      .values({ id, name, email: `${name.toLowerCase()}@example.test` });
    await db.insert(members).values({ id, workspaceId: workspace.id, role });
  }
  await db.insert(githubAccounts).values({
    workspaceId: workspace.id,
    memberId: owner,
    githubId: "801",
    login: "owner",
    token: "owner",
  });
  await db.insert(githubChallenges).values({
    state: randomUUID(),
    workspaceId: workspace.id,
    memberId: owner,
    verifier: "fixture",
    expiresAt: new Date(Date.now() + 600_000),
  });
  const projectIds = [randomUUID(), randomUUID()].sort();
  for (const [index, projectId] of projectIds.entries()) {
    await db.insert(projects).values({
      id: projectId,
      workspaceId: workspace.id,
      name: `Project ${index}`,
      identifier: `LOCK${index}`,
      repository: `fixture/project${index}`,
      repositoryId: `8${index}`,
      defaultBranch: "main",
      visibility: "private",
    });
    await db.insert(projectMembers).values([
      { projectId, userId: owner, role: "owner" },
      { projectId, userId: successor, role: "member" },
    ]);
    await db.insert(repositoryGrants).values({
      projectId,
      memberId: owner,
      login: "owner",
      state: "pending",
      managed: true,
      invitation: 42,
    });
  }
  const { privateKey } = generateKeyPairSync("rsa", {
    modulusLength: 2048,
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
    publicKeyEncoding: { type: "spki", format: "pem" },
  });
  await db.insert(githubApps).values({
    workspaceId: workspace.id,
    appId: "1",
    clientId: "fixture",
    clientSecret: "fixture",
    privateKey,
    organization: "fixture",
    installationId: "1",
    callback: "https://example.test/github/callback",
  });
  t.mock.method(globalThis, "fetch", async (url, init) => {
    const route = `${init.method} ${new URL(url).pathname}`;
    if (route === "POST /app/installations/1/access_tokens")
      return Response.json({ token: "installation" });
    if (route === "GET /installation/repositories")
      return Response.json({
        repositories: [{ id: 904, full_name: "fixture/joinable" }],
        total_count: 1,
      });
    if (route === "GET /user/801")
      return Response.json({ id: 801, login: "owner" });
    if (route === "GET /repos/fixture/joinable/collaborators/owner/permission")
      return Response.json({ permission: "write", user: { id: 801 } });
    if (beforeHead && route === "GET /repos/fixture/new-project")
      return Response.json({
        id: 903,
        full_name: "fixture/new-project",
        default_branch: "main",
        permissions: { admin: true },
      });
    if (
      beforeHead &&
      route === "GET /repos/fixture/new-project/git/ref/heads/main"
    ) {
      await beforeHead();
      return Response.json({ object: { type: "commit", sha: "a".repeat(40) } });
    }
    if (/^DELETE \/repos\/fixture\/project[01]\/invitations\/42$/.test(route))
      return new Response(null, { status: 204 });
    throw new Error(`Unexpected GitHub request ${route}`);
  });
  const registry = new Registry();
  registerMembers(registry);
  registerMembership(registry);
  const run = (name, input, memberId, role, extra) =>
    db.transaction((tx) =>
      registry.commands.get(name).run(input, {
        ...context(tx, { memberId, workspaceId: workspace.id, role }),
        ...extra,
      }),
    );
  return { db, workspace, admin, owner, successor, projectIds, registry, run };
}

/**
 * Runs a concurrent transaction that takes `hold` first and, 400ms after the
 * command started, does `then`. Both must commit: a command that emits and
 * only afterwards waits on a lock `hold` took deadlocks (40P01) once `then`
 * needs the command's event or row.
 */
async function crossing(db, hold, then, command) {
  const held = Promise.withResolvers();
  const other = db.transaction(async (tx) => {
    await hold(tx);
    held.resolve();
    await delay(400);
    await then(tx);
  });
  other.catch(held.reject);
  await held.promise;
  const results = await Promise.allSettled([other, command()]);
  for (const result of results)
    assert.equal(
      result.status,
      "fulfilled",
      String(
        result.reason?.cause?.code ?? result.reason?.code ?? result.reason,
      ),
    );
}

const emitFor = (tx, workspace, type, projectId) =>
  context(tx, {
    memberId: randomUUID(),
    workspaceId: workspace.id,
    role: "member",
  }).emit(
    type,
    type === "file.treeChanged"
      ? { projectId, commitSha: "c".repeat(40), paths: [] }
      : { projectId },
    { type: "project", id: projectId },
  );

// The project poller (default files, webhook sync) locks a project row and
// then emits.
const pollerBeside = (db, workspace, projectId, command) =>
  crossing(
    db,
    (tx) =>
      tx
        .select({ id: projects.id })
        .from(projects)
        .where(eq(projects.id, projectId))
        .for("no key update"),
    (tx) => emitFor(tx, workspace, "file.treeChanged", projectId),
    command,
  );

async function withAssignments(t, beforeHead) {
  const data = await fixture(t, beforeHead);
  const { db, admin, owner, successor, projectIds, run } = data;
  const projectOwners = projectIds.map((projectId) => ({
    projectId,
    memberId: successor,
  }));
  await db.insert(projectMembers).values(
    projectIds.map((projectId) => ({
      projectId,
      userId: admin,
      role: "admin",
    })),
  );
  const deactivate = () =>
    run(
      "member.deactivate",
      { memberId: owner, expectedActive: true, projectOwners },
      admin,
      "owner",
    );
  return { ...data, deactivate };
}

test("deactivating a project owner while the poller holds a project does not deadlock", async (t) => {
  const { db, workspace, successor, projectIds, deactivate } =
    await withAssignments(t);
  await pollerBeside(db, workspace, projectIds[1], deactivate);
  const owners = await db
    .select({
      projectId: projectMembers.projectId,
      userId: projectMembers.userId,
    })
    .from(projectMembers)
    .where(eq(projectMembers.role, "owner"))
    .orderBy(projectMembers.projectId);
  assert.deepEqual(
    owners,
    projectIds.map((projectId) => ({ projectId, userId: successor })),
  );
});

test("a request holding a target session can finish joining before deactivation locks the member", async (t) => {
  const { db, registry, workspace, admin, owner, deactivate } =
    await withAssignments(t);
  const projectId = randomUUID();
  await db.insert(projects).values({
    id: projectId,
    workspaceId: workspace.id,
    name: "Joinable",
    identifier: "JOIN",
    repository: "fixture/joinable",
    repositoryId: "904",
    defaultBranch: "main",
    visibility: "public",
  });
  await db
    .insert(projectMembers)
    .values({ projectId, userId: admin, role: "owner" });
  const expiresAt = new Date(Date.now() + 600_000);
  const bearer = randomUUID();
  await db.insert(session).values(
    ["a", "b"].map((id) => ({
      id,
      userId: owner,
      token: randomUUID(),
      expiresAt,
      lastUsedAt: new Date(0),
    })),
  );
  await db.insert(delegatedSessions).values({
    sessionId: "b",
    tokenHash: hash(bearer),
    agentId: "fixture",
    expiresAt,
  });
  let actor;
  await crossing(
    db,
    async (tx) => {
      const request = await principal(tx, {
        headers: new Headers({ authorization: `Bearer ${bearer}` }),
      });
      actor = request.actor;
      assert.equal(actor.memberId, owner);
      const [held] = await tx.select().from(session).where(eq(session.id, "b"));
      assert.ok(held.lastUsedAt.getTime() > 0);
    },
    async (tx) => {
      // Wait for an actual blocked request before taking the Join locks.
      const deadline = Date.now() + 5000;
      while (true) {
        const waiting = await tx.execute(sql`select 1 from pg_locks
          where not granted and pg_backend_pid() = any(pg_blocking_pids(pid)) limit 1`);
        if (waiting.length) break;
        assert.ok(
          Date.now() < deadline,
          "Deactivation never waited for the target session",
        );
        await delay(20);
      }
      const joined = await registry.commands
        .get("projects.join")
        .run({ projectId }, context(tx, actor));
      assert.equal(joined.role, "member");
    },
    deactivate,
  );
  assert.equal(await db.$count(session, eq(session.userId, owner)), 0);
  const [member] = await db.select().from(members).where(eq(members.id, owner));
  assert.equal(member.active, false);
  assert.equal(
    await db.$count(
      projectMembers,
      and(
        eq(projectMembers.projectId, projectId),
        eq(projectMembers.userId, owner),
      ),
    ),
    1,
  );
});

test("two nominees on both projects do not lock each other's unselected memberships", async (t) => {
  const {
    db,
    registry,
    workspace,
    admin,
    owner,
    successor,
    projectIds: [first, second],
  } = await withAssignments(t);
  await db.transaction(async (holding) => {
    const unrelated = await holding
      .select()
      .from(projectMembers)
      .where(
        or(
          and(
            eq(projectMembers.projectId, first),
            eq(projectMembers.userId, successor),
          ),
          and(
            eq(projectMembers.projectId, second),
            eq(projectMembers.userId, admin),
          ),
        ),
      )
      .for("update");
    assert.equal(unrelated.length, 2);
    await db.transaction(async (tx) => {
      await tx.execute(sql`set local lock_timeout = '2s'`);
      await registry.commands.get("member.deactivate").run(
        {
          memberId: owner,
          expectedActive: true,
          projectOwners: [
            { projectId: first, memberId: admin },
            { projectId: second, memberId: successor },
          ],
        },
        context(tx, {
          memberId: admin,
          workspaceId: workspace.id,
          role: "owner",
        }),
      );
    });
  });
  const owners = await db
    .select({ id: projectMembers.userId })
    .from(projectMembers)
    .where(eq(projectMembers.role, "owner"))
    .orderBy(projectMembers.projectId);
  assert.deepEqual(owners, [{ id: admin }, { id: successor }]);
});

test("a pending project creation cannot install a creator deactivated during GitHub setup", async (t) => {
  const { db, owner, run, deactivate } = await withAssignments(t, () =>
    deactivate(),
  );
  await assert.rejects(
    run(
      "projects.create",
      {
        repository: "fixture/new-project",
        identifier: "NEW",
        visibility: "private",
      },
      owner,
      "member",
    ),
    { code: "forbidden" },
  );
  assert.equal(await db.$count(projects), 2);
  assert.equal(
    await db.$count(
      members,
      and(eq(members.id, owner), eq(members.active, true)),
    ),
    0,
  );
});

test("a departing nominee invalidates the whole selection before any ownership event", async (t) => {
  const { db, workspace, projectIds, owner, successor, deactivate } =
    await withAssignments(t);
  const projectId = projectIds[1];
  await crossing(
    db,
    (tx) =>
      tx
        .delete(projectMembers)
        .where(
          and(
            eq(projectMembers.projectId, projectId),
            eq(projectMembers.userId, successor),
          ),
        ),
    (tx) => emitFor(tx, workspace, "projects.memberUpdated", projectId),
    () => assert.rejects(deactivate(), { code: "invalid_project_owner" }),
  );
  const owners = await db
    .select()
    .from(projectMembers)
    .where(eq(projectMembers.role, "owner"));
  assert.equal(owners.length, 2);
  assert.ok(owners.every((row) => row.userId === owner));
  const [target] = await db.select().from(members).where(eq(members.id, owner));
  assert.equal(target.active, true);
});

test("concurrent deactivation cannot leave a newly assigned project with an inactive owner", async (t) => {
  const { db, workspace, projectIds, owner, successor, run, deactivate } =
    await withAssignments(t);
  const manager = randomUUID();
  await db
    .insert(user)
    .values({ id: manager, name: "Manager", email: "manager@example.test" });
  await db
    .insert(members)
    .values({ id: manager, workspaceId: workspace.id, role: "admin" });
  await db.insert(projectMembers).values(
    projectIds.map((projectId) => ({
      projectId,
      userId: manager,
      role: "member",
    })),
  );
  const results = await Promise.allSettled([
    deactivate(),
    run("member.deactivate", { memberId: successor }, manager, "admin"),
  ]);
  assert.equal(
    results.filter((result) => result.status === "fulfilled").length,
    1,
  );
  const failed = results.find((result) => result.status === "rejected");
  assert.ok(
    ["project_owners_required", "invalid_project_owner"].includes(
      failed.reason.code,
    ),
    String(failed.reason.cause ?? failed.reason),
  );
  const owners = await db
    .select({ id: members.id, active: members.active })
    .from(projectMembers)
    .innerJoin(members, eq(members.id, projectMembers.userId))
    .where(eq(projectMembers.role, "owner"));
  const id = results[0].status === "fulfilled" ? successor : owner;
  assert.deepEqual(owners, Array(2).fill({ id, active: true }));
});

test("disconnecting GitHub while the poller holds a project does not deadlock", async (t) => {
  const { db, workspace, owner, projectIds, run } = await fixture(t);
  await pollerBeside(db, workspace, projectIds[1], () =>
    run("projects.github.disconnect", {}, owner, "member"),
  );
  assert.deepEqual(
    await db
      .select({ projectId: repositoryGrants.projectId })
      .from(repositoryGrants),
    [],
  );
  assert.deepEqual(
    await db.select({ memberId: githubAccounts.memberId }).from(githubAccounts),
    [],
  );
});

// projects.github.acceptInvitation locks the member's grant without the project
// and then emits projects.repositoryAccessChanged.
test("disconnecting GitHub while the member accepts an invitation does not deadlock", async (t) => {
  const { db, workspace, owner, projectIds, run } = await fixture(t);
  await crossing(
    db,
    (tx) =>
      tx
        .select({ projectId: repositoryGrants.projectId })
        .from(repositoryGrants)
        .where(eq(repositoryGrants.projectId, projectIds[1]))
        .for("update"),
    (tx) =>
      emitFor(tx, workspace, "projects.repositoryAccessChanged", projectIds[1]),
    () => run("projects.github.disconnect", {}, owner, "member"),
  );
  assert.deepEqual(
    await db
      .select({ projectId: repositoryGrants.projectId })
      .from(repositoryGrants),
    [],
  );
});

// projects.github.connect consumes its challenge first and then writes the
// account row.
test("disconnecting GitHub while the member finishes connecting does not deadlock", async (t) => {
  const { db, workspace, owner, run } = await fixture(t);
  await crossing(
    db,
    (tx) =>
      tx
        .delete(githubChallenges)
        .where(eq(githubChallenges.memberId, owner))
        .returning(),
    (tx) =>
      tx
        .insert(githubAccounts)
        .values({
          workspaceId: workspace.id,
          memberId: owner,
          githubId: "801",
          login: "owner",
          token: "renewed",
        })
        .onConflictDoUpdate({
          target: [githubAccounts.workspaceId, githubAccounts.memberId],
          set: { token: "renewed" },
        }),
    () => run("projects.github.disconnect", {}, owner, "member"),
  );
  assert.deepEqual(
    await db.select({ memberId: githubAccounts.memberId }).from(githubAccounts),
    [],
  );
  assert.deepEqual(
    await db.select({ state: githubChallenges.state }).from(githubChallenges),
    [],
  );
});

test("cloud agent projects.archive serializes visibility re-check with a concurrent private update without deadlocking", async (t) => {
  const { db, workspace, owner, projectIds, run } = await fixture(t);
  const projectId = projectIds[0];
  await db
    .update(projects)
    .set({ visibility: "public" })
    .where(eq(projects.id, projectId));
  let failure;
  await crossing(
    db,
    async (tx) => {
      await tx
        .select({ id: projects.id })
        .from(projects)
        .where(eq(projects.id, projectId))
        .for("no key update");
      await tx
        .update(projects)
        .set({ visibility: "private" })
        .where(eq(projects.id, projectId));
    },
    (tx) => emitFor(tx, workspace, "projects.updated", projectId),
    async () => {
      try {
        await run(
          "projects.archive",
          { projectId, archived: true },
          owner,
          "member",
          { onBehalfOfCloudAgent: { id: randomUUID(), alias: "Dot" } },
        );
      } catch (error) {
        failure = error;
      }
    },
  );
  assert.equal(failure?.code, "conflict");
  assert.equal(failure?.message, "This project is no longer public.");
  const [row] = await db
    .select({ visibility: projects.visibility, archived: projects.archived })
    .from(projects)
    .where(eq(projects.id, projectId));
  assert.deepEqual(row, { visibility: "private", archived: false });
});

test("direct human projects.archive and unarchive on a private project while the poller holds the project do not deadlock", async (t) => {
  const { db, workspace, owner, projectIds, run } = await fixture(t);
  const projectId = projectIds[1];
  await pollerBeside(db, workspace, projectId, () =>
    run("projects.archive", { projectId, archived: true }, owner, "member"),
  );
  assert.equal(
    (
      await db
        .select({ archived: projects.archived })
        .from(projects)
        .where(eq(projects.id, projectId))
    )[0]?.archived,
    true,
  );
  await pollerBeside(db, workspace, projectId, () =>
    run("projects.archive", { projectId, archived: false }, owner, "member"),
  );
  assert.equal(
    (
      await db
        .select({ archived: projects.archived })
        .from(projects)
        .where(eq(projects.id, projectId))
    )[0]?.archived,
    false,
  );
});
