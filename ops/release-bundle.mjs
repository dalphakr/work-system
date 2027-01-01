import { createReadStream, createWriteStream } from "node:fs";
import { mkdir, readFile, rename, stat } from "node:fs/promises";
import { join } from "node:path";
import { pipeline } from "node:stream/promises";
import { isDeepStrictEqual } from "node:util";
import { compareVersions } from "../apps/desktop/native/updates/manifest.mjs";
import {
  allTargets,
  assetNames,
  checksums,
  downloadUrl,
  installers,
  sha256,
  targetEntry,
  targetFiles,
  targetsFile,
  verifyDockerStamp,
  verifyFeed,
} from "./release-assets.mjs";

export function releaseOptions(args) {
  const modes = args.filter((arg) => !arg.startsWith("--targets="));
  const [mode = "--plan"] = modes;
  const selection = args.find((arg) => arg.startsWith("--targets="));
  const selected = selection
    ? selection.slice("--targets=".length).split(",")
    : allTargets;
  if (
    modes.length > 1 ||
    !["--plan", "--build-only", "--publish"].includes(mode) ||
    args.length - modes.length > 1 ||
    new Set(selected).size !== selected.length ||
    selected.some((key) => !allTargets.includes(key))
  )
    throw Error(
      "Use pnpm release:mac [--plan | --build-only | --publish] [--targets=desktop,integrated,docker]",
    );
  return {
    mode,
    selected: allTargets.filter((target) => selected.includes(target)),
  };
}

// The last all-in-one release predates release-targets.json. Never infer
// identities from a later bundle tag if its per-product metadata is missing.
const legacyTag = "v0.1.1711";
const metadataFiles = new Set([
  checksums,
  targetsFile,
  ...installers.map((app) => app.updateFile),
]);

async function readBundle(github, release, tag, stage, request) {
  const commit = release.target_commitish;
  if (
    release.tag_name !== tag ||
    release.immutable !== true ||
    release.draft !== false ||
    release.prerelease !== false ||
    !Number.isSafeInteger(release.id) ||
    release.id < 1 ||
    typeof release.published_at !== "string" ||
    !(Date.parse(release.published_at) <= Date.now()) ||
    typeof tag !== "string" ||
    !/^v0\.1\.(0|[1-9]\d{0,8})$/.test(tag) ||
    release.name !== `Work System ${tag.slice(1)}` ||
    typeof commit !== "string" ||
    !/^[0-9a-f]{40}$/.test(commit) ||
    (await github.tagCommit(tag)) !== commit
  )
    throw Error("Expected an immutable public release at " + tag);

  const names = assetNames(true).filter(
    (name) => tag !== legacyTag || name !== targetsFile,
  );
  const assets = new Map(release.assets.map((asset) => [asset.name, asset]));
  if (release.assets.length !== names.length || assets.size !== names.length)
    throw Error("Unexpected previous release assets at " + tag);
  const lines = [];
  for (const name of names) {
    const asset = assets.get(name);
    if (
      asset?.state !== "uploaded" ||
      !Number.isSafeInteger(asset.size) ||
      asset.size <= 0 ||
      asset.browser_download_url !== downloadUrl(tag, name) ||
      (metadataFiles.has(name) && asset.size > 65536) ||
      !/^sha256:[a-f0-9]{64}$/.test(asset.digest)
    )
      throw Error("Invalid previous release asset: " + name);
    if (name !== checksums) lines.push(asset.digest.slice(7) + "  " + name);
  }

  const directory = join(stage, tag);
  await mkdir(directory);
  async function download(name) {
    const asset = assets.get(name);
    const path = join(directory, name);
    const response = await request(downloadUrl(tag, name), {
      signal: AbortSignal.timeout(300000),
    });
    if (!response.ok || !response.body)
      throw Error("Cannot retrieve previous release asset: " + name);
    await pipeline(response.body, createWriteStream(path, { flags: "wx" }));
    if (
      (await stat(path)).size !== asset.size ||
      "sha256:" + (await sha256(createReadStream(path))) !== asset.digest
    )
      throw Error("Previous release checksum mismatch: " + name);
    return path;
  }

  const sums = await readFile(await download(checksums), "utf8");
  if (!isDeepStrictEqual(sums.trimEnd().split("\n").sort(), lines.sort()))
    throw Error("Previous SHA256SUMS does not match GitHub assets at " + tag);
  const index =
    tag === legacyTag
      ? undefined
      : JSON.parse(await readFile(await download(targetsFile), "utf8"));
  const targets = {};
  for (const target of allTargets) {
    const identity =
      tag === legacyTag ? { tag, commit } : index?.targets?.[target];
    const entry = targetEntry(
      target,
      identity ?? {},
      assets.get(targetFiles[target]).digest,
    );
    if (
      compareVersions(entry.version, tag.slice(1)) > 0 ||
      (entry.tag === tag && entry.commit !== commit)
    )
      throw Error("Previous target does not match release: " + target);
    targets[target] = entry;
  }
  if (
    !Object.values(targets).some((entry) => entry.tag === tag) ||
    (tag !== legacyTag &&
      !isDeepStrictEqual(index, { schemaVersion: 1, targets }))
  )
    throw Error("Invalid previous " + targetsFile);
  return { targets, assets, download };
}

// Read every file from its original immutable tag, never a moving Latest URL.
// A later compatibility bundle must have exactly the same bytes, including
// the original signed envelope, even after several independent releases.
export async function preparePrevious({
  github,
  baseTag,
  stage,
  output,
  selected,
  publishing,
  publicKey,
  inspectInstaller,
  carryOnly = false,
  request = fetch,
}) {
  const latest = await readBundle(
    github,
    await github.latest(),
    baseTag,
    stage,
    request,
  );
  const sources = new Map([[baseTag, latest]]);
  const carried = {};
  const signatures = {};
  for (const target of allTargets) {
    const app = installers.find((item) => item.target === target);
    const carry = publishing && !selected.includes(target);
    if (!carry && (carryOnly || !(app && selected.includes(target)))) continue;

    const entry = latest.targets[target];
    if (!sources.has(entry.tag)) {
      const release = await github.byTag(entry.tag);
      sources.set(
        entry.tag,
        await readBundle(github, release, entry.tag, stage, request),
      );
    }
    const source = sources.get(entry.tag);
    if (!isDeepStrictEqual(source.targets[target], entry))
      throw Error("Target does not match original release: " + target);
    const names = app ? [app.file, app.updateFile] : [targetFiles[target]];
    const assets = names.map((name) => source.assets.get(name));
    for (const { name, digest, size } of assets) {
      const previous = latest.assets.get(name);
      if (previous.digest !== digest || previous.size !== size)
        throw Error("Latest differs from original release: " + name);
    }

    const path = await source.download(names[0]);
    if (app) {
      const feed = await source.download(app.updateFile);
      await verifyFeed(feed, app, publicKey, entry, assets[0]);
      // The release Mac already inspected the native credential signature.
      // On Linux the original asset digest and signed feed bind the same DMG.
      if (!carryOnly) {
        signatures[target] = await inspectInstaller(path, app, entry);
        if (!signatures[target])
          throw Error("Missing previous signature: " + app.title);
      }
      if (carry) await rename(feed, join(output, app.updateFile));
    } else {
      verifyDockerStamp(path, entry);
    }
    if (carry) {
      await rename(path, join(output, names[0]));
      carried[target] = { entry, assets };
    }
  }
  return { carried, signatures };
}
