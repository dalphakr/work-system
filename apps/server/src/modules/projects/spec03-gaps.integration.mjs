import assert from "node:assert/strict";
import { generateKeyPairSync, randomBytes, randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openDatabase } from "@work-system/db/connection";
import {
  events,
  members,
  models,
  workspaces,
} from "@work-system/db/schema/account";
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
  projectPulls,
  projectReviews,
  projects,
  repositoryGrants,
} from "@work-system/db/schema/projects";
import { openWriteOverlay } from "@work-system/db/write-overlay";
import { eq } from "drizzle-orm";
import { listenToCommands } from "../../../test/command-http.fixture.mjs";
import { signup } from "../../../test/directory-session.fixture.mjs";
import { agentCommands } from "../../agent-commands.ts";
import { makeRegistry } from "../../commands.ts";
import { QueryRuntime } from "../structured-data/query.ts";

async function setupWorkspace(t, { withData = false } = {}) {
  const dir = await mkdtemp(join(tmpdir(), "ws-spec03-gaps-"));
  process.env.WORK_SYSTEM_DATA_DIR = dir;
  const host = await openDatabase(dir);
  let overlay, runtime;
  t.after(async () => {
    try {
      await runtime?.drainForMaintenance();
      await overlay?.close();
    } finally {
      await host.close();
      await rm(dir, { recursive: true, force: true });
    }
  });
  const wid = randomUUID(),
    secret = randomBytes(32).toString("hex");
  await host.db.insert(workspaces).values({ id: wid, name: "Spec03 QA" });
  const admin = await signup(host, "Alice", wid, secret),
    peer = await signup(host, "Bob", wid, secret);
  await host.db
    .update(members)
    .set({ role: "member" })
    .where(eq(members.id, peer.id));
  await host.db.insert(models).values({
    workspaceId: wid,
    creatorId: admin.id,
    modelId: "fixture",
    alias: "Fixture",
    baseUrl: "http://127.0.0.1:1",
    secret: "",
    keyLast4: "",
  });
  if (withData) {
    overlay = await openWriteOverlay();
    const generation = "spec03-data-pull";
    runtime = new QueryRuntime(
      host.userSql,
      wid,
      generation,
      new AbortController().signal,
    );
    runtime.activateVerifiedGeneration(generation);
  }
  const { origin, invoke } = await listenToCommands(
    t,
    host.db,
    makeRegistry(host.userSql.available, runtime, overlay),
    secret,
  );
  const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const pem = privateKey.export({ type: "pkcs8", format: "pem" }).toString();
  return { host, wid, secret, admin, peer, origin, invoke, pem };
}

