import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { once } from "node:events";
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { installer, product } from "../native/updates/manifest.mjs";

test("registered servers offer only newer signed Apple Silicon releases and verified bytes", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "signed update "));
  t.after(() => rm(root, { recursive: true, force: true }));
  const runtime = join(root, "runtime"),
    worker = join(runtime, "updates/worker.mjs");
  await mkdir(runtime);
  await cp(
    new URL("../native/updates", import.meta.url),
    join(runtime, "updates"),
    { recursive: true },
  );
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  await writeFile(
    join(runtime, "updates/public.pem"),
    publicKey.export({ type: "spki", format: "pem" }),
  );
  const app = { version: "0.1.9", build: "999999999999" };
  await writeFile(join(runtime, "release.json"), JSON.stringify(app));
  async function fixture(version, build) {
    const bytes = Buffer.from(`fixture release ${version}`);
    const data = Buffer.from(
      JSON.stringify({
        product,
        target: "darwin-arm64",
        version,
        build,
        size: bytes.length,
        sha256: createHash("sha256").update(bytes).digest("hex"),
      }),
    );
    const value = {
      desktop: { version, build },
      bytes,
      envelope: {
        payload: data.toString("base64"),
        signature: sign(null, data, privateKey).toString("base64"),
      },
      downloads: 0,
    };
    const server = createServer((req, res) => {
      if (req.url === "/api/commands/server.getInfo")
        return res.end(JSON.stringify({ desktop: value.desktop }));
      if (req.url.endsWith("/update.json"))
        return res.end(JSON.stringify(value.envelope));
      if (req.url.endsWith(`/${installer}`)) {
        value.downloads++;
        return res.end(value.bytes);
      }
      res.writeHead(404).end();
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    t.after(() => {
      server.closeAllConnections();
      server.close();
    });
    return Object.assign(value, {
      origin: `http://127.0.0.1:${server.address().port}`,
    });
  }
  const lower = await fixture("0.1.10", "aaaaaaaaaaaa"),
    higher = await fixture("0.1.11", "bbbbbbbbbbbb");
  async function check(origins, cacheName = "cache") {
    const child = spawn(
      process.execPath,
      [worker, "check", join(root, cacheName)],
      { stdio: ["pipe", "pipe", "inherit"] },
    );
    const end = once(child, "exit"),
      chunks = [];
    child.stdout.on("data", (d) => chunks.push(d));
    child.stdin.end(JSON.stringify({ origins, manual: false }));
    assert.equal((await end)[0], 0);
    return Buffer.concat(chunks)
      .toString()
      .trim()
      .split("\n")
      .map((s) => JSON.parse(s));
  }
  const origins = [lower.origin, higher.origin];
  const first = await check(origins);
  assert.deepEqual(
    first.map((s) => s.status),
    ["downloading", "ready"],
  );
  assert.deepEqual(first[1].app, app);
  assert.equal(first[1].target.version, "0.1.11");
  assert.equal(lower.downloads, 0);
  assert.deepEqual(
    await readFile(join(root, "cache/bbbbbbbbbbbb.dmg")),
    higher.bytes,
  );
  assert.equal((await check(origins)).at(-1).status, "ready");
  assert.equal(higher.downloads, 1);
  const signature = higher.envelope.signature;
  higher.envelope.signature = Buffer.alloc(64).toString("base64");
  assert.equal(
    (await check([higher.origin], "invalid")).at(-1).status,
    "download-error",
  );
  assert.equal(higher.downloads, 1);
  higher.envelope.signature = signature;
  higher.desktop = { version: "0.1.12", build: "bbbbbbbbbbbb" };
  assert.equal(
    (await check([higher.origin], "mismatch")).at(-1).status,
    "download-error",
  );
  higher.desktop = { version: "0.1.11", build: "bbbbbbbbbbbb" };
  higher.bytes = Buffer.from("truncated");
  assert.equal(
    (await check([higher.origin], "damaged")).at(-1).status,
    "download-error",
  );
  await assert.rejects(readFile(join(root, "damaged/pending.json")), {
    code: "ENOENT",
  });
  await writeFile(
    join(runtime, "release.json"),
    JSON.stringify({ version: "0.1.12", build: "cccccccccccc" }),
  );
  assert.equal((await check(origins)).at(-1).status, "up-to-date");
});

