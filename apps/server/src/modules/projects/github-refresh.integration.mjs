import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openDatabase } from "@work-system/db/connection";
import { members, user, workspaces } from "@work-system/db/schema/account";
import { githubAccounts, githubApps } from "@work-system/db/schema/projects";
import { eq } from "drizzle-orm";
import { commandContext } from "../../context.ts";
import { memberToken } from "./github.ts";
import { openSecret } from "./github-secrets.ts";

test("a refreshed GitHub token survives the failure of the command that refreshed it", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "ws-github-refresh-"));
  process.env.WORK_SYSTEM_DATA_DIR = dir;
  const { db, close } = await openDatabase(dir);
  t.after(async () => {
    await close();
    await rm(dir, { recursive: true, force: true });
  });
  const workspaceId = randomUUID(),
    memberId = randomUUID();
  await db.insert(workspaces).values({ id: workspaceId, name: "Refresh" });
  await db
    .insert(user)
    .values({ id: memberId, name: "member", email: "member@example.test" });
  await db
    .insert(members)
    .values({ id: memberId, workspaceId, role: "member" });
  await db.insert(githubApps).values({
    workspaceId,
    appId: "1",
    clientId: "fixture",
    clientSecret: "fixture",
    privateKey: "unused",
    organization: "fixture",
    installationId: "1",
    callback: "https://example.test/github/callback",
  });
  await db.insert(githubAccounts).values({
    workspaceId,
    memberId,
    githubId: "702",
    login: "member",
    token: "expired",
    refreshToken: "old-refresh",
    expiresAt: new Date(Date.now() - 1000),
  });
  const refreshes = [];
  t.mock.method(globalThis, "fetch", async (url, init) => {
    assert.equal(new URL(url).pathname, "/login/oauth/access_token");
    refreshes.push(JSON.parse(init.body).refresh_token);
    return Response.json({
      access_token: "fresh",
      refresh_token: "new-refresh",
      expires_in: 28800,
    });
  });
  const actor = { workspaceId, memberId, role: "member" };
  const failure = new Error("the command failed after refreshing");
  await assert.rejects(
    db.transaction(async (tx) => {
      const ctx = commandContext(db, tx, actor, []);
      assert.deepEqual(await memberToken(ctx), { memberToken: "fresh" });
      throw failure;
    }),
    failure,
  );
  const [stored] = await db
    .select()
    .from(githubAccounts)
    .where(eq(githubAccounts.memberId, memberId));
  assert.match(stored.refreshToken, /^sealed:v1:/);
  assert.equal(await openSecret(stored.token), "fresh");
  assert.equal(await openSecret(stored.refreshToken), "new-refresh");
  // The next command uses the stored token and spends no refresh token.
  await db.transaction(async (tx) => {
    const ctx = commandContext(db, tx, actor, []);
    assert.deepEqual(await memberToken(ctx), { memberToken: "fresh" });
  });
  assert.deepEqual(refreshes, ["old-refresh"]);
});
