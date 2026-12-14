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
  projectMembers,
  projects,
  repositoryGrants,
} from "@work-system/db/schema/projects";
import {
  grantCommands,
  managementCommands,
} from "@work-system/protocol/projects";
import { context } from "../../context.ts";
import { Registry } from "../../registry.ts";
import { registerMembership } from "./membership.ts";
import { accessSources } from "./repository-access.ts";

// 03 PJ-10.2 and completion condition 19.5~19.6: the access left after Work
// System revokes its grant is recorded, so an archived project still shows it.
test("PJ-10.2 records the access left after revocation and keeps it for an archived project", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "ws-remaining-access-"));
  const { db, close } = await openDatabase(dir);
  t.after(async () => {
    await close();
    await rm(dir, { recursive: true, force: true });
  });
  const workspaceId = randomUUID(),
    projectId = randomUUID(),
    owner = randomUUID(),
    reader = randomUUID(),
    orgMember = randomUUID();
  await db.insert(workspaces).values({ id: workspaceId, name: "Remaining" });
  await db.insert(projects).values({
    id: projectId,
    workspaceId,
    name: "Project C",
    identifier: "PRC",
    repository: "fixture/project-c",
    repositoryId: "7",
    defaultBranch: "main",
    visibility: "private",
  });
  const people = [
    [owner, "owner", "owner", "701"],
    [reader, "reader", "member", "702"],
    [orgMember, "org-member", "member", "703"],
  ];
  for (const [id, login, role, githubId] of people) {
    await db
      .insert(user)
      .values({ id, name: login, email: `${login}@example.test` });
    await db.insert(members).values({ id, workspaceId, role });
    await db.insert(projectMembers).values({ projectId, userId: id, role });
    await db
      .insert(githubAccounts)
      .values({ workspaceId, memberId: id, githubId, login, token: login });
  }
  // Work System raised the reader's direct read to write. The organization
  // member had no direct role before Work System gave one.
  await db.insert(repositoryGrants).values([
    { projectId, memberId: owner, login: "owner", state: "granted" },
    {
      projectId,
      memberId: reader,
      login: "reader",
      state: "granted",
      managed: true,
      previous: "pull",
      verifiedPrior: true,
      inherited: false,
    },
    {
      projectId,
      memberId: orgMember,
      login: "org-member",
      state: "granted",
      managed: true,
      verifiedPrior: true,
      inherited: true,
    },
  ]);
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
  // GitHub's permission sources. The reader's direct role goes back to read.
  const direct = { reader: "write", "org-member": "write" };
  const source = (typename, permission, roleName) => ({
    source: { __typename: typename },
    permission,
    roleName,
  });
  let githubDown = false;
  const writes = [];
  t.mock.method(globalThis, "fetch", async (url, init) => {
    const route = `${init.method} ${new URL(url).pathname}`;
    if (githubDown) throw new TypeError("fetch failed");
    if (route === "POST /app/installations/1/access_tokens")
      return Response.json({ token: "installation" });
    if (route === "GET /installation/repositories")
      return Response.json({
        repositories: [{ id: 7, full_name: "fixture/project-c" }],
        total_count: 1,
      });
    if (route === "GET /user/701")
      return Response.json({ id: 701, login: "owner" });
    if (route === "GET /repos/fixture/project-c/collaborators/owner/permission")
      return Response.json({ permission: "admin", user: { id: 701 } });
    if (route === "POST /graphql") {
      const { login } = JSON.parse(init.body).variables;
      const sources = [];
      if (direct[login])
        sources.push(
          source("Repository", direct[login].toUpperCase(), direct[login]),
        );
      if (login === "org-member")
        sources.push(source("Organization", "WRITE", "write"));
      return Response.json({
        data: {
          repository: {
            collaborators: {
              edges: [{ node: { login }, permissionSources: sources }],
              pageInfo: { hasNextPage: false, endCursor: null },
            },
          },
        },
      });
    }
    const collaborator =
      /^PUT \/repos\/fixture\/project-c\/collaborators\/([^/]+)$/.exec(route) ??
      /^DELETE \/repos\/fixture\/project-c\/collaborators\/([^/]+)$/.exec(
        route,
      );
    if (collaborator) {
      const login = collaborator[1];
      const body = init.body ? JSON.parse(init.body) : null;
      writes.push([init.method, login, body?.permission ?? null]);
      direct[login] = body?.permission === "pull" ? "read" : undefined;
      return new Response(null, { status: 204 });
    }
    throw Error(route);
  });
  const registry = new Registry();
  registerMembership(registry);
  const run = (c, input) =>
    db.transaction((tx) =>
      registry.commands
        .get(c.name)
        .run(
          input,
          context(tx, { workspaceId, memberId: owner, role: "owner" }),
        ),
    );
  const remaining = async () =>
    Object.fromEntries(
      (await run(grantCommands.list, { projectId })).grants
        .filter((g) => g.memberId !== owner)
        .map((g) => [g.login, [g.directPermission, g.inherited]]),
    );

  await run(managementCommands.changeMember, {
    projectId,
    userId: reader,
    role: null,
  });
  await run(managementCommands.changeMember, {
    projectId,
    userId: orgMember,
    role: null,
  });
  assert.deepEqual(writes, [
    ["PUT", "reader", "pull"],
    ["DELETE", "org-member", null],
  ]);
  const rows = await db.select().from(repositoryGrants);
  const byLogin = Object.fromEntries(rows.map((row) => [row.login, row]));
  assert.equal(byLogin.reader.state, "retained");
  assert.equal(byLogin.reader.remainingAccess, "previous");
  assert.equal(byLogin.reader.previous, "pull");
  assert.equal(byLogin["org-member"].remainingAccess, "organization");
  const shown = {
    reader: ["read", false],
    "org-member": [null, true],
  };
  assert.deepEqual(await remaining(), shown);

  // An archived project no longer reads GitHub and shows the recorded access.
  await run(managementCommands.archive, { projectId, archived: true });
  githubDown = true;
  assert.deepEqual(await remaining(), shown);
});

