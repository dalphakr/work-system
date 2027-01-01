import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import {
  publicNotices,
  sourceArchive,
} from "../../../ops/compliance/distribution.mjs";
import {
  allTargets,
  checksums,
  checkTarget,
  dockerArchive,
  dockerContext,
  downloadUrl,
  installers,
  manifest,
  requirePublisher,
  targetFiles,
  targetsFile,
  verifyUpdateSource,
} from "../../../ops/release-assets.mjs";
import {
  preparePrevious,
  releaseOptions,
} from "../../../ops/release-bundle.mjs";
import {
  checkReleasePolicy,
  releaseNotes,
  verifyDownloads,
} from "../../../ops/release-github.mjs";
import {
  finish,
  handoff as publish,
} from "../../../ops/release-publication.mjs";
import { workflowActor } from "../../../ops/release-runner.mjs";
import { releaseVersion } from "../../../ops/release-version.mjs";
import {
  desktopInstallerUrl,
  desktopUpdateFile,
  githubDesktopUpdateFeed,
  githubUpdateFeed,
  integratedInstaller,
  integratedInstallerUrl,
  integratedUpdateFile,
  signedRelease,
} from "../native/updates/manifest.mjs";

const commit = "1".repeat(40);
const candidate = { tag: "v0.1.1666", commit };
const current = { latest: "v0.1.1665", main: commit, existing: false };
const temp = async (t) => {
  const path = await mkdtemp(join(tmpdir(), "release test "));
  t.after(() => rm(path, { recursive: true, force: true }));
  return path;
};
test("first-parent numbering ignores side commits and rejects shallow histories", async (t) => {
  const dir = await temp(t);
  const git = (...args) =>
    execFileSync("git", args, {
      cwd: dir,
      encoding: "utf8",
      stdio: "pipe",
    }).trim();
  git("init", "-b", "main");
  git("config", "user.name", "Release Test");
  git("config", "user.email", "test@example.invalid");
  git("config", "commit.gpgsign", "false");
  git("commit", "--allow-empty", "-m", "initial");
  assert.equal(releaseVersion(dir), "0.1.1");
  assert.throws(() => releaseVersion(dir, "HEAD", true), /release history/);
  git("switch", "-c", "side");
  git("commit", "--allow-empty", "-m", "side");
  git("switch", "main");
  git("merge", "--no-ff", "side", "-m", "merge");
  assert.equal(releaseVersion(dir), "0.1.2");
  const shallow = join(dir, "shallow");
  git("clone", "--depth=1", "--no-local", dir, shallow);
  assert.throws(() => releaseVersion(shallow), /full Git history/);
});

test("build-only packages Docker and both installers without a signing key", async (t) => {
  const dir = await temp(t);
  const repo = resolve(import.meta.dirname, "../../..");
  const hash = execFileSync("git", ["rev-parse", "HEAD"], {
    cwd: repo,
    encoding: "utf8",
  }).trim();
  const out = join(dir, "out");
  await mkdir(out);
  await dockerContext(repo, dir, out, "0.1.1666", hash);
  const file = execFileSync(
    "tar",
    ["-xOzf", join(out, dockerArchive), "./Dockerfile"],
    { encoding: "utf8" },
  );
  assert.match(file, /VERSION="0\.1\.1666"/);
  assert.ok(file.includes(hash));
  for (const app of installers)
    await writeFile(join(out, app.file), app.product);
  const assets = await manifest(out);
  assert.deepEqual(
    assets.map((a) => a.name),
    [
      "Work-System-macOS-arm64.dmg",
      "Work-System-Integrated-macOS-arm64.dmg",
      "Work-System-Server-Docker.tar.gz",
      "LICENSE",
      "NOTICE",
      "THIRD-PARTY-NOTICES.txt",
      "sbom.cdx.json",
      "SHA256SUMS",
    ],
  );
  assert.equal(
    (await readFile(join(out, "SHA256SUMS"), "utf8")).trim().split("\n").length,
    7,
  );
  const inventory = JSON.parse(
    await readFile(join(out, "sbom.cdx.json"), "utf8"),
  );
  assert.equal(inventory.metadata.component.version, "0.1.1666");
  assert.equal(inventory.metadata.component.properties[0].value, hash);
  assert.ok(inventory.components.some((x) => x.name === "option-ext"));
  const names = execFileSync("tar", ["-tzf", join(out, dockerArchive)], {
    encoding: "utf8",
  }).split("\n");
  for (const name of [
    ...publicNotices,
    "THIRD_PARTY_NOTICES.md",
    "licenses/npm/components.json",
    "licenses/cargo/notices.txt",
  ])
    assert.ok(names.includes("./" + name), name);
});

