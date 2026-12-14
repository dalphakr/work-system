import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";

import {
  compareVersions,
  installer,
  integratedInstaller,
  integratedProduct,
  product,
  validRelease,
} from "../apps/desktop/native/updates/manifest.mjs";

export const repository = "dalphakr/work-system";

// The GitHub account ID survives a rename and cannot be inherited with a login.
export function requirePublisher(actor) {
  if (actor?.id !== 113716298)
    throw Error("Only the Work System release owner may publish.");
}
export const installers = [
  { title: "Work System", file: installer, product },
  {
    title: "Work System Server",
    file: integratedInstaller,
    product: integratedProduct,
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
  execFileSync("tar", ["-czf", join(output, dockerArchive), "-C", tree, "."], {
    env: { ...process.env, COPYFILE_DISABLE: "1" },
  });
}

export async function manifest(directory) {
  const files = [
    ...installers.map((item) => item.file),
    dockerArchive,
    checksums,
  ];
  const assets = [];
  let lines = "";
  for (const name of files) {
    const path = join(directory, name);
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
  requirePublisher(await github.viewer());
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
  requirePublisher(draft.author);
  verifyAssets(draft.assets, assets);
  for (const asset of draft.assets) requirePublisher(asset.uploader);
  checkTarget(await github.target(id), candidate);
  requirePublisher(await github.viewer());
  if (!(await github.immutable()))
    throw Error("Enable immutable releases before publishing.");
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
