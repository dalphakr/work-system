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
import { and, eq, sql } from "drizzle-orm";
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
import { context } from "../../context.ts";
import { attachEvents } from "../../realtime.ts";
import { auth } from "../account/auth.ts";
import { QueryRuntime } from "../structured-data/query.ts";

const delay = (ms) => new Promise((done) => setTimeout(done, ms));

async function openSocket(origin, cookie) {
  const url = new URL("/ws?after=0&from=latest", origin);
  url.protocol = "ws:";
  const ws = new WebSocket(url, { headers: { cookie, origin } });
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
        await delay(25);
      }
      throw new Error(
        `Timed out waiting for WS event. Seen: ${JSON.stringify(received)}`,
      );
    },
    close() {
      ws.close();
    },
  };
}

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

async function setupEnv(t, { withExternal = false } = {}) {
  const dir = await mkdtemp(join(tmpdir(), "ws revoked notices "));
  let host, overlay, warehouse, runtime, github, repository, stopEvents;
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
  if (withExternal) warehouse = await openExternalRdbFixture({ host, dir });
  const { db } = host;
  const workspaceId = randomUUID();
  const wsChannelId = randomUUID();
  const secret = randomBytes(32).toString("hex");
  await db.insert(workspaces).values({ id: workspaceId, name: "RevokedQA" });

  const owner = await signup(host, "Owner", workspaceId, secret);
  const alice = await signup(host, "Alice", workspaceId, secret);
  const bob = await signup(host, "Bob", workspaceId, secret);
  const carol = await signup(host, "Carol", workspaceId, secret);
  const all = [owner, alice, bob, carol];

  await db
    .update(members)
    .set({ role: "owner" })
    .where(eq(members.id, owner.id));
  for (const m of [alice, bob, carol])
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

  repository = await createRepository(dir);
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
    const code = github.code(who, challenge);
    const r = await fetch("https://github.com/login/oauth/access_token", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        client_id: github.config.clientId,
        client_secret: github.config.clientSecret,
        code,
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
  await db
    .insert(channelMembers)
    .values(all.map((m) => ({ channelId: wsChannelId, userId: m.id })));

  await db.$client.begin(async (tx) => {
    await tx`set local role ws_sql_writer`;
    await tx`create table public.items (id bigint generated by default as identity primary key, name text not null)`;
    await tx`insert into public.items(name) values ('Seed')`;
  });

  runtime = new QueryRuntime(
    host.userSql,
    workspaceId,
    "revoked-qa",
    new AbortController().signal,
  );
  runtime.activateVerifiedGeneration("revoked-qa");
  const registry = makeRegistry(host.userSql.available, runtime, overlay);
  const transport = await listenToCommands(t, db, registry, secret);
  stopEvents = attachEvents(
    transport.server,
    db,
    registry,
    secret,
    host.listen,
  );

  let repoCounter = 1;
  async function createProject({ name, identifier, visibility, memberList }) {
    const projectId = randomUUID();
    const channelId = randomUUID();
    await db.insert(projects).values({
      id: projectId,
      workspaceId,
      name,
      identifier,
      visibility,
      repository: repositoryName,
      repositoryId: String(9000 + repoCounter++),
      defaultBranch: "main",
      filesCommitSha: mainSha,
    });
    await db.insert(projectMembers).values(
      memberList.map((m) => ({
        projectId,
        userId: m.id,
        role: m === owner ? "owner" : "member",
      })),
    );
    await db.insert(repositoryGrants).values(
      memberList.map((m) => ({
        projectId,
        memberId: m.id,
        login:
          m === owner
            ? github.login("author")
            : m === alice
              ? github.login("reviewer")
              : m === bob
                ? github.login("third")
                : "carol-login",
        state: "granted",
      })),
    );
    await db.insert(channels).values({
      id: channelId,
      workspaceId,
      projectId,
      type: "project",
      creatorId: owner.id,
      name: "general",
      isDefault: true,
    });
    await db
      .insert(channelMembers)
      .values(memberList.map((m) => ({ channelId, userId: m.id })));
    return { projectId, channelId };
  }

  const dbNotesFor = (userId) =>
    db.select().from(notifications).where(eq(notifications.userId, userId));
  const dbFollowsFor = (userId, threadId) =>
    db
      .select()
      .from(threadFollows)
      .where(
        and(
          eq(threadFollows.userId, userId),
          eq(threadFollows.threadId, threadId),
        ),
      );

  return {
    host,
    db,
    registry,
    transport,
    warehouse,
    repository,
    workspaceId,
    secret,
    wsChannelId,
    owner,
    alice,
    bob,
    carol,
    invoke: (who, cmd, input = {}) => transport.invoke(who, cmd, input),
    list: (who, filter = "all") =>
      transport.invoke(who, "notification.list", { filter }),
    summary: (who) => transport.invoke(who, "unread.getSummary", {}),
    createProject,
    dbNotesFor,
    dbFollowsFor,
  };
}

test("project revocation (evict, leave, public->private) deletes notifications, preserves FW-07 follows, keeps public control group & other recipients", async (t) => {
  const f = await setupEnv(t);
  const { owner, alice, bob, carol } = f;

  // 1. Private project with owner, alice, bob
  const priv = await f.createProject({
    name: "SecretProject",
    identifier: "SEC",
    visibility: "private",
    memberList: [owner, alice, bob],
  });
  // 2. Public project with owner, alice (carol is a non-member reader!)
  const pub = await f.createProject({
    name: "OpenProject",
    identifier: "OPEN",
    visibility: "public",
    memberList: [owner, alice],
  });

  const wsAlice = await openSocket(
    f.transport.origin,
    alice.state.headers.get("cookie"),
  );
  const wsBob = await openSocket(
    f.transport.origin,
    bob.state.headers.get("cookie"),
  );
  const wsCarol = await openSocket(
    f.transport.origin,
    carol.state.headers.get("cookie"),
  );
  t.after(() => {
    wsAlice.close();
    wsBob.close();
    wsCarol.close();
  });

  // Control notification in workspace channel for alice (must survive project eviction)
  const wsThread = await f.invoke(owner, "thread.create", {
    channelId: f.wsChannelId,
    visibility: "public",
    body: `Workspace ping [@Alice](member://${alice.id})`,
  });
  const aliceWsNotice = (await f.list(alice)).find(
    (n) => n.thread.id === wsThread.id,
  );
  assert.ok(aliceWsNotice);

  // Private project thread mentioning alice and bob
  const privThread = await f.invoke(owner, "thread.create", {
    channelId: priv.channelId,
    visibility: "public",
    body: `Private project thread [@Alice](member://${alice.id}) [@Bob](member://${bob.id})`,
  });
  const alicePrivNotice = (await f.list(alice)).find(
    (n) => n.thread.id === privThread.id,
  );
  const bobPrivNotice = (await f.list(bob)).find(
    (n) => n.thread.id === privThread.id,
  );
  assert.ok(alicePrivNotice);
  assert.ok(bobPrivNotice);

  // --- A. Evict Alice from Private Project (projects.changeMember role: null) ---
  wsAlice.clear();
  await f.invoke(owner, "projects.changeMember", {
    projectId: priv.projectId,
    userId: alice.id,
    role: null,
  });
  await wsAlice.waitFor((e) => e.type === "projects.membershipChanged");

  // Alice's private project notice is physically deleted; workspace notice & Bob's notice stay.
  assert.equal(
    (await f.dbNotesFor(alice.id)).some((r) => r.id === alicePrivNotice.id),
    false,
  );
  assert.equal(
    (await f.dbNotesFor(alice.id)).some((r) => r.id === aliceWsNotice.id),
    true,
  );
  assert.equal(
    (await f.dbNotesFor(bob.id)).some((r) => r.id === bobPrivNotice.id),
    true,
  );
  assert.equal((await f.summary(alice)).notifications, 1); // only workspace ping
  await assert.rejects(
    f.invoke(alice, "notification.get", { id: alicePrivNotice.id }),
    { code: "not_found", status: 404 },
  );
  // FW-07: Alice's follow row on privThread is preserved!
  assert.equal(
    (await f.dbFollowsFor(alice.id, privThread.id))[0]?.following,
    true,
  );

  // Re-login & Re-invite Alice -> old notice does NOT resurrect!
  const aliceRelogin = await alice.signInAgain(f.transport.origin);
  assert.equal((await f.summary(aliceRelogin)).notifications, 1);
  wsAlice.clear();
  await f.invoke(owner, "projects.addMembers", {
    projectId: priv.projectId,
    memberIds: [alice.id],
  });
  await wsAlice.waitFor((e) => e.type === "projects.membershipChanged");
  assert.equal(
    (await f.list(alice)).some((n) => n.id === alicePrivNotice.id),
    false,
  );
  assert.equal((await f.summary(alice)).notifications, 1);
  await assert.rejects(
    f.invoke(alice, "notification.get", { id: alicePrivNotice.id }),
    { code: "not_found", status: 404 },
  );
  const aliceAfterReinvite = await alice.signInAgain(f.transport.origin);
  assert.equal((await f.summary(aliceAfterReinvite)).notifications, 1);

  // Preserved follow (FW-07) delivers NEW reply notification normally after re-invite!
  wsAlice.clear();
  const privReply = await f.invoke(owner, "thread.create", {
    channelId: priv.channelId,
    parentThreadId: privThread.id,
    visibility: "public",
    body: "Fresh reply after Alice rejoined",
  });
  await wsAlice.waitFor((e) => e.type === "notification.created");
  assert.equal(
    (await f.list(alice)).some((n) => n.thread.id === privReply.id),
    true,
  );
  assert.equal((await f.summary(alice)).notifications, 2);

  // --- B. Bob leaves Private Project (projects.leave) -> re-invite ---
  const bobCountBefore = (await f.dbNotesFor(bob.id)).length;
  assert.ok(bobCountBefore >= 2);
  wsBob.clear();
  await f.invoke(bob, "projects.leave", { projectId: priv.projectId });
  await wsBob.waitFor((e) => e.type === "projects.membershipChanged");
  assert.equal((await f.dbNotesFor(bob.id)).length, 0);
  assert.equal((await f.summary(bob)).notifications, 0);
  assert.equal(
    (await f.dbFollowsFor(bob.id, privThread.id))[0]?.following,
    true,
  );
  // Re-invite Bob -> old notices do NOT resurrect; new reply IS received!
  await f.invoke(owner, "projects.addMembers", {
    projectId: priv.projectId,
    memberIds: [bob.id],
  });
  assert.deepEqual(await f.list(bob), []);
  assert.equal((await f.summary(bob)).notifications, 0);
  const privReply2 = await f.invoke(owner, "thread.create", {
    channelId: priv.channelId,
    parentThreadId: privThread.id,
    visibility: "public",
    body: "Fresh reply after Bob rejoined",
  });
  assert.equal(
    (await f.list(bob)).some((n) => n.thread.id === privReply2.id),
    true,
  );

  // --- C. Control group: Public project leave & remove keep notifications ---
  const pubThread = await f.invoke(owner, "thread.create", {
    channelId: pub.channelId,
    visibility: "public",
    body: `Public thread [@Alice](member://${alice.id}) [@Carol](member://${carol.id})`,
  });
  const alicePubNotice = (await f.list(alice)).find(
    (n) => n.thread.id === pubThread.id,
  );
  const carolPubNotice = (await f.list(carol)).find(
    (n) => n.thread.id === pubThread.id,
  );
  assert.ok(alicePubNotice);
  assert.ok(carolPubNotice);

  // Alice leaves public project -> still has read access -> notice MUST stay!
  await f.invoke(alice, "projects.leave", { projectId: pub.projectId });
  assert.equal(
    (await f.dbNotesFor(alice.id)).some((r) => r.id === alicePubNotice.id),
    true,
  );
  assert.equal(
    (await f.invoke(alice, "notification.get", { id: alicePubNotice.id })).id,
    alicePubNotice.id,
  );

  // Re-add Bob to public project, ping him, then remove him -> still public -> notice MUST stay!
  await f.invoke(owner, "projects.addMembers", {
    projectId: pub.projectId,
    memberIds: [bob.id],
  });
  const pubReplyForBob = await f.invoke(owner, "thread.create", {
    channelId: pub.channelId,
    parentThreadId: pubThread.id,
    visibility: "public",
    body: `Ping Bob in public [@Bob](member://${bob.id})`,
  });
  const bobPubNotice = (await f.list(bob)).find(
    (n) => n.thread.id === pubReplyForBob.id,
  );
  assert.ok(bobPubNotice);
  await f.invoke(owner, "projects.changeMember", {
    projectId: pub.projectId,
    userId: bob.id,
    role: null,
  });
  assert.equal(
    (await f.dbNotesFor(bob.id)).some((r) => r.id === bobPubNotice.id),
    true,
  );
  assert.equal(
    (await f.invoke(bob, "notification.get", { id: bobPubNotice.id })).id,
    bobPubNotice.id,
  );

  // --- D. Public -> Private project visibility switch -> back to Public ---
  // Currently owner is the ONLY project member of `pub`; alice, bob, carol are non-members.
  // First add alice back as project member so we verify project member's notices SURVIVE!
  await f.invoke(owner, "projects.addMembers", {
    projectId: pub.projectId,
    memberIds: [alice.id],
  });
  wsCarol.clear();
  await f.invoke(owner, "projects.update", {
    projectId: pub.projectId,
    visibility: "private",
  });
  await wsCarol.waitFor((e) => e.type === "projects.visibilityChanged");

  // Non-members (carol, bob) lose their pub notices; project member (alice) keeps hers!
  assert.equal(
    (await f.dbNotesFor(carol.id)).some((r) => r.id === carolPubNotice.id),
    false,
  );
  assert.equal(
    (await f.dbNotesFor(bob.id)).some((r) => r.id === bobPubNotice.id),
    false,
  );
  assert.equal(
    (await f.dbNotesFor(alice.id)).some((r) => r.id === alicePubNotice.id),
    true,
  );
  assert.equal((await f.summary(carol)).notifications, 0);
  await assert.rejects(
    f.invoke(carol, "notification.get", { id: carolPubNotice.id }),
    { code: "not_found", status: 404 },
  );
  // Carol's follow record is preserved (FW-07).
  assert.equal(
    (await f.dbFollowsFor(carol.id, pubThread.id))[0]?.following,
    true,
  );

  // Switch back to Public -> Carol's old notice does NOT resurrect, but NEW reply IS received!
  await f.invoke(owner, "projects.update", {
    projectId: pub.projectId,
    visibility: "public",
  });
  assert.equal(
    (await f.list(carol)).some((n) => n.id === carolPubNotice.id),
    false,
  );
  assert.equal((await f.summary(carol)).notifications, 0);
  const pubNewReply = await f.invoke(owner, "thread.create", {
    channelId: pub.channelId,
    parentThreadId: pubThread.id,
    visibility: "public",
    body: "New reply after project turned public again",
  });
  assert.equal(
    (await f.list(carol)).some((n) => n.thread.id === pubNewReply.id),
    true,
  );
  assert.equal((await f.summary(carol)).notifications, 1);
});

test("Built-in & External RDB revocation, multi-RDB partial pruning, schema exclusion, and public RDB control groups (NT-05, NT-08, UR-12, DR-21)", async (t) => {
  const f = await setupEnv(t, { withExternal: true });
  const { owner, alice, bob, carol, workspaceId } = f;

  const priv = await f.createProject({
    name: "DataProj",
    identifier: "DATA",
    visibility: "private",
    memberList: [owner, alice, bob, carol],
  });

  // Connect Private External RDB "Warehouse" (sales + public schemas) and Public External RDB "PublicExt"
  const { rdbId: extPrivId } = await f.invoke(owner, "rdb.connect", {
    name: "warehouse",
    display_name: "Warehouse",
    connection: f.warehouse.writer,
    visibility: "private",
    included_schemas: ["sales", "public"],
  });
  await f.invoke(owner, "rdb.addMembers", {
    rdbId: extPrivId,
    memberIds: [alice.id, bob.id, carol.id],
  });
  const { rdbId: extPubId } = await f.invoke(owner, "rdb.connect", {
    name: "public_ext",
    display_name: "PublicExt",
    connection: f.warehouse.writer,
    visibility: "public",
    included_schemas: ["sales"],
  });
  await f.invoke(owner, "rdb.addMembers", {
    rdbId: extPubId,
    memberIds: [alice.id, bob.id],
  });

  // Start Built-in RDB as PUBLIC with alice & bob as explicit members (carol is non-member reader)
  await f.db
    .insert(builtinRdbMembers)
    .values([{ memberId: alice.id }, { memberId: bob.id }]);

  const builtinTables = (
    await f.invoke(owner, "table.list", { rdb: workspaceId, schema: "public" })
  ).tables;
  const itemsOid = builtinTables.find((x) => x.name === "items").oid;
  const extTables = (
    await f.invoke(owner, "table.list", { rdb: extPrivId, schema: "sales" })
  ).tables;
  const ordersOid = extTables.find((x) => x.name === "orders").oid;

  const wsAlice = await openSocket(
    f.transport.origin,
    alice.state.headers.get("cookie"),
  );
  const wsBob = await openSocket(
    f.transport.origin,
    bob.state.headers.get("cookie"),
  );
  const wsCarol = await openSocket(
    f.transport.origin,
    carol.state.headers.get("cookie"),
  );
  t.after(() => {
    wsAlice.close();
    wsBob.close();
    wsCarol.close();
  });

  // --- Control group 1: Public Built-in RDB leave & remove keep notifications ---
  // Create a Built-in RDB table comment thread mentioning alice, bob, carol
  const tableThread = await f.invoke(owner, "thread.create", {
    data_channel: { rdb: workspaceId, schema: "public", table: "items" },
    visibility: "public",
    body: `Table comment [@Alice](member://${alice.id}) [@Bob](member://${bob.id}) [@Carol](member://${carol.id})`,
  });
  const aliceTableNotice = (await f.list(alice)).find(
    (n) => n.thread.id === tableThread.id,
  );
  const bobTableNotice = (await f.list(bob)).find(
    (n) => n.thread.id === tableThread.id,
  );
  const carolTableNotice = (await f.list(carol)).find(
    (n) => n.thread.id === tableThread.id,
  );
  assert.ok(aliceTableNotice && bobTableNotice && carolTableNotice);

  // Alice leaves PUBLIC Built-in RDB; Bob is removed from PUBLIC Built-in RDB -> both KEEP notice!
  await f.invoke(alice, "rdb.leave", { rdbId: workspaceId });
  await f.invoke(owner, "rdb.removeMember", {
    rdbId: workspaceId,
    memberId: bob.id,
  });
  assert.equal(
    (await f.dbNotesFor(alice.id)).some((r) => r.id === aliceTableNotice.id),
    true,
  );
  assert.equal(
    (await f.dbNotesFor(bob.id)).some((r) => r.id === bobTableNotice.id),
    true,
  );
  // Re-add Alice & Bob before making Built-in RDB private
  await f.invoke(owner, "rdb.addMembers", {
    rdbId: workspaceId,
    memberIds: [alice.id, bob.id],
  });

  // --- Built-in RDB Public -> Private: non-participant Carol loses Built-in notice, Alice & Bob keep theirs ---
  wsCarol.clear();
  await f.invoke(owner, "rdb.update", {
    rdbId: workspaceId,
    visibility: "private",
    display_name: "VaultDB",
    require_review: true,
  });
  await wsCarol.waitFor(
    (e) => e.type === "rdb.accessRevoked" && e.payload.rdbId === workspaceId,
  );
  assert.equal(
    (await f.dbNotesFor(carol.id)).some((r) => r.id === carolTableNotice.id),
    false,
  );
  assert.equal(
    (await f.dbNotesFor(alice.id)).some((r) => r.id === aliceTableNotice.id),
    true,
  );
  assert.equal(
    (await f.dbNotesFor(bob.id)).some((r) => r.id === bobTableNotice.id),
    true,
  );
  assert.equal(
    (await f.dbFollowsFor(carol.id, tableThread.id))[0]?.following,
    true,
  );
  // Switch back Public -> Private -> verify Carol's old table notice did NOT resurrect!
  await f.invoke(owner, "rdb.update", {
    rdbId: workspaceId,
    visibility: "public",
  });
  assert.equal(
    (await f.list(carol)).some((n) => n.id === carolTableNotice.id),
    false,
  );
  // New reply in table channel IS delivered to Carol (FW-07 resumed)
  const tableReply1 = await f.invoke(owner, "thread.create", {
    channelId: tableThread.channelId,
    parentThreadId: tableThread.id,
    visibility: "public",
    body: "Fresh table reply while public",
  });
  assert.equal(
    (await f.list(carol)).some((n) => n.thread.id === tableReply1.id),
    true,
  );
  // Switch back to Private for the private RDB tests (this also cleans Carol's new table notice)
  await f.invoke(owner, "rdb.update", {
    rdbId: workspaceId,
    visibility: "private",
  });
  assert.equal(
    (await f.dbNotesFor(carol.id)).some((r) => r.threadId === tableReply1.id),
    false,
  );

  // --- Create Issue + Data-only PR with:
  //     1) PR creation notice (PR-level, NOT RDB-scoped)
  //     2) Built-in-only data_updated
  //     3) External-only data_updated (private extPrivId)
  //     4) Multi-RDB (Built-in + Private External) data_updated
  //     5) Public External-only data_updated (control group)
  const issueId = postId();
  await f.db.insert(threads).values({
    id: issueId,
    channelId: priv.channelId,
    authorId: owner.id,
    rootId: issueId,
    body: "Data PR issue",
    isPrivate: false,
    path: [],
    publishedAt: new Date().toISOString(),
  });
  await f.db.insert(projectIssues).values({
    threadId: issueId,
    projectId: priv.projectId,
    number: 1,
    title: "Data PR issue",
    assigneeId: owner.id,
    status: "todo",
    branch: "data-001",
  });
  await f.db.insert(threadFollows).values([
    { threadId: issueId, userId: owner.id, following: true },
    { threadId: issueId, userId: alice.id, following: true },
    { threadId: issueId, userId: bob.id, following: true },
    { threadId: issueId, userId: carol.id, following: true },
  ]);

  const pullId = postId();
  const initChange = rowInsertChange({
    rdbId: workspaceId,
    recordedBy: owner.id,
    schemaName: "public",
    tableName: "items",
    relationOid: itemsOid,
    after: { id: 101, name: "Init" },
    primaryKey: { id: 101 },
  });
  await f.invoke(owner, "thread.create", {
    id: pullId,
    channelId: priv.channelId,
    parentThreadId: issueId,
    body: "Multi-RDB Data PR",
    visibility: "public",
    pull_request: {
      draft: false,
      title: "Multi-RDB Data PR",
      data_changes: [initChange],
    },
  });
  for (const who of [alice, bob, carol])
    await f.invoke(who, "thread.follow", { threadId: pullId });

  const alicePrOpenNotice = (await f.list(alice)).find(
    (n) => n.thread.id === pullId,
  );
  const bobPrOpenNotice = (await f.list(bob)).find(
    (n) => n.thread.id === pullId,
  );
  assert.ok(alicePrOpenNotice && bobPrOpenNotice);

  // Upload 1: Built-in only
  const reqBuiltinOnly = postId();
  await f.invoke(owner, "pullRequest.addDataChanges", {
    pullRequestId: pullId,
    requestId: reqBuiltinOnly,
    expectedDataVersion: 1,
    dataChanges: [
      rowInsertChange({
        rdbId: workspaceId,
        recordedBy: owner.id,
        schemaName: "public",
        tableName: "items",
        relationOid: itemsOid,
        after: { id: 102, name: "BuiltinOnly" },
        primaryKey: { id: 102 },
      }),
    ],
  });

  // Upload 2: Private External only (sales.orders)
  const reqExtOnly = postId();
  await f.invoke(owner, "pullRequest.addDataChanges", {
    pullRequestId: pullId,
    requestId: reqExtOnly,
    expectedDataVersion: 2,
    dataChanges: [
      externalInsertChange({
        rdbId: extPrivId,
        recordedBy: owner.id,
        schemaName: "sales",
        tableName: "orders",
        relationOid: ordersOid,
        id: 501,
        label: "ExtOnly",
      }),
    ],
  });

  // Upload 3: Multi-RDB (Built-in + Private External) in ONE notification
  const reqMulti = postId();
  await f.invoke(owner, "pullRequest.addDataChanges", {
    pullRequestId: pullId,
    requestId: reqMulti,
    expectedDataVersion: 3,
    dataChanges: [
      rowInsertChange({
        rdbId: workspaceId,
        recordedBy: owner.id,
        schemaName: "public",
        tableName: "items",
        relationOid: itemsOid,
        seq: 1,
        after: { id: 103, name: "MultiBuiltin" },
        primaryKey: { id: 103 },
      }),
      externalInsertChange({
        rdbId: extPrivId,
        recordedBy: owner.id,
        schemaName: "sales",
        tableName: "orders",
        relationOid: ordersOid,
        seq: 2,
        id: 502,
        label: "MultiExt",
      }),
    ],
  });

  // Upload 4: Public External RDB only (control group)
  const reqPubExt = postId();
  await f.invoke(owner, "pullRequest.addDataChanges", {
    pullRequestId: pullId,
    requestId: reqPubExt,
    expectedDataVersion: 4,
    dataChanges: [
      externalInsertChange({
        rdbId: extPubId,
        recordedBy: owner.id,
        schemaName: "sales",
        tableName: "orders",
        relationOid: ordersOid,
        id: 503,
        label: "PubExt",
      }),
    ],
  });

  // Mixed PR for Built-in RDB data inline comment (`dataReviewRdbId`) revocation check
  const mixedBranch = "data-002-mixed";
  await git(f.repository.worktree, "checkout", "-b", mixedBranch);
  await writeFile(join(f.repository.worktree, "mixed.txt"), "mixed change\n");
  await git(f.repository.worktree, "add", "--", "mixed.txt");
  await git(f.repository.worktree, "commit", "-m", "Add mixed file");
  await git(f.repository.worktree, "push", f.repository.bare, mixedBranch);
  const mixedHead = await f.repository.ref(mixedBranch);
  const issue2Id = postId();
  await f.db.insert(threads).values({
    id: issue2Id,
    channelId: priv.channelId,
    authorId: owner.id,
    rootId: issue2Id,
    body: "Mixed PR issue",
    isPrivate: false,
    path: [],
    publishedAt: new Date().toISOString(),
  });
  await f.db.insert(projectIssues).values({
    threadId: issue2Id,
    projectId: priv.projectId,
    number: 2,
    title: "Mixed PR issue",
    assigneeId: owner.id,
    status: "todo",
    branch: mixedBranch,
  });
  const mixedPullId = postId();
  const mixedInitChange = rowInsertChange({
    rdbId: workspaceId,
    recordedBy: owner.id,
    schemaName: "public",
    tableName: "items",
    relationOid: itemsOid,
    after: { id: 201, name: "MixedInit" },
    primaryKey: { id: 201 },
  });
  await f.invoke(owner, "projects.pull.createMixed", {
    id: mixedPullId,
    issueId: issue2Id,
    requestId: postId(),
    headSha: mixedHead,
    body: "Mixed PR for inline data comment revocation",
    draft: false,
    sendToChannel: false,
    dataChanges: [mixedInitChange],
  });
  await f.invoke(owner, "projects.review.submit", {
    pullId: mixedPullId,
    id: postId(),
    headSha: mixedHead,
    expectedDataVersion: 1,
    verdict: "comment",
    body: "Review with Built-in data inline comment",
    comments: [],
    dataComments: [
      {
        body: `Secret inline note [@Alice](member://${alice.id})`,
        data_anchor: { changeId: mixedInitChange.id },
      },
    ],
  });

  const findNoticeByReq = async (userId, requestId) =>
    (await f.dbNotesFor(userId)).find(
      (r) => r.eventData?.activityId === requestId,
    );

  const aliceBuiltinOnly = await findNoticeByReq(alice.id, reqBuiltinOnly);
  const aliceExtOnly = await findNoticeByReq(alice.id, reqExtOnly);
  const aliceMulti = await findNoticeByReq(alice.id, reqMulti);
  const alicePubExt = await findNoticeByReq(alice.id, reqPubExt);
  const aliceInlineNotice = (await f.list(alice)).find(
    (n) => n.type === "mention" && n.excerpt.includes("Secret inline note"),
  );
  const bobBuiltinOnly = await findNoticeByReq(bob.id, reqBuiltinOnly);
  const bobMulti = await findNoticeByReq(bob.id, reqMulti);
  const carolExtOnly = await findNoticeByReq(carol.id, reqExtOnly);

  assert.ok(
    aliceBuiltinOnly &&
      aliceExtOnly &&
      aliceMulti &&
      alicePubExt &&
      aliceInlineNotice &&
      bobBuiltinOnly &&
      bobMulti &&
      carolExtOnly,
  );
  assert.equal(aliceMulti.eventData.dataTargets.length, 2);

  // --- Control group 2: Public External RDB leave (alice) & remove (bob) keep notices ---
  await f.invoke(alice, "rdb.leave", { rdbId: extPubId });
  await f.invoke(owner, "rdb.removeMember", {
    rdbId: extPubId,
    memberId: bob.id,
  });
  assert.ok(await findNoticeByReq(alice.id, reqPubExt));
  assert.ok(await findNoticeByReq(bob.id, reqPubExt));

  // --- Partial Multi-RDB Revocation + Re-grant Built-in + Revoke External (Alice) ---
  // 1) Remove Alice from Private Built-in RDB
  wsAlice.clear();
  await f.invoke(owner, "rdb.removeMember", {
    rdbId: workspaceId,
    memberId: alice.id,
  });
  await wsAlice.waitFor(
    (e) => e.type === "rdb.accessRevoked" && e.payload.rdbId === workspaceId,
  );

  // Deleted for Alice: Built-in data channel notice, data inline comment notice, Built-in-only data_updated
  assert.equal(
    (await f.dbNotesFor(alice.id)).some((r) => r.id === aliceTableNotice.id),
    false,
  );
  assert.equal(
    (await f.dbNotesFor(alice.id)).some((r) => r.id === aliceInlineNotice.id),
    false,
  );
  assert.equal(await findNoticeByReq(alice.id, reqBuiltinOnly), undefined);

  // Kept for Alice: PR-level notice, External-only notice, Public External notice, AND Multi-RDB notice pruned to External ONLY!
  assert.equal(
    (await f.invoke(alice, "notification.get", { id: alicePrOpenNotice.id }))
      .id,
    alicePrOpenNotice.id,
  );
  assert.equal(
    (await f.invoke(alice, "notification.get", { id: aliceExtOnly.id })).id,
    aliceExtOnly.id,
  );
  assert.equal(
    (await f.invoke(alice, "notification.get", { id: alicePubExt.id })).id,
    alicePubExt.id,
  );
  const aliceMultiPruned = await findNoticeByReq(alice.id, reqMulti);
  assert.ok(aliceMultiPruned);
  assert.deepEqual(aliceMultiPruned.eventData.dataTargets, [
    { rdbId: extPrivId, schemaName: "sales" },
  ]);
  assert.equal(
    (await f.invoke(alice, "notification.get", { id: aliceMulti.id })).id,
    aliceMulti.id,
  );

  // Bob's Built-in notices and Multi-RDB notice are completely UNTOUCHED!
  assert.ok(await findNoticeByReq(bob.id, reqBuiltinOnly));
  assert.equal(
    (await findNoticeByReq(bob.id, reqMulti)).eventData.dataTargets.length,
    2,
  );

  // 2) Re-grant Alice Built-in RDB access!
  await f.invoke(owner, "rdb.addMembers", {
    rdbId: workspaceId,
    memberIds: [alice.id],
  });
  // Deleted Built-in notices MUST NOT resurrect, and Multi-RDB dataTargets MUST NOT regain Built-in!
  assert.equal(await findNoticeByReq(alice.id, reqBuiltinOnly), undefined);
  assert.equal(
    (await f.list(alice)).some(
      (n) => n.id === aliceTableNotice.id || n.id === aliceInlineNotice.id,
    ),
    false,
  );
  assert.deepEqual(
    (await findNoticeByReq(alice.id, reqMulti)).eventData.dataTargets,
    [{ rdbId: extPrivId, schemaName: "sales" }],
  );

  // 3) Now remove Alice from Private External RDB -> Multi-RDB notice loses its LAST target -> DELETED!
  //    Even though Alice currently HAS Built-in RDB access!
  wsAlice.clear();
  await f.invoke(owner, "rdb.removeMember", {
    rdbId: extPrivId,
    memberId: alice.id,
  });
  await wsAlice.waitFor(
    (e) => e.type === "rdb.accessRevoked" && e.payload.rdbId === extPrivId,
  );
  assert.equal(await findNoticeByReq(alice.id, reqExtOnly), undefined);
  assert.equal(await findNoticeByReq(alice.id, reqMulti), undefined);
  await assert.rejects(
    f.invoke(alice, "notification.get", { id: aliceMulti.id }),
    { code: "not_found", status: 404 },
  );
  // PR-level notice STILL survives RDB revocation!
  assert.equal(
    (await f.invoke(alice, "notification.get", { id: alicePrOpenNotice.id }))
      .id,
    alicePrOpenNotice.id,
  );

  // Re-add Alice to External RDB -> deleted External & Multi notices stay gone; NEW upload works!
  await f.invoke(owner, "rdb.addMembers", {
    rdbId: extPrivId,
    memberIds: [alice.id],
  });
  await assert.rejects(
    f.invoke(alice, "notification.get", { id: aliceMulti.id }),
    { code: "not_found", status: 404 },
  );
  const reqFreshAfterRegrant = postId();
  await f.invoke(owner, "pullRequest.addDataChanges", {
    pullRequestId: pullId,
    requestId: reqFreshAfterRegrant,
    expectedDataVersion: 5,
    dataChanges: [
      rowInsertChange({
        rdbId: workspaceId,
        recordedBy: owner.id,
        schemaName: "public",
        tableName: "items",
        relationOid: itemsOid,
        after: { id: 104, name: "FreshAfterRegrant" },
        primaryKey: { id: 104 },
      }),
    ],
  });
  assert.ok(await findNoticeByReq(alice.id, reqFreshAfterRegrant));

  // --- Self-leave on Private Built-in RDB (Bob) and Private External RDB (Carol) ---
  wsBob.clear();
  await f.invoke(bob, "rdb.leave", { rdbId: workspaceId });
  await wsBob.waitFor(
    (e) => e.type === "rdb.accessRevoked" && e.payload.rdbId === workspaceId,
  );
  assert.equal(await findNoticeByReq(bob.id, reqBuiltinOnly), undefined);
  assert.deepEqual(
    (await findNoticeByReq(bob.id, reqMulti)).eventData.dataTargets,
    [{ rdbId: extPrivId, schemaName: "sales" }],
  );

  wsCarol.clear();
  await f.invoke(carol, "rdb.leave", { rdbId: extPrivId });
  await wsCarol.waitFor(
    (e) => e.type === "rdb.accessRevoked" && e.payload.rdbId === extPrivId,
  );
  assert.equal(await findNoticeByReq(carol.id, reqExtOnly), undefined);
  await f.invoke(owner, "rdb.addMembers", {
    rdbId: extPrivId,
    memberIds: [carol.id],
  });
  assert.equal(await findNoticeByReq(carol.id, reqExtOnly), undefined);

  // --- Losing PR access (private project eviction) deletes multi-RDB/RDB PR notices even while keeping RDB access ---
  assert.ok(await findNoticeByReq(bob.id, reqMulti));
  await f.invoke(owner, "projects.changeMember", {
    projectId: priv.projectId,
    userId: bob.id,
    role: null,
  });
  assert.equal(await findNoticeByReq(bob.id, reqMulti), undefined);
  assert.equal(await findNoticeByReq(bob.id, reqExtOnly), undefined);
  assert.equal(await findNoticeByReq(bob.id, reqPubExt), undefined);
  await f.invoke(owner, "projects.addMembers", {
    projectId: priv.projectId,
    memberIds: [bob.id],
  });
  assert.equal(await findNoticeByReq(bob.id, reqMulti), undefined);

  // --- External RDB included_schemas removal deletes/prunes excluded schema targets & does not resurrect ---
  const reqSchemaTest = postId();
  await f.invoke(owner, "pullRequest.addDataChanges", {
    pullRequestId: pullId,
    requestId: reqSchemaTest,
    expectedDataVersion: 6,
    dataChanges: [
      externalInsertChange({
        rdbId: extPrivId,
        recordedBy: owner.id,
        schemaName: "sales",
        tableName: "orders",
        relationOid: ordersOid,
        id: 504,
        label: "SchemaExclusionTest",
      }),
    ],
  });
  const aliceSchemaNotice = await findNoticeByReq(alice.id, reqSchemaTest);
  assert.ok(aliceSchemaNotice);

  wsAlice.clear();
  await f.invoke(owner, "rdb.update", {
    rdbId: extPrivId,
    included_schemas: ["public"],
  });
  await wsAlice.waitFor((e) => e.type === "notification.updated");
  assert.equal(await findNoticeByReq(alice.id, reqSchemaTest), undefined);
  await assert.rejects(
    f.invoke(alice, "notification.get", { id: aliceSchemaNotice.id }),
    { code: "not_found", status: 404 },
  );
  // Re-include "sales" -> old notice does NOT resurrect!
  await f.invoke(owner, "rdb.update", {
    rdbId: extPrivId,
    included_schemas: ["sales", "public"],
  });
  assert.equal(await findNoticeByReq(alice.id, reqSchemaTest), undefined);
});

test("concurrent markRead overlapping with built-in RDB and private project revocations commits without deadlock (40P01)", async (t) => {
  const f = await setupEnv(t);
  const { db, registry, workspaceId, owner, alice, bob } = f;

  const priv = await f.createProject({
    name: "LockProject",
    identifier: "LCK",
    visibility: "private",
    memberList: [owner, alice, bob],
  });
  await db.insert(builtinRdbMembers).values([{ memberId: alice.id }]);
  await f.invoke(owner, "rdb.update", {
    rdbId: workspaceId,
    visibility: "private",
    display_name: "LockDB",
    require_review: true,
  });

  const tableThread = await f.invoke(owner, "thread.create", {
    data_channel: { rdb: workspaceId, schema: "public", table: "items" },
    visibility: "public",
    body: `Lock test table [@Alice](member://${alice.id})`,
  });
  const aliceTableNotice = (await f.list(alice)).find(
    (n) => n.thread.id === tableThread.id,
  );
  assert.ok(aliceTableNotice);

  const privThread = await f.invoke(owner, "thread.create", {
    channelId: priv.channelId,
    visibility: "public",
    body: `Lock test project [@Bob](member://${bob.id})`,
  });
  const bobProjNotice = (await f.list(bob)).find(
    (n) => n.thread.id === privThread.id,
  );
  assert.ok(bobProjNotice);

  // Helper that holds the notification row lock in markRead right before ctx.emit,
  // while the revocation command runs concurrently.
  async function crossWithMarkRead(who, noticeId, revokeCommand, revokeArgs) {
    const locked = Promise.withResolvers();
    const markReadTx = db.transaction(async (tx) => {
      await tx.execute(sql`set local statement_timeout='10s'`);
      const actor = { workspaceId, memberId: who.id, role: "member" };
      const ctx = context(tx, actor);
      return registry.commands.get("notification.markRead").run(
        { ids: [noticeId] },
        {
          ...ctx,
          emit: async (...args) => {
            locked.resolve();
            await delay(300);
            return ctx.emit(...args);
          },
        },
      );
    });
    markReadTx.catch(locked.reject);

    await locked.promise;
    const revokeTx = db.transaction(async (tx) => {
      await tx.execute(sql`set local statement_timeout='10s'`);
      const actor = { workspaceId, memberId: owner.id, role: "owner" };
      return registry.commands
        .get(revokeCommand)
        .run(revokeArgs, context(tx, actor));
    });

    const results = await Promise.allSettled([markReadTx, revokeTx]);
    for (const r of results)
      assert.equal(
        r.status,
        "fulfilled",
        String(r.reason?.cause?.code ?? r.reason?.code ?? r.reason),
      );
  }

  // 1. Built-in RDB removeMember vs notification.markRead (workspaces lock vs notifications lock)
  await crossWithMarkRead(alice, aliceTableNotice.id, "rdb.removeMember", {
    rdbId: workspaceId,
    memberId: alice.id,
  });
  assert.equal(
    (await f.dbNotesFor(alice.id)).some((r) => r.id === aliceTableNotice.id),
    false,
  );

  // 2. Built-in RDB public->private vs notification.markRead on non-participant's notice
  await f.invoke(owner, "rdb.update", {
    rdbId: workspaceId,
    visibility: "public",
  });
  const tableThread2 = await f.invoke(owner, "thread.create", {
    data_channel: { rdb: workspaceId, schema: "public", table: "items" },
    visibility: "public",
    body: `Lock test visibility [@Bob](member://${bob.id})`,
  });
  const bobTableNotice = (await f.list(bob)).find(
    (n) => n.thread.id === tableThread2.id,
  );
  assert.ok(bobTableNotice);
  await crossWithMarkRead(bob, bobTableNotice.id, "rdb.update", {
    rdbId: workspaceId,
    visibility: "private",
  });
  assert.equal(
    (await f.dbNotesFor(bob.id)).some((r) => r.id === bobTableNotice.id),
    false,
  );

  // 3. Private project eviction vs notification.markRead
  await crossWithMarkRead(bob, bobProjNotice.id, "projects.changeMember", {
    projectId: priv.projectId,
    userId: bob.id,
    role: null,
  });
  assert.equal(
    (await f.dbNotesFor(bob.id)).some((r) => r.id === bobProjNotice.id),
    false,
  );
});

test("workspace ownership transfer revokes former owner's private Built-in RDB notifications when not an explicit RDB member", async (t) => {
  const f = await setupEnv(t);
  const { db, workspaceId, owner, alice, secret } = f;
  const transferPassword = "TransferPassword123!";
  const state = {
    origin: f.transport.origin,
    address: "127.0.0.1",
    headers: new Headers(),
    responseHeaders: new Headers(),
    secret,
    setupCode: "",
  };
  const created = await db.transaction((tx) =>
    auth(tx, state).api.signUpEmail({
      headers: state.headers,
      body: {
        email: "former-owner@example.test",
        name: "FormerOwner",
        password: transferPassword,
      },
      returnHeaders: true,
    }),
  );
  const cookie = created.headers
    .getSetCookie()
    .find((c) => c.includes("session_token="))
    .split(";")[0];
  const formerOwner = {
    id: created.response.user.id,
    state: { ...state, headers: new Headers({ cookie }) },
  };
  await db
    .update(members)
    .set({ role: "admin" })
    .where(eq(members.id, owner.id));
  await db
    .insert(members)
    .values({ id: formerOwner.id, workspaceId, role: "owner" });

  // Make Built-in RDB private with alice as explicit member, formerOwner only via workspace owner role.
  await db.insert(builtinRdbMembers).values({ memberId: alice.id });
  await f.invoke(formerOwner, "rdb.update", {
    rdbId: workspaceId,
    visibility: "private",
    display_name: "OwnerVault",
    require_review: true,
  });

  // Alice mentions formerOwner in Built-in RDB table channel.
  const tablePost = await f.invoke(alice, "thread.create", {
    data_channel: { rdb: workspaceId, schema: "public", table: "items" },
    visibility: "public",
    body: `Ping former owner [@FormerOwner](member://${formerOwner.id})`,
  });
  const priorNotice = (await f.list(formerOwner)).find(
    (n) => n.thread.id === tablePost.id,
  );
  assert.ok(priorNotice);

  const wsFormer = await openSocket(
    f.transport.origin,
    formerOwner.state.headers.get("cookie"),
  );
  t.after(() => wsFormer.close());

  // Transfer workspace ownership to alice -> formerOwner loses private Built-in RDB access.
  await f.invoke(formerOwner, "workspace.transferOwnership", {
    memberId: alice.id,
    password: transferPassword,
  });
  await wsFormer.waitFor(
    (e) => e.type === "rdb.accessRevoked" && e.payload.rdbId === workspaceId,
  );
  assert.equal(
    (await f.dbNotesFor(formerOwner.id)).some((r) => r.id === priorNotice.id),
    false,
  );
  await assert.rejects(
    f.invoke(formerOwner, "notification.get", { id: priorNotice.id }),
    { code: "not_found", status: 404 },
  );

  // Re-adding formerOwner to Built-in RDB does NOT resurrect the old notice.
  await f.invoke(alice, "rdb.addMembers", {
    rdbId: workspaceId,
    memberIds: [formerOwner.id],
  });
  assert.equal(
    (await f.list(formerOwner)).some((n) => n.id === priorNotice.id),
    false,
  );
});
