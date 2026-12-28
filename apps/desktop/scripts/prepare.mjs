import { execFileSync } from "node:child_process";
import {
  chmod,
  copyFile,
  cp,
  mkdir,
  readdir,
  readFile,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { distribution } from "../../../ops/compliance/distribution.mjs";
import { releaseVersion } from "../../../ops/release-version.mjs";
import {
  githubDesktopUpdateFeed,
  githubUpdateFeed,
  integratedProduct,
  product,
} from "../native/updates/manifest.mjs";
import { bundleHost, bundleLocal } from "./bundle-host.mjs";

const here = fileURLToPath(new URL("../", import.meta.url));
const local = path.resolve(here, "../local");
const bundle = path.join(here, "src-tauri/resources");
const binary = path.join(
  here,
  "src-tauri/binaries/work-system-node-aarch64-apple-darwin",
);
if (process.platform !== "darwin" || process.arch !== "arm64")
  throw Error("Build on Apple Silicon.");
const nodePrefix = process.env.WORK_SYSTEM_NODE_PREFIX?.trim();
const sidecar = nodePrefix
  ? path.resolve(nodePrefix, "bin/node")
  : process.execPath;
const license = path.resolve(path.dirname(sidecar), "../LICENSE");
const developerId =
  process.env.WORK_SYSTEM_DEVELOPER_ID?.trim() ||
  process.env.APPLE_SIGNING_IDENTITY?.trim().startsWith(
    "Developer ID Application:",
  );
if (developerId) {
  execFileSync(
    path.resolve(here, "../../ops/node/check-macos-runtime.sh"),
    [sidecar],
    { stdio: "inherit" },
  );
}
await mkdir(path.dirname(binary), { recursive: true });
await rm(bundle, { recursive: true, force: true });
await mkdir(bundle, { recursive: true });
await copyFile(sidecar, binary);
await chmod(binary, 0o755);
await copyFile(license, path.join(bundle, "NODE-LICENSE"));
const legal = path.join(bundle, "licenses");
await distribution(
  legal,
  process.env.WORK_SYSTEM_RELEASE_VERSION ?? "0.1.0",
  process.env.WORK_SYSTEM_RELEASE_BUILD ?? "development",
);
process.env.WORK_SYSTEM_MODULE_REPORT = path.join(legal, "bundles");
await bundleHost(bundle);
await cp(path.join(here, "native/updates"), path.join(bundle, "updates"), {
  recursive: true,
});
await copyFile(
  path.join(here, "release/public.pem"),
  path.join(bundle, "updates/public.pem"),
);
await writeFile(
  path.join(bundle, "release.json"),
  JSON.stringify({
    product,
    updateFeedUrl: githubDesktopUpdateFeed,
    desktopUpdateProtocol: 1,
    version: process.env.WORK_SYSTEM_RELEASE_VERSION ?? "0.1.0",
    build: process.env.WORK_SYSTEM_RELEASE_BUILD ?? "development",
  }),
);

await bundleLocal(bundle);

const pluginSkill = path.join("skills", "work-system-plugin");
await mkdir(path.join(bundle, pluginSkill), { recursive: true });
for (const entry of ["SKILL.md", "references", "examples", "fixtures"]) {
  await cp(
    path.join(local, pluginSkill, entry),
    path.join(bundle, pluginSkill, entry),
    {
      recursive: true,
    },
  );
}

// Finder copies these resource paths in decomposed form. Sign that same
// spelling while keeping the example file contents and links intact.
async function normalizeResourceNames(directory) {
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const source = path.join(directory, entry.name);
    if (entry.isDirectory()) await normalizeResourceNames(source);
    const name = entry.name.normalize("NFD");
    if (name !== entry.name) await rename(source, path.join(directory, name));
  }
}
await normalizeResourceNames(path.join(bundle, pluginSkill));

const workSystemSkill = path.join("skills", "work-system");
await mkdir(path.join(bundle, workSystemSkill), { recursive: true });
await cp(
  path.join(local, workSystemSkill, "SKILL.md"),
  path.join(bundle, workSystemSkill, "SKILL.md"),
);

const integrated = process.argv.includes("--integrated");
const runtimeOnly = process.argv.includes("--runtime-only");
let commit;
const webEnv = { ...process.env };
if (integrated) {
  commit = execFileSync("git", ["rev-parse", "HEAD"], {
    cwd: here,
    encoding: "utf8",
  }).trim();
  const version =
    process.env.WORK_SYSTEM_RELEASE_VERSION || releaseVersion(here, commit);
  const build = commit.slice(0, 12);
  const dist = path.resolve(here, "../server/dist");
  await mkdir(dist, { recursive: true });
  await writeFile(
    path.join(dist, "release.json"),
    JSON.stringify({ version, build }),
  );
  webEnv.VITE_WORK_SYSTEM_RELEASE_BUILD = build;
  webEnv.VITE_WORK_SYSTEM_RELEASE_VERSION = version;
  if (runtimeOnly)
    execFileSync(
      process.execPath,
      [path.resolve(here, "../../ops/prepare-server-catalog.mjs")],
      { cwd: here, env: webEnv, stdio: "inherit" },
    );
}

if (!runtimeOnly) {
  execFileSync("pnpm", ["run", "register:build"], {
    cwd: here,
    stdio: "inherit",
  });
  execFileSync("pnpm", ["--filter", "@work-system/web", "build"], {
    cwd: here,
    env: webEnv,
    stdio: "inherit",
  });
  await cp(path.resolve(here, "../web/dist"), path.join(bundle, "web"), {
    recursive: true,
  });
}

if (integrated) {
  const { bundleServer } = await import("./bundle-server.mjs");
  await bundleServer(path.join(bundle, "server"), commit);
  for (const name of [
    "integrated-server.mjs",
    "boot-proof.mjs",
    "overlay-generation.mjs",
    "integrated-control.mjs",
    "integrated-backup.mjs",
  ])
    await copyFile(path.join(here, "native", name), path.join(bundle, name));
  const serverRelease = JSON.parse(
    await readFile(
      path.join(bundle, "server/apps/server/dist/release.json"),
      "utf8",
    ),
  );
  const feed = new URL(
    process.env.WORK_SYSTEM_UPDATE_FEED_URL || githubUpdateFeed,
  );
  if (feed.protocol !== "https:" || feed.username || feed.password || feed.hash)
    throw Error("Expected an HTTPS integrated release feed");
  await writeFile(
    path.join(bundle, "release.json"),
    JSON.stringify({
      ...serverRelease,
      product: integratedProduct,
      updateFeedUrl: feed.href,
      integratedUpdateProtocol: 1,
    }),
  );
}
