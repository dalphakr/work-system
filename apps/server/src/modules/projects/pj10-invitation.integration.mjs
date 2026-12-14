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
  repositoryGrants,
} from "@work-system/db/schema/projects";
import {
  grantCommands,
  managementCommands,
  projectCommands,
} from "@work-system/protocol/projects";
import { and, eq } from "drizzle-orm";
import { context } from "../../context.ts";
import { Registry } from "../../registry.ts";
import { register as registerProjects } from "./index.ts";

async function setupFixture(t) {
  const dir = await mkdtemp(join(tmpdir(), "pj10-invitation-"));
  const { db, close } = await openDatabase(dir);
  t.after(async () => {
    await close();
    await rm(dir, { recursive: true, force: true });
  });
  const [workspace] = await db
    .insert(workspaces)
    .values({ name: "PJ-10 Invitation Workspace" })
    .returning();
  const ownerId = randomUUID();
  const memberBId = randomUUID();
  for (const [id, name, role] of [
    [ownerId, "Owner A", "owner"],
    [memberBId, "Member B", "member"],
  ]) {
    await db.insert(user).values({ id, name, email: `${id}@example.test` });
    await db.insert(members).values({ id, workspaceId: workspace.id, role });
  }
  await db.insert(githubAccounts).values([
    {
      workspaceId: workspace.id,
      memberId: ownerId,
      githubId: "9101",
      login: "owner-a",
      token: "owner-a-token",
    },
    {
      workspaceId: workspace.id,
      memberId: memberBId,
      githubId: "9102",
      login: "member-b",
      token: "member-b-token",
    },
  ]);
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

  const registry = new Registry();
  registerProjects(registry);
  const run = (command, actorId, role, input) =>
    db.transaction((tx) =>
      registry.commands.get(command.name).run(
        input,
        context(tx, {
          workspaceId: workspace.id,
          memberId: actorId,
          role,
        }),
      ),
    );
  return { db, workspace, ownerId, memberBId, run };
}

for (const status of [201, 204])
  test(`03 PJ-10.4: collaborator response ${status} grants access without a duplicate invitation`, async (t) => {
    const { db, ownerId, memberBId, run } = await setupFixture(t);
    let memberBPermission = "none";
    const calls = [];
    const acceptAuths = [];

    t.mock.method(globalThis, "fetch", async (url, init = {}) => {
      const method = init.method ?? "GET";
      const parsed = new URL(url);
      const route = `${method} ${parsed.pathname}`;
      calls.push(route);
      switch (route) {
        case "POST /app/installations/1/access_tokens":
          return Response.json({ token: "install-token" });
        case "GET /installation/repositories":
          return Response.json({
            repositories: [{ id: 501, full_name: "fixture/private-repo" }],
            total_count: 1,
          });
        case "GET /repos/fixture/private-repo":
          return Response.json({
            id: 501,
            full_name: "fixture/private-repo",
            permissions: { admin: true },
            default_branch: "main",
          });
        case "GET /repos/fixture/private-repo/git/ref/heads/main":
          return Response.json({
            object: { type: "commit", sha: "a".repeat(40) },
          });
        case "GET /user/9101":
          return Response.json({ id: 9101, login: "owner-a" });
        case "GET /user/9102":
          return Response.json({ id: 9102, login: "member-b" });
        case "GET /repos/fixture/private-repo/collaborators/owner-a/permission":
          return Response.json({ permission: "admin", user: { id: 9101 } });
        case "GET /repos/fixture/private-repo/collaborators/member-b/permission":
          return memberBPermission === "none"
            ? Response.json({ permission: "none", user: { id: 9102 } })
            : Response.json({
                permission: memberBPermission,
                user: { id: 9102 },
              });
        case "GET /repos/fixture/private-repo/invitations":
          return Response.json([]);
        case "PUT /repos/fixture/private-repo/collaborators/member-b":
          assert.equal(init.headers.Authorization, "Bearer install-token");
          if (status === 204) {
            memberBPermission = "write";
            return new Response(null, { status });
          }
          return Response.json(
            {
              id: 701,
              html_url: "https://github.com/fixture/private-repo/invitations",
            },
            { status: 201 },
          );
        case "PATCH /user/repository_invitations/701":
          acceptAuths.push(init.headers?.Authorization);
          memberBPermission = "write";
          return new Response(null, { status: 204 });
        default:
          throw new Error(`Unexpected GitHub route: ${route}`);
      }
    });

    const created = await run(managementCommands.create, ownerId, "owner", {
      repository: "fixture/private-repo",
      identifier: "AUTO",
      name: "Auto Accept Project",
      visibility: "private",
      memberIds: [ownerId],
    });

    await run(managementCommands.addMembers, ownerId, "owner", {
      projectId: created.id,
      memberIds: [memberBId],
    });

    await run(grantCommands.retry, memberBId, "member", {
      projectId: created.id,
      userId: memberBId,
    });
    assert.equal(
      calls.filter(
        (route) =>
          route === "PUT /repos/fixture/private-repo/collaborators/member-b",
      ).length,
      1,
    );
    assert.deepEqual(
      acceptAuths,
      status === 201 ? ["Bearer member-b-token"] : [],
    );
    const [grant] = await db
      .select()
      .from(repositoryGrants)
      .where(
        and(
          eq(repositoryGrants.projectId, created.id),
          eq(repositoryGrants.memberId, memberBId),
        ),
      );
    assert.equal(grant.state, "granted");
    assert.equal(grant.invitation, null);
    assert.equal(grant.invitationUrl, null);

    const memberView = await run(projectCommands.get, memberBId, "member", {
      projectId: created.id,
    });
    assert.equal(memberView.access, "granted");
    assert.equal(memberView.invitationUrl ?? null, null);
  });

