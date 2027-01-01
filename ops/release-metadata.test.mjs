import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  allTargets,
  assetNames,
  checksums,
  downloadUrl,
  installers,
  repository,
  targetFiles,
  targetsFile,
} from "./release-assets.mjs";
import { generateMetadata, writeMetadata } from "./release-metadata.mjs";

const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");
const api = `https://api.github.com/repos/${repository}`;
const play =
  "https://play.google.com/store/apps/details?id=app.worksystem.mobile";

function fixture() {
  const releases = [];
  const blobs = new Map();
  const refs = new Map();
  const approvals = {};
  const stores = {};
  const calls = [];
  let latest;

  function publish(tag) {
    const commit = hash(tag).slice(0, 40);
    const release = {
      id: releases.length + 1,
      tag_name: tag,
      target_commitish: commit,
      name: `Work System ${tag.slice(1)}`,
      immutable: true,
      draft: false,
      prerelease: false,
      published_at: "2026-01-01T00:00:00Z",
      assets: [],
    };
    refs.set(tag, commit);
    releases.push(release);
    return release;
  }

  function set(release, name, text) {
    const url = downloadUrl(release.tag_name, name);
    blobs.set(url, text);
    release.assets = release.assets.filter((item) => item.name !== name);
    release.assets.push({
      name,
      browser_download_url: url,
      size: Buffer.byteLength(text),
      state: "uploaded",
      digest: `sha256:${hash(text)}`,
    });
  }

  function sums(release) {
    set(
      release,
      checksums,
      release.assets
        .filter((file) => file.name !== checksums)
        .map((file) => `${file.digest.slice(7)}  ${file.name}\n`)
        .join(""),
    );
  }

  function ship(version, selected = allTargets, previous = latest) {
    const tag = `v${version}`;
    const row = publish(tag);
    const commit = row.target_commitish;
    const entries = {};
    for (const name of assetNames(true)) {
      if (name === targetsFile || name === checksums) continue;
      const app = installers.find((item) => item.updateFile === name);
      const target =
        app?.target ?? allTargets.find((key) => targetFiles[key] === name);
      let text = name + tag;
      if (target && !selected.includes(target)) {
        text = blobs.get(downloadUrl(previous.row.tag_name, name));
      } else if (app) {
        const dmg = row.assets.find((asset) => asset.name === app.file);
        text = JSON.stringify({
          product: app.product,
          version,
          build: commit.slice(0, 12),
          sha256: dmg.digest.slice(7),
          size: dmg.size,
        });
      }
      set(row, name, text);
      if (target && !app) {
        entries[target] = selected.includes(target)
          ? {
              version,
              tag,
              commit,
              sha256: hash(text),
              url: downloadUrl(tag, name),
            }
          : previous.entries[target];
      }
    }
    if (tag !== "v0.1.1711")
      set(
        row,
        targetsFile,
        JSON.stringify({ schemaVersion: 1, targets: entries }),
      );
    sums(row);
    latest = { row, entries };
    return latest;
  }

  function mobile(target, version = "1.0.0") {
    const row = publish(`${target}-v${version}`);
    const names = { iphone: "iPhone", ipad: "iPad", android: "Android" };
    row.name = `Work System for ${names[target]} ${version}`;
    approvals[target] = [approvals[target], row.id].filter(Boolean).join(",");
    if (target === "android") {
      stores.android = `<link rel="canonical" href="${play}"><section>
        <h2>What’s new</h2><div itemprop="description">Work System ${version} (${row.target_commitish.slice(0, 12)})<br>Fixes</div></section>`;
    } else {
      const id = target === "iphone" ? 111 : 222;
      stores[target] = {
        resultCount: 1,
        results: [
          {
            kind: "software",
            bundleId:
              target === "iphone"
                ? "app.work-system.mobile"
                : "app.work-system.ipad",
            trackId: id,
            trackViewUrl: `https://apps.apple.com/kr/app/work-system/id${id}?mt=8`,
            currentVersionReleaseDate: "2026-01-01T00:00:00Z",
            version,
          },
        ],
      };
    }
    return row;
  }

  async function request(url, options) {
    calls.push(url);
    assert.equal(options.method ?? "GET", "GET");
    if (url.startsWith(`${api}/`)) {
      assert.equal(options.redirect, "error");
      assert.equal(options.headers.authorization, "Bearer fixture-only");
      if (url === `${api}/releases/latest`) return Response.json(latest.row);
      if (url.startsWith(`${api}/releases?per_page=100&page=`)) {
        const end = Number(new URL(url).searchParams.get("page")) * 100;
        return Response.json(releases.slice(end - 100, end));
      }
      if (url.startsWith(`${api}/git/ref/tags/`)) {
        const tag = url.split("/").at(-1);
        return Response.json({
          ref: `refs/tags/${tag}`,
          object: { type: "commit", sha: refs.get(tag) },
        });
      }
      assert.fail(url);
    }
    assert.equal(options.headers, undefined);
    if (blobs.has(url)) return new Response(blobs.get(url));
    const target = new Map([
      [`${play}&hl=en&gl=KR`, "android"],
      [
        "https://itunes.apple.com/lookup?bundleId=app.work-system.mobile&country=kr",
        "iphone",
      ],
      [
        "https://itunes.apple.com/lookup?bundleId=app.work-system.ipad&country=kr",
        "ipad",
      ],
    ]).get(url);
    assert.ok(target, url);
    if (!stores[target]) return new Response(null, { status: 404 });
    return target === "android"
      ? new Response(stores[target])
      : Response.json(stores[target]);
  }

  // Synthetic manifests exercise the binding checks without a signing key.
  function verify(data, key, product) {
    assert.match(key.toString(), /BEGIN PUBLIC KEY/);
    assert.equal(data.product, product);
    return data;
  }
  const generate = (options) =>
    generateMetadata({
      token: "fixture-only",
      approvals,
      request,
      verify,
      ...options,
    });
  const legacy = ship("0.1.1711");
  return {
    generate,
    ship,
    mobile,
    publish,
    request,
    legacy,
    refs,
    releases,
    set,
    sums,
    approvals,
    calls,
    blobs,
    stores,
  };
}

