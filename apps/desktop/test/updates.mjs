import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { once } from "node:events";
import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { failureExitCode } from "../native/updates/failures.mjs";
import {
  desktopUpdateFile,
  githubDesktopUpdateFeed,
  githubUpdateFeed,
  installer,
  integratedInstaller,
  integratedProduct,
  product,
} from "../native/updates/manifest.mjs";

const bytes = "test installer";
const build = "abcdef123456";
const version = "0.1.10";
const desktopDmg =
  "https://github.com/dalphakr/work-system/releases/download/v0.1.10/Work-System-macOS-arm64.dmg";
const integratedDmg =
  "https://github.com/dalphakr/work-system/releases/download/v0.1.10/Work-System-Integrated-macOS-arm64.dmg";
const redirected = "https://release-assets.githubusercontent.com/example/";
const desktop = {
  product,
  updateFeedUrl: githubDesktopUpdateFeed,
  desktopUpdateProtocol: 1,
};
const integrated = {
  product: integratedProduct,
  updateFeedUrl: githubUpdateFeed,
  integratedUpdateProtocol: 1,
};

async function fixture(t, config = desktop) {
  const root = await mkdtemp(join(tmpdir(), "signed update "));
  t.after(() => rm(root, { recursive: true, force: true }));
  const updates = join(root, "updates");
  const cache = join(root, "cache");
  await cp(new URL("../native/updates", import.meta.url), updates, {
    recursive: true,
  });
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  await writeFile(
    join(updates, "public.pem"),
    publicKey.export({ type: "spki", format: "pem" }),
  );
  const app = { ...config, version: "0.1.9", build: "999999999999" };
  await writeFile(join(root, "release.json"), JSON.stringify(app));
  function signed(overrides = {}) {
    const data = Buffer.from(
      JSON.stringify({
        product: app.product,
        installer:
          app.product === integratedProduct ? integratedInstaller : installer,
        target: "darwin-arm64",
        version,
        build,
        size: bytes.length,
        sha256: createHash("sha256").update(bytes).digest("hex"),
        ...overrides,
      }),
    );
    return {
      payload: data.toString("base64"),
      signature: sign(null, data, privateKey).toString("base64"),
    };
  }
  const mock = join(root, "network.mjs");
  await writeFile(
    mock,
    `
    import {appendFileSync} from "node:fs";
    const routes = JSON.parse(process.env.TEST_ROUTES);
    globalThis.fetch = async (url, options) => {
      appendFileSync(process.env.TEST_LOG, String(url)+"\\n");
      const result = routes[String(url)];
      if (!result || options.redirect !== "manual" || options.method || options.headers || options.body)
        throw Error("unexpected request");
      if (result.location) return new Response(null,{status:302,headers:result});
      return new Response(result.body);
    };
  `,
  );
  async function check(routes = {}, request = {}) {
    const log = join(root, "requests.log");
    await writeFile(log, "");
    const child = spawn(
      process.execPath,
      ["--import", mock, join(updates, "worker.mjs"), "check", cache],
      {
        stdio: ["pipe", "pipe", "inherit"],
        env: {
          ...process.env,
          TEST_ROUTES: JSON.stringify(routes),
          TEST_LOG: log,
        },
      },
    );
    const exit = once(child, "close");
    child.stdin.end(JSON.stringify(request));
    const chunks = [];
    for await (const chunk of child.stdout) chunks.push(chunk);
    assert.equal((await exit)[0], 0);
    const snapshots = Buffer.concat(chunks)
      .toString()
      .trim()
      .split("\n")
      .map((s) => JSON.parse(s));
    const requests = (await readFile(log, "utf8")).trim().split("\n");
    return {
      last: snapshots.at(-1),
      statuses: snapshots.map((s) => s.status),
      requests,
    };
  }
  return { app, cache, check, signed };
}

for (const config of [desktop, integrated]) {
  const feed = config.updateFeedUrl;
  const dmg = config === desktop ? desktopDmg : integratedDmg;
  test(`${config.product} follows HTTPS redirects and pins the installer to the signed GitHub tag`, async (t) => {
    const { app, cache, check, signed } = await fixture(t, config);
    if (config === desktop) {
      assert.equal(desktopUpdateFile, "desktop-update.json");
      assert.equal(
        feed,
        "https://github.com/dalphakr/work-system/releases/latest/download/desktop-update.json",
      );
    }
    const envelope = signed();
    const routes = {
      [feed]: { location: `${redirected}manifest` },
      [`${redirected}manifest`]: { body: JSON.stringify(envelope) },
      [dmg]: { location: `${redirected}installer` },
      [`${redirected}installer`]: { body: bytes },
    };
    const ready = await check(routes);
    assert.deepEqual(ready.requests, Object.keys(routes));
    assert.deepEqual(ready.statuses, ["downloading", "ready"]);
    assert.deepEqual(ready.last.app, app);
    assert.deepEqual(ready.last.target, {
      version,
      build,
      installerUrl: dmg,
    });
    assert.equal(await readFile(join(cache, `${build}.dmg`), "utf8"), bytes);
    assert.deepEqual(
      JSON.parse(await readFile(join(cache, "pending.json"), "utf8")),
      { origin: feed, envelope },
    );
    const cached = await check(routes, { origins: ["https://example.org"] });
    assert.deepEqual(cached.statuses, ["ready"]);
    assert.deepEqual(cached.requests, [feed, `${redirected}manifest`]);
  });

  test(`${config.product} refuses insecure redirects and damaged installers`, async (t) => {
    const { cache, check, signed } = await fixture(t, config);
    const blocked = await check({
      [feed]: { location: "http://example.org/manifest" },
    });
    assert.equal(blocked.last.status, "download-error");
    assert.deepEqual(blocked.requests, [feed]);
    for (const body of [bytes.toUpperCase(), "truncated", `${bytes}!`]) {
      const wrong = await check({
        [feed]: { body: JSON.stringify(signed()) },
        [dmg]: { body },
      });
      assert.deepEqual(wrong.statuses, ["downloading", "download-error"]);
      await assert.rejects(readFile(join(cache, "pending.json")), {
        code: "ENOENT",
      });
    }
  });

  test(`${config.product} ignores signed releases at or below the current version`, async (t) => {
    const { check, signed } = await fixture(t, config);
    for (const version of ["0.1.9", "0.1.8"]) {
      const current = await check({
        [feed]: { body: JSON.stringify(signed({ version })) },
      });
      assert.equal(current.last.status, "up-to-date");
      assert.deepEqual(current.requests, [feed]);
    }
  });
}

