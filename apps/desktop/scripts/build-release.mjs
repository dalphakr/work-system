import { execFileSync } from "node:child_process";
import {
  mkdir,
  mkdtemp,
  readFile,
  rename,
  rm,
  symlink,
} from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { releaseVersion } from "../../../ops/release-version.mjs";

import { prepareCredentialService } from "./credential-service.mjs";
import {
  assessNotarized,
  developerIdTeam,
  notarize,
  prepareDeveloperIdService,
  signForDistribution,
} from "./developer-id.mjs";
import { withInstaller } from "./installer-app.mjs";

const desktop = fileURLToPath(new URL("../", import.meta.url));
const git = (...args) =>
  execFileSync("git", args, { cwd: desktop, encoding: "utf8" }).trim();
const commit = git("rev-parse", "HEAD");
const version = releaseVersion(desktop, commit);
const build = commit.slice(0, 12);
// Without these two variables the build keeps the internal certificate path.
const developerId = process.env.WORK_SYSTEM_DEVELOPER_ID?.trim();
const notaryProfile = process.env.WORK_SYSTEM_NOTARY_PROFILE?.trim();
if (notaryProfile && !developerId)
  throw Error("WORK_SYSTEM_NOTARY_PROFILE needs WORK_SYSTEM_DEVELOPER_ID");
const team = developerId && developerIdTeam(developerId);
const integrated = process.argv.includes("--integrated");
const signingIdentity =
  developerId || process.env.APPLE_SIGNING_IDENTITY?.trim();
const service =
  integrated && signingIdentity && signingIdentity !== "-"
    ? await (await import("./integrated-signing.mjs")).prepareIntegratedVault(
        signingIdentity,
        team,
      )
    : developerId
      ? await prepareDeveloperIdService(developerId, team)
      : signingIdentity && signingIdentity !== "-"
        ? await prepareCredentialService(signingIdentity)
        : null;
const bundle = signingIdentity
  ? {
      macOS: {
        signingIdentity,
        ...(service && {
          files: { ["XPCServices/" + service.bundleName]: service.path },
        }),
      },
    }
  : undefined;
execFileSync(
  "pnpm",
  [
    "exec",
    "tauri",
    "build",
    "--config",
    "src-tauri/bundle.json",
    ...(integrated ? ["--config", "src-tauri/tauri.integrated.conf.json"] : []),
    "--config",
    JSON.stringify({ version, bundle }),
    "--bundles",
    "app",
  ],
  {
    cwd: desktop,
    stdio: "inherit",
    env: {
      ...process.env,
      WORK_SYSTEM_INTEGRATED_BUILD: integrated ? "1" : "",
      WORK_SYSTEM_CREDENTIAL_CERTIFICATE: service?.certificate ?? "",
      WORK_SYSTEM_CREDENTIAL_TEAM: team || "",
      WORK_SYSTEM_RELEASE_VERSION: version,
      WORK_SYSTEM_RELEASE_BUILD: build,
      VITE_WORK_SYSTEM_RELEASE_VERSION: version,
      VITE_WORK_SYSTEM_RELEASE_BUILD: build,
    },
  },
);

const native = join(desktop, "src-tauri");
const { target_directory: target } = JSON.parse(
  execFileSync("cargo", ["metadata", "--no-deps", "--format-version", "1"], {
    cwd: native,
    encoding: "utf8",
  }),
);
const release = join(target, "release/bundle");
const title = integrated ? "Work System Server" : "Work System";
const appName = title + ".app";
const app = join(release, "macos", appName);
const destination = join(release, "dmg");
const fileName = `${title}_${version}_aarch64.dmg`;
await mkdir(destination, { recursive: true });
const work = await mkdtemp(join(destination, ".installer-"));
try {
  if (integrated && service)
    await (await import("./integrated-signing.mjs")).signIntegrated(
      signingIdentity,
      team,
      app,
      service.signer,
    );
  else if (developerId) await signForDistribution(developerId, team, app);
  if (notaryProfile) {
    // The app carries its own ticket so it opens offline after leaving the DMG.
    const archive = join(work, "app.zip");
    execFileSync("/usr/bin/ditto", ["-c", "-k", "--keepParent", app, archive]);
    notarize(app, notaryProfile, archive);
  }
  const volume = join(work, "volume");
  const image = join(work, fileName);
  await mkdir(volume);
  execFileSync("/usr/bin/ditto", [app, join(volume, appName)]);
  await symlink("/Applications", join(volume, "Applications"));
  // APFS preserves the UTF-8 resource names sealed by the app signature.
  execFileSync(
    "/usr/bin/hdiutil",
    [
      "create",
      "-fs",
      "APFS",
      "-format",
      "UDZO",
      "-volname",
      title,
      "-srcfolder",
      volume,
      image,
    ],
    { stdio: "inherit" },
  );
  execFileSync("/usr/bin/codesign", [
    "--sign",
    signingIdentity || "-",
    ...(developerId ? ["--timestamp"] : []),
    image,
  ]);
  execFileSync("/usr/bin/codesign", ["--verify", "--strict", image]);
  if (notaryProfile) {
    notarize(image, notaryProfile);
    assessNotarized(
      "-t",
      "open",
      "--context",
      "context:primary-signature",
      image,
    );
  }
  await withInstaller(
    image,
    async (packaged) => {
      execFileSync("/usr/bin/codesign", [
        "--verify",
        "--deep",
        "--strict",
        packaged,
      ]);
      if (notaryProfile) assessNotarized(packaged);
      const stamp = JSON.parse(
        await readFile(
          join(packaged, "Contents/Resources/runtime/release.json"),
          "utf8",
        ),
      );
      if (stamp.version !== version || stamp.build !== build)
        throw Error("Packaged app does not match this build");
    },
    appName,
  );
  const installer = join(destination, fileName);
  await rename(image, installer);
  console.log(installer);
} finally {
  await rm(work, { recursive: true, force: true });
}