test("integrated recheck keeps the verified target and sanitized failure even when the feed is offline", async (t) => {
  const { integratedInstaller, integratedProduct } = await import(
    "../native/updates/manifest.mjs"
  );
  const { failureExitCode } = await import("../native/updates/failures.mjs");
  const root = await mkdtemp(join(tmpdir(), "integrated-update-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const updates = join(root, "updates");
  const cache = join(root, "cache");
  await cp(new URL("../native/updates", import.meta.url), updates, {
    recursive: true,
  });
  await mkdir(cache);
  const feed = "https://127.0.0.1:0/integrated-update.json";
  const build = "abcdef123456";
  const version = "0.1.10";
  const bytes = Buffer.from("cached installer");
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  await writeFile(
    join(updates, "public.pem"),
    publicKey.export({ type: "spki", format: "pem" }),
  );
  await writeFile(
    join(root, "release.json"),
    JSON.stringify({
      product: integratedProduct,
      updateFeedUrl: feed,
      version: "0.1.9",
      build: "999999999999",
    }),
  );
  const data = Buffer.from(
    JSON.stringify({
      product: integratedProduct,
      installer: integratedInstaller,
      target: "darwin-arm64",
      version,
      build,
      size: bytes.length,
      sha256: createHash("sha256").update(bytes).digest("hex"),
    }),
  );
  const envelope = {
    payload: data.toString("base64"),
    signature: sign(null, data, privateKey).toString("base64"),
  };
  await writeFile(
    join(cache, "pending.json"),
    JSON.stringify({ origin: feed, envelope }),
  );
  await writeFile(join(cache, build + ".dmg"), bytes);
  let requests = 0;
  const remote = createServer((_req, res) => {
    requests++;
    res.writeHead(404).end();
  });
  remote.listen(0, "127.0.0.1");
  await once(remote, "listening");
  t.after(() => remote.close());
  async function check(note) {
    await writeFile(join(cache, "install-failure.json"), JSON.stringify(note));
    const child = spawn(
      process.execPath,
      [join(updates, "worker.mjs"), "check", cache],
      { stdio: ["pipe", "pipe", "inherit"] },
    );
    const exit = once(child, "close");
    child.stdin.end(
      JSON.stringify({
        origins: [`http://127.0.0.1:${remote.address().port}`],
        manual: true,
      }),
    );
    const chunks = [];
    for await (const chunk of child.stdout) chunks.push(chunk);
    assert.equal((await exit)[0], 0);
    return JSON.parse(Buffer.concat(chunks));
  }
  for (const [failureStage, osCode, text] of [
    ["backup", "ENOSPC", /disk space/],
    ["backup", "EACCES", /permission/],
    ["preflight", "EPERM", /permission/],
    ["preflight", "UNKNOWN", /couldn’t start/],
  ]) {
    const code = failureExitCode(
      Object.assign(Error("private path /test"), { code: osCode }),
      failureStage === "backup" ? 75 : 76,
    );
    const result = await check({
      build,
      failureStage,
      code,
      failureReason: "private path /test",
    });
    assert.equal(result.status, "backup-error");
    assert.equal(result.failureStage, failureStage);
    assert.match(result.failureReason, text);
    assert.doesNotMatch(result.failureReason, /private path/);
    assert.deepEqual(result.target, {
      build,
      version,
      installerUrl: new URL(integratedInstaller, feed).href,
    });
  }
  const clean = await check({
    build: "cccccccccccc",
    failureStage: "backup",
    code: 73,
  });
  assert.equal(clean.status, "ready");
  assert.equal(clean.failureReason, undefined);
  assert.equal(requests, 0);
});
