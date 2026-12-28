import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openDatabase } from "@work-system/db/connection";
import { members, models, workspaces } from "@work-system/db/schema/account";
import { builtinRdbStructureCache } from "@work-system/db/schema/builtin-rdb";
import {
  channelMembers,
  channels,
  threads,
} from "@work-system/db/schema/conversations";
import {
  dataOnlyPulls,
  dataPullHistory,
} from "@work-system/db/schema/data-pulls";
import {
  projectIssues,
  projectMembers,
  projectPulls,
  projects,
  pullActivities,
  repositoryGrants,
} from "@work-system/db/schema/projects";
import { and, eq, sql } from "drizzle-orm";
import { execute, makeRegistry } from "../src/commands.ts";
import { principal } from "../src/modules/account/auth.ts";
import { QueryRuntime } from "../src/modules/structured-data/query.ts";
import { signup } from "./directory-session.fixture.mjs";

test("DB-05 Issue and PR directory rows agree with the current reader and lifecycle", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "issue-pull-directory-"));
  const host = await openDatabase(dir, undefined, { release: "a".repeat(40) });
  const { db, userSql } = host;
  const ws = randomUUID(),
    otherWs = randomUUID(),
    secret = randomBytes(32).toString("hex");
  const runtime = new QueryRuntime(
    userSql,
    ws,
    "test-generation",
    new AbortController().signal,
  );
  runtime.activateVerifiedGeneration("test-generation");
  t.after(async () => {
    await runtime.drainForMaintenance();
    await host.close();
    await rm(dir, { recursive: true, force: true });
  });
  await db.insert(workspaces).values([
    { id: ws, name: "One" },
    { id: otherWs, name: "Two", singleton: false },
  ]);
  const a = await signup(host, "Alice", ws, secret),
    b = await signup(host, "Bob", ws, secret),
    c = await signup(host, "Other", otherWs, secret);
  await db.update(members).set({ role: "member" }).where(eq(members.id, b.id));
  await db.insert(models).values({
    workspaceId: ws,
    creatorId: a.id,
    modelId: "fixture",
    alias: "Test",
    baseUrl: "http://localhost",
    secret: "",
    keyLast4: "",
  });
  const registry = makeRegistry(userSql.available, runtime);
  const cmd = (who, name, input) =>
    execute(db, registry, name, input, who.state);
  const query = async (who, sql) =>
    (
      await cmd(who, "data.query", {
        rdb: "workspace",
        query_id: (await db.$client`select uuidv7() as id`)[0].id,
        sql,
      })
    ).rows;
  const projectId = randomUUID(),
    channelId = randomUUID(),
    issueId = randomUUID();
  await db.insert(projects).values({
    id: projectId,
    workspaceId: ws,
    name: "Private team",
    identifier: "TEAM",
    visibility: "private",
    repository: "team/test",
    repositoryId: "801",
    defaultBranch: "main",
  });
  await db.insert(projectMembers).values(
    [a, b].map((who) => ({
      projectId,
      userId: who.id,
      role: who === a ? "owner" : "member",
    })),
  );
  await db
    .insert(repositoryGrants)
    .values({ projectId, memberId: a.id, login: "alice", state: "granted" });
  await db.insert(channels).values({
    id: channelId,
    projectId,
    workspaceId: ws,
    name: "General",
    type: "project",
    creatorId: a.id,
  });
  await db
    .insert(channelMembers)
    .values([a, b].map((who) => ({ channelId, userId: who.id })));
  await cmd(a, "thread.create", { id: issueId, channelId, body: "Plan" });
  await db.insert(projectIssues).values({
    threadId: issueId,
    projectId,
    number: 1002,
    createdAt: "2026-11-24T09:30:00.000Z",
    title: "Ship",
    priority: "high",
    dueDate: "2026-12-10",
    assigneeId: b.id,
    branch: "team/plan",
  });
  const getIssue = (who) =>
    cmd(who, "projects.issue.get", { threadId: issueId });
  const issue = await getIssue(b);
  const [i] = await query(b, "select * from work_system.issues");
  assert.deepEqual(i.slice(0, 9), [
    issue.threadId,
    issue.threadId,
    issue.projectId,
    issue.identifier,
    issue.title,
    issue.status,
    issue.priority,
    issue.dueDate,
    issue.assigneeId,
  ]);
  assert.equal(Date.parse(i[9]), Date.parse("2026-11-24T09:30:00.000Z"));
  assert.equal(i[10], null);
  const editOnly = (changes) =>
    cmd(a, "projects.issue.update", {
      threadId: issueId,
      issueOnly: true,
      ...changes,
    });
  // A client without a merge flow can still complete an unlinked issue.
  assert.equal((await editOnly({ status: "completed" })).status, "completed");
  await editOnly({ status: "todo" });
  for (const status of ["completed", "todo", "closed"]) {
    await cmd(a, "projects.issue.update", { threadId: issueId, status });
    const current = await getIssue(b);
    const [[value, time]] = await query(
      b,
      "select status, completed_at from work_system.issues",
    );
    assert.equal(value, current.status);
    if (status === "completed")
      assert.equal(Date.parse(time), Date.parse(current.endedAt));
    else assert.equal(time, null);
  }
  await cmd(a, "projects.issue.update", { threadId: issueId, status: "todo" });
  const draft = randomUUID();
  await cmd(a, "projects.pull.createPrivate", {
    id: draft,
    issueId,
    body: "Private work",
    branch: "team/plan",
    draft: true,
    paths: ["a.txt"],
  });
  assert.equal(
    (await cmd(a, "projects.pull.privateDraft", { threadId: draft })).draft,
    true,
  );
  await assert.rejects(
    cmd(b, "projects.pull.privateDraft", { threadId: draft }),
    { code: "not_found" },
  );
  const getThread = (who, id) =>
    cmd(who, "thread.get", { threadId: id }).then((r) => r.thread);
  const draftPost = await getThread(a, draft);
  // The linked-items summary and the actual reply list share a scope.
  assert.equal((await getThread(a, issueId)).linkCounts.draftPullRequests, 1);
  const scoped = await cmd(a, "thread.get", {
    threadId: issueId,
    excludePrivateThreads: true,
  });
  assert.equal(scoped.thread.linkCounts.draftPullRequests, 0);
  const [d] = await query(a, "select * from work_system.pull_requests");
  assert.deepEqual(d.slice(0, 6), [draft, draft, issueId, null, "draft", a.id]);
  assert.equal(Date.parse(d[6]), Date.parse(draftPost.createdAt));
  assert.equal(d[7], null);
  assert.deepEqual(
    await query(b, "select * from work_system.pull_requests"),
    [],
  );
  const gh = randomUUID(),
    opened = "2026-11-25T10:00:00.000Z",
    merged = "2026-11-27T11:00:00.000Z";
  await cmd(a, "thread.create", {
    id: gh,
    channelId,
    parentThreadId: issueId,
    body: "GitHub pull",
  });
  await db.update(threads).set({ type: "pr" }).where(eq(threads.id, gh));
  await db.insert(projectPulls).values({
    threadId: gh,
    issueId,
    projectId,
    number: 9,
    nodeId: "PR_9",
    title: "GitHub",
    authorId: a.id,
    url: "https://example.test/pull/9",
    state: "merged",
    headSha: "a".repeat(40),
    headBranch: "topic",
    baseBranch: "main",
    mergeability: "clean",
    additions: 1,
    deletions: 0,
    changedFiles: 1,
    reviewRequired: false,
  });
  // A pull changes between opening the form and acquiring the issue lock.
  // Wait for the actual blocked query, not a delay before starting the edit.
  async function concurrentTransition(table, id, state) {
    let pending;
    await db.transaction(async (tx) => {
      await tx
        .select({ id: projectIssues.threadId })
        .from(projectIssues)
        .where(eq(projectIssues.threadId, issueId))
        .for("update");
      await tx.update(table).set({ state }).where(eq(table.threadId, id));
      const [{ pid }] = await tx.execute(sql`select pg_backend_pid() as pid`);
      pending = editOnly({
        status: "need_review",
        title: "Waiting for review",
      }).then(
        (value) => ({ value }),
        (error) => ({ error }),
      );
      const deadline = Date.now() + 5000;
      for (;;) {
        const [{ waiting }] = await db.execute(sql`
          select exists(select from pg_stat_activity
             where ${pid}::integer = any(pg_blocking_pids(pid))
             and query like '%project_issues%') as waiting
        `);
        if (waiting) break;
        assert.ok(
          Date.now() < deadline,
          "Edit did not wait for the issue lock",
        );
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
    });
    return pending;
  }
  async function checkPullImpact(table, id) {
    const setState = (state) =>
      db.update(table).set({ state }).where(eq(table.threadId, id));
    const refused = { code: "linked_pull_change", status: 409 };
    const blocked = await concurrentTransition(table, id, "draft");
    assert.equal(blocked.error?.code, refused.code);
    assert.equal(blocked.error.status, refused.status);
    assert.equal((await getIssue(b)).title, "Ship");
    for (const status of ["closed", "need_review", "completed"]) {
      await assert.rejects(editOnly({ status }), refused);
    }
    assert.equal((await getIssue(b)).status, "todo");
    assert.equal((await editOnly({ priority: "low" })).priority, "low");
    await editOnly({ priority: "high" });
    const allowed = await concurrentTransition(table, id, "open");
    assert.ifError(allowed.error);
    assert.equal(allowed.value.status, "need_review");
    assert.equal((await getIssue(b)).title, "Waiting for review");
    await editOnly({ title: "Ship" });
    await assert.rejects(
      editOnly({ status: "completed", title: "Never applied" }),
      refused,
    );
    await assert.rejects(editOnly({ status: "closed" }), refused);
    assert.equal((await getIssue(b)).title, "Ship");
    await editOnly({ status: "todo" });
    if (table === projectPulls) {
      await setState("files_merged");
      await assert.rejects(editOnly({ status: "completed" }), refused);
      assert.equal((await editOnly({ status: "closed" })).status, "closed");
    }
    await setState("closed");
    assert.equal((await editOnly({ status: "completed" })).status, "completed");
    await setState("merged");
    assert.equal((await editOnly({ status: "closed" })).status, "closed");
    await editOnly({ status: "todo" });
  }
  await checkPullImpact(projectPulls, gh);
  await db.insert(pullActivities).values({
    id: randomUUID(),
    pullId: gh,
    kind: "opened",
    headSha: "a".repeat(40),
    createdAt: opened,
  });
  const getPull = (who) => cmd(who, "projects.pull.get", { pullId: gh });
  const g = await getPull(b);
  const selectPull =
    "select * from work_system.pull_requests where github_number=9";
  assert.equal((await query(b, selectPull))[0][7], null);
  await db.insert(pullActivities).values({
    id: randomUUID(),
    pullId: gh,
    kind: "merged",
    headSha: "a".repeat(40),
    createdAt: merged,
  });
  assert.equal((await query(b, selectPull))[0][7], null);
  await db
    .update(projectPulls)
    .set({ githubMergedAt: merged })
    .where(eq(projectPulls.threadId, gh));
  const [pr] = await query(b, selectPull);
  assert.deepEqual(pr.slice(0, 6), [
    g.threadId,
    g.threadId,
    g.issueId,
    String(g.number),
    g.state,
    g.authorId,
  ]);
  assert.deepEqual(pr.slice(6).map(Date.parse), [
    Date.parse(opened),
    Date.parse(merged),
  ]);
  const data = randomUUID(),
    hidden = randomUUID();
  await cmd(a, "thread.create", {
    id: data,
    channelId,
    parentThreadId: issueId,
    body: "Data only",
  });
  await db.update(threads).set({ type: "pr" }).where(eq(threads.id, data));
  await db.insert(dataOnlyPulls).values({
    threadId: data,
    issueId,
    title: "Data only",
    state: "merged",
    version: 2,
    changes: [],
    requestHash: "fixture",
  });
  const applyId = randomUUID();
  await db.insert(dataPullHistory).values({
    id: applyId,
    pullId: data,
    rdbId: ws,
    memberId: a.id,
    version: 1,
    changes: [],
    createdAt: merged,
  });
  await checkPullImpact(dataOnlyPulls, data);
  const sqlData = `select github_number,merged_at from work_system.pull_requests where id='${data}'`;
  assert.deepEqual(await query(b, sqlData), [[null, null]]);
  await db
    .update(dataPullHistory)
    .set({ version: 2 })
    .where(eq(dataPullHistory.id, applyId));
  assert.equal(Date.parse((await query(b, sqlData))[0][1]), Date.parse(merged));
  await cmd(a, "thread.create", {
    id: hidden,
    channelId,
    body: "Secret issue",
    visibility: "private",
  });
  await db
    .insert(projectIssues)
    .values({ threadId: hidden, projectId, number: 7, title: "Secret issue" });
  assert.equal(
    (await cmd(a, "projects.issue.get", { threadId: hidden })).identifier,
    "TEAM-007",
  );
  await assert.rejects(cmd(b, "projects.issue.get", { threadId: hidden }), {
    code: "not_found",
  });
  // A private issue posted last still ranks first on its author's desktop.
  // The phone needs the first shared issue, not an empty page and a count of two.
  const recent = { projectId, order: "recent", limit: 1, includeCounts: true };
  const original = await cmd(a, "projects.issue.list", recent);
  assert.equal(original.issues[0].threadId, hidden);
  assert.equal(original.hasMore, true);
  assert.deepEqual(original.counts, { open: 2, done: 0 });
  const shared = { excludePrivateThreads: true };
  const first = await cmd(a, "projects.issue.list", { ...recent, ...shared });
  assert.deepEqual(
    first.issues.map((i) => i.threadId),
    [issueId],
  );
  assert.equal(first.hasMore, false);
  assert.deepEqual(first.counts, { open: 1, done: 0 });
  for (const lookup of [{ threadId: hidden }, { identifier: "TEAM-007" }]) {
    await assert.rejects(
      cmd(a, "projects.issue.get", { ...lookup, ...shared }),
      {
        code: "not_found",
      },
    );
  }
  await assert.rejects(
    cmd(a, "projects.issue.list", { ancestorId: hidden, ...shared }),
    { code: "not_found" },
  );
  assert.equal(
    (await cmd(a, "projects.issue.get", { ...shared, threadId: issueId }))
      .threadId,
    issueId,
  );
  for (const who of [a, b]) {
    const { issues } = await cmd(who, "projects.issue.list", { projectId });
    assert.deepEqual(
      (
        await query(who, "select key from work_system.issues order by key")
      ).flat(),
      issues.map((i) => i.identifier).sort(),
    );
  }
  const count = (who) =>
    query(
      who,
      "select count(*) from work_system.issues i join work_system.pull_requests p on i.id=p.issue_id",
    );
  assert.deepEqual(await count(a), [["3"]]);
  assert.deepEqual(await count(b), [["2"]]);
  const listedCounts = async (who) => {
    const { tables } = await cmd(who, "table.list", {
      rdb: "workspace",
      schema: "work_system",
    });
    return ["issues", "pull_requests"].map(
      (name) => tables.find((table) => table.name === name).estimated_rows,
    );
  };
  const snapshot = () =>
    db
      .select({
        fetchedAt: builtinRdbStructureCache.fetchedAt,
        fingerprint: builtinRdbStructureCache.fingerprint,
        setupRequired: builtinRdbStructureCache.sqlSetupRequired,
      })
      .from(builtinRdbStructureCache)
      .where(eq(builtinRdbStructureCache.workspaceId, ws));
  assert.deepEqual(await listedCounts(a), [2, 3]);
  const readySnapshot = await snapshot();
  assert.equal(readySnapshot[0].setupRequired, false);
  assert.deepEqual(await listedCounts(b), [1, 2]);

  await db
    .delete(projectMembers)
    .where(
      and(
        eq(projectMembers.projectId, projectId),
        eq(projectMembers.userId, b.id),
      ),
    );
  for (const get of [
    getIssue,
    getPull,
    (who) => getThread(who, gh),
    (who) => cmd(who, "pullRequest.getDataChanges", { pullRequestId: data }),
  ])
    await assert.rejects(get(b), { code: "not_found" });
  assert.deepEqual(await query(b, "select * from work_system.issues"), []);
  assert.deepEqual(await query(b, selectPull), []);
  assert.deepEqual(await count(b), [["0"]]);
  assert.deepEqual(await listedCounts(b), [0, 0]);
  assert.deepEqual(await listedCounts(a), [2, 3]);
  assert.deepEqual(await snapshot(), readySnapshot);

  await db.$client`revoke select on work_system.pull_requests from ws_sql_reader`;
  try {
    const refresh = await cmd(a, "rdb.refreshStructure", { rdbId: ws });
    assert.equal(refresh.sql_setup_required, true);
    assert.equal(refresh.schema_changed, false);
    const unreadySnapshot = await snapshot();
    assert.deepEqual(await listedCounts(a), [2, 3]);
    assert.deepEqual(await listedCounts(b), [0, 0]);
    assert.deepEqual(await snapshot(), unreadySnapshot);
  } finally {
    await db.$client`grant select on work_system.pull_requests to ws_sql_reader`;
  }

  assert.deepEqual(await count(a), [["3"]]);
  const read = (conn) =>
    conn`select (select count(*) from work_system.issues)::int i,(select count(*) from work_system.pull_requests)::int p`;
  for (const [who, source] of [
    [a, "plugin"],
    [c, "member"],
  ]) {
    const [row] = await db.transaction(async (tx) => {
      const identity = await principal(tx, who.state);
      return userSql.withProductViewer({ db: tx, ...identity }, source, read);
    });
    assert.deepEqual({ ...row }, { i: 0, p: 0 });
  }
  t.diagnostic(
    "Author 3 PRs, reader 2 before revocation and 0 after. Private draft and unknown merge time have NULL GitHub number and merged_at respectively.",
  );
});