test("GitHub Latest supplies the feed and the signed version pins the installer", () => {
  assert.equal(
    githubDesktopUpdateFeed,
    "https://github.com/dalphakr/work-system/releases/latest/download/desktop-update.json",
  );
  assert.equal(
    desktopInstallerUrl("0.1.1686"),
    "https://github.com/dalphakr/work-system/releases/download/v0.1.1686/Work-System-macOS-arm64.dmg",
  );
  assert.equal(
    githubUpdateFeed,
    "https://github.com/dalphakr/work-system/releases/latest/download/integrated-update.json",
  );
  assert.equal(
    integratedInstallerUrl(githubUpdateFeed, "0.1.1676"),
    "https://github.com/dalphakr/work-system/releases/download/v0.1.1676/Work-System-Integrated-macOS-arm64.dmg",
  );
  assert.equal(
    integratedInstallerUrl("https://example.org/custom/feed.json", "0.1.1676"),
    "https://example.org/custom/" + integratedInstaller,
  );
});

test("only publish apps with the right product, protocol and GitHub feed", () => {
  for (const app of installers) {
    const other = installers.find((item) => item !== app);
    const metadata = {
      product: app.product,
      [app.protocol]: 1,
      updateFeedUrl: app.feed,
    };
    verifyUpdateSource(app, metadata);
    for (const change of [
      { product: other.product },
      { [app.protocol]: 2 },
      { updateFeedUrl: other.feed },
      { updateFeedUrl: "https://workspace.example/updates.json" },
    ]) {
      assert.throws(
        () => verifyUpdateSource(app, { ...metadata, ...change }),
        /Unexpected update source/,
      );
    }
  }
});

async function dockerFixture(dir, { tag, commit }) {
  await writeFile(
    join(dir, "Dockerfile"),
    `ARG WORK_SYSTEM_RELEASE_VERSION="${tag.slice(1)}"\nARG WORK_SYSTEM_RELEASE_COMMIT="${commit}"\n`,
  );
  execFileSync("tar", [
    "-czf",
    join(dir, dockerArchive),
    "-C",
    dir,
    "./Dockerfile",
  ]);
}

function signedFixture(app, { tag, commit }, dmg, privateKey, overrides = {}) {
  const data = Buffer.from(
    JSON.stringify({
      version: tag.slice(1),
      build: commit.slice(0, 12),
      product: app.product,
      installer: app.file,
      target: "darwin-arm64",
      size: dmg.length,
      sha256: createHash("sha256").update(dmg).digest("hex"),
      ...overrides,
    }),
  );
  return JSON.stringify({
    payload: data.toString("base64"),
    signature: sign(null, data, privateKey).toString("base64"),
  });
}

test("publication binds each signed feed to its product, DMG and commit", async (t) => {
  const dir = await temp(t);
  await dockerFixture(dir, candidate);
  for (const file of [
    ...publicNotices,
    sourceArchive,
    ...installers.map((item) => item.file),
  ])
    await writeFile(join(dir, file), file);
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const update = { ...candidate, publicKey };
  const signMetadata = (app, overrides = {}) =>
    writeFile(
      join(dir, app.updateFile),
      signedFixture(
        app,
        candidate,
        Buffer.from(app.file),
        privateKey,
        overrides,
      ),
    );
  for (const app of installers) {
    await assert.rejects(manifest(dir, update), { code: "ENOENT" });
    await signMetadata(app);
  }
  const files = await manifest(dir, update);
  assert.deepEqual(
    files.map(({ name }) => name),
    assets.map(({ name }) => name),
  );
  const sums = await readFile(join(dir, "SHA256SUMS"), "utf8");
  await assert.rejects(
    manifest(dir, {
      ...update,
      publicKey: generateKeyPairSync("ed25519").publicKey,
    }),
    /Invalid release signature/,
  );
  for (const app of installers) {
    const other = installers.find((item) => item !== app);
    const feed = files.find(({ name }) => name === app.updateFile);
    assert.ok(
      sums.includes(feed.digest.slice(7) + "  " + app.updateFile + "\n"),
    );
    for (const mismatch of [
      { version: "0.1.9" },
      { build: "123456789abc" },
      { size: 2 },
      { sha256: "a".repeat(64) },
      { product: other.product },
      { installer: other.file },
      { installer: undefined },
    ]) {
      await signMetadata(app, mismatch);
      await assert.rejects(
        manifest(dir, update),
        /Signed update|Invalid signed release/,
      );
    }
    await signMetadata(app);
  }
});

test("never overwrite an existing release, downgrade Latest, or ship a different main", () => {
  assert.doesNotThrow(() => checkTarget(current, candidate));
  for (const props of [
    { latest: "v0.1.1666" },
    { latest: "v0.1.2000" },
    { latest: "v0.2.0" },
    { latest: "invalid" },
    { existing: true },
    { main: "2".repeat(40) },
  ])
    assert.throws(() => checkTarget({ ...current, ...props }, candidate));
});

const assets = [
  ...installers.map(({ file }) => file),
  dockerArchive,
  ...publicNotices,
  desktopUpdateFile,
  integratedUpdateFile,
  sourceArchive,
  "release-targets.json",
  "SHA256SUMS",
].map((name, i) => ({
  name,
  size: i + 1,
  digest: "sha256:" + i.toString(16).repeat(64),
}));