test("03 GH-02/05 & PJ-01: finishApp emits status event, duplicate account copy & connect/disconnect broadcast member.updated, repositories match by ID", async (t) => {
  const { host, wid, admin, peer, origin, invoke, pem } =
    await setupWorkspace(t);
  const calls = [];
  const api = globalThis.fetch;
  t.mock.method(globalThis, "fetch", async (url, init) => {
    const parsed = new URL(url);
    if (parsed.origin === origin) return api(url, init);
    const method = init?.method ?? "GET";
    calls.push(`${method} ${parsed.pathname}`);
    if (parsed.pathname === "/app-manifests/code-1/conversions") {
      return Response.json({
        id: 88,
        slug: "ws-spec03",
        name: "Work System Spec03 QA",
        owner: { login: "spec-org", type: "Organization", id: 10 },
        pem,
        client_id: "cid",
        client_secret: "csec",
      });
    }
    if (parsed.pathname === "/login/oauth/access_token") {
      const body = JSON.parse(String(init?.body ?? "{}"));
      return Response.json({
        access_token: body.code === "bob-code" ? "gho_bob" : "gho_alice",
        token_type: "bearer",
        expires_in: 3600,
      });
    }
    if (parsed.pathname === "/user") {
      const auth = String(init?.headers?.Authorization ?? "");
      if (auth.includes("gho_bob"))
        return Response.json({ id: 502, login: "bob-gh" });
      return Response.json({ id: 501, login: "alice-gh" });
    }
    if (parsed.pathname === "/app/installations/77/access_tokens") {
      return Response.json({
        token: "ghs_inst",
        expires_at: new Date(Date.now() + 3600_000).toISOString(),
      });
    }
    if (parsed.pathname === "/installation/repositories") {
      return Response.json({
        total_count: 1,
        repositories: [{ id: 9001, full_name: "spec-org/renamed-repo" }],
      });
    }
    if (parsed.pathname === "/user/installations/77/repositories") {
      return Response.json({
        total_count: 1,
        repositories: [
          {
            id: 9001,
            full_name: "spec-org/renamed-repo",
            permissions: { admin: true },
          },
        ],
      });
    }
    if (parsed.pathname.startsWith("/user/")) {
      const id = parsed.pathname.split("/").at(-1);
      return Response.json({
        id: Number(id),
        login: id === "502" ? "bob-gh" : "alice-gh",
      });
    }
    if (parsed.pathname.endsWith("/permission")) {
      return Response.json({
        permission: "write",
        user: { id: 502 },
      });
    }
    return new Response("not found", { status: 404 });
  });

  // 1. GH-02: finishApp emits projects.github.configured to workspace
  const { url } = await invoke(admin, "projects.github.beginApp", {
    organization: "spec-org",
    workspaceName: "Spec03 QA",
  });
  const state = new URL(url).searchParams.get("state");
  await invoke(admin, "projects.github.finishApp", { state, code: "code-1" });
  const afterAppEvents = await host.db
    .select()
    .from(events)
    .where(eq(events.workspaceId, wid));
  assert.ok(
    afterAppEvents.some((e) => e.type === "projects.github.configured"),
    "GH-02: finishApp must emit projects.github.configured",
  );

  // Install app and create a public project whose repositoryId is 9001 (stored under old name)
  await host.db.insert(githubApps).values({
    workspaceId: wid,
    organization: "spec-org",
    appId: "88",
    installationId: "77",
    clientId: "cid",
    clientSecret: "csec",
    privateKey: pem,
    callback: `${origin}/github/callback`,
  });
  const projectId = randomUUID();
  await host.db.insert(projects).values({
    id: projectId,
    workspaceId: wid,
    name: "Old Repo Project",
    identifier: "OLD",
    repository: "spec-org/old-name",
    repositoryId: "9001",
    defaultBranch: "main",
    visibility: "public",
  });
  await host.db.insert(projectMembers).values({
    projectId,
    userId: admin.id,
    role: "owner",
  });

  // Connect Alice
  const authAlice = await invoke(admin, "projects.github.authorize", {});
  const aliceState = new URL(authAlice.url).searchParams.get("state");
  await invoke(admin, "projects.github.connect", {
    state: aliceState,
    code: "alice-code",
  });

  // 2. GH-05 / Completion 1.6: duplicate GitHub account exact copy
  const authBobDup = await invoke(peer, "projects.github.authorize", {});
  const bobDupState = new URL(authBobDup.url).searchParams.get("state");
  const dupRes = await fetch(`${origin}/api/commands/projects.github.connect`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Cookie: peer.state.headers.get("cookie"),
    },
    body: JSON.stringify({ state: bobDupState, code: "alice-code" }),
  });
  assert.equal(dupRes.status, 409);
  const dupJson = await dupRes.json();
  assert.equal(
    dupJson.error.message,
    "This GitHub account is connected to another member",
  );

  // 3. GH-05 / Completion 1.5 / PJ-10.3: Bob connects → emits workspace member.updated & grants public repo access
  const authBob = await invoke(peer, "projects.github.authorize", {});
  const bobState = new URL(authBob.url).searchParams.get("state");
  await invoke(peer, "projects.github.connect", {
    state: bobState,
    code: "bob-code",
  });
  const afterBobConnect = await host.db
    .select()
    .from(events)
    .where(eq(events.workspaceId, wid));
  assert.ok(
    afterBobConnect.some(
      (e) => e.type === "member.updated" && e.audience?.type === "workspace",
    ),
    "GH-05: github.connect must emit workspace member.updated",
  );
  const bobGrants = await host.db
    .select()
    .from(repositoryGrants)
    .where(eq(repositoryGrants.memberId, peer.id));
  assert.equal(
    bobGrants.length,
    1,
    "PJ-10.3: github.connect must sync repo access for public projects",
  );

  // 4. PJ-01: repositories list marks renamed repo as already connected by GitHub repository ID
  const repos = await invoke(admin, "projects.github.repositories", {
    page: 1,
  });
  assert.ok(
    repos.connections.some((c) => c.repository === "spec-org/renamed-repo"),
    "PJ-01: repositories must detect existing connection by repositoryId even after rename",
  );

  // 5. github.listOwners (projects.github.repositoryOwner) is in readOnlyCommands
  assert.equal(
    agentCommands.get("projects.github.repositoryOwner"),
    "auto",
    "03 Commands: projects.github.repositoryOwner must be a read-only Agent command",
  );
});

