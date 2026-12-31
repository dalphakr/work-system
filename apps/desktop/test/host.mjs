import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { DatabaseSync } from "node:sqlite";
import { after, before, test } from "node:test";
import { WebSocketServer } from "ws";
import { bundleHost, bundleLocal } from "../scripts/bundle-host.mjs";

const app = process.env.WORK_SYSTEM_TEST_INSTALLED_APP;
const node = app
  ? join(app, "Contents/MacOS/work-system-node")
  : process.execPath;
let resources;

// Build the immutable test runtime once. Each host gets a separate data directory.
before(
  async () => {
    if (app) {
      resources = join(app, "Contents/Resources/runtime");
      return;
    }
    resources = await mkdtemp(join(tmpdir(), "desktop runtime "));
    await bundleHost(resources);
    await mkdir(join(resources, "web"));
    await writeFile(join(resources, "web/index.html"), "<h1>Work System</h1>");
    await bundleLocal(resources);
  },
  { timeout: 20000 },
);

after(async () => {
  if (!app && resources) await rm(resources, { recursive: true, force: true });
});

const approvalUrl =
  "https://github.com/login/oauth/authorize?client_id=qa&state=test&code_challenge=qa&code_challenge_method=S256&redirect_uri=https%3A%2F%2Fworkspace.example%2Fgithub%2Fcallback";