const organization = { id: 112740688 };
const member = { id: 42, login: "publisher" };
const other = { id: 123, login: "publisher" };
const membership = { state: "active", user: member, organization };
function fakeGitHub() {
  const events = [];
  const record = {
    id: 4,
    author: member,
    draft: true,
    prerelease: false,
    tag_name: candidate.tag,
    target_commitish: commit,
    assets: [],
    html_url: "published",
  };
  const github = {
    publisher: () => requirePublisher(membership),
    checkPolicy() {
      checkReleasePolicy(
        { owner: organization, permissions: { push: true, admin: false } },
        () => assert.fail("admin endpoint"),
      );
    },
    target(id) {
      events.push(id ? "recheck" : "preflight");
      return current;
    },
    create(carried) {
      record.name = "Work System " + record.tag_name.slice(1);
      record.body = releaseNotes(record.tag_name, carried);
      events.push("create");
      return record.id;
    },
    upload(id, name) {
      assert.equal(id, 4);
      events.push(name);
      record.assets.push({
        ...assets.find((a) => a.name === name),
        state: "uploaded",
        uploader: member,
      });
    },
    release() {
      events.push("verify");
      return record;
    },
    reserve(value) {
      events.push("reserve");
      record.annotation = value;
    },
    reservation() {
      return record.annotation;
    },
    dispatch() {
      events.push("dispatch");
    },
    promote(_id, _test, verify) {
      verify(record);
      events.push("promote");
      record.draft = false;
      record.immutable = true;
    },
    latest() {
      events.push("latest");
      return record;
    },
  };
  return { events, record, github };
}
test("missing a signed update or the target index prevents draft creation", async () => {
  const { events, github } = fakeGitHub();
  for (const file of [
    ...installers.map((app) => app.updateFile),
    targetsFile,
  ]) {
    await assert.rejects(
      publish(
        github,
        candidate,
        assets.filter(({ name }) => name !== file),
      ),
      /Incomplete public distribution/,
    );
  }
  assert.deepEqual(events, []);
});
test("a complete verified draft is reserved and handed off without local promotion", async () => {
  const { events, github } = fakeGitHub();
  assert.equal(await publish(github, candidate, assets), 4);
  assert.deepEqual(events, [
    "preflight",
    "create",
    ...assets.map((a) => a.name),
    "verify",
    "recheck",
    "reserve",
    "dispatch",
  ]);
});
for (const [scenario, change] of Object.entries({
  otherAuthor: (record) => {
    record.author = other;
  },
  otherUploader: (record) => {
    record.assets[0].uploader = other;
  },
  missing: (record) => record.assets.pop(),
  missingNotices: (record) => {
    record.assets = record.assets.filter(
      ({ name }) => name !== "THIRD-PARTY-NOTICES.txt",
    );
  },
  missingDesktopFeed: (record) => {
    record.assets = record.assets.filter(
      ({ name }) => name !== desktopUpdateFile,
    );
  },
  missingIntegratedFeed: (record) => {
    record.assets = record.assets.filter(
      ({ name }) => name !== integratedUpdateFile,
    );
  },
  extra: (record) => record.assets.push(record.assets[0]),
  corrupted: (record) => {
    record.assets[1].digest = "wrong";
  },
  partial: (record) => {
    record.assets[0].size--;
  },
  pending: (record) => {
    record.assets[0].state = "open";
  },
  wrongCommit: (record) => {
    record.target_commitish = "main";
  },
  wrongTag: (record) => {
    record.tag_name = "v0.1.1";
  },
  prerelease: (record) => {
    record.prerelease = true;
  },
})) {
  test("leave Latest alone on " + scenario, async () => {
    const { github, record, events } = fakeGitHub();
    github.release = () => {
      change(record);
      return record;
    };
    await assert.rejects(publish(github, candidate, assets));
    assert.equal(events.includes("promote"), false);
    assert.equal(events.includes("reserve"), false);
  });
}
test("main changing or a concurrent release during upload blocks publication", async () => {
  for (const state of [
    { main: "3".repeat(40) },
    { latest: "v0.1.1667" },
    { existing: true },
  ]) {
    const { github, events } = fakeGitHub();
    github.target = (id) => (id ? { ...current, ...state } : current);
    await assert.rejects(publish(github, candidate, assets));
    assert.equal(events.includes("promote"), false);
    assert.equal(events.includes("reserve"), false);
  }
});
test("a failed upload is not retried or published", async () => {
  const { github, events } = fakeGitHub();
  github.upload = () => {
    throw Error("upload failed");
  };
  await assert.rejects(publish(github, candidate, assets), /upload failed/);
  assert.deepEqual(events, ["preflight", "create"]);
});

test("require an active Dalpha membership with a numeric user ID before creating a draft", async () => {
  for (const actor of [
    null,
    {},
    member,
    { ...membership, state: "pending" },
    { ...membership, organization: { id: 1, login: "dalphakr" } },
    { ...membership, user: null },
    { ...membership, user: { id: "42" } },
    { ...membership, user: { id: 0 } },
  ]) {
    const { github, events } = fakeGitHub();
    github.publisher = () => requirePublisher(actor);
    await assert.rejects(
      publish(github, candidate, assets),
      /active dalphakr membership/,
    );
    assert.deepEqual(events, []);
  }
  assert.equal(requirePublisher(membership), member.id);
  assert.equal(requirePublisher({ ...membership, user: other }), other.id);
  assert.equal(
    requirePublisher(
      { ...membership, user: { ...member, login: "renamed" } },
      member.id,
    ),
    member.id,
  );
  assert.throws(
    () => requirePublisher({ ...membership, user: other }, member.id),
    /changed/,
  );
});