test("03 PJ-03/18: personal account creates repo via /user/repos and projects.list orders by joinedAt", async (t) => {
  const { host, wid, admin, origin, invoke, pem } = await setupWorkspace(t);
  const endpoints = [];
  const api = globalThis.fetch;
  t.mock.method(globalThis, "fetch", async (url, init) => {
    const parsed = new URL(url);
    if (parsed.origin === origin) return api(url, init);
    endpoints.push(`${init?.method ?? "GET"} ${parsed.pathname}`);
    if (parsed.pathname === "/app/installations/77") {
      return Response.json({
        id: 77,
        app_id: 88,
        account: { id: 501, login: "alice-personal", type: "User" },
        repository_selection: "all",
      });
    }
    if (parsed.pathname === "/app/installations/77/access_tokens") {
      return Response.json({
        token: "ghs_inst",
        expires_at: new Date(Date.now() + 3600_000).toISOString(),
      });
    }
    if (parsed.pathname === "/user/repos" && init?.method === "POST") {
      const body = JSON.parse(String(init.body));
      return Response.json({
        id: 7701,
        full_name: `alice-personal/${body.name}`,
        default_branch: "main",
        permissions: { admin: true },
      });
    }
    if (parsed.pathname === "/repos/alice-personal/zebra") {
      return Response.json({
        id: 7701,
        full_name: "alice-personal/zebra",
        default_branch: "main",
        permissions: { admin: true },
      });
    }
    if (parsed.pathname === "/repos/alice-personal/zebra/branches/main") {
      return Response.json({
        commit: { sha: "a".repeat(40) },
      });
    }
    if (parsed.pathname === "/installation/repositories") {
      return Response.json({
        total_count: 1,
        repositories: [{ id: 7701, full_name: "alice-personal/zebra" }],
      });
    }
    if (parsed.pathname === "/user/501") {
      return Response.json({ id: 501, login: "alice-personal" });
    }
    if (parsed.pathname.endsWith("/permission")) {
      return Response.json({ permission: "admin", user: { id: 501 } });
    }
    return new Response("not found", { status: 404 });
  });
  await host.db.insert(githubApps).values({
    workspaceId: wid,
    organization: "alice-personal",
    appId: "88",
    installationId: "77",
    clientId: "cid",
    clientSecret: "csec",
    privateKey: pem,
    callback: `${origin}/github/callback`,
  });
  await host.db.insert(githubAccounts).values({
    workspaceId: wid,
    memberId: admin.id,
    githubId: "501",
    login: "alice-personal",
    token: "gho_alice",
  });

  // Personal account repo creation uses POST /user/repos
  const created = await invoke(admin, "projects.create", {
    repository: "alice-personal/zebra",
    createRepository: true,
    identifier: "ZEB",
    name: "Zebra",
    visibility: "private",
    memberIds: [],
  });
  assert.ok(
    endpoints.includes("POST /user/repos"),
    `PJ-03: expected POST /user/repos, got ${endpoints.join(", ")}`,
  );

  // Add a second project named "Alpha" joined AFTER "Zebra"
  const alphaId = randomUUID();
  await host.db.insert(projects).values({
    id: alphaId,
    workspaceId: wid,
    name: "Alpha",
    identifier: "ALP",
    repository: "alice-personal/alpha",
    repositoryId: "7702",
    defaultBranch: "main",
    visibility: "private",
  });
  await host.db.insert(projectMembers).values({
    projectId: alphaId,
    userId: admin.id,
    role: "owner",
    joinedAt: new Date(Date.now() + 60_000).toISOString(),
  });
  const list = await invoke(admin, "projects.list", {});
  assert.deepEqual(
    list.projects.map((p) => p.name),
    ["Zebra", "Alpha"],
    "PJ-18: projects.list must order joined projects by joinedAt ascending",
  );
  assert.equal(list.projects[0].id, created.id);
});

