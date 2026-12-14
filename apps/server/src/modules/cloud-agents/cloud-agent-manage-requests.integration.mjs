import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { generateKeyPairSync, randomBytes, randomUUID } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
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
  githubApps,
  projectMembers,
  projects,
} from "@work-system/db/schema/projects";
import { eq } from "drizzle-orm";
import { listenToCommands } from "../../../test/command-http.fixture.mjs";
import { signup } from "../../../test/directory-session.fixture.mjs";
import { makeRegistry } from "../../commands.ts";
import { context } from "../../context.ts";
import { cliScript } from "./cli.ts";

const run = promisify(execFile);

// P-134: deleting, archiving and managing go through a card in the mention's
// discussion. Only the member who may take the action answers, and Allow runs
// the existing command as that member.
test("04 9-17 / P-134: a Cloud Agent's delete, archive and role requests wait for the member who may act", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "ws cloud agent manage "));
  const host = await openDatabase(join(dir, "database"));
  t.after(async () => {
    await host.close();
    await rm(dir, { recursive: true, force: true });
  });
  const { db } = host,
    workspaceId = randomUUID(),
    secret = randomBytes(32).toString("hex");
  await db.insert(workspaces).values({ id: workspaceId, name: "Cloud" });
  const a = await signup(host, "Owner", workspaceId, secret),
    b = await signup(host, "Member", workspaceId, secret),
    c = await signup(host, "Other", workspaceId, secret);
  await db.update(members).set({ role: "owner" }).where(eq(members.id, a.id));
  await db.update(members).set({ role: "member" }).where(eq(members.id, b.id));
  await db.update(members).set({ role: "member" }).where(eq(members.id, c.id));
  await db.insert(models).values({
    workspaceId,
    creatorId: a.id,
    modelId: "fixture",
    alias: "Fixture",
    baseUrl: "http://localhost",
    secret: "",
    keyLast4: "",
  });
  const general = randomUUID(),
    random = randomUUID(),
    projectId = randomUUID(),
    projectChannel = randomUUID();
  await db.insert(channels).values([
    {
      id: general,
      name: "general",
      creatorId: a.id,
      type: "workspace",
      workspaceId,
    },
    {
      id: random,
      name: "random",
      creatorId: a.id,
      type: "workspace",
      workspaceId,
    },
  ]);
  await db.insert(projects).values({
    id: projectId,
    workspaceId,
    name: "Launch",
    identifier: "LCH",
    repository: "project-flow/launch",
    repositoryId: "801",
    visibility: "public",
    defaultBranch: "main",
  });
  await db.insert(projectMembers).values([
    { projectId, userId: a.id, role: "owner" },
    { projectId, userId: b.id, role: "member" },
  ]);
  await db.insert(channels).values({
    id: projectChannel,
    workspaceId,
    projectId,
    type: "project",
    creatorId: a.id,
    name: "launch",
  });
  for (const channelId of [general, random])
    await db.insert(channelMembers).values([
      { channelId, userId: a.id },
      { channelId, userId: b.id },
      { channelId, userId: c.id },
    ]);
  await db.insert(channelMembers).values([
    { channelId: projectChannel, userId: a.id },
    { channelId: projectChannel, userId: b.id },
  ]);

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
  const created = await invoke(b, "cloudAgent.create", {
    service: "chatgpt_dot",
    alias: "Dot",
  });
  const dot = created.agent.id;
  await agent(["connect", origin, created.connection.code]);

  // A member mentions Dot in #general; Dot answers with a card.
  async function ask(command, ids, text) {
    await invoke(b, "thread.create", {
      channelId: general,
      body: "[@Dot](agent://" + dot + ") " + text,
    });
    const { mentions } = await agent(["mentions"]);
    assert.equal(mentions.length, 1);
    const id = randomUUID();
    const args = [
      command,
      mentions[0].requestId,
      ...ids,
      "--reason",
      "Asked in #general.",
      "--id",
      id,
    ];
    const result = await agent(args, "This needs a member's approval.");
    assert.equal(result.status, "pending");
    assert.deepEqual((await agent(["mentions"])).mentions, []);
    return { id, args };
  }
  const view = async (member, id) =>
    (await invoke(member, "cloudAgent.getRequest", { threadId: id })).request;
  const answer = (member, id, decision) =>
    invoke(member, "cloudAgent.respondToRequest", { id, decision });

  // Deleting a post: only its author answers.
  const post = await invoke(c, "thread.create", {
    channelId: general,
    body: "The release moves to **Dec 11**.",
  });
  const postId = post.thread?.id ?? post.id;
  const deletion = await ask("request-delete", [postId], "delete Other's post");
  let request = await view(a, deletion.id);
  assert.equal(request.kind, "thread.delete");
  assert.equal(request.title, "Delete this thread?");
  assert.equal(request.group, "Posts");
  assert.equal(request.target, undefined);
  assert.equal(request.post.author, "Other");
  assert.equal(request.post.channel, "#general");
  assert.equal(request.post.excerpt, "The release moves to Dec 11.");
  assert.deepEqual(request.affected, ["Everyone in #general"]);
  assert.equal(request.canDecide, false);
  assert.equal(request.waitingFor, "Waiting for Other.");
  await assert.rejects(answer(a, deletion.id, "allow"), {
    code: "forbidden",
  });
  assert.equal((await view(c, deletion.id)).canDecide, true);
  assert.equal((await answer(c, deletion.id, "allow")).status, "allowed");
  const [deleted] = await db
    .select()
    .from(threads)
    .where(eq(threads.id, postId));
  assert.ok(deleted.deletedAt);
  assert.equal((await agent(deletion.args, "x")).status, "allowed");

  // Archiving a channel: a channel manager answers; Deny leaves it open.
  const archive = await ask(
    "request-archive-channel",
    [random],
    "archive #random",
  );
  request = await view(c, archive.id);
  assert.equal(request.title, "Archive #random?");
  assert.deepEqual(request.changes, [
    { property: "Channel", from: "Active", to: "Archived" },
  ]);
  assert.deepEqual(request.affected, ["3 members of #random"]);
  assert.equal(
    request.waitingFor,
    "Waiting for a member who can manage #random.",
  );
  assert.equal((await answer(a, archive.id, "deny")).status, "denied");
  const second = await ask(
    "request-archive-channel",
    [random],
    "archive #random now",
  );
  const archived = await answer(a, second.id, "allow");
  assert.equal(archived.status, "allowed");
  assert.equal(archived.failure, null);
  const [randomRow] = await db
    .select()
    .from(channels)
    .where(eq(channels.id, random));
  assert.equal(randomRow.archived, true);
  // An archived channel can't be asked for again.
  await invoke(b, "thread.create", {
    channelId: general,
    body: "[@Dot](agent://" + dot + ") again",
  });
  const again = (await agent(["mentions"])).mentions[0];
  await assert.rejects(
    agent(
      ["request-archive-channel", again.requestId, random, "--reason", "x"],
      "y",
    ),
    { code: "invalid_input" },
  );
  // The refused request leaves the mention waiting for an answer.
  await agent(["reply", again.requestId], "#random is already archived.");

  // Archiving a project: its owner or an admin answers.
  const project = await ask(
    "request-archive-project",
    [projectId],
    "archive Launch",
  );
  request = await view(b, project.id);
  assert.equal(request.title, "Archive Launch?");
  assert.equal(request.group, "Projects");
  assert.deepEqual(request.affected, ["2 members of Launch"]);
  assert.equal(request.waitingFor, "Waiting for an owner or admin of Launch.");
  await assert.rejects(answer(b, project.id, "allow"), { code: "forbidden" });
  assert.equal((await answer(a, project.id, "allow")).failure, null);
  const [projectRow] = await db
    .select()
    .from(projects)
    .where(eq(projects.id, projectId));
  assert.equal(projectRow.archived, true);

  // Changing a role: only the workspace owner answers; the Agent never does.
  const role = await ask(
    "request-role",
    [c.id, "admin"],
    "make Other an admin",
  );
  request = await view(b, role.id);
  assert.equal(request.title, "Change Other's role?");
  assert.equal(request.group, "Members");
  assert.deepEqual(request.changes, [
    { property: "Role", from: "Member", to: "Admin" },
  ]);
  assert.equal(request.waitingFor, "Waiting for the workspace owner.");
  await assert.rejects(answer(b, role.id, "allow"), { code: "forbidden" });
  assert.equal((await answer(a, role.id, "allow")).failure, null);
  const [cRow] = await db.select().from(members).where(eq(members.id, c.id));
  assert.equal(cRow.role, "admin");

  // A change that fails after Allow shows why on the card.
  const back = await ask(
    "request-role",
    [c.id, "member"],
    "make Other a member again",
  );
  // Ownership moved to Other in the meantime, and no one changes their own
  // role.
  await db.update(members).set({ role: "admin" }).where(eq(members.id, a.id));
  await db.update(members).set({ role: "owner" }).where(eq(members.id, c.id));
  await assert.rejects(answer(a, back.id, "allow"), { code: "forbidden" });
  const failed = await answer(c, back.id, "allow");
  assert.equal(failed.status, "allowed");
  assert.equal(
    failed.failure,
    "Couldn't change Other's role. Permission denied.",
  );
  await db.update(members).set({ role: "admin" }).where(eq(members.id, c.id));
  await db.update(members).set({ role: "owner" }).where(eq(members.id, a.id));

  // Disconnecting the Agent cancels its waiting requests.
  const waiting = await ask("request-role", [c.id, "member"], "one more time");
  await invoke(b, "cloudAgent.disconnect", { id: dot });
  assert.equal((await view(a, waiting.id)).status, "canceled");
});

