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
  checkTarget,
  dockerArchive,
  dockerContext,
  installers,
  manifest,
  publish,
  requirePublisher,
  verifyUpdateSource,
} from "../../../ops/release-assets.mjs";
import { checkReleasePolicy } from "../../../ops/release-github.mjs";
import { releaseVersion } from "../../../ops/release-version.mjs";
import {
  desktopInstallerUrl,
  desktopUpdateFile,
  githubDesktopUpdateFeed,
  githubUpdateFeed,
  integratedInstaller,
  integratedInstallerUrl,
  integratedUpdateFile,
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

test("publication binds each signed feed to its product, DMG and commit", async (t) => {
  const dir = await temp(t);
  for (const file of [
    dockerArchive,
    ...publicNotices,
    sourceArchive,
    ...installers.map((item) => item.file),
  ])
    await writeFile(join(dir, file), file);
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const update = { ...candidate, publicKey };
  const signMetadata = async (app, overrides = {}) => {
    const data = Buffer.from(
      JSON.stringify({
        version: candidate.tag.slice(1),
        build: commit.slice(0, 12),
        product: app.product,
        installer: app.file,
        target: "darwin-arm64",
        size: Buffer.byteLength(app.file),
        sha256: createHash("sha256").update(app.file).digest("hex"),
        ...overrides,
      }),
    );
    await writeFile(
      join(dir, app.updateFile),
      JSON.stringify({
        payload: data.toString("base64"),
        signature: sign(null, data, privateKey).toString("base64"),
      }),
    );
  };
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
    create() {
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
    promote() {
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
test("missing either signed update prevents draft creation", async () => {
  const { events, github } = fakeGitHub();
  for (const app of installers) {
    await assert.rejects(
      publish(
        github,
        candidate,
        assets.filter(({ name }) => name !== app.updateFile),
      ),
      /Incomplete public distribution/,
    );
  }
  assert.deepEqual(events, []);
});
test("a complete verified draft is promoted once and checked as Latest", async () => {
  const { events, github } = fakeGitHub();
  assert.equal(await publish(github, candidate, assets), "published");
  assert.deepEqual(events, [
    "preflight",
    "create",
    ...assets.map((a) => a.name),
    "verify",
    "recheck",
    "promote",
    "latest",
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
  }
});

test("verify actual immutability after publication even with ordinary write access", async () => {
  const { github, record } = fakeGitHub();
  github.latest = () => ({ ...record, immutable: false });
  await assert.rejects(publish(github, candidate, assets), /Inspect GitHub/);
});
