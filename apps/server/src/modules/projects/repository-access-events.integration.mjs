import assert from "node:assert/strict";
import { generateKeyPairSync, randomUUID } from "node:crypto";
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
import {
  githubAccounts,
  githubApps,
  projectMembers,
  projects,
  repositoryGrants,
} from "@work-system/db/schema/projects";
import { grantCommands } from "@work-system/protocol/projects";
import { eq } from "drizzle-orm";
import { context } from "../../context.ts";
import { Registry } from "../../registry.ts";
import { registerMembership } from "./membership.ts";
import { syncProjects } from "./sync.ts";
import { syncGithubWebhook } from "./webhook-sync.ts";

test("a repository grant transition emits once across polling, retry and invitation acceptance", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "ws-grant-events-"));
  const { db, close } = await openDatabase(dir);
  t.after(async () => {
    await close();
    await rm(dir, { recursive: true, force: true });
  });
  const workspaceId = randomUUID(),
    projectId = randomUUID(),
    owner = randomUUID(),
    member = randomUUID();
  await db.insert(workspaces).values({ id: workspaceId, name: "Grant events" });
  const repo = "fixture/project";
  const memberGithubId = "702";
  await db.insert(projects).values({
    id: projectId,
    workspaceId,
    name: "Project",
    identifier: "EVT",
    repository: repo,
    repositoryId: "7",
    defaultBranch: "main",
    visibility: "private",
  });
  for (const [id, login, role] of [
    [owner, "owner", "owner"],
    [member, "member", "member"],
  ]) {
    await db
      .insert(user)
      .values({ id, name: login, email: `${login}@example.test` });
    await db.insert(members).values({ id, workspaceId, role });
    await db.insert(projectMembers).values({ projectId, userId: id, role });
    await db.insert(githubAccounts).values({
      workspaceId,
      memberId: id,
      githubId: role === "owner" ? "701" : memberGithubId,
      login,
      token: login,
    });
    await db
      .insert(repositoryGrants)
      .values({ projectId, memberId: id, login, state: "granted" });
  }
  const { privateKey } = generateKeyPairSync("rsa", {
    modulusLength: 2048,
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
    publicKeyEncoding: { type: "spki", format: "pem" },
  });
  await db.insert(githubApps).values({
    workspaceId,
    appId: "1",
    clientId: "fixture",
    clientSecret: "fixture",
    privateKey,
    organization: "fixture",
    installationId: "1",
    callback: "https://example.test/github/callback",
  });
  let included = true,
    permission = "write",
    allowAcceptance = false,
    accepted = 0,
    treeReads = 0,
    readPermission;
  let canonicalLogin = "member",
    profileId = 702,
    profileStatus = 200,
    permissionUserId = 702;
  const unexpected = [],
    calls = [];
  t.mock.method(globalThis, "fetch", async (url, init) => {
    const route = `${init.method} ${new URL(url).pathname}`;
    calls.push(route);
    switch (route) {
      case "POST /app/installations/1/access_tokens":
        return Response.json({ token: "installation" });
      case "GET /user/701":
        return Response.json({ id: 701, login: "owner" });
      case "GET /user/702":
        return Response.json(
          { id: profileId, login: canonicalLogin },
          { status: profileStatus },
        );
      case "GET /installation/repositories":
        return Response.json({
          repositories: included ? [{ id: 7, full_name: repo }] : [],
          total_count: included ? 1 : 0,
        });
      case "GET /repos/fixture/project":
        return Response.json({ id: 7, default_branch: "main" });
      case "GET /repos/fixture/project/git/ref/heads/main":
        treeReads++;
        return Response.json({}, { status: 404 });
      case "GET /repos/fixture/project/collaborators/owner/permission":
        return Response.json({ permission: "admin" });
      case `GET /repos/fixture/project/collaborators/${canonicalLogin}/permission`:
        if (readPermission) await readPermission();
        return permission === "denied"
          ? Response.json({}, { status: 403 })
          : permission === "absent"
            ? Response.json({}, { status: 404 })
            : Response.json({ permission, user: { id: permissionUserId } });
      case "GET /repos/fixture/project/collaborators/member/permission":
        // After the rename another GitHub account owns the old login.
        return Response.json({ permission: "admin", user: { id: 999 } });
      case "GET /repos/fixture/project/invitations":
        return Response.json([]);
      case `PUT /repos/fixture/project/collaborators/${canonicalLogin}`:
        return Response.json({ id: 42 });
      case "PATCH /user/repository_invitations/42":
        assert.equal(init.headers.Authorization, "Bearer member");
        if (!allowAcceptance) return Response.json({}, { status: 403 });
        accepted++;
        permission = "write";
        return new Response(null, { status: 204 });
      default:
        unexpected.push(route);
        throw Error(route);
    }
  });
  const registry = new Registry();
  registerMembership(registry);
  const command = (c, memberId, input) =>
    db.transaction((tx) =>
      registry.commands.get(c.name).run(
        input,
        context(tx, {
          workspaceId,
          memberId,
          role: memberId === owner ? "owner" : "member",
        }),
      ),
    );
  const poll = () => syncProjects(db, context, true, () => false, false);
  const retry = () =>
    command(grantCommands.retry, owner, { projectId, userId: member });
  const accept = () => command(grantCommands.accept, member, { projectId });
  async function check(state, total) {
    const [grant] = await db
      .select()
      .from(repositoryGrants)
      .where(eq(repositoryGrants.memberId, member));
    assert.equal(grant.state, state);
    const notifications = await db
      .select()
      .from(events)
      .where(eq(events.type, "projects.repositoryAccessChanged"));
    assert.equal(notifications.length, total);
    for (const event of notifications) {
      assert.deepEqual(event.payload, { projectId });
      assert.deepEqual(event.audience, { type: "project", id: projectId });
    }
  }
  await poll();
  await check("granted", 0);
  permission = "denied";
  const readsBefore = treeReads;
  await syncProjects(
    db,
    context,
    true,
    () => false,
    false,
    () => false,
  );
  assert.equal(treeReads, readsBefore);
  await check("failed", 1);
  await poll();
  await retry();
  await check("failed", 1);
  included = false;
  permission = "write";
  await poll();
  await check("failed", 1);
  included = true;
  permission = "none";
  await Promise.all([poll(), retry()]);
  await check("pending", 2);

  // Hold the poll inside the provider call while the member accepts the invitation.
  const entered = Promise.withResolvers(),
    proceed = Promise.withResolvers();
  readPermission = async () => {
    entered.resolve();
    await proceed.promise;
  };
  const running = poll();
  await Promise.race([
    entered.promise,
    running.then(() =>
      assert.fail("Poll did not read the member's permission."),
    ),
  ]);
  allowAcceptance = true;
  const accepting = accept();
  proceed.resolve();
  await Promise.all([running, accepting]);
  allowAcceptance = false;
  readPermission = undefined;
  await check("granted", 3);
  assert.equal(accepted, 1);
  await Promise.all([poll(), retry(), accept()]);
  await check("granted", 3);
  assert.equal(accepted, 1);
  const deliver = (githubMemberId) =>
    db.transaction((tx) =>
      syncGithubWebhook(
        context(tx, { workspaceId, memberId: owner, role: "member" }),
        { projectId, event: "member", githubMemberId },
      ),
    );
  const collaborator =
    "GET /repos/fixture/project/collaborators/member/permission";
  await t.test(
    "only the linked account is reconciled and a poll or redelivery cannot duplicate its transition",
    async () => {
      permission = "none";
      const start = calls.length;
      await deliver(memberGithubId);
      assert.equal(
        calls.slice(start).filter((call) => call === collaborator).length,
        1,
      );
      assert.deepEqual(
        calls
          .slice(start)
          .filter((call) => call.includes("/collaborators/owner")),
        [],
      );
      await check("pending", 4);
      await Promise.all([deliver(memberGithubId), poll()]);
      await check("pending", 4);
      assert.equal(
        calls
          .slice(start)
          .filter(
            (call) =>
              call === "PUT /repos/fixture/project/collaborators/member",
          ).length,
        1,
      );

      permission = "write";
      await Promise.all([
        deliver(memberGithubId),
        deliver(memberGithubId),
        poll(),
      ]);
      await check("granted", 5);
      await deliver(memberGithubId);
      await check("granted", 5);
      assert.equal(accepted, 1);
    },
  );
  await t.test(
    "archived, unlinked, ineligible and excluded targets retain their grants",
    async () => {
      const elsewhere = randomUUID(),
        outsider = randomUUID();
      await db
        .insert(workspaces)
        .values({ id: elsewhere, name: "Other workspace", singleton: false });
      await db
        .insert(user)
        .values({ id: outsider, name: "Other", email: "other@example.test" });
      await db
        .insert(members)
        .values({ id: outsider, workspaceId: elsewhere, role: "member" });
      await db.insert(githubAccounts).values({
        workspaceId: elsewhere,
        memberId: outsider,
        githubId: "703",
        login: "member",
        token: "other",
      });

      const before = calls.length;
      await deliver("703");
      await deliver("999");
      await db
        .update(projects)
        .set({ archived: true })
        .where(eq(projects.id, projectId));
      await deliver(memberGithubId);
      await db
        .update(projects)
        .set({ archived: false })
        .where(eq(projects.id, projectId));
      await db
        .update(members)
        .set({ active: false })
        .where(eq(members.id, member));
      await deliver(memberGithubId);
      await db
        .update(members)
        .set({ active: true })
        .where(eq(members.id, member));
      assert.equal(calls.length, before);
      included = false;
      permission = "denied";
      await deliver(memberGithubId);
      assert.deepEqual(calls.slice(before), [
        "POST /app/installations/1/access_tokens",
        "GET /installation/repositories",
      ]);
      await check("granted", 5);
    },
  );
  await t.test(
    "public repository eligibility does not join the project or invent a personal failure during exclusion",
    async () => {
      await db.delete(projectMembers).where(eq(projectMembers.userId, member));
      await db
        .delete(repositoryGrants)
        .where(eq(repositoryGrants.memberId, member));
      const before = calls.length;
      await deliver(memberGithubId);
      assert.equal(calls.length, before);
      await db
        .update(projects)
        .set({ visibility: "public" })
        .where(eq(projects.id, projectId));
      included = false;
      await deliver(memberGithubId);
      assert.deepEqual(
        await db
          .select()
          .from(repositoryGrants)
          .where(eq(repositoryGrants.memberId, member)),
        [],
      );
      included = true;
      permission = "write";
      await deliver(memberGithubId);
      await check("granted", 6);
      assert.deepEqual(
        await db
          .select()
          .from(projectMembers)
          .where(eq(projectMembers.userId, member)),
        [],
      );
    },
  );
  await t.test(
    "a renamed collaborator's ID authenticates the login before permission checks and recovery invitations",
    async () => {
      await db
        .insert(projectMembers)
        .values({ projectId, userId: member, role: "member" });
      canonicalLogin = "renamed-member";
      const start = calls.length;
      const grant = () =>
        db
          .select()
          .from(repositoryGrants)
          .where(eq(repositoryGrants.memberId, member));
      const original = await grant();
      const unverified = (err) =>
        err.code === "github_identity_unverified" && err.status === 502;
      profileStatus = 404;
      await assert.rejects(deliver(memberGithubId), unverified);
      await poll();
      profileStatus = 200;
      profileId = 999;
      await assert.rejects(retry(), unverified);
      assert.deepEqual(await grant(), original);
      assert.equal(
        calls
          .slice(start)
          .filter(
            (path) =>
              path.includes("/collaborators/") && !path.includes("/owner/"),
          ).length,
        0,
      );

      profileId = 702;
      permissionUserId = 999;
      await assert.rejects(deliver(memberGithubId), unverified);
      assert.deepEqual(await grant(), original);
      permissionUserId = 702;
      permission = "absent";
      readPermission = async () => {
        canonicalLogin = "member-final";
      };
      await assert.rejects(retry(), unverified);
      readPermission = undefined;
      assert.deepEqual(await grant(), original);
      assert.equal(
        calls.slice(start).filter((path) => path.startsWith("PUT")).length,
        0,
      );
      await deliver(memberGithubId);
      const renamed = await grant();
      assert.equal(renamed[0].state, "pending");
      assert.equal(renamed[0].login, "member-final");
      await retry();
      permission = "write";
      await poll();
      await check("granted", 8);
      assert.deepEqual(
        calls.slice(start).filter((path) => path.startsWith("PUT")),
        ["PUT /repos/fixture/project/collaborators/member-final"],
      );
      assert.deepEqual(
        calls
          .slice(start)
          .filter(
            (path) =>
              path.includes("/collaborators/member/") ||
              path.endsWith("/collaborators/member"),
          ),
        [],
      );
    },
  );
  assert.deepEqual(unexpected, []);
});
