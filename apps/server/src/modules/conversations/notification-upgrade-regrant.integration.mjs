import assert from "node:assert/strict";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { cp, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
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
import { externalRdbs } from "@work-system/db/schema/external-rdb";
import {
  githubAccounts,
  githubApps,
  projectIssues,
  projectMembers,
  projects,
  repositoryGrants,
} from "@work-system/db/schema/projects";
import { openWriteOverlay } from "@work-system/db/write-overlay";
import { and, eq } from "drizzle-orm";
import { startGithub } from "../../../../../tests/e2e/project-flow/github.ts";
import {
  createRepository,
  repositoryName,
} from "../../../../../tests/e2e/project-flow/repository.ts";
import { postId } from "../../../../local/src/post-id.ts";
import { listenToCommands } from "../../../test/command-http.fixture.mjs";
import { signup } from "../../../test/directory-session.fixture.mjs";
import { openExternalRdbFixture } from "../../../test/external-rdb.fixture.mjs";
import { makeRegistry } from "../../commands.js";
import { attachEvents } from "../../realtime.ts";
import { QueryRuntime } from "../structured-data/query.ts";

const repoMigrationsDir = fileURLToPath(
  new URL("../../../../../packages/db/migrations", import.meta.url),
);
const cleanupMigrationFile = "20261206T1800_cleanup_revoked_notifications.sql";

function rowInsertChange({
  rdbId,
  recordedBy,
  schemaName,
  tableName,
  relationOid,
  seq = 1,
  after,
  primaryKey,
  rowKey,
}) {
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
    after,
    ...(primaryKey ? { primaryKey } : {}),
    ...(rowKey ? { rowKey } : {}),
  };
}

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
  return rowInsertChange({
    rdbId,
    recordedBy,
    schemaName,
    tableName,
    relationOid,
    seq,
    after: { id: idCell, label: labelCell },
    primaryKey: { id: idCell },
    rowKey: {
      kind: "primary",
      columns: [{ name: "id", type: "int4" }],
      newValues: [idCell],
    },
  });
}

async function startServerForDb(host, workspaceId, secret, overlay) {
  const generation = `upgrade-${randomUUID().slice(0, 8)}`;
  const runtime = new QueryRuntime(
    host.userSql,
    workspaceId,
    generation,
    new AbortController().signal,
  );
  runtime.activateVerifiedGeneration(generation);
  const registry = makeRegistry(host.userSql.available, runtime, overlay);
  const transport = await listenToCommands(
    { after() {} },
    host.db,
    registry,
    secret,
  );
  const stopEvents = attachEvents(
    transport.server,
    host.db,
    registry,
    secret,
    host.listen,
  );
  return {
    invoke: transport.invoke,
    list: (who) =>
      transport.invoke(who, "notification.list", { offset: 0, limit: 50 }),
    summary: (who) => transport.invoke(who, "unread.getSummary", {}),
    async stop() {
      stopEvents();
      await new Promise((resolve) => transport.server.close(() => resolve()));
      await runtime.drainForMaintenance();
    },
  };
}

