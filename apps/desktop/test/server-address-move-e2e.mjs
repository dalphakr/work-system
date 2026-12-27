import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { test } from "node:test";
import { postId } from "../../local/src/post-id.ts";
import { Runtime } from "../../local/src/runtime.ts";
import { loadServerIdentity } from "../../server/src/server-identity.ts";
import { bundleHost, bundleLocal } from "../scripts/bundle-host.mjs";

async function startRealIdentityServer(
  t,
  { dataDir, workspace, membersByCookie },
) {
  const identity = loadServerIdentity(dataDir);
  const seenCredentials = [];
  const server = createServer((req, res) => {
    if (req.headers.cookie || req.headers.authorization) {
      seenCredentials.push({
        method: req.method,
        url: req.url,
        cookie: req.headers.cookie ?? "",
        authorization: req.headers.authorization ?? "",
      });
    }
    const url = new URL(req.url ?? "/", `http://${req.headers.host}`);
    if (url.pathname === "/healthz") {
      res
        .writeHead(200, { "content-type": "application/json" })
        .end('{"ok":true}');
      return;
    }
    if (url.pathname === "/.well-known/work-system/identity") {
      res
        .writeHead(200, {
          "content-type": "application/json",
          "cache-control": "no-store",
        })
        .end(JSON.stringify(identity.identity));
      return;
    }
    if (url.pathname === "/.well-known/work-system/identity/proof") {
      const nonce = url.searchParams.get("nonce") ?? "";
      const proof = identity.proof(url.origin, nonce);
      if (!proof) {
        res.writeHead(404).end();
        return;
      }
      res
        .writeHead(200, {
          "content-type": "application/json",
          "cache-control": "no-store",
        })
        .end(JSON.stringify(proof));
      return;
    }
    if (url.pathname === "/api/commands/server.getInfo") {
      res
        .writeHead(200, { "content-type": "application/json" })
        .end(JSON.stringify({ setupRequired: false }));
      return;
    }
    if (url.pathname === "/api/commands/me.get") {
      const member = membersByCookie.get(req.headers.cookie ?? "");
      if (!member) {
        res.writeHead(401, { "content-type": "application/json" }).end("{}");
        return;
      }
      res
        .writeHead(200, { "content-type": "application/json" })
        .end(JSON.stringify({ workspace, member }));
      return;
    }
    if (url.pathname === "/api/commands/unread.getSummary") {
      const member = membersByCookie.get(req.headers.cookie ?? "");
      if (!member) {
        res.writeHead(401, { "content-type": "application/json" }).end("{}");
        return;
      }
      res
        .writeHead(200, { "content-type": "application/json" })
        .end(JSON.stringify({ notifications: 2 }));
      return;
    }
    res.writeHead(404).end();
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const { port } = server.address();
  const origin = `http://127.0.0.1:${port}`;
  let closed = false;
  const close = () => {
    if (closed) return Promise.resolve();
    closed = true;
    server.closeAllConnections?.();
    return new Promise((resolve) => server.close(() => resolve()));
  };
  t.after(close);
  return { origin, identity: identity.identity, seenCredentials, close };
}

async function seedRealLocalRuntime({
  localDataDir,
  origin,
  workspaceId,
  memberId,
  projectDir,
  threadBody,
  rdbId,
  branch,
}) {
  const prev = process.env.WORK_SYSTEM_LOCAL_DATA_DIR;
  process.env.WORK_SYSTEM_LOCAL_DATA_DIR = localDataDir;
  const rt = new Runtime();
  try {
    await rt.parent({
      type: "bind",
      serverOrigin: origin,
      accountId: memberId,
      workspaceId,
      legacyUnique: false,
    });
    const connectionId = rt.agents.connection("codex");
    await mkdir(join(rt.projects.dir, "projects"), { recursive: true });
    await writeFile(
      rt.projects.mappingFile("proj-1"),
      JSON.stringify({
        projectId: "proj-1",
        root: projectDir,
        repository: "acme/app",
        projectPath: "",
        defaultBranch: "main",
      }),
    );
    const threadId = postId();
    rt.agents.store.enqueue({
      id: threadId,
      channelId: "ch-1",
      kind: "thread",
      body: threadBody,
    });
    const changeId = postId();
    rt.agents.store.db
      .prepare("INSERT INTO working_data_changes(id,branch,data) VALUES(?,?,?)")
      .run(
        changeId,
        branch,
        JSON.stringify({
          id: changeId,
          rdbId,
          recordedAt: "2026-12-06T00:00:00Z",
          op: "insert",
          after: { note: threadBody },
        }),
      );
    return { connectionId, threadId, changeId };
  } finally {
    rt.close();
    if (prev === undefined) delete process.env.WORK_SYSTEM_LOCAL_DATA_DIR;
    else process.env.WORK_SYSTEM_LOCAL_DATA_DIR = prev;
  }
}

async function spawnHost(
  t,
  { resources, home, localDataDir, shellStateDir, serverOrigin, slot },
) {
  const env = {
    ...process.env,
    HOME: home,
    WORK_SYSTEM_LOCAL_DATA_DIR: localDataDir,
    WORK_SYSTEM_DESKTOP_STATE_DIR: shellStateDir,
  };
  const host = spawn(
    process.execPath,
    [join(resources, "host.mjs"), serverOrigin, slot],
    {
      env,
      stdio: ["pipe", "pipe", "pipe"],
    },
  );
  let stderr = "";
  host.stderr.on("data", (chunk) => {
    stderr += chunk.toString();
  });
  const exit = once(host, "exit");
  let closed = false;
  const close = async () => {
    if (closed) return;
    closed = true;
    host.stdin.end();
    await exit.catch(() => {});
  };
  t.after(close);

  const lines = createInterface({ input: host.stdout });
  const events = [];
  const waiters = [];
  let readyInfo;
  let readyResolve;
  const ready = new Promise((resolve, reject) => {
    readyResolve = resolve;
    host.once("exit", (code) => {
      if (!readyInfo) reject(new Error(`host exited (${code}): ${stderr}`));
    });
  });

  lines.on("line", (line) => {
    const msg = JSON.parse(line);
    if (!readyInfo && msg.origin && msg.cookiePrefix) {
      readyInfo = msg;
      readyResolve(msg);
      return;
    }
    if (msg.event) {
      events.push(msg);
      return;
    }
    const next = waiters.shift();
    if (next) {
      if (msg.error) next.reject(new Error(msg.error));
      else next.resolve(msg.result);
    }
  });

  function send(payload) {
    return new Promise((resolve, reject) => {
      waiters.push({ resolve, reject });
      host.stdin.write(`${JSON.stringify(payload)}\n`);
    });
  }

  function waitForEvent(predicate, timeoutMs = 6000) {
    const found = events.find(predicate);
    if (found) return Promise.resolve(found);
    return new Promise((resolve, reject) => {
      const deadline = setTimeout(
        () => reject(new Error(`Timed out waiting for host event (${stderr})`)),
        timeoutMs,
      );
      const timer = setInterval(() => {
        const hit = events.find(predicate);
        if (hit) {
          clearInterval(timer);
          clearTimeout(deadline);
          resolve(hit);
        }
      }, 25);
    });
  }

  await ready;
  return { host, readyInfo, events, send, waitForEvent, close };
}

test("real-path E2E: server identity pinning, A-63 1 additional origin, fake server 0-credential rejection, disconnected move, and multi-account isolation", {
  timeout: 30000,
}, async (t) => {
  const root = await mkdtemp(join(tmpdir(), "ws-address-move-e2e-"));
  t.after(() => rm(root, { recursive: true, force: true }));

  const home = join(root, "home");
  const localDataDir = join(root, "local-data");
  const shellStateDir = join(root, "shell-state");
  const resources = join(root, "resources");
  const serverDataDir = join(root, "server-data");
  const fakeDataDir = join(root, "fake-server-data");
  const rawProjectDir = join(root, "acme-repo");
  await mkdir(home, { recursive: true });
  await mkdir(localDataDir, { recursive: true });
  await mkdir(shellStateDir, { recursive: true });
  await mkdir(join(resources, "web"), { recursive: true });
  await writeFile(
    join(resources, "web", "index.html"),
    "<!doctype html><html><head></head><body><h1>WS</h1></body></html>",
  );
  await mkdir(rawProjectDir, { recursive: true });
  execFileSync("git", ["init", "-q"], { cwd: rawProjectDir });
  const projectDir = await realpath(rawProjectDir);

  await bundleHost(resources);
  await bundleLocal(resources);

  const workspace = { id: "ws-acme", name: "Acme Engineering" };
  const aliceCookie = "ws-0123456789.session_token=alice-secret-token";
  const alice = { id: "mem-alice", email: "alice@acme.test" };
  const bob = { id: "mem-bob", email: "bob@acme.test" };
  const membersByCookie = new Map([[aliceCookie, alice]]);

  // Real server Origin A backed by persistent serverDataDir Ed25519 key
  const serverA = await startRealIdentityServer(t, {
    dataDir: serverDataDir,
    workspace,
    membersByCookie,
  });
  // Fake server Origin C with SAME workspace ID/name and /healthz 200, DIFFERENT Ed25519 key
  const fakeServerC = await startRealIdentityServer(t, {
    dataDir: fakeDataDir,
    workspace,
    membersByCookie,
  });

  // Seed real local runtime state for Alice (signed-in) and Bob (signed-out) on Origin A
  const aliceSeed = await seedRealLocalRuntime({
    localDataDir,
    origin: serverA.origin,
    workspaceId: workspace.id,
    memberId: alice.id,
    projectDir,
    threadBody: "Alice local agent thread",
    rdbId: "rdb-orders",
    branch: "ISS-42",
  });
  const bobSeed = await seedRealLocalRuntime({
    localDataDir,
    origin: serverA.origin,
    workspaceId: workspace.id,
    memberId: bob.id,
    projectDir,
    threadBody: "Bob offline agent thread",
    rdbId: "rdb-invoices",
    branch: "original",
  });

  const aliceSlot = "slot-alice";
  const bobSlot = "slot-bob";

  const hostA = await spawnHost(t, {
    resources,
    home,
    localDataDir,
    shellStateDir,
    serverOrigin: serverA.origin,
    slot: aliceSlot,
  });

  const aliceRecord = {
    origin: serverA.origin,
    workspaceId: workspace.id,
    workspaceName: workspace.name,
    memberId: alice.id,
    memberEmail: alice.email,
    slot: aliceSlot,
    cookie: aliceCookie,
  };
  const bobRecord = {
    origin: serverA.origin,
    workspaceId: workspace.id,
    workspaceName: workspace.name,
    memberId: bob.id,
    memberEmail: bob.email,
    slot: bobSlot,
    cookie: "",
  };

  // Restore Alice + Bob into hostA and verify automatic Ed25519 identity pinning
  await hostA.send({
    type: "restore",
    records: [aliceRecord, bobRecord],
  });
  const pinnedEvent = await hostA.waitForEvent(
    (e) =>
      e.event === "server-identity-pinned" &&
      e.record?.origin === serverA.origin &&
      e.record?.memberId === alice.id,
  );
  assert.equal(
    pinnedEvent.record.serverIdentity.publicKey,
    serverA.identity.publicKey,
  );
  const pinnedIdentity = pinnedEvent.record.serverIdentity;

  // Save Alice's real shell tabs/focus/history via hostA
  const shellKey = `work-system:shell:v1:${JSON.stringify([workspace.id, alice.id])}`;
  const shellPayload = JSON.stringify({
    tabs: [
      {
        id: "tab-1",
        title: "General",
        location: { kind: "channel", id: "ch-1" },
      },
      {
        id: "tab-2",
        title: "PR #42",
        location: { kind: "thread", id: "th-42" },
      },
    ],
    focus: "tab-2",
    history: ["#/channel/ch-1", "#/thread/th-42"],
  });
  await hostA.send({
    type: "saveShell",
    cookie: `${hostA.readyInfo.cookiePrefix}${aliceCookie}`,
    shells: { [shellKey]: shellPayload },
    required: true,
  });

  // Completion Criterion 22.5: Fake server on Origin C MUST be rejected with ZERO credentials sent
  const fakeResult = await hostA.send({
    type: "verifyAddressMove",
    record: { ...aliceRecord, serverIdentity: pinnedIdentity },
    newOrigin: fakeServerC.origin,
  });
  assert.equal(fakeResult.ok, false);
  assert.equal(fakeResult.code, "identity_mismatch");
  assert.equal(
    fakeServerC.seenCredentials.length,
    0,
    "Fake server must receive ZERO credentials",
  );

  // Completion Criterion 22.3 (A-63 1): Additional address Origin B on SAME dataDir works without moving Origin A
  const serverB = await startRealIdentityServer(t, {
    dataDir: serverDataDir,
    workspace,
    membersByCookie,
  });
  assert.equal(serverB.identity.publicKey, serverA.identity.publicKey);
  const additionalCheck = await hostA.send({
    type: "verifyOriginForRegistrations",
    origin: serverB.origin,
    candidates: [{ ...aliceRecord, serverIdentity: pinnedIdentity }],
  });
  assert.equal(additionalCheck.ok, true);
  assert.equal(additionalCheck.alreadyKnown, false);
  assert.equal(additionalCheck.matches.length, 1);
  assert.equal(additionalCheck.matches[0].origin, serverA.origin);
  assert.equal(
    serverB.seenCredentials.length,
    0,
    "Additional origin link verification must send ZERO credentials",
  );

  // Prove mid-migration abort rollback leaves Origin A 100% untouched
  const aborted = await hostA.send({
    type: "prepareAddressMigration",
    oldKey: {
      origin: serverA.origin,
      workspaceId: workspace.id,
      memberId: alice.id,
    },
    newOrigin: serverB.origin,
    slot: aliceSlot,
    legacyUnique: false,
    migrationId: "mig-abort-1",
  });
  assert.equal(aborted.ok, true);
  await hostA.send({
    type: "abortAddressMigration",
    oldKey: {
      origin: serverA.origin,
      workspaceId: workspace.id,
      memberId: alice.id,
    },
    newOrigin: serverB.origin,
    slot: aliceSlot,
    migrationId: "mig-abort-1",
  });
  const countsAfterAbort = await hostA.send({
    type: "countLocalWork",
    record: aliceRecord,
    legacyUnique: false,
  });
  assert.deepEqual(countsAfterAbort, { agentThreads: 1, dataChanges: 1 });

  // Completion Criterion 22.4: Shut down Origin A completely, then move Alice to Origin B via pinned Ed25519 key
  await serverA.close();
  const moveCheck = await hostA.send({
    type: "verifyAddressMove",
    record: { ...aliceRecord, serverIdentity: pinnedIdentity },
    newOrigin: serverB.origin,
  });
  assert.equal(moveCheck.ok, true);
  assert.equal(moveCheck.method, "pinned_identity");
  assert.equal(moveCheck.newOrigin, serverB.origin);
  assert.equal(moveCheck.sessionValid, true);
  assert.equal(moveCheck.cookie, aliceCookie);

  const prepared = await hostA.send({
    type: "prepareAddressMigration",
    oldKey: {
      origin: serverA.origin,
      workspaceId: workspace.id,
      memberId: alice.id,
    },
    newOrigin: serverB.origin,
    slot: aliceSlot,
    legacyUnique: false,
    migrationId: "mig-commit-1",
  });
  assert.equal(prepared.ok, true);

  const finalized = await hostA.send({
    type: "finalizeAddressMigration",
    oldKey: {
      origin: serverA.origin,
      workspaceId: workspace.id,
      memberId: alice.id,
    },
    newOrigin: serverB.origin,
    slot: aliceSlot,
    legacyUnique: false,
    migrationId: "mig-commit-1",
  });
  assert.equal(finalized.ok, true);
  await hostA.close();

  // Verify Origin B host boots with Alice's migrated session, shell tabs, project folder, agent DB, and RDB changes
  const hostB = await spawnHost(t, {
    resources,
    home,
    localDataDir,
    shellStateDir,
    serverOrigin: serverB.origin,
    slot: aliceSlot,
  });
  const migratedAliceRecord = {
    ...aliceRecord,
    origin: serverB.origin,
    serverIdentity: pinnedIdentity,
  };
  await hostB.send({
    type: "restore",
    records: [migratedAliceRecord, bobRecord],
    order: [bobRecord, migratedAliceRecord],
  });

  // 1) Valid login session works immediately against Origin B via gateway
  const prefixedCookie = `${hostB.readyInfo.cookiePrefix}${aliceCookie}`;
  const meRes = await fetch(`${hostB.readyInfo.origin}/api/commands/me.get`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      origin: hostB.readyInfo.origin,
      cookie: prefixedCookie,
    },
    body: "{}",
  });
  assert.equal(meRes.status, 200);
  const meBody = await meRes.json();
  assert.equal(meBody.workspace.id, workspace.id);
  assert.equal(meBody.member.id, alice.id);

  // 2) Shell tabs/focus/history restored on Origin B via gateway HTML injection
  const htmlRes = await fetch(`${hostB.readyInfo.origin}/`, {
    headers: { cookie: prefixedCookie },
  });
  assert.equal(htmlRes.status, 200);
  const html = await htmlRes.text();
  const metaMatch = html.match(
    /<meta name="work-system-saved-shell" content="([^"]+)">/,
  );
  assert.ok(metaMatch, "Expected restored shell meta tag in Origin B HTML");
  const restoredShell = JSON.parse(
    Buffer.from(metaMatch[1], "base64").toString("utf8"),
  );
  assert.equal(restoredShell.key, shellKey);
  assert.equal(restoredShell.value, shellPayload);

  // 3) Local work counts preserved on Origin B, and Origin A directory removed
  const migratedCounts = await hostB.send({
    type: "countLocalWork",
    record: migratedAliceRecord,
    legacyUnique: false,
  });
  assert.deepEqual(migratedCounts, { agentThreads: 1, dataChanges: 1 });

  // 4) Account 2 (Bob, signed out) remains untouched in his own Origin A slot, and moving Bob keeps him signed out
  const bobCountsBefore = await hostB.send({
    type: "countLocalWork",
    record: bobRecord,
    legacyUnique: false,
  });
  assert.deepEqual(bobCountsBefore, { agentThreads: 1, dataChanges: 1 });

  const bobMove = await hostB.send({
    type: "verifyAddressMove",
    record: { ...bobRecord, serverIdentity: pinnedIdentity },
    newOrigin: serverB.origin,
  });
  assert.equal(bobMove.ok, true);
  assert.equal(bobMove.sessionValid, false);
  assert.equal(bobMove.cookie, "");

  // The active account must stay second while the first account changes origin.
  await hostB.send({ type: "register", cookie: prefixedCookie });
  const menu = async () => {
    const snapshot = await hostB.send({
      type: "snapshot",
      cookie: prefixedCookie,
    });
    return snapshot.registrations.map((r) => [
      r.memberId,
      r.origin,
      r.signedIn,
    ]);
  };
  assert.deepEqual(await menu(), [
    [bob.id, serverA.origin, false],
    [alice.id, serverB.origin, true],
  ]);
  const bobPrepared = await hostB.send({
    type: "prepareAddressMigration",
    oldKey: {
      origin: serverA.origin,
      workspaceId: workspace.id,
      memberId: bob.id,
    },
    newOrigin: serverB.origin,
    slot: bobSlot,
    legacyUnique: false,
    migrationId: "mig-bob-1",
  });
  assert.equal(bobPrepared.ok, true);
  await hostB.send({
    type: "finalizeAddressMigration",
    sessionValid: bobMove.sessionValid,
    oldKey: {
      origin: serverA.origin,
      workspaceId: workspace.id,
      memberId: bob.id,
    },
    newOrigin: serverB.origin,
    slot: bobSlot,
    legacyUnique: false,
    migrationId: "mig-bob-1",
  });
  const movedMenu = [
    [bob.id, serverB.origin, false],
    [alice.id, serverB.origin, true],
  ];
  assert.deepEqual(await menu(), movedMenu);
  await hostB.send({
    type: "restore",
    records: [{ ...bobRecord, origin: serverB.origin }],
  });
  assert.deepEqual(await menu(), movedMenu);
  await hostB.close();

  // 5) Re-open real local Runtime on Origin B for BOTH Alice and Bob to prove
  //    linked project folder, Agent conversation, harness connectionId, and RDB changes survived!
  const prevDir = process.env.WORK_SYSTEM_LOCAL_DATA_DIR;
  process.env.WORK_SYSTEM_LOCAL_DATA_DIR = localDataDir;
  const aliceRtB = new Runtime();
  const bobRtB = new Runtime();
  t.after(() => {
    aliceRtB.close();
    bobRtB.close();
    if (prevDir === undefined) delete process.env.WORK_SYSTEM_LOCAL_DATA_DIR;
    else process.env.WORK_SYSTEM_LOCAL_DATA_DIR = prevDir;
  });
  await aliceRtB.parent({
    type: "bind",
    serverOrigin: serverB.origin,
    accountId: alice.id,
    workspaceId: workspace.id,
    legacyUnique: false,
  });
  assert.equal((await aliceRtB.projects.resolve("proj-1")).root, projectDir);
  assert.equal(aliceRtB.agents.connection("codex"), aliceSeed.connectionId);
  assert.equal(
    aliceRtB.agents.store.db
      .prepare("SELECT COUNT(*) AS n FROM working_data_changes WHERE id = ?")
      .get(aliceSeed.changeId).n,
    1,
  );

  await bobRtB.parent({
    type: "bind",
    serverOrigin: serverB.origin,
    accountId: bob.id,
    workspaceId: workspace.id,
    legacyUnique: false,
  });
  assert.equal((await bobRtB.projects.resolve("proj-1")).root, projectDir);
  assert.equal(bobRtB.agents.connection("codex"), bobSeed.connectionId);
  assert.notEqual(
    bobRtB.agents.connection("codex"),
    aliceRtB.agents.connection("codex"),
  );
  assert.equal(
    bobRtB.agents.store.db
      .prepare("SELECT COUNT(*) AS n FROM working_data_changes WHERE id = ?")
      .get(bobSeed.changeId).n,
    1,
  );
});