async function sessionHost(t) {
  const dir = await mkdtemp(join(tmpdir(), "desktop session "));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const session = { active: false, meUnavailable: false };
  const receivedRunHeaders = new Map();
  const server = createServer((req, res) => {
    const command = req.url.split("/").pop();
    receivedRunHeaders.set(
      command,
      req.headers["x-work-system-run-harness"] ?? null,
    );
    res.setHeader("Content-Type", "application/json");
    if (command === "server.getInfo") return res.end('{"setupRequired":false}');
    if (
      [
        "projects.github.beginApp",
        "projects.github.beginInstallation",
      ].includes(command)
    ) {
      if (!session.active || req.headers.cookie !== "session=test")
        return res.writeHead(403).end("{}");
      return res.end(JSON.stringify(session.setupResult));
    }
    if (command === "projects.github.authorize" && session.active)
      return res.end(JSON.stringify({ url: approvalUrl }));
    if (command === "unread.getSummary" && session.active)
      return res.end('{"notifications":4}');
    if (command === "auth.signIn") {
      session.active = true;
      res.setHeader("set-cookie", "session=test; HttpOnly; Path=/");
    }
    if (command === "auth.signOut") session.active = false;
    if (command === "thread.list" && !session.active)
      return res.writeHead(401).end("{}");
    if (
      command === "pullRequest.generateDescription" &&
      session.active &&
      req.headers.cookie === "session=test" &&
      req.headers.accept === "application/x-ndjson"
    ) {
      res.setHeader("content-type", "application/x-ndjson; charset=utf-8");
      res.write('{"type":"text","text":"Draft"}\n');
      session.finishDescription = () =>
        res.end('{"type":"done","result":{"description":"Draft"}}\n');
      return;
    }
    if (command === "me.get") {
      if (session.holdPeer && req.headers.cookie === "session=peer") {
        session.holdPeer(res);
        return;
      }
      if (session.meUnavailable) return req.socket.destroy();
      if (req.headers.cookie !== "session=test" || !session.active)
        return res.writeHead(401).end("{}");
      return res.end(
        '{"member":{"id":"member-1","email":"member@example.test"},"workspace":{"id":"workspace-1","name":"Fixture"}}',
      );
    }
    res.end("{}");
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  const target = `http://127.0.0.1:${server.address().port}`;
  const host = spawn(node, [join(resources, "host.mjs"), target], {
    stdio: ["pipe", "pipe", "inherit"],
    env: {
      ...process.env,
      WORK_SYSTEM_LOCAL_DATA_DIR: join(dir, "data"),
      WORK_SYSTEM_DESKTOP_STATE_DIR: join(dir, "layouts"),
    },
  });
  const exit = once(host, "exit");
  t.after(async () => {
    host.stdin.end();
    await exit;
  });
  const lines = createInterface({ input: host.stdout })[Symbol.asyncIterator]();
  const events = [];
  const line = async () => {
    for (;;) {
      const { value, done } = await lines.next();
      if (done) throw Error("Host stopped before replying.");
      const item = JSON.parse(value);
      if (!item.event) return item;
      events.push(item);
    }
  };
  const ask = async (msg) => {
    host.stdin.write(`${JSON.stringify(msg)}\n`);
    return line();
  };
  const { origin, cookiePrefix } = await line();
  const post = (name, from, cookie = "", headers = {}) =>
    fetch(`${origin}/api/commands/${name}`, {
      method: "POST",
      headers: {
        origin: from,
        "content-type": "application/json",
        cookie,
        ...headers,
      },
      body: "{}",
    });
  return {
    session,
    receivedRunHeaders,
    cookiePrefix,
    target,
    origin,
    post,
    events,
    ask,
    dir,
  };
}

test("workspace cookies bind one sidecar and sign-out revokes it", {
  timeout: 20000,
}, async (t) => {
  const {
    session,
    receivedRunHeaders,
    target,
    origin,
    post,
    events,
    ask,
    dir,
  } = await sessionHost(t);
  const setupState = "a".repeat(43);
  const createUrl = `https://github.com/organizations/fixture/settings/apps/new?state=${setupState}`;
  const personalUrl = `https://github.com/settings/apps/new?state=${setupState}`;
  const installUrl = `https://github.com/apps/fixture/installations/new?state=${setupState}`;
  const manifest = JSON.stringify({ name: 'Fixture <&" App' });
  const shellResponse = await fetch(origin);
  const html = await shellResponse.text();
  const proxyPath = "/__desktop/plugin-proxy.html";
  assert.ok(
    html.includes(`name="work-system-plugin-proxy" content="${proxyPath}"`),
  );
  assert.ok(
    shellResponse.headers
      .get("content-security-policy")
      .split("; ")
      .includes(`frame-src ${origin}${proxyPath}`),
  );
  const proxy = await fetch(origin + proxyPath);
  assert.equal(proxy.status, 200);
  assert.ok(
    proxy.headers
      .get("content-security-policy")
      .split("; ")
      .includes("sandbox allow-scripts"),
  );
  assert.ok(
    (await proxy.text()).includes("ui/notifications/sandbox-proxy-ready"),
  );
  const navigation = await fetch(origin + proxyPath, {
    headers: { "sec-fetch-dest": "document" },
  });
  assert.equal(navigation.status, 403);
  for (const route of [
    "/invite/fixture.signature",
    "/invite/fixture.signature/",
    "/invite/cut%",
    "/reset/broken.token",
    "/reset/%E0%A4",
    "/projects/QA/files/docs/design.v1.md?ref=main#L2-L5",
    "/projects/QA/comments/docs/design.v1.md",
    "/projects/QA/local-changes/docs/design.v1.md",
    "/projects/QA/local-changes/docs/design.v1.md?threadId=0329e635-ef11-46a9-94fe-161a417c6039",
  ]) {
    for (const cache of ["default", "reload"]) {
      const response = await fetch(new URL(route, origin), { cache });
      assert.equal(response.status, 200, route);
      assert.match(response.headers.get("content-type"), /^text\/html/);
      assert.equal(await response.text(), html);
    }
  }
  assert.equal(
    (await fetch(new URL("/assets/absent-script.js", origin))).status,
    404,
  );
  const installedIndex = await readFile(
    join(resources, "web/index.html"),
    "utf8",
  );
  assert.equal(
    html
      .replace(
        `<meta name="work-system-server-origin" content="${target}">`,
        "",
      )
      .replace(
        `<meta name="work-system-plugin-proxy" content="${proxyPath}">`,
        "",
      ),
    installedIndex,
  );
  assert.ok((await ask({ type: "discover", cookie: "" })).error);
  assert.equal(
    (await post("auth.signIn", "https://other.invalid")).status,
    403,
  );
  const login = await post("auth.signIn", origin);
  const cookie = login.headers.getSetCookie()[0].split(";")[0];
  async function checkHarnessHeader(name, headers, expected) {
    const response = await post(name, origin, cookie, headers);
    assert.equal(response.status, 200);
    await response.json();
    assert.equal(receivedRunHeaders.get(name), expected, name);
  }
  const advertised = { "X-Work-System-Run-Harness": "work-system" };
  for (const name of [
    "agentRun.list",
    "agentRun.get",
    "agentRun.listQueued",
    "aiThread.getPromptSettings",
  ]) {
    await checkHarnessHeader(name, advertised, "work-system");
    await checkHarnessHeader(name, {}, null);
  }
  await checkHarnessHeader(
    "agentRun.list",
    { "X-Work-System-Run-Harness": "unknown" },
    null,
  );
  await checkHarnessHeader("agentRun.bind", advertised, null);
  const stream = await fetch(
    `${origin}/api/commands/pullRequest.generateDescription`,
    {
      method: "POST",
      headers: {
        origin,
        cookie,
        accept: "application/x-ndjson",
        "content-type": "application/json",
      },
      body: "{}",
    },
  );
  assert.equal(
    stream.headers.get("content-type"),
    "application/x-ndjson; charset=utf-8",
  );
  const reader = stream.body.pipeThrough(new TextDecoderStream()).getReader();
  assert.equal((await reader.read()).value, '{"type":"text","text":"Draft"}\n');
  session.finishDescription();
  assert.equal(
    (await reader.read()).value,
    '{"type":"done","result":{"description":"Draft"}}\n',
  );
  assert.deepEqual((await ask({ type: "identity", cookie })).result, {
    accountId: "member-1",
  });
  const { result: ready } = await ask({ type: "discover", cookie });
  assert.equal(ready.accountId, "member-1");
  const ping = () =>
    fetch(`${ready.baseUrl}/api/commands/local.ping`, {
      method: "POST",
      headers: {
        origin,
        authorization: `Bearer ${ready.token}`,
        "content-type": "application/json",
      },
      body: "{}",
    });
  assert.equal((await ping()).status, 200);
  // Going offline denies a new discovery but leaves the writer running.
  session.meUnavailable = true;
  assert.ok((await ask({ type: "discover", cookie })).error);
  assert.equal((await ping()).status, 200);
  session.meUnavailable = false;
  assert.equal(
    (await ask({ type: "discover", cookie })).result.token,
    ready.token,
  );
  // Without a name from the app, the local runtime would name the workspace
  // folder and its Codex project after a placeholder (04 7-1, 14-1).
  const folder = await fetch(
    `${ready.baseUrl}/api/commands/local.agent.workspaceFolder.get`,
    {
      method: "POST",
      headers: {
        origin,
        authorization: `Bearer ${ready.token}`,
        "content-type": "application/json",
      },
      body: "{}",
    },
  );
  assert.equal(folder.status, 200);
  assert.match((await folder.json()).path, /\/Work System\/Fixture$/);
  const picked = await ask({
    type: "folder",
    accountId: "member-1",
    path: dir,
    cookie,
  });
  assert.equal(typeof picked.result.grantId, "string");
  const invalidPath = join(dir, "private path.txt");
  await writeFile(invalidPath, "not executable", { mode: 0o600 });
  for (const type of ["claudeExecutable", "codexExecutable"]) {
    const picker = {
      type,
      cookie,
      accountId: ready.accountId,
      expectedToken: ready.token,
      path: invalidPath,
    };
    assert.ok((await ask({ ...picker, expectedToken: "stale" })).error);
    assert.ok((await ask({ ...picker, accountId: "another-member" })).error);
    assert.deepEqual(await ask(picker), {
      result: { ok: false, code: "invalid_executable" },
    });
    assert.deepEqual(await ask({ ...picker, path: process.execPath }), {
      result: { ok: true },
    });
  }
  const handoff = { type: "confirmGitHub", address: approvalUrl, cookie };
  assert.ok((await ask(handoff)).error);
  await (await post("projects.github.authorize", origin, cookie)).json();
  await ask({ type: "cancelGitHub" });
  assert.ok((await ask(handoff)).error);
  await (await post("projects.github.authorize", origin, cookie)).json();
  assert.ok((await ask({ ...handoff, cookie: "" })).error);
  await (await post("projects.github.authorize", origin, cookie)).json();
  assert.deepEqual((await ask(handoff)).result, {});
  assert.ok((await ask(handoff)).error);
  await (await post("projects.github.connect", origin, cookie)).json();
  const setupHandoff = (setup, address, session = cookie) =>
    ask({ type: "confirmGitHubApp", setup, address, cookie: session });
  const record = async (command, result) => {
    session.setupResult = result;
    const res = await post(command, origin, cookie);
    assert.equal(res.status, 200);
    await res.json();
  };
  const create = { url: createUrl, manifest };
  const install = { url: installUrl, state: setupState };
  for (const url of [
    approvalUrl,
    installUrl,
    createUrl.replace("github.com", "example.test"),
    personalUrl.replace("github.com", "example.test"),
    personalUrl.replace("https://", "http://"),
    personalUrl.replace("/new?", "/new/?"),
    personalUrl.replace(setupState, "short"),
    `${personalUrl}&extra=1`,
    `${personalUrl}#fragment`,
  ]) {
    await record("projects.github.beginApp", { ...create, url });
    assert.ok((await setupHandoff("create-app", url)).error);
  }
  const launch = async (kind, address) => {
    const { result, error } = await setupHandoff(kind, address);
    assert.ok(result, `${kind} ${address}: ${error}`);
    assert.match(result.ticket, /^[a-f0-9]{64}$/);
    return `${origin}/__desktop/github-app/${result.ticket}`;
  };
  for (const url of [createUrl, personalUrl]) {
    await record("projects.github.beginApp", { url, manifest });
    assert.ok((await ask({ ...handoff, address: url })).error);
    assert.ok((await setupHandoff("install", url)).error);
    assert.ok(
      (await setupHandoff("create-app", url, cookie.replace("=test", "=other")))
        .error,
    );
    assert.equal(
      (await post("projects.github.beginApp", "https://other.invalid", cookie))
        .status,
      403,
    );
    assert.ok(
      (
        await setupHandoff(
          "create-app",
          url.replace(setupState, "b".repeat(43)),
        )
      ).error,
    );
    const createPage = await launch("create-app", url);
    assert.ok((await setupHandoff("create-app", url)).error);
    assert.equal((await fetch(createPage, { method: "HEAD" })).status, 405);
    const form = await fetch(createPage);
    assert.equal(form.status, 200);
    assert.equal(form.headers.get("referrer-policy"), "no-referrer");
    assert.equal(form.headers.get("cache-control"), "no-store");
    assert.equal(form.headers.has("set-cookie"), false);
    const markup = await form.text();
    assert.ok(markup.includes(`<form method="post" action="${url}">`));
    const field = /name="manifest" value="([^"]*)"/.exec(markup)[1];
    assert.equal(
      field
        .replaceAll("&quot;", '"')
        .replaceAll("&lt;", "<")
        .replaceAll("&gt;", ">")
        .replaceAll("&amp;", "&"),
      manifest,
    );
    assert.match(markup, /document\.forms\[0\]\.submit\(\)/);
    assert.equal((await fetch(createPage)).status, 404);
  }
  await record("projects.github.beginInstallation", install);
  const installPage = await launch("install", installUrl);
  const redirect = await fetch(installPage, { redirect: "manual" });
  assert.equal(redirect.status, 303);
  assert.equal(redirect.headers.get("location"), installUrl);
  assert.equal((await fetch(installPage)).status, 404);
  await record("projects.github.beginInstallation", install);
  await ask({ type: "cancelGitHubApp" });
  assert.ok((await setupHandoff("install", installUrl)).error);
  await record("projects.github.beginApp", create);
  const revokePage = await launch("create-app", createUrl);
  const profile = (await ask({ type: "register", cookie })).result;
  assert.equal(profile.origin, target);
  let snapshot;
  for (let i = 0; i < 40; i++) {
    snapshot = (await ask({ type: "snapshot", cookie })).result;
    if (snapshot?.registrations[0]?.notifications === 4) break;
    await new Promise((r) => setTimeout(r, 25));
  }
  assert.deepEqual(snapshot.active, {
    origin: target,
    workspaceId: "workspace-1",
    memberId: "member-1",
  });
  assert.deepEqual(
    snapshot.registrations.map((row) => row.notifications),
    [4],
  );
  assert.ok(events.some((e) => e.event === "github-connected"));
  assert.equal((await post("auth.signOut", origin, cookie)).status, 200);
  assert.equal((await fetch(revokePage)).status, 404);
  assert.ok((await ask({ type: "discover", cookie })).error);
  await assert.rejects(ping);
  assert.equal((await ask({ type: "snapshot", cookie })).result, null);
  assert.ok(
    events.some((e) => e.event === "ended" && e.record.memberId === "member-1"),
  );
  const relogin = await post("auth.signIn", origin);
  const nextCookie = relogin.headers.getSetCookie()[0].split(";")[0];
  const next = (await ask({ type: "discover", cookie: nextCookie })).result;
  assert.notEqual(next.token, ready.token);
  // A session revoked elsewhere stops the runtime after a rejected request.
  session.active = false;
  assert.equal((await post("thread.list", origin, nextCookie)).status, 401);
  for (let attempt = 0; ; attempt++) {
    const stopped = await fetch(`${next.baseUrl}/api/commands/local.ping`, {
      method: "POST",
      headers: {
        origin,
        authorization: `Bearer ${next.token}`,
        "content-type": "application/json",
      },
      body: "{}",
    }).then(
      () => false,
      () => true,
    );
    if (stopped) break;
    assert.ok(attempt < 50, "The revoked runtime is still running.");
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  session.active = true;
  const restored = (await ask({ type: "discover", cookie: nextCookie })).result;
  assert.ok(restored.token);
  assert.notEqual(restored.token, next.token);
});

test("removing a device registration preserves a signed-in peer's local work", {
  timeout: 20000,
}, async (t) => {
  const { target, origin, post, ask, dir } = await sessionHost(t);
  const login = await post("auth.signIn", origin);
  const cookie = login.headers.getSetCookie()[0].split(";")[0];
  const { result: ready } = await ask({ type: "discover", cookie });
  // Removing a device registration must never discard a signed-in peer's state.
  const selected = (await ask({ type: "register", cookie })).result;
  const other = {
    ...selected,
    origin: "https://fixture.invalid",
    slot: "other",
    cookie: "",
  };
  const directory = (record) =>
    join(
      dir,
      "data",
      createHash("sha256")
        .update(
          JSON.stringify([record.origin, record.workspaceId, record.memberId]),
        )
        .digest("hex"),
    );
  const request = (type, record, expectedCounts) =>
    ask({ type, record, expectedCounts, legacyUnique: true });
  const count = (record) => request("countLocalWork", record);
  const remove = (record, expectedCounts) =>
    request("removeIfUnchanged", record, expectedCounts);
  const zero = { agentThreads: 0, dataChanges: 0 };
  assert.deepEqual((await count(selected)).result, zero);
  await mkdir(directory(other));
  const peer = new DatabaseSync(join(directory(other), "private.sqlite"));
  peer.exec("CREATE TABLE outbox(id TEXT, data TEXT, synced INTEGER)");
  peer
    .prepare("INSERT INTO outbox VALUES(?,?,0)")
    .run("private", JSON.stringify({ kind: "thread" }));
  peer.close();
  assert.deepEqual((await count(other)).result, {
    agentThreads: 1,
    dataChanges: 0,
  });

  const activeDb = new DatabaseSync(
    join(directory(selected), "private.sqlite"),
  );
  activeDb
    .prepare("INSERT INTO working_data_changes(id,branch,data) VALUES(?,?,?)")
    .run(
      "change",
      "main",
      JSON.stringify({
        rdbId: "test",
        recordedAt: "2026-01-02T00:00:00Z",
        op: "insert",
      }),
    );
  activeDb.close();
  const changed = { agentThreads: 0, dataChanges: 1 };
  assert.deepEqual((await remove(selected, zero)).result, {
    removed: false,
    counts: changed,
  });
  assert.equal(
    (await ask({ type: "discover", cookie })).result.token,
    ready.token,
  );
  assert.equal((await post("me.get", origin, cookie)).status, 200);

  const broken = { ...other, workspaceId: "damaged" };
  await mkdir(directory(broken));
  await writeFile(
    join(directory(broken), "private.sqlite"),
    "unreadable fixture",
  );
  assert.ok((await count(broken)).error);
  assert.ok((await remove(broken, zero)).error);
  assert.equal(
    await readFile(join(directory(broken), "private.sqlite"), "utf8"),
    "unreadable fixture",
  );
  assert.equal(
    (await ask({ type: "snapshot", cookie })).result.active.origin,
    target,
  );
  assert.equal((await post("me.get", origin, cookie)).status, 200);
  assert.equal((await remove(selected, changed)).result.removed, true);
  assert.equal((await post("me.get", origin, cookie)).status, 401);
  assert.deepEqual((await count(selected)).result, zero);
  assert.deepEqual((await count(other)).result, {
    agentThreads: 1,
    dataChanges: 0,
  });
});

test("host reports renamed workspaces on connect, restore, and workspace.updated", {
  timeout: 20000,
}, async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "desktop rename "));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const workspaceNames = new Map([
    [
      "session=active",
      { id: "workspace-1", memberId: "member-1", name: "Current Name" },
    ],
    [
      "session=peer",
      { id: "workspace-2", memberId: "member-2", name: "New Peer" },
    ],
  ]);
  const sockets = new Map();
  const socketServer = new WebSocketServer({ noServer: true });
  const server = createServer((req, res) => {
    const command = req.url.split("/").pop();
    res.setHeader("Content-Type", "application/json");
    if (command === "server.getInfo") return res.end('{"setupRequired":false}');
    if (command === "auth.signIn") {
      res.setHeader("set-cookie", "session=active; HttpOnly; Path=/");
      return res.end("{}");
    }
    const user = workspaceNames.get(req.headers.cookie);
    if (!user) return res.writeHead(401).end("{}");
    if (command === "me.get") {
      return res.end(
        JSON.stringify({
          member: { id: user.memberId, email: `${user.memberId}@example.test` },
          workspace: { id: user.id, name: user.name },
        }),
      );
    }
    if (command === "unread.getSummary") return res.end('{"notifications":0}');
    res.end("{}");
  });
  server.on("upgrade", (req, conn, head) => {
    const cookie = req.headers.cookie;
    if (!workspaceNames.has(cookie)) return conn.destroy();
    socketServer.handleUpgrade(req, conn, head, (ws) =>
      sockets.set(cookie, ws),
    );
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => {
    for (const ws of socketServer.clients) ws.terminate();
    socketServer.close();
    server.closeAllConnections();
    server.close();
  });
  const target = `http://127.0.0.1:${server.address().port}`;
  const host = spawn(node, [join(resources, "host.mjs"), target], {
    stdio: ["pipe", "pipe", "inherit"],
    env: { ...process.env, WORK_SYSTEM_LOCAL_DATA_DIR: join(dir, "data") },
  });
  const exit = once(host, "exit");
  t.after(async () => {
    host.stdin.end();
    await exit;
  });
  const lines = createInterface({ input: host.stdout })[Symbol.asyncIterator]();
  const events = [];
  const line = async () => {
    for (;;) {
      const { value, done } = await lines.next();
      if (done) throw Error("Host stopped before replying.");
      const item = JSON.parse(value);
      if (!item.event) return item;
      events.push(item);
    }
  };
  const ask = async (msg) => {
    host.stdin.write(`${JSON.stringify(msg)}\n`);
    return line();
  };
  const { origin } = await line();
  const login = await fetch(`${origin}/api/commands/auth.signIn`, {
    method: "POST",
    headers: { origin, "content-type": "application/json" },
    body: "{}",
  });
  const cookie = login.headers.getSetCookie()[0].split(";")[0];

  // Connecting with a stale stored display name emits workspace-renamed once.
  const staleKey = {
    origin: target,
    workspaceId: "workspace-1",
    memberId: "member-1",
    workspaceName: "Old Name",
  };
  const first = await ask({ type: "discover", cookie, knownKeys: [staleKey] });
  assert.equal(first.result.accountId, "member-1");
  const renamedEvents = () =>
    events.filter((e) => e.event === "workspace-renamed");
  assert.deepEqual(renamedEvents(), [
    {
      event: "workspace-renamed",
      record: {
        origin: target,
        workspaceId: "workspace-1",
        memberId: "member-1",
        workspaceName: "Current Name",
      },
    },
  ]);

  // Repeating discover once the stored name matches does not re-emit.
  const second = await ask({
    type: "discover",
    cookie,
    knownKeys: [{ ...staleKey, workspaceName: "Current Name" }],
  });
  assert.equal(second.result.accountId, "member-1");
  assert.equal(renamedEvents().length, 1);

  // Registering starts live tracking; workspace.updated refreshes name and snapshot.
  await ask({ type: "register", cookie });
  await ask({
    type: "restore",
    records: [
      {
        origin: target,
        workspaceId: "workspace-2",
        memberId: "member-2",
        workspaceName: "Old Peer",
        memberEmail: "member-2@example.test",
        slot: "peer-slot",
        cookie: "session=peer",
      },
    ],
  });
  let snapshot;
  for (let i = 0; i < 60; i++) {
    snapshot = (await ask({ type: "snapshot", cookie })).result;
    if (
      snapshot?.registrations.length === 2 &&
      sockets.has("session=active") &&
      sockets.has("session=peer")
    )
      break;
    await new Promise((r) => setTimeout(r, 25));
  }
  assert.equal(snapshot.registrations.length, 2);
  assert.equal(
    snapshot.registrations.find((r) => r.workspaceId === "workspace-2")
      ?.workspaceName,
    "New Peer",
  );
  assert.ok(
    renamedEvents().some(
      (e) =>
        e.record.workspaceId === "workspace-2" &&
        e.record.workspaceName === "New Peer",
    ),
  );

  // A live workspace.updated event updates both the stored name event and snapshot.
  workspaceNames.get("session=active").name = "Live Name";
  sockets.get("session=active").send(
    JSON.stringify({
      sequence: 1,
      type: "workspace.updated",
      payload: { id: "workspace-1", name: "Live Name" },
    }),
  );
  for (let i = 0; i < 60; i++) {
    snapshot = (await ask({ type: "snapshot", cookie })).result;
    const activeRow = snapshot?.registrations.find(
      (r) => r.workspaceId === "workspace-1",
    );
    if (activeRow?.workspaceName === "Live Name") break;
    await new Promise((r) => setTimeout(r, 25));
  }
  assert.equal(
    snapshot.registrations.find((r) => r.workspaceId === "workspace-1")
      ?.workspaceName,
    "Live Name",
  );
  assert.ok(
    renamedEvents().some(
      (e) =>
        e.record.workspaceId === "workspace-1" &&
        e.record.workspaceName === "Live Name",
    ),
  );
});