test("reject missing write permission, unknown access, wrong owner and disabled administrator policy", () => {
  const repo = {
    owner: organization,
    permissions: { push: true, admin: true },
  };
  assert.doesNotThrow(() => checkReleasePolicy(repo, () => true));
  assert.throws(() => checkReleasePolicy(repo, () => false), /immutable/);
  for (const state of [
    { ...repo, permissions: { push: false, admin: false } },
    { ...repo, permissions: { push: true } },
    { ...repo, owner: { id: 77 } },
    {},
  ])
    assert.throws(() => checkReleasePolicy(state, () => true));
});

test("a changed member, lost membership or disabled immutability prevents promotion", async () => {
  const first = fakeGitHub();
  let reads = 0;
  first.github.publisher = () =>
    requirePublisher(
      ++reads === 1 ? membership : { ...membership, user: other },
    );
  const second = fakeGitHub();
  second.github.checkPolicy = () =>
    checkReleasePolicy(
      { owner: organization, permissions: { push: true, admin: true } },
      () => false,
    );
  const third = fakeGitHub();
  third.github.publisher = () =>
    requirePublisher(
      third.events.includes("verify")
        ? { ...membership, state: "pending" }
        : membership,
    );
  for (const { github, events } of [first, second, third]) {
    await assert.rejects(publish(github, candidate, assets));
    assert.equal(events.includes("promote"), false);
    assert.equal(events.includes("reserve"), false);
  }
});

test("release selection defaults to a plan for all products and rejects accidental publications", () => {
  assert.deepEqual(releaseOptions([]), {
    mode: "--plan",
    selected: ["desktop", "integrated", "docker"],
  });
  for (const mode of ["--plan", "--build-only", "--publish"]) {
    assert.deepEqual(releaseOptions([mode]).selected, allTargets);
    assert.deepEqual(releaseOptions([mode, "--targets=docker,desktop"]), {
      mode,
      selected: ["desktop", "docker"],
    });
  }
  assert.equal(releaseOptions(["--targets=integrated"]).mode, "--plan");
  for (const bad of [
    ["--targets="],
    ["--targets=desktop,"],
    ["--targets=desktop,desktop"],
    ["--targets=Desktop"],
    ["--targets=integrated,android"],
    ["--targets=iphone"],
    ["--targets=ipad"],
    ["--targets=docker", "--targets=desktop"],
    ["--plan"],
    ["--build-only"],
    ["--publish"],
    ["--force"],
  ])
    assert.throws(() => releaseOptions(["--publish", ...bad]), /Use pnpm/);
});

const hash = (data) => createHash("sha256").update(data).digest("hex");

// Build a local immutable release history. Only the Mac signature inspection is
// stubbed. The feeds use a throwaway test key and the real updater verifier.
function historyFixture(t) {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const releases = new Map();
  let latest;
  const github = {
    latest: () => latest,
    byTag: (tag) => releases.get(tag),
    tagCommit: (tag) => releases.get(tag).target_commitish,
  };
  const requests = [];
  const request = (url) => {
    requests.push(url);
    const [, tag, name] = url.match(
      /^https:\/\/github\.com\/dalphakr\/work-system\/releases\/(?:download\/(v0\.1\.\d+)|latest\/download)\/([^/]+)$/,
    );
    const bytes = (tag ? releases.get(tag) : latest).files.get(name);
    assert.ok(bytes, url);
    return new Response(bytes);
  };
  async function prepare(selected, overrides = {}) {
    const stage = await temp(t);
    const output = join(stage, "assets");
    await mkdir(output);
    const result = await preparePrevious({
      github,
      stage,
      output,
      baseTag: latest.tag_name,
      selected,
      publishing: true,
      request,
      publicKey,
      async inspectInstaller(path, app, entry) {
        assert.deepEqual(
          await readFile(path),
          releases.get(entry.tag).files.get(app.file),
        );
        return app.product;
      },
      ...overrides,
    });
    return { output, ...result };
  }
  async function advance(selected = allTargets) {
    const legacy = !latest;
    const identity = {
      tag: "v0.1." + (1711 + releases.size),
      commit: String(releases.size + 1).repeat(40),
    };
    const { output, carried } = legacy
      ? { output: await temp(t), carried: {} }
      : await prepare(selected);
    for (const name of [...publicNotices, sourceArchive])
      await writeFile(join(output, name), name + identity.commit);
    if (selected.includes("docker")) await dockerFixture(output, identity);
    for (const app of installers) {
      if (!selected.includes(app.target)) continue;
      const bytes = Buffer.from(app.file + identity.commit);
      await writeFile(join(output, app.file), bytes);
      await writeFile(
        join(output, app.updateFile),
        signedFixture(app, identity, bytes, privateKey),
      );
    }
    const assets = await manifest(
      output,
      { ...identity, publicKey, carried },
      selected,
    );
    const files = new Map();
    for (const { name } of assets)
      files.set(name, await readFile(join(output, name)));
    if (legacy) {
      files.delete(targetsFile);
      assets.splice(
        assets.findIndex((asset) => asset.name === targetsFile),
        1,
      );
    }
    latest = {
      id: releases.size + 1,
      name: `Work System ${identity.tag.slice(1)}`,
      published_at: "2026-12-01T00:00:00Z",
      immutable: true,
      draft: false,
      prerelease: false,
      tag_name: identity.tag,
      target_commitish: identity.commit,
      assets: assets.map((asset) => ({
        ...asset,
        state: "uploaded",
        browser_download_url: downloadUrl(identity.tag, asset.name),
      })),
      files,
      carried,
    };
    if (legacy) refreshChecksums(latest);
    releases.set(identity.tag, latest);
    return latest;
  }
  return { advance, prepare, publicKey, requests, request, github };
}

