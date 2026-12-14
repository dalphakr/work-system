import { execFileSync, spawnSync } from "node:child_process";
import { lstatSync } from "node:fs";
import { join } from "node:path";
import { product } from "./manifest.mjs";

export const credentialServiceName = `${product}.credentials`;
export const credentialBundle = "WorkSystemCredentials.xpc";

// The requirement codesign assigns to Developer ID code, minus the identifier clause.
// It names the team instead of one certificate, so a renewed certificate keeps the identity.
export function developerIdSigner(team) {
  if (!/^[A-Z0-9]{10}$/.test(team)) throw Error("Invalid Apple Team ID");
  return (
    "anchor apple generic and certificate 1[field.1.2.840.113635.100.6.2.6] exists" +
    " and certificate leaf[field.1.2.840.113635.100.6.1.13] exists" +
    ` and certificate leaf[subject.OU] = "${team}"`
  );
}

function verify(path, requirement) {
  execFileSync(
    "/usr/bin/codesign",
    ["--verify", "--deep", "--strict", "-R=" + requirement, path],
    { stdio: "pipe" },
  );
}

export function satisfies(path, requirement) {
  try {
    verify(path, requirement);
    return true;
  } catch {
    return false;
  }
}

export function applicationSignature(
  app,
  { previousInstaller = false, expectedProduct = product } = {},
) {
  const identity = `identifier "${expectedProduct}"`;
  verify(app, `${identity} and certificate leaf[subject.CN] exists`);
  const display = spawnSync("/usr/bin/codesign", ["-d", "-r-", app], {
    encoding: "utf8",
  });
  const requirement = /^designated => (.+)$/m.exec(
    display.stdout + "\n" + display.stderr,
  )?.[1];
  if (display.status !== 0 || !requirement?.startsWith(identity + " and ")) {
    throw Error("Missing application signing requirement");
  }
  const service = join(app, "Contents/XPCServices", credentialBundle);
  if (previousInstaller && !lstatSync(service, { throwIfNoEntry: false })) {
    return { requirement, credentialHash: null };
  }
  // Apply the app's signer constraints to the embedded service's own identity.
  verify(
    service,
    `identifier "${expectedProduct}.credentials"` +
      requirement.slice(identity.length),
  );
  const details = spawnSync(
    "/usr/bin/codesign",
    ["-dvvv", "--arch", "arm64", service],
    { encoding: "utf8" },
  );
  const hash = /^CandidateCDHashFull sha256=([0-9a-f]{64})$/m.exec(
    details.stderr,
  )?.[1];
  if (details.status !== 0 || !hash)
    throw Error("Missing arm64 credential service CodeDirectory");
  return { requirement, credentialHash: hash };
}

export function checkApplication(app, previous, expectedProduct = product) {
  const current = applicationSignature(app, { expectedProduct });
  if (!previous) return;
  verify(app, previous.requirement);
  if (
    previous.credentialHash &&
    previous.credentialHash !== current.credentialHash
  ) {
    throw Error(
      "Installer would replace the credential service with different code",
    );
  }
}
