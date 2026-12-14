import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import {
  mkdir,
  mkdtemp,
  realpath,
  rm,
  truncate,
  writeFile,
} from "node:fs/promises";
import { createServer, get } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { test } from "node:test";
import { bundleHost, bundleLocal } from "../scripts/bundle-host.mjs";

test("a media URL streams from the selected login's verified view until closed or revoked", {
  timeout: 20000,
}, async (t) => {
  const dir = await realpath(await mkdtemp(join(tmpdir(), "workspace media ")));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const repo = join(dir, "project");
  execFileSync("git", ["init", "--quiet", "-b", "main", repo]);
  execFileSync("git", [
    "-C",
    repo,
    "remote",
    "add",
    "origin",
    "git@github.com:fixture/media.git",
  ]);
  const file = join(repo, "clip.webm"),
    bytes = Buffer.from("fixture video bytes");
  await writeFile(file, bytes);
  await bundleHost(dir);
  await mkdir(join(dir, "web"));
  await writeFile(join(dir, "web/index.html"), "<title>Fixture</title>");
  await bundleLocal(dir);

  const sessions = new Map(),
    uri = "ws-file://PROJECT/clip.webm";
  let member = "author",
    allowed = true,
    verifications = 0;
  const remotePath = `/api/plugin-media/${randomUUID()}`;
  let issuedTo;
  let ticketHost;
  const server = createServer(async (req, res) => {
    res.setHeader("content-type", "application/json");
    if (req.url.endsWith("/server.getInfo"))
      return res.end('{"setupRequired":false}');
    if (req.url.endsWith("/auth.signIn")) {
      const cookie = `session=${randomUUID()}`;
      sessions.set(cookie, member);
      res.setHeader("set-cookie", [
        `${cookie}; HttpOnly; Path=/`,
        "preference=fixture; Path=/; Secure; Domain=example.test",
      ]);
      return res.end("{}");
    }
    const id = sessions.get(
      req.headers.cookie
        ?.split("; ")
        .find((pair) => pair.startsWith("session=")),
    );
    if (!id) return res.writeHead(401).end("{}");
    if (req.url.endsWith("/plugin.mediaUrl")) {
      issuedTo = req.headers.cookie;
      return res.end(
        JSON.stringify({
          url: (ticketHost ?? upstream) + remotePath,
          expiresAt: new Date(Date.now() + 60000).toISOString(),
        }),
      );
    }
    if (req.url === remotePath) {
      if (req.headers.cookie !== issuedTo || !allowed)
        return res.writeHead(403).end();
      const partial = req.headers.range === "bytes=2-4";
      const body = partial ? bytes.subarray(2, 5) : bytes;
      res.setHeader("content-type", "video/webm");
      res.setHeader("content-length", body.length);
      if (partial) res.setHeader("content-range", `bytes 2-4/${bytes.length}`);
      return res.writeHead(partial ? 206 : 200).end(body);
    }
    if (req.url.endsWith("/me.get"))
      return res.end(
        JSON.stringify({ workspace: { id: "workspace" }, member: { id } }),
      );
    if (req.url.endsWith("/plugin.verifyView")) {
      verifications++;
      const parts = [];
      for await (const part of req) parts.push(part);
      const request = JSON.parse(Buffer.concat(parts));
      if (
        allowed &&
        id === "author" &&
        request.operation === "media" &&
        request.uri === uri
      ) {
        return res.end(
          JSON.stringify({
            workspaceId: "workspace",
            memberId: id,
            projectId: "mapped",
            filePath: "clip.webm",
            resourceUri: uri,
            fileSource: "local",
            ref: null,
            writable: false,
          }),
        );
      }
    }
    res
      .writeHead(403)
      .end('{"error":{"code":"forbidden","message":"No access"}}');
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  const upstream = `http://127.0.0.1:${server.address().port}`;
  const host = spawn(process.execPath, [join(dir, "host.mjs"), upstream], {
    stdio: ["pipe", "pipe", "inherit"],
    env: {
      ...process.env,
      WORK_SYSTEM_LOCAL_DATA_DIR: join(dir, "local-data"),
    },
  });
  const exited = once(host, "exit");
  t.after(async () => {
    host.stdin.end();
    await exited;
  });
  const lines = createInterface({ input: host.stdout })[Symbol.asyncIterator]();
  const next = async () => JSON.parse((await lines.next()).value);
  const { origin, cookiePrefix } = await next();
  async function parent(message) {
    host.stdin.write(`${JSON.stringify(message)}\n`);
    const reply = await next();
    assert.ok(reply.result, reply.error);
    return reply.result;
  }
  async function login() {
    const res = await fetch(`${origin}/api/commands/auth.signIn`, {
      method: "POST",
      headers: { origin, "content-type": "application/json" },
      body: "{}",
    });
    const cookies = res.headers.getSetCookie();
    assert.equal(cookies.length, 2);
    for (const line of cookies) {
      assert.equal(line.match(/;\s*Secure\b/gi)?.length, 1);
      assert.doesNotMatch(line, /;\s*Domain=/i);
    }
    assert.match(cookies[0], /HttpOnly/);
    return cookies.map((line) => line.split(";")[0]).join("; ");
  }
  const author = await login(),
    otherLogin = await login();
  member = "reviewer";
  const reviewer = await login();
  const ticket = () =>
    fetch(origin + "/api/commands/plugin.mediaUrl", {
      method: "POST",
      headers: { origin, "content-type": "application/json", cookie: author },
      body: "{}",
    });
  const remote = await (await ticket()).json();
  assert.equal(remote.url, origin + remotePath);
  const remoteRead = (cookie, method = "GET", range) =>
    fetch(remote.url, {
      method,
      headers: { cookie, ...(range ? { range } : {}) },
    });
  assert.equal(
    (await remoteRead(author, "HEAD")).headers.get("content-length"),
    String(bytes.length),
  );
  assert.deepEqual(
    Buffer.from(await (await remoteRead(author)).arrayBuffer()),
    bytes,
  );
  const partial = await remoteRead(author, "GET", "bytes=2-4");
  assert.equal(partial.status, 206);
  assert.equal(
    partial.headers.get("content-range"),
    `bytes 2-4/${bytes.length}`,
  );
  assert.deepEqual(
    Buffer.from(await partial.arrayBuffer()),
    bytes.subarray(2, 5),
  );
  for (const cookie of ["", reviewer, otherLogin])
    assert.equal((await remoteRead(cookie)).status, 403);
  allowed = false;
  assert.equal((await remoteRead(author)).status, 403);
  allowed = true;
  ticketHost = "https://other.invalid";
  assert.equal((await ticket()).status, 502);
  const connection = await parent({ type: "discover", cookie: author });
  async function command(name, input) {
    const res = await fetch(`${connection.baseUrl}/api/commands/${name}`, {
      method: "POST",
      headers: {
        origin,
        "content-type": "application/json",
        authorization: `Bearer ${connection.token}`,
      },
      body: JSON.stringify(input),
    });
    const result = await res.json();
    assert.ok(res.ok, result.error?.message);
    return result;
  }
  const grant = await parent({
    type: "folder",
    accountId: "author",
    cookie: author,
    path: repo,
  });
  await command("local.connectFolder", {
    ...grant,
    projectId: "mapped",
    repository: "fixture/media",
    method: "existing",
    defaultBranch: "main",
  });
  const { url } = await command("local.plugin.mediaUrl", {
    viewId: "first-view",
    uri,
  });
  assert.equal(new URL(url).origin, origin);
  assert.match(new URL(url).pathname, /^\/api\/local-media\/[\w-]{43}$/);
  assert.equal(new URL(url).search, "");
  const read = (cookie, method = "GET", range) =>
    fetch(url, { method, headers: { cookie, ...(range ? { range } : {}) } });
  const issued = verifications;
  for (const cookie of ["", reviewer, otherLogin])
    assert.equal((await read(cookie)).status, 403);
  assert.equal((await read(author, "POST")).status, 405);
  assert.equal(verifications, issued);
  const head = await read(author.split("; ").reverse().join("; "), "HEAD");
  assert.equal(head.status, 200);
  assert.equal(head.headers.get("content-length"), String(bytes.length));
  assert.equal(head.headers.get("content-type"), "video/webm");
  assert.equal(await head.text(), "");
  const full = await read(author);
  assert.equal(full.status, 200);
  assert.deepEqual(Buffer.from(await full.arrayBuffer()), bytes);
  const part = await read(author, "GET", "bytes=2-4");
  assert.equal(part.status, 206);
  assert.equal(part.headers.get("cache-control"), "no-store");
  assert.equal(part.headers.get("accept-ranges"), "bytes");
  assert.equal(part.headers.get("content-range"), `bytes 2-4/${bytes.length}`);
  assert.deepEqual(Buffer.from(await part.arrayBuffer()), bytes.subarray(2, 5));
  const invalid = await read(author, "GET", "bytes=1024-");
  assert.equal(invalid.status, 416);
  assert.equal(invalid.headers.get("content-range"), `bytes */${bytes.length}`);
  assert.equal(verifications, issued + 4);
  allowed = false;
  assert.equal((await read(author)).status, 403);
  allowed = true;
  await command("local.plugin.closeView", { viewId: "first-view" });
  assert.equal((await read(author)).status, 403);

  const size = 64 * 1024 * 1024;
  await truncate(file, size);
  const large = await command("local.plugin.mediaUrl", {
    viewId: "second-view",
    uri,
  });
  const stream = await new Promise((resolve, reject) =>
    get(large.url, { headers: { cookie: author } }, resolve).once(
      "error",
      reject,
    ),
  );
  assert.equal(stream.statusCode, 200);
  assert.equal(stream.headers["content-length"], String(size));
  await once(stream, "readable");
  await command("local.plugin.closeView", { viewId: "second-view" });
  await assert.rejects(async () => {
    for await (const _chunk of stream) {
      /* Drain until the view closes. */
    }
  });
  assert.equal(stream.complete, false);
  const valid = await command("local.plugin.mediaUrl", {
    viewId: "last-view",
    uri,
  });
  const before = verifications;
  sessions.delete(author.split("; ")[0].slice(cookiePrefix.length));
  assert.equal(
    (await fetch(valid.url, { method: "HEAD", headers: { cookie: author } }))
      .status,
    403,
  );
  assert.equal(verifications, before);
  await parent({ type: "discover", cookie: reviewer });
  assert.equal(
    (await fetch(valid.url, { headers: { cookie: reviewer } })).status,
    403,
  );
});
