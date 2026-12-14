import { execFileSync } from "node:child_process";
import { createHash, X509Certificate } from "node:crypto";
import {
  copyFile,
  mkdir,
  mkdtemp,
  readFile,
  rename,
  rm,
  stat,
} from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const native = fileURLToPath(new URL("../src-tauri/", import.meta.url));
const service = join(native, "credentials");
export const serviceName = "app.work-system.desktop.credentials";

function certificateFor(identity) {
  if (/^[0-9a-f]{40}$/i.test(identity)) return identity.toLowerCase();
  const pem = execFileSync(
    "/usr/bin/security",
    ["find-certificate", "-c", identity, "-p"],
    { encoding: "utf8" },
  );
  return new X509Certificate(pem).fingerprint.replaceAll(":", "").toLowerCase();
}

export async function prepareCredentialService(identity) {
  const certificate = certificateFor(identity);
  const identityRequirement = `identifier "${serviceName}" and certificate leaf = H"${certificate}"`;
  const checksum = createHash("sha256").update(certificate);
  for (const name of [
    import.meta.filename,
    join(service, "protocol.h"),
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
  const directory = join(cache, checksum.digest("hex"));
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
        `-DWS_CERTIFICATE="${certificate}"`,
        join(service, "service.m"),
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
      execFileSync("/usr/bin/codesign", [
        "--force",
        "--options",
        "runtime",
        "--timestamp=none",
        "--sign",
        identity,
        bundle,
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
  execFileSync("/usr/bin/codesign", [
    "--verify",
    "--strict",
    "-R=" + identityRequirement,
    path,
  ]);
  return { certificate, path, bundleName };
}
