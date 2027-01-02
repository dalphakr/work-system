import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { promisify } from "node:util";
import { openDatabase } from "@work-system/db/connection";
import { members, models, workspaces } from "@work-system/db/schema/account";
import {
  channelMembers,
  channels,
  threads,
} from "@work-system/db/schema/conversations";
import {
  githubAccounts,
  githubApps,
  projectIssues,
  projectMembers,
  projects,
  repositoryGrants,
} from "@work-system/db/schema/projects";
import { eq } from "drizzle-orm";
import { startGithub } from "../../../../../tests/e2e/project-flow/github.ts";
import {
  createRepository,
  repositoryName,
} from "../../../../../tests/e2e/project-flow/repository.ts";
import { git } from "../../../../local/src/projects.ts";
import { listenToCommands } from "../../../test/command-http.fixture.mjs";
import { signup } from "../../../test/directory-session.fixture.mjs";
import { makeRegistry } from "../../commands.ts";
import { context } from "../../context.ts";
import { cliScript } from "./cli.ts";

const run = promisify(execFile);

async function githubToken(github, actor) {
  const verifier = `cloud-agent-delete-${actor}-verifier`;
  const challenge = createHash("sha256").update(verifier).digest("base64url");
  const response = await fetch(`${github.url}/login/oauth/access_token`, {
    method: "POST",
    headers: {
      accept: "application/json",
      "content-type": "application/json",
    },
    body: JSON.stringify({
      client_id: github.config.clientId,
      client_secret: github.config.clientSecret,
      code: github.code(actor, challenge),
      code_verifier: verifier,
    }),
  });
  const { access_token } = await response.json();
  assert(access_token);
  return access_token;
}