test("the first transition retains the two original signed installer URLs and writes only JSON", async (t) => {
  const f = fixture();
  const before = await f.generate();
  assert.deepEqual(before, { schemaVersion: 1, targets: f.legacy.entries });
  const current = f.ship("0.1.1712", ["docker"]);
  const metadata = await f.generate();
  assert.deepEqual(metadata.targets, {
    ...before.targets,
    docker: current.entries.docker,
  });
  const root = await mkdtemp(join(tmpdir(), "metadata-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const directory = join(root, "pages");
  await writeMetadata(directory, metadata);
  assert.deepEqual((await readdir(directory)).sort(), [
    "desktop.json",
    "docker.json",
    "integrated.json",
    "latest.json",
  ]);
  const read = async (name) =>
    JSON.parse(await readFile(join(directory, `${name}.json`), "utf8"));
  assert.deepEqual(await read("latest"), metadata);
  for (const target of allTargets)
    assert.deepEqual(await read(target), {
      schemaVersion: 1,
      target,
      ...metadata.targets[target],
    });
  await assert.rejects(writeMetadata(directory, metadata), { code: "EEXIST" });
});

test("each single-target update leaves the other five unchanged", async () => {
  const f = fixture();
  for (const target of ["iphone", "ipad", "android"]) f.mobile(target);
  let before = await f.generate();
  assert.equal(Object.keys(before.targets).length, 6);
  assert.equal(
    before.targets.iphone.url,
    "https://apps.apple.com/kr/app/id111",
  );
  assert.equal(before.targets.ipad.url, "https://apps.apple.com/kr/app/id222");
  assert.equal(before.targets.android.url, play);
  let patch = 8;
  for (const target of Object.keys(before.targets)) {
    const version = `1.0.${patch++}`;
    if (allTargets.includes(target)) f.ship(version, [target]);
    else f.mobile(target, version);
    const after = await f.generate();
    assert.equal(after.targets[target].version, version);
    assert.deepEqual(after.targets, {
      ...before.targets,
      [target]: after.targets[target],
    });
    before = after;
  }
  const together = f.ship("1.1.0", ["desktop", "docker"]);
  assert.deepEqual((await f.generate()).targets, {
    ...before.targets,
    ...together.entries,
  });
});

test("a newer release during verification supersedes old or reordered events", async () => {
  const f = fixture();
  f.ship("0.1.1712", ["desktop"]);
  let current;
  const slow = f.generate({
    request: async (url, options) => {
      if (!current && url.endsWith("/SHA256SUMS"))
        current = f.ship("0.1.1713", ["integrated"]);
      return f.request(url, options);
    },
  });
  const fast = f.generate();
  const [a, b] = await Promise.all([slow, fast]);
  assert.deepEqual(a.targets, current.entries);
  assert.deepEqual(a, b);
  f.releases.reverse();
  assert.deepEqual(await f.generate(), b);
});

test("pagination, drafts, prereleases, test tags and unapproved stores", async () => {
  const f = fixture();
  for (let i = 0; i < 102; i++) f.publish(`test-${i}`);
  f.mobile("ipad").draft = true;
  f.mobile("iphone").prerelease = true;
  f.mobile("android").assets.push({ name: "testing.apk" });
  f.mobile("iphone", "2.0.0-test");
  f.mobile("iphone", "2.0.1").name = "TestFlight";
  f.mobile("ipad", "1.0.1").immutable = false;
  const current = f.ship("0.1.1721", ["integrated"]);
  const next = f.mobile("android", "1.0.2");
  delete f.approvals.android;
  assert.deepEqual((await f.generate()).targets, current.entries);
  assert.ok(f.calls.includes(`${api}/releases?per_page=100&page=2`));
  assert.ok(
    f.calls.every(
      (url) => url.startsWith(api) || url.startsWith("https://github.com/"),
    ),
  );
  await assert.rejects(
    f.generate({
      request: (url, options) =>
        url.endsWith("/releases/latest")
          ? Response.json(next)
          : f.request(url, options),
    }),
    /GitHub Latest/,
  );
});

test("only the approved version actually live on the correct store is eligible", async () => {
  const f = fixture();
  f.mobile("iphone");
  const live = f.stores.iphone;
  f.mobile("iphone", "2.0.0");
  f.stores.iphone = live;
  f.mobile("ipad");
  f.stores.ipad.results[0].bundleId = "another.app";
  f.mobile("android");
  const listing = f.stores.android;
  for (const page of [
    null,
    listing.replace(play, `${play}.other`),
    listing.replace("1.0.0", "1.0.1"),
    listing.replace(/\([a-f0-9]{12}\)/, "(000000000000)"),
    listing.replace("What’s new", "Reviews"),
    `<script>${listing}</script>`,
  ]) {
    f.stores.android = page;
    const { targets } = await f.generate();
    assert.equal(targets.iphone.version, "1.0.0");
    assert.equal(targets.android, undefined);
    assert.equal(targets.ipad, undefined);
  }
  f.stores.iphone.results[0].currentVersionReleaseDate = "2999-01-01T00:00:00Z";
  assert.deepEqual((await f.generate()).targets, f.legacy.entries);
  f.stores.iphone = { resultCount: 0, results: [] };
  assert.deepEqual((await f.generate()).targets, f.legacy.entries);
  await assert.rejects(
    f.generate({
      request: (url, options) =>
        url.startsWith("https://itunes.")
          ? new Response(null, { status: 503 })
          : f.request(url, options),
    }),
    /Store lookup failed/,
  );
});

test("authentication, real signature, digest, asset host, commit and carried release are mandatory", async () => {
  const f = fixture();
  await assert.rejects(f.generate({ token: "" }), /token/);
  await assert.rejects(
    f.generate({ verify: undefined }),
    /Invalid signed release/,
  );
  const current = f.ship("0.1.1712", ["docker"]);
  const url = downloadUrl(current.row.tag_name, targetsFile);
  const original = f.blobs.get(url);
  f.blobs.set(url, `${original} `);
  await assert.rejects(f.generate(), /checksum mismatch/);
  const index = JSON.parse(original);
  index.targets.docker.url = "https://example.org/unapproved";
  f.set(current.row, targetsFile, JSON.stringify(index));
  f.sums(current.row);
  await assert.rejects(f.generate(), /Invalid release-targets.json/);
  f.set(current.row, targetsFile, original);
  f.sums(current.row);
  const base = f.legacy.row;
  f.refs.set(base.tag_name, "a".repeat(40));
  await assert.rejects(f.generate(), /commit does not match/);
  f.refs.set(base.tag_name, base.target_commitish);
  base.draft = true;
  await assert.rejects(f.generate(), /Missing or inconsistent/);
  base.draft = false;
  base.assets[0].browser_download_url = "https://example.org/unverified";
  await assert.rejects(f.generate(), /Invalid GitHub asset/);
});

test("stale compatibility copies and unverifiable history never replace a good deployment", async () => {
  const f = fixture();
  f.ship("0.1.1712", ["desktop"]);
  const current = f.ship("0.1.1713", ["docker"], f.legacy);
  await assert.rejects(f.generate(), /rolled back/);
  f.set(current.row, checksums, "incorrect\n");
  await assert.rejects(f.generate(), /SHA256SUMS/);
  current.row.assets = current.row.assets.filter(
    (item) => item.name !== targetsFile,
  );
  await assert.rejects(f.generate(), /GitHub Latest/);
});

test("signed fields must match the authenticated installer, even with consistent checksums", async () => {
  const f = fixture();
  const row = f.legacy.row;
  const name = installers[0].updateFile;
  const feed = JSON.parse(f.blobs.get(downloadUrl(row.tag_name, name)));
  for (const change of [
    { build: "bad" },
    { version: "0.1.1712" },
    { sha256: hash("wrong") },
    { size: 1 },
  ]) {
    f.set(row, name, JSON.stringify({ ...feed, ...change }));
    f.sums(row);
    await assert.rejects(f.generate(), /Signed manifest mismatch/);
  }
});

test("a store release during a Mac refresh is observed even though Latest stays put", async () => {
  const f = fixture();
  const previous = f.mobile("iphone");
  const current = f.mobile("iphone", "1.0.1");
  const released = f.releases.pop();
  const result = await f.generate({
    request: (url, options) => {
      if (url.endsWith("/SHA256SUMS") && !f.releases.includes(released))
        f.releases.push(released);
      return f.request(url, options);
    },
  });
  assert.notEqual(previous.id, current.id);
  assert.equal(result.targets.iphone.tag, current.tag_name);
  assert.deepEqual(result.targets.desktop, f.legacy.entries.desktop);
});

test("annotated tags must resolve to the same commit as the release", async () => {
  const f = fixture();
  const { tag_name: tag, target_commitish: commit } = f.legacy.row;
  const sha = "d".repeat(40);
  const annotation = { tag, sha, object: { type: "commit", sha: commit } };
  const request = (url, options) => {
    if (url === `${api}/git/ref/tags/${tag}`)
      return Response.json({
        ref: `refs/tags/${tag}`,
        object: { type: "tag", sha },
      });
    if (url === `${api}/git/tags/${sha}`) return Response.json(annotation);
    return f.request(url, options);
  };
  assert.deepEqual((await f.generate({ request })).targets, f.legacy.entries);
  annotation.object.sha = "f".repeat(40);
  await assert.rejects(f.generate({ request }), /commit does not match/);
});

test("a published event cannot deploy an older list while the new release is still a draft in the API", async () => {
  const f = fixture();
  const row = f.mobile("ipad");
  let first = true;
  const result = await f.generate({
    publishedId: String(row.id),
    request: (url, options) => {
      if (first && url.includes("/releases?")) {
        first = false;
        return Response.json([f.legacy.row, { ...row, draft: true }]);
      }
      return f.request(url, options);
    },
  });
  assert.equal(result.targets.ipad.tag, row.tag_name);
});

test("a compatibility manifest cannot introduce store records or change the public target schema", async () => {
  const f = fixture();
  const { row, entries } = f.ship("0.1.1722");
  for (const patch of [
    { android: { tag: "android-v1.0.0" } },
    { docker: { ...entries.docker, version: "0.1.1723" } },
    {
      docker: {
        ...entries.docker,
        sha256: entries.docker.sha256.toUpperCase(),
      },
    },
    { docker: { ...entries.docker, tag: "v0.1.1722-test" } },
    {
      docker: { ...entries.docker, commit: row.target_commitish.slice(0, 12) },
    },
  ]) {
    f.set(
      row,
      targetsFile,
      JSON.stringify({ schemaVersion: 1, targets: { ...entries, ...patch } }),
    );
    f.sums(row);
    await assert.rejects(
      f.generate(),
      /Invalid (release-targets.json|original release)/,
    );
  }
});