test("Upgrade boundary cleans pre-upgrade private project and built-in RDB revoked notifications, preserves FW-07, PJ-16 archive/unarchive, and normal recipients", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "ws upgrade project "));
  const dataDir = join(dir, "data");
  const preCleanupDir = join(dir, "pre-cleanup-migrations");
  let host;
  let overlay;
  let github;
  let activeServer;

  t.after(async () => {
    try {
      await activeServer?.stop();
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
  });

  await cp(repoMigrationsDir, preCleanupDir, { recursive: true });
  await rm(join(preCleanupDir, cleanupMigrationFile));

  host = await openDatabase(dataDir, undefined, {
    migrationsDir: preCleanupDir,
  });
  overlay = await openWriteOverlay();
  const { db } = host;
  const workspaceId = randomUUID();
  const wsChannelId = randomUUID();
  const secret = randomBytes(32).toString("hex");
  await db.insert(workspaces).values({ id: workspaceId, name: "UpgradeProj" });

  const owner = await signup(host, "Owner", workspaceId, secret);
  const alice = await signup(host, "Alice", workspaceId, secret);
  const bob = await signup(host, "Bob", workspaceId, secret);
  await db
    .update(members)
    .set({ role: "owner" })
    .where(eq(members.id, owner.id));
  for (const m of [alice, bob])
    await db
      .update(members)
      .set({ role: "member" })
      .where(eq(members.id, m.id));
  await db.insert(models).values({
    workspaceId,
    creatorId: owner.id,
    modelId: "fixture",
    alias: "Local",
    baseUrl: "http://localhost",
    secret: "",
    keyLast4: "",
  });

  const repository = await createRepository(dir);
  github = await startGithub(repository);
  const mainSha = await repository.ref("main");
  const origFetch = globalThis.fetch;
  t.mock.method(globalThis, "fetch", (input, init) => {
    const url = new URL(typeof input === "string" ? input : input.url);
    if (url.hostname === "api.github.com" || url.hostname === "github.com")
      return origFetch(new URL(url.pathname + url.search, github.url), init);
    return origFetch(input, init);
  });
  const tokenFor = async (who) => {
    const verifier = "v".repeat(43);
    const challenge = createHash("sha256").update(verifier).digest("base64url");
    const r = await fetch("https://github.com/login/oauth/access_token", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        client_id: github.config.clientId,
        client_secret: github.config.clientSecret,
        code: github.code(who, challenge),
        code_verifier: verifier,
      }),
    });
    return (await r.json()).access_token;
  };
  await db.insert(githubApps).values({
    ...github.config,
    workspaceId,
    callback: "https://example.test/github/callback",
  });
  for (const [m, who, gid] of [
    [owner, "author", "711"],
    [alice, "reviewer", "712"],
    [bob, "third", "713"],
  ]) {
    await db.insert(githubAccounts).values({
      workspaceId,
      memberId: m.id,
      githubId: gid,
      login: github.login(who),
      token: await tokenFor(who),
    });
  }
  await db.insert(channels).values({
    id: wsChannelId,
    workspaceId,
    projectId: null,
    type: "workspace",
    creatorId: owner.id,
    name: "general",
    isDefault: true,
  });
  await db.insert(channelMembers).values(
    [owner, alice, bob].map((m) => ({
      channelId: wsChannelId,
      userId: m.id,
    })),
  );

  // Phase 1 (pre-upgrade DB): generate real notifications, then leave stale
  // notification rows after revocation as old 0.1.1569 did.
  activeServer = await startServerForDb(host, workspaceId, secret, overlay);

  const privProjectId = randomUUID();
  const privChannelId = randomUUID();
  await db.insert(projects).values({
    id: privProjectId,
    workspaceId,
    name: "SecretProj",
    identifier: "SEC",
    visibility: "private",
    repository: repositoryName,
    repositoryId: "9201",
    defaultBranch: "main",
    filesCommitSha: mainSha,
  });
  await db.insert(projectMembers).values([
    { projectId: privProjectId, userId: owner.id, role: "owner" },
    { projectId: privProjectId, userId: alice.id, role: "member" },
    { projectId: privProjectId, userId: bob.id, role: "member" },
  ]);
  await db.insert(repositoryGrants).values([
    {
      projectId: privProjectId,
      memberId: owner.id,
      login: github.login("author"),
      state: "granted",
    },
    {
      projectId: privProjectId,
      memberId: alice.id,
      login: github.login("reviewer"),
      state: "granted",
    },
    {
      projectId: privProjectId,
      memberId: bob.id,
      login: github.login("third"),
      state: "granted",
    },
  ]);
  await db.insert(channels).values({
    id: privChannelId,
    workspaceId,
    projectId: privProjectId,
    type: "project",
    creatorId: owner.id,
    name: "general",
    isDefault: true,
  });
  await db.insert(channelMembers).values([
    { channelId: privChannelId, userId: owner.id },
    { channelId: privChannelId, userId: alice.id },
    { channelId: privChannelId, userId: bob.id },
  ]);

  const pubProjectId = randomUUID();
  const pubChannelId = randomUUID();
  await db.insert(projects).values({
    id: pubProjectId,
    workspaceId,
    name: "PubArchived",
    identifier: "PUB",
    visibility: "public",
    repository: repositoryName,
    repositoryId: "9202",
    defaultBranch: "main",
    filesCommitSha: mainSha,
  });
  await db
    .insert(projectMembers)
    .values([{ projectId: pubProjectId, userId: owner.id, role: "owner" }]);
  await db.insert(repositoryGrants).values([
    {
      projectId: pubProjectId,
      memberId: owner.id,
      login: github.login("author"),
      state: "granted",
    },
  ]);
  await db.insert(channels).values({
    id: pubChannelId,
    workspaceId,
    projectId: pubProjectId,
    type: "project",
    creatorId: owner.id,
    name: "general",
    isDefault: true,
  });
  await db
    .insert(channelMembers)
    .values([{ channelId: pubChannelId, userId: owner.id }]);

  const rootPost = await activeServer.invoke(owner, "thread.create", {
    channelId: privChannelId,
    visibility: "public",
    body: `Secret root [@Alice](member://${alice.id}) [@Bob](member://${bob.id})`,
  });
  const replyPost = await activeServer.invoke(owner, "thread.create", {
    channelId: privChannelId,
    parentThreadId: rootPost.id,
    visibility: "public",
    body: "Secret reply before pre-upgrade eviction",
  });

  await activeServer.invoke(owner, "rdb.addMembers", {
    rdbId: workspaceId,
    memberIds: [alice.id, bob.id],
  });
  await activeServer.invoke(owner, "rdb.update", {
    rdbId: workspaceId,
    visibility: "private",
  });
  const rdbPost = await activeServer.invoke(owner, "thread.create", {
    data_channel: { rdb: workspaceId },
    visibility: "public",
    body: `Built-in RDB mention [@Alice](member://${alice.id}) [@Bob](member://${bob.id})`,
  });

  const pubPost = await activeServer.invoke(owner, "thread.create", {
    channelId: pubChannelId,
    visibility: "public",
    body: `Public archived control [@Alice](member://${alice.id})`,
  });
  await activeServer.invoke(owner, "projects.archive", {
    projectId: pubProjectId,
    archived: true,
  });

  const aliceBefore = await db
    .select({ id: notifications.id, threadId: notifications.threadId })
    .from(notifications)
    .where(eq(notifications.userId, alice.id));
  assert.equal(aliceBefore.length, 4);
  const oldRevokedIds = new Set(
    aliceBefore.filter((r) => r.threadId !== pubPost.id).map((r) => r.id),
  );
  const pubNoticeId = aliceBefore.find((r) => r.threadId === pubPost.id)?.id;
  assert.ok(pubNoticeId);

  // Simulate old-server revocation state: memberships removed while legacy
  // notification rows stay in conversation_notifications.
  await db
    .delete(projectMembers)
    .where(
      and(
        eq(projectMembers.projectId, privProjectId),
        eq(projectMembers.userId, alice.id),
      ),
    );
  await db
    .delete(channelMembers)
    .where(
      and(
        eq(channelMembers.channelId, privChannelId),
        eq(channelMembers.userId, alice.id),
      ),
    );
  await db
    .delete(builtinRdbMembers)
    .where(eq(builtinRdbMembers.memberId, alice.id));

  await activeServer.stop();
  activeServer = undefined;
  await host.close();
  host = undefined;

  // Phase 2: Re-open the SAME DB with current migrations (runs upgrade cleanup).
  host = await openDatabase(dataDir, undefined, {
    migrationsDir: repoMigrationsDir,
  });
  activeServer = await startServerForDb(host, workspaceId, secret, overlay);

  // Before re-invite: stale revoked DB rows are already deleted; pub archive control stays.
  const aliceDbAfterUpgrade = await host.db
    .select({ id: notifications.id })
    .from(notifications)
    .where(eq(notifications.userId, alice.id));
  assert.deepEqual(
    aliceDbAfterUpgrade.map((r) => r.id),
    [pubNoticeId],
  );
  // FW-07: Alice's follows remain intact.
  const followsAfterUpgrade = await host.db
    .select({ threadId: threadFollows.threadId })
    .from(threadFollows)
    .where(eq(threadFollows.userId, alice.id));
  assert.equal(
    followsAfterUpgrade.some((f) => f.threadId === rootPost.id),
    true,
  );
  assert.equal(
    followsAfterUpgrade.some((f) => f.threadId === rdbPost.id),
    true,
  );

  // Re-invite Alice via real product commands and unarchive public project.
  await activeServer.invoke(owner, "projects.addMembers", {
    projectId: privProjectId,
    memberIds: [alice.id],
  });
  await activeServer.invoke(owner, "rdb.addMembers", {
    rdbId: workspaceId,
    memberIds: [alice.id],
  });
  await activeServer.invoke(owner, "projects.archive", {
    projectId: pubProjectId,
    archived: false,
  });

  const aliceListAfterRegrant = await activeServer.list(alice);
  assert.deepEqual(
    aliceListAfterRegrant.map((n) => n.id),
    [pubNoticeId],
  );
  assert.equal((await activeServer.summary(alice)).notifications, 1);
  for (const oldId of oldRevokedIds) {
    await assert.rejects(
      activeServer.invoke(alice, "notification.get", { id: oldId }),
      { status: 404 },
    );
  }

  // New reply after re-invite arrives via preserved FW-07 follow!
  const freshReply = await activeServer.invoke(owner, "thread.create", {
    channelId: privChannelId,
    parentThreadId: rootPost.id,
    visibility: "public",
    body: "Fresh reply after upgrade re-invite",
  });
  const aliceListAfterFresh = await activeServer.list(alice);
  assert.equal(
    aliceListAfterFresh.some((n) => n.thread.id === freshReply.id),
    true,
  );
  assert.equal(
    aliceListAfterFresh.some((n) => oldRevokedIds.has(n.id)),
    false,
  );
  assert.equal((await activeServer.summary(alice)).notifications, 2);

  // Existing new-version revocation path + idempotent retry still works cleanly.
  await activeServer.invoke(owner, "projects.changeMember", {
    projectId: privProjectId,
    userId: alice.id,
    role: null,
  });
  await activeServer.invoke(owner, "projects.changeMember", {
    projectId: privProjectId,
    userId: alice.id,
    role: null,
  });
  const aliceDbAfterSecondRevoke = await host.db
    .select({ id: notifications.id })
    .from(notifications)
    .where(eq(notifications.userId, alice.id));
  assert.deepEqual(
    aliceDbAfterSecondRevoke.map((r) => r.id),
    [pubNoticeId],
  );

  // Normal recipient Bob retained every notification.
  const bobList = await activeServer.list(bob);
  assert.equal(
    bobList.some((n) => n.thread.id === rootPost.id),
    true,
  );
  assert.equal(
    bobList.some((n) => n.thread.id === replyPost.id),
    true,
  );
  assert.equal(
    bobList.some((n) => n.thread.id === rdbPost.id),
    true,
  );
  assert.equal(
    bobList.some((n) => n.thread.id === freshReply.id),
    true,
  );
});

