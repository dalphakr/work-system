import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { openDatabase } from "@work-system/db/connection";

const installedDataDir = resolve(
  process.env.WORK_SYSTEM_DATA_DIR ?? join(homedir(), ".work-system"),
);

/**
 * Opens the installed server's database, joining its PostgreSQL if it runs.
 * The schema belongs to the release that created it, so a checkout whose
 * schema differs is refused instead of migrating the installed database.
 */
export async function openInstalledDatabase() {
  let url = process.env.DATABASE_URL;
  if (!url) {
    const directory = join(installedDataDir, "postgres");
    await readFile(join(directory, "PG_VERSION"), "utf8");
    try {
      const lines = (
        await readFile(join(directory, "postmaster.pid"), "utf8")
      ).split("\n");
      const port = Number(lines[3]);
      if (!Number.isInteger(port) || port <= 0 || port > 65535)
        throw new Error("Invalid PostgreSQL port");
      const password = await readFile(
        join(installedDataDir, "postgres.secret"),
        "utf8",
      );
      url = `postgres://work_system:${encodeURIComponent(password)}@127.0.0.1:${port}/postgres`;
    } catch (error) {
      if (
        !(error instanceof Error && "code" in error && error.code === "ENOENT")
      )
        throw error;
    }
  }
  return openDatabase(installedDataDir, url, { migrate: false });
}
