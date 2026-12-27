import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  compareVersions,
  desktopUpdateFile,
  githubDesktopUpdateFeed,
  githubUpdateFeed,
  installer,
  integratedInstaller,
  integratedProduct,
  integratedUpdateFile,
  product,
  signedRelease,
  validRelease,
} from "../apps/desktop/native/updates/manifest.mjs";
import { publicNotices, sourceArchive } from "./compliance/distribution.mjs";

export { releaseRepository as repository } from "../apps/desktop/native/updates/manifest.mjs";

export const organizationId = 112740688;

// Use the authenticated membership, including private memberships. A login
// alone proves neither organization membership nor continuity across uploads.
export function requirePublisher(membership, expectedId) {
  const id = membership?.user?.id;
  if (
    membership?.state !== "active" ||
    membership.organization?.id !== organizationId ||
    !Number.isSafeInteger(id) ||
    id < 1
  )
    throw Error("Publishing requires active dalphakr membership.");
  if (expectedId !== undefined && expectedId !== id)
    throw Error("The GitHub publisher changed during release.");
  return id;
}
export const installers = [
  {
    title: "Work System",
    file: installer,
    product,
    feed: githubDesktopUpdateFeed,
    updateFile: desktopUpdateFile,
    protocol: "desktopUpdateProtocol",
  },
  {
    title: "Work System Server",
    file: integratedInstaller,
    product: integratedProduct,
    feed: githubUpdateFeed,
    updateFile: integratedUpdateFile,
    protocol: "integratedUpdateProtocol",
  },
];
export const dockerArchive = "Work-System-Server-Docker.tar.gz";
export const checksums = "SHA256SUMS";

export async function sha256(stream) {
  const hash = createHash("sha256");
  for await (const chunk of stream) hash.update(chunk);
  return hash.digest("hex");
}

// Docker builds run without .git. Stamp the same revision as both macOS apps.
export async function dockerContext(source, staging, output, version, commit) {
  if (!/^0\.1\.\d+$/.test(version) || !/^[a-f0-9]{40}$/.test(commit))
    throw Error("Invalid Docker release identity");
  const tree = join(staging, "context");
  const tar = join(staging, "source.tar");
  await mkdir(tree);
  execFileSync(
    "git",
    [
      "archive",
      "--format=tar",
      "-o",
      tar,
      commit,
      "--",
      "Dockerfile",
      "LICENSE",
      "NOTICE",
      "TRADEMARK.md",
      "THIRD_PARTY_NOTICES.md",
      "licenses",
      ".dockerignore",
      "apps",
      "packages",
      "patches",
      "plugins",
      "ops",
      "package.json",
      "pnpm-lock.yaml",
      "pnpm-workspace.yaml",
      "tsconfig.base.json",
    ],
    { cwd: source },
  );
  execFileSync("tar", ["-xf", tar, "-C", tree]);
  const file = join(tree, "Dockerfile");
  let dockerfile = await readFile(file, "utf8");
  for (const [key, value] of [
    ["VERSION", version],
    ["COMMIT", commit],
  ]) {
    const field = "ARG WORK_SYSTEM_RELEASE_" + key;
    const lines = dockerfile
      .split("\n")
      .filter((line) => line.startsWith(field));
    if (lines.length !== 1 || lines[0] !== field + '=""')
      throw Error("Unexpected Dockerfile declaration: " + field);
    dockerfile = dockerfile.replace(lines[0], field + '="' + value + '"');
  }
  await writeFile(file, dockerfile);
  const report = join(staging, "notices");
  execFileSync(process.execPath, [
    join(tree, "ops/compliance/distribution.mjs"),
    report,
    version,
    commit,
  ]);
  for (const name of publicNotices) {
    const bytes = await readFile(join(report, name));
    await writeFile(join(output, name), bytes, { flag: "wx" });
    if (name !== "LICENSE" && name !== "NOTICE")
      await writeFile(join(tree, name), bytes, { flag: "wx" });
  }
  execFileSync("tar", ["-czf", join(output, dockerArchive), "-C", tree, "."], {
    env: { ...process.env, COPYFILE_DISABLE: "1" },
  });
}

