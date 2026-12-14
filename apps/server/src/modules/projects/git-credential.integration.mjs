import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openDatabase } from "@work-system/db/connection";
import { members, user, workspaces } from "@work-system/db/schema/account";
import {
  githubAccounts,
  projectMembers,
  projects,
  repositoryGrants,
} from "@work-system/db/schema/projects";
import { getGitCredential } from "@work-system/protocol/git-credential";
import { eq } from "drizzle-orm";
import { context } from "../../context.ts";
import { Registry } from "../../registry.ts";
import { requests } from "../account/request.ts";
import { deviceHash } from "../agent-runs/device.ts";
import { registerGitCredential } from "./git-credential.ts";
import { memberToken } from "./github.ts";

test("03 GH-10: only the member's desktop runtime receives its GitHub Git credential", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "ws-git-credential-"));
  process.env.WORK_SYSTEM_DATA_DIR = dir;
  const { db, close } = await openDatabase(dir);
  t.after(async () => {
    await close();
    await rm(dir, { recursive: true, force: true });
  });
  const workspaceId = randomUUID(),
    projectId = randomUUID(),
    author = randomUUID(),
    pending = randomUUID(),
    unconnected = randomUUID();
  await db.insert(workspaces).values({ id: workspaceId, name: "Git" });
  await db.insert(projects).values({
    id: projectId,
    workspaceId,
    name: "Project",
    identifier: "GIT",
    repository: "fixture/project",
    repositoryId: "7",
    defaultBranch: "main",
    visibility: "private",
  });
  for (const [id, login, state] of [
    [author, "member", "granted"],
    [pending, "pending", "invited"],
    [unconnected, null, null],
  ]) {
    await db.insert(user).values({
      id,
      name: login ?? "unconnected",
      email: id + "@example.test",
    });
    await db.insert(members).values({ id, workspaceId, role: "member" });
    await db
      .insert(projectMembers)
      .values({ projectId, userId: id, role: "member" });
    if (login)
      await db.insert(githubAccounts).values({
        workspaceId,
        memberId: id,
        githubId: login === "member" ? "702" : "703",
        login,
        token: "gho_" + login,
        expiresAt: new Date(Date.now() + 3_600_000),
      });
    if (state)
      await db
        .insert(repositoryGrants)
        .values({ projectId, memberId: id, login, state });
  }
  let profile = { name: "Member Name" };
  t.mock.method(globalThis, "fetch", async (url, init) => {
    assert.equal(new URL(url).pathname, "/user");
    assert.equal(
      new Headers(init.headers).get("authorization"),
      "Bearer gho_member",
    );
    return Response.json({ login: "member", id: 702, ...profile });
  });
  const registry = new Registry();
  registerGitCredential(registry);
  const key = randomBytes(32).toString("hex");
  const device = { deviceId: deviceHash(key), deviceKey: key };
  const call = (memberId, input, { headers = {}, agentId } = {}) =>
    db.transaction((tx) =>
      requests.run(
        { headers: new Headers(headers), sessionId: "session" },
        () =>
          registry.commands.get(getGitCredential.name).run(
            { projectId, author: false, ...device, ...input },
            context(tx, {
              workspaceId,
              memberId,
              role: "member",
              ...(agentId ? { agentId } : {}),
            }),
          ),
      ),
    );
  assert.deepEqual(await call(author, {}), {
    repository: "fixture/project",
    username: "x-access-token",
    password: "gho_member",
  });
  assert.deepEqual((await call(author, { author: true })).author, {
    name: "Member Name",
    email: "702+member@users.noreply.github.com",
  });
  profile = { name: null };
  assert.equal((await call(author, { author: true })).author.name, "member");
  const refused = (code) => (e) => e.code === code;
  // A browser page, an Agent and another device can't receive the token.
  await assert.rejects(
    call(author, {}, { headers: { origin: "https://example.test" } }),
    refused("forbidden"),
  );
  await assert.rejects(
    call(author, {}, { headers: { "sec-fetch-site": "same-origin" } }),
    refused("forbidden"),
  );
  await assert.rejects(
    call(author, {}, { agentId: randomUUID() }),
    refused("forbidden"),
  );
  await assert.rejects(
    call(author, { deviceKey: randomBytes(32).toString("hex") }),
    refused("forbidden"),
  );
  await assert.rejects(
    call(unconnected, {}),
    refused("github_account_missing"),
  );
  await assert.rejects(call(pending, {}), refused("repository_access_pending"));
  await assert.rejects(
    call(author, { projectId: randomUUID() }),
    refused("not_found"),
  );

  // Older GitHub Apps can issue account credentials with no expiration.
  // They remain usable for server-side GitHub API requests.
  await db
    .update(githubAccounts)
    .set({ expiresAt: null })
    .where(eq(githubAccounts.memberId, author));
  await assert.rejects(call(author, {}), (error) => {
    assert.equal(error.code, "github_git_token_expiry_required");
    assert.match(error.message, /enable expiring user access tokens/);
    return true;
  });
  await db.transaction(async (tx) => {
    assert.deepEqual(
      await memberToken(
        context(tx, { workspaceId, memberId: author, role: "member" }),
      ),
      { memberToken: "gho_member" },
    );
  });
});
