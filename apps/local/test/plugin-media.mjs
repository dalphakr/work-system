import assert from "node:assert/strict";
import { once } from "node:events";
import {
  mkdir,
  mkdtemp,
  realpath,
  rm,
  symlink,
  truncate,
  writeFile,
} from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { listen } from "../src/http.ts";
import { git } from "../src/lifetime.ts";
import { Runtime } from "../src/runtime.ts";

async function server(handler) {
  const instance = createServer(handler);
  instance.listen(0, "127.0.0.1");
  await once(instance, "listening");
  return { instance, origin: `http://127.0.0.1:${instance.address().port}` };
}
function stop(instance) {
  instance.closeAllConnections();
  return new Promise((resolve) => instance.close(resolve));
}

test("local media rechecks the requesting session, view, source, file and range until closed", async (t) => {
  const dir = await realpath(await mkdtemp(join(tmpdir(), "media view ")));
  const prior = process.env.WORK_SYSTEM_LOCAL_DATA_DIR;
  process.env.WORK_SYSTEM_LOCAL_DATA_DIR = join(dir, "runtime");
  const contexts = new Map(),
    views = new Map(),
    queries = [];
  const app = await server(async (req, res) => {
    const member = req.headers.cookie?.match(/^member=(author|reader)$/)?.[1];
    const parts = [];
    for await (const data of req) parts.push(data);
    const input = JSON.parse(Buffer.concat(parts).toString() || "{}");
    const reply = (status, body) =>
      res
        .writeHead(status, { "Content-Type": "application/json" })
        .end(JSON.stringify(body));
    if (!member)
      return reply(401, {
        error: { code: "unauthenticated", message: "Session expired." },
      });
    if (req.url === "/api/commands/me.get")
      return reply(200, {
        workspace: { id: "workspace" },
        member: { id: member },
      });
    if (req.url === "/api/commands/plugin.verifyView") {
      queries.push({ member, ...input });
      const record = views.get(input.viewId);
      if (record?.memberId !== member || record.closed)
        return reply(403, {
          error: { code: "forbidden", message: "View closed." },
        });
      if (record.resourceUri !== input.uri)
        return reply(404, {
          error: { code: "not_found", message: "Not found." },
        });
      return reply(200, record);
    }
    return reply(404, { error: { code: "not_found", message: "Not found." } });
  });
  // The desktop gateway authenticates its own incoming request before choosing a sidecar.
  const gateway = await server(async (req, res) => {
    const ctx = contexts.get(req.headers.cookie);
    if (!ctx) return res.writeHead(401).end();
    const response = await fetch(ctx.baseUrl + req.url, {
      method: req.method,
      headers: {
        Origin: gateway.origin,
        Authorization: `Bearer ${ctx.token}`,
        ...(req.headers.range ? { Range: req.headers.range } : {}),
      },
    });
    res.writeHead(response.status, Object.fromEntries(response.headers));
    res.end(Buffer.from(await response.arrayBuffer()));
  });
  t.after(async () => {
    for (const ctx of contexts.values()) {
      ctx.runtime.close();
      await stop(ctx.http);
    }
    await stop(gateway.instance);
    await stop(app.instance);
    await rm(dir, { recursive: true, force: true });
    if (prior === undefined) delete process.env.WORK_SYSTEM_LOCAL_DATA_DIR;
    else process.env.WORK_SYSTEM_LOCAL_DATA_DIR = prior;
  });
  const root = join(dir, "repo");
  await git(dir, "init", "-b", "main", root);
  await git(
    root,
    "remote",
    "add",
    "origin",
    "git@github.com:fixture/media.git",
  );
  await mkdir(join(root, "clips"));
  const path = join(root, "clips", "chosen.webm");
  const bytes = Buffer.from("fixture movie bytes");
  await writeFile(path, bytes);
  await git(root, "add", ".");
  await git(
    root,
    "-c",
    "user.name=Fixture",
    "-c",
    "user.email=test@example.invalid",
    "-c",
    "commit.gpgsign=false",
    "commit",
    "-m",
    "Fixture",
  );
  const uri = "ws-file://PROJECT/alias.webm";
  let viewId = "author-view";
  const record = {
    workspaceId: "workspace",
    memberId: "author",
    projectId: "mapped",
    filePath: "clips/chosen.webm",
    resourceUri: uri,
    fileSource: "local",
    ref: null,
    writable: false,
  };
  views.set(viewId, record);
  async function bind(member) {
    const runtime = new Runtime(gateway.origin);
    await runtime.parent({
      type: "bind",
      serverOrigin: app.origin,
      sessionCookie: `member=${member}`,
      accountId: member,
    });
    await runtime.projects.command("local.connectFolder", {
      projectId: "mapped",
      repository: "fixture/media",
      defaultBranch: "main",
      method: "existing",
      ...(await runtime.projects.grant(root)),
    });
    const { server: http, discovery } = await listen(
      gateway.origin,
      (name, input) => runtime.command(name, input),
      (id, req, res) => runtime.serveMedia(id, req, res),
    );
    const ctx = { runtime, http, ...discovery };
    contexts.set(`member=${member}`, ctx);
    return ctx;
  }
  const a = await bind("author"),
    b = await bind("reader");
  async function command(ctx, name, input) {
    return fetch(`${ctx.baseUrl}/api/commands/${name}`, {
      method: "POST",
      headers: {
        Origin: gateway.origin,
        Authorization: `Bearer ${ctx.token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(input),
    });
  }
  const mint = () => command(a, "local.plugin.mediaUrl", { viewId, uri });
  assert.equal(
    (await command(b, "local.plugin.mediaUrl", { viewId, uri })).status,
    403,
  );
  const minted = await mint();
  assert.equal(minted.status, 200);
  const { url, expiresAt } = await minted.json();
  assert.equal(new URL(url).origin, gateway.origin);
  assert.ok(Date.parse(expiresAt) - Date.now() <= 600000);
  const get = (member, method = "GET", range) =>
    fetch(url, {
      method,
      headers: {
        Cookie: `member=${member}`,
        ...(range ? { Range: range } : {}),
      },
    });
  for (const method of ["GET", "HEAD"]) {
    assert.equal((await get("reader", method)).status, 403);
    const r = await get("author", method);
    assert.equal(r.status, 200);
    assert.equal(r.headers.get("content-type"), "video/webm");
    assert.equal(Number(r.headers.get("content-length")), bytes.length);
    assert.equal(await r.text(), method === "HEAD" ? "" : bytes.toString());
  }
  assert.equal((await get("reader", "GET", "bytes=0-2")).status, 403);
  const ranged = await get("author", "GET", "bytes=2-6");
  assert.equal(ranged.status, 206);
  assert.equal(
    ranged.headers.get("content-range"),
    `bytes 2-6/${bytes.length}`,
  );
  assert.deepEqual(
    Buffer.from(await ranged.arrayBuffer()),
    bytes.subarray(2, 7),
  );
  assert.equal(await (await get("author", "GET", "bytes=-3")).text(), "tes");
  assert.equal((await get("author", "HEAD", "bytes=3-")).status, 206);
  assert.equal((await get("author", "GET", "bytes=24-")).status, 416);
  assert.equal((await get("author", "GET", "bytes=0-1,4-7")).status, 416);
  assert.ok(
    queries.filter((q) => q.member === "author" && q.operation === "media")
      .length >= 8,
  );
  assert.equal(
    (
      await fetch(a.baseUrl + new URL(url).pathname, {
        headers: { Origin: gateway.origin, Authorization: `Bearer ${b.token}` },
      })
    ).status,
    401,
  );
  await git(root, "switch", "-c", "other-source");
  assert.equal((await get("author")).status, 403);
  await git(root, "switch", "main");
  record.closed = true;
  for (const [method, range] of [["GET"], ["HEAD"], ["GET", "bytes=1-2"]])
    assert.equal((await get("author", method, range)).status, 403);
  record.closed = false;
  assert.equal(
    (await command(a, "local.plugin.closeView", { viewId })).status,
    200,
  );
  assert.equal((await get("author", "HEAD")).status, 403);
  assert.equal((await mint()).status, 403);
  viewId = "a-new-view";
  views.set(viewId, record);
  record.filePath = "clips/link.svg";
  await symlink(path, join(root, "clips/link.svg"));
  assert.equal((await mint()).status, 404);
  record.filePath = "../outside.svg";
  assert.equal((await mint()).status, 403);
  record.filePath = "too-big.png";
  await writeFile(join(root, record.filePath), "");
  const imageUrl = (await (await mint()).json()).url;
  await truncate(join(root, record.filePath), 20 * 1024 ** 2 + 1);
  for (const method of ["HEAD", "GET"]) {
    const response = await fetch(imageUrl, {
      method,
      headers: { Cookie: "member=author", Range: "bytes=0-1" },
    });
    assert.equal(response.status, 413);
  }
  assert.equal((await mint()).status, 413);
  record.filePath = "clips/chosen.webm";
  await truncate(path, 101 * 1024 ** 2);
  assert.equal((await mint()).status, 200);
  const expires = (await (await mint()).json()).url;
  const realNow = Date.now();
  const clock = t.mock.method(Date, "now", () => realNow + 601000);
  assert.equal(
    (
      await fetch(expires, {
        method: "HEAD",
        headers: { Cookie: "member=author" },
      })
    ).status,
    403,
  );
  clock.mock.restore();
  // An open audio request can still be streaming when a later Range loses permission.
  const audioUri = "ws-file://PROJECT/clips/recording.wav";
  const audioPath = join(root, "clips", "recording.wav");
  const wav = Buffer.from(
    "524946462600000057415645666d74201000000001000100401f0000803e00000200100064617461020000000000",
    "hex",
  );
  await writeFile(audioPath, wav);
  const audioSize = 101 * 1024 ** 2;
  await truncate(audioPath, audioSize);
  const audioGrant = {
    ...record,
    filePath: "clips/recording.wav",
    resourceUri: audioUri,
    closed: false,
  };
  const audioView = { viewId: "audio-file", uri: audioUri };
  views.set(audioView.viewId, audioGrant);
  const mintAudio = async () => {
    const response = await command(a, "local.plugin.mediaUrl", audioView);
    assert.equal(response.status, 200);
    return (await response.json()).url;
  };
  const audioUrl = await mintAudio();
  const audioGet = (url, member, method, range) =>
    fetch(url, {
      method,
      headers: {
        Cookie: "member=" + member,
        ...(range ? { Range: range } : {}),
      },
    });
  const head = await audioGet(audioUrl, "author", "HEAD");
  assert.equal(head.headers.get("content-type"), "audio/wav");
  assert.equal(Number(head.headers.get("content-length")), audioSize);
  const seek = await audioGet(audioUrl, "author", "GET", "bytes=8-11");
  assert.equal(seek.status, 206);
  assert.equal(await seek.text(), "WAVE");
  assert.equal(
    (await audioGet(audioUrl, "reader", "GET", "bytes=8-11")).status,
    403,
  );
  assert.equal(
    (await audioGet(audioUrl, "author", "GET", "bytes=" + audioSize + "-"))
      .status,
    416,
  );
  const direct = await fetch(a.baseUrl + new URL(audioUrl).pathname, {
    headers: {
      Origin: gateway.origin,
      Authorization: "Bearer " + a.token,
      Range: "bytes=44-",
    },
  });
  assert.equal(direct.status, 206);
  const reader = direct.body.getReader();
  let delivered = (await reader.read()).value.byteLength;
  audioGrant.closed = true;
  assert.equal((await audioGet(audioUrl, "author", "HEAD")).status, 403);
  await assert.rejects(async () => {
    for (;;) {
      const part = await reader.read();
      if (part.done) break;
      delivered += part.value.byteLength;
    }
  });
  assert.ok(delivered < audioSize - 44);
  reader.releaseLock();
  audioGrant.closed = false;
  assert.equal((await audioGet(audioUrl, "author", "HEAD")).status, 403);
  const renewedAudio = await mintAudio();
  assert.notEqual(renewedAudio, audioUrl);
  assert.equal(
    (await audioGet(renewedAudio, "author", "HEAD", "bytes=8-11")).status,
    206,
  );
  assert.equal(
    (await command(a, "local.plugin.closeView", { viewId: audioView.viewId }))
      .status,
    200,
  );
  for (const [method, range] of [["GET"], ["HEAD"], ["GET", "bytes=8-11"]]) {
    assert.equal(
      (await audioGet(renewedAudio, "author", method, range)).status,
      403,
    );
  }
  record.workspaceId = "different";
  assert.equal((await mint()).status, 403);
});
