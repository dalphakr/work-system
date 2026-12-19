import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { createWriteStream } from "node:fs";
import {
  mkdir,
  mkdtemp,
  readFile,
  rename,
  rm,
  rmdir,
  stat,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { promisify } from "node:util";
import { retrySnapshot } from "./failures.mjs";
import { applicationSignature, checkApplication } from "./macos-signature.mjs";
import {
  compareVersions,
  digest,
  integratedInstallerUrl,
  integratedProduct,
  paths,
  product,
  signedRelease,
  validRelease,
} from "./manifest.mjs";

const exec = promisify(execFile);
const [operation, cache, appPath] = process.argv.slice(2);
const app = JSON.parse(
  await readFile(new URL("../release.json", import.meta.url), "utf8"),
);
const key = await readFile(new URL("./public.pem", import.meta.url));
const announce = (value) => process.stdout.write(JSON.stringify(value) + "\n");
const pendingFile = join(cache, "pending.json");
const failureFile = join(cache, "install-failure.json");

const integrated = app.product === integratedProduct;
const expectedProduct = integrated ? integratedProduct : product;
const feed = integrated ? httpsUrl(app.updateFeedUrl).href : null;

function httpsUrl(value) {
  const url = new URL(value);
  if (url.protocol !== "https:" || url.username || url.password || url.hash)
    throw Error("Invalid integrated update URL");
  return url;
}

async function fetchRelease(url, options) {
  if (!integrated) return fetch(url, { ...options, redirect: "error" });
  let next = httpsUrl(url);
  for (let redirects = 0; ; redirects++) {
    const response = await fetch(next, { ...options, redirect: "manual" });
    if (![301, 302, 303, 307, 308].includes(response.status)) return response;
    const location = response.headers.get("location");
    await response.body?.cancel();
    if (!location || redirects >= 3) throw Error("Invalid update redirect");
    next = httpsUrl(new URL(location, next));
  }
}
function originOf(value) {
  const u = new URL(value);
  if (!["http:", "https:"].includes(u.protocol) || u.origin !== value)
    throw Error("Invalid workspace origin");
  return u.origin;
}
async function jsonResponse(url, options) {
  const res = await fetchRelease(url, {
    ...options,
    redirect: "error",
    signal: AbortSignal.timeout(6000),
  });
  if (!res.ok || !res.body) throw Error("Workspace unavailable");
  const chunks = [];
  let size = 0;
  try {
    for await (const bytes of res.body) {
      size += bytes.length;
      if (size > 65536) throw Error("Release response too large");
      chunks.push(bytes);
    }
    return JSON.parse(Buffer.concat(chunks));
  } finally {
    if (!res.body.locked) await res.body.cancel().catch(() => {});
  }
}
async function offer(origin) {
  if (integrated) {
    if (origin !== feed) throw Error("Incorrect integrated update source");
    const envelope = await jsonResponse(feed);
    const release = signedRelease(envelope, key, expectedProduct);
    return compareVersions(release.version, app.version) > 0
      ? { origin: feed, envelope, release }
      : null;
  }
  const info = await jsonResponse(origin + "/api/commands/server.getInfo", {
    method: "POST",
    headers: { "content-type": "application/json", origin },
    body: "{}",
  });
  const target = info.desktop;
  if (
    !validRelease(target) ||
    compareVersions(target.version, app.version) <= 0
  )
    return null;
  const envelope = await jsonResponse(origin + paths(target.build).updatePath);
  const release = signedRelease(envelope, key);
  if (release.version !== target.version || release.build !== target.build)
    throw Error("Signed release mismatch");
  return { origin, envelope, release };
}
function targetOf(record) {
  const { version, build } = record.release;
  return {
    version,
    build,
    installerUrl: integrated
      ? integratedInstallerUrl(feed, version)
      : record.origin + paths(build).installerPath,
  };
}
async function stored(origins) {
  try {
    const record = JSON.parse(await readFile(pendingFile, "utf8"));
    const release = signedRelease(record.envelope, key, expectedProduct);
    if (
      !origins.includes(record.origin) ||
      compareVersions(release.version, app.version) <= 0
    )
      return null;
    const file = join(cache, release.build + ".dmg");
    if (
      (await stat(file)).size !== release.size ||
      (await digest(file)) !== release.sha256
    )
      return null;
    return { origin: record.origin, envelope: record.envelope, release };
  } catch {
    return null;
  }
}
async function download(record) {
  const { release, origin, envelope } = record;
  const tmp = await mkdtemp(join(cache, "download-"));
  try {
    const file = join(tmp, "installer.dmg");
    const res = await fetchRelease(targetOf(record).installerUrl, {
      redirect: "error",
      signal: AbortSignal.timeout(300000),
    });
    if (!res.ok || !res.body) throw Error("Download failed");
    const hash = createHash("sha256");
    let size = 0;
    const measure = new Transform({
      transform(chunk, _encoding, done) {
        size += chunk.length;
        if (size > release.size) return done(Error("Update size mismatch"));
        hash.update(chunk);
        done(null, chunk);
      },
    });
    await pipeline(
      Readable.fromWeb(res.body),
      measure,
      createWriteStream(file, { flags: "wx", mode: 0o600 }),
    );
    if (size !== release.size || hash.digest("hex") !== release.sha256)
      throw Error("Update digest mismatch");
    await rename(file, join(cache, release.build + ".dmg"));
    const note = join(tmp, "pending.json");
    await writeFile(note, JSON.stringify({ origin, envelope }), {
      mode: 0o600,
    });
    await rename(note, pendingFile);
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
}
async function check(origins, manual) {
  const previous = await stored(origins);
  const results = await Promise.allSettled(origins.map(offer));
  const records = results.flatMap((r) =>
    r.status === "fulfilled" && r.value ? [r.value] : [],
  );
  if (previous) records.push(previous);
  records.sort((a, b) => compareVersions(b.release.version, a.release.version));
  const record = records[0];
  if (!record) {
    const failed = results.some((r) => r.status === "rejected");
    announce({
      status: failed ? "download-error" : "up-to-date",
      app,
      target: null,
    });
    return;
  }
  const target = targetOf(record);
  if (!previous || previous.release.sha256 !== record.release.sha256) {
    announce({ status: "downloading", app, target });
    await download(record);
  }
  let failedInstall = false;
  let backupFailure;
  try {
    const raw = await readFile(failureFile, "utf8");
    failedInstall = raw === target.build;
    if (integrated && raw.startsWith("{"))
      backupFailure = retrySnapshot(raw, target);
  } catch {}
  if (manual && failedInstall) {
    await rm(failureFile, { force: true });
    failedInstall = false;
  }
  announce({
    status: backupFailure
      ? "backup-error"
      : failedInstall
        ? "install-error"
        : "ready",
    ...backupFailure,
    app,
    target,
  });
}
async function stage(origins, expected) {
  const record = await stored(origins);
  if (!record || !appPath?.endsWith(".app")) throw Error("No verified update");
  const release = record.release;
  if (
    expected?.version !== release.version ||
    expected?.build !== release.build
  )
    throw Error("Prepared update changed");
  const mount = await mkdtemp(join(tmpdir(), "Work System update "));
  const staging = await mkdtemp(join(dirname(appPath), ".work-system-update-"));
  let mounted = false,
    success = false;
  try {
    await exec("/usr/bin/hdiutil", [
      "attach",
      "-readonly",
      "-nobrowse",
      "-mountpoint",
      mount,
      join(cache, release.build + ".dmg"),
    ]);
    mounted = true;
    const candidate = join(staging, basename(appPath));
    await exec("/usr/bin/ditto", [
      join(mount, integrated ? "Work System Server.app" : "Work System.app"),
      candidate,
    ]);
    checkApplication(
      candidate,
      applicationSignature(appPath, { expectedProduct }),
      expectedProduct,
    );
    const contents = join(candidate, "Contents");
    const metadata = JSON.parse(
      await readFile(join(contents, "Resources/runtime/release.json"), "utf8"),
    );
    const plist = join(contents, "Info.plist");
    const field = async (name) =>
      (
        await exec("/usr/bin/plutil", [
          "-extract",
          name,
          "raw",
          "-o",
          "-",
          plist,
        ])
      ).stdout.trim();
    if (
      metadata.version !== release.version ||
      metadata.build !== release.build ||
      (await field("CFBundleIdentifier")) !== expectedProduct ||
      (integrated &&
        (metadata.product !== integratedProduct ||
          metadata.integratedUpdateProtocol !== 1 ||
          !httpsUrl(metadata.updateFeedUrl))) ||
      (await field("CFBundleShortVersionString")) !== release.version
    )
      throw Error("Staged application does not match the signed release");
    await exec("/usr/bin/hdiutil", ["detach", mount]);
    mounted = false;
    announce({ candidate });
    success = true;
  } finally {
    if (mounted)
      await exec("/usr/bin/hdiutil", ["detach", mount, "-force"]).catch(
        () => {},
      );
    await rmdir(mount).catch(() => {});
    if (!success) await rm(staging, { recursive: true, force: true });
  }
}
try {
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  const request = JSON.parse(Buffer.concat(chunks));
  const origins = integrated
    ? [feed]
    : [...new Set(request.origins.map(originOf))];
  await mkdir(cache, { recursive: true, mode: 0o700 });
  if (operation === "check") await check(origins, request.manual === true);
  else if (operation === "stage") await stage(origins, request.expected);
  else throw Error("Unknown update operation");
} catch {
  if (operation === "check")
    announce({ status: "download-error", app, target: null });
  else process.exitCode = 1;
}