// P-277 / 04 9-17 / 완료 조건 56.2: permanently deleting an archived project
// goes through an approval card that re-verifies archived state, project owner,
// and exact name confirmation at execution time, deleting Work System data
// while keeping the GitHub repository intact (03 PJ-17).
test("04 9-17 / P-277: a Cloud Agent's archived project permanent deletion card re-verifies owner, archive state and exact name while keeping the GitHub repository", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "ws cloud agent project delete "));
  const repository = await createRepository(dir);
  const headBefore = (
    await git(repository.bare, "rev-parse", "refs/heads/main")
  ).trim();
  const github = await startGithub(repository);
  const host = await openDatabase(join(dir, "database"));
  t.after(async () => {
    await github.close();
    await host.close();
    await rm(dir, { recursive: true, force: true });
  });
  const githubCalls = [];
  const fetchOriginal = globalThis.fetch;
  t.mock.method(globalThis, "fetch", (input, init) => {
    const url = new URL(input);
    if (url.hostname === "api.github.com") {
      githubCalls.push(`${init?.method ?? "GET"} ${url.pathname}`);
      return fetchOriginal(
        new URL(url.pathname + url.search, github.url),
        init,
      );
    }
    return fetchOriginal(input, init);
  });

  const { db } = host,
    workspaceId = randomUUID(),
    secret = randomBytes(32).toString("hex");
  await db.insert(workspaces).values({ id: workspaceId, name: "Cloud" });
  // Project Admin is also workspace Owner to prove workspace role alone does
  // not grant project-owner deletion permission (03 PJ-11 / 02 P-04).
  const projectAdmin = await signup(host, "ProjectAdmin", workspaceId, secret);
  let projectOwner = await signup(host, "ProjectOwner", workspaceId, secret);
  const projectMember = await signup(
    host,
    "ProjectMember",
    workspaceId,
    secret,
  );
  await db
    .update(members)
    .set({ role: "owner" })
    .where(eq(members.id, projectAdmin.id));
  await db
    .update(members)
    .set({ role: "member" })
    .where(eq(members.id, projectOwner.id));
  await db
    .update(members)
    .set({ role: "member" })
    .where(eq(members.id, projectMember.id));
  await db.insert(models).values({
    workspaceId,
    creatorId: projectAdmin.id,
    modelId: "fixture",
    alias: "Fixture",
    baseUrl: "http://localhost",
    secret: "",
    keyLast4: "",
  });
  await db.insert(githubApps).values({
    ...github.config,
    workspaceId,
    callback: "https://example.test/github/callback",
  });
  await db.insert(githubAccounts).values([
    {
      workspaceId,
      memberId: projectOwner.id,
      githubId: "711",
      login: github.login("author"),
      token: await githubToken(github, "author"),
    },
    {
      workspaceId,
      memberId: projectAdmin.id,
      githubId: "712",
      login: github.login("reviewer"),
      token: await githubToken(github, "reviewer"),
    },
  ]);

  const general = randomUUID();
  await db.insert(channels).values({
    id: general,
    name: "general",
    creatorId: projectAdmin.id,
    type: "workspace",
    workspaceId,
  });
  await db.insert(channelMembers).values([
    { channelId: general, userId: projectAdmin.id },
    { channelId: general, userId: projectOwner.id },
    { channelId: general, userId: projectMember.id },
  ]);

  async function seedProject({
    name,
    identifier,
    visibility,
    archived,
    repo,
    repoId,
  }) {
    const projectId = randomUUID();
    const channelId = randomUUID();
    const issueId = randomUUID();
    await db.insert(projects).values({
      id: projectId,
      workspaceId,
      name,
      identifier,
      repository: repo,
      repositoryId: repoId,
      visibility,
      archived,
      defaultBranch: "main",
      lastIssueNumber: 1,
    });
    await db.insert(projectMembers).values([
      { projectId, userId: projectOwner.id, role: "owner" },
      { projectId, userId: projectAdmin.id, role: "admin" },
      { projectId, userId: projectMember.id, role: "member" },
    ]);
    await db.insert(repositoryGrants).values([
      {
        projectId,
        memberId: projectOwner.id,
        login: github.login("author"),
        state: "granted",
      },
      {
        projectId,
        memberId: projectAdmin.id,
        login: github.login("reviewer"),
        state: "granted",
      },
    ]);
    await db.insert(channels).values({
      id: channelId,
      workspaceId,
      projectId,
      type: "project",
      creatorId: projectOwner.id,
      name: identifier.toLowerCase(),
    });
    await db.insert(channelMembers).values([
      { channelId, userId: projectOwner.id },
      { channelId, userId: projectAdmin.id },
      { channelId, userId: projectMember.id },
    ]);
    await db.insert(threads).values({
      id: issueId,
      channelId,
      authorId: projectOwner.id,
      rootId: issueId,
      body: `Issue in ${name}`,
      isPrivate: false,
      path: [],
      publishedAt: new Date().toISOString(),
    });
    await db.insert(projectIssues).values({
      threadId: issueId,
      projectId,
      number: 1,
      title: `Issue in ${name}`,
    });
    return { projectId, channelId, issueId };
  }

  const launch = await seedProject({
    name: "Launch",
    identifier: "LCH",
    visibility: "public",
    archived: false,
    repo: repositoryName,
    repoId: "703",
  });
  const hidden = await seedProject({
    name: "Secret",
    identifier: "SEC",
    visibility: "private",
    archived: true,
    repo: "project-flow/secret",
    repoId: "704",
  });
  const second = await seedProject({
    name: "ArchiveTwo",
    identifier: "ARC",
    visibility: "public",
    archived: true,
    repo: "project-flow/archive-two",
    repoId: "705",
  });

  const registry = makeRegistry();
  const { invoke, origin } = await listenToCommands(t, db, registry, secret);
  const cli = join(dir, "work-system");
  await writeFile(cli, cliScript, { mode: 0o755 });
  const agentHome = join(dir, "agent home");
  async function agent(args, stdin = "") {
    const child = run("python3", [cli, ...args], {
      env: { PATH: process.env.PATH, HOME: agentHome },
    });
    child.child.stdin.end(stdin);
    try {
      return JSON.parse((await child).stdout);
    } catch (error) {
      if (!error.stderr) throw error;
      throw Object.assign(new Error(error.stderr), {
        code: JSON.parse(error.stderr).error.code,
      });
    }
  }
  const created = await invoke(projectMember, "cloudAgent.create", {
    service: "chatgpt_dot",
    alias: "Dot",
  });
  const dot = created.agent.id;
  await agent(["connect", origin, created.connection.code]);
  const { credential } = JSON.parse(
    await readFile(join(agentHome, ".work-system", "agent.json"), "utf8"),
  );
  const asAgent = (name, input) =>
    fetch(`${origin}/api/commands/${name}`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${credential}`,
      },
      body: JSON.stringify(input),
    });

  async function askDelete(projectId, text) {
    await invoke(projectMember, "thread.create", {
      channelId: general,
      body: `[@Dot](agent://${dot}) ${text}`,
    });
    const { mentions } = await agent(["mentions"]);
    assert.equal(mentions.length, 1);
    const id = randomUUID();
    const args = [
      "request-delete-project",
      mentions[0].requestId,
      projectId,
      "--reason",
      "Requested in #general.",
      "--id",
      id,
    ];
    const result = await agent(
      args,
      "Permanent deletion needs the project owner's confirmation.",
    );
    assert.equal(result.status, "pending");
    assert.deepEqual((await agent(["mentions"])).mentions, []);
    return { id, args, result };
  }
  const view = async (actor, id) =>
    (await invoke(actor, "cloudAgent.getRequest", { threadId: id })).request;
  const answer = (actor, id, decision, confirmName) =>
    invoke(actor, "cloudAgent.respondToRequest", {
      id,
      decision,
      ...(confirmName !== undefined ? { confirmName } : {}),
    });

  // 1. Active (unarchived) and private archived projects are refused at request
  // time and leave the mention waiting.
  await invoke(projectMember, "thread.create", {
    channelId: general,
    body: `[@Dot](agent://${dot}) delete Launch and Secret`,
  });
  const preMention = (await agent(["mentions"])).mentions[0];
  await assert.rejects(
    agent(
      [
        "request-delete-project",
        preMention.requestId,
        launch.projectId,
        "--reason",
        "x",
      ],
      "y",
    ),
    { code: "invalid_input" },
  );
  await assert.rejects(
    agent(
      [
        "request-delete-project",
        preMention.requestId,
        hidden.projectId,
        "--reason",
        "x",
      ],
      "y",
    ),
    { code: "not_found" },
  );
  await agent(
    ["reply", preMention.requestId],
    "Archive Launch before deleting it.",
  );

  // 2. Archive Launch, request permanent deletion, check permissions, wrong
  // confirmation name, and Deny leaving Launch archived.
  await invoke(projectOwner, "projects.archive", {
    projectId: launch.projectId,
    archived: true,
  });
  const first = await askDelete(launch.projectId, "delete archived Launch");
  // Retrying the same CLI id posts no duplicate card.
  assert.deepEqual(await agent(first.args, "retry"), first.result);
  const adminCard = await view(projectAdmin, first.id);
  assert.equal(adminCard.kind, "project.delete");
  assert.equal(adminCard.title, "Delete Launch?");
  assert.equal(adminCard.group, "Projects");
  assert.deepEqual(adminCard.project, {
    id: launch.projectId,
    name: "Launch",
    repository: repositoryName,
  });
  assert.equal(adminCard.confirmName, "Launch");
  assert.equal(adminCard.canDecide, false);
  assert.equal(adminCard.waitingFor, "Waiting for the owner of Launch.");
  assert.ok(adminCard.affected[0].includes("permanently deleted"));
  assert.ok(adminCard.affected[0].includes("GitHub repository is not deleted"));
  await assert.rejects(answer(projectAdmin, first.id, "allow", "Launch"), {
    code: "forbidden",
  });
  await assert.rejects(answer(projectMember, first.id, "allow", "Launch"), {
    code: "forbidden",
  });
  const agentReply = await asAgent("cloudAgent.respondToRequest", {
    id: first.id,
    decision: "allow",
    confirmName: "Launch",
  });
  assert.ok(!agentReply.ok, String(agentReply.status));

  // Project owner sees buttons, but missing or mistyped name is rejected while
  // keeping the request pending.
  assert.equal((await view(projectOwner, first.id)).canDecide, true);
  await assert.rejects(answer(projectOwner, first.id, "allow"), {
    code: "invalid_input",
  });
  await assert.rejects(answer(projectOwner, first.id, "allow", "launch"), {
    code: "invalid_input",
  });
  assert.equal((await view(projectOwner, first.id)).status, "pending");

  // Deny needs no name confirmation and leaves the project archived.
  const denied = await answer(projectOwner, first.id, "deny");
  assert.equal(denied.status, "denied");
  const [stillArchived] = await db
    .select()
    .from(projects)
    .where(eq(projects.id, launch.projectId));
  assert.equal(stillArchived?.archived, true);

  // 3. Re-verification at execution time: if Launch is unarchived after the
  // card was posted, Allow fails cleanly without deleting Launch or calling
  // GitHub.
  const stale = await askDelete(launch.projectId, "delete Launch again");
  await invoke(projectOwner, "projects.archive", {
    projectId: launch.projectId,
    archived: false,
  });
  const callsBeforeUnarchivedAllow = githubCalls.length;
  const unarchivedFailure = await answer(
    projectOwner,
    stale.id,
    "allow",
    "Launch",
  );
  assert.equal(unarchivedFailure.status, "allowed");
  assert.equal(
    unarchivedFailure.failure,
    "Couldn't delete Launch. Archive this project before deleting it.",
  );
  assert.deepEqual(githubCalls.slice(callsBeforeUnarchivedAllow), []);
  const [stillPresent] = await db
    .select()
    .from(projects)
    .where(eq(projects.id, launch.projectId));
  assert.equal(stillPresent?.archived, false);

  // 3b. Re-verification on rename while pending: renaming after the card was
  // posted fails cleanly on Allow without deleting or calling GitHub.
  await invoke(projectOwner, "projects.archive", {
    projectId: launch.projectId,
    archived: true,
  });
  const renameCard = await askDelete(launch.projectId, "delete before rename");
  await invoke(projectOwner, "projects.archive", {
    projectId: launch.projectId,
    archived: false,
  });
  await invoke(projectOwner, "projects.update", {
    projectId: launch.projectId,
    name: "LaunchRenamed",
  });
  await invoke(projectOwner, "projects.archive", {
    projectId: launch.projectId,
    archived: true,
  });
  // Typing the new name does not match the card's confirmName and keeps it pending.
  await assert.rejects(
    answer(projectOwner, renameCard.id, "allow", "LaunchRenamed"),
    { code: "invalid_input" },
  );
  assert.equal((await view(projectOwner, renameCard.id)).status, "pending");
  const callsBeforeRenamedAllow = githubCalls.length;
  const renamedFailure = await answer(
    projectOwner,
    renameCard.id,
    "allow",
    "Launch",
  );
  assert.equal(renamedFailure.status, "allowed");
  assert.equal(
    renamedFailure.failure,
    "Couldn't delete Launch. The project was renamed after this request.",
  );
  assert.deepEqual(githubCalls.slice(callsBeforeRenamedAllow), []);
  const [afterRename] = await db
    .select()
    .from(projects)
    .where(eq(projects.id, launch.projectId));
  assert.equal(afterRename?.name, "LaunchRenamed");
  assert.equal(afterRename?.archived, true);

  // Restore original name for subsequent steps.
  await invoke(projectOwner, "projects.archive", {
    projectId: launch.projectId,
    archived: false,
  });
  await invoke(projectOwner, "projects.update", {
    projectId: launch.projectId,
    name: "Launch",
  });
  await invoke(projectOwner, "projects.archive", {
    projectId: launch.projectId,
    archived: true,
  });

  // 3c. Ownership/permission change while pending (03 PJ-19): if ownership
  // transfers to projectAdmin via deactivation, the former owner can no longer
  // decide and the new owner can.
  const ownerChangeCard = await askDelete(
    second.projectId,
    "delete ArchiveTwo before owner change",
  );
  await invoke(projectAdmin, "member.deactivate", {
    memberId: projectOwner.id,
    expectedActive: true,
    projectOwners: [launch, hidden, second].map(({ projectId }) => ({
      projectId,
      memberId: projectAdmin.id,
    })),
  });
  await invoke(projectAdmin, "member.reactivate", {
    memberId: projectOwner.id,
  });
  projectOwner = await projectOwner.signInAgain(origin);
  assert.equal((await view(projectOwner, ownerChangeCard.id)).canDecide, false);
  await assert.rejects(
    answer(projectOwner, ownerChangeCard.id, "allow", "ArchiveTwo"),
    { code: "forbidden" },
  );
  assert.equal((await view(projectAdmin, ownerChangeCard.id)).canDecide, true);
  assert.equal(
    (await answer(projectAdmin, ownerChangeCard.id, "deny")).status,
    "denied",
  );
  // Restore projectOwner as owner of Launch and second for the rest of test 1.
  await db
    .update(projectMembers)
    .set({ role: "owner" })
    .where(eq(projectMembers.userId, projectOwner.id));
  await db
    .update(projectMembers)
    .set({ role: "admin" })
    .where(eq(projectMembers.userId, projectAdmin.id));

  // 4. Allow with exact name on archived public Launch: deletes Work System data
  // while keeping the isolated GitHub repository intact; retries stay allowed.
  const confirmed = await askDelete(
    launch.projectId,
    "permanently delete Launch",
  );
  const allowed = await answer(projectOwner, confirmed.id, "allow", "Launch");
  assert.equal(allowed.status, "allowed");
  assert.equal(allowed.failure, null);
  assert.equal(allowed.respondedBy, "ProjectOwner");

  // Work System project, channels, threads, issues and members are gone.
  assert.deepEqual(
    await db.select().from(projects).where(eq(projects.id, launch.projectId)),
    [],
  );
  assert.deepEqual(
    await db
      .select()
      .from(channels)
      .where(eq(channels.projectId, launch.projectId)),
    [],
  );
  assert.deepEqual(
    await db.select().from(threads).where(eq(threads.id, launch.issueId)),
    [],
  );
  assert.deepEqual(
    await db
      .select()
      .from(projectMembers)
      .where(eq(projectMembers.projectId, launch.projectId)),
    [],
  );

  // Isolated GitHub repository was never deleted and keeps its commit history.
  assert.equal(
    githubCalls.some((entry) => entry === `DELETE /repos/${repositoryName}`),
    false,
  );
  const headAfter = (
    await git(repository.bare, "rev-parse", "refs/heads/main")
  ).trim();
  assert.equal(headAfter, headBefore);

  // Resending Allow and resending CLI request return the recorded allowed card.
  const replayed = await answer(projectOwner, confirmed.id, "allow", "Launch");
  assert.equal(replayed.status, "allowed");
  assert.equal(replayed.failure, null);
  assert.equal((await agent(confirmed.args, "retry")).status, "allowed");

  // 5. Disconnecting the Agent cancels waiting permanent deletion requests.
  const waiting = await askDelete(second.projectId, "delete ArchiveTwo");
  await invoke(projectMember, "cloudAgent.disconnect", { id: dot });
  const canceled = await view(projectOwner, waiting.id);
  assert.equal(canceled.status, "canceled");
  assert.equal(canceled.canDecide, false);
  const [secondRow] = await db
    .select()
    .from(projects)
    .where(eq(projects.id, second.projectId));
  assert.equal(secondRow?.archived, true);
});