test("a verified switch returns all saved rows before any peer connects and prunes stale rows", {
  timeout: 20000,
}, async (t) => {
  const { session, ask, origin, cookiePrefix, target, post } =
    await sessionHost(t);
  const current = {
    origin: target,
    workspaceId: "workspace-1",
    memberId: "member-1",
    workspaceName: "Fixture",
    memberEmail: "member@example.test",
  };
  const peer = {
    ...current,
    memberId: "peer",
    memberEmail: "peer@example.test",
  };
  const signedOut = {
    ...current,
    origin: "https://other.example",
    signedIn: false,
  };
  const record = { ...current, slot: "legacy", cookie: "session=test" };
  const cookie = cookiePrefix + record.cookie;
  const snapshot = async (value = cookie) =>
    (await ask({ type: "snapshot", cookie: value })).result;
  session.active = true;
  await ask({
    type: "initializeRegistration",
    record,
    menu: [
      {
        ...peer,
        signedIn: true,
        notifications: 77,
        slot: "peer",
        cookie: "private",
      },
      signedOut,
      { ...current, signedIn: true },
    ],
  });
  assert.equal(await snapshot(), null);
  const key = 'work-system:shell:v1:["workspace-1","member-1"]';
  await ask({
    type: "saveShell",
    shells: { [key]: "{}" },
    cookie,
    required: true,
  });
  const open = async () =>
    (await fetch(origin, { headers: { cookie } })).text();
  session.meUnavailable = true;
  await open();
  assert.equal(await snapshot(), null);
  session.meUnavailable = false;
  assert.doesNotMatch(await open(), /peer@example/);
  assert.equal(await snapshot(""), null);
  assert.equal(await snapshot(`${cookiePrefix}session=other`), null);
  const warm = await snapshot();
  assert.deepEqual(
    warm.registrations.map((r) => [r.memberEmail, r.signedIn, r.notifications]),
    [
      [peer.memberEmail, true, 0],
      [current.memberEmail, false, 0],
      [current.memberEmail, true, 0],
    ],
  );
  assert.doesNotMatch(JSON.stringify(warm), /cookie|slot|documentDeviceKey/);

  const held = Promise.withResolvers();
  session.holdPeer = held.resolve;
  await ask({ type: "register", cookie });
  // The peer is still registered even if its watcher cannot start yet.
  await ask({
    type: "restore",
    records: [{ ...signedOut, cookie: "" }],
    order: [peer, signedOut, current],
  });
  await ask({ type: "register", cookie });
  assert.deepEqual(
    (await snapshot()).registrations.map((r) => [r.memberId, r.signedIn]),
    [
      [peer.memberId, true],
      [signedOut.memberId, false],
      [current.memberId, true],
    ],
  );
  await ask({
    type: "restore",
    records: [
      { ...peer, slot: "peer", cookie: "session=peer" },
      { ...signedOut, cookie: "" },
    ],
    order: [signedOut, current, peer],
  });
  const delayed = await held.promise;
  const rows = async () => (await snapshot()).registrations;
  assert.deepEqual(
    (await rows()).map((r) => r.memberId),
    ["member-1", "member-1", "peer"],
  );
  assert.equal((await rows())[2].notifications, 0);
  await ask({ type: "restore", records: [], order: [current] });
  delayed.end(
    '{"member":{"id":"peer"},"workspace":{"id":"workspace-1","name":"Late"}}',
  );
  await ask({
    type: "updateVerifiedOrigins",
    key: current,
    origins: ["https://new.example"],
  });
  assert.equal((await rows()).length, 1);
  assert.deepEqual((await rows())[0].verifiedOrigins, ["https://new.example"]);
  assert.equal(await snapshot(`${cookiePrefix}session=other`), null);
  assert.equal((await post("auth.signOut", origin, cookie)).status, 200);
  assert.equal(await snapshot(), null);
});