test("desktop ignores workspace URLs and rejects invalid or mismatched signed releases", async (t) => {
  const origin = "https://example.org";
  const { check, signed } = await fixture(t, {
    ...desktop,
    updateFeedUrl: origin,
  });
  for (const envelope of [
    { ...signed(), signature: Buffer.alloc(64).toString("base64") },
    signed({ installer: undefined }),
    signed({ installer: integratedInstaller }),
    signed({ product: integratedProduct }),
    signed({ target: "darwin-x64" }),
    signed({ version: "0.1.10/other" }),
  ]) {
    const result = await check(
      { [githubDesktopUpdateFeed]: { body: JSON.stringify(envelope) } },
      { origins: [origin] },
    );
    assert.deepEqual(result.statuses, ["download-error"]);
    assert.deepEqual(result.requests, [githubDesktopUpdateFeed]);
  }
});

test("desktop keeps the newest verified download if GitHub Latest moves backwards", async (t) => {
  const { check, signed } = await fixture(t);
  const feed = githubDesktopUpdateFeed;
  const older = {
    [feed]: { body: JSON.stringify(signed()) },
    [desktopDmg]: { body: bytes },
  };
  assert.equal((await check(older)).last.status, "ready");
  const nextDmg = desktopDmg.replace("0.1.10", "0.1.11");
  const next = await check({
    [feed]: {
      body: JSON.stringify(
        signed({ version: "0.1.11", build: "bbbbbbbbbbbb" }),
      ),
    },
    [nextDmg]: { body: bytes },
  });
  assert.deepEqual(next.requests, [feed, nextDmg]);
  assert.equal(next.last.status, "ready");
  assert.equal(next.last.target.installerUrl, nextDmg);
  const rollback = await check(older);
  assert.deepEqual(rollback.requests, [feed]);
  assert.deepEqual(rollback.last, next.last);
});

test("desktop retries offline only with a verified download from the official feed", async (t) => {
  const { cache, check, signed } = await fixture(t);
  const feed = githubDesktopUpdateFeed;
  const envelope = signed();
  const routes = {
    [feed]: { body: JSON.stringify(envelope) },
    [desktopDmg]: { body: bytes },
  };
  const ready = await check(routes);
  assert.equal(ready.last.status, "ready");
  const note = join(cache, "install-failure.json");
  await writeFile(note, build);
  const failed = await check();
  assert.equal(failed.last.status, "install-error");
  assert.deepEqual(failed.last.target, ready.last.target);
  const retry = await check({}, { manual: true });
  assert.deepEqual(retry.requests, [feed]);
  assert.deepEqual(retry.last, ready.last);
  await assert.rejects(readFile(note), { code: "ENOENT" });

  const pending = join(cache, "pending.json");
  const origin = "https://example.org";
  await writeFile(pending, JSON.stringify({ origin, envelope }));
  const stale = await check({}, { origins: [origin], manual: true });
  assert.deepEqual(stale.requests, [feed]);
  assert.equal(stale.last.status, "download-error");
  await writeFile(
    pending,
    JSON.stringify({
      origin: feed,
      envelope: signed({ installer: undefined }),
    }),
  );
  assert.equal((await check()).last.status, "download-error");
  await writeFile(pending, JSON.stringify({ origin: feed, envelope }));
  await writeFile(join(cache, `${build}.dmg`), bytes.toUpperCase());
  assert.equal((await check()).last.status, "download-error");
  assert.deepEqual((await check(routes)).statuses, ["downloading", "ready"]);
});

test("integrated recheck keeps the verified target and sanitized failure even when the custom feed is offline", async (t) => {
  const feed = "https://example.org/custom/integrated-update.json";
  const { cache, check, signed } = await fixture(t, {
    ...integrated,
    updateFeedUrl: feed,
  });
  const dmg = new URL(integratedInstaller, feed).href;
  const ready = await check({
    [feed]: { body: JSON.stringify(signed()) },
    [dmg]: { body: bytes },
  });
  assert.equal(ready.last.status, "ready");
  assert.deepEqual(ready.requests, [feed, dmg]);
  async function recheck(note) {
    await writeFile(join(cache, "install-failure.json"), JSON.stringify(note));
    const result = await check({}, { manual: true });
    assert.deepEqual(result.requests, [feed]);
    return result.last;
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
    const result = await recheck({
      build,
      failureStage,
      code,
      failureReason: "private path /test",
    });
    assert.equal(result.status, "backup-error");
    assert.equal(result.failureStage, failureStage);
    assert.match(result.failureReason, text);
    assert.doesNotMatch(result.failureReason, /private path/);
    assert.deepEqual(result.target, { build, version, installerUrl: dmg });
  }
  const clean = await recheck({
    build: "cccccccccccc",
    failureStage: "backup",
    code: 73,
  });
  assert.equal(clean.status, "ready");
  assert.equal(clean.failureReason, undefined);
});
