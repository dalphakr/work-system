// The installed updater runs the candidate's web build after stamping the server.
import { execFileSync } from "node:child_process";
import { lstat, readFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const release = dirname(dirname(fileURLToPath(import.meta.url)));
const catalogPath = "apps/server/dist/included-plugins";

async function optionalJson(path) {
  try {
    return JSON.parse(await readFile(path, "utf8"));
  } catch (error) {
    if (error.code === "ENOENT") return undefined;
    throw error;
  }
}

async function exists(path) {
  try {
    await lstat(path);
    return true;
  } catch (error) {
    if (error.code === "ENOENT") return false;
    throw error;
  }
}

async function prepare() {
  const version = process.env.VITE_WORK_SYSTEM_RELEASE_VERSION;
  const build = process.env.VITE_WORK_SYSTEM_RELEASE_BUILD;
  if (!version && !build) return;
  const stamp = await optionalJson(
    join(release, "apps/server/dist/release.json"),
  );
  if (stamp === undefined) return;
  const commit = execFileSync("git", ["rev-parse", "HEAD"], {
    cwd: release,
    encoding: "utf8",
  }).trim();
  if (
    stamp?.version !== version ||
    stamp?.build !== build ||
    commit.slice(0, 12) !== build
  )
    throw Error("Web, server and source release identities differ");

  const releases = dirname(release);
  const history = [];
  if (basename(releases) === "releases" && basename(release) === commit) {
    const data = dirname(releases);
    const seen = new Set();
    for (const name of ["active.json", "previous.json"]) {
      const state = await optionalJson(join(data, name));
      if (state === undefined) continue;
      if (!/^[a-f0-9]{40,64}$/.test(state?.sha))
        throw Error("Invalid deployed commit");
      if (seen.has(state.sha) || state.sha === commit) continue;
      seen.add(state.sha);
      const old = join(releases, state.sha);
      const catalog = join(old, catalogPath);
      if (await exists(catalog)) history.push(state.sha, catalog);
      else if (await exists(join(old, "ops/package-included-plugins.mjs")))
        throw Error(`Missing deployed plugin catalog at ${state.sha}`);
    }
  }
  const pnpm = process.env.npm_execpath || "pnpm";
  execFileSync(
    pnpm,
    [
      "--filter",
      "@work-system/server",
      "exec",
      "tsx",
      join(release, "ops/package-included-plugins.mjs"),
      release,
      pnpm,
      ...history,
    ],
    { cwd: release, stdio: "inherit" },
  );
}
await prepare();