test("03 PJ-10.4: failed auto-accept stores pending state and invitation_url, then clears on acceptance", async (t) => {
  const { db, ownerId, memberBId, run } = await setupFixture(t);
  let memberBPermission = "none";
  let allowAccept = false;
  const inviteUrl = "https://github.com/fixture/private-repo-2/invitations/702";

  t.mock.method(globalThis, "fetch", async (url, init = {}) => {
    const method = init.method ?? "GET";
    const parsed = new URL(url);
    const route = `${method} ${parsed.pathname}`;
    switch (route) {
      case "POST /app/installations/1/access_tokens":
        return Response.json({ token: "install-token" });
      case "GET /installation/repositories":
        return Response.json({
          repositories: [{ id: 502, full_name: "fixture/private-repo-2" }],
          total_count: 1,
        });
      case "GET /repos/fixture/private-repo-2":
        return Response.json({
          id: 502,
          full_name: "fixture/private-repo-2",
          permissions: { admin: true },
          default_branch: "main",
        });
      case "GET /repos/fixture/private-repo-2/git/ref/heads/main":
        return Response.json({
          object: { type: "commit", sha: "b".repeat(40) },
        });
      case "GET /user/9101":
        return Response.json({ id: 9101, login: "owner-a" });
      case "GET /user/9102":
        return Response.json({ id: 9102, login: "member-b" });
      case "GET /repos/fixture/private-repo-2/collaborators/owner-a/permission":
        return Response.json({ permission: "admin", user: { id: 9101 } });
      case "GET /repos/fixture/private-repo-2/collaborators/member-b/permission":
        return Response.json({
          permission: memberBPermission,
          user: { id: 9102 },
        });
      case "GET /repos/fixture/private-repo-2/invitations":
        return Response.json([]);
      case "PUT /repos/fixture/private-repo-2/collaborators/member-b":
        return Response.json({ id: 702, html_url: inviteUrl }, { status: 201 });
      case "PATCH /user/repository_invitations/702":
        assert.equal(init.headers?.Authorization, "Bearer member-b-token");
        if (!allowAccept)
          return Response.json(
            { message: "Resource not accessible by integration" },
            { status: 403 },
          );
        memberBPermission = "write";
        return new Response(null, { status: 204 });
      case "POST /graphql":
        return Response.json({
          data: {
            repository: {
              collaborators: {
                edges: [],
                pageInfo: { hasNextPage: false, endCursor: null },
              },
            },
          },
        });
      default:
        throw new Error(`Unexpected GitHub route: ${route}`);
    }
  });

  const created = await run(managementCommands.create, ownerId, "owner", {
    repository: "fixture/private-repo-2",
    identifier: "PEND",
    name: "Pending Invite Project",
    visibility: "private",
    memberIds: [ownerId],
  });

  await run(managementCommands.addMembers, ownerId, "owner", {
    projectId: created.id,
    memberIds: [memberBId],
  });

  const [pendingGrant] = await db
    .select()
    .from(repositoryGrants)
    .where(
      and(
        eq(repositoryGrants.projectId, created.id),
        eq(repositoryGrants.memberId, memberBId),
      ),
    );
  assert.equal(pendingGrant.state, "pending");
  assert.equal(pendingGrant.invitation, 702);
  assert.equal(pendingGrant.invitationUrl, inviteUrl);

  const memberView = await run(projectCommands.get, memberBId, "member", {
    projectId: created.id,
  });
  assert.equal(memberView.access, "pending");
  assert.equal(memberView.invitationUrl, inviteUrl);

  const accessStatus = await run(grantCommands.get, memberBId, "member", {
    projectId: created.id,
  });
  assert.equal(accessStatus.state, "pending");
  assert.equal(accessStatus.invitation, 702);
  assert.equal(accessStatus.invitationUrl, inviteUrl);

  const grantsList = await run(grantCommands.list, ownerId, "owner", {
    projectId: created.id,
  });
  const memberGrant = grantsList.grants.find((g) => g.memberId === memberBId);
  assert.equal(memberGrant?.invitationUrl, inviteUrl);

  // Member B later accepts the invitation; invitation and invitationUrl clear.
  allowAccept = true;
  await run(grantCommands.accept, memberBId, "member", {
    projectId: created.id,
  });
  const [granted] = await db
    .select()
    .from(repositoryGrants)
    .where(
      and(
        eq(repositoryGrants.projectId, created.id),
        eq(repositoryGrants.memberId, memberBId),
      ),
    );
  assert.equal(granted.state, "granted");
  assert.equal(granted.invitation, null);
  assert.equal(granted.invitationUrl, null);
  const afterView = await run(projectCommands.get, memberBId, "member", {
    projectId: created.id,
  });
  assert.equal(afterView.access, "granted");
  assert.equal(afterView.invitationUrl ?? null, null);
});
