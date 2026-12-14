import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openDatabase } from "@work-system/db/connection";
import {
  events,
  members,
  user,
  workspaces,
} from "@work-system/db/schema/account";
import { channels, threads } from "@work-system/db/schema/conversations";
import {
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
} from "../../../../../tests/e2e/project-flow/repository.ts";
import { git } from "../../../../local/src/projects.ts";
import { context } from "../../context.ts";
import { Registry } from "../../registry.ts";
import { readDefaultPathState } from "./default-path-state.ts";
import { register } from "./index.ts";
import { syncProjects } from "./sync.ts";
import { syncGithubWebhook } from "./webhook-sync.ts";

test("verified deliveries converge with project polling on the current PR and default branch", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "ws github webhook "));
  const repository = await createRepository(dir);
  const github = await startGithub(repository);
  github.branchCleanup.automatic = true;
  const { db, close } = await openDatabase(join(dir, "database"));
  t.after(async () => {
    await github.close();
    await close();
    await rm(dir, { recursive: true, force: true });
  });
  const fetchOriginal = globalThis.fetch,
    paths = [];
  let confirmedMergeTime;
  let access = true,
    secondPageStatus = 200,
    incompletePage = false;
  t.mock.method(globalThis, "fetch", (input, init) => {
    const url = new URL(input);
    assert.equal(url.hostname, "api.github.com");
    paths.push(url.pathname);
    if (
      url.pathname === "/installation/repositories" &&
      url.searchParams.get("page") === "2"
    ) {
      if (secondPageStatus !== 200)
        return Promise.resolve(Response.json({}, { status: secondPageStatus }));
      if (incompletePage)
        return Promise.resolve(
          Response.json({ total_count: 101, repositories: [] }),
        );
    }
    if (!access && url.pathname.startsWith("/repos/"))
      return Promise.resolve(
        Response.json({ message: "Not Found" }, { status: 404 }),
      );
    if (
      confirmedMergeTime &&
      url.pathname === `/repos/${repositoryName}/pulls/${number}`
    ) {
      return fetchOriginal(new URL(url.pathname, github.url), init).then(
        async (response) =>
          Response.json({
            ...(await response.json()),
            merged_at: confirmedMergeTime,
          }),
      );
    }
    return fetchOriginal(new URL(url.pathname + url.search, github.url), init);
  });
  const workspaceId = randomUUID(),
    owner = randomUUID(),
    projectId = randomUUID(),
    channelId = randomUUID(),
    issueId = randomUUID();
  const actor = { workspaceId, memberId: owner, role: "member" };
  const branch = "flow-001-review",
    number = 77,
    original = await repository.ref("main");
  await git(repository.bare, "branch", branch, original);
  await db
    .insert(workspaces)
    .values({ id: workspaceId, name: "Webhook fixture" });
  await db
    .insert(user)
    .values({ id: owner, name: "Owner", email: "owner@example.test" });
  await db.insert(members).values({ id: owner, workspaceId, role: "member" });
  await db.insert(githubApps).values({
    ...github.config,
    workspaceId,
    callback: "https://example.test/github/callback",
  });
  await db.insert(projects).values({
    id: projectId,
    workspaceId,
    name: "Webhook fixture",
    identifier: "FLOW",
    repository: repositoryName,
    repositoryId: "703",
    visibility: "private",
    defaultBranch: "main",
    filesCommitSha: original,
  });
  await db
    .insert(projectMembers)
    .values({ projectId, userId: owner, role: "owner" });
  await db.insert(channels).values({
    id: channelId,
    workspaceId,
    projectId,
    type: "project",
    creatorId: owner,
    name: "general",
  });
  await db.insert(threads).values({
    id: issueId,
    channelId,
    authorId: owner,
    rootId: issueId,
    body: "Original issue",
    isPrivate: false,
    path: [],
    publishedAt: new Date().toISOString(),
  });
  await db.insert(projectIssues).values({
    threadId: issueId,
    projectId,
    number: 1,
    title: "Original issue",
    branch,
  });
  const deliver = (event) =>
    db.transaction((tx) =>
      syncGithubWebhook(context(tx, actor), { ...event, projectId }),
    );
  const pull = { event: "pull_request", pullNumber: number },
    push = { event: "push", ref: "refs/heads/main" };
  const pathState = (path, viewer = actor) =>
    db.transaction((tx) =>
      readDefaultPathState(context(tx, viewer), { projectId, path }),
    );
  assert.equal(await pathState("draft.md"), "present");
  assert.equal(await pathState("never-tracked.md"), "unknown");
  const poll = () => syncProjects(db, context, false, () => false, false);
  const states = () =>
    db
      .select({ state: projectPulls.state, id: projectPulls.threadId })
      .from(projectPulls);
  const history = () =>
    db.select({ kind: pullActivities.kind }).from(pullActivities);
  await github.openOnGithub(number, branch, {
    state: "open",
    actor: "outside",
  });
  const entered = Promise.withResolvers();
  const resume = Promise.withResolvers();
  github.discovery.beforePage = () => {
    entered.resolve();
    return resume.promise;
  };
  const overlappingPoll = poll();
  try {
    await entered.promise;
    await Promise.all([deliver(pull), deliver(pull)]);
  } finally {
    resume.resolve();
    await overlappingPoll;
  }
  const [opened] = await states();
  assert.deepEqual(await states(), [{ state: "open", id: opened.id }]);
  assert.equal((await history()).filter((r) => r.kind === "opened").length, 1);

  await t.test(
    "a check refresh uses only the matching public PR snapshot",
    async () => {
      const matched = { event: "status", headSha: original };
      const different = "b".repeat(40);
      const details = () =>
        paths.filter((p) => p === `/repos/${repositoryName}/pulls/${number}`)
          .length;
      const projection = () =>
        db
          .select({
            sha: projectPulls.headSha,
            mergeability: projectPulls.mergeability,
          })
          .from(projectPulls);
      const updated = () =>
        db
          .select({ sequence: events.sequence })
          .from(events)
          .where(eq(events.type, "projects.pull.updated"))
          .orderBy(events.sequence);
      await db
        .update(projectPulls)
        .set({ mergeability: "blocked" })
        .where(eq(projectPulls.threadId, opened.id));
      const first = details(),
        before = await updated();
      await deliver({ event: "check_suite", headSha: different });
      assert.equal(details(), first);

      await github.openOnGithub(number, branch, {
        actor: "outside",
        sha: different,
      });
      await deliver(matched);
      assert.equal(details(), first + 1);
      assert.deepEqual(await projection(), [
        { sha: original, mergeability: "blocked" },
      ]);
      assert.deepEqual(await updated(), before);

      await github.openOnGithub(number, branch, { actor: "outside" });
      await deliver({ event: "check_suite", headSha: original });
      assert.equal(details(), first + 2);
      assert.deepEqual(await projection(), [
        { sha: original, mergeability: "clean" },
      ]);
      const after = await updated();
      assert.equal(after.length, before.length + 1);
      await deliver(matched);
      assert.equal(details(), first + 3);
      assert.deepEqual(await updated(), after);
    },
  );

  await writeFile(join(repository.worktree, "draft.md"), "New default bytes\n");
  await git(repository.worktree, "add", "draft.md");
  await git(repository.worktree, "commit", "-m", "Update draft");
  await git(repository.worktree, "push", repository.bare, "main");
  const latest = await repository.ref("main");
  await deliver({ event: "push", ref: "refs/heads/other" });
  assert.equal((await db.select().from(projects))[0].filesCommitSha, original);
  await github.openOnGithub(number, branch, {
    state: "merged",
    actor: "outside",
  });
  await Promise.all([deliver(push), deliver(pull), poll()]);
  // An older delivery is only a hint. Re-read the current remote state.
  await deliver(pull);
  await deliver(push);
  assert.deepEqual(await states(), [{ state: "merged", id: opened.id }]);
  assert.equal((await history()).filter((r) => r.kind === "merged").length, 1);
  assert.equal((await db.select().from(projectIssues))[0].status, "completed");
  assert.equal((await db.select().from(projects))[0].filesCommitSha, latest);
  const changed = await db
    .select()
    .from(events)
    .where(eq(events.type, "file.treeChanged"));
  assert.equal(changed.length, 1);
  assert.equal(changed[0].payload.commitSha, latest);
  const mergeTime = async () =>
    (
      await db
        .select({ value: projectPulls.githubMergedAt })
        .from(projectPulls)
        .where(eq(projectPulls.threadId, opened.id))
    )[0].value;
  assert.equal(await mergeTime(), null);
  confirmedMergeTime = "2026-11-24T12:10:00.000Z";
  await deliver(pull);
  const confirmed = await mergeTime();
  assert.equal(Date.parse(confirmed), Date.parse(confirmedMergeTime));
  confirmedMergeTime = undefined;
  await deliver(pull);
  assert.equal(await mergeTime(), confirmed);
  const before = await history();
  await db
    .update(projects)
    .set({ archived: true })
    .where(eq(projects.id, projectId));
  const requests = paths.length;
  await deliver(pull);
  await deliver(push);
  assert.equal(paths.length, requests);
  await db
    .update(projects)
    .set({ archived: false })
    .where(eq(projects.id, projectId));
  await db.update(members).set({ active: false }).where(eq(members.id, owner));
  await deliver(pull);
  assert.equal(paths.length, requests);
  await db.update(members).set({ active: true }).where(eq(members.id, owner));
  await db
    .update(projects)
    .set({ repositoryId: "another-repository" })
    .where(eq(projects.id, projectId));
  await assert.rejects(
    deliver(pull),
    (error) => error.code === "repository_changed",
  );
  await db
    .update(projects)
    .set({ repositoryId: "703" })
    .where(eq(projects.id, projectId));
  access = false;
  await assert.rejects(deliver(pull), (error) => error.upstreamStatus === 404);
  assert.deepEqual(await history(), before);
  await t.test(
    "repository deliveries follow the installed ID through renames, transfers and reused names",
    async () => {
      access = true;
      await db.insert(repositoryGrants).values({
        projectId,
        memberId: owner,
        login: "owner",
        state: "granted",
      });
      const grants = await db.select().from(repositoryGrants);
      const issue = await db.select().from(projectIssues);
      const posts = await db.select().from(threads).orderBy(threads.id);
      const rooms = await db.select().from(channels);
      const installed = github.installationRepositories;
      const hint = { event: "repository", repositoryId: "703" };
      const check = async (name, available, count) => {
        const [project] = await db.select().from(projects);
        assert.equal(project.repositoryId, "703");
        assert.equal(project.repository, name);
        assert.equal(project.repositoryInstalled, available);
        const changes = await db
          .select()
          .from(events)
          .where(eq(events.type, "projects.updated"));
        assert.equal(changes.length, count);
        for (const change of changes)
          assert.deepEqual(change.audience, { type: "project", id: projectId });
      };
      const start = paths.length;
      await deliver({ ...hint, repositoryId: "704" });
      assert.equal(paths.length, start);
      await deliver(hint);
      await check(repositoryName, true, 0);
      const firstPage = Array.from({ length: 100 }, (_, i) => ({
        id: 2000 + i,
        full_name: i === 0 ? repositoryName : `elsewhere/repo-${i}`,
      }));
      const renamed = { id: 703, full_name: "project-flow/renamed" };
      installed.splice(0, installed.length, ...firstPage, renamed);
      await Promise.all([deliver(hint), deliver(hint)]);
      await check(renamed.full_name, true, 1);
      const transferred = { id: 703, full_name: "new-owner/renamed" };
      installed[100] = transferred;
      secondPageStatus = 503;
      await assert.rejects(
        deliver(hint),
        (err) => err.code === "github_unreachable",
      );
      await check(renamed.full_name, true, 1);
      secondPageStatus = 200;
      incompletePage = true;
      await assert.rejects(
        deliver(hint),
        (err) => err.code === "github_unreachable",
      );
      await check(renamed.full_name, true, 1);
      incompletePage = false;
      await deliver(hint);
      await check(transferred.full_name, true, 2);
      installed.splice(100, 1);
      await deliver(hint);
      await deliver(hint);
      await check(transferred.full_name, false, 3);
      installed.push(transferred);
      await deliver(hint);
      await check(transferred.full_name, true, 4);
      assert.deepEqual(await db.select().from(repositoryGrants), grants);
      assert.deepEqual(await db.select().from(projectIssues), issue);
      assert.deepEqual(
        await db.select().from(threads).orderBy(threads.id),
        posts,
      );
      assert.deepEqual(await db.select().from(channels), rooms);
      assert.ok(
        paths.slice(start).every((path) => !path.startsWith("/repos/")),
      );
    },
  );
  await t.test(
    "confirmed installation loss invalidates only the bound project once without a token",
    async () => {
      const otherWorkspace = randomUUID(),
        otherOwner = randomUUID();
      const otherProject = randomUUID(),
        sibling = randomUUID();
      await db.insert(workspaces).values({
        id: otherWorkspace,
        name: "Other installation",
        singleton: false,
      });
      await db.insert(user).values({
        id: otherOwner,
        name: "Other owner",
        email: "other@example.test",
      });
      await db.insert(members).values({
        id: otherOwner,
        workspaceId: otherWorkspace,
        role: "member",
      });
      await db.insert(githubApps).values({
        ...github.config,
        workspaceId: otherWorkspace,
        installationId: "999",
        callback: "https://other.example.test/github/callback",
      });
      const base = {
        name: "Comparison",
        identifier: "OTHER",
        visibility: "private",
        defaultBranch: "main",
        repositoryInstalled: true,
      };
      await db.insert(projects).values([
        {
          ...base,
          id: sibling,
          workspaceId,
          repositoryId: "704",
          repository: "fixture/sibling",
        },
        {
          ...base,
          id: otherProject,
          workspaceId: otherWorkspace,
          repositoryId: "703",
          repository: repositoryName,
        },
      ]);
      await db.insert(projectMembers).values([
        { projectId: sibling, userId: owner, role: "admin" },
        { projectId: otherProject, userId: otherOwner, role: "owner" },
      ]);
      const lose = (targetId, repositoryId, principal = actor) =>
        db.transaction((tx) =>
          syncGithubWebhook(context(tx, principal), {
            event: "installation_unavailable",
            projectId: targetId,
            repositoryId,
          }),
        );
      const projectsNow = () => db.select().from(projects).orderBy(projects.id);
      const changes = () =>
        db
          .select({ payload: events.payload, audience: events.audience })
          .from(events)
          .where(eq(events.type, "projects.updated"))
          .orderBy(events.sequence);
      const before = await projectsNow(),
        priorEvents = await changes();
      const grants = await db.select().from(repositoryGrants);
      assert.ok(
        grants.some((g) => g.projectId === projectId && g.state === "granted"),
      );
      assert.equal(
        before.find((p) => p.id === projectId).repositoryInstalled,
        true,
      );
      const reads = paths.length;
      await lose(projectId, "704");
      await lose(sibling, "704");
      await lose(otherProject, "703");
      await lose(projectId, "703", {
        workspaceId: otherWorkspace,
        memberId: otherOwner,
        role: "member",
      });
      assert.deepEqual(await projectsNow(), before);
      assert.deepEqual(await changes(), priorEvents);
      await Promise.all([lose(projectId, "703"), lose(projectId, "703")]);
      await lose(projectId, "703");
      assert.deepEqual(
        await projectsNow(),
        before.map((p) =>
          p.id === projectId ? { ...p, repositoryInstalled: false } : p,
        ),
      );
      assert.deepEqual(await changes(), [
        ...priorEvents,
        {
          payload: { projectId },
          audience: { type: "project", id: projectId },
        },
      ]);
      assert.deepEqual(await db.select().from(repositoryGrants), grants);
      assert.equal(paths.length, reads);
    },
  );
  await t.test(
    "confirmed loss keeps stored PR and Issue readable while remote commands are blocked",
    async () => {
      const registry = new Registry();
      register(registry);
      const run = (name, input) =>
        db.transaction((tx) =>
          registry.commands.get(name).run(input, context(tx, actor)),
        );
      await db
        .update(projectIssues)
        .set({ status: "in_progress" })
        .where(eq(projectIssues.threadId, issueId));
      await db
        .update(projectPulls)
        .set({ state: "open" })
        .where(eq(projectPulls.threadId, opened.id));
      const reads = paths.length;
      const pr = await run("projects.pull.get", { pullId: opened.id });
      assert.equal(pr.threadId, opened.id);
      assert.equal(
        (await run("projects.issue.get", { threadId: issueId })).threadId,
        issueId,
      );
      const timeline = await run("projects.pull.timeline", {
        pullId: opened.id,
      });
      assert.ok(timeline.activities.length);
      const operations = [
        ["projects.issue.ensureBranch", { threadId: issueId }],
        ["projects.pull.refresh", { pullId: opened.id }],
        ["projects.pull.files", { pullId: opened.id }],
        ["projects.pull.change", { pullId: opened.id, action: "close" }],
        ["projects.pull.mergeOptions", { pullId: opened.id }],
        ["projects.pull.merge", { pullId: opened.id, headSha: pr.headSha }],
      ];
      for (const [name, input] of operations)
        await assert.rejects(run(name, input), {
          code: "github_repo_not_accessible",
          status: 409,
          message: "GitHub can't access new-owner/renamed",
        });
      assert.equal(paths.length, reads);
      github.installationRepositories.splice(
        0,
        github.installationRepositories.length,
        { id: 703, full_name: repositoryName },
      );
      await deliver({ event: "repository", repositoryId: "703" });
      assert.equal(
        (await run("projects.issue.ensureBranch", { threadId: issueId }))
          .branch,
        branch,
      );
    },
  );
  await t.test(
    "default-path history follows committed removals, renames, restores and rewinds",
    async () => {
      const folder = "notes_100%",
        originalPath = `${folder}/one.md`,
        renamedPath = `${folder}/two.md`;
      const commit = async (title) => {
        await git(repository.worktree, "add", "-A");
        await git(repository.worktree, "commit", "-m", title);
        await git(repository.worktree, "push", repository.bare, "main");
        return repository.ref("main");
      };
      await mkdir(join(repository.worktree, folder));
      await writeFile(join(repository.worktree, originalPath), "one");
      await writeFile(join(repository.worktree, folder, "keep.md"), "keep");
      assert.equal(await pathState(originalPath), "unknown");
      const first = await commit("Add two files under the same folder");
      await deliver(push);
      for (const path of [folder, originalPath, `${folder}/keep.md`])
        assert.equal(await pathState(path), "present");
      await git(repository.worktree, "mv", originalPath, renamedPath);
      await commit("Rename one file");
      github.treeSync.failNext = true;
      await assert.rejects(deliver(push));
      assert.equal(await pathState(originalPath), "present");
      assert.equal(await pathState(renamedPath), "unknown");
      await deliver(push);
      await deliver(push);
      assert.equal(await pathState(originalPath), "deleted");
      assert.equal(await pathState(renamedPath), "present");
      assert.equal(await pathState(folder), "present");
      await git(repository.worktree, "rm", "-r", folder);
      await commit("Remove the last files");
      await deliver(push);
      assert.equal(await pathState(renamedPath), "deleted");
      assert.equal(await pathState(folder), "deleted");
      assert.equal(await pathState(`${folder}/never.md`), "unknown");
      await git(
        repository.worktree,
        "push",
        "--force",
        repository.bare,
        `${first}:refs/heads/main`,
      );
      await deliver(push);
      assert.equal(await pathState(originalPath), "present");
      assert.equal(await pathState(folder), "present");
      assert.equal(await pathState(renamedPath), "deleted");
      // A divergent default branch must use both trees, including the old side.
      await git(repository.worktree, "switch", "--detach", `${first}^`);
      await writeFile(join(repository.worktree, "restored.md"), "new history");
      await git(repository.worktree, "add", "restored.md");
      await git(repository.worktree, "commit", "-m", "Replace default history");
      await git(
        repository.worktree,
        "push",
        "--force",
        repository.bare,
        "HEAD:main",
      );
      await deliver(push);
      assert.equal(await pathState(originalPath), "deleted");
      assert.equal(await pathState(folder), "deleted");
      assert.equal(await pathState("restored.md"), "present");
      const second = randomUUID();
      await db.insert(user).values({
        id: second,
        name: "Reader",
        email: "path-reader@example.test",
      });
      await db
        .insert(members)
        .values({ id: second, workspaceId, role: "member" });
      await db
        .insert(projectMembers)
        .values({ projectId, userId: second, role: "member" });
      const reader = { ...actor, memberId: second };
      assert.equal(await pathState(originalPath, reader), "deleted");
      assert.equal(await pathState("restored.md", reader), "present");
      assert.equal(await pathState("never-tracked.md", reader), "unknown");
      await assert.rejects(
        pathState(originalPath, { ...actor, memberId: randomUUID() }),
        { code: "not_found" },
      );
    },
  );
  assert.deepEqual(github.failures, []);
});
