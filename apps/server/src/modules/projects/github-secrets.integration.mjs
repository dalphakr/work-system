import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openDatabase } from "@work-system/db/connection";
import { workspaces } from "@work-system/db/schema/account";
import {
  githubAccounts,
  githubApps,
  githubRegistrations,
  githubSetups,
} from "@work-system/db/schema/projects";
import {
  openSecret,
  sealStoredGithubSecrets,
  unsealStoredGithubSecrets,
} from "./github-secrets.ts";

test("plain GitHub secrets are sealed once, still open, and unseal for an earlier release", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "ws-github-secrets-"));
  process.env.WORK_SYSTEM_DATA_DIR = dir;
  const { db, close } = await openDatabase(dir);
  t.after(async () => {
    await close();
    await rm(dir, { recursive: true, force: true });
  });
  const workspaceId = randomUUID();
  await db.insert(workspaces).values({ id: workspaceId, name: "Secrets" });
  const app = {
    workspaceId,
    appId: "1",
    clientId: "client",
    clientSecret: "client-secret",
    privateKey: "-----BEGIN PRIVATE KEY-----",
    organization: "fixture",
    callback: "https://example.test/github/callback",
  };
  await db.insert(githubApps).values({ ...app, installationId: "1" });
  await db
    .insert(githubRegistrations)
    .values({ ...app, name: "App", slug: "app" });
  await db.insert(githubSetups).values([
    {
      ...app,
      state: "configured",
      memberId: randomUUID(),
      expiresAt: new Date(Date.now() + 3600000),
    },
    {
      workspaceId,
      state: "started",
      memberId: randomUUID(),
      organization: "fixture",
      callback: app.callback,
      expiresAt: new Date(Date.now() + 3600000),
    },
  ]);
  await db.insert(githubAccounts).values([
    {
      workspaceId,
      memberId: randomUUID(),
      githubId: "701",
      login: "refreshing",
      token: "ghu_access",
      refreshToken: "ghr_refresh",
    },
    {
      workspaceId,
      memberId: randomUUID(),
      githubId: "702",
      login: "lasting",
      token: "gho_access",
      refreshToken: null,
    },
  ]);
  const read = async () => ({
    apps: await db.select().from(githubApps),
    registrations: await db.select().from(githubRegistrations),
    setups: await db.select().from(githubSetups).orderBy(githubSetups.state),
    accounts: await db
      .select()
      .from(githubAccounts)
      .orderBy(githubAccounts.githubId),
  });
  const plain = await read();
  await sealStoredGithubSecrets(db);
  const sealed = await read();
  const values = [
    [sealed.apps[0].clientSecret, "client-secret"],
    [sealed.apps[0].privateKey, app.privateKey],
    [sealed.registrations[0].clientSecret, "client-secret"],
    [sealed.registrations[0].privateKey, app.privateKey],
    [sealed.setups[0].clientSecret, "client-secret"],
    [sealed.setups[0].privateKey, app.privateKey],
    [sealed.accounts[0].token, "ghu_access"],
    [sealed.accounts[0].refreshToken, "ghr_refresh"],
    [sealed.accounts[1].token, "gho_access"],
  ];
  for (const [stored, plain] of values) {
    assert.match(stored, /^sealed:v1:/);
    assert.equal(await openSecret(stored), plain);
  }
  // Setups that have not created an App yet and tokens without refresh stay empty.
  assert.equal(sealed.setups[1].clientSecret, null);
  assert.equal(sealed.setups[1].privateKey, null);
  assert.equal(sealed.accounts[1].refreshToken, null);
  // A second start leaves the sealed values untouched.
  await sealStoredGithubSecrets(db);
  assert.deepEqual(await read(), sealed);
  // Unsealing restores every plain value, and running it again changes nothing.
  await unsealStoredGithubSecrets(db);
  assert.deepEqual(await read(), plain);
  await unsealStoredGithubSecrets(db);
  assert.deepEqual(await read(), plain);
});
