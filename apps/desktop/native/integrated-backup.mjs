import { randomUUID } from "node:crypto";
import { constants } from "node:fs";
import {
  access,
  cp,
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { join } from "node:path";

// The native supervisor still owns serve.lock. Independent physical administration
// must leave this cluster offline until the backup is published.
export async function backupStoppedGeneration(
  profile,
  postmaster,
  targetBuild,
) {
  const root = await realpath(profile);
  const data = join(root, "db", "first");
  const cluster = join(data, "postgres");
  const config = join(root, "config.json");
  if (
    (await realpath(cluster)) !== cluster ||
    (await realpath(config)) !== config ||
    (await realpath(join(cluster, "pg_wal"))) !== join(cluster, "pg_wal") ||
    (await readdir(join(cluster, "pg_tblspc"))).length
  )
    throw Error("Cannot back up a cluster with external data paths");
  async function offline() {
    try {
      await lstat(join(cluster, "postmaster.pid"));
      throw Error("Original PostgreSQL is still present");
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
    if (postmaster) {
      try {
        process.kill(postmaster, 0);
        throw Error("Original postmaster has not exited");
      } catch (error) {
        if (error.code !== "ESRCH") throw error;
      }
    }
  }
  await offline();
  const backups = join(root, "backups");
  await mkdir(backups, { recursive: true, mode: 0o700 });
  const mode = await lstat(backups);
  if (!mode.isDirectory() || mode.uid !== process.getuid() || mode.mode & 0o077)
    throw Error("Unexpected integrated backup directory");
  const staging = await mkdtemp(join(backups, ".partial-"));
  try {
    await mkdir(join(staging, "db"), { mode: 0o700 });
    await cp(config, join(staging, "config.json"), {
      mode: constants.COPYFILE_FICLONE,
    });
    await cp(data, join(staging, "db", "first"), {
      mode: constants.COPYFILE_FICLONE,
      recursive: true,
      verbatimSymlinks: true,
    });
    await access(join(staging, "db", "first", "postgres", "PG_VERSION"));
    if (
      (await readFile(config, "utf8")) !==
      (await readFile(join(staging, "config.json"), "utf8"))
    )
      throw Error("Server configuration changed during backup");
    await offline();
    const createdAt = new Date().toISOString();
    if (targetBuild) {
      await writeFile(
        join(staging, "update-backup.json"),
        JSON.stringify({ createdAt, targetBuild, status: "complete" }),
        { flag: "wx", mode: 0o600 },
      );
    }
    const target = join(
      backups,
      createdAt.replaceAll(":", "-") + "-" + randomUUID(),
    );
    await rename(staging, target);
    return target;
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
}