test("PJ-10.2 verifies remaining organization access when GitHub omits permission sources", async (t) => {
  let directStatus = 200;
  let membershipStatus = 204;
  let hasDirect = false;
  let isPrivate = true;
  const repo = "/repos/fixture/project-c";
  const member = { id: 900, login: "org-member" };
  const checkedPages = [];
  t.mock.method(globalThis, "fetch", async (input, options) => {
    const url = new URL(input);
    if (url.pathname === "/graphql") {
      assert.equal(options.method, "POST");
      return Response.json({
        data: {
          repository: {
            collaborators: {
              edges: [{ node: { login: member.login }, permissionSources: [] }],
              pageInfo: { hasNextPage: false, endCursor: null },
            },
          },
        },
      });
    }
    assert.equal(options.method, "GET");
    if (url.pathname === repo)
      return Response.json({
        private: isPrivate,
        owner: { type: "Organization", login: "fixture" },
      });
    if (url.pathname === "/orgs/fixture/members/org-member") {
      return membershipStatus === 204
        ? new Response(null, { status: 204 })
        : Response.json({}, { status: membershipStatus });
    }
    if (url.pathname === `${repo}/collaborators/org-member/permission`)
      return Response.json({ permission: "write", user: member });
    if (url.pathname === `${repo}/collaborators`) {
      assert.equal(url.searchParams.get("affiliation"), "direct");
      assert.equal(url.searchParams.get("per_page"), "100");
      const page = url.searchParams.get("page");
      checkedPages.push(page);
      if (directStatus !== 200)
        return Response.json({}, { status: directStatus });
      if (page === "1")
        return Response.json(
          Array.from({ length: 100 }, (_, i) => ({
            id: i + 1,
            login: `other-${i}`,
          })),
        );
      assert.equal(page, "2");
      return Response.json(hasDirect ? [member] : []);
    }
    assert.fail(url.pathname);
  });
  const read = () =>
    accessSources("fixture/project-c", member.login, "installation");
  assert.deepEqual(await read(), { direct: null, organization: true });
  assert.deepEqual(checkedPages, ["1", "2"]);
  const unverified = {
    message: "Repository permission sources are unavailable.",
  };
  hasDirect = true;
  await assert.rejects(read, unverified);
  hasDirect = false;
  directStatus = 403;
  await assert.rejects(read, unverified);
  directStatus = 200;
  membershipStatus = 404;
  await assert.rejects(read, unverified);
  membershipStatus = 204;
  isPrivate = false;
  await assert.rejects(read, unverified);
});
