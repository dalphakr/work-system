import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";
import {
  compareVersions,
  signedRelease,
  validRelease,
} from "../apps/desktop/native/updates/manifest.mjs";
import {
  allTargets,
  assetNames,
  checksums,
  downloadUrl,
  installers,
  organizationId,
  repository,
  targetFiles,
  targetsFile,
} from "./release-assets.mjs";
import { storeTargets } from "./release-metadata-stores.mjs";

const legacy = "v0.1.1711";
const api = `https://api.github.com/repos/${repository}`;
const publicKey = await readFile(
  new URL("../apps/desktop/release/public.pem", import.meta.url),
);

function published(release) {
  return (
    release.draft === false &&
    release.prerelease === false &&
    release.immutable === true &&
    typeof release.published_at === "string" &&
    Date.parse(release.published_at) <= Date.now() &&
    Number.isSafeInteger(release.id) &&
    release.id > 0 &&
    typeof release.tag_name === "string" &&
    typeof release.target_commitish === "string" &&
    /^[0-9a-f]{40}$/.test(release.target_commitish) &&
    Array.isArray(release.assets)
  );
}

function bundle(release) {
  const tag = release.tag_name;
  return (
    tag.startsWith("v") &&
    release.name === `Work System ${tag.slice(1)}` &&
    validRelease({
      version: tag.slice(1),
      build: release.target_commitish.slice(0, 12),
    }) &&
    (tag === legacy ||
      (compareVersions(tag.slice(1), legacy.slice(1)) > 0 &&
        release.assets.some((asset) => asset.name === targetsFile)))
  );
}

// All authenticated reads stay on the repository API. Public asset and
// store requests carry no credentials, including through CDN redirects.
function github(token, request) {
  if (!token) throw Error("A repository read token is required");
  async function get(path) {
    const response = await request(api + path, {
      headers: {
        authorization: `Bearer ${token}`,
        accept: "application/vnd.github+json",
      },
      redirect: "error",
      signal: AbortSignal.timeout(30000),
    });
    if (!response.ok) throw Error(`GitHub ${path} returned ${response.status}`);
    return response.json();
  }
  return {
    latest: () => get("/releases/latest"),
    async history(expectedId) {
      const releases = new Map();
      let seen = !expectedId;
      for (let page = 1; ; page++) {
        const rows = await get(`/releases?per_page=100&page=${page}`);
        if (!Array.isArray(rows)) throw Error("Invalid GitHub release history");
        for (const row of rows) {
          if (!published(row)) continue;
          if (String(row.id) === expectedId) seen = true;
          const prior = releases.get(row.tag_name);
          if (prior && prior.id !== row.id)
            throw Error("Conflicting public release tags");
          releases.set(row.tag_name, row);
        }
        if (rows.length < 100)
          return seen ? Array.from(releases.values()) : null;
      }
    },
    async verifyTag(release) {
      const tag = release.tag_name;
      const ref = await get(`/git/ref/tags/${encodeURIComponent(tag)}`);
      let object = ref.object;
      if (object?.type === "tag" && /^[a-f0-9]{40}$/.test(object.sha)) {
        const annotated = await get(`/git/tags/${object.sha}`);
        if (annotated.tag !== tag || annotated.sha !== object.sha)
          throw Error(`Unexpected annotated tag for ${tag}`);
        object = annotated.object;
      }
      if (
        ref.ref !== `refs/tags/${tag}` ||
        object?.type !== "commit" ||
        object.sha !== release.target_commitish
      )
        throw Error(`Release commit does not match the published tag ${tag}`);
    },
  };
}

function asset(release, name) {
  const files = release.assets.filter((item) => item.name === name);
  const file = files[0];
  if (
    files.length !== 1 ||
    file.state !== "uploaded" ||
    !Number.isSafeInteger(file.size) ||
    file.size <= 0 ||
    typeof file.digest !== "string" ||
    !/^sha256:[0-9a-f]{64}$/.test(file.digest) ||
    file.browser_download_url !== downloadUrl(release.tag_name, name)
  )
    throw Error(`Invalid GitHub asset ${release.tag_name}/${name}`);
  return file;
}