// Simulate a bad release whose GitHub digests and SHA256SUMS agree. These
// cases must still fail signed feed, origin or target metadata validation.
function refreshChecksums({ files, assets }) {
  const lines = [];
  for (const asset of assets) {
    if (asset.name === checksums)
      files.set(checksums, Buffer.from(lines.join("\n") + "\n"));
    const bytes = files.get(asset.name);
    asset.size = bytes.length;
    asset.digest = "sha256:" + hash(bytes);
    lines.push(asset.digest.slice(7) + "  " + asset.name);
  }
}

test("independent releases keep original downloads and signed Mac builds across successive bundles", async (t) => {
  const fixture = historyFixture(t);
  const legacy = await fixture.advance();
  const origins = { desktop: legacy, integrated: legacy, docker: legacy };
  for (const selected of [
    ["desktop"],
    ["docker"],
    ["integrated"],
    ["desktop", "integrated"],
    ["integrated", "docker"],
    ["desktop", "docker"],
    allTargets,
  ]) {
    const bundle = await fixture.advance(selected);
    const index = JSON.parse(bundle.files.get(targetsFile));
    const sums = bundle.files.get(checksums).toString();
    assert.equal(bundle.files.size, 12);
    assert.equal(index.schemaVersion, 1);
    assert.deepEqual(Object.keys(index.targets), allTargets);
    assert.equal(sums.trim().split("\n").length, 11);
    for (const [name, bytes] of bundle.files)
      if (name !== checksums)
        assert.ok(sums.includes(hash(bytes) + "  " + name + "\n"));
    const notes = releaseNotes(bundle.tag_name, bundle.carried);
    for (const target of allTargets) {
      if (selected.includes(target)) origins[target] = bundle;
      const origin = origins[target];
      const name = targetFiles[target];
      const version = origin.tag_name.slice(1);
      const entry = index.targets[target];
      assert.deepEqual(entry, {
        version,
        tag: origin.tag_name,
        url: downloadUrl(origin.tag_name, name),
        sha256: hash(origin.files.get(name)),
        commit: origin.target_commitish,
      });
      assert.deepEqual(bundle.files.get(name), origin.files.get(name));
      assert.ok(notes.includes(version + "](" + entry.url + ")"));
      const app = installers.find((item) => item.target === target);
      if (!app) continue;
      const envelope = bundle.files.get(app.updateFile);
      assert.deepEqual(envelope, origin.files.get(app.updateFile));
      const release = signedRelease(
        JSON.parse(envelope),
        fixture.publicKey,
        app.product,
      );
      assert.equal(release.version, version);
      assert.equal(release.build, entry.commit.slice(0, 12));
      assert.equal(release.sha256, entry.sha256);
      assert.equal(
        entry.url,
        target === "desktop"
          ? desktopInstallerUrl(release.version)
          : integratedInstallerUrl(app.feed, release.version),
      );
    }

    // With three different source tags, check every public URL using the
    // same verification code that runs after promotion.
    if (selected.length === 1 && selected[0] === "integrated") {
      fixture.requests.length = 0;
      await verifyDownloads(
        bundle.assets,
        bundle.tag_name,
        bundle.carried,
        fixture.request,
      );
      assert.equal(fixture.requests.length, 15);
      for (const app of installers)
        assert.ok(fixture.requests.includes(app.feed));
      for (const entry of Object.values(index.targets))
        assert.ok(fixture.requests.includes(entry.url));
    }
  }
});

test("build-only inspects the selected Mac without copying or signing any other product", async (t) => {
  const fixture = historyFixture(t);
  await fixture.advance();
  const { output, signatures, carried } = await fixture.prepare(["desktop"], {
    publishing: false,
  });
  assert.deepEqual(signatures, { desktop: installers[0].product });
  assert.deepEqual(carried, {});
  assert.ok(
    !fixture.requests.some(
      (url) => url.endsWith(integratedInstaller) || url.endsWith(dockerArchive),
    ),
  );
  for (const name of [installers[0].file, ...publicNotices])
    await writeFile(join(output, name), name);
  const assets = await manifest(output, undefined, ["desktop"]);
  assert.deepEqual(
    assets.map((a) => a.name),
    [installers[0].file, ...publicNotices, checksums],
  );
});