test("Upgrade boundary prunes pre-upgrade multi-RDB dataTargets, deletes excluded schema notices, and preserves DX-08 disconnected external RDB", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "ws upgrade multirdb "));
  const dataDir = join(dir, "data");
  const preCleanupDir = join(dir, "pre-cleanup-migrations");
  const origDataDir = process.env.WORK_SYSTEM_DATA_DIR;
  process.env.WORK_SYSTEM_DATA_DIR = dataDir;

  let host;
  let overlay;
  let warehouse;
  let github;
  let activeServer;

  t.after(async () => {
    if (origDataDir === undefined) delete process.env.WORK_SYSTEM_DATA_DIR;
    else process.env.WORK_SYSTEM_DATA_DIR = origDataDir;
    try {
      await activeServer?.stop();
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

  await cp(repoMigrationsDir, preCleanupDir, { recursive: true });
  await rm(join(preCleanupDir, cleanupMigrationFile));

  warehouse = await openExternalRdbFixture();
  host = await openDatabase(dataDir, undefined, {
    migrationsDir: preCleanupDir,
  });
  overlay = await openWriteOverlay();
  const { db } = host;
  const workspaceId = randomUUID();
  const wsChannelId = randomUUID();
  const secret = randomBytes(32).toString("hex");
  await db.insert(workspaces).values({ id: workspaceId, name: "UpgradeMulti" });

  const owner = await signup(host, "Owner", workspaceId, secret);
  const alice = await signup(host, "Alice", workspaceId, secret);
  const bob = await signup(host, "Bob", workspaceId, secret);
  await db
    .update(members)
    .set({ role: "owner" })
    .where(eq(members.id, owner.id));
  for (const m of [alice, bob])
    await db
      .update(members)
      .set({ role: "member" })
      .where(eq(members.id, m.id));
  await db.insert(models).values({
    workspaceId,
    creatorId: owner.id,
    modelId: "fixture",
    alias: "Local",
    baseUrl: "http://localhost",
    secret: "",
    keyLast4: "",
  });

  const repository = await createRepository(dir);
  github = await startGithub(repository);
  const mainSha = await repository.ref("main");
  const origFetch = globalThis.fetch;
  t.mock.method(globalThis, "fetch", (input, init) => {
    const url = new URL(typeof input === "string" ? input : input.url);
    if (url.hostname === "api.github.com" || url.hostname === "github.com")
      return origFetch(new URL(url.pathname + url.search, github.url), init);
    return origFetch(input, init);
  });
  const tokenFor = async (who) => {
    const verifier = "v".repeat(43);
    const challenge = createHash("sha256").update(verifier).digest("base64url");
    const r = await fetch("https://github.com/login/oauth/access_token", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        client_id: github.config.clientId,
        client_secret: github.config.clientSecret,
        code: github.code(who, challenge),
        code_verifier: verifier,
      }),
    });
    return (await r.json()).access_token;
  };
  await db.insert(githubApps).values({
    ...github.config,
    workspaceId,
    callback: "https://example.test/github/callback",
  });
  for (const [m, who, gid] of [
    [owner, "author", "711"],
    [alice, "reviewer", "712"],
    [bob, "third", "713"],
  ]) {
    await db.insert(githubAccounts).values({
      workspaceId,
      memberId: m.id,
      githubId: gid,
      login: github.login(who),
      token: await tokenFor(who),
    });
  }
  await db.insert(channels).values({
    id: wsChannelId,
    workspaceId,
    projectId: null,
    type: "workspace",
    creatorId: owner.id,
    name: "general",
    isDefault: true,
  });
  await db.insert(channelMembers).values(
    [owner, alice, bob].map((m) => ({
      channelId: wsChannelId,
      userId: m.id,
    })),
  );
  await db.$client.begin(async (tx) => {
    await tx`set local role ws_sql_writer`;
    await tx`create table public.items (id bigint generated by default as identity primary key, name text not null)`;
    await tx`insert into public.items(name) values ('Seed')`;
  });

  activeServer = await startServerForDb(host, workspaceId, secret, overlay);

  const projectId = randomUUID();
  const channelId = randomUUID();
  await db.insert(projects).values({
    id: projectId,
    workspaceId,
    name: "DataProj",
    identifier: "DAT",
    visibility: "private",
    repository: repositoryName,
    repositoryId: "9203",
    defaultBranch: "main",
    filesCommitSha: mainSha,
  });
  await db.insert(projectMembers).values([
    { projectId, userId: owner.id, role: "owner" },
    { projectId, userId: alice.id, role: "member" },
    { projectId, userId: bob.id, role: "member" },
  ]);
  await db.insert(repositoryGrants).values([
    {
      projectId,
      memberId: owner.id,
      login: github.login("author"),
      state: "granted",
    },
    {
      projectId,
      memberId: alice.id,
      login: github.login("reviewer"),
      state: "granted",
    },
    {
      projectId,
      memberId: bob.id,
      login: github.login("third"),
      state: "granted",
    },
  ]);
  await db.insert(channels).values({
    id: channelId,
    workspaceId,
    projectId,
    type: "project",
    creatorId: owner.id,
    name: "general",
    isDefault: true,
  });
  await db.insert(channelMembers).values([
    { channelId, userId: owner.id },
    { channelId, userId: alice.id },
    { channelId, userId: bob.id },
  ]);

  await db
    .insert(builtinRdbMembers)
    .values([{ memberId: alice.id }, { memberId: bob.id }]);
  await activeServer.invoke(owner, "rdb.update", {
    rdbId: workspaceId,
    visibility: "private",
    display_name: "VaultDB",
    require_review: true,
  });

  const { rdbId: extPrivId } = await activeServer.invoke(owner, "rdb.connect", {
    name: "warehouse",
    display_name: "Warehouse",
    connection: warehouse.writer,
    visibility: "private",
    included_schemas: ["sales", "public"],
  });
  await activeServer.invoke(owner, "rdb.addMembers", {
    rdbId: extPrivId,
    memberIds: [alice.id, bob.id],
  });

  const { rdbId: extDiscId } = await activeServer.invoke(owner, "rdb.connect", {
    name: "disc_db",
    display_name: "DisconnectedDB",
    connection: warehouse.writer,
    visibility: "private",
    included_schemas: ["sales"],
  });
  await activeServer.invoke(owner, "rdb.addMembers", {
    rdbId: extDiscId,
    memberIds: [alice.id, bob.id],
  });

  const itemsOid = (
    await activeServer.invoke(owner, "table.list", {
      rdb: workspaceId,
      schema: "public",
    })
  ).tables.find((x) => x.name === "items").oid;
  const ordersOid = (
    await activeServer.invoke(owner, "table.list", {
      rdb: extPrivId,
      schema: "sales",
    })
  ).tables.find((x) => x.name === "orders").oid;
  const discOrdersOid = (
    await activeServer.invoke(owner, "table.list", {
      rdb: extDiscId,
      schema: "sales",
    })
  ).tables.find((x) => x.name === "orders").oid;

  const issueId = postId();
  await db.insert(threads).values({
    id: issueId,
    channelId,
    authorId: owner.id,
    rootId: issueId,
    body: "Data PR issue",
    isPrivate: false,
    path: [],
    publishedAt: new Date().toISOString(),
  });
  await db.insert(projectIssues).values({
    threadId: issueId,
    projectId,
    number: 1,
    title: "Data PR issue",
    assigneeId: owner.id,
    status: "todo",
    branch: "dat-001",
  });
  await db.insert(threadFollows).values([
    { threadId: issueId, userId: owner.id, following: true },
    { threadId: issueId, userId: alice.id, following: true },
    { threadId: issueId, userId: bob.id, following: true },
  ]);

  const pullId = postId();
  await activeServer.invoke(owner, "thread.create", {
    id: pullId,
    channelId,
    parentThreadId: issueId,
    body: "Multi-RDB PR",
    visibility: "public",
    pull_request: {
      draft: false,
      title: "Multi-RDB PR",
      data_changes: [
        rowInsertChange({
          rdbId: workspaceId,
          recordedBy: owner.id,
          schemaName: "public",
          tableName: "items",
          relationOid: itemsOid,
          after: { id: 101, name: "Init" },
          primaryKey: { id: 101 },
        }),
      ],
    },
  });
  for (const who of [alice, bob])
    await activeServer.invoke(who, "thread.follow", { threadId: pullId });

  const reqMulti = postId();
  await activeServer.invoke(owner, "pullRequest.addDataChanges", {
    pullRequestId: pullId,
    requestId: reqMulti,
    expectedDataVersion: 1,
    dataChanges: [
      rowInsertChange({
        rdbId: workspaceId,
        recordedBy: owner.id,
        schemaName: "public",
        tableName: "items",
        relationOid: itemsOid,
        seq: 1,
        after: { id: 102, name: "MultiBuiltin" },
        primaryKey: { id: 102 },
      }),
      externalInsertChange({
        rdbId: extPrivId,
        recordedBy: owner.id,
        schemaName: "sales",
        tableName: "orders",
        relationOid: ordersOid,
        seq: 2,
        id: 601,
        label: "MultiExt",
      }),
    ],
  });

  const reqDisc = postId();
  await activeServer.invoke(owner, "pullRequest.addDataChanges", {
    pullRequestId: pullId,
    requestId: reqDisc,
    expectedDataVersion: 2,
    dataChanges: [
      externalInsertChange({
        rdbId: extDiscId,
        recordedBy: owner.id,
        schemaName: "sales",
        tableName: "orders",
        relationOid: discOrdersOid,
        seq: 1,
        id: 701,
        label: "DiscExt",
      }),
    ],
  });

  // Disconnect DisconnectedDB (DX-08) via real product command
  await activeServer.invoke(owner, "rdb.disconnect", { rdbId: extDiscId });

  // Simulate pre-patch stale state (as on be4eb2fdfb70): Alice lost VaultDB
  // without pruning dataTargets, and a stale schema-excluded notification existed.
  await db
    .delete(builtinRdbMembers)
    .where(eq(builtinRdbMembers.memberId, alice.id));
  const staleExcludedId = randomUUID();
  await db.insert(notifications).values({
    id: staleExcludedId,
    userId: alice.id,
    actorId: owner.id,
    threadId: pullId,
    type: "pr_activity",
    eventData: {
      type: "pr_activity",
      activity: "data_updated",
      activityId: postId(),
      dataTargets: [{ rdbId: extPrivId, schemaName: "public" }],
    },
  });
  await db
    .update(externalRdbs)
    .set({ includedSchemas: ["sales"] })
    .where(eq(externalRdbs.id, extPrivId));

  const aliceBefore = await db
    .select({ id: notifications.id, eventData: notifications.eventData })
    .from(notifications)
    .where(eq(notifications.userId, alice.id));
  const multiNoticeId = aliceBefore.find(
    (r) => r.eventData?.activityId === reqMulti,
  )?.id;
  const discNoticeId = aliceBefore.find(
    (r) => r.eventData?.activityId === reqDisc,
  )?.id;
  assert.ok(multiNoticeId && discNoticeId);

  await activeServer.stop();
  activeServer = undefined;
  await host.close();
  host = undefined;

  // Phase 2: Upgrade same DB with current migrations.
  host = await openDatabase(dataDir, undefined, {
    migrationsDir: repoMigrationsDir,
  });
  activeServer = await startServerForDb(host, workspaceId, secret, overlay);

  const aliceAfterUpgrade = await host.db
    .select({ id: notifications.id, eventData: notifications.eventData })
    .from(notifications)
    .where(eq(notifications.userId, alice.id));
  const multiAfterUpgrade = aliceAfterUpgrade.find(
    (r) => r.id === multiNoticeId,
  );
  assert.deepEqual(multiAfterUpgrade?.eventData?.dataTargets, [
    { rdbId: extPrivId, schemaName: "sales" },
  ]);
  assert.equal(
    aliceAfterUpgrade.some((r) => r.id === staleExcludedId),
    false,
  );
  assert.equal(
    aliceAfterUpgrade.some((r) => r.id === discNoticeId),
    true,
  );

  // Re-grant VaultDB, then revoke Warehouse -> multiNotice MUST be deleted (no resurrection!)
  await activeServer.invoke(owner, "rdb.addMembers", {
    rdbId: workspaceId,
    memberIds: [alice.id],
  });
  await activeServer.invoke(owner, "rdb.removeMember", {
    rdbId: extPrivId,
    memberId: alice.id,
  });
  // Reconnect DisconnectedDB -> discNotice MUST return (DX-08)
  await activeServer.invoke(owner, "rdb.reconnect", { rdbId: extDiscId });

  const aliceListAfter = await activeServer.list(alice);
  assert.equal(
    aliceListAfter.some((n) => n.id === multiNoticeId),
    false,
  );
  assert.equal(
    aliceListAfter.some((n) => n.id === discNoticeId),
    true,
  );

  // Bob's multi-RDB targets are untouched.
  const bobMulti = (
    await host.db
      .select({ eventData: notifications.eventData })
      .from(notifications)
      .where(eq(notifications.userId, bob.id))
  ).find((r) => r.eventData?.activityId === reqMulti);
  assert.deepEqual(bobMulti?.eventData?.dataTargets, [
    { rdbId: workspaceId },
    { rdbId: extPrivId, schemaName: "sales" },
  ]);
});
