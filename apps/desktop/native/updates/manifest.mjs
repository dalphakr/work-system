import { createHash, verify } from "node:crypto";
import { createReadStream } from "node:fs";

export const product = "app.work-system.desktop";
export const integratedProduct = "app.work-system.integrated";
export const installer = "Work-System-macOS-arm64.dmg";
export const integratedInstaller = "Work-System-Integrated-macOS-arm64.dmg";
export const releaseRepository = "dalphakr/work-system";
export const desktopUpdateFile = "desktop-update.json";
export const integratedUpdateFile = "integrated-update.json";
const releases = `https://github.com/${releaseRepository}/releases`;
export const githubDesktopUpdateFeed = `${releases}/latest/download/${desktopUpdateFile}`;
export const githubUpdateFeed = `${releases}/latest/download/${integratedUpdateFile}`;

// Latest can move between reading the signed manifest and downloading the DMG.
export function desktopInstallerUrl(version) {
  return `${releases}/download/v${version}/${installer}`;
}

export function integratedInstallerUrl(feed, version) {
  return feed === githubUpdateFeed
    ? `${releases}/download/v${version}/${integratedInstaller}`
    : new URL(integratedInstaller, feed).href;
}

export const maxSize = 512 * 1024 * 1024;

export function validRelease(value) {
  return (
    value &&
    typeof value.version === "string" &&
    /^(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})$/.test(
      value.version,
    ) &&
    typeof value.build === "string" &&
    /^[a-f0-9]{12}$/.test(value.build)
  );
}

export function compareVersions(left, right) {
  const a = left.split(".").map(Number),
    b = right.split(".").map(Number);
  return a[0] - b[0] || a[1] - b[1] || a[2] - b[2];
}

export function signedRelease(envelope, key, expectedProduct = product) {
  if (
    typeof envelope?.payload !== "string" ||
    typeof envelope.signature !== "string"
  )
    throw Error("Invalid signed release");
  const data = Buffer.from(envelope.payload, "base64");
  if (!verify(null, data, key, Buffer.from(envelope.signature, "base64")))
    throw Error("Invalid release signature");
  const release = JSON.parse(data.toString("utf8"));
  if (
    !validRelease(release) ||
    release.product !== expectedProduct ||
    release.installer !==
      (expectedProduct === integratedProduct
        ? integratedInstaller
        : installer) ||
    release.target !== "darwin-arm64" ||
    !Number.isSafeInteger(release.size) ||
    release.size <= 0 ||
    release.size > maxSize ||
    typeof release.sha256 !== "string" ||
    !/^[a-f0-9]{64}$/.test(release.sha256)
  )
    throw Error("Invalid signed release metadata");
  return release;
}

export async function digest(file) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest("hex");
}