test("a mutable, unpublished, misidentified or corrupt base cannot supply previous files", async (t) => {
  const fixture = historyFixture(t);
  const legacy = await fixture.advance();
  for (const change of [
    { immutable: false },
    { published_at: null },
    { published_at: "2099-01-01T00:00:00Z" },
    { name: "Unrelated release" },
    { draft: true },
    { prerelease: true },
    { target_commitish: "main" },
    { tag_name: "v0.1.1712" },
  ]) {
    await assert.rejects(
      fixture.prepare(["docker"], {
        github: { ...fixture.github, latest: () => ({ ...legacy, ...change }) },
      }),
      /immutable public release/,
    );
  }
  await assert.rejects(
    fixture.prepare(["docker"], {
      github: { ...fixture.github, tagCommit: () => "b".repeat(40) },
    }),
    /immutable public release/,
  );
  await assert.rejects(
    fixture.prepare(["docker"], {
      inspectInstaller: () => {
        throw Error("Developer ID team changed");
      },
    }),
    /Developer ID/,
  );
  const bytes = legacy.files.get(installers[0].file);
  legacy.files.set(installers[0].file, Buffer.from("x".repeat(bytes.length)));
  await assert.rejects(fixture.prepare(["docker"]), /checksum mismatch/);
  refreshChecksums(legacy);
  await assert.rejects(fixture.prepare(["docker"]), /Signed update/);
  legacy.files.set(installers[0].file, bytes);
  const envelope = JSON.parse(legacy.files.get(desktopUpdateFile));
  envelope.signature = Buffer.alloc(64).toString("base64");
  legacy.files.set(desktopUpdateFile, Buffer.from(JSON.stringify(envelope)));
  refreshChecksums(legacy);
  await assert.rejects(
    fixture.prepare(["docker"]),
    /Invalid release signature/,
  );
});

test("a matching checksum cannot relabel Docker or replace an original signed envelope", async (t) => {
  const fixture = historyFixture(t);
  const legacy = await fixture.advance();
  const bundle = await fixture.advance(["desktop"]);
  const previous = bundle.files.get(integratedUpdateFile);
  bundle.files.set(
    integratedUpdateFile,
    Buffer.concat([previous, Buffer.from("\n")]),
  );
  refreshChecksums(bundle);
  await assert.rejects(fixture.prepare(["docker"]), /Latest differs/);
  bundle.files.set(integratedUpdateFile, previous);
  refreshChecksums(bundle);
  legacy.immutable = false;
  await assert.rejects(
    fixture.prepare(["desktop"]),
    /immutable public release/,
  );
  legacy.immutable = true;
  const dir = await temp(t);
  await dockerFixture(dir, candidate);
  legacy.files.set(dockerArchive, await readFile(join(dir, dockerArchive)));
  refreshChecksums(legacy);
  await assert.rejects(
    fixture.prepare(["desktop"], {
      github: { ...fixture.github, latest: () => legacy },
      baseTag: legacy.tag_name,
    }),
    /Docker release stamp mismatch/,
  );
});

test("invalid checksums, schemas, versions, URLs and target commits fail closed", async (t) => {
  const fixture = historyFixture(t);
  await fixture.advance();
  const bundle = await fixture.advance(["docker"]);
  const initial = JSON.parse(bundle.files.get(targetsFile));
  for (const change of [
    { tag: "v0.1.9999", version: "0.1.9999" },
    { commit: "abcdef123456" },
    { commit: "f".repeat(40) },
    { version: "0.1.1712" },
    { url: "https://example.invalid/redirect" },
    { sha256: "a".repeat(64) },
  ]) {
    const index = structuredClone(initial);
    Object.assign(index.targets.desktop, change);
    bundle.files.set(targetsFile, Buffer.from(JSON.stringify(index)));
    refreshChecksums(bundle);
    await assert.rejects(fixture.prepare(["docker"]), /Invalid|does not match/);
  }
  for (const index of [
    { ...initial, schemaVersion: 2 },
    {
      ...initial,
      targets: { ...initial.targets, iphone: initial.targets.desktop },
    },
    { ...initial, targets: { ...initial.targets, integrated: undefined } },
  ]) {
    bundle.files.set(targetsFile, Buffer.from(JSON.stringify(index)));
    refreshChecksums(bundle);
    await assert.rejects(fixture.prepare(["docker"]), /Invalid/);
  }
  bundle.files.set(checksums, Buffer.from("invalid"));
  const sums = bundle.assets.find((item) => item.name === checksums);
  sums.size = 7;
  sums.digest = "sha256:" + hash("invalid");
  await assert.rejects(fixture.prepare(["desktop"]), /SHA256SUMS/);
  bundle.assets = bundle.assets.filter((item) => item.name !== targetsFile);
  await assert.rejects(fixture.prepare(["docker"]), /Unexpected previous/);
});

test("a different Latest below the planned version still blocks a stale bundle", async () => {
  for (const changedBeforeDraft of [true, false]) {
    const { github, events, record } = fakeGitHub();
    const newer = { ...candidate, tag: "v0.1.1667", baseTag: current.latest };
    record.tag_name = newer.tag;
    github.target = (id) =>
      changedBeforeDraft || id
        ? { ...current, latest: candidate.tag }
        : current;
    await assert.rejects(publish(github, newer, assets), /Latest changed/);
    assert.equal(events.includes("create"), !changedBeforeDraft);
    assert.equal(events.includes("promote"), false);
    assert.equal(events.includes("reserve"), false);
  }
});