test("03 IS-02/06/12/14 & LI-04/05: createFromThread assigneeId & thread_not_eligible, publishedAt sort, project issues reviewSummary/pullRequest", async (t) => {
  const { host, wid, admin, peer, origin, invoke } = await setupWorkspace(t);
  const projectId = randomUUID(),
    projectChannelId = randomUUID(),
    wsChannelId = randomUUID();
  await host.db.insert(projects).values({
    id: projectId,
    workspaceId: wid,
    name: "Flow",
    identifier: "FLOW",
    repository: "org/flow",
    repositoryId: "8001",
    defaultBranch: "main",
    visibility: "private",
  });
  await host.db.insert(projectMembers).values([
    { projectId, userId: admin.id, role: "owner" },
    { projectId, userId: peer.id, role: "member" },
  ]);
  await host.db.insert(repositoryGrants).values([
    { projectId, memberId: admin.id, login: "alice", state: "granted" },
    { projectId, memberId: peer.id, login: "bob", state: "granted" },
  ]);
  await host.db.insert(channels).values([
    {
      id: projectChannelId,
      workspaceId: wid,
      projectId,
      type: "project",
      name: "general",
      creatorId: admin.id,
    },
    {
      id: wsChannelId,
      workspaceId: wid,
      type: "workspace",
      name: "random",
      creatorId: admin.id,
    },
  ]);
  await host.db.insert(channelMembers).values([
    { channelId: projectChannelId, userId: admin.id },
    { channelId: projectChannelId, userId: peer.id },
    { channelId: wsChannelId, userId: admin.id },
  ]);

  // Non-project thread rejected with thread_not_eligible (IS-02)
  const wsThread = await invoke(admin, "thread.create", {
    channelId: wsChannelId,
    body: "Workspace post",
  });
  const wsRes = await fetch(
    `${origin}/api/commands/projects.issue.createFromThread`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: admin.state.headers.get("cookie"),
      },
      body: JSON.stringify({ threadId: wsThread.id }),
    },
  );
  assert.equal((await wsRes.json()).error.code, "thread_not_eligible");

  // createFromThread accepts assigneeId (IS-06/IS-12) and rejects duplicate with thread_not_eligible (IS-02)
  const plain = await invoke(admin, "thread.create", {
    channelId: projectChannelId,
    body: "Assign to Bob",
  });
  const created = await invoke(admin, "projects.issue.createFromThread", {
    threadId: plain.id,
    title: "Explicit title",
    assigneeId: peer.id,
  });
  assert.equal(
    created.assigneeId,
    peer.id,
    "IS-06/12: createFromThread must honor explicit assigneeId",
  );

  const dupIssueRes = await fetch(
    `${origin}/api/commands/projects.issue.createFromThread`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: admin.state.headers.get("cookie"),
      },
      body: JSON.stringify({ threadId: plain.id }),
    },
  );
  assert.equal(
    (await dupIssueRes.json()).error.code,
    "thread_not_eligible",
    "IS-02: already-Issue thread must fail with thread_not_eligible",
  );

  // Published private issue sorts above older public issue by publishedAt (IS-14 / LI-04 / Completion 18.3)
  const privateIssue = await invoke(admin, "projects.issue.create", {
    channelId: projectChannelId,
    body: "Started private earlier",
    title: "Private then published",
    visibility: "private",
  });
  // Backdate privateIssue.createdAt before plain's createdAt, then publish it NOW
  await host.db
    .update(projectIssues)
    .set({ createdAt: "2020-01-01T00:00:00.000Z" })
    .where(eq(projectIssues.threadId, privateIssue.threadId));
  await invoke(admin, "thread.publish", {
    threadId: privateIssue.threadId,
    scope: "thread_only",
  });

  // Add an open approved PR on `plain` to check project issue list reviewSummary & pullRequest stage (LI-05)
  const prThreadId = randomUUID();
  await host.db.insert(threads).values({
    id: prThreadId,
    channelId: projectChannelId,
    rootId: plain.id,
    parentThreadId: plain.id,
    path: [plain.id],
    body: "PR body",
    type: "pr",
    authorId: admin.id,
    isPrivate: false,
    publishedAt: new Date().toISOString(),
  });
  await host.db.insert(projectPulls).values({
    threadId: prThreadId,
    issueId: plain.id,
    projectId,
    number: 1,
    nodeId: "PR_node_1",
    title: "FLOW-001 Explicit title",
    url: "https://github.com/org/flow/pull/1",
    headBranch: "flow-001",
    baseBranch: "main",
    headSha: "b".repeat(40),
    mergeability: "clean",
    additions: 1,
    deletions: 0,
    changedFiles: 1,
    state: "open",
  });
  const revThreadId = randomUUID();
  await host.db.insert(threads).values({
    id: revThreadId,
    channelId: projectChannelId,
    rootId: plain.id,
    parentThreadId: prThreadId,
    path: [plain.id, prThreadId],
    body: "LGTM",
    type: "thread",
    authorId: peer.id,
    isPrivate: false,
    publishedAt: new Date().toISOString(),
  });
  await host.db.insert(projectReviews).values({
    threadId: revThreadId,
    pullId: prThreadId,
    githubId: "900",
    authorId: peer.id,
    verdict: "approve",
    headSha: "b".repeat(40),
  });

  const listed = await invoke(admin, "projects.issue.list", {
    projectId,
    mine: false,
  });
  const ids = listed.issues.map((i) => i.threadId);
  assert.equal(
    ids[0],
    privateIssue.threadId,
    "LI-04/IS-14: newly published private issue must sort before older public issue",
  );
  const plainRow = listed.issues.find((i) => i.threadId === plain.id);
  assert.equal(
    plainRow.reviewSummary,
    "ready-to-merge",
    "LI-05: project issue list must include reviewSummary",
  );
  assert.equal(
    plainRow.pullRequest,
    "open",
    "LI-05: issue list must include pullRequest stage",
  );
});

