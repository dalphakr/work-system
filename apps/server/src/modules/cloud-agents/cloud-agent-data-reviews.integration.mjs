import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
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
  dataOnlyPulls,
  dataPullReviews,
} from "@work-system/db/schema/data-pulls";
import {
  projectIssues,
  projectMembers,
  projects,
  repositoryGrants,
} from "@work-system/db/schema/projects";
import { eq } from "drizzle-orm";
import { listenToCommands } from "../../../test/command-http.fixture.mjs";
import { signup } from "../../../test/directory-session.fixture.mjs";
import { makeRegistry } from "../../commands.ts";
import { cliScript } from "./cli.ts";

const run = promisify(execFile);

// P-260: a Cloud Agent reviews a pull request with only data changes through
// its CLI. The review shows under its name and never counts toward merging;
// on its own pull request, and for its connector, only comments are allowed.
test("P-260: a Cloud Agent reviews data-only pull requests without counting toward merging", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "ws cloud agent data reviews "));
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
  const project = async (visibility, identifier) => {
    const projectId = randomUUID(),
      channelId = randomUUID();
    await db.insert(projects).values({
      id: projectId,
      workspaceId,
      name: identifier,
      identifier,
      repository: "data-flow/" + identifier.toLowerCase(),
      repositoryId: identifier === "OPEN" ? "801" : "802",
      visibility,
      defaultBranch: "main",
      lastIssueNumber: 2,
    });
    await db.insert(projectMembers).values([
      { projectId, userId: a.id, role: "owner" },
      { projectId, userId: b.id, role: "member" },
    ]);
    await db.insert(repositoryGrants).values([
      { projectId, memberId: a.id, login: "owner", state: "granted" },
      { projectId, memberId: b.id, login: "member", state: "granted" },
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
    return { projectId, channelId };
  };
  // An Issue and its data-only pull request, as the upload leaves them.
  const dataPull = async ({ channelId, projectId }, number, author) => {
    const issueId = randomUUID(),
      pullId = randomUUID(),
      now = new Date().toISOString();
    await db.insert(threads).values({
      id: issueId,
      channelId,
      authorId: a.id,
      rootId: issueId,
      body: "Issue " + number,
      isPrivate: false,
      path: [],
      publishedAt: now,
    });
    await db.insert(projectIssues).values({
      threadId: issueId,
      projectId,
      number,
      title: "Issue " + number,
    });
    await db.insert(threads).values({
      id: pullId,
      channelId,
      authorId: author.memberId,
      authorCloudAgentId: author.cloudAgentId ?? null,
      authorAgent: author.cloudAgentId ? "Dot" : null,
      parentThreadId: issueId,
      rootId: issueId,
      path: [issueId],
      type: "pr",
      body: "Data PR " + number,
      isPrivate: false,
      publishedAt: now,
    });
    await db.insert(dataOnlyPulls).values({
      threadId: pullId,
      issueId,
      title: "Data PR " + number,
      state: "open",
      version: 1,
      changes: [],
      requestHash: "fixture-" + number,
    });
    return pullId;
  };
  const open = await project("public", "OPEN");
  const hidden = await project("private", "HIDE");

  // Reviews never touch the original data; the runtime only serializes them.
  const runtime = {
    workspaceId,
    run: (_id, work) => work(new AbortController().signal),
  };
  const registry = makeRegistry(async () => false, runtime, {});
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
  const reviews = async (pullId) =>
    (
      await db
        .select({
          verdict: dataPullReviews.verdict,
          author: threads.authorCloudAgentId,
        })
        .from(dataPullReviews)
        .innerJoin(threads, eq(threads.id, dataPullReviews.threadId))
        .where(eq(dataPullReviews.pullId, pullId))
    ).map((row) => [row.author, row.verdict]);

  // A member's data PR: the Agent reads it and reviews the version shown now.
  const memberPull = await dataPull(open, 1, { memberId: b.id });
  assert.equal((await agent(["pull", memberPull])).dataVersion, 1);
  const approveId = randomUUID();
  const approved = await agent(
    ["review", memberPull, "approve", "--id", approveId],
    "Looks right to me.",
  );
  assert.equal(approved.id, approveId);
  const { thread: reviewPost } = await invoke(b, "thread.get", {
    threadId: approveId,
  });
  assert.equal(reviewPost.authorCloudAgent?.id, dot);
  // Retrying with the same id gives the same post once.
  assert.equal(
    (
      await agent(
        ["review", memberPull, "approve", "--id", approveId],
        "Looks right to me.",
      )
    ).id,
    approveId,
  );
  await agent(["review", memberPull, "request_changes"], "One question.");
  assert.deepEqual(await reviews(memberPull), [
    [dot, "approve"],
    [dot, "request_changes"],
  ]);
  const state = (
    await invoke(b, "pullRequest.getDataChanges", {
      pullRequestId: memberPull,
      includeReviewState: true,
    })
  ).reviewState;
  assert.equal(state.approval, "none");
  assert.equal(state.changesRequested, false);
  assert.deepEqual(state.latestReviews, []);

  // The Agent's own data PR: it and its connector may only comment.
  const agentPull = await dataPull(open, 2, {
    memberId: a.id,
    cloudAgentId: dot,
  });
  await assert.rejects(agent(["review", agentPull, "approve"]), {
    code: "own_pull_request",
  });
  await assert.rejects(
    invoke(a, "thread.create", {
      id: randomUUID(),
      parentThreadId: agentPull,
      body: "Approved",
      review: { verdict: "approve", data_version: 1 },
    }),
    { code: "own_pull_request" },
  );
  await agent(["review", agentPull, "comment"], "A note.");
  await invoke(b, "thread.create", {
    id: randomUUID(),
    parentThreadId: agentPull,
    body: "Approved",
    review: { verdict: "approve", data_version: 1 },
  });
  assert.deepEqual(await reviews(agentPull), [
    [dot, "comment"],
    [null, "approve"],
  ]);
  // Only the member's review enters the merge check (P-260); whether it is a
  // valid approval also needs database membership (DR-12), absent here.
  assert.deepEqual(
    (
      await invoke(b, "pullRequest.getDataChanges", {
        pullRequestId: agentPull,
        includeReviewState: true,
      })
    ).reviewState.latestReviews.map((r) => [r.memberId, r.verdict]),
    [[b.id, "approve"]],
  );
  // PT-08: the Issue's replies show a data-only PR with the status and
  // reviewers of its Reviews row.
  const { thread: agentPullPost } = await invoke(a, "thread.get", {
    threadId: agentPull,
  });
  const { replySummaries } = await invoke(a, "projects.pull.list", {
    issueId: agentPullPost.parentThreadId,
  });
  const { homeReviews } = await invoke(a, "projects.pull.list", {
    section: "created",
    includeHomeReviews: true,
  });
  const reviewsRow = homeReviews.dataPulls.find(
    (pull) => pull.threadId === agentPull,
  );
  assert.deepEqual(replySummaries, [
    {
      threadId: agentPull,
      issueId: agentPullPost.parentThreadId,
      isPrivate: false,
      headSha: null,
      baseBranch: "main",
      dataVersion: 1,
      state: reviewsRow.state,
      reviewers: reviewsRow.reviewers,
    },
  ]);
  // Its changes need no database's approval, and neither review counts.
  assert.equal(replySummaries[0].state, "ready-for-review");
  assert.deepEqual(
    replySummaries[0].reviewers.map((r) => [r.name, r.review]),
    [
      ["Dot", "commented"],
      ["Member", "commented"],
    ],
  );

  // A private project's pull request stays out of the Agent's reach.
  const hiddenPull = await dataPull(hidden, 1, { memberId: b.id });
  await assert.rejects(agent(["pull", hiddenPull]), { code: "not_found" });
  await assert.rejects(agent(["review", hiddenPull, "approve"]), {
    code: "not_found",
  });
  assert.deepEqual(await reviews(hiddenPull), []);

  // After disconnecting, the credential no longer reviews.
  await invoke(a, "cloudAgent.disconnect", { id: dot });
  await assert.rejects(agent(["review", memberPull, "comment"]), {
    code: "unauthorized",
  });
});