// Only the small metadata files are needed. For the large archives the
// authenticated API supplies the digest of the actual uploaded bytes.
async function readText(file, request) {
  if (file.size > 65536) throw Error(`Oversized ${file.name}`);
  const response = await request(file.browser_download_url, {
    signal: AbortSignal.timeout(30000),
  });
  if (!response.ok)
    throw Error(`Cannot read ${file.name} (${response.status})`);
  const bytes = Buffer.from(await response.arrayBuffer());
  if (
    bytes.length !== file.size ||
    `sha256:${createHash("sha256").update(bytes).digest("hex")}` !== file.digest
  )
    throw Error(`GitHub checksum mismatch for ${file.name}`);
  return bytes.toString("utf8");
}

async function readBundle(release, request, verify) {
  const { tag_name: tag, target_commitish: commit } = release;
  const names = assetNames(true).filter(
    (name) => tag !== legacy || name !== targetsFile,
  );
  if (
    !isDeepStrictEqual(
      names.sort(),
      release.assets.map((item) => item.name).sort(),
    )
  )
    throw Error(`Unexpected release files at ${tag}`);
  const sums = await readText(asset(release, checksums), request);
  const lines = release.assets
    .filter((item) => item.name !== checksums)
    .map(
      (item) => `${asset(release, item.name).digest.slice(7)}  ${item.name}`,
    );
  if (!isDeepStrictEqual(sums.trimEnd().split("\n").sort(), lines.sort()))
    throw Error(`SHA256SUMS differs from GitHub at ${tag}`);

  const index =
    tag === legacy
      ? null
      : JSON.parse(await readText(asset(release, targetsFile), request));
  const targets = {};
  for (const target of allTargets) {
    const file = asset(release, targetFiles[target]);
    const origin = tag === legacy ? { tag, commit } : index?.targets?.[target];
    if (
      typeof origin?.tag !== "string" ||
      typeof origin.commit !== "string" ||
      !/^[0-9a-f]{40}$/.test(origin.commit) ||
      !origin.tag.startsWith("v") ||
      !validRelease({
        version: origin.tag.slice(1),
        build: origin.commit.slice(0, 12),
      }) ||
      compareVersions(origin.tag.slice(1), tag.slice(1)) > 0 ||
      (origin.tag === tag && origin.commit !== commit)
    )
      throw Error(`Invalid original release for ${target}`);
    const entry = {
      version: origin.tag.slice(1),
      tag: origin.tag,
      url: downloadUrl(origin.tag, file.name),
      sha256: file.digest.slice(7),
      commit: origin.commit,
    };
    const app = installers.find((item) => item.target === target);
    if (app) {
      const envelope = await readText(asset(release, app.updateFile), request);
      const signed = verify(JSON.parse(envelope), publicKey, app.product);
      if (
        signed.version !== entry.version ||
        signed.build !== entry.commit.slice(0, 12) ||
        signed.sha256 !== entry.sha256 ||
        signed.size !== file.size
      )
        throw Error(`Signed manifest mismatch for ${target}`);
    }
    targets[target] = entry;
  }
  if (
    tag !== legacy &&
    !isDeepStrictEqual(index, { schemaVersion: 1, targets })
  )
    throw Error(`Invalid ${targetsFile} at ${tag}`);
  if (!Object.values(targets).some((item) => item.tag === tag))
    throw Error(`Compatibility bundle has no new target at ${tag}`);
  return targets;
}

