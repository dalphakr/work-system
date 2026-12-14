import assert from "node:assert/strict";
import { generateKeyPairSync, randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openDatabase } from "@work-system/db/connection";
import { members, user, workspaces } from "@work-system/db/schema/account";
import { githubAccounts, githubApps } from "@work-system/db/schema/projects";
import { context } from "../../context.ts";
import { Registry } from "../../registry.ts";
import { registerGithub } from "./github.ts";

// 03 github.getStatus: every member reads the status. The App and installation
// links and the webhook controls are for Owner and Admin only.
test("a Member reads the GitHub status without the links and controls that manage it", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "ws-github-status-"));
  process.env.WORK_SYSTEM_DATA_DIR = dir;
  const { db, close } = await openDatabase(dir);
  t.after(async () => {
    await close();
    await rm(dir, { recursive: true, force: true });
  });
  const workspaceId = randomUUID(),
    adminId = randomUUID(),
    memberId = randomUUID();
  await db.insert(workspaces).values({ id: workspaceId, name: "Status" });
  await db.insert(user).values([
    { id: adminId, name: "Admin", email: "admin@example.test" },
    { id: memberId, name: "Member", email: "member@example.test" },
  ]);
  await db.insert(members).values([
    { id: adminId, workspaceId, role: "admin" },
    { id: memberId, workspaceId, role: "member" },
  ]);
  const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  await db.insert(githubApps).values({
    workspaceId,
    appId: "1",
    clientId: "client",
    clientSecret: "secret",
    privateKey: privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
    organization: "fixture-org",
    installationId: "7",
    callback: "https://example.test/github/callback",
  });
  await db.insert(githubAccounts).values({
    workspaceId,
    memberId: adminId,
    githubId: "701",
    login: "admin-gh",
    token: "gho_admin",
  });
  t.mock.method(globalThis, "fetch", async (url) => {
    const path = new URL(url).pathname;
    if (path === "/user") return Response.json({ id: 701, login: "admin-gh" });
    if (path === "/app")
      return Response.json({ name: "Work System", slug: "work-system" });
    if (path === "/app/installations/7")
      return Response.json({
        account: { login: "fixture-org", type: "Organization" },
        repository_selection: "all",
      });
    return new Response("not found", { status: 404 });
  });
  const registry = new Registry();
  registerGithub(registry);
  const status = registry.commands.get("projects.github.status");
  const read = (id, role) =>
    db.transaction((tx) =>
      status.run({}, context(tx, { workspaceId, memberId: id, role })),
    );

  const admin = await read(adminId, "admin");
  assert.equal(admin.organization, "fixture-org");
  assert.deepEqual(admin.management.app, {
    name: "Work System",
    editUrl:
      "https://github.com/organizations/fixture-org/settings/apps/work-system",
  });
  assert.equal(
    admin.management.installations[0].configureUrl,
    "https://github.com/organizations/fixture-org/settings/installations/7",
  );
  assert.equal(admin.management.webhook.secretConfigured, false);

  // Compare what goes over the wire, where undefined fields are absent.
  const member = JSON.parse(JSON.stringify(await read(memberId, "member")));
  assert.equal(member.configured, true);
  assert.equal(member.organization, "fixture-org");
  assert.equal(member.login, null);
  assert.deepEqual(member.management, {
    app: { name: "Work System" },
    installations: [
      {
        id: "7",
        account: { login: "fixture-org" },
        repositories: "all",
      },
    ],
    delivery: "polling",
    members: {
      total: 2,
      connected: 1,
      notConnected: [{ id: memberId, name: "Member" }],
    },
    error: null,
  });
});
