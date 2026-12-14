import assert from "node:assert/strict";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openDatabase } from "@work-system/db/connection";
import { members, models, workspaces } from "@work-system/db/schema/account";
import { builtinRdbMembers } from "@work-system/db/schema/builtin-rdb";
import {
  channelMembers,
  channels,
  notifications,
  threadFollows,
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
import { openWriteOverlay } from "@work-system/db/write-overlay";
import { eq } from "drizzle-orm";
import WebSocket from "ws";
import { startGithub } from "../../../../../tests/e2e/project-flow/github.ts";
import {
  createRepository,
  repositoryName,
} from "../../../../../tests/e2e/project-flow/repository.ts";
import { postId } from "../../../../local/src/post-id.ts";
import { git } from "../../../../local/src/projects.ts";
import { listenToCommands } from "../../../test/command-http.fixture.mjs";
import { signup } from "../../../test/directory-session.fixture.mjs";
import { openExternalRdbFixture } from "../../../test/external-rdb.fixture.mjs";
import { makeRegistry } from "../../commands.js";
import { attachEvents } from "../../realtime.ts";
import { QueryRuntime } from "../structured-data/query.ts";

function externalInsertChange({
  rdbId,
  recordedBy,
  schemaName,
  tableName,
  relationOid,
  seq = 1,
  id,
  label,
}) {
  const idCell = { type: "int4", text: String(id) };
  const labelCell = { type: "text", text: label };
  return {
    id: randomUUID(),
    version: 1,
    seq,
    rdbId,
    targetId: postId(),
    targetKind: "table",
    op: "insert",
    schemaName,
    tableName,
    relationOid,
    recordedBy,
    recordedAgent: null,
    recordedAt: new Date().toISOString(),
    after: { id: idCell, label: labelCell },
    primaryKey: { id: idCell },
    rowKey: {
      kind: "primary",
      columns: [{ name: "id", type: "int4" }],
      newValues: [idCell],
    },
  };
}

function rowInsertChange({
  rdbId,
  recordedBy,
  schemaName,
  tableName,
  relationOid,
  targetId = postId(),
  seq = 1,
  after,
  primaryKey,
}) {
  return {
    id: randomUUID(),
    version: 1,
    seq,
    rdbId,
    targetId,
    targetKind: "table",
    op: "insert",
    schemaName,
    tableName,
    relationOid,
    recordedBy,
    recordedAgent: null,
    recordedAt: new Date().toISOString(),
    after,
    ...(primaryKey ? { primaryKey } : {}),
  };
}

async function openSocket(origin, cookie) {
  const url = new URL("/ws?after=0&from=latest", origin);
  url.protocol = "ws:";
  const ws = new WebSocket(url, {
    headers: { cookie, origin },
  });
  const received = [];
  let resolveReady;
  const ready = new Promise((resolve) => {
    resolveReady = resolve;
  });
  ws.on("message", (raw) => {
    const parsed = JSON.parse(String(raw));
    if (parsed.type === "events.ready") {
      resolveReady();
      return;
    }
    received.push(parsed);
  });
  await new Promise((resolve, reject) => {
    ws.once("open", resolve);
    ws.once("error", reject);
  });
  await ready;
  return {
    events: received,
    clear() {
      received.length = 0;
    },
    async waitFor(predicate, timeoutMs = 4000) {
      const deadline = Date.now() + timeoutMs;
      while (Date.now() < deadline) {
        const hit = received.find(predicate);
        if (hit) return hit;
        await new Promise((r) => setTimeout(r, 25));
      }
      throw new Error(
        `Timed out waiting for WS event. Seen: ${JSON.stringify(received)}`,
      );
    },
    async settle(ms = 250) {
      await new Promise((r) => setTimeout(r, ms));
    },
    close() {
      ws.close();
    },
  };
}

async function setupMultiRdbEnv(t, { withGithub = false } = {}) {
  const dir = await mkdtemp(join(tmpdir(), "ws data pull notices "));
  let host, overlay, runtime, warehouse, github, repository, stopEvents;
  t.after(async () => {
    stopEvents?.();
    try {
      await runtime?.drainForMaintenance();
    } finally {
      try {
        await warehouse?.close();
      } finally {
        try {
          await github?.close();
        } finally {
          try {
            await overlay?.close();
          } finally {
            try {
              await host?.close();
            } finally {
              await rm(dir, { recursive: true, force: true });
            }
          }
        }
      }
    }
  });

  host = await openDatabase(dir, undefined, { release: "c".repeat(40) });
  overlay = await openWriteOverlay();
  warehouse = await openExternalRdbFixture({ host, dir });
  const { db } = host;
  const workspaceId = randomUUID();
  const projectId = randomUUID();
  const channelId = randomUUID();
  const secret = randomBytes(32).toString("hex");
  await db.insert(workspaces).values({ id: workspaceId, name: "DataNotices" });

  // Five distinct members with distinct RDB permissions:
  // - author (owner): Built-in RDB owner + External RDB owner
  // - builtinOnly (B): Built-in RDB member ONLY
  // - externalOnly (C): External RDB member ONLY
  // - bothRdb (D): BOTH Built-in RDB + External RDB member
  // - noRdb (E): project member with NO RDB access
  // - assignee (F): Issue assignee, does NOT follow Issue/PR
  const author = await signup(host, "Author", workspaceId, secret);
  const builtinOnly = await signup(host, "BuiltinOnly", workspaceId, secret);
  const externalOnly = await signup(host, "ExternalOnly", workspaceId, secret);
  const bothRdb = await signup(host, "BothRdb", workspaceId, secret);
  const noRdb = await signup(host, "NoRdb", workspaceId, secret);
  const assignee = await signup(host, "Assignee", workspaceId, secret);
  const all = [author, builtinOnly, externalOnly, bothRdb, noRdb, assignee];

  await db
    .update(members)
    .set({ role: "owner" })
    .where(eq(members.id, author.id));
  await db.insert(models).values({
    workspaceId,
    creatorId: author.id,
    modelId: "fixture",
    alias: "Local",
    baseUrl: "http://localhost",
    secret: "",
    keyLast4: "",
  });
  for (const m of [builtinOnly, externalOnly, bothRdb, noRdb, assignee])
    await db
      .update(members)
      .set({ role: "member" })
      .where(eq(members.id, m.id));

  let originalSha = null;
  if (withGithub) {
    repository = await createRepository(dir);
    github = await startGithub(repository);
    originalSha = await repository.ref("main");
    const fetchOriginal = globalThis.fetch;
    t.mock.method(globalThis, "fetch", (input, init) => {
      const url = new URL(typeof input === "string" ? input : input.url);
      if (url.hostname === "api.github.com" || url.hostname === "github.com")
        return fetchOriginal(
          new URL(url.pathname + url.search, github.url),
          init,
        );
      return fetchOriginal(input, init);
    });
    const tokenFor = async (who) => {
      const verifier = "v".repeat(43);
      const challenge = createHash("sha256")
        .update(verifier)
        .digest("base64url");
      const code = github.code(who, challenge);
      const response = await fetch(
        "https://github.com/login/oauth/access_token",
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            client_id: github.config.clientId,
            client_secret: github.config.clientSecret,
            code,
            code_verifier: verifier,
          }),
        },
      );
      const body = await response.json();
      assert.equal(typeof body.access_token, "string");
      return body.access_token;
    };
    await db.insert(githubApps).values({
      ...github.config,
      workspaceId,
      callback: "https://example.test/github/callback",
    });
    for (const [m, who, githubId] of [
      [author, "author", "811"],
      [builtinOnly, "reviewer", "812"],
      [bothRdb, "third", "813"],
    ]) {
      await db.insert(githubAccounts).values({
        workspaceId,
        memberId: m.id,
        githubId,
        login: github.login(who),
        token: await tokenFor(who),
      });
    }
  }

  await db.insert(projects).values({
    id: projectId,
    workspaceId,
    name: "DataFlow",
    identifier: "DATA",
    visibility: "private",
    repository: withGithub ? repositoryName : "test/dataflow",
    repositoryId: "801",
    defaultBranch: "main",
    filesCommitSha: originalSha,
  });
  await db.insert(projectMembers).values(
    all.map((m) => ({
      projectId,
      userId: m.id,
      role: m === author ? "owner" : "member",
    })),
  );
  await db.insert(repositoryGrants).values(
    all.map((m, idx) => ({
      projectId,
      memberId: m.id,
      login: `gh-user-${idx}`,
      state: "granted",
    })),
  );
  await db.insert(channels).values({
    id: channelId,
    workspaceId,
    projectId,
    type: "project",
    creatorId: author.id,
    name: "general",
  });
  await db
    .insert(channelMembers)
    .values(all.map((m) => ({ channelId, userId: m.id })));

  // Built-in RDB tables (two distinct tables for single-upload multi-table checks).
  await db.$client.begin(async (tx) => {
    await tx`set local role ws_sql_writer`;
    await tx`create table public.customers (id bigint generated by default as identity primary key, name text not null unique)`;
    await tx`create table public.notes (id bigint generated by default as identity primary key, body text not null)`;
    await tx`insert into public.customers(name) values ('SeedCustomer')`;
  });

  runtime = new QueryRuntime(
    host.userSql,
    workspaceId,
    "qa-data-notices",
    new AbortController().signal,
  );
  runtime.activateVerifiedGeneration("qa-data-notices");
  const registry = makeRegistry(host.userSql.available, runtime, overlay);
  const transport = await listenToCommands(t, db, registry, secret);
  stopEvents = attachEvents(
    transport.server,
    db,
    registry,
    secret,
    host.listen,
  );

  // Configure Built-in RDB as PRIVATE with display_name "VaultDB" and explicit members B & D.
  await db
    .insert(builtinRdbMembers)
    .values([{ memberId: builtinOnly.id }, { memberId: bothRdb.id }]);
  await transport.invoke(author, "rdb.update", {
    rdbId: workspaceId,
    visibility: "private",
    display_name: "VaultDB",
    require_review: true,
  });

  // Connect External PostgreSQL RDB as PRIVATE with display_name "Warehouse" and explicit members C & D.
  const { rdbId: externalRdbId } = await transport.invoke(
    author,
    "rdb.connect",
    {
      name: "warehouse",
      display_name: "Warehouse",
      connection: warehouse.writer,
      visibility: "private",
      included_schemas: ["sales"],
    },
  );
  await transport.invoke(author, "rdb.addMembers", {
    rdbId: externalRdbId,
    memberIds: [externalOnly.id, bothRdb.id],
  });

  // Read physical OIDs for Built-in tables & External table.
  const builtinTables = (
    await transport.invoke(author, "table.list", {
      rdb: workspaceId,
      schema: "public",
    })
  ).tables;
  const customersOid = builtinTables.find((x) => x.name === "customers").oid;
  const notesOid = builtinTables.find((x) => x.name === "notes").oid;
  const externalTables = (
    await transport.invoke(author, "table.list", {
      rdb: externalRdbId,
      schema: "sales",
    })
  ).tables;
  const ordersOid = externalTables.find((x) => x.name === "orders").oid;

  async function createIssue(
    number,
    branch,
    {
      followers = [builtinOnly, externalOnly, bothRdb, noRdb],
      withCommit = false,
    } = {},
  ) {
    const issueId = randomUUID();
    if (withGithub && withCommit) {
      await git(repository.worktree, "checkout", "-B", branch, originalSha);
      await writeFile(
        join(repository.worktree, "mixed.md"),
        `Mixed change ${number}\n`,
      );
      await git(repository.worktree, "add", "--", "mixed.md");
      await git(repository.worktree, "commit", "-m", `Mixed commit ${number}`);
      await git(repository.worktree, "push", repository.bare, branch);
      await git(repository.worktree, "checkout", "main");
    }
    await db.insert(threads).values({
      id: issueId,
      channelId,
      authorId: author.id,
      rootId: issueId,
      body: `Data Issue ${number}`,
      isPrivate: false,
      path: [],
      publishedAt: new Date().toISOString(),
    });
    await db.insert(projectIssues).values({
      threadId: issueId,
      projectId,
      number,
      title: `Data Issue ${number}`,
      branch,
      status: "todo",
      assigneeId: assignee.id,
    });
    if (followers.length) {
      await db.insert(threadFollows).values(
        followers.map((m) => ({
          threadId: issueId,
          userId: m.id,
          following: true,
        })),
      );
    }
    return issueId;
  }

  const listNotes = (who, filter = "all") =>
    transport.invoke(who, "notification.list", { filter });
  const summary = (who) => transport.invoke(who, "unread.getSummary", {});
  const dbCount = async (userId) =>
    (
      await db
        .select({ id: notifications.id })
        .from(notifications)
        .where(userId ? eq(notifications.userId, userId) : undefined)
    ).length;

  return {
    db,
    host,
    warehouse,
    github,
    repository,
    transport,
    workspaceId,
    externalRdbId,
    projectId,
    channelId,
    customersOid,
    notesOid,
    ordersOid,
    people: { author, builtinOnly, externalOnly, bothRdb, noRdb, assignee },
    invoke: transport.invoke,
    createIssue,
    listNotes,
    summary,
    dbCount,
    openSocket: (who) =>
      openSocket(transport.origin, who.state.headers.get("cookie")),
  };
}

