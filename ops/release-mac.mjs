import { execFileSync } from "node:child_process";
import { createReadStream, createWriteStream } from "node:fs";
import {
  copyFile,
  mkdir,
  mkdtemp,
  readFile,
  rename,
  rm,
} from "node:fs/promises";
import { join, resolve } from "node:path";
import { pipeline } from "node:stream/promises";
import { fileURLToPath } from "node:url";
import {
  applicationSignature,
  checkApplication,
  developerIdSigner,
  satisfies,
} from "../apps/desktop/native/updates/macos-signature.mjs";
import {
  githubUpdateFeed,
  integratedInstaller,
  integratedProduct,
  integratedUpdateFile,
} from "../apps/desktop/native/updates/manifest.mjs";
import { developerIdTeam } from "../apps/desktop/scripts/developer-id.mjs";
import { withInstaller } from "../apps/desktop/scripts/installer-app.mjs";
import { verifyIntegratedPostgres } from "../apps/desktop/scripts/postgres-native.mjs";
import { verifyDistribution } from "./compliance/distribution.mjs";
import { archiveSources } from "./compliance/sources.mjs";
import {
  checkTarget,
  dockerContext,
  installers,
  manifest,
  publish,
  repository,
  sha256,
} from "./release-assets.mjs";
import { githubRelease, verifyDownloads } from "./release-github.mjs";
import { releaseVersion } from "./release-version.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const git = (...args) =>
  execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
const [mode = "--plan", ...extra] = process.argv.slice(2);
if (!["--plan", "--build-only", "--publish"].includes(mode) || extra.length)
  throw Error("Use pnpm release:mac [--plan | --build-only | --publish]");

const commit = git("rev-parse", "HEAD");
const version = releaseVersion(root, commit, true);
const candidate = { commit, tag: "v" + version };
const home = resolve(
  process.env.WORK_SYSTEM_RELEASE_HOME || join(root, "dist/releases"),
);
const target = join(home, "target");
const output = join(
  home,
  mode === "--publish" ? "publish" : "build",
  candidate.tag + "-" + commit.slice(0, 12),
);
const github = githubRelease(candidate, output);

async function previousSignature(previous, app, team, stage) {
  const asset = previous.assets.find((item) => item.name === app.file);
  if (!asset?.digest?.startsWith("sha256:"))
    throw Error("Missing previous installer digest: " + app.file);
  const dmg = join(stage, app.file);
  const response = await fetch(
    `https://github.com/${repository}/releases/download/${previous.tag_name}/${app.file}`,
    { signal: AbortSignal.timeout(300000) },
  );
  if (!response.ok || !response.body)
    throw Error("Cannot retrieve previous installer");
  await pipeline(response.body, createWriteStream(dmg, { flags: "wx" }));
  if ("sha256:" + (await sha256(createReadStream(dmg))) !== asset.digest)
    throw Error("Previous installer checksum mismatch");
  return withInstaller(
    dmg,
    (path) => {
      if (!satisfies(path, developerIdSigner(team)))
        throw Error("Developer ID team changed");
      return applicationSignature(path, { expectedProduct: app.product });
    },
    app.title + ".app",
  );
}

async function build(stage) {
  if (process.platform !== "darwin" || process.arch !== "arm64")
    throw Error("Use an Apple Silicon Mac");
  const team = developerIdTeam(
    process.env.WORK_SYSTEM_DEVELOPER_ID?.trim() || "",
  );
  if (!process.env.WORK_SYSTEM_NOTARY_PROFILE?.trim())
    throw Error("Set WORK_SYSTEM_NOTARY_PROFILE");
  const source = join(stage, "source");
  const assets = join(stage, "assets");
  const env = {
    ...process.env,
    CARGO_TARGET_DIR: target,
    CARGO_BUILD_JOBS: "2",
  };
  // GitHub authentication is needed only in the release driver.
  delete env.GH_TOKEN;
  delete env.GITHUB_TOKEN;
  if (mode === "--publish") env.WORK_SYSTEM_UPDATE_FEED_URL = githubUpdateFeed;
  const run = (program, args) =>
    execFileSync(program, args, { cwd: source, env, stdio: "inherit" });
  await mkdir(assets);
  execFileSync("git", [
    "clone",
    "--quiet",
    "--no-local",
    "--no-checkout",
    "--",
    root,
    source,
  ]);
  run("git", ["checkout", "--quiet", "--detach", commit]);
  run("pnpm", ["install", "--frozen-lockfile"]);
  run("pnpm", ["--filter", "@work-system/desktop", "check"]);
  await dockerContext(source, stage, assets, version, commit);
  const previous = github.latest();
  if (mode === "--publish" && previous.tag_name !== state.latest)
    throw Error("Latest changed while preparing the release");
  for (const app of installers) {
    const signature = await previousSignature(previous, app, team, stage);
    console.log("Building and notarizing", app.title, version, commit);
    run(process.execPath, [
      "apps/desktop/scripts/build-release.mjs",
      ...(app === installers[1] ? ["--integrated"] : []),
    ]);
    const built = join(
      target,
      "release/bundle/dmg",
      `${app.title}_${version}_aarch64.dmg`,
    );
    const dmg = join(assets, app.file);
    await copyFile(built, dmg);
    await withInstaller(
      dmg,
      async (path) => {
        checkApplication(path, signature, app.product);
        await verifyDistribution(
          join(path, "Contents/Resources/runtime/licenses"),
          version,
          commit.slice(0, 12),
        );
        if (app.product === integratedProduct)
          await verifyIntegratedPostgres(path);
        if (mode === "--publish" && app.product === integratedProduct) {
          const metadata = JSON.parse(
            await readFile(
              join(path, "Contents/Resources/runtime/release.json"),
              "utf8",
            ),
          );
          if (
            metadata.updateFeedUrl !== githubUpdateFeed ||
            metadata.integratedUpdateProtocol !== 1
          )
            throw Error("Unexpected integrated update source");
        }
      },
      app.title + ".app",
    );
  }
  // Build-only runs do not need access to the release signing key.
  let update;
  if (mode === "--publish") {
    await archiveSources(stage, assets);
    run(process.execPath, [
      "apps/desktop/scripts/sign-release.mjs",
      "--integrated",
      join(assets, integratedInstaller),
      stage,
    ]);
    await rename(
      join(stage, integratedUpdateFile),
      join(assets, integratedUpdateFile),
    );
    update = {
      ...candidate,
      publicKey: await readFile(
        join(source, "apps/desktop/release/public.pem"),
      ),
    };
  }
  const files = await manifest(assets, update);
  await mkdir(join(output, ".."), { recursive: true });
  await rename(assets, output);
  console.log("Verified installers and checksums:", output);
  return files;
}

if (mode === "--publish") {
  github.publisher();
  github.checkPolicy();
}
const state = github.target();
console.log({
  ...candidate,
  latest: state.latest,
  main: state.main,
  existing: state.existing,
  output,
});
if (mode !== "--plan") {
  if (git("status", "--porcelain"))
    throw Error("Commit or set aside local changes before building");
  if (mode === "--publish") checkTarget(state, candidate);
  await mkdir(home, { recursive: true, mode: 0o700 });
  const stage = await mkdtemp(join(home, ".release-"));
  try {
    const assets = await build(stage);
    if (mode === "--publish") {
      if (github.latest().tag_name !== state.latest)
        throw Error("Latest changed during the build");
      const url = await publish(github, candidate, assets);
      console.log("Published", url);
      await verifyDownloads(assets);
    }
  } finally {
    await rm(stage, { recursive: true, force: true });
  }
}