test("03 PR-12/14 & RV-10/11/12: Private PR delete allowed, submitted review delete blocked, PR/review edits and review replies sync to GitHub", async (t) => {
  const { host, wid, admin, peer, origin, invoke, pem } = await setupWorkspace(
    t,
    { withData: true },
  );
  const ghCalls = [];
  let emptyPullError = "No commits between main and flow-001";
  const api = globalThis.fetch;
  t.mock.method(globalThis, "fetch", async (url, init) => {
    const parsed = new URL(url);
    if (parsed.origin === origin) return api(url, init);
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    ghCalls.push({
      method: init?.method ?? "GET",
      path: parsed.pathname,
      body,
    });
    if (parsed.pathname === "/repos/org/flow/pulls") {
      if (init?.method !== "POST") return Response.json([]);
      return Response.json(
        {
          message: "Validation Failed",
          errors: [
            {
              resource: "PullRequest",
              code: "custom",
              message: emptyPullError,
            },
          ],
        },
        { status: 422 },
      );
    }
    if (
      parsed.pathname === "/repos/org/flow/pulls/12" &&
      init?.method === "PATCH" &&
      body.state === "closed"
    )
      return Response.json({ message: "Validation Failed" }, { status: 422 });
    if (
      parsed.pathname === "/repos/org/flow/pulls/12" &&
      init?.method === "PATCH"
    )
      return Response.json({ number: 12, body: body.body });
    if (
      parsed.pathname === "/repos/org/flow/pulls/12/reviews/300" &&
      init?.method === "PUT"
    )
      return Response.json({ id: 300, body: body.body });
    if (
      parsed.pathname === "/repos/org/flow/issues/12/comments" &&
      init?.method === "POST"
    )
      return Response.json({ id: 400, body: body.body });
    if (
      parsed.pathname === "/repos/org/flow/issues/comments/400" &&
      init?.method === "PATCH"
    )
      return Response.json({ id: 400, body: body.body });
    if (
      parsed.pathname === "/repos/org/flow/issues/comments/400" &&
      init?.method === "DELETE"
    )
      return new Response(null, { status: 204 });
    return new Response("not found", { status: 404 });
  });

  await host.db.insert(githubApps).values({
    workspaceId: wid,
    organization: "org",
    appId: "88",
    installationId: "77",
    clientId: "cid",
    clientSecret: "csec",
    privateKey: pem,
    callback: `${origin}/github/callback`,
  });
  await host.db.insert(githubAccounts).values([
    {
      workspaceId: wid,
      memberId: admin.id,
      githubId: "501",
      login: "alice",
      token: "gho_alice",
    },
    {
      workspaceId: wid,
      memberId: peer.id,
      githubId: "502",
      login: "bob",
      token: "gho_bob",
    },
  ]);
  const projectId = randomUUID(),
    channelId = randomUUID();
  await host.db.insert(projects).values({
    id: projectId,
    workspaceId: wid,
    name: "Flow",
    identifier: "FLOW",
    repository: "org/flow",
    repositoryId: "8002",
    defaultBranch: "main",
    visibility: "private",
  });
  await host.db.insert(projectMembers).values([
    { projectId, userId: admin.id, role: "owner" },
    { projectId, userId: peer.id, role: "member" },
  ]);
  await host.db.insert(repositoryGrants).values([
    { projectId, memberId: admin.id, login: "alice", state: "granted" },
    { projectId, memberId: peer.id, login: "bob", state: "granted" },
  ]);
  await host.db.insert(channels).values({
    id: channelId,
    workspaceId: wid,
    projectId,
    type: "project",
    name: "general",
    creatorId: admin.id,
  });
  await host.db.insert(channelMembers).values([
    { channelId, userId: admin.id },
    { channelId, userId: peer.id },
  ]);

  const issue = await invoke(admin, "projects.issue.create", {
    channelId,
    body: "Issue for PR sync",
    title: "PR sync",
  });

  await host.db
    .update(projectIssues)
    .set({ branch: "flow-001" })
    .where(eq(projectIssues.threadId, issue.threadId));
  const emptyPull = {
    id: randomUUID(),
    issueId: issue.threadId,
    body: "No files or earlier commits",
    draft: false,
  };
  await assert.rejects(invoke(admin, "projects.pull.create", emptyPull), {
    status: 409,
    code: "no_commits",
    message: "No changes to include",
  });
  const openedTitles = () =>
    ghCalls
      .filter((c) => c.method === "POST" && c.path === "/repos/org/flow/pulls")
      .map((c) => c.body.title);
  // PR-08: the GitHub title is "{Issue ID} {Issue title}" unless the command names one.
  assert.equal(openedTitles().at(-1), "FLOW-001 PR sync");
  await assert.rejects(
    invoke(admin, "projects.pull.create", {
      ...emptyPull,
      title: "Named by the command",
    }),
    { code: "no_commits" },
  );
  assert.equal(openedTitles().at(-1), "Named by the command");
  const [{ id: emptyDataId }] = await host.db
    .$client`select uuidv7()::text as id`;
  const githubBeforeData = ghCalls.length;
  await assert.rejects(
    invoke(peer, "thread.create", {
      id: emptyDataId,
      parentThreadId: issue.threadId,
      body: "No selected data changes",
      pull_request: { draft: false, data_changes: [] },
    }),
    { status: 409, code: "no_commits" },
  );
  assert.equal(ghCalls.length, githubBeforeData);
  const callsBeforeRefused = ghCalls.length;
  // A different 422 must retain the upstream failure.
  emptyPullError = "Other pull request validation";
  await assert.rejects(invoke(admin, "projects.pull.create", emptyPull), {
    status: 502,
    code: "github_error",
  });
  assert.ok(ghCalls.length > callsBeforeRefused);
  assert.deepEqual(
    await host.db
      .select({ id: threads.id })
      .from(threads)
      .where(eq(threads.id, emptyPull.id)),
    [],
  );

  // 1. PR-14: Author can delete Private PR thread
  const privPrId = randomUUID();
  await host.db.insert(threads).values({
    id: privPrId,
    channelId,
    rootId: issue.threadId,
    parentThreadId: issue.threadId,
    path: [issue.threadId],
    body: "Private draft PR",
    type: "pr",
    authorId: admin.id,
    isPrivate: true,
  });
  await invoke(admin, "thread.delete", { threadId: privPrId });

  // 2. Public PR + submitted review
  const prId = randomUUID();
  await host.db.insert(threads).values({
    id: prId,
    channelId,
    rootId: issue.threadId,
    parentThreadId: issue.threadId,
    path: [issue.threadId],
    body: "Original PR description",
    type: "pr",
    authorId: admin.id,
    isPrivate: false,
  });
  await host.db.insert(projectPulls).values({
    threadId: prId,
    issueId: issue.threadId,
    projectId,
    number: 12,
    nodeId: "PR_node_12",
    title: "FLOW-001 PR sync",
    url: "https://github.com/org/flow/pull/12",
    headBranch: "flow-001",
    baseBranch: "main",
    headSha: "c".repeat(40),
    mergeability: "clean",
    additions: 1,
    deletions: 0,
    changedFiles: 1,
    state: "open",
  });
  const reviewId = randomUUID();
  await host.db.insert(threads).values({
    id: reviewId,
    channelId,
    rootId: issue.threadId,
    parentThreadId: prId,
    path: [issue.threadId, prId],
    body: "Needs a small fix\nsecond line",
    type: "thread",
    authorId: peer.id,
    isPrivate: false,
  });
  await host.db.insert(projectReviews).values({
    threadId: reviewId,
    pullId: prId,
    authorId: peer.id,
    verdict: "request_changes",
    headSha: "c".repeat(40),
    githubId: "300",
  });

  // PR-12: Edit PR body updates GitHub PR
  await invoke(admin, "thread.update", {
    threadId: prId,
    body: "Updated PR description",
  });
  assert.ok(
    ghCalls.some(
      (c) =>
        c.method === "PATCH" &&
        c.path === "/repos/org/flow/pulls/12" &&
        c.body?.body === "Updated PR description",
    ),
    "PR-12: editing PR body must PATCH GitHub PR",
  );

  // RV-11: Editing submitted review updates GitHub review
  await invoke(peer, "thread.update", {
    threadId: reviewId,
    body: "Updated review text",
  });
  assert.ok(
    ghCalls.some(
      (c) =>
        c.method === "PUT" &&
        c.path === "/repos/org/flow/pulls/12/reviews/300" &&
        c.body?.body === "Updated review text",
    ),
    "RV-11: editing submitted review must PUT GitHub review",
  );

  // RV-11: Deleting submitted review is rejected
  const delRev = await fetch(`${origin}/api/commands/thread.delete`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Cookie: peer.state.headers.get("cookie"),
    },
    body: JSON.stringify({ threadId: reviewId }),
  });
  assert.notEqual(
    delRev.status,
    200,
    "RV-11: submitted review must not be deletable",
  );

  // RV-10: Reply to review post creates a quoted GitHub PR issue comment
  const reply = await invoke(admin, "thread.create", {
    channelId,
    parentThreadId: reviewId,
    body: "Fixed in latest commit",
  });
  const commentPost = ghCalls.find(
    (c) =>
      c.method === "POST" && c.path === "/repos/org/flow/issues/12/comments",
  );
  assert.ok(
    commentPost?.body?.body.includes("Bob") &&
      commentPost.body?.body.includes("Updated review text") &&
      commentPost.body?.body.includes("Fixed in latest commit"),
    "RV-10: reply to review must post quoted PR comment on GitHub",
  );

  // RV-11: Editing & deleting PR comment reply updates/deletes on GitHub
  await invoke(admin, "thread.update", {
    threadId: reply.id,
    body: "Fixed in latest commit (edited)",
  });
  assert.ok(
    ghCalls.some(
      (c) =>
        c.method === "PATCH" &&
        c.path === "/repos/org/flow/issues/comments/400",
    ),
    "RV-11: editing PR comment reply must PATCH GitHub issue comment",
  );
  await invoke(admin, "thread.delete", { threadId: reply.id });
  assert.ok(
    ghCalls.some(
      (c) =>
        c.method === "DELETE" &&
        c.path === "/repos/org/flow/issues/comments/400",
    ),
    "RV-11: deleting PR comment reply must DELETE GitHub issue comment",
  );

  // ST-03: a GitHub failure keeps the Issue status and names the GitHub step.
  await assert.rejects(
    invoke(admin, "projects.issue.update", {
      threadId: issue.threadId,
      status: "closed",
    }),
    (error) => {
      assert.equal(error.code, "github_error");
      assert.match(
        error.message,
        /^Couldn't update the pull request on GitHub\. /,
      );
      return true;
    },
  );
  const [kept] = await host.db
    .select({ status: projectIssues.status })
    .from(projectIssues)
    .where(eq(projectIssues.threadId, issue.threadId));
  assert.notEqual(kept.status, "closed");

  // PR-13: reopening waits until the Issue has no other open pull request.
  const otherId = randomUUID();
  await host.db.insert(threads).values({
    id: otherId,
    channelId,
    rootId: issue.threadId,
    parentThreadId: issue.threadId,
    path: [issue.threadId],
    body: "Second PR",
    type: "pr",
    authorId: admin.id,
    isPrivate: false,
  });
  await host.db
    .update(projectPulls)
    .set({ state: "closed" })
    .where(eq(projectPulls.threadId, prId));
  await host.db.insert(projectPulls).values({
    threadId: otherId,
    issueId: issue.threadId,
    projectId,
    number: 13,
    nodeId: "PR_node_13",
    title: "FLOW-001 PR sync",
    url: "https://github.com/org/flow/pull/13",
    headBranch: "flow-001",
    baseBranch: "main",
    headSha: "d".repeat(40),
    mergeability: "clean",
    additions: 1,
    deletions: 0,
    changedFiles: 1,
    state: "open",
  });
  const reopenCalls = ghCalls.length;
  await assert.rejects(
    invoke(admin, "projects.pull.change", { pullId: prId, action: "reopen" }),
    { code: "open_pull_request_exists", status: 409 },
  );
  assert.equal(ghCalls.length, reopenCalls);
});