for (const start of [
  "fresh login",
  "signed-out selection",
  "empty bootstrap",
]) {
  test(`${start} restores a locked first registration without a watcher`, {
    timeout: 20000,
  }, async (t) => {
    const { session, ask, cookiePrefix, target, origin, post } =
      await sessionHost(t);
    const current = {
      origin: target,
      workspaceId: "workspace-1",
      memberId: "member-1",
      workspaceName: "Fixture",
      signedIn: true,
    };
    const locked = {
      ...current,
      memberId: "locked",
      memberEmail: "locked@example.test",
      notifications: 81,
      slot: "private-slot",
      cookie: "private-cookie",
      documentDeviceKey: "private-key",
      serverIdentity: { publicKey: "private-identity" },
    };
    const signedOut = { ...current, memberId: "out", signedIn: false };
    const peer = { ...current, memberId: "peer" };
    const order = [locked, signedOut, peer, current];
    const cookie = `${cookiePrefix}session=test`;
    const snapshot = async (value = cookie) =>
      (await ask({ type: "snapshot", cookie: value })).result;

    session.active = true;
    await ask({
      type: "initializeRegistration",
      record:
        start === "fresh login"
          ? null
          : {
              ...current,
              slot: "legacy",
              cookie: start === "empty bootstrap" ? "session=test" : "",
            },
      menu: start === "empty bootstrap" ? [] : order,
    });
    assert.equal(await snapshot(), null);
    assert.ok(
      (await ask({ type: "restore", active: current, records: [], order }))
        .error,
    );
    assert.equal(await snapshot(), null);
    assert.ok((await ask({ type: "register", cookie })).result);
    session.holdPeer = () => {};
    assert.ok(
      (
        await ask({
          type: "restore",
          active: current,
          records: [
            { ...peer, slot: "peer", cookie: "session=peer" },
            { ...signedOut, cookie: "" },
          ],
          order,
        })
      ).result,
    );
    for (let attempt = 0; attempt < 2; attempt++) {
      if (attempt) await ask({ type: "register", cookie });
      const rows = (await snapshot()).registrations;
      assert.deepEqual(
        rows.map((r) => r.memberId),
        ["locked", "out", "peer", "member-1"],
      );
      assert.deepEqual(
        rows.filter((r) => r.signedIn).map((r) => r.memberId),
        ["locked", "peer", "member-1"],
      );
      assert.equal(rows[0].notifications, 0);
      assert.equal(rows[0].memberEmail, locked.memberEmail);
      assert.doesNotMatch(
        JSON.stringify(rows),
        /private-|cookie|slot|documentDeviceKey|publicKey/,
      );
    }
    assert.equal(await snapshot(""), null);
    assert.equal(await snapshot(`${cookiePrefix}session=peer`), null);
    assert.ok(
      (await ask({ type: "restore", active: peer, records: [], order: [peer] }))
        .error,
    );
    assert.equal((await snapshot()).registrations.length, 4);
    await ask({
      type: "restore",
      active: current,
      records: [],
      order: [current],
    });
    assert.equal((await snapshot()).registrations.length, 1);
    await post("auth.signOut", origin, cookie);
    assert.equal(await snapshot(), null);
  });
}