test("data-only PR lifecycle notifications with zero GitHub calls, retries, Private->public, priorities and UR-03 reads", async (t) => {
  const f = await setupMultiRdbEnv(t, { withGithub: false });
  const { author, builtinOnly, externalOnly, bothRdb, noRdb, assignee } =
    f.people;

  // Guard: zero external GitHub HTTP calls occur during data-only PR flows.
  const originalFetch = globalThis.fetch;
  let githubCalls = 0;
  t.mock.method(globalThis, "fetch", (input, init) => {
    const url = new URL(typeof input === "string" ? input : input.url);
    if (url.hostname === "api.github.com" || url.hostname === "github.com") {
      githubCalls++;
      throw new Error(`Unexpected GitHub call: ${url.href}`);
    }
    return originalFetch(input, init);
  });

  const issue1 = await f.createIssue(1, "data-001-lifecycle");

  // 1. Create Draft data-only PR: Issue todo -> in_progress.
  const pullId = postId();
  const [previewed] = (
    await f.invoke(author, "row.insert", {
      rdb: f.workspaceId,
      schema: "public",
      table: "customers",
      branch: issue1,
      local_changes: [],
      values: { name: "Acme DataOnly" },
    })
  ).changes;
  const initialChange = {
    id: randomUUID(),
    version: 1,
    seq: 1,
    rdbId: f.workspaceId,
    targetId: postId(),
    targetKind: "table",
    op: "insert",
    schemaName: "public",
    tableName: "customers",
    relationOid: f.customersOid,
    recordedBy: author.id,
    recordedAgent: null,
    recordedAt: new Date().toISOString(),
    after: previewed.after,
    primaryKey: { id: previewed.after.id },
    rowKey: previewed.rowKey,
  };
  const createInput = {
    id: pullId,
    channelId: f.channelId,
    parentThreadId: issue1,
    body: "Data-only PR description",
    visibility: "public",
    pull_request: {
      draft: true,
      title: "Add Acme customer",
      data_changes: [initialChange],
    },
  };
  await f.invoke(author, "thread.create", createInput);
  const afterCreate = await f.dbCount();
  // Idempotent retry creates 0 duplicates.
  await f.invoke(author, "thread.create", createInput);
  assert.equal(await f.dbCount(), afterCreate);
  assert.equal(githubCalls, 0);

  // Author gets 0 (NT-04).
  assert.deepEqual(await f.listNotes(author), []);
  // Followers (including noRdb, since PR creation itself is a PR event) get 1 thread_activity with pullRequestFor!
  for (const follower of [builtinOnly, externalOnly, bothRdb, noRdb]) {
    const list = await f.listNotes(follower);
    assert.equal(list.length, 1);
    assert.equal(list[0].type, "thread_activity");
    assert.deepEqual(list[0].event, {
      type: "thread_activity",
      pullRequestFor: "DATA-001",
    });
    assert.equal(list[0].pull?.title, "Add Acme customer");
    assert.equal(list[0].issue?.pullRequest, "draft");
  }
  // Non-following assignee gets 1 issue_status_changed (In progress).
  const assigneeCreated = await f.listNotes(assignee);
  assert.equal(assigneeCreated.length, 1);
  assert.deepEqual(assigneeCreated[0].event, {
    type: "issue_status_changed",
    issueId: "DATA-001",
    status: "In progress",
  });

  // 2. State transitions: draft -> ready -> draft -> close -> reopen -> ready, plus no-op retry.
  await f.invoke(author, "projects.pull.change", {
    pullId,
    action: "ready",
  });
  const afterReady = await f.dbCount();
  // No-op retry (already ready) creates 0 notifications.
  await f.invoke(author, "projects.pull.change", {
    pullId,
    action: "ready",
  });
  assert.equal(await f.dbCount(), afterReady);
  assert.deepEqual((await f.listNotes(builtinOnly))[0].event, {
    type: "pr_activity",
    activity: "ready_for_review",
  });
  assert.equal(
    (await f.listNotes(builtinOnly))[0].excerpt,
    "Add Acme customer",
  );
  // Followers got pr_activity only, NOT duplicate issue_status_changed (NT-03).
  assert.equal((await f.listNotes(builtinOnly)).length, 2);
  // Assignee got Need review.
  assert.deepEqual((await f.listNotes(assignee))[0].event, {
    type: "issue_status_changed",
    issueId: "DATA-001",
    status: "Need review",
  });

  // UR-03: detailNoticeKeys + thread.markRead marks observed pr_activity read, leaves later ones unread.
  const detailBeforeDraft = await f.invoke(builtinOnly, "thread.get", {
    threadId: pullId,
  });
  assert.equal(detailBeforeDraft.detailNoticeKeys.length, 1);
  await f.invoke(builtinOnly, "thread.markRead", {
    threadId: pullId,
    lastVisibleReplyId: null,
    detailNoticeKeys: detailBeforeDraft.detailNoticeKeys,
  });
  assert.equal((await f.listNotes(builtinOnly))[0].read, true);

  await f.invoke(author, "projects.pull.change", {
    pullId,
    action: "draft",
  });
  assert.deepEqual((await f.listNotes(builtinOnly))[0].event, {
    type: "pr_activity",
    activity: "converted_to_draft",
  });
  assert.equal((await f.listNotes(builtinOnly))[0].read, false);
  // Sending stale detailNoticeKeys does NOT mark the new converted_to_draft read.
  await f.invoke(builtinOnly, "thread.markRead", {
    threadId: pullId,
    lastVisibleReplyId: null,
    detailNoticeKeys: detailBeforeDraft.detailNoticeKeys,
  });
  assert.equal((await f.listNotes(builtinOnly))[0].read, false);

  // Close while draft: Issue stays in_progress -> assignee gets 0 new issue_status_changed!
  const assigneeBeforeClose = (await f.listNotes(assignee)).length;
  await f.invoke(author, "projects.pull.change", {
    pullId,
    action: "close",
  });
  assert.deepEqual((await f.listNotes(builtinOnly))[0].event, {
    type: "pr_activity",
    activity: "closed",
  });
  assert.equal((await f.listNotes(assignee)).length, assigneeBeforeClose);

  await f.invoke(author, "projects.pull.change", {
    pullId,
    action: "reopen",
  });
  assert.deepEqual((await f.listNotes(builtinOnly))[0].event, {
    type: "pr_activity",
    activity: "reopened",
  });
  await f.invoke(author, "projects.pull.change", {
    pullId,
    action: "ready",
  });

  // 3. Failed merge (review required) creates 0 notifications (NT-10, DR-15).
  const beforeFailedMerge = await f.dbCount();
  await assert.rejects(
    f.invoke(author, "pullRequest.merge", {
      pullRequestId: pullId,
      expectedDataVersion: 1,
    }),
    { code: "not_mergeable", status: 409 },
  );
  assert.equal(await f.dbCount(), beforeFailedMerge);

  // 4. Data-only PR reviews (request_changes + mention, own comment, approve + mention, approve).
  const reqChangesId = postId();
  const reviewInput = {
    id: reqChangesId,
    channelId: f.channelId,
    parentThreadId: pullId,
    visibility: "public",
    body: `Please update customer name [@BothRdb](member://${bothRdb.id})`,
    review: { verdict: "request_changes", data_version: 1 },
  };
  await f.invoke(builtinOnly, "thread.create", reviewInput);
  const afterReqChanges = await f.dbCount();
  // Idempotent retry creates 0 duplicates.
  await f.invoke(builtinOnly, "thread.create", reviewInput);
  assert.equal(await f.dbCount(), afterReqChanges);

  // Author gets 1 pr_reviewed(changes_requested) (replaced reply).
  const authorAfterReq = await f.listNotes(author);
  assert.equal(authorAfterReq.length, 1);
  assert.deepEqual(authorAfterReq[0].event, {
    type: "pr_reviewed",
    result: "changes_requested",
  });
  // Mentioned bothRdb gets 1 mention (beats thread_activity).
  assert.equal((await f.listNotes(bothRdb))[0].type, "mention");
  // Actor builtinOnly gets 0.
  assert.notEqual((await f.listNotes(builtinOnly))[0].thread.id, reqChangesId);

  // Author comments on own data-only PR -> author gets 0 (NT-04).
  await f.invoke(author, "thread.create", {
    id: postId(),
    channelId: f.channelId,
    parentThreadId: pullId,
    visibility: "public",
    body: "Clarifying my own PR",
    review: { verdict: "comment", data_version: 1 },
  });
  assert.equal((await f.listNotes(author)).length, 1);

  // Approve with @mention of PR author -> mention beats pr_reviewed (NT-03).
  await f.invoke(builtinOnly, "thread.create", {
    id: postId(),
    channelId: f.channelId,
    parentThreadId: pullId,
    visibility: "public",
    body: `LGTM [@Author](member://${author.id})`,
    review: { verdict: "approve", data_version: 1 },
  });
  const authorAfterMentionApprove = await f.listNotes(author);
  assert.equal(authorAfterMentionApprove.length, 2);
  assert.equal(authorAfterMentionApprove[0].type, "mention");

  // Approve without mention -> pr_reviewed(approved).
  await f.invoke(bothRdb, "thread.create", {
    id: postId(),
    channelId: f.channelId,
    parentThreadId: pullId,
    visibility: "public",
    body: "Approved cleanly",
    review: { verdict: "approve", data_version: 1 },
  });
  const authorAfterApprove = await f.listNotes(author);
  assert.equal(authorAfterApprove.length, 3);
  assert.deepEqual(authorAfterApprove[0].event, {
    type: "pr_reviewed",
    result: "approved",
  });

  // 5. Private reply under data-only PR -> 0 notices while private, 1 on publish (NT-06).
  const beforePrivateReply = await f.dbCount();
  const privateReply = await f.invoke(author, "thread.create", {
    channelId: f.channelId,
    parentThreadId: pullId,
    visibility: "private",
    body: `Draft note for [@BuiltinOnly](member://${builtinOnly.id})`,
  });
  assert.equal(await f.dbCount(), beforePrivateReply);
  await f.invoke(author, "thread.publish", {
    threadId: privateReply.id,
    scope: "thread_only",
    includeWorkLogs: false,
  });
  assert.equal((await f.listNotes(builtinOnly))[0].type, "mention");
  assert.equal((await f.listNotes(builtinOnly))[0].thread.id, privateReply.id);

  // 6. Merge data-only PR: followers get 1 pr_activity(merged) (no duplicate Completed),
  //    non-following assignee gets 1 issue_status_changed(Completed), author gets 0, retry gets 0.
  const bCountBeforeMerge = (await f.listNotes(builtinOnly)).length;
  const authorCountBeforeMerge = (await f.listNotes(author)).length;
  const merged = await f.invoke(author, "pullRequest.merge", {
    pullRequestId: pullId,
    expectedDataVersion: 1,
  });
  assert.equal(merged.state, "merged");
  const afterMerge = await f.dbCount();
  // Idempotent retry creates 0 duplicates.
  await f.invoke(author, "pullRequest.merge", {
    pullRequestId: pullId,
    expectedDataVersion: 1,
  });
  assert.equal(await f.dbCount(), afterMerge);
  assert.equal(githubCalls, 0);

  assert.equal((await f.listNotes(author)).length, authorCountBeforeMerge);
  const bAfterMerge = await f.listNotes(builtinOnly);
  assert.equal(
    bAfterMerge.length,
    bCountBeforeMerge + 1,
    `Unexpected notices after merge: ${JSON.stringify(
      bAfterMerge.slice(0, 4).map((n) => ({
        type: n.type,
        event: n.event,
        threadId: n.thread.id,
        createdAt: n.createdAt,
      })),
    )}`,
  );
  assert.deepEqual(bAfterMerge[0].event, {
    type: "pr_activity",
    activity: "merged",
  });
  assert.equal(bAfterMerge[0].issue?.status, "completed");
  assert.equal(bAfterMerge[0].issue?.pullRequest, "merged");

  const assigneeAfterMerge = await f.listNotes(assignee);
  assert.deepEqual(assigneeAfterMerge[0].event, {
    type: "issue_status_changed",
    issueId: "DATA-001",
    status: "Completed",
  });
});

