import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash, randomBytes, randomUUID } from "node:crypto";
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
  githubAccounts,
  githubApps,
  projectIssues,
  projectMembers,
  projectPulls,
  projects,
  pullActivities,
  repositoryGrants,
} from "@work-system/db/schema/projects";
import { eq } from "drizzle-orm";
import { startGithub } from "../../../../../tests/e2e/project-flow/github.ts";
import {
  createRepository,
  repositoryName,
  selectedContent,
  selectedPath,
} from "../../../../../tests/e2e/project-flow/repository.ts";
import { git } from "../../../../local/src/projects.ts";
import { listenToCommands } from "../../../test/command-http.fixture.mjs";
import { signup } from "../../../test/directory-session.fixture.mjs";
import { makeRegistry } from "../../commands.ts";
import { cliScript } from "./cli.ts";

const run = promisify(execFile);

async function githubToken(github, actor) {
  const verifier = "cloud-agent-project-" + actor + "-verifier";
  const challenge = createHash("sha256").update(verifier).digest("base64url");
  const response = await fetch(github.url + "/login/oauth/access_token", {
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

// P-249 phase 2 (03): the Agent's CLI on a temporary HOME, GitHub served by the
// project-flow fake. The Agent's GitHub reviews go out under its connector's
// account, so the fake's own-PR rule proves they are sent as comments.
test("04 9-17 / P-260: a Cloud Agent makes Issues, opens PRs and reviews without counting toward merging", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "ws cloud agent projects "));
  const repository = await createRepository(dir);
  for (const branch of ["agent-pr-1", "agent-pr-2", "agent-pr-3"]) {
    await git(repository.worktree, "checkout", "-b", branch, "main");
    await writeFile(
      join(repository.worktree, selectedPath),
      selectedContent + branch + "\n",
    );
    await git(repository.worktree, "add", "--", selectedPath);
    await git(repository.worktree, "commit", "-m", "Update " + branch);
    await git(repository.worktree, "push", repository.bare, branch);
  }
  const github = await startGithub(repository);
  const host = await openDatabase(join(dir, "database"));
  t.after(async () => {
    await github.close();
    await host.close();
    await rm(dir, { recursive: true, force: true });
  });
  const fetchOriginal = globalThis.fetch;
  t.mock.method(globalThis, "fetch", (input, init) => {
    const url = new URL(input);
    return url.hostname === "api.github.com"
      ? fetchOriginal(new URL(url.pathname + url.search, github.url), init)
      : fetchOriginal(input, init);
  });
  const { db } = host,
    workspaceId = randomUUID(),
    secret = randomBytes(32).toString("hex");
  await db.insert(workspaces).values({ id: workspaceId, name: "Cloud" });
  const a = await signup(host, "Owner", workspaceId, secret),
    b = await signup(host, "Member", workspaceId, secret);
  await db.update(members).set({ role: "owner" }).where(eq(members.id, a.id));
  await db.update(members).set({ role: "member" }).where(eq(members.id, b.id));
  await db.insert(models).values({
    workspaceId,
    creatorId: a.id,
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
      memberId: a.id,
      githubId: "711",
      login: github.login("author"),
      token: await githubToken(github, "author"),
    },
    {
      workspaceId,
      memberId: b.id,
      githubId: "712",
      login: github.login("reviewer"),
      token: await githubToken(github, "reviewer"),
    },
  ]);
  const project = async (visibility, identifier) => {
    const projectId = randomUUID(),
      channelId = randomUUID();
    await db.insert(projects).values({
      id: projectId,
      workspaceId,
      name: identifier,
      identifier,
      repository:
        visibility === "public" ? repositoryName : "project-flow/hidden",
      repositoryId: visibility === "public" ? "703" : "704",
      visibility,
      defaultBranch: "main",
      lastIssueNumber: 3,
    });
    await db.insert(projectMembers).values([
      { projectId, userId: a.id, role: "owner" },
      { projectId, userId: b.id, role: "member" },
    ]);
    await db.insert(repositoryGrants).values([
      {
        projectId,
        memberId: a.id,
        login: github.login("author"),
        state: "granted",
      },
      {
        projectId,
        memberId: b.id,
        login: github.login("reviewer"),
        state: "granted",
      },
    ]);
    await db.insert(channels).values({
      id: channelId,
      workspaceId,
      projectId,
      type: "project",
      creatorId: a.id,
      name: identifier.toLowerCase(),
    });
    await db.insert(channelMembers).values([
      { channelId, userId: a.id },
      { channelId, userId: b.id },
    ]);
    const issues = [];
    for (const [index, branch] of [
      "agent-pr-1",
      "agent-pr-2",
      "agent-pr-3",
    ].entries()) {
      const id = randomUUID();
      await db.insert(threads).values({
        id,
        channelId,
        authorId: a.id,
        rootId: id,
        body: "Issue " + (index + 1),
        isPrivate: false,
        path: [],
        publishedAt: new Date().toISOString(),
      });
      await db.insert(projectIssues).values({
        threadId: id,
        projectId,
        number: index + 1,
        title: "Issue " + (index + 1),
        branch,
      });
      issues.push(id);
    }
    return { channelId, issues };
  };
  const open = await project("public", "OPEN");
  const hidden = await project("private", "HIDE");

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
  const created = await invoke(a, "cloudAgent.create", {
    service: "chatgpt_dot",
    alias: "Dot",
  });
  const dot = created.agent.id;
  await agent(["connect", origin, created.connection.code]);
  const summary = async (issueId, pullId) =>
    (await invoke(b, "projects.pull.list", { issueId })).replySummaries.find(
      (row) => row.threadId === pullId,
    );

  // A member's PR: the Agent's approval and change request show under its own
  // name, go to GitHub as comments and neither approve nor block.
  const pull = await invoke(a, "projects.pull.create", {
    id: randomUUID(),
    issueId: open.issues[0],
    body: "Member PR",
    draft: false,
    sendToChannel: false,
  });
  assert.equal((await agent(["pull", pull.threadId])).headSha, pull.headSha);
  assert.ok((await agent(["files", pull.threadId])).files.length);
  const approveId = randomUUID();
  const approved = await agent(
    ["review", pull.threadId, "approve", "--id", approveId],
    "Looks right to me.",
  );
  assert.equal(approved.threadId, approveId);
  assert.equal(
    (
      await agent(
        ["review", pull.threadId, "approve", "--id", approveId],
        "Looks right to me.",
      )
    ).threadId,
    approveId,
  );
  assert.deepEqual(
    github.reviews.map((review) => [review.state, review.user.login]),
    [["COMMENTED", github.login("author")]],
  );
  let row = await summary(open.issues[0], pull.threadId);
  assert.equal(row.state, "ready-for-review");
  assert.deepEqual(
    row.reviewers.map((r) => [r.name, r.cloudAgent, r.review]),
    [
      [
        "Dot",
        { service: "ChatGPT Dot", connectedBy: "Owner", disconnected: false },
        "approved",
      ],
    ],
  );
  await agent(["review", pull.threadId, "request_changes"], "One question.");
  await invoke(a, "projects.pull.refresh", { pullId: pull.threadId });
  row = await summary(open.issues[0], pull.threadId);
  assert.equal(row.state, "ready-for-review");
  assert.deepEqual(
    row.reviewers.map((r) => [r.name, r.review]),
    [["Dot", "changes-requested"]],
  );
  const timeline = await invoke(b, "projects.pull.timeline", {
    pullId: pull.threadId,
  });
  assert.deepEqual(
    timeline.reviews.map((r) => [
      r.authorCloudAgent?.id,
      r.authorAgent,
      r.verdict,
    ]),
    [
      [dot, "Dot", "approve"],
      [dot, "Dot", "request_changes"],
    ],
  );
  assert.deepEqual(
    (await agent(["timeline", pull.threadId])).reviews.length,
    2,
  );
  // The member's own approval counts, apart from the Agent's.
  await invoke(b, "projects.review.submit", {
    pullId: pull.threadId,
    id: randomUUID(),
    headSha: pull.headSha,
    verdict: "approve",
    body: "",
    comments: [],
  });
  row = await summary(open.issues[0], pull.threadId);
  // PT-03: in the order each reviewer first reviewed.
  assert.deepEqual(
    row.reviewers.map((r) => [r.name, r.review]),
    [
      ["Dot", "changes-requested"],
      ["Member", "approved"],
    ],
  );
  assert.notEqual(row.state, "changes-requested");
  assert.notEqual(row.state, "ready-for-review");
  // PT-08: a PR with data changes keeps its row and names the data version
  // whose lines of 08 DR-12 the reader adds, as the PR header does.
  await db
    .update(projectPulls)
    .set({ dataVersion: 1 })
    .where(eq(projectPulls.threadId, pull.threadId));
  assert.deepEqual(await summary(open.issues[0], pull.threadId), {
    ...row,
    dataVersion: 1,
  });
  await db
    .update(projectPulls)
    .set({ dataVersion: 0 })
    .where(eq(projectPulls.threadId, pull.threadId));
  // PT-03: a request made before anyone reviewed puts its reviewer first,
  // pending again (RV-14), by the time it was requested.
  await db
    .update(projectPulls)
    .set({ reviewers: [github.login("reviewer")], reviewerProfiles: [] })
    .where(eq(projectPulls.threadId, pull.threadId));
  await db.insert(pullActivities).values({
    id: randomUUID(),
    pullId: pull.threadId,
    kind: "review_requested",
    actorId: a.id,
    details: { reviewerLogin: github.login("reviewer") },
    headSha: pull.headSha,
    createdAt: new Date(Date.now() - 60 * 60 * 1000).toISOString(),
  });
  assert.deepEqual(
    (await summary(open.issues[0], pull.threadId)).reviewers.map((r) => [
      r.name,
      r.review,
    ]),
    [
      ["Member", "pending"],
      ["Dot", "changes-requested"],
    ],
  );
  await db
    .update(projectPulls)
    .set({ reviewers: [] })
    .where(eq(projectPulls.threadId, pull.threadId));

  // The Agent's own PR: it may only comment on it, and so may its connector,
  // whose name the PR carries.
  const agentPullId = randomUUID();
  const agentPull = await agent(
    ["pr", open.issues[1], "--id", agentPullId],
    "Agent PR",
  );
  assert.equal(agentPull.threadId, agentPullId);
  // Its opening row names the Agent, with the connector's ID (#1997).
  const opening = (
    await invoke(b, "projects.pull.timeline", { pullId: agentPullId })
  ).activities.find((row) => row.kind === "draft_opened");
  assert.equal(opening.actorId, a.id);
  assert.equal(opening.actorCloudAgent?.id, dot);
  assert.equal(opening.actorAgent, "Dot");
  assert.equal(
    (
      await invoke(b, "projects.pull.timeline", { pullId: pull.threadId })
    ).activities.find((row) => row.kind === "opened").actorCloudAgent,
    undefined,
  );
  const { thread: agentPost } = await invoke(b, "thread.get", {
    threadId: agentPullId,
  });
  assert.equal(agentPost.authorCloudAgent?.id, dot);
  const listed = await invoke(b, "projects.pull.list", {
    issueId: open.issues[1],
  });
  assert.deepEqual(
    listed.pulls.map((pull) => [pull.authorCloudAgent?.id, pull.authorAgent]),
    [[dot, "Dot"]],
  );
  assert.equal(agentPull.state, "draft");
  const readyPull = await agent(["pr", open.issues[2], "--ready"], "Ready PR");
  assert.equal(readyPull.state, "open");
  await assert.rejects(agent(["review", agentPullId, "approve"]), {
    code: "own_pull_request",
  });
  await agent(["review", agentPullId, "comment"], "Notes for reviewers.");
  await assert.rejects(
    invoke(a, "projects.review.submit", {
      pullId: agentPullId,
      id: randomUUID(),
      headSha: agentPull.headSha,
      verdict: "approve",
      body: "",
      comments: [],
    }),
    { code: "own_pull_request" },
  );

  // Issues: a new one and a member's post, both public and written by Dot.
  const issueId = randomUUID();
  const issue = await agent(
    ["new-issue", open.channelId, "--id", issueId],
    "Crash on save",
  );
  assert.equal(issue.threadId, issueId);
  assert.equal(
    (await invoke(b, "thread.get", { threadId: issueId })).thread
      .authorCloudAgent?.id,
    dot,
  );
  const post = await invoke(b, "thread.create", {
    channelId: open.channelId,
    body: "Search is slow",
  });
  assert.equal((await agent(["issue", post.id])).threadId, post.id);
  assert.equal((await agent(["show-issue", post.id])).threadId, post.id);

  // A private project reads as missing and refuses its posts.
  await assert.rejects(agent(["show-issue", hidden.issues[0]]), {
    code: "not_found",
  });
  await assert.rejects(agent(["pr", hidden.issues[1]], "Hidden PR"), {
    code: "not_found",
  });
  await assert.rejects(agent(["new-issue", hidden.channelId], "Hidden"), {
    code: "forbidden",
  });
});
