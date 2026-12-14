import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  installedRelease,
  installedReleaseRefusal,
} from "../src/installed-release.ts";

const server = fileURLToPath(new URL("..", import.meta.url));
const checkout = join(server, "src/start.ts");
const message =
  "This data folder belongs to the installed server. Start it from its release.";
const sha = "a".repeat(40);

async function installedServer() {
  const folder = await mkdtemp(join(tmpdir(), "work system installed "));
  const root = join(folder, "Server");
  const release = join(root, "releases", sha);
  const code = join(release, "apps/server/src/start.ts");
  await mkdir(join(root, "db", "current"), { recursive: true });
  await mkdir(join(root, "releases", "notes", "apps"), { recursive: true });
  await mkdir(join(code, ".."), { recursive: true });
  await writeFile(code, "");
  await writeFile(join(root, "service.py"), "");
  return { folder, root, release, code };
}

test("an installed data folder opens only from code inside one of its releases", async (t) => {
  const { folder, root, code } = await installedServer();
  t.after(() => rm(folder, { recursive: true, force: true }));
  const current = join(root, "db", "current");
  const next = join(root, "db", "next");
  assert.equal(installedReleaseRefusal(current, code), null);
  assert.equal(installedReleaseRefusal(next, code), null);
  assert.equal(installedReleaseRefusal(current, checkout), message);
  assert.equal(installedReleaseRefusal(next, checkout), message);
  assert.equal(
    installedReleaseRefusal(current, join(root, "releases/notes/apps")),
    message,
  );
  assert.equal(
    installedReleaseRefusal(current, join(root, "releases")),
    message,
  );
  // Only a release opening its installed folder carries the release setting.
  assert.equal(installedRelease(current, code), sha);
  assert.equal(installedRelease(next, code), sha);
  assert.equal(installedRelease(current, checkout), undefined);
  assert.equal(installedRelease(join(folder, "data"), code), undefined);
  // Folders outside the installed layout still start from any checkout.
  assert.equal(installedReleaseRefusal(join(folder, "data"), checkout), null);
  await rm(join(root, "service.py"));
  assert.equal(installedReleaseRefusal(current, checkout), null);
});

test("a checkout's start.ts exits on an installed data folder before opening it", async (t) => {
  const { folder, root, release } = await installedServer();
  t.after(() => rm(folder, { recursive: true, force: true }));
  // The checkout's code is refused whether it starts from the checkout or with
  // a release as its working directory.
  for (const [name, cwd] of [
    ["current", server],
    ["next", release],
  ]) {
    const data = join(root, "db", name);
    const child = spawn(
      process.execPath,
      ["--import", import.meta.resolve("tsx"), checkout],
      {
        cwd,
        env: {
          ...process.env,
          HOST: "127.0.0.1",
          PORT: "0",
          WORK_SYSTEM_DATA_DIR: data,
        },
        stdio: ["ignore", "ignore", "pipe"],
      },
    );
    let stderr = "";
    child.stderr.on("data", (chunk) => {
      stderr += chunk;
    });
    // Without the guard the server opens the folder and keeps running. Stop it
    // so its cluster shuts down, and fail.
    const timer = setTimeout(() => child.kill("SIGTERM"), 20_000);
    const exit = await new Promise((resolve) => child.on("exit", resolve));
    clearTimeout(timer);
    assert.equal(exit, 1, stderr);
    assert.match(stderr, /This data folder belongs to the installed server/);
    if (name === "current") assert.deepEqual(await readdir(data), []);
    else assert.equal(existsSync(data), false);
  }
});
