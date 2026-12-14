import assert from "node:assert/strict";
import {
  createHmac,
  generateKeyPairSync,
  randomBytes,
  randomUUID,
} from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openDatabase } from "@work-system/db/connection";
import { models, workspaces } from "@work-system/db/schema/account";
import {
  githubAccounts,
  githubInstallations,
} from "@work-system/db/schema/projects";
import { listenToCommands } from "../../../test/command-http.fixture.mjs";
import { signup } from "../../../test/directory-session.fixture.mjs";
import { makeRegistry } from "../../commands.ts";
import { githubWebhookRoute } from "../../github-webhook.ts";
import { receiveGithubCallback } from "./callback.ts";

// 03 GH-04: after the first installation the App is installed on more accounts.
test("GH-04 keeps every installation and reads each account with its own installation", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "ws-installations-"));
  process.env.WORK_SYSTEM_DATA_DIR = dir;
  const host = await openDatabase(dir);
  t.after(async () => {
    await host.close();
    await rm(dir, { recursive: true, force: true });
  });
  const wid = randomUUID(),
    secret = randomBytes(32).toString("hex");
  await host.db.insert(workspaces).values({ id: wid, name: "Installations" });
  const admin = await signup(host, "Admin", wid, secret);
  await host.db.insert(models).values({
    workspaceId: wid,
    creatorId: admin.id,
    modelId: "fixture",
    alias: "Test",
    baseUrl: "http://localhost",
    secret: "",
    keyLast4: "",
  });
  await host.db.insert(githubAccounts).values({
    workspaceId: wid,
    memberId: admin.id,
    githubId: "501",
    login: "admin-gh",
    token: "gho_admin",
  });
  const { origin, invoke } = await listenToCommands(
    t,
    host.db,
    makeRegistry(),
    secret,
  );
  const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const pem = privateKey.export({ type: "pkcs8", format: "pem" }).toString();
  const accounts = {
    77: { login: "first-org", type: "Organization" },
    78: { login: "second-org", type: "Organization" },
    79: { login: "admin-gh", type: "User" },
    80: { login: "someone-else", type: "User" },
    81: { login: "stranger-org", type: "Organization" },
  };
  let remoteApp = 88;
  const teamTokens = [];
  const api = globalThis.fetch;
  t.mock.method(globalThis, "fetch", async (url, init) => {
    if (new URL(url).origin === origin) return api(url, init);
    const { pathname: path } = new URL(url);
    const auth = init?.headers?.Authorization ?? "";
    if (path === "/app")
      return Response.json({
        id: 88,
        name: "Work System Installations",
        slug: "work-system-installations",
        owner: { login: "first-org", type: "Organization" },
      });
    const installation = /^\/app\/installations\/(\d+)$/.exec(path);
    if (installation) {
      const id = Number(installation[1]);
      return Response.json({
        id,
        app_id: remoteApp,
        account: accounts[id],
        repository_selection: id === 78 ? "selected" : "all",
        suspended_at: null,
      });
    }
    const token = /^\/app\/installations\/(\d+)\/access_tokens$/.exec(path);
    if (token)
      return Response.json({
        token: "installation-" + token[1],
        expires_at: new Date(Date.now() + 3600000).toISOString(),
      });
    if (path === "/installation/repositories")
      return Response.json({ total_count: 2, repositories: [] });
    const listed = /^\/user\/installations\/(\d+)\/repositories$/.exec(path);
    if (listed) {
      assert.equal(auth, "Bearer gho_admin");
      const owner = accounts[Number(listed[1])].login;
      return Response.json({
        total_count: 1,
        repositories: [
          {
            id: Number(listed[1]) * 10,
            full_name: owner + "/app",
            permissions: { admin: true },
          },
        ],
      });
    }
    const teams = /^\/orgs\/([^/]+)\/teams$/.exec(path);
    if (teams) {
      teamTokens.push([teams[1], auth]);
      return Response.json([{ slug: "core", name: "Core" }]);
    }
    assert.fail(path);
  });
  const c = (name, args = {}) => invoke(admin, "projects.github." + name, args);
  await c("configure", {
    organization: "first-org",
    appId: "88",
    installationId: "77",
    clientId: "client",
    clientSecret: "client-secret",
    privateKey: pem,
    callback: origin + "/github/callback",
  });
  // GitHub returns to the callback with the installation it made.
  const install = async (installationId, returnedId = installationId) => {
    const { state } = await c("beginInstallation");
    const returned = await receiveGithubCallback(
      host.db,
      new Request(
        `${origin}/github/callback?state=${state}&installation_id=${returnedId}`,
      ),
    );
    assert.equal(returned.status, 200);
    return c("installApp", { state, installationId });
  };

  // Install on another account (GH-04). A different App is still refused.
  remoteApp = 89;
  await assert.rejects(install("78"), { code: "invalid_installation" });
  remoteApp = 88;
  // Another account's installation of the public App is not this installation.
  await assert.rejects(install("81", "78"), { code: "invalid_installation" });
  assert.deepEqual(await install("78"), { ok: true });
  assert.deepEqual(await install("79"), { ok: true });
  assert.deepEqual(await install("80"), { ok: true });

  const status = await c("status");
  assert.equal(status.organization, "first-org");
  assert.deepEqual(
    status.management.installations.map((i) => [
      i.id,
      i.account.login,
      i.repositories,
    ]),
    [
      ["77", "first-org", "all"],
      ["78", "second-org", 2],
      ["79", "admin-gh", "all"],
      ["80", "someone-else", "all"],
    ],
  );
  assert.equal(
    status.management.installations[1].configureUrl,
    "https://github.com/organizations/second-org/settings/installations/78",
  );
  assert.equal((await host.db.select().from(githubInstallations)).length, 4);

  // github.listOwners: another member's personal account is not an owner.
  assert.deepEqual(await c("repositoryOwner"), {
    owner: "first-org",
    owners: [
      { login: "first-org" },
      { login: "second-org" },
      { login: "admin-gh" },
    ],
  });

  const repositories = await c("repositories", { page: 1 });
  assert.deepEqual(repositories.repositories, [
    "first-org/app",
    "second-org/app",
    "admin-gh/app",
    "someone-else/app",
  ]);
  assert.equal(repositories.hasMore, false);

  // Each organization's teams are read with that organization's installation.
  const teams = await c("teams", { query: "" });
  assert.deepEqual(
    teams.teams.map((team) => team.organization + "/" + team.slug),
    ["first-org/core", "second-org/core"],
  );
  assert.deepEqual(teamTokens, [
    ["first-org", "Bearer installation-77"],
    ["second-org", "Bearer installation-78"],
  ]);
});