test("a failed address cleanup can be retried twice without losing a peer or inheriting its badge", {
  timeout: 20000,
}, async (t) => {
  const { session, ask, cookiePrefix, target, dir } = await sessionHost(t);
  const source = await sessionHost(t);
  const cookie = `${cookiePrefix}session=test`;
  session.active = source.session.active = true;
  const current = (await ask({ type: "register", cookie })).result;
  const peer = {
    origin: source.target,
    memberId: "member-1",
    workspaceId: "workspace-1",
    workspaceName: "Old",
    signedIn: true,
  };
  const other = { ...peer, memberId: "other" };
  const out = { ...peer, memberId: "out", signedIn: false };
  const slot = "peer-slot";
  const rows = async () =>
    (await ask({ type: "snapshot", cookie })).result.registrations;
  await ask({
    type: "restore",
    records: [{ ...peer, slot, cookie: "session=test" }],
    order: [peer, other, out, current],
  });
  for (let i = 0; i < 80 && (await rows())[0]?.notifications !== 4; i++)
    await new Promise((resolve) => setTimeout(resolve, 25));
  assert.equal((await rows())[0].notifications, 4);

  // Use a separate destination so neither the active account nor another
  // registration at the old origin can be mistaken for the moved peer.
  const dest = await sessionHost(t);
  dest.session.active = true;
  let verified = 0;
  dest.session.holdPeer = (res) => {
    verified++;
    res.end(
      JSON.stringify({
        member: { id: peer.memberId },
        workspace: { id: peer.workspaceId, name: "Moved" },
      }),
    );
  };
  const moved = { ...peer, origin: dest.target, workspaceName: "Moved" };
  const order = [moved, other, out, current];
  const migration = {
    type: "finalizeAddressMigration",
    oldKey: peer,
    newOrigin: dest.target,
    slot,
    migrationId: "retry-cleanup",
  };
  const blocked = join(
    dir,
    "layouts",
    `${createHash("sha256")
      .update(JSON.stringify([peer.origin, slot]))
      .digest("hex")}.json`,
  );
  await mkdir(blocked, { recursive: true });
  assert.ok((await ask({ ...migration, sessionValid: true })).error);
  await rm(blocked, { recursive: true });
  const retry = { ...migration, order, destinationMatches: true };
  assert.equal((await ask(retry)).result?.ok, true);
  let list = await rows();
  assert.deepEqual(
    list.map((row) => [row.origin, row.memberId, row.signedIn]),
    [
      [dest.target, "member-1", true],
      [source.target, "other", true],
      [source.target, "out", false],
      [target, "member-1", true],
    ],
  );
  assert.equal(list[0].notifications, 0);
  assert.equal(list[0].workspaceName, "Moved");
  // A previously bound destination watcher survives a retry only for the
  // exact verified slot. Changing either the slot or session removes its badge.
  assert.equal(verified, 0);
  await ask({
    type: "restore",
    records: [{ ...moved, slot, cookie: "session=peer" }],
    order,
  });
  for (let i = 0; i < 80 && (await rows())[0]?.notifications !== 4; i++)
    await new Promise((resolve) => setTimeout(resolve, 25));
  assert.equal((await rows())[0].notifications, 4);
  assert.equal(verified, 1);
  assert.equal((await ask(retry)).result?.ok, true);
  list = await rows();
  assert.equal(list.length, 4);
  assert.equal(list[0].notifications, 4);
  assert.equal(
    (await ask({ ...retry, destinationMatches: false })).result?.ok,
    true,
  );
  assert.equal((await rows())[0].notifications, 0);
  assert.equal(
    (
      await ask({
        ...retry,
        order: [{ ...moved, signedIn: false }, other, out, current],
      })
    ).result?.ok,
    true,
  );
  list = await rows();
  assert.equal(list[0].signedIn, false);
  assert.equal(list.length, 4);
  assert.doesNotMatch(
    JSON.stringify(list),
    /cookie|slot|documentDeviceKey|session=/,
  );
});

test("transcription authority survives offline only for an already bound registration", {
  timeout: 20000,
  skip: Boolean(app),
}, async (t) => {
  const { session, origin, ask, post, cookiePrefix } = await sessionHost(t);
  const scope = () => ask({ type: "transcriptionScope" }).then((r) => r.result);
  assert.equal(await scope(), null);
  session.active = true;
  const cookie = `${cookiePrefix}session=test`;
  const registration = await ask({ type: "register", cookie });
  assert.equal(registration.result.memberId, "member-1");
  session.meUnavailable = true;
  assert.deepEqual(await scope(), {
    workspaceId: "workspace-1",
    memberId: "member-1",
  });
  await post("auth.signOut", origin, cookie);
  assert.equal(await scope(), null);
});
