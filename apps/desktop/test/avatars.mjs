import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { cookiePrefix, gateway } from "../native/gateway.mjs";

const assets = fileURLToPath(new URL("../register", import.meta.url));
const path = `/api/avatars/${randomUUID()}`;
const blue = Buffer.from(
  "UklGRjwAAABXRUJQVlA4IDAAAACwAQCdASoBAAEAAQAcJaACdLoABDAAAP78uEv/3QJ/90Cf/dAn/ugT/FtI6FJ4AAA=",
  "base64",
);
const red = Buffer.from(
  "UklGRkAAAABXRUJQVlA4IDQAAADwAQCdASoBAAEAAQAcJaACdLoB+AAETAAA/vW4f/6aR40jxpHxcP/ugT90CfugT/3NoAAA",
  "base64",
);
function photoUrl(bytes) {
  const version = createHash("sha256").update(bytes).digest("hex").slice(0, 16);
  return `${path}?v=${version}`;
}

async function start(t, respond) {
  const server = createServer(respond);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => server.close());
  const target = new URL(`http://127.0.0.1:${server.address().port}`);
  const app = await gateway(
    target,
    assets,
    async () => null,
    () => {},
    "one",
  );
  t.after(() => app.close());
  const other = `${cookiePrefix(target, "two")}session=other`;
  const cookie = `${other}; ${app.prefix}session=active; unrelated=ignored`;
  return { origin: app.origin, cookie, other };
}

test("desktop serves existing and replaced avatar bytes with the selected registration and version", async (t) => {
  const requests = [];
  let photo;
  const { origin, cookie } = await start(t, (req, res) => {
    requests.push([req.method, req.url, req.headers.cookie]);
    if (!photo) return res.writeHead(404).end();
    res.writeHead(200, {
      "content-type": "image/webp",
      "content-length": photo.length,
      "set-cookie": "unscoped=value",
      "cache-control": "public",
    });
    res.end(photo);
  });
  const headers = { cookie };
  for (const bytes of [blue, red]) {
    photo = bytes;
    const response = await fetch(origin + photoUrl(bytes), { headers });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("content-type"), "image/webp");
    assert.equal(response.headers.get("set-cookie"), null);
    assert.equal(response.headers.get("cache-control"), "no-store");
    assert.equal(response.headers.get("x-content-type-options"), "nosniff");
    assert.deepEqual(Buffer.from(await response.arrayBuffer()), bytes);
  }
  const head = await fetch(origin + path, { headers, method: "HEAD" });
  assert.equal(head.status, 200);
  assert.equal(head.headers.get("content-length"), String(red.length));
  photo = null;
  assert.equal((await fetch(origin + photoUrl(red), { headers })).status, 404);
  assert.deepEqual(requests, [
    ["GET", photoUrl(blue), "session=active"],
    ["GET", photoUrl(red), "session=active"],
    ["HEAD", path, "session=active"],
    ["GET", photoUrl(red), "session=active"],
  ]);
});

test("desktop rejects invalid avatar requests and preserves workspace denials", async (t) => {
  const requests = [];
  const { origin, cookie, other } = await start(t, (req, res) => {
    requests.push([req.url, req.headers.cookie, req.headers.authorization]);
    res.writeHead(401).end();
  });
  const url = origin + photoUrl(blue);
  for (const headers of [{}, { cookie: other }])
    assert.equal((await fetch(url, { headers })).status, 403);
  for (const suffix of ["/extra", "%2Fother", "?v=abc&extra=1", "?url=x"])
    assert.equal(
      (await fetch(origin + path + suffix, { headers: { cookie } })).status,
      404,
    );
  assert.equal(
    (await fetch(url, { method: "POST", headers: { cookie } })).status,
    405,
  );
  assert.equal(requests.length, 0);
  const denied = await fetch(url, {
    headers: { cookie, authorization: "Bearer ignored" },
  });
  assert.equal(denied.status, 401);
  assert.deepEqual(requests, [[photoUrl(blue), "session=active", undefined]]);
});

test("desktop never serves a workspace HTML page or redirect as an avatar", async (t) => {
  let status = 200;
  const { origin, cookie } = await start(t, (_req, res) => {
    res.writeHead(status, {
      "content-type": "text/html",
      location: "/",
    });
    res.end("<html>Sign in</html>");
  });
  for (const code of [200, 302]) {
    status = code;
    const response = await fetch(origin + photoUrl(blue), {
      headers: { cookie },
      redirect: "manual",
    });
    assert.equal(response.status, 502);
    assert.equal(response.headers.get("location"), null);
    assert.equal(await response.text(), "");
  }
});