test("04 9-17 / 03 PJ-11·PJ-16: pending project.archive card re-checks public eligibility under lock while preserving admin approval, card history, and direct private archive/unarchive", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "ws cloud agent archive vis "));
  const host = await openDatabase(join(dir, "database"));
  t.after(async () => {
    await host.close();
    await rm(dir, { recursive: true, force: true });
  });
  const githubCalls = [];
  const fetchOriginal = globalThis.fetch;
  t.mock.method(globalThis, "fetch", (input, init) => {
    const url = new URL(input);
    if (url.hostname === "api.github.com") {
      const route = `${init?.method ?? "GET"} ${url.pathname}`;
      githubCalls.push(route);
      if (route === "POST /app/installations/1/access_tokens")
        return Promise.resolve(Response.json({ token: "installation" }));
      throw new Error(`Unexpected GitHub request ${route}`);
    }
    return fetchOriginal(input, init);
  });

  const { db } = host,
    workspaceId = randomUUID(),
    secret = randomBytes(32).toString("hex");
  await db.insert(workspaces).values({ id: workspaceId, name: "Cloud" });
  const wsOwner = await signup(host, "WorkspaceOwner", workspaceId, secret),
    projectOwner = await signup(host, "ProjectOwner", workspaceId, secret),
    projectAdmin = await signup(host, "ProjectAdmin", workspaceId, secret),
    projectMember = await signup(host, "ProjectMember", workspaceId, secret);
  await db
    .update(members)
    .set({ role: "owner" })
    .where(eq(members.id, wsOwner.id));
  for (const m of [projectOwner, projectAdmin, projectMember])
    await db
      .update(members)
      .set({ role: "member" })
      .where(eq(members.id, m.id));
  await db.insert(models).values({
    workspaceId,
    creatorId: wsOwner.id,
    modelId: "fixture",
    alias: "Fixture",
    baseUrl: "http://localhost",
    secret: "",
    keyLast4: "",
  });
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

  const general = randomUUID();
  await db.insert(channels).values({
    id: general,
    name: "general",
    creatorId: wsOwner.id,
    type: "workspace",
    workspaceId,
  });
  await db.insert(channelMembers).values([
    { channelId: general, userId: wsOwner.id },
    { channelId: general, userId: projectOwner.id },
    { channelId: general, userId: projectAdmin.id },
    { channelId: general, userId: projectMember.id },
  ]);

  async function seedProject({ name, identifier, repoId, visibility }) {
    const projectId = randomUUID();
    await db.insert(projects).values({
      id: projectId,
      workspaceId,
      name,
      identifier,
      repository: `fixture/${identifier.toLowerCase()}`,
      repositoryId: repoId,
      visibility,
      defaultBranch: "main",
    });
    await db.insert(projectMembers).values([
      { projectId, userId: projectOwner.id, role: "owner" },
      { projectId, userId: projectAdmin.id, role: "admin" },
      { projectId, userId: projectMember.id, role: "member" },
    ]);
    return projectId;
  }

  const alphaId = await seedProject({
    name: "Alpha",
    identifier: "ALP",
    repoId: "901",
    visibility: "public",
  });
  const betaId = await seedProject({
    name: "Beta",
    identifier: "BET",
    repoId: "902",
    visibility: "public",
  });
  const concurrentId = await seedProject({
    name: "Concurrent",
    identifier: "CON",
    repoId: "903",
    visibility: "public",
  });
  const secretId = await seedProject({
    name: "Secret",
    identifier: "SEC",
    repoId: "904",
    visibility: "private",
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

  async function askArchive(projectId, text) {
    await invoke(projectMember, "thread.create", {
      channelId: general,
      body: `[@Dot](agent://${dot}) ${text}`,
    });
    const { mentions } = await agent(["mentions"]);
    assert.equal(mentions.length, 1);
    const id = randomUUID();
    const args = [
      "request-archive-project",
      mentions[0].requestId,
      projectId,
      "--reason",
      "Asked in #general.",
      "--id",
      id,
    ];
    const asked = await agent(args, "Please confirm archiving.");
    assert.equal(asked.status, "pending");
    return { id, args };
  }
  const view = async (member, id) =>
    (await invoke(member, "cloudAgent.getRequest", { threadId: id })).request;
  const answer = (member, id, decision) =>
    invoke(member, "cloudAgent.respondToRequest", { id, decision });

  // 0. Private project cannot be requested at plan time (04 9-17).
  await invoke(projectMember, "thread.create", {
    channelId: general,
    body: `[@Dot](agent://${dot}) archive Secret`,
  });
  const secretMention = (await agent(["mentions"])).mentions[0];
  await assert.rejects(
    agent(
      [
        "request-archive-project",
        secretMention.requestId,
        secretId,
        "--reason",
        "Private target.",
      ],
      "Archive Secret",
    ),
    { code: "not_found" },
  );
  await agent(["reply", secretMention.requestId], "Cannot archive private.");

  // 1. Public project approval by project admin (03 PJ-11) succeeds, preserves
  // role boundaries (workspace owner and project member are rejected), and
  // keeps recorded card history/re-query intact even after later edits.
  const alphaCard = await askArchive(alphaId, "archive Alpha");
  assert.equal((await view(wsOwner, alphaCard.id)).canDecide, false);
  assert.equal(
    (await view(wsOwner, alphaCard.id)).waitingFor,
    "Waiting for an owner or admin of Alpha.",
  );
  await assert.rejects(answer(wsOwner, alphaCard.id, "allow"), {
    code: "forbidden",
  });
  await assert.rejects(answer(projectMember, alphaCard.id, "allow"), {
    code: "forbidden",
  });
  assert.equal((await view(projectAdmin, alphaCard.id)).canDecide, true);
  const callsBeforeAlphaAllow = githubCalls.length;
  const alphaAllowed = await answer(projectAdmin, alphaCard.id, "allow");
  assert.equal(alphaAllowed.status, "allowed");
  assert.equal(alphaAllowed.failure, null);
  assert.equal(alphaAllowed.respondedBy, "ProjectAdmin");
  assert.ok(alphaAllowed.respondedAt);
  assert.deepEqual(githubCalls.slice(callsBeforeAlphaAllow), []);
  const [alphaAfter] = await db
    .select()
    .from(projects)
    .where(eq(projects.id, alphaId));
  assert.equal(alphaAfter?.archived, true);
  // Card history and replay stay intact even after unarchiving and making private.
  await invoke(projectAdmin, "projects.archive", {
    projectId: alphaId,
    archived: false,
  });
  await invoke(projectAdmin, "projects.update", {
    projectId: alphaId,
    visibility: "private",
  });
  const alphaViewed = await view(projectOwner, alphaCard.id);
  assert.equal(alphaViewed.status, "allowed");
  assert.equal(alphaViewed.failure, null);
  assert.equal(alphaViewed.respondedBy, "ProjectAdmin");
  assert.equal(alphaViewed.respondedAt, alphaAllowed.respondedAt);
  const alphaReplayed = await answer(projectOwner, alphaCard.id, "allow");
  assert.equal(alphaReplayed.status, "allowed");
  assert.equal(alphaReplayed.failure, null);
  assert.equal(alphaReplayed.respondedAt, alphaAllowed.respondedAt);
  const alphaCliRetry = await agent(alphaCard.args, "retry");
  assert.equal(alphaCliRetry.status, "allowed");
  assert.equal(alphaCliRetry.failure, null);

  // 2. Sequential visibility change while pending: switching Beta to private
  // before Allow fails with the existing card failure format and leaves Beta
  // unarchived.
  const betaCard = await askArchive(betaId, "archive Beta");
  await invoke(projectAdmin, "projects.update", {
    projectId: betaId,
    visibility: "private",
  });
  await assert.rejects(answer(projectMember, betaCard.id, "allow"), {
    code: "forbidden",
  });
  await assert.rejects(answer(wsOwner, betaCard.id, "allow"), {
    code: "forbidden",
  });
  assert.equal((await view(projectAdmin, betaCard.id)).status, "pending");
  const callsBeforeBetaAllow = githubCalls.length;
  const betaFailed = await answer(projectAdmin, betaCard.id, "allow");
  assert.equal(betaFailed.status, "allowed");
  assert.equal(betaFailed.respondedBy, "ProjectAdmin");
  assert.equal(
    betaFailed.failure,
    "Couldn't archive Beta. This project is no longer public.",
  );
  assert.deepEqual(githubCalls.slice(callsBeforeBetaAllow), []);
  assert.equal(
    (await view(projectOwner, betaCard.id)).failure,
    betaFailed.failure,
  );
  assert.equal(
    (await agent(betaCard.args, "retry")).failure,
    betaFailed.failure,
  );
  const [betaAfterFailed] = await db
    .select()
    .from(projects)
    .where(eq(projects.id, betaId));
  assert.equal(betaAfterFailed?.visibility, "private");
  assert.equal(betaAfterFailed?.archived, false);

  // 3. Concurrent visibility change while Allow is in flight: serialized by
  // the project row lock inside the same transaction; fails without archiving
  // or deadlocking.
  const concurrentCard = await askArchive(concurrentId, "archive Concurrent");
  let lockHeld;
  const held = new Promise((resolve) => {
    lockHeld = resolve;
  });
  const concurrentPrivate = db.transaction(async (tx) => {
    await tx
      .select({ id: projects.id })
      .from(projects)
      .where(eq(projects.id, concurrentId))
      .for("no key update");
    await tx
      .update(projects)
      .set({ visibility: "private" })
      .where(eq(projects.id, concurrentId));
    lockHeld();
    await new Promise((resolve) => setTimeout(resolve, 250));
  });
  await held;
  const [changeSettled, allowSettled] = await Promise.allSettled([
    concurrentPrivate,
    answer(projectOwner, concurrentCard.id, "allow"),
  ]);
  assert.equal(changeSettled.status, "fulfilled");
  assert.equal(allowSettled.status, "fulfilled");
  assert.equal(allowSettled.value.status, "allowed");
  assert.equal(
    allowSettled.value.failure,
    "Couldn't archive Concurrent. This project is no longer public.",
  );
  const [concurrentAfter] = await db
    .select()
    .from(projects)
    .where(eq(projects.id, concurrentId));
  assert.equal(concurrentAfter?.visibility, "private");
  assert.equal(concurrentAfter?.archived, false);

  // 4. Direct projects.archive with onBehalfOfCloudAgent enforces role first,
  // then public visibility under lock.
  await assert.rejects(
    db.transaction((tx) =>
      registry.commands.get("projects.archive").run(
        { projectId: concurrentId, archived: true },
        {
          ...context(tx, {
            memberId: projectMember.id,
            workspaceId,
            role: "member",
          }),
          onBehalfOfCloudAgent: { id: dot, alias: "Dot" },
        },
      ),
    ),
    { code: "forbidden" },
  );
  await assert.rejects(
    db.transaction((tx) =>
      registry.commands.get("projects.archive").run(
        { projectId: concurrentId, archived: true },
        {
          ...context(tx, {
            memberId: projectAdmin.id,
            workspaceId,
            role: "member",
          }),
          onBehalfOfCloudAgent: { id: dot, alias: "Dot" },
        },
      ),
    ),
    { code: "conflict", message: "This project is no longer public." },
  );
  assert.equal(
    (await db.select().from(projects).where(eq(projects.id, concurrentId)))[0]
      ?.archived,
    false,
  );

  // 5. 03 PJ-11 / PJ-16 preserved: human project admin and project owner can
  // still directly archive and unarchive private projects; members and
  // workspace-only owners cannot.
  await assert.rejects(
    invoke(projectMember, "projects.archive", {
      projectId: betaId,
      archived: true,
    }),
    { code: "forbidden" },
  );
  await assert.rejects(
    invoke(wsOwner, "projects.archive", {
      projectId: betaId,
      archived: true,
    }),
    { code: "not_found" },
  );
  const adminArchived = await invoke(projectAdmin, "projects.archive", {
    projectId: betaId,
    archived: true,
  });
  assert.equal(adminArchived.archived, true);
  assert.equal(
    (await db.select().from(projects).where(eq(projects.id, betaId)))[0]
      ?.archived,
    true,
  );
  const adminRestored = await invoke(projectAdmin, "projects.archive", {
    projectId: betaId,
    archived: false,
  });
  assert.equal(adminRestored.archived, false);
  assert.equal(
    (await db.select().from(projects).where(eq(projects.id, betaId)))[0]
      ?.archived,
    false,
  );
  const ownerArchived = await invoke(projectOwner, "projects.archive", {
    projectId: betaId,
    archived: true,
  });
  assert.equal(ownerArchived.archived, true);
  const ownerRestored = await invoke(projectOwner, "projects.archive", {
    projectId: betaId,
    archived: false,
  });
  assert.equal(ownerRestored.archived, false);
});