// A carried file has to be the original upload, including its signed
// envelope. A stale compatibility bundle must never roll back a target.
async function publicDownloads(releases, latest, github, request, verify) {
  const history = releases
    .filter(bundle)
    .sort((a, b) => compareVersions(b.tag_name.slice(1), a.tag_name.slice(1)));
  const current = history[0];
  if (
    !current ||
    current.id !== latest.id ||
    current.tag_name !== latest.tag_name
  )
    throw Error("GitHub Latest must be the newest public compatibility bundle");
  const entries = new Map();
  async function load(release) {
    if (!entries.has(release.id)) {
      await github.verifyTag(release);
      entries.set(release.id, await readBundle(release, request, verify));
    }
    return entries.get(release.id);
  }
  const targets = await load(current);
  for (const [target, entry] of Object.entries(targets)) {
    const origin = history.find((item) => item.tag_name === entry.tag);
    if (!origin || !isDeepStrictEqual((await load(origin))[target], entry))
      throw Error(`Missing or inconsistent original release for ${target}`);
    const app = installers.find((item) => item.target === target);
    const names = app ? [app.file, app.updateFile] : [targetFiles[target]];
    for (const candidate of history) {
      if (candidate === origin) break;
      for (const name of names) {
        const original = asset(origin, name);
        const copy = asset(candidate, name);
        if (original.digest !== copy.digest || original.size !== copy.size)
          throw Error(
            `Changed or rolled back ${name} at ${candidate.tag_name}`,
          );
      }
    }
  }
  return targets;
}

export async function generateMetadata({
  token,
  approvals = {},
  publishedId,
  request = fetch,
  verify = signedRelease,
}) {
  const source = github(token, request);
  for (let attempt = 0; attempt < 3; attempt++) {
    const latest = await source.latest();
    const releases = await source.history(publishedId);
    // A publication webhook may arrive before the list endpoint catches up.
    if (!releases) {
      if (attempt < 2) await delay(2000);
      continue;
    }
    if ((await source.latest()).id !== latest.id) continue;
    const downloads = await publicDownloads(
      releases,
      latest,
      source,
      request,
      verify,
    );
    const stores = await storeTargets(
      releases,
      approvals,
      source.verifyTag,
      request,
    );
    // Publishing a store release leaves Latest untouched. Detect it independently.
    const ids = (rows) => rows.map((row) => row.id).sort((a, b) => a - b);
    if (
      Object.values(approvals).some(Boolean) &&
      !isDeepStrictEqual(ids(releases), ids(await source.history()))
    )
      continue;
    if ((await source.latest()).id === latest.id)
      return { schemaVersion: 1, targets: { ...downloads, ...stores } };
  }
  throw Error(
    "Published release history is incomplete or changed during verification",
  );
}

export async function writeMetadata(directory, metadata) {
  // Refuse to reuse a directory that might still contain a withdrawn target.
  await mkdir(directory);
  const write = (name, value) =>
    writeFile(
      join(directory, `${name}.json`),
      `${JSON.stringify(value, null, 2)}\n`,
      { flag: "wx" },
    );
  await write("latest", metadata);
  for (const [target, entry] of Object.entries(metadata.targets))
    await write(target, { schemaVersion: 1, target, ...entry });
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  const env = process.env;
  if (
    process.argv.length !== 3 ||
    env.GITHUB_REPOSITORY !== repository ||
    env.GITHUB_REPOSITORY_OWNER_ID !== String(organizationId)
  )
    throw Error(`Run the release metadata workflow in ${repository}`);
  const metadata = await generateMetadata({
    token: env.GITHUB_TOKEN,
    publishedId: env.PUBLISHED_RELEASE_ID,
    approvals: {
      iphone: env.PUBLIC_IPHONE_RELEASE_IDS,
      ipad: env.PUBLIC_IPAD_RELEASE_IDS,
      android: env.PUBLIC_ANDROID_RELEASE_IDS,
    },
  });
  await writeMetadata(process.argv[2], metadata);
  for (const [target, entry] of Object.entries(metadata.targets))
    console.log(target, entry.version, entry.tag, entry.url);
}