test("04 9-17 / P-277: pending project.delete card fails without deleting or calling GitHub if the project becomes private before or concurrently with Allow, while direct PJ-17 private delete still works", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "ws cloud agent delete vis "));
  const repository = await createRepository(dir);
  const headBefore = (
    await git(repository.bare, "rev-parse", "refs/heads/main")
  ).trim();
  const github = await startGithub(repository);
  const host = await openDatabase(join(dir, "database"));
  t.after(async () => {
    await github.close();
    await host.close();
    await rm(dir, { recursive: true, force: true });
  });
  const githubCalls = [];
  const fetchOriginal = globalThis.fetch;
  t.mock.method(globalThis, "fetch", (input, init) => {
    const url = new URL(input);
    if (url.hostname === "api.github.com") {
      githubCalls.push(`${init?.method ?? "GET"} ${url.pathname}`);
      return fetchOriginal(
        new URL(url.pathname + url.search, github.url),
        init,
      );
    }
    return fetchOriginal(input, init);
  });

  const { db } = host,
    workspaceId = randomUUID(),
    secret = randomBytes(32).toString("hex");
  await db.insert(workspaces).values({ id: workspaceId, name: "Cloud" });
  const projectOwner = await signup(host, "ProjectOwner", workspaceId, secret),
    projectAdmin = await signup(host, "ProjectAdmin", workspaceId, secret);
  await db
    .update(members)
    .set({ role: "owner" })
    .where(eq(members.id, projectOwner.id));
  await db
    .update(members)
    .set({ role: "member" })
    .where(eq(members.id, projectAdmin.id));
  await db.insert(models).values({
    workspaceId,
    creatorId: projectOwner.id,
    modelId: "fixture",
    alias: "Fixture",
    baseUrl: "http://localhost",
    secret: "",
    keyLast4: "",
  });
  await db.insert(githubApps).values({
    ...github.config,
    workspaceId,
    callback: "https://example.test/github/callback",
  });
  await db.insert(githubAccounts).values([
    {
      workspaceId,
      memberId: projectOwner.id,
      githubId: "711",
      login: github.login("author"),
      token: await githubToken(github, "author"),
    },
    {
      workspaceId,
      memberId: projectAdmin.id,
      githubId: "712",
      login: github.login("reviewer"),
      token: await githubToken(github, "reviewer"),
    },
  ]);

  const general = randomUUID();
  await db.insert(channels).values({
    id: general,
    name: "general",
    creatorId: projectOwner.id,
    type: "workspace",
    workspaceId,
  });
  await db.insert(channelMembers).values([
    { channelId: general, userId: projectOwner.id },
    { channelId: general, userId: projectAdmin.id },
  ]);

  async function seedArchivedPublic({
    name,
    identifier,
    repo,
    repoId,
    managed,
  }) {
    const projectId = randomUUID();
    const channelId = randomUUID();
    const issueId = randomUUID();
    await db.insert(projects).values({
      id: projectId,
      workspaceId,
      name,
      identifier,
      repository: repo,
      repositoryId: repoId,
      visibility: "public",
      archived: true,
      defaultBranch: "main",
      lastIssueNumber: 1,
    });
    await db.insert(projectMembers).values([
      { projectId, userId: projectOwner.id, role: "owner" },
      { projectId, userId: projectAdmin.id, role: "admin" },
    ]);
    await db.insert(repositoryGrants).values([
      {
        projectId,
        memberId: projectOwner.id,
        login: github.login("author"),
        state: "granted",
      },
      {
        projectId,
        memberId: projectAdmin.id,
        login: github.login("reviewer"),
        state: "granted",
        ...(managed
          ? {
              managed: true,
              verifiedPrior: true,
              inherited: false,
              previous: null,
            }
          : {}),
      },
    ]);
    await db.insert(channels).values({
      id: channelId,
      workspaceId,
      projectId,
      type: "project",
      creatorId: projectOwner.id,
      name: identifier.toLowerCase(),
    });
    await db.insert(channelMembers).values([
      { channelId, userId: projectOwner.id },
      { channelId, userId: projectAdmin.id },
    ]);
    await db.insert(threads).values({
      id: issueId,
      channelId,
      authorId: projectOwner.id,
      rootId: issueId,
      body: `Issue in ${name}`,
      isPrivate: false,
      path: [],
      publishedAt: new Date().toISOString(),
    });
    await db.insert(projectIssues).values({
      threadId: issueId,
      projectId,
      number: 1,
      title: `Issue in ${name}`,
    });
    return { projectId, channelId, issueId };
  }

  const launch = await seedArchivedPublic({
    name: "Launch",
    identifier: "LCH",
    repo: repositoryName,
    repoId: "703",
    managed: false,
  });
  const concurrent = await seedArchivedPublic({
    name: "Concurrent",
    identifier: "CON",
    repo: "project-flow/concurrent",
    repoId: "706",
    managed: true,
  });

  const registry = makeRegistry();
  const { invoke, origin } = await listenToCommands(t, db, registry, secret);
  const cli = join(dir, "work-system");
  await writeFile(cli, cliScript, { mode: 0o755 });
  const agentHome = join(dir, "agent home");
  async function agent(args, stdin = "") {
    const child = run("python3", [cli, ...args], {
      env: { PATH: process.env.PATH, HOME: agentHome },
    });
    child.child.stdin.end(stdin);
    try {
      return JSON.parse((await child).stdout);
    } catch (error) {
      if (!error.stderr) throw error;
      throw Object.assign(new Error(error.stderr), {
        code: JSON.parse(error.stderr).error.code,
      });
    }
  }
  const created = await invoke(projectOwner, "cloudAgent.create", {
    service: "chatgpt_dot",
    alias: "Dot",
  });
  const dot = created.agent.id;
  await agent(["connect", origin, created.connection.code]);

  async function askDelete(projectId, text) {
    await invoke(projectOwner, "thread.create", {
      channelId: general,
      body: `[@Dot](agent://${dot}) ${text}`,
    });
    const { mentions } = await agent(["mentions"]);
    assert.equal(mentions.length, 1);
    const id = randomUUID();
    const args = [
      "request-delete-project",
      mentions[0].requestId,
      projectId,
      "--reason",
      "Requested in #general.",
      "--id",
      id,
    ];
    const asked = await agent(args, "Please confirm permanent deletion.");
    assert.equal(asked.status, "pending");
    return { id, args };
  }

  // 1. Sequential visibility change while pending: unarchive -> private ->
  // re-archive. Allowing the card fails with the existing card failure path,
  // makes no remote GitHub calls, and leaves Work System data intact.
  const privateCard = await askDelete(launch.projectId, "delete Launch");
  await invoke(projectOwner, "projects.archive", {
    projectId: launch.projectId,
    archived: false,
  });
  await invoke(projectOwner, "projects.update", {
    projectId: launch.projectId,
    visibility: "private",
  });
  await invoke(projectAdmin, "projects.github.acceptInvitation", {
    projectId: launch.projectId,
  });
  await invoke(projectOwner, "projects.archive", {
    projectId: launch.projectId,
    archived: true,
  });

  const callsBeforeAllow = githubCalls.length;
  const result = await invoke(projectOwner, "cloudAgent.respondToRequest", {
    id: privateCard.id,
    decision: "allow",
    confirmName: "Launch",
  });
  assert.equal(result.status, "allowed");
  assert.equal(
    result.failure,
    "Couldn't delete Launch. This project is no longer public.",
  );
  assert.deepEqual(githubCalls.slice(callsBeforeAllow), []);
  assert.equal(
    (await agent(privateCard.args, "retry")).failure,
    result.failure,
  );

  const [stillExists] = await db
    .select()
    .from(projects)
    .where(eq(projects.id, launch.projectId));
  assert.equal(stillExists?.visibility, "private");
  assert.equal(stillExists?.archived, true);
  assert.equal(
    (
      await db
        .select()
        .from(channels)
        .where(eq(channels.projectId, launch.projectId))
    ).length,
    1,
  );
  assert.equal(
    (await db.select().from(threads).where(eq(threads.id, launch.issueId)))
      .length,
    1,
  );
  assert.equal(
    (
      await db
        .select()
        .from(repositoryGrants)
        .where(eq(repositoryGrants.projectId, launch.projectId))
    ).length,
    2,
  );

  // 2. Concurrent visibility change while Allow is in flight: the locked
  // mutating transaction waits for the concurrent project lock, sees the new
  // private visibility atomically, does not deadlock, makes no GitHub calls,
  // and leaves the project and its managed grant intact.
  const concurrentCard = await askDelete(
    concurrent.projectId,
    "delete Concurrent",
  );
  let lockedConcurrent;
  const concurrentHeld = new Promise((resolve) => {
    lockedConcurrent = resolve;
  });
  const concurrentChange = db.transaction(async (tx) => {
    await tx
      .select({ id: projects.id })
      .from(projects)
      .where(eq(projects.id, concurrent.projectId))
      .for("no key update");
    await tx
      .update(projects)
      .set({ visibility: "private" })
      .where(eq(projects.id, concurrent.projectId));
    lockedConcurrent();
    await new Promise((resolve) => setTimeout(resolve, 250));
  });
  await concurrentHeld;
  const callsBeforeConcurrentAllow = githubCalls.length;
  const [changeSettled, allowSettled] = await Promise.allSettled([
    concurrentChange,
    invoke(projectOwner, "cloudAgent.respondToRequest", {
      id: concurrentCard.id,
      decision: "allow",
      confirmName: "Concurrent",
    }),
  ]);
  assert.equal(changeSettled.status, "fulfilled");
  assert.equal(allowSettled.status, "fulfilled");
  assert.equal(allowSettled.value.status, "allowed");
  assert.equal(
    allowSettled.value.failure,
    "Couldn't delete Concurrent. This project is no longer public.",
  );
  assert.deepEqual(githubCalls.slice(callsBeforeConcurrentAllow), []);
  const [concurrentStillExists] = await db
    .select()
    .from(projects)
    .where(eq(projects.id, concurrent.projectId));
  assert.equal(concurrentStillExists?.visibility, "private");
  assert.equal(concurrentStillExists?.archived, true);
  assert.equal(
    (
      await db
        .select()
        .from(repositoryGrants)
        .where(eq(repositoryGrants.projectId, concurrent.projectId))
    ).length,
    2,
  );

  // 2b. Defense-in-depth in projects.delete under lock: calling projects.delete
  // with onBehalfOfCloudAgent on a private archived project rejects before
  // syncAccess or any DB deletion.
  const callsBeforeDirectAgentDelete = githubCalls.length;
  await assert.rejects(
    db.transaction((tx) =>
      registry.commands.get("projects.delete").run(
        { projectId: concurrent.projectId, confirmName: "Concurrent" },
        {
          ...context(tx, {
            memberId: projectOwner.id,
            workspaceId,
            role: "owner",
          }),
          onBehalfOfCloudAgent: { id: dot, alias: "Dot" },
        },
      ),
    ),
    { code: "conflict" },
  );
  assert.deepEqual(githubCalls.slice(callsBeforeDirectAgentDelete), []);
  assert.equal(
    (
      await db
        .select()
        .from(projects)
        .where(eq(projects.id, concurrent.projectId))
    ).length,
    1,
  );

  // 3. PJ-17 preserved: the human owner can still directly delete their own
  // archived private project (revoking managed collaborator access while
  // keeping the GitHub repository itself intact).
  const callsBeforeDirectDelete = githubCalls.length;
  const directDelete = await invoke(projectOwner, "projects.delete", {
    projectId: launch.projectId,
    confirmName: "Launch",
  });
  assert.deepEqual(directDelete, { ok: true });
  assert.ok(
    githubCalls
      .slice(callsBeforeDirectDelete)
      .includes(`DELETE /repos/${repositoryName}/collaborators/flow-reviewer`),
  );
  assert.deepEqual(
    await db.select().from(projects).where(eq(projects.id, launch.projectId)),
    [],
  );
  assert.deepEqual(
    await db
      .select()
      .from(channels)
      .where(eq(channels.projectId, launch.projectId)),
    [],
  );
  assert.deepEqual(
    await db.select().from(threads).where(eq(threads.id, launch.issueId)),
    [],
  );
  assert.deepEqual(
    await db
      .select()
      .from(projectMembers)
      .where(eq(projectMembers.projectId, launch.projectId)),
    [],
  );
  assert.equal(
    githubCalls.some((entry) => entry === `DELETE /repos/${repositoryName}`),
    false,
  );
  const headAfter = (
    await git(repository.bare, "rev-parse", "refs/heads/main")
  ).trim();
  assert.equal(headAfter, headBefore);
});
