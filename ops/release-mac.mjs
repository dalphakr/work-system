import { execFileSync } from "node:child_process";
import {
  copyFile,
  mkdir,
  mkdtemp,
  readFile,
  rename,
  rm,
} from "node:fs/promises";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  applicationSignature,
  checkApplication,
  developerIdSigner,
  satisfies,
} from "../apps/desktop/native/updates/macos-signature.mjs";
import {
  githubUpdateFeed,
  integratedProduct,
} from "../apps/desktop/native/updates/manifest.mjs";
import { developerIdTeam } from "../apps/desktop/scripts/developer-id.mjs";
import { withInstaller } from "../apps/desktop/scripts/installer-app.mjs";
import { verifyIntegratedPostgres } from "../apps/desktop/scripts/postgres-native.mjs";
import { verifyDistribution } from "./compliance/distribution.mjs";
import { archiveSources } from "./compliance/sources.mjs";
import {
  allTargets,
  checkTarget,
  dockerContext,
  installers,
  manifest,
  publish,
  releaseNotices,
  verifyUpdateSource,
} from "./release-assets.mjs";
import { preparePrevious, releaseOptions } from "./release-bundle.mjs";
import { githubRelease, verifyDownloads } from "./release-github.mjs";
import { releaseVersion } from "./release-version.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const git = (...args) =>
  execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
const { mode, selected } = releaseOptions(process.argv.slice(2));
const publishing = mode === "--publish";
const apps = installers.filter((app) => selected.includes(app.target));

const commit = git("rev-parse", "HEAD");
const version = releaseVersion(root, commit, true);
const candidate = { commit, tag: "v" + version };
const home = resolve(
  process.env.WORK_SYSTEM_RELEASE_HOME || join(root, "dist/releases"),
);
const target = join(home, "target");
const output = join(
  home,
  publishing ? "publish" : "build",
  candidate.tag +
    "-" +
    commit.slice(0, 12) +
    (!publishing && selected.length < allTargets.length
      ? "-" + selected.join("-")
      : ""),
);
const github = githubRelease(candidate, output);

async function previousSignature(dmg, app, entry, team, publicKey) {
  return withInstaller(
    dmg,
    async (path) => {
      if (!satisfies(path, developerIdSigner(team)))
        throw Error("Developer ID team changed");
      const signature = applicationSignature(path, {
        expectedProduct: app.product,
      });
      const runtime = join(path, "Contents/Resources/runtime");
      const metadata = JSON.parse(
        await readFile(join(runtime, "release.json"), "utf8"),
      );
      verifyUpdateSource(app, metadata);
      if (
        metadata.version !== entry.version ||
        metadata.build !== entry.commit.slice(0, 12) ||
        !(await readFile(join(runtime, "updates/public.pem"))).equals(publicKey)
      )
        throw Error("Previous installer identity mismatch: " + app.file);
      return signature;
    },
    app.title + ".app",
  );
}

async function build(stage) {
  if (process.platform !== "darwin" || process.arch !== "arm64")
    throw Error("Use an Apple Silicon Mac");
  const team =
    (publishing || apps.length) &&
    developerIdTeam(process.env.WORK_SYSTEM_DEVELOPER_ID?.trim() || "");
  if (apps.length && !process.env.WORK_SYSTEM_NOTARY_PROFILE?.trim())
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
  if (publishing) env.WORK_SYSTEM_UPDATE_FEED_URL = githubUpdateFeed;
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
  const publicKey = await readFile(
    join(source, "apps/desktop/release/public.pem"),
  );
  const { carried, signatures } = await preparePrevious({
    github,
    baseTag: state.latest,
    stage,
    output: assets,
    selected,
    publishing,
    publicKey,
    inspectInstaller: (path, app, entry) =>
      previousSignature(path, app, entry, team, publicKey),
  });
  if (selected.includes("docker"))
    await dockerContext(source, stage, assets, version, commit);
  else await releaseNotices(source, stage, assets, version, commit);
  for (const app of apps) {
    console.log("Building and notarizing", app.title, version, commit);
    run(process.execPath, [
      "apps/desktop/scripts/build-release.mjs",
      ...(app.product === integratedProduct ? ["--integrated"] : []),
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
        checkApplication(path, signatures[app.target], app.product);
        await verifyDistribution(
          join(path, "Contents/Resources/runtime/licenses"),
          version,
          commit.slice(0, 12),
        );
        if (app.product === integratedProduct)
          await verifyIntegratedPostgres(path);
        if (publishing) {
          const metadata = JSON.parse(
            await readFile(
              join(path, "Contents/Resources/runtime/release.json"),
              "utf8",
            ),
          );
          verifyUpdateSource(app, metadata);
        }
      },
      app.title + ".app",
    );
  }
  // Build-only runs do not need access to the release signing key.
  let update;
  if (publishing) {
    await archiveSources(stage, assets);
    for (const app of apps) {
      run(process.execPath, [
        "apps/desktop/scripts/sign-release.mjs",
        ...(app.product === integratedProduct ? ["--integrated"] : []),
        join(assets, app.file),
        assets,
      ]);
    }
    update = { ...candidate, publicKey, carried };
  }
  const files = await manifest(assets, update, selected);
  await mkdir(join(output, ".."), { recursive: true });
  await rename(assets, output);
  console.log("Verified release files and checksums:", output);
  return { files, carried };
}

if (publishing) {
  github.publisher();
  github.checkPolicy();
}
const state = github.target();
console.log({
  ...candidate,
  selected,
  latest: state.latest,
  main: state.main,
  existing: state.existing,
  output,
});
if (mode !== "--plan") {
  if (git("status", "--porcelain"))
    throw Error("Commit or set aside local changes before building");
  if (publishing) checkTarget(state, candidate);
  await mkdir(home, { recursive: true, mode: 0o700 });
  const stage = await mkdtemp(join(home, ".release-"));
  try {
    const { files, carried } = await build(stage);
    if (publishing) {
      const url = await publish(
        github,
        { ...candidate, baseTag: state.latest, carried },
        files,
      );
      console.log("Published", url);
      await verifyDownloads(files, candidate.tag, carried);
    }
  } finally {
    await rm(stage, { recursive: true, force: true });
  }
}
