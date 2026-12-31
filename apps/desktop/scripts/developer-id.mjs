import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  copyFile,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rename,
  rm,
  stat,
} from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { developerIdSigner } from "../native/updates/macos-signature.mjs";
import { product } from "../native/updates/manifest.mjs";

const native = fileURLToPath(new URL("../src-tauri/", import.meta.url));
const service = join(native, "credentials");
const serviceName = `${product}.credentials`;

// "Developer ID Application: <name> (<Team ID>)" names both the identity and its team.
export function developerIdTeam(identity) {
  const team = /^Developer ID Application: .+ \(([A-Z0-9]{10})\)$/.exec(
    identity,
  )?.[1];
  if (!team)
    throw Error(
      'WORK_SYSTEM_DEVELOPER_ID must be "Developer ID Application: <name> (<Team ID>)"',
    );
  return team;
}

function codesign(identity, path, entitlements) {
  execFileSync(
    "/usr/bin/codesign",
    [
      "--force",
      "--options",
      "runtime",
      "--timestamp",
      ...(entitlements ? ["--entitlements", entitlements] : []),
      "--sign",
      identity,
      path,
    ],
    { stdio: "inherit" },
  );
}

// The credential service's CodeDirectory hash must stay the same across releases, and the
// linker does not reproduce it. The build is cached by team and sources, not by certificate,
// so a renewed certificate re-signs the same build.
export async function prepareDeveloperIdService(identity, team) {
  const checksum = createHash("sha256").update(team);
  for (const name of [
    import.meta.filename,
    join(service, "protocol.h"),
    join(service, "developer-id.h"),
    join(service, "developer-id-service.m"),
    join(service, "service.m"),
    join(service, "Info.plist"),
    join(native, "src/credentials.m"),
  ]) {
    checksum.update(await readFile(name));
  }
  const cache = join(
    resolve(process.env.CARGO_TARGET_DIR || join(native, "target")),
    "credential-service",
  );
  const directory = join(cache, "developer-id-" + checksum.digest("hex"));
  const bundleName = "WorkSystemCredentials.xpc";
  const path = join(directory, bundleName);
  const cached = await stat(directory).catch((error) => {
    if (error.code !== "ENOENT") throw error;
  });
  if (!cached) {
    await mkdir(cache, { recursive: true, mode: 0o700 });
    const stage = await mkdtemp(join(cache, ".build-"));
    try {
      const bundle = join(stage, bundleName);
      const binary = join(bundle, "Contents/MacOS/work-system-credentials");
      await mkdir(dirname(binary), { recursive: true });
      await copyFile(
        join(service, "Info.plist"),
        join(bundle, "Contents/Info.plist"),
      );
      execFileSync("/usr/bin/xcrun", [
        "clang",
        "-arch",
        "arm64",
        "-mmacosx-version-min=15.0",
        "-O2",
        "-fobjc-arc",
        "-fblocks",
        "-Wno-deprecated-declarations",
        `-DWS_TEAM_ID="${team}"`,
        join(service, "developer-id-service.m"),
        join(native, "src/credentials.m"),
        "-framework",
        "Foundation",
        "-framework",
        "Security",
        "-framework",
        "LocalAuthentication",
        "-o",
        binary,
      ]);
      try {
        await rename(stage, directory);
      } catch (error) {
        if (!["EEXIST", "ENOTEMPTY"].includes(error.code)) throw error;
      }
    } finally {
      await rm(stage, { recursive: true, force: true });
    }
  }
  codesign(identity, path);
  execFileSync("/usr/bin/codesign", [
    "--verify",
    "--strict",
    `-R=identifier "${serviceName}" and ${developerIdSigner(team)}`,
    path,
  ]);
  return { path, bundleName };
}

// Signs nested code before the code that seals it, keeping the bundle's entitlements.
export async function signForDistribution(identity, team, app) {
  const entitlements = join(native, "Node.entitlements");
  const contents = join(app, "Contents");
  const entries = (folder) =>
    readdir(join(contents, folder)).catch((error) => {
      if (error.code === "ENOENT") return [];
      throw error;
    });
  const main = execFileSync(
    "/usr/bin/plutil",
    [
      "-extract",
      "CFBundleExecutable",
      "raw",
      "-o",
      "-",
      join(contents, "Info.plist"),
    ],
    { encoding: "utf8" },
  ).trim();
  for (const name of await entries("MacOS")) {
    if (name !== main)
      codesign(identity, join(contents, "MacOS", name), entitlements);
  }
  for (const folder of ["Frameworks", "XPCServices"]) {
    for (const name of await entries(folder))
      codesign(identity, join(contents, folder, name));
  }
  codesign(identity, app, join(native, "Workspace.entitlements"));
  execFileSync("/usr/bin/codesign", [
    "--verify",
    "--deep",
    "--strict",
    `-R=identifier "${product}" and ${developerIdSigner(team)}`,
    app,
  ]);
}

// Submits to Apple's notary service, waits for the result and attaches the ticket.
export function notarize(path, profile, submission = path) {
  const result = JSON.parse(
    execFileSync(
      "/usr/bin/xcrun",
      [
        "notarytool",
        "submit",
        submission,
        "--keychain-profile",
        profile,
        "--wait",
        "--output-format",
        "json",
      ],
      { encoding: "utf8" },
    ),
  );
  if (result.status !== "Accepted")
    throw Error(
      `Notarization ${result.status}. Details: xcrun notarytool log ${result.id} --keychain-profile ${profile}`,
    );
  execFileSync("/usr/bin/xcrun", ["stapler", "staple", path], {
    stdio: "inherit",
  });
  execFileSync("/usr/bin/xcrun", ["stapler", "validate", path], {
    stdio: "inherit",
  });
}

export function assessNotarized(...args) {
  const result = spawnSync("/usr/sbin/spctl", ["-a", "-vv", ...args], {
    encoding: "utf8",
  });
  const report = result.stdout + result.stderr;
  if (result.status !== 0 || !report.includes("source=Notarized Developer ID"))
    throw Error(`Gatekeeper did not accept the notarized build: ${report}`);
  console.log(report.trim());
}