test("03 issue.get and LI-03/04: display identifiers follow read access and pages retain their sort boundary", async (t) => {
  const { host, wid, admin, peer, invoke } = await setupWorkspace(t);
  const db = host.db;
  const projectId = randomUUID();
  const channelId = randomUUID();
  await db.insert(projects).values({
    id: projectId,
    workspaceId: wid,
    name: "Pagination",
    identifier: "PRA",
    repository: "fixture/pagination",
    repositoryId: "pagination",
    defaultBranch: "main",
    visibility: "public",
  });
  await db.insert(projectMembers).values({
    projectId,
    userId: admin.id,
    role: "owner",
  });
  await db.insert(channels).values({
    id: channelId,
    workspaceId: wid,
    projectId,
    type: "project",
    name: "general",
    creatorId: admin.id,
  });
  const at = "2026-12-07T01:00:00.000000Z";
  const fixture = Array.from({ length: 106 }, (_, n) => {
    const number = n + 1;
    const id = `pagination-${String(number).padStart(3, "0")}`;
    const created = at.replace(
      ".000000Z",
      `.${String(number).padStart(3, "0")}Z`,
    );
    const endedAt = at.replace("000000", String(number).padStart(6, "0"));
    const status = number <= 102 ? "todo" : "completed";
    return {
      thread: {
        id,
        channelId,
        rootId: id,
        path: [],
        body: id,
        authorId: admin.id,
        isPrivate: number === 3,
        createdAt: created,
        publishedAt: number === 3 ? null : created,
      },
      issue: {
        threadId: id,
        projectId,
        number,
        title: id,
        status,
        assigneeId: admin.id,
        branch: number === 3 ? "pra-003" : null,
        createdAt: at,
        endedAt: status === "completed" ? endedAt : null,
      },
    };
  });
  await db.insert(threads).values(fixture.map(({ thread }) => thread));
  await db.insert(projectIssues).values(fixture.map(({ issue }) => issue));
  const get = (actor, identifier) =>
    invoke(actor, "projects.issue.get", { identifier });
  assert.equal((await get(admin, "PRA-003")).threadId, "pagination-003");
  assert.equal((await get(peer, " pra-004 ")).threadId, "pagination-004");
  assert.equal(
    (
      await invoke(peer, "projects.issue.get", {
        threadId: "pagination-004",
      })
    ).identifier,
    "PRA-004",
  );
  await assert.rejects(get(peer, "PRA-003"), {
    status: 404,
    code: "not_found",
  });
  await assert.rejects(get(peer, "PRA-999"), {
    status: 404,
    code: "not_found",
  });
  const branchIssue = (actor) =>
    invoke(actor, "projects.issue.forBranch", { projectId, branch: "pra-003" });
  assert.equal((await branchIssue(admin)).isPrivate, true);
  assert.equal(await branchIssue(peer), null);

  const page = (actor, extra = {}) =>
    invoke(actor, "projects.issue.list", {
      projectId,
      status: "todo",
      limit: 50,
      ...extra,
    });
  const numbers = (result) =>
    result.issues.map((issue) => Number(issue.identifier.split("-")[1]));
  const first = await page(peer, { includeCounts: true });
  assert.deepEqual(first.counts, { open: 101, done: 4 });
  assert.deepEqual(
    numbers(first),
    Array.from({ length: 50 }, (_, n) => 102 - n),
  );
  assert.equal(first.nextCursor.threadId, "pagination-053");

  // Removing both a prefix row and the actual boundary must not shift page two.
  // Moving an older issue to the front is reflected on the next full refresh.
  await db
    .delete(projectIssues)
    .where(eq(projectIssues.threadId, "pagination-102"));
  await db
    .delete(projectIssues)
    .where(eq(projectIssues.threadId, "pagination-053"));
  await db
    .update(projectIssues)
    .set({
      dueDate: "2027-01-01",
      priority: "high",
    })
    .where(eq(projectIssues.threadId, "pagination-002"));
  for (const number of [107, 108]) {
    const id = `pagination-${number}`;
    const time =
      number === 107 ? "2027-02-01T01:00:00Z" : "2026-01-01T01:00:00Z";
    await db.insert(threads).values({
      id,
      channelId,
      rootId: id,
      path: [],
      body: id,
      authorId: admin.id,
      isPrivate: false,
      createdAt: time,
      publishedAt: time,
    });
    await db.insert(projectIssues).values({
      threadId: id,
      projectId,
      number,
      title: id,
      status: "todo",
      assigneeId: admin.id,
      createdAt: time,
    });
  }
  const second = await page(peer, { cursor: first.nextCursor });
  const stableTail = Array.from({ length: 52 }, (_, n) => 52 - n).filter(
    (number) => number !== 3 && number !== 2,
  );
  assert.deepEqual(numbers(second), stableTail);
  const third = await page(peer, { cursor: second.nextCursor });
  assert.deepEqual(numbers(third), [108]);
  assert.equal(third.nextCursor, undefined);
  assert.equal(
    new Set([...numbers(first), ...numbers(second), ...numbers(third)]).size,
    101,
  );
  const refreshed = await page(peer, { includeCounts: true });
  assert.equal(numbers(refreshed)[0], 2);
  assert.equal(numbers(refreshed)[1], 107);
  assert.deepEqual(refreshed.counts, { open: 101, done: 4 });
  const done = await page(peer, { status: "completed", limit: 2 });
  assert.deepEqual(numbers(done), [106, 105]);
  assert.match(done.nextCursor.time, /\.000105$/);
  assert.deepEqual(
    numbers(
      await page(peer, {
        status: "completed",
        limit: 2,
        cursor: done.nextCursor,
      }),
    ),
    [104, 103],
  );
  const mine = await page(admin, { mine: true, includeCounts: true });
  assert.deepEqual(mine.counts, { open: 102, done: 4 });
  assert.deepEqual((await page(peer, { mine: true })).issues, []);

  await db
    .update(projects)
    .set({ visibility: "private" })
    .where(eq(projects.id, projectId));
  await assert.rejects(get(peer, "PRA-004"), {
    status: 404,
    code: "not_found",
  });
  await assert.rejects(page(peer, { cursor: first.nextCursor }), {
    status: 404,
    code: "not_found",
  });
  await db
    .update(projects)
    .set({ visibility: "public", archived: true })
    .where(eq(projects.id, projectId));
  assert.equal((await get(admin, "PRA-004")).threadId, "pagination-004");
  await assert.rejects(get(peer, "PRA-004"), {
    status: 404,
    code: "not_found",
  });
  assert.deepEqual((await page(admin, { mine: true })).issues, []);
});
