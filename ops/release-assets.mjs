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
  releaseRepository as repository,
  signedRelease,
  validRelease,
} from "../apps/desktop/native/updates/manifest.mjs";
import { publicNotices, sourceArchive } from "./compliance/distribution.mjs";

export { repository };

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
    target: "desktop",
    title: "Work System",
    file: installer,
    product,
    feed: githubDesktopUpdateFeed,
    updateFile: desktopUpdateFile,
    protocol: "desktopUpdateProtocol",
  },
  {
    target: "integrated",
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
export const targetsFile = "release-targets.json";
export const targetFiles = {
  desktop: installer,
  integrated: integratedInstaller,
  docker: dockerArchive,
};
export const allTargets = Object.keys(targetFiles);

export function downloadUrl(tag, name) {
  return `https://github.com/${repository}/releases/download/${tag}/${name}`;
}

export function targetEntry(target, { tag, commit }, digest) {
  if (
    !Object.hasOwn(targetFiles, target) ||
    typeof tag !== "string" ||
    !/^v0\.1\.(0|[1-9]\d{0,8})$/.test(tag) ||
    typeof commit !== "string" ||
    !/^[a-f0-9]{40}$/.test(commit) ||
    typeof digest !== "string" ||
    !/^sha256:[a-f0-9]{64}$/.test(digest)
  )
    throw Error("Invalid release identity for " + target);
  return {
    version: tag.slice(1),
    tag,
    url: downloadUrl(tag, targetFiles[target]),
    sha256: digest.slice(7),
    commit,
  };
}

export async function sha256(stream) {
  const hash = createHash("sha256");
  for await (const chunk of stream) hash.update(chunk);
  return hash.digest("hex");
}

// Docker builds run without .git. Stamp the revision that built this archive.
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
  await releaseNotices(tree, staging, output, version, commit);
  for (const name of publicNotices)
    if (name !== "LICENSE" && name !== "NOTICE")
      await writeFile(join(tree, name), await readFile(join(output, name)), {
        flag: "wx",
      });
  execFileSync("tar", ["-czf", join(output, dockerArchive), "-C", tree, "."], {
    env: { ...process.env, COPYFILE_DISABLE: "1" },
  });
}

export async function releaseNotices(source, staging, output, version, commit) {
  const report = join(staging, "notices");
  execFileSync(process.execPath, [
    join(source, "ops/compliance/distribution.mjs"),
    report,
    version,
    commit,
  ]);
  for (const name of publicNotices) {
    const bytes = await readFile(join(report, name));
    await writeFile(join(output, name), bytes, { flag: "wx" });
  }
}

export function verifyDockerStamp(path, { tag, commit }) {
  const lines = execFileSync("tar", ["-xOzf", path, "./Dockerfile"], {
    encoding: "utf8",
  }).split("\n");
  for (const [field, value] of [
    ["VERSION", tag.slice(1)],
    ["COMMIT", commit],
  ]) {
    const prefix = "ARG WORK_SYSTEM_RELEASE_" + field;
    const args = lines.filter((line) => line.startsWith(prefix));
    if (args.length !== 1 || args[0] !== `${prefix}="${value}"`)
      throw Error("Docker release stamp mismatch: " + field);
  }
}

export function assetNames(publishing, selected = allTargets) {
  return [
    ...allTargets
      .filter((target) => publishing || selected.includes(target))
      .map((target) => targetFiles[target]),
    ...publicNotices,
    ...(publishing
      ? [
          ...installers.map((item) => item.updateFile),
          sourceArchive,
          targetsFile,
        ]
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

export async function verifyFeed(path, app, publicKey, identity, dmg) {
  const release = signedRelease(
    JSON.parse(await readFile(path, "utf8")),
    publicKey,
    app.product,
  );
  if (
    "v" + release.version !== identity.tag ||
    release.build !== identity.commit.slice(0, 12) ||
    release.size !== dmg.size ||
    "sha256:" + release.sha256 !== dmg.digest
  )
    throw Error(
      "Signed update does not match its installer and release: " +
        app.updateFile,
    );
}

async function verifiedTargets(directory, assets, update, selected) {
  const targets = {};
  const byName = new Map(assets.map((asset) => [asset.name, asset]));
  for (const target of allTargets) {
    const previous = update.carried?.[target];
    if (selected.includes(target) ? previous : !previous)
      throw Error(`Unexpected release selection for ${target}`);
    const file = byName.get(targetFiles[target]);
    const entry = targetEntry(target, previous?.entry ?? update, file.digest);
    const app = installers.find((item) => item.target === target);
    if (previous) {
      // Recheck the staged bytes after builds and manifest signing. A valid
      // signature on a replacement feed would not establish byte equality.
      const names = app ? [file.name, app.updateFile] : [file.name];
      for (const name of names) {
        const original = previous.assets.find((item) => item.name === name);
        const staged = byName.get(name);
        if (original?.size !== staged.size || original.digest !== staged.digest)
          throw Error(`Carried asset changed: ${name}`);
      }
    }
    if (app) {
      await verifyFeed(
        join(directory, app.updateFile),
        app,
        update.publicKey,
        entry,
        file,
      );
    } else {
      verifyDockerStamp(join(directory, file.name), entry);
    }
    targets[target] = entry;
  }
  return targets;
}

export async function manifest(directory, update, selected = allTargets) {
  const assets = [];
  let lines = "";
  for (const name of assetNames(Boolean(update), selected)) {
    const path = join(directory, name);
    if (name === targetsFile) {
      const targets = await verifiedTargets(
        directory,
        assets,
        update,
        selected,
      );
      await writeFile(
        path,
        JSON.stringify({ schemaVersion: 1, targets }, null, 2) + "\n",
      );
    }
    if (name === checksums) await writeFile(path, lines);
    const { size } = await stat(path);
    if (!size) throw Error(`Empty release file: ${name}`);
    const digest = await sha256(createReadStream(path));
    lines += `${digest}  ${name}\n`;
    assets.push({ name, size, digest: `sha256:${digest}` });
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

export function checkTarget(
  { latest, main, existing },
  { tag, commit, baseTag },
) {
  const valid = (value) =>
    value?.startsWith("v0.1.") &&
    validRelease({ version: value.slice(1), build: commit.slice(0, 12) });
  if (main !== commit || !/^[a-f0-9]{40}$/.test(commit))
    throw Error("Release commit is not the current public main");
  if (baseTag !== undefined && latest !== baseTag)
    throw Error("Latest changed while preparing the release");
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
  const id = await github.create(candidate.carried);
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
  if ((await github.publisher()) !== publisher)
    throw Error("The GitHub publisher changed during release.");
  await github.checkPolicy();
  checkTarget(await github.target(id), candidate);
  await github.promote(id);
  const release = await github.latest();
  if (
    release.id !== id ||
    release.immutable !== true ||
    release.tag_name !== candidate.tag ||
    release.target_commitish !== candidate.commit ||
    release.draft ||
    release.prerelease
  )
    throw Error(
      "Published release is not Latest. Inspect GitHub before retrying.",
    );
  verifyAssets(release.assets, assets);
  return release.html_url;
}
