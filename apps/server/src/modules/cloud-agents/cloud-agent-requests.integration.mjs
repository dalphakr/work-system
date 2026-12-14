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
import { cloudAgentRequests } from "@work-system/db/schema/cloud-agent-requests";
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
  const verifier = "cloud-agent-request-" + actor + "-verifier";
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

// P-134 / D-46: a Cloud Agent asks to merge with an approval card in the
// mention's discussion; a member who can merge allows or denies it there.
test("04 9-17 / P-134: a Cloud Agent's merge request waits for a member who can merge", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "ws cloud agent requests "));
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

  const { credential } = JSON.parse(
    await readFile(join(agentHome, ".work-system", "agent.json"), "utf8"),
  );
  const asAgent = (name, input) =>
    fetch(origin + "/api/commands/" + name, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: "Bearer " + credential,
      },
      body: JSON.stringify(input),
    });
  const pulls = [];
  for (const issueId of open.issues)
    pulls.push(
      await invoke(a, "projects.pull.create", {
        id: randomUUID(),
        issueId,
        body: "Member PR",
        draft: false,
        sendToChannel: false,
      }),
    );
  // A member mentions Dot; Dot answers with a merge request card.
  async function ask(pullId, text) {
    await invoke(b, "thread.create", {
      channelId: open.channelId,
      body: "[@Dot](agent://" + dot + ") " + text,
    });
    const { mentions } = await agent(["mentions"]);
    assert.equal(mentions.length, 1);
    const id = randomUUID();
    const args = [
      "request-merge",
      mentions[0].requestId,
      pullId,
      "--reason",
      "Approved and checks pass.",
      "--id",
      id,
    ];
    const result = await agent(args, "I'll ask a member to merge it.");
    return { id, args, result };
  }
  const view = async (member, id) =>
    (await invoke(member, "cloudAgent.getRequest", { threadId: id })).request;

  const first = await ask(pulls[0].threadId, "please merge the first PR");
  assert.deepEqual(first.result, {
    id: first.id,
    threadId: first.id,
    status: "pending",
    failure: null,
  });
  // A retry with the same id posts nothing new; the mention left the list.
  assert.deepEqual(
    await agent(first.args, "I'll ask a member to merge it."),
    first.result,
  );
  assert.deepEqual((await agent(["mentions"])).mentions, []);
  const card = (await invoke(b, "thread.get", { threadId: first.id })).thread;
  assert.equal(card.authorCloudAgent?.id, dot);
  let request = await view(b, first.id);
  assert.equal(request.title, "Merge OPEN-001?");
  assert.equal(request.requestedBy, "Member");
  assert.equal(request.target.identifier, "OPEN-001");
  assert.equal(request.target.head, "agent-pr-1");
  assert.equal(request.reason, "Approved and checks pass.");
  assert.equal(request.status, "pending");
  assert.equal(request.canDecide, true);
  assert.equal(request.waitingFor, null);

  // A member outside the project waits; the Agent itself never answers.
  request = await view(c, first.id);
  assert.equal(request.canDecide, false);
  assert.equal(
    request.waitingFor,
    "Waiting for a member who can merge pull requests in OPEN.",
  );
  await assert.rejects(
    invoke(c, "cloudAgent.respondToRequest", {
      id: first.id,
      decision: "allow",
    }),
    { code: "forbidden" },
  );
  const agentAnswer = await asAgent("cloudAgent.respondToRequest", {
    id: first.id,
    decision: "allow",
  });
  assert.ok(!agentAnswer.ok, String(agentAnswer.status));
  assert.equal((await view(b, first.id)).status, "pending");

  // Deny leaves the pull request open.
  const second = await ask(pulls[1].threadId, "merge the second one too");
  const denied = await invoke(b, "cloudAgent.respondToRequest", {
    id: second.id,
    decision: "deny",
  });
  assert.equal(denied.status, "denied");
  assert.equal(denied.respondedBy, "Member");
  assert.equal((await agent(second.args, "x")).status, "denied");
  assert.equal((await agent(["pull", pulls[1].threadId])).state, "open");

  // Allow merges as the member who allowed it; the Agent is the actor.
  const allowed = await invoke(b, "cloudAgent.respondToRequest", {
    id: first.id,
    decision: "allow",
  });
  assert.equal(allowed.status, "allowed");
  assert.equal(allowed.failure, null);
  assert.equal(allowed.respondedBy, "Member");
  assert.equal((await agent(["pull", pulls[0].threadId])).state, "merged");
  const merged = (
    await invoke(b, "projects.pull.timeline", { pullId: pulls[0].threadId })
  ).activities.find((row) => row.kind === "merged");
  assert.equal(merged.actorId, b.id);
  assert.equal(merged.actorCloudAgent?.id, dot);
  assert.equal(merged.actorAgent, "Dot");
  assert.equal(merged.allowedBy, b.id);
  // Answering again returns the recorded answer.
  assert.equal(
    (
      await invoke(b, "cloudAgent.respondToRequest", {
        id: first.id,
        decision: "deny",
      })
    ).status,
    "allowed",
  );

  // A merge that fails after Allow shows why on the card.
  const third = await ask(pulls[2].threadId, "and the third");
  const [stored] = await db
    .select()
    .from(cloudAgentRequests)
    .where(eq(cloudAgentRequests.id, third.id));
  await db
    .update(cloudAgentRequests)
    .set({ input: { ...stored.input, headSha: "0".repeat(40) } })
    .where(eq(cloudAgentRequests.id, third.id));
  const failed = await invoke(b, "cloudAgent.respondToRequest", {
    id: third.id,
    decision: "allow",
  });
  assert.equal(failed.status, "allowed");
  assert.match(failed.failure, /^Couldn't merge OPEN-003\. /);
  assert.equal((await agent(["pull", pulls[2].threadId])).state, "open");
  assert.equal((await agent(third.args, "x")).failure, failed.failure);

  // Disconnecting the Agent cancels its waiting requests.
  const fourth = await ask(pulls[2].threadId, "try the third again");
  await invoke(a, "cloudAgent.disconnect", { id: dot });
  assert.equal((await view(b, fourth.id)).status, "canceled");
  assert.equal((await view(b, fourth.id)).canDecide, false);
});
