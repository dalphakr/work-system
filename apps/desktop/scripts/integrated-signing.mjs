import { execFileSync } from "node:child_process";
import { createHash, X509Certificate } from "node:crypto";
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

import { verifyIntegratedPostgres } from "./postgres-native.mjs";

export const integratedId = "app.work-system.integrated";
const native = fileURLToPath(new URL("../src-tauri/", import.meta.url));
const vault = join(native, "credentials");
const id = integratedId + ".credentials";

function sign(identity, team, file, entitlements) {
  execFileSync("/usr/bin/codesign", [
    "--force",
    "--sign",
    identity,
    "--options",
    "runtime",
    team ? "--timestamp" : "--timestamp=none",
    ...(entitlements ? ["--entitlements", entitlements] : []),
    file,
  ]);
}
function verify(file, identifier, signer) {
  execFileSync("/usr/bin/codesign", [
    "--verify",
    "--deep",
    "--strict",
    `-R=identifier "${identifier}" and ${signer}`,
    file,
  ]);
}

export async function prepareIntegratedVault(identity, team) {
  const certificate = team
    ? null
    : /^[a-f0-9]{40}$/i.test(identity)
      ? identity.toLowerCase()
      : new X509Certificate(
          execFileSync("/usr/bin/security", [
            "find-certificate",
            "-c",
            identity,
            "-p",
          ]),
        ).fingerprint
          .replaceAll(":", "")
          .toLowerCase();
  const signer = team
    ? developerIdSigner(team)
    : `certificate leaf = H"${certificate}"`;
  const args = [
    "clang",
    "-arch",
    "arm64",
    "-mmacosx-version-min=15.0",
    "-O2",
    "-fobjc-arc",
    "-fblocks",
    "-Wno-deprecated-declarations",
    `-DWS_CLIENT_ID="${integratedId}"`,
    team ? `-DWS_TEAM_ID="${team}"` : `-DWS_CERTIFICATE="${certificate}"`,
  ];
  const hash = createHash("sha256").update(JSON.stringify(args));
  for (const file of [
    "protocol.h",
    "developer-id.h",
    "developer-id-service.m",
    "service.m",
    "Info.plist",
    "../src/credentials.m",
  ])
    hash.update(await readFile(join(vault, file)));
  const cache = resolve(
    process.env.CARGO_TARGET_DIR || join(native, "target"),
    "integrated-credential-service",
  );
  const dest = join(cache, hash.digest("hex"));
  const bundleName = "WorkSystemCredentials.xpc";
  const path = join(dest, bundleName);
  if (
    !(await stat(dest).catch((e) => {
      if (e.code !== "ENOENT") throw e;
    }))
  ) {
    await mkdir(cache, { recursive: true, mode: 0o700 });
    const stage = await mkdtemp(join(cache, ".build-"));
    try {
      const bundle = join(stage, bundleName),
        binary = join(bundle, "Contents/MacOS/work-system-credentials");
      await mkdir(dirname(binary), { recursive: true });
      const plist = join(bundle, "Contents/Info.plist");
      await copyFile(join(vault, "Info.plist"), plist);
      execFileSync("/usr/bin/plutil", [
        "-replace",
        "CFBundleIdentifier",
        "-string",
        id,
        plist,
      ]);
      execFileSync("/usr/bin/xcrun", [
        ...args,
        join(vault, team ? "developer-id-service.m" : "service.m"),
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
      await rename(stage, dest).catch((e) => {
        if (!["EEXIST", "ENOTEMPTY"].includes(e.code)) throw e;
      });
    } finally {
      await rm(stage, { recursive: true, force: true });
    }
  }
  // A signed XPC without LC_UUID can pass codesign but dyld refuses to start it.
  const commands = execFileSync(
    "/usr/bin/otool",
    [
      "-arch",
      "arm64",
      "-l",
      join(path, "Contents/MacOS/work-system-credentials"),
    ],
    { encoding: "utf8" },
  );
  if (!/^\s*cmd LC_UUID$/m.test(commands))
    throw Error("Integrated credential service is missing LC_UUID");
  sign(identity, team, path);
  verify(path, id, signer);
  return { path, bundleName, certificate, signer };
}

async function signPostgres(identity, team, folder) {
  for (const entry of await readdir(folder, { withFileTypes: true })) {
    const file = join(folder, entry.name);
    if (entry.isDirectory()) await signPostgres(identity, team, file);
    else if (
      entry.isFile() &&
      (/\.(so|dylib)$/.test(entry.name) ||
        ["postgres", "initdb", "pg_ctl"].includes(entry.name))
    )
      sign(identity, team, file);
  }
}
export async function signIntegrated(identity, team, app, signer) {
  const contents = join(app, "Contents"),
    deps = join(contents, "Resources/runtime/server/node_modules");
  await verifyIntegratedPostgres(app);
  await signPostgres(
    identity,
    team,
    join(deps, "@embedded-postgres/darwin-arm64/native"),
  );
  sign(
    identity,
    team,
    join(deps, "@napi-rs/image-darwin-arm64/image.darwin-arm64.node"),
  );
  sign(
    identity,
    team,
    join(contents, "MacOS/work-system-node"),
    join(native, "Node.entitlements"),
  );
  verify(join(contents, "XPCServices/WorkSystemCredentials.xpc"), id, signer);
  sign(identity, team, app, join(native, "Workspace.entitlements"));
  verify(app, integratedId, signer);
  await verifyIntegratedPostgres(app);
}
