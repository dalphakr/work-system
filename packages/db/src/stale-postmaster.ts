import { execFile } from "node:child_process";
import { readFile, readlink, realpath, rm } from "node:fs/promises";
import { basename, join } from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

/**
 * Removes the postmaster.pid left behind when the previous PostgreSQL stopped
 * without a clean shutdown (power loss, a killed container or app). A
 * PostgreSQL that still runs on this directory keeps blocking the start.
 */
export async function clearStalePostmasterPid(databaseDir: string) {
  const path = join(databaseDir, "postmaster.pid");
  let contents: string;
  try {
    contents = await readFile(path, "utf8");
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT")
      return;
    throw error;
  }
  const pid = Number(contents.split("\n")[0]);
  if (!Number.isInteger(pid) || pid <= 0)
    throw new Error(`Unreadable ${path}. Check whether PostgreSQL still runs.`);
  if (await postmasterRunning(pid, databaseDir))
    throw new Error(
      `PostgreSQL (PID ${pid}) still runs on ${databaseDir}. Stop it before starting the server.`,
    );
  console.error(
    `Removing ${path}: its PostgreSQL (PID ${pid}) is no longer running.`,
  );
  await rm(path, { force: true });
}

// A recorded PID can belong to another process after a reboot or in a new
// container. Treat it as our postmaster only when it is a postgres process on
// this directory. When the process cannot be inspected, assume it runs.
async function postmasterRunning(pid: number, databaseDir: string) {
  try {
    process.kill(pid, 0);
  } catch (error) {
    // EPERM means another user's process, which cannot be this server's postmaster.
    if (
      error instanceof Error &&
      "code" in error &&
      (error.code === "ESRCH" || error.code === "EPERM")
    )
      return false;
    throw error;
  }
  try {
    const expected = await realpath(databaseDir);
    if (process.platform === "linux") {
      const [executable, directory] = await Promise.all([
        readlink(`/proc/${pid}/exe`),
        readlink(`/proc/${pid}/cwd`),
      ]);
      return basename(executable) === "postgres" && directory === expected;
    }
    // PostgreSQL runs with its data directory as the working directory.
    const { stdout } = await execFileAsync("/usr/sbin/lsof", [
      "-a",
      "-p",
      String(pid),
      "-d",
      "cwd",
      "-Fn",
    ]);
    return stdout.split("\n").includes(`n${expected}`);
  } catch {
    return true;
  }
}
