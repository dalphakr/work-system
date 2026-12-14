import assert from "node:assert/strict";
import { generateKeyPairSync, randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openDatabase } from "@work-system/db/connection";
import { members, user, workspaces } from "@work-system/db/schema/account";
import {
  githubAccounts,
  githubApps,
  githubChallenges,
  projectMembers,
  projects,
  repositoryGrants,
} from "@work-system/db/schema/projects";
import { eq } from "drizzle-orm";
import { context } from "../../context.ts";
import { Registry } from "../../registry.ts";
import { registerMembers } from "../account/members.ts";
import { registerMembership } from "./membership.ts";

const delay = (ms) => new Promise((done) => setTimeout(done, ms));

// Member M owns two private projects that also have member S, has a linked
// GitHub account with a pending connect challenge and holds an outstanding
// managed invitation on each.
async function fixture(t) {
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
  return { db, workspace, admin, owner, successor, projectIds, run };
}

/**
 * Runs a concurrent transaction that takes `hold` first and, 400ms after the
 * command started, does `then`. Both must commit: a command that emits and
 * only afterwards waits on a lock `hold` took deadlocks (40P01) once `then`
 * needs the command's event or row.
 */
async function crossing(db, hold, then, command) {
  let ready;
  const held = new Promise((done) => {
    ready = done;
  });
  const other = db.transaction(async (tx) => {
    await hold(tx);
    ready();
    await delay(400);
    await then(tx);
  });
  await held;
  const results = await Promise.allSettled([other, command()]);
  for (const result of results)
    assert.equal(
      result.status,
      "fulfilled",
      String(result.reason?.cause?.code ?? result.reason?.code),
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

test("deactivating a project owner while the poller holds a project does not deadlock", async (t) => {
  const { db, workspace, admin, owner, successor, projectIds, run } =
    await fixture(t);
  await pollerBeside(db, workspace, projectIds[1], () =>
    run("member.deactivate", { memberId: owner }, admin, "owner"),
  );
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
