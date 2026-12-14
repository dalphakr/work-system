// Probe a new server only on a disposable copy of the published, stopped backup.
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { constants } from "node:fs";
import { cp, mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { dirname, join } from "node:path";

import { failureExitCode } from "./failures.mjs";

async function probe() {
  const [candidate, backup, build] = process.argv.slice(2);
  const contents = join(candidate, "Contents");
  const runtime = join(contents, "Resources/runtime");
  const { commit } = JSON.parse(
    await readFile(
      join(runtime, "server/apps/server/dist/included-plugins/index.json"),
      "utf8",
    ),
  );
  if (!/^[0-9a-f]{40}$/.test(commit) || commit.slice(0, 12) !== build)
    throw Error("Candidate catalog mismatch");
  const temp = await mkdtemp(join(dirname(dirname(backup)), ".update-probe-"));
  let stopped = true;
  try {
    await mkdir(join(temp, "db"), { mode: 0o700 });
    await cp(join(backup, "db/first"), join(temp, "db/first"), {
      recursive: true,
      verbatimSymlinks: true,
      mode: constants.COPYFILE_FICLONE,
    });
    const child = spawn(
      join(contents, "MacOS/work-system-node"),
      [
        join(runtime, "integrated-server.mjs"),
        temp,
        "--native-parent",
        "--integrated-update-probe",
      ],
      { stdio: ["pipe", "pipe", "inherit"] },
    );
    let output = "";
    stopped = false;
    child.stdin.on("error", () => {});
    child.stdin.write(randomBytes(32));
    child.stdout.on("data", (chunk) => {
      output += chunk;
      if (output.length > 512) child.kill("SIGTERM");
    });
    let killTimer;
    const timer = setTimeout(() => {
      child.stdin.end();
      child.kill("SIGTERM");
      killTimer = setTimeout(() => child.kill("SIGKILL"), 10000);
    }, 90000);
    try {
      const code = await new Promise((resolve, reject) => {
        child.once("error", reject);
        child.once("close", resolve);
      });
      if (code !== 0 || output !== "WORK_SYSTEM_PREFLIGHT_OK=" + commit + "\n")
        throw Error("Candidate did not confirm startup");
    } finally {
      clearTimeout(timer);
      clearTimeout(killTimer);
      // A failed probe may leave a live cluster. Keep its private copy for recovery.
      const pidFile = join(temp, "db/first/postgres/postmaster.pid");
      stopped = await readFile(pidFile).then(
        () => false,
        (e) => e.code === "ENOENT",
      );
    }
    if (!stopped) throw Error("Candidate database did not confirm shutdown");
  } finally {
    if (stopped) await rm(temp, { recursive: true, force: true });
  }
}
try {
  await probe();
} catch (error) {
  process.exitCode = failureExitCode(error, 76);
}
