// The native profile lock serializes entrants. A surviving launcher/server still
// owns its generation after the native parent dies, until its lifetime pipe closes.
import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import {
  lstat,
  mkdir,
  readdir,
  readFile,
  realpath,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";

const exec = promisify(execFile);
async function exists(file) {
  return lstat(file).catch((error) => {
    if (error.code !== "ENOENT") throw error;
    return null;
  });
}
function running(pid) {
  if (!Number.isSafeInteger(pid) || pid <= 1)
    throw Error("Invalid generation process");
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    if (error.code !== "ESRCH") throw error;
    return false;
  }
}
async function privateDirectory(dir) {
  const stat = await lstat(dir);
  if (
    !stat.isDirectory() ||
    stat.uid !== process.getuid() ||
    stat.mode & 0o077 ||
    (await realpath(dir)) !== dir
  )
    throw Error("Unsafe overlay directory");
}

async function reapCluster(dir, pgCtl) {
  await privateDirectory(dir);
  const cluster = join(dir, "postgres");
  if (!(await exists(cluster))) return;
  await privateDirectory(cluster);
  const pidfile = join(cluster, "postmaster.pid");
  if (!(await exists(pidfile))) return;
  if (!(await lstat(pidfile)).isFile())
    throw Error("Unexpected overlay PID file");
  const [id, data, started] = (await readFile(pidfile, "utf8")).split("\n");
  const pid = Number(id);
  if (data !== cluster || !/^\d+$/.test(started))
    throw Error("Unexpected overlay cluster");
  if (!running(pid)) return;
  // Confirm the OS process and its working directory before pg_ctl can signal it.
  const { stdout } = await exec(
    "/usr/sbin/lsof",
    ["-a", "-p", String(pid), "-d", "cwd,txt", "-Ffn"],
    { timeout: 5000 },
  );
  const expected = await realpath(join(pgCtl, "../postgres"));
  const names = stdout.trimEnd().split("\n");
  if (
    !names.includes("n" + expected) ||
    !stdout.includes("fcwd\nn" + cluster + "\n")
  )
    throw Error("Overlay process identity mismatch");
  await exec(pgCtl, ["-D", cluster, "-m", "fast", "-w", "-t", "20", "stop"], {
    timeout: 25000,
  });
  if ((await exists(pidfile)) || running(pid))
    throw Error("Overlay postmaster still running");
}

export async function claimOverlayGeneration(profile, pgCtl) {
  const root = join(await realpath(profile), "write-overlays");
  await mkdir(root, { recursive: true, mode: 0o700 });
  await privateDirectory(root);
  // Staging has no server yet. Retired directories have already passed the
  // postmaster check. Finish an interrupted rename/removal on the next boot.
  for (const name of await readdir(root)) {
    const stage = /^starting-([1-9][0-9]*)-[0-9a-f]{32}$/.exec(name);
    if (
      !(stage && !running(Number(stage[1]))) &&
      !/^retired-[0-9a-f]{32}$/.test(name)
    )
      continue;
    const path = join(root, name);
    try {
      await privateDirectory(path);
      await rm(path, { recursive: true, force: true });
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
  }
  // A nonempty directory can be published atomically without replacing a live owner.
  const active = join(root, "active");
  const generation = randomBytes(16).toString("hex");
  async function cleanup(claimed) {
    await privateDirectory(active);
    const receipt = join(active, "owner.json");
    if (!(await lstat(receipt)).isFile())
      throw Error("Invalid overlay owner receipt");
    const owner = JSON.parse(await readFile(receipt, "utf8"));
    if (
      !/^[a-f0-9]{32}$/.test(owner.generation) ||
      (claimed &&
        (owner.generation !== generation || owner.launcher !== process.pid))
    )
      throw Error("Unexpected overlay owner");
    if (!claimed && running(owner.launcher)) return false;
    const child = join(active, "server.pid");
    if (await exists(child)) {
      if (!(await lstat(child)).isFile())
        throw Error("Invalid overlay server receipt");
      if (running(Number(await readFile(child, "utf8")))) return false;
    }
    const directory = join(active, owner.generation);
    await privateDirectory(directory);
    for (const entry of await readdir(directory)) {
      if (!/^ws-overlay-[a-zA-Z0-9]{6}$/.test(entry))
        throw Error("Unexpected overlay entry");
      await reapCluster(join(directory, entry), pgCtl);
    }
    // Rename before removal so this launcher cannot unlink the next generation.
    const retired = join(root, "retired-" + owner.generation);
    await rename(active, retired);
    await rm(retired, { recursive: true });
    return true;
  }
  for (let attempt = 0; await exists(active); attempt++) {
    try {
      if (await cleanup(false)) break;
    } catch (error) {
      if (error.code === "ENOENT" && !(await exists(active))) break;
      throw error;
    }
    if (attempt >= 100)
      throw Error("Previous embedded server generation is still running");
    await delay(100);
  }
  const stage = join(root, `starting-${process.pid}-${generation}`);
  await mkdir(stage, { mode: 0o700 });
  try {
    await mkdir(join(stage, generation), { mode: 0o700 });
    await writeFile(
      join(stage, "owner.json"),
      JSON.stringify({ generation, launcher: process.pid }),
      { mode: 0o600, flag: "wx" },
    );
    await rename(stage, active);
  } finally {
    await rm(stage, { recursive: true, force: true });
  }
  return {
    generation,
    async attach(child) {
      if (!child.pid) throw Error("Missing embedded server child");
      await writeFile(join(active, "server.pid"), String(child.pid), {
        mode: 0o600,
        flag: "wx",
      });
      child.stdio[4].write(generation + "\n");
    },
    async close() {
      if (!(await cleanup(true)))
        throw Error("Embedded server still owns overlay");
    },
  };
}