function assetNames(publishing) {
  return [
    ...installers.map((item) => item.file),
    dockerArchive,
    ...publicNotices,
    ...(publishing
      ? [...installers.map((item) => item.updateFile), sourceArchive]
      : []),
    checksums,
  ];
}

export function verifyUpdateSource(app, metadata) {
  if (
    metadata.product !== app.product ||
    metadata.updateFeedUrl !== app.feed ||
    metadata[app.protocol] !== 1
  )
    throw Error("Unexpected update source for " + app.title);
}

export async function manifest(directory, update) {
  const assets = [];
  let lines = "";
  for (const name of assetNames(Boolean(update))) {
    const path = join(directory, name);
    const app = installers.find((item) => item.updateFile === name);
    if (app) {
      const bytes = await readFile(path);
      const release = signedRelease(
        JSON.parse(bytes),
        update.publicKey,
        app.product,
      );
      const dmg = assets.find((a) => a.name === app.file);
      if (
        "v" + release.version !== update.tag ||
        release.build !== update.commit.slice(0, 12) ||
        release.size !== dmg.size ||
        "sha256:" + release.sha256 !== dmg.digest
      )
        throw Error(
          "Signed update does not match the release candidate: " + name,
        );
    }
    if (name === checksums) await writeFile(path, lines);
    const { size } = await stat(path);
    if (!size) throw Error("Empty release file: " + name);
    const digest = await sha256(createReadStream(path));
    lines += digest + "  " + name + "\n";
    assets.push({ name, size, digest: "sha256:" + digest });
  }
  return assets;
}

export function verifyAssets(uploaded, expected) {
  if (uploaded.length !== expected.length)
    throw Error("Unexpected release file count");
  for (const { name, size, digest } of expected) {
    const asset = uploaded.find((item) => item.name === name);
    if (
      asset?.state !== "uploaded" ||
      asset.size !== size ||
      asset.digest !== digest
    )
      throw Error("Release asset mismatch: " + name);
  }
}

export function checkTarget({ latest, main, existing }, { tag, commit }) {
  const valid = (value) =>
    value?.startsWith("v0.1.") &&
    validRelease({ version: value.slice(1), build: commit.slice(0, 12) });
  if (main !== commit)
    throw Error("Release commit is not the current public main");
  if (
    !valid(latest) ||
    !valid(tag) ||
    compareVersions(latest.slice(1), tag.slice(1)) >= 0
  )
    throw Error("Expected a release newer than " + latest);
  if (existing) throw Error("Release or tag already exists: " + tag);
}

// The draft is deliberately retained on an upload or verification failure.
// Never change Latest until the draft is complete and the target is still current.
export async function publish(github, candidate, assets) {
  const required = assetNames(true);
  if (
    required.length !== assets.length ||
    required.some((name) => !assets.some((a) => a.name === name))
  )
    throw Error("Incomplete public distribution");
  const publisher = await github.publisher();
  checkTarget(await github.target(), candidate);
  const id = await github.create();
  if (!Number.isSafeInteger(id) || id < 1) throw Error("Invalid draft id");
  for (const asset of assets) await github.upload(id, asset.name);
  const draft = await github.release(id);
  if (
    !draft.draft ||
    draft.prerelease ||
    draft.tag_name !== candidate.tag ||
    draft.target_commitish !== candidate.commit ||
    draft.id !== id
  )
    throw Error("Draft release identity mismatch");
  verifyAssets(draft.assets, assets);
  if (
    draft.author?.id !== publisher ||
    draft.assets.some((asset) => asset.uploader?.id !== publisher)
  )
    throw Error("Draft and uploaded files must belong to the publisher.");
  checkTarget(await github.target(id), candidate);
  if ((await github.publisher()) !== publisher)
    throw Error("The GitHub publisher changed during release.");
  await github.checkPolicy();
  await github.promote(id);
  const release = await github.latest();
  if (
    release.id !== id ||
    release.immutable !== true ||
    release.tag_name !== candidate.tag ||
    release.draft ||
    release.prerelease
  )
    throw Error(
      "Published release is not Latest. Inspect GitHub before retrying.",
    );
  verifyAssets(release.assets, assets);
  return release.html_url;
}