test("the final manifest rejects changes to staged unselected files even if the signature is valid", async (t) => {
  const fixture = historyFixture(t);
  const legacy = await fixture.advance();
  const selected = ["docker"];
  const { output, carried } = await fixture.prepare(selected);
  const next = {
    tag: "v0.1.1712",
    commit: "2".repeat(40),
    publicKey: fixture.publicKey,
    carried,
  };
  for (const file of [...publicNotices, sourceArchive])
    await writeFile(join(output, file), legacy.files.get(file));
  await dockerFixture(output, next);
  await assert.rejects(
    manifest(output, next, allTargets),
    /Unexpected release selection/,
  );
  for (const file of [desktopUpdateFile, integratedInstaller]) {
    const original = legacy.files.get(file);
    await writeFile(
      join(output, file),
      Buffer.concat([original, Buffer.from("\n")]),
    );
    await assert.rejects(
      manifest(output, next, selected),
      /Carried asset changed/,
    );
    await writeFile(join(output, file), original);
  }
});

test("only the original publisher on protected main can run publication", () => {
  const env = {
    GITHUB_ACTIONS: "true",
    GITHUB_EVENT_NAME: "workflow_dispatch",
    GITHUB_REPOSITORY: "dalphakr/work-system",
    GITHUB_REPOSITORY_OWNER_ID: "112740688",
    GITHUB_REPOSITORY_ID: "1496471536",
    GITHUB_REF: "refs/heads/main",
    GITHUB_WORKFLOW_REF:
      "dalphakr/work-system/.github/workflows/release.yml@refs/heads/main",
    GITHUB_SHA: commit,
    GITHUB_ACTOR: "publisher",
    GITHUB_TRIGGERING_ACTOR: "publisher",
    GITHUB_ACTOR_ID: "42",
  };
  assert.deepEqual(workflowActor(env, commit), member);
  for (const field of Object.keys(env))
    assert.throws(() => workflowActor({ ...env, [field]: "wrong" }, commit));
});

async function remoteFixture(t, selected) {
  const history = historyFixture(t);
  const base = await history.advance();
  const next = await history.advance(selected);
  const plan = {
    commit: next.target_commitish,
    tag: next.tag_name,
    baseTag: base.tag_name,
  };
  const fake = fakeGitHub();
  const { record, github, events } = fake;
  const state = { latest: base.tag_name, main: plan.commit, existing: false };
  github.target = () => state;
  record.tag_name = plan.tag;
  record.target_commitish = plan.commit;
  let runner = false;
  github.upload = async (id, name) => {
    assert.equal(id, record.id);
    const original = next.assets.find((a) => a.name === name);
    const bytes = runner
      ? await readFile(join(remote.output, name))
      : next.files.get(name);
    assert.equal("sha256:" + hash(bytes), original.digest);
    record.assets.push({
      ...original,
      uploader: runner ? { id: 41898282 } : member,
    });
    events.push((runner ? "runner/" : "publisher/") + name);
  };
  await publish(github, { ...plan, carried: next.carried }, next.assets);
  assert.equal(record.draft, true);
  const carried = new Set(
    Object.values(next.carried).flatMap((row) => row.assets.map((a) => a.name)),
  );
  assert.deepEqual(
    record.assets.map((a) => a.name),
    next.assets.map((a) => a.name).filter((name) => !carried.has(name)),
  );
  // No local identity, filesystem or signing key is available after dispatch.
  runner = true;
  const remote = { publicKey: history.publicKey, request: history.request };
  const api = {
    ...history.github,
    ...github,
    publisher() {
      assert.fail("local publisher called by runner");
    },
    latest: () => (record.draft ? base : record),
    assertActor(login, id) {
      assert.deepEqual({ login, id }, member);
    },
    async download(id, a) {
      assert.equal(id, record.id);
      assert.ok(!carried.has(a.name));
      await writeFile(join(remote.output, a.name), next.files.get(a.name));
    },
  };
  const run = async (actor = member) => {
    remote.stage = await temp(t);
    remote.output = await temp(t);
    return finish(api, plan, actor, remote);
  };
  return { ...fake, api, next, run, state, carried };
}

