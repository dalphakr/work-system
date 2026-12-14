import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { test } from "node:test";
import { bundleHost } from "../scripts/bundle-host.mjs";

async function startFixture(t, localScript) {
  const dir = await mkdtemp(join(tmpdir(), "desktop timeout "));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await bundleHost(dir);
  await mkdir(join(dir, "web"));
  await writeFile(join(dir, "web/index.html"), "<h1>Work System</h1>");
  await writeFile(join(dir, "local.mjs"), localScript);

  let active = false;
  const server = createServer((req, res) => {
    const command = req.url.split("/").pop();
    res.setHeader("Content-Type", "application/json");
    if (command === "server.getInfo") return res.end('{"setupRequired":false}');
    if (command === "auth.signIn") {
      active = true;
      res.setHeader("set-cookie", "session=test; HttpOnly; Path=/");
      return res.end("{}");
    }
    if (command === "me.get") {
      if (req.headers.cookie !== "session=test" || !active)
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
  const host = spawn(process.execPath, [join(dir, "host.mjs"), target], {
    stdio: ["pipe", "pipe", "inherit"],
    env: { ...process.env, WORK_SYSTEM_LOCAL_DATA_DIR: join(dir, "data") },
  });
  const exit = once(host, "exit");
  t.after(async () => {
    if (host.exitCode === null && host.signalCode === null) {
      host.stdin.end();
      await exit;
    }
  });

  const lines = createInterface({ input: host.stdout })[Symbol.asyncIterator]();
  const nextMessage = async () => {
    for (;;) {
      const { value, done } = await lines.next();
      if (done) throw Error("Host stopped before replying.");
      const item = JSON.parse(value);
      if (!item.event) return item;
    }
  };
  const ask = async (msg) => {
    host.stdin.write(`${JSON.stringify(msg)}\n`);
    return nextMessage();
  };

  const { origin } = await nextMessage();
  const login = await fetch(`${origin}/api/commands/auth.signIn`, {
    method: "POST",
    headers: { origin, "content-type": "application/json" },
    body: "{}",
  });
  const cookie = login.headers.getSetCookie()[0].split(";")[0];
  return { dir, host, origin, cookie, ask };
}

test("slow local.mjs response (20s) keeps host alive and delivers the response", {
  timeout: 45000,
}, async (t) => {
  const delayMs = 20000;
  const delayedLocal = `
import { createServer } from "node:http";
import { createInterface } from "node:readline";

const token = "stub-token";
const server = createServer((req, res) => {
  res.setHeader("Content-Type", "application/json");
  if (req.url === "/api/commands/local.ping" && req.headers.authorization === "Bearer " + token) {
    return res.end("{}");
  }
  res.writeHead(404).end("{}");
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const baseUrl = "http://127.0.0.1:" + server.address().port;
process.stdout.write(JSON.stringify({ type: "ready", version: 1, baseUrl, token }) + "\\n");

const parent = createInterface({ input: process.stdin });
parent.on("line", (line) => {
  const msg = JSON.parse(line);
  if (msg.type === "bind") {
    setTimeout(() => {
      process.stdout.write(JSON.stringify({ type: "response", requestId: msg.requestId, result: {} }) + "\\n");
    }, ${delayMs});
    return;
  }
  if (msg.type === "folder") {
    process.stdout.write(JSON.stringify({ type: "response", requestId: msg.requestId, result: { grantId: "grant-1" } }) + "\\n");
    return;
  }
  if (msg.type === "codexExecutable") {
    process.stdout.write(JSON.stringify({ type: "response", requestId: msg.requestId, result: { selected: msg.path } }) + "\\n");
    return;
  }
  process.stdout.write(JSON.stringify({ type: "response", requestId: msg.requestId, result: {} }) + "\\n");
});
const stop = () => {
  server.closeAllConnections();
  server.close(() => process.exit(0));
};
parent.once("close", stop);
process.once("SIGTERM", stop);
`;

  const { dir, host, origin, cookie, ask } = await startFixture(
    t,
    delayedLocal,
  );
  const startedAt = Date.now();
  const discoverPromise = ask({ type: "discover", cookie });

  // While local.mjs is blocked (past both the old 5s sidecar timeout and 15s host timeout),
  // host must stay alive and keep serving the workspace gateway.
  for (const waitMs of [6000, 10000]) {
    await new Promise((resolve) => setTimeout(resolve, waitMs));
    assert.equal(host.exitCode, null);
    assert.equal(host.signalCode, null);
    assert.equal((await fetch(origin)).status, 200);
    assert.equal(
      (
        await fetch(`${origin}/api/commands/me.get`, {
          method: "POST",
          headers: { origin, cookie, "content-type": "application/json" },
          body: "{}",
        })
      ).status,
      200,
    );
  }

  const discovered = await discoverPromise;
  const elapsed = Date.now() - startedAt;
  assert.ok(
    elapsed >= delayMs - 500,
    `Expected discover to wait for delayed local.mjs (${elapsed}ms)`,
  );
  assert.equal(host.exitCode, null);
  assert.equal(host.signalCode, null);
  assert.equal(discovered.error, undefined);
  assert.equal(discovered.result.accountId, "member-1");
  assert.equal(discovered.result.token, "stub-token");

  const ping = await fetch(
    `${discovered.result.baseUrl}/api/commands/local.ping`,
    {
      method: "POST",
      headers: {
        origin,
        authorization: `Bearer ${discovered.result.token}`,
        "content-type": "application/json",
      },
      body: "{}",
    },
  );
  assert.equal(ping.status, 200);

  const folder = await ask({
    type: "folder",
    accountId: "member-1",
    path: dir,
    cookie,
  });
  assert.deepEqual(folder.result, { grantId: "grant-1" });
  const executable = {
    type: "codexExecutable",
    accountId: "member-1",
    path: join(dir, "codex"),
    cookie,
  };
  assert.ok((await ask({ ...executable, expectedToken: "stale-token" })).error);
  assert.deepEqual(
    (await ask({ ...executable, expectedToken: "stub-token" })).result,
    { selected: executable.path },
  );
});

test("exited local.mjs fails promptly without terminating host", {
  timeout: 15000,
}, async (t) => {
  const crashingLocal = `
import { createInterface } from "node:readline";
process.stdout.write(JSON.stringify({ type: "ready", version: 1, baseUrl: "http://127.0.0.1:1", token: "stub-token" }) + "\\n");
const parent = createInterface({ input: process.stdin });
parent.on("line", () => {
  process.exit(1);
});
`;
  const { host, cookie, ask } = await startFixture(t, crashingLocal);
  const startedAt = Date.now();
  const discovered = await ask({ type: "discover", cookie });
  assert.ok(discovered.error);
  assert.ok(Date.now() - startedAt < 5000);
  assert.equal(host.exitCode, null);
  assert.equal(host.signalCode, null);
  assert.deepEqual((await ask({ type: "identity", cookie })).result, {
    accountId: "member-1",
  });
});

test("server verification separates refusal, transport, timeout and invalid replies before registration", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "verify-workspace-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await bundleHost(dir);
  await mkdir(join(dir, "web"));
  await writeFile(join(dir, "web/index.html"), "test");
  let status;
  const seen = [];
  const server = createServer((req, res) => {
    seen.push([req.method, req.url, Boolean(req.headers.cookie)]);
    if (status === "disconnect") return req.socket.destroy();
    if (status === "timeout") return;
    res
      .writeHead(status, { "content-type": "application/json" })
      .end('{"private":"not for the UI"}');
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  const address = `http://127.0.0.1:${server.address().port}`;
  for (const [input, expected] of [
    [401, "server_denied"],
    [403, "server_denied"],
    [503, "server_unavailable"],
    [200, "not_work_system"],
    ["disconnect", "unreachable"],
    ["timeout", "server_timeout"],
  ]) {
    status = input;
    const child = spawn(process.execPath, [join(dir, "host.mjs"), address], {
      stdio: ["ignore", "pipe", "ignore"],
      timeout: 9000,
    });
    let output = "";
    child.stdout.on("data", (chunk) => {
      output += chunk;
    });
    const [code] = await once(child, "close");
    assert.equal(code, 1);
    assert.deepEqual(JSON.parse(output), { registrationError: expected });
  }
  assert.deepEqual(
    seen,
    Array.from({ length: 6 }, () => [
      "POST",
      "/api/commands/server.getInfo",
      false,
    ]),
  );
});