test("multi-RDB data_updated, mixed PR data inline comments, WebSocket isolation, revocation, re-login and project eviction", async (t) => {
  const f = await setupMultiRdbEnv(t, { withGithub: true });
  const { author, builtinOnly, externalOnly, bothRdb, noRdb } = f.people;

  // Connect real WebSocket clients for all 4 observing members.
  const wsB = await f.openSocket(builtinOnly);
  const wsC = await f.openSocket(externalOnly);
  const wsD = await f.openSocket(bothRdb);
  const wsE = await f.openSocket(noRdb);
  t.after(() => {
    wsB.close();
    wsC.close();
    wsD.close();
    wsE.close();
  });

  const issue1 = await f.createIssue(1, "data-001-multi-rdb");
  const pullId = postId();
  await f.invoke(author, "thread.create", {
    id: pullId,
    channelId: f.channelId,
    parentThreadId: issue1,
    visibility: "public",
    body: "Multi-RDB data PR",
    pull_request: {
      draft: false,
      title: "Sync customers and orders",
      data_changes: [
        rowInsertChange({
          rdbId: f.workspaceId,
          recordedBy: author.id,
          schemaName: "public",
          tableName: "customers",
          relationOid: f.customersOid,
          after: { id: 100, name: "InitialSeed" },
          primaryKey: { id: 100 },
        }),
      ],
    },
  });
  await wsB.waitFor((e) => e.type === "notification.created");
  await wsC.waitFor((e) => e.type === "notification.created");
  await wsD.waitFor((e) => e.type === "notification.created");
  await wsE.waitFor((e) => e.type === "notification.created");
  for (const s of [wsB, wsC, wsD, wsE]) s.clear();

  // --- Upload 1: Built-in RDB ONLY, touching TWO tables (customers + notes) in ONE upload ---
  const bDb0 = await f.dbCount(builtinOnly.id);
  const cDb0 = await f.dbCount(externalOnly.id);
  const dDb0 = await f.dbCount(bothRdb.id);
  const eDb0 = await f.dbCount(noRdb.id);
  const aDb0 = await f.dbCount(author.id);

  const upload1Req = postId();
  await f.invoke(author, "pullRequest.addDataChanges", {
    pullRequestId: pullId,
    requestId: upload1Req,
    expectedDataVersion: 1,
    dataChanges: [
      rowInsertChange({
        rdbId: f.workspaceId,
        recordedBy: author.id,
        schemaName: "public",
        tableName: "customers",
        relationOid: f.customersOid,
        seq: 1,
        after: { id: 101, name: "SecretVaultCustomer" },
        primaryKey: { id: 101 },
      }),
      rowInsertChange({
        rdbId: f.workspaceId,
        recordedBy: author.id,
        schemaName: "public",
        tableName: "notes",
        relationOid: f.notesOid,
        seq: 2,
        after: { id: 1, body: "SecretVaultNote" },
        primaryKey: { id: 1 },
      }),
    ],
  });
  await wsB.waitFor((e) => e.type === "notification.created");
  await wsD.waitFor((e) => e.type === "notification.created");
  await wsC.settle();
  await wsE.settle();

  // B and D each get EXACTLY ONE data_updated notice despite 2 tables changed.
  assert.equal(await f.dbCount(builtinOnly.id), bDb0 + 1);
  assert.equal(await f.dbCount(bothRdb.id), dDb0 + 1);
  // A (actor), C (External only), E (no RDB) get ZERO DB rows and ZERO notification.created events!
  assert.equal(await f.dbCount(author.id), aDb0);
  assert.equal(await f.dbCount(externalOnly.id), cDb0);
  assert.equal(await f.dbCount(noRdb.id), eDb0);
  assert.equal(
    wsC.events.filter((e) => e.type === "notification.created").length,
    0,
  );
  assert.equal(
    wsE.events.filter((e) => e.type === "notification.created").length,
    0,
  );

  const bUpload1 = (await f.listNotes(builtinOnly))[0];
  const dUpload1 = (await f.listNotes(bothRdb))[0];
  assert.deepEqual(bUpload1.event, {
    type: "pr_activity",
    activity: "data_updated",
  });
  assert.equal(bUpload1.excerpt, "Sync customers and orders");
  // No RDB name, table name, or row values leak in list/summary/WS payloads!
  for (const leak of [
    "VaultDB",
    "SecretVaultCustomer",
    "SecretVaultNote",
    "dataTargets",
  ]) {
    assert.ok(!JSON.stringify(bUpload1).includes(leak));
    assert.ok(!JSON.stringify(wsC.events).includes(leak));
    assert.ok(!JSON.stringify(wsE.events).includes(leak));
    assert.ok(!JSON.stringify(await f.listNotes(externalOnly)).includes(leak));
    assert.ok(!JSON.stringify(await f.listNotes(noRdb)).includes(leak));
  }
  for (const s of [wsB, wsC, wsD, wsE]) s.clear();

  // --- Upload 2: External RDB ONLY (Warehouse / sales.orders) ---
  const bDb1 = await f.dbCount(builtinOnly.id);
  const cDb1 = await f.dbCount(externalOnly.id);
  const dDb1 = await f.dbCount(bothRdb.id);
  const eDb1 = await f.dbCount(noRdb.id);
  await f.invoke(author, "pullRequest.addDataChanges", {
    pullRequestId: pullId,
    requestId: postId(),
    expectedDataVersion: 2,
    dataChanges: [
      externalInsertChange({
        rdbId: f.externalRdbId,
        recordedBy: author.id,
        schemaName: "sales",
        tableName: "orders",
        relationOid: f.ordersOid,
        seq: 1,
        id: 40,
        label: "SecretWarehouseOrder",
      }),
    ],
  });
  await wsC.waitFor((e) => e.type === "notification.created");
  await wsD.waitFor((e) => e.type === "notification.created");
  await wsB.settle();
  await wsE.settle();

  assert.equal(await f.dbCount(externalOnly.id), cDb1 + 1);
  assert.equal(await f.dbCount(bothRdb.id), dDb1 + 1);
  assert.equal(await f.dbCount(builtinOnly.id), bDb1);
  assert.equal(await f.dbCount(noRdb.id), eDb1);
  assert.equal(
    wsB.events.filter((e) => e.type === "notification.created").length,
    0,
  );
  assert.equal(
    wsE.events.filter((e) => e.type === "notification.created").length,
    0,
  );
  const cUpload2 = (await f.listNotes(externalOnly))[0];
  const dUpload2 = (await f.listNotes(bothRdb))[0];
  assert.deepEqual(cUpload2.event, {
    type: "pr_activity",
    activity: "data_updated",
  });
  for (const leak of ["Warehouse", "SecretWarehouseOrder", "sales", "orders"]) {
    assert.ok(!JSON.stringify(wsB.events).includes(leak));
    assert.ok(!JSON.stringify(wsE.events).includes(leak));
  }
  for (const s of [wsB, wsC, wsD, wsE]) s.clear();

  // --- Upload 3: BOTH Built-in RDB AND External RDB in ONE single upload ---
  const bDb2 = await f.dbCount(builtinOnly.id);
  const cDb2 = await f.dbCount(externalOnly.id);
  const dDb2 = await f.dbCount(bothRdb.id);
  const eDb2 = await f.dbCount(noRdb.id);
  const upload3Input = {
    pullRequestId: pullId,
    requestId: postId(),
    expectedDataVersion: 3,
    dataChanges: [
      rowInsertChange({
        rdbId: f.workspaceId,
        recordedBy: author.id,
        schemaName: "public",
        tableName: "customers",
        relationOid: f.customersOid,
        seq: 1,
        after: { id: 102, name: "CombinedVault" },
        primaryKey: { id: 102 },
      }),
      externalInsertChange({
        rdbId: f.externalRdbId,
        recordedBy: author.id,
        schemaName: "sales",
        tableName: "orders",
        relationOid: f.ordersOid,
        seq: 2,
        id: 41,
        label: "CombinedWarehouse",
      }),
    ],
  };
  await f.invoke(author, "pullRequest.addDataChanges", upload3Input);
  await wsB.waitFor((e) => e.type === "notification.created");
  await wsC.waitFor((e) => e.type === "notification.created");
  await wsD.waitFor((e) => e.type === "notification.created");
  await wsE.settle();

  // Every eligible member (including D who sees BOTH RDBs!) gets EXACTLY 1 notice!
  assert.equal(await f.dbCount(builtinOnly.id), bDb2 + 1);
  assert.equal(await f.dbCount(externalOnly.id), cDb2 + 1);
  assert.equal(await f.dbCount(bothRdb.id), dDb2 + 1);
  assert.equal(await f.dbCount(noRdb.id), eDb2);
  assert.equal(
    wsE.events.filter((e) => e.type === "notification.created").length,
    0,
  );
  // Idempotent retry creates 0 additional rows.
  const totalAfterUpload3 = await f.dbCount();
  await f.invoke(author, "pullRequest.addDataChanges", upload3Input);
  assert.equal(await f.dbCount(), totalAfterUpload3);

  const bUpload3 = (await f.listNotes(builtinOnly))[0];
  const dUpload3 = (await f.listNotes(bothRdb))[0];

  // Unread summary counts reflect ONLY visible RDB notices:
  // B: PR opened (1) + upload1 (1) + upload3 (1) = 3
  // C: PR opened (1) + upload2 (1) + upload3 (1) = 3
  // D: PR opened (1) + upload1 (1) + upload2 (1) + upload3 (1) = 4
  // E: PR opened (1) = 1
  assert.equal((await f.summary(builtinOnly)).notifications, 3);
  assert.equal((await f.summary(externalOnly)).notifications, 3);
  assert.equal((await f.summary(bothRdb)).notifications, 4);
  assert.equal((await f.summary(noRdb)).notifications, 1);

  // --- Revocation + Re-login ---
  // 1) Revoke B from Built-in RDB: both Upload 1 and Upload 3 disappear immediately & after re-login!
  wsB.clear();
  await f.invoke(author, "rdb.removeMember", {
    rdbId: f.workspaceId,
    memberId: builtinOnly.id,
  });
  await wsB.waitFor(
    (e) => e.type === "rdb.accessRevoked" && e.payload.rdbId === f.workspaceId,
  );
  assert.equal((await f.listNotes(builtinOnly)).length, 1); // Only PR creation remains!
  assert.equal((await f.summary(builtinOnly)).notifications, 1);
  await assert.rejects(
    f.invoke(builtinOnly, "notification.get", { id: bUpload1.id }),
    { code: "not_found", status: 404 },
  );
  await assert.rejects(
    f.invoke(builtinOnly, "notification.get", { id: bUpload3.id }),
    { code: "not_found", status: 404 },
  );
  // Re-login B via normal auth.signIn HTTP endpoint: still hidden!
  const bRelogin = await builtinOnly.signInAgain(f.transport.origin);
  assert.equal((await f.listNotes(bRelogin)).length, 1);
  assert.equal((await f.summary(bRelogin)).notifications, 1);
  await assert.rejects(
    f.invoke(bRelogin, "notification.get", { id: bUpload1.id }),
    { code: "not_found", status: 404 },
  );

  // 2) Revoke D from Built-in RDB ONLY: Upload 1 vanishes, Upload 2 & Upload 3 (External still readable) stay!
  await f.invoke(author, "rdb.removeMember", {
    rdbId: f.workspaceId,
    memberId: bothRdb.id,
  });
  assert.equal((await f.summary(bothRdb)).notifications, 3);
  await assert.rejects(
    f.invoke(bothRdb, "notification.get", { id: dUpload1.id }),
    { code: "not_found", status: 404 },
  );
  assert.equal(
    (await f.invoke(bothRdb, "notification.get", { id: dUpload2.id })).id,
    dUpload2.id,
  );
  assert.equal(
    (await f.invoke(bothRdb, "notification.get", { id: dUpload3.id })).id,
    dUpload3.id,
  );

  // 3) Now revoke D from External RDB too: Upload 2 & Upload 3 vanish too (including after re-login)!
  await f.invoke(author, "rdb.removeMember", {
    rdbId: f.externalRdbId,
    memberId: bothRdb.id,
  });
  assert.equal((await f.summary(bothRdb)).notifications, 1);
  await assert.rejects(
    f.invoke(bothRdb, "notification.get", { id: dUpload2.id }),
    { code: "not_found", status: 404 },
  );
  await assert.rejects(
    f.invoke(bothRdb, "notification.get", { id: dUpload3.id }),
    { code: "not_found", status: 404 },
  );
  const dRelogin = await bothRdb.signInAgain(f.transport.origin);
  assert.equal((await f.listNotes(dRelogin)).length, 1);
  assert.equal((await f.summary(dRelogin)).notifications, 1);

  // --- Mixed PR data inline comments + replies (Private->public) + NT-03/NT-05 + Revocation ---
  // Re-add B and D to Built-in RDB so B & D can read Built-in RDB while C & E cannot.
  // Previously revoked data_updated notices must NOT resurrect after re-grant (05 NT-08).
  await f.invoke(author, "rdb.addMembers", {
    rdbId: f.workspaceId,
    memberIds: [builtinOnly.id, bothRdb.id],
  });
  assert.equal((await f.listNotes(builtinOnly)).length, 1);
  assert.equal((await f.summary(builtinOnly)).notifications, 1);
  await assert.rejects(
    f.invoke(builtinOnly, "notification.get", { id: bUpload1.id }),
    { code: "not_found", status: 404 },
  );
  await assert.rejects(
    f.invoke(builtinOnly, "notification.get", { id: bUpload3.id }),
    { code: "not_found", status: 404 },
  );
  assert.equal((await f.listNotes(bothRdb)).length, 1);
  assert.equal((await f.summary(bothRdb)).notifications, 1);
  await assert.rejects(
    f.invoke(bothRdb, "notification.get", { id: dUpload1.id }),
    { code: "not_found", status: 404 },
  );
  await assert.rejects(
    f.invoke(bothRdb, "notification.get", { id: dUpload3.id }),
    { code: "not_found", status: 404 },
  );
  // Mark existing notices read for clean unread-thread / count assertions on mixed PR.
  for (const who of [author, builtinOnly, externalOnly, bothRdb, noRdb])
    await f.invoke(who, "notification.markAllRead", {});

  const issue2 = await f.createIssue(2, "data-002-mixed-comments", {
    withCommit: true,
  });
  const mixedHead = await f.repository.ref("data-002-mixed-comments");
  const mixedPullId = postId();
  const mixedChange = rowInsertChange({
    rdbId: f.workspaceId,
    recordedBy: author.id,
    schemaName: "public",
    tableName: "customers",
    relationOid: f.customersOid,
    after: { id: 200, name: "MixedSecretCustomer" },
    primaryKey: { id: 200 },
  });
  await f.invoke(author, "projects.pull.createMixed", {
    id: mixedPullId,
    issueId: issue2,
    requestId: postId(),
    headSha: mixedHead,
    body: "Mixed PR for inline data comment checks",
    draft: false,
    sendToChannel: false,
    dataChanges: [mixedChange],
  });
  for (const who of [author, builtinOnly, externalOnly, bothRdb, noRdb])
    await f.invoke(who, "notification.markAllRead", {});
  for (const s of [wsB, wsC, wsD, wsE]) s.clear();

  // B submits a review with TWO data inline comments mentioning C (no RDB!), D (has RDB!), E (no RDB!).
  const mixedReviewId = postId();
  const cDbBeforeInline = await f.dbCount(externalOnly.id);
  const eDbBeforeInline = await f.dbCount(noRdb.id);
  const aDbBeforeInline = await f.dbCount(author.id);
  await f.invoke(builtinOnly, "projects.review.submit", {
    pullId: mixedPullId,
    id: mixedReviewId,
    headSha: mixedHead,
    expectedDataVersion: 1,
    verdict: "request_changes",
    body: "Public review summary",
    comments: [],
    dataComments: [
      {
        body: `InlineSecretRow1 [@ExternalOnly](member://${externalOnly.id}) [@BothRdb](member://${bothRdb.id})`,
        data_anchor: { changeId: mixedChange.id },
      },
      {
        body: `InlineSecretCell2 [@NoRdb](member://${noRdb.id})`,
        data_anchor: { changeId: mixedChange.id, column: "name" },
      },
    ],
  });
  await wsD.waitFor((e) => e.type === "notification.created");
  await wsC.settle();
  await wsE.settle();

  // Author A gets EXACTLY 1 pr_reviewed (NOT 3 with 2 duplicate thread_activity from inline comments!).
  assert.equal(await f.dbCount(author.id), aDbBeforeInline + 1);
  assert.deepEqual((await f.listNotes(author, "unread"))[0].event, {
    type: "pr_reviewed",
    result: "changes_requested",
  });
  // D (has RDB, mentioned in inline comment) gets 1 mention (upgraded from thread_activity).
  const dInlineUnread = await f.listNotes(bothRdb, "unread");
  assert.equal(dInlineUnread.length, 1);
  assert.equal(dInlineUnread[0].type, "mention");
  assert.ok(dInlineUnread[0].excerpt.includes("InlineSecretRow1"));

  // C and E (NO Built-in RDB access): get ONLY 1 thread_activity for the public review itself,
  // ZERO mention/notification rows for the data inline comments, and ZERO leaked text!
  assert.equal(await f.dbCount(externalOnly.id), cDbBeforeInline + 1);
  assert.equal(await f.dbCount(noRdb.id), eDbBeforeInline + 1);
  const cInlineUnread = await f.listNotes(externalOnly, "unread");
  const eInlineUnread = await f.listNotes(noRdb, "unread");
  assert.equal(cInlineUnread.length, 1);
  assert.equal(cInlineUnread[0].type, "thread_activity");
  assert.equal(cInlineUnread[0].thread.id, mixedReviewId);
  assert.equal(eInlineUnread.length, 1);
  assert.equal(eInlineUnread[0].type, "thread_activity");
  assert.equal(eInlineUnread[0].thread.id, mixedReviewId);
  for (const leak of ["InlineSecretRow1", "InlineSecretCell2"]) {
    assert.ok(!JSON.stringify(cInlineUnread).includes(leak));
    assert.ok(!JSON.stringify(eInlineUnread).includes(leak));
    assert.ok(!JSON.stringify(wsC.events).includes(leak));
    assert.ok(!JSON.stringify(wsE.events).includes(leak));
  }

  // Mark all read, then Author posts a PRIVATE reply to the data inline comment -> publish!
  for (const who of [author, builtinOnly, externalOnly, bothRdb, noRdb])
    await f.invoke(who, "notification.markAllRead", {});
  for (const s of [wsB, wsC, wsD, wsE]) s.clear();

  const dataInlineCommentId = dInlineUnread[0].thread.id;
  const totalBeforePrivInline = await f.dbCount();
  const privInlineReply = await f.invoke(author, "thread.create", {
    channelId: f.channelId,
    parentThreadId: dataInlineCommentId,
    visibility: "private",
    body: `PrivateDataReplySecret [@BuiltinOnly](member://${builtinOnly.id}) [@ExternalOnly](member://${externalOnly.id}) [@NoRdb](member://${noRdb.id})`,
  });
  // Zero notifications while private (NT-06).
  assert.equal(await f.dbCount(), totalBeforePrivInline);

  const cDbBeforePubReply = await f.dbCount(externalOnly.id);
  const eDbBeforePubReply = await f.dbCount(noRdb.id);
  await f.invoke(author, "thread.publish", {
    threadId: privInlineReply.id,
    scope: "thread_only",
    includeWorkLogs: false,
  });
  await wsB.waitFor((e) => e.type === "notification.created");
  await wsC.settle();
  await wsE.settle();

  // B (has Built-in RDB) gets 1 mention on the published data inline reply.
  const bReplyUnread = await f.listNotes(builtinOnly, "unread");
  assert.equal(bReplyUnread.length, 1);
  assert.equal(bReplyUnread[0].type, "mention");
  assert.equal(bReplyUnread[0].thread.id, privInlineReply.id);
  assert.equal((await f.summary(builtinOnly)).threads, 1);

  // C & E (NO Built-in RDB): ZERO notifications, ZERO DB rows, ZERO WS events, ZERO unread Threads!
  assert.equal(await f.dbCount(externalOnly.id), cDbBeforePubReply);
  assert.equal(await f.dbCount(noRdb.id), eDbBeforePubReply);
  assert.equal((await f.listNotes(externalOnly, "unread")).length, 0);
  assert.equal((await f.listNotes(noRdb, "unread")).length, 0);
  assert.equal((await f.summary(externalOnly)).notifications, 0);
  assert.equal((await f.summary(externalOnly)).threads, 0);
  assert.equal((await f.summary(noRdb)).notifications, 0);
  assert.equal((await f.summary(noRdb)).threads, 0);
  assert.equal(
    wsC.events.filter(
      (e) => e.type === "notification.created" || e.type === "thread.published",
    ).length,
    0,
  );
  assert.equal(
    wsE.events.filter(
      (e) => e.type === "notification.created" || e.type === "thread.published",
    ).length,
    0,
  );

  // Revoke B from Built-in RDB -> B's data inline reply mention vanishes from list, summary, Threads & get!
  const bReplyNoticeId = bReplyUnread[0].id;
  await f.invoke(author, "rdb.removeMember", {
    rdbId: f.workspaceId,
    memberId: builtinOnly.id,
  });
  assert.equal((await f.listNotes(builtinOnly, "unread")).length, 0);
  assert.equal((await f.summary(builtinOnly)).notifications, 0);
  assert.equal((await f.summary(builtinOnly)).threads, 0);
  assert.equal(
    (await f.invoke(builtinOnly, "thread.listFollowed", { filter: "unread" }))
      .length,
    0,
  );
  await assert.rejects(
    f.invoke(builtinOnly, "notification.get", { id: bReplyNoticeId }),
    { code: "not_found", status: 404 },
  );

  // --- Project Eviction & Re-invite (03 PJ-13, 05 NT-08, 05 FW-07) ---
  // Evict E from the private project via real projects.changeMember(role: null).
  const ePriorNoticeId = (await f.listNotes(noRdb))[0].id;
  const eDbBeforeEvict = await f.dbCount(noRdb.id);
  const eFollowsBeforeEvict = (
    await f.db
      .select()
      .from(threadFollows)
      .where(eq(threadFollows.userId, noRdb.id))
  ).length;
  assert.ok(eDbBeforeEvict > 0);
  assert.ok(eFollowsBeforeEvict > 0);
  wsE.clear();
  await f.invoke(author, "projects.changeMember", {
    projectId: f.projectId,
    userId: noRdb.id,
    role: null,
  });
  await wsE.waitFor((e) => e.type === "projects.membershipChanged");

  // Evicted member immediately sees 0 notifications, 0 unread, 404 on notification.get,
  // and DB notification rows for the private project are deleted (NT-08), while follows stay (FW-07).
  assert.deepEqual(await f.listNotes(noRdb), []);
  assert.equal((await f.summary(noRdb)).notifications, 0);
  await assert.rejects(
    f.invoke(noRdb, "notification.get", { id: ePriorNoticeId }),
    { code: "not_found", status: 404 },
  );
  assert.equal(await f.dbCount(noRdb.id), 0);
  assert.equal(
    (
      await f.db
        .select()
        .from(threadFollows)
        .where(eq(threadFollows.userId, noRdb.id))
    ).length,
    eFollowsBeforeEvict,
  );
  // Subsequent PR/Issue activity creates ZERO new DB rows for evicted member.
  await f.invoke(author, "projects.issue.update", {
    threadId: issue2,
    status: "in_progress",
  });
  assert.equal(await f.dbCount(noRdb.id), 0);
  // Re-login after eviction still sees 0 notifications.
  const eRelogin = await noRdb.signInAgain(f.transport.origin);
  assert.deepEqual(await f.listNotes(eRelogin), []);
  assert.equal((await f.summary(eRelogin)).notifications, 0);
  // Restore E's read access by switching the project to public (and also evict+re-invite linked D):
  // old notifications do NOT resurrect, but preserved follows receive NEW events!
  wsE.clear();
  await f.invoke(author, "projects.update", {
    projectId: f.projectId,
    visibility: "public",
  });
  await wsE.waitFor((e) => e.type === "projects.visibilityChanged");
  assert.deepEqual(await f.listNotes(noRdb), []);
  assert.equal((await f.summary(noRdb)).notifications, 0);
  await assert.rejects(
    f.invoke(noRdb, "notification.get", { id: ePriorNoticeId }),
    { code: "not_found", status: 404 },
  );
  wsE.clear();
  await f.invoke(author, "projects.issue.update", {
    threadId: issue2,
    status: "need_review",
  });
  await wsE.waitFor((e) => e.type === "notification.created");
  const eNewNotes = await f.listNotes(noRdb, "unread");
  assert.equal(eNewNotes.length, 1);
  assert.equal(eNewNotes[0].type, "issue_status_changed");
  assert.equal((await f.summary(noRdb)).notifications, 1);
});