test("hosted runner publishes every selection and retrieves only original carried assets", async (t) => {
  for (let mask = 1; mask < 8; mask++) {
    const f = await remoteFixture(
      t,
      allTargets.filter((_, index) => mask & (1 << index)),
    );
    const result = await f.run();
    assert.equal(result.url, "published");
    assert.deepEqual(
      new Set(
        f.events.filter((e) => e.startsWith("runner/")).map((e) => e.slice(7)),
      ),
      f.carried,
    );
    assert.equal(f.events.filter((e) => e === "promote").length, 1);
    assert.equal(f.record.assets.length, 12);
  }
});
test("a failed transfer can resume with verified runner uploads only", async (t) => {
  const f = await remoteFixture(t, ["docker"]);
  const upload = f.api.upload;
  let uploads = 0;
  f.api.upload = (id, name) => {
    if (++uploads === 2) throw Error("disconnected");
    return upload(id, name);
  };
  await assert.rejects(f.run(), /disconnected/);
  assert.equal(f.record.draft, true);
  const uploaded = f.record.assets.at(-1);
  uploaded.uploader = member;
  await assert.rejects(f.run(), /uploader/);
  uploaded.uploader = { id: 41898282 };
  await f.run();
  assert.equal(f.record.draft, false);
  assert.equal(f.record.assets.length, 12);
});
test("runner rejects changed approval, draft, actor, signatures or stale main before publishing", async (t) => {
  for (const alter of [
    (f) => {
      f.record.annotation += "tamper";
    },
    (f) => {
      f.record.author = other;
    },
    (f) => {
      f.record.body += " changed";
    },
    (f) => {
      f.record.assets[0].uploader = other;
    },
    (f) => {
      f.record.assets[0].digest = "sha256:" + "c".repeat(64);
    },
    (f) => {
      f.next.files.set(desktopUpdateFile, Buffer.from("{}"));
    },
    (f) => {
      f.state.latest = "v0.1.1730";
    },
    (f) => {
      f.state.main = "c".repeat(40);
    },
    (f) => {
      f.api.assertActor = () => {
        throw Error("lost permission");
      };
    },
    (f) => {
      const upload = f.api.upload;
      f.api.upload = (...args) => {
        f.state.latest = "v0.1.1718";
        return upload(...args);
      };
    },
  ]) {
    const f = await remoteFixture(t, ["desktop"]);
    alter(f);
    await assert.rejects(f.run());
    assert.ok(!f.events.includes("promote"));
  }
  const f = await remoteFixture(t, ["desktop"]);
  await assert.rejects(f.run(other), /publisher/);
  assert.ok(!f.events.includes("promote"));
});
test("verify actual immutability after publication even with ordinary write access", async (t) => {
  const f = await remoteFixture(t, allTargets);
  const readBase = f.api.byTag;
  f.api.latest = () =>
    f.record.draft ? readBase("v0.1.1711") : { ...f.record, immutable: false };
  await assert.rejects(f.run(), /Inspect GitHub/);
});

test("Android prerelease publication never moves the stable Mac feeds", async (t) => {
  const { record, github, events } = fakeGitHub();
  const tag = "android-v0.1.1-test.3";
  const android = {
    tag,
    title: "Android test",
    body: "An APK for testers.",
    prerelease: true,
    files: ["app.apk", "SHA256SUMS"],
  };
  const files = android.files.map((name, index) => ({
    ...assets[index],
    name,
  }));
  const plan = { tag, commit, android };
  const stable = { tag_name: "v0.1.1700", id: 98, immutable: true, assets };
  github.create = (_, options) => {
    assert.equal(options, android);
    Object.assign(record, {
      tag_name: tag,
      name: options.title,
      body: options.body,
      prerelease: true,
    });
    return record.id;
  };
  github.upload = (_id, name) =>
    record.assets.push({
      ...files.find((f) => f.name === name),
      state: "uploaded",
      uploader: member,
    });
  await publish(github, plan, files);
  assert.ok(record.draft);
  assert.equal(events.at(-1), "dispatch");
  const downloads = [];
  github.download = (_id, a) => downloads.push(a.name);
  github.latest = () => stable;
  github.assertActor = (login, id) => assert.deepEqual({ login, id }, member);
  github.promote = (id, pre, verify) => {
    verify(record);
    assert.equal(pre, true);
    assert.equal(id, record.id);
    Object.assign(record, { draft: false, immutable: true });
  };
  const output = await temp(t);
  const checkAndroid = async (dir) => {
    assert.equal(dir, output);
    return files;
  };
  const result = await finish(github, plan, member, { output, checkAndroid });
  assert.deepEqual(result.files, files);
  assert.deepEqual(downloads, android.files);
  assert.equal(record.prerelease, true);
  assert.equal(github.latest().id, 98);
});

test("the last read immediately before promotion must still contain all files", async (t) => {
  const f = await remoteFixture(t, allTargets);
  let reads = 0;
  f.api.assertActor = () => {
    if (++reads === 2) f.record.assets.pop();
  };
  await assert.rejects(f.run(), /file count/);
  assert.equal(f.record.draft, true);
  assert.equal(f.events.includes("promote"), false);
});
test("only empty starter uploads by the Actions bot for a carried file can be replaced", async (t) => {
  const f = await remoteFixture(t, ["docker"]);
  const name = [...f.carried][0];
  const starter = { id: 99, name, state: "starter", size: 0, uploader: member };
  f.record.assets.push(starter);
  let removals = 0;
  f.api.removeStarter = (id, a) => {
    assert.equal(a, starter);
    assert.equal(id, f.record.id);
    removals++;
  };
  await assert.rejects(f.run(), /asset mismatch/);
  assert.equal(removals, 0);
  starter.uploader = { id: 41898282 };
  await f.run();
  assert.equal(f.record.assets.length, 12);
  assert.equal(removals, 1);
});
