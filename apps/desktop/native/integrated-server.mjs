// The native app keeps stdin open for the lifetime of the embedded server.
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { link, mkdir, readFile, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { readBootProof } from "./boot-proof.mjs";
import { backupStoppedGeneration } from "./integrated-backup.mjs";
import { integratedControl } from "./integrated-control.mjs";
import { claimOverlayGeneration } from "./overlay-generation.mjs";
import { failureExitCode } from "./updates/failures.mjs";

const [profile, parent] = process.argv.slice(2);
const proof = parent === "--native-parent" ? readBootProof() : null;
const probe = process.argv[4] === "--integrated-update-probe";
if (probe && !proof) throw Error("Missing native preflight parent");
const data = join(profile, "db", "first");
const config = join(profile, "config.json");
await mkdir(data, { recursive: true, mode: 0o700 });
let port = 0;
try {
  ({ port } = JSON.parse(await readFile(config, "utf8")));
  if (!Number.isInteger(port) || port < 1 || port > 65535)
    throw Error("Invalid embedded server port.");
} catch (error) {
  if (error.code !== "ENOENT") throw error;
}
const entry = fileURLToPath(
  new URL("./server/apps/server/src/start.mjs", import.meta.url),
);
// Select every server setting explicitly. A DATABASE_URL or WORK_SYSTEM_DATA_DIR
// from the developer's shell must never redirect first launch to another DB.
const env = {
  PATH: "/usr/bin:/bin:/usr/sbin:/sbin",
  HOME: process.env.HOME,
  LANG: process.env.LANG ?? "en_US.UTF-8",
  // Listen on every interface so teammates on the local network can connect (02 A-61).
  // The server closes non-loopback sockets while Allow local network access is off and
  // still prints a loopback WORK_SYSTEM_URL.
  HOST: "0.0.0.0",
  WORK_SYSTEM_INTEGRATED: "1",
  ...(proof && { WORK_SYSTEM_HOST_PROOF_FD: "3" }),
  PORT: String(port),
  WORK_SYSTEM_DATA_DIR: data,
  WORK_SYSTEM_RELEASE_FILE: fileURLToPath(
    new URL("./server/apps/server/dist/release.json", import.meta.url),
  ),
};
const generation = proof
  ? await claimOverlayGeneration(
      profile,
      fileURLToPath(
        new URL(
          "./server/node_modules/@embedded-postgres/darwin-arm64/native/bin/pg_ctl",
          import.meta.url,
        ),
      ),
    )
  : undefined;
if (generation) {
  env.WORK_SYSTEM_OVERLAY_LIFETIME_FD = "4";
  env.WORK_SYSTEM_INTEGRATED_CONTROL_FD = "5";
}
const child = spawn(
  process.execPath,
  [entry, ...(probe ? ["--integrated-update-probe"] : [])],
  {
    cwd: profile,
    env,
    stdio: [
      "ignore",
      "pipe",
      "pipe",
      proof ? "pipe" : "ignore",
      generation ? "pipe" : "ignore",
      generation ? "pipe" : "ignore",
    ],
  },
);
if (proof) {
  child.stdio[3].on("error", () => child.kill("SIGTERM"));
  child.stdio[3].end(proof);
}
let probeSha;
let stopping = false;
let ready = false;
let shutdownError;
const control =
  generation && !probe
    ? integratedControl(
        child.stdio[5],
        {
          profile,
          pid: child.pid,
          generation: generation.generation,
          releaseFile: env.WORK_SYSTEM_RELEASE_FILE,
        },
        (error) => {
          shutdownError = error;
          stop();
        },
      )
    : undefined;
function stop() {
  if (stopping) return;
  stopping = true;
  if (control) {
    void control
      .drain()
      .catch((error) => {
        shutdownError = error;
      })
      .finally(() => child.stdio[4].end());
  } else if (probe || ready) child.kill("SIGTERM");
}
let targetBuild;
let backup = false,
  input = "";
process.stdin.on("data", (chunk) => {
  input += chunk.toString("latin1");
  const match = /^backup(?: ([0-9a-f]{12}))?\n$/.exec(input);
  if (proof && !stopping && match) {
    targetBuild = match[1];
    backup = true;
    stop();
  } else if (
    !"backup".startsWith(input) &&
    !/^backup(?: [0-9a-f]{0,12})?$/.test(input)
  ) {
    shutdownError = Error("Invalid native maintenance request");
    stop();
  }
});
process.stdin.resume();
process.stdin.once("end", stop);
process.once("SIGTERM", stop);
process.once("SIGINT", stop);
const closed = new Promise((resolve, reject) => {
  child.once("error", reject);
  child.once("close", (code) => resolve(code));
});
const errors = createInterface({ input: child.stderr });
errors.on("line", (line) => {
  if (!line.startsWith("WORK_SYSTEM_SETUP_CODE="))
    process.stderr.write(line + "\n");
});
try {
  if (generation) {
    child.stdio[4].on("error", stop);
    await generation.attach(child);
  }
  for await (const line of createInterface({ input: child.stdout })) {
    if (probe) {
      if (/^WORK_SYSTEM_PREFLIGHT_OK=[a-f0-9]{40}$/.test(line) && !probeSha)
        probeSha = line.slice("WORK_SYSTEM_PREFLIGHT_OK=".length);
      else if (line.startsWith("WORK_SYSTEM_"))
        throw Error("Unexpected preflight output");
      continue;
    }
    if (!line.startsWith("WORK_SYSTEM_URL=")) continue;
    ready = true;
    if (stopping) {
      if (!generation) child.kill("SIGTERM");
      continue;
    }
    const remote = new URL(line.slice("WORK_SYSTEM_URL=".length));
    if (
      remote.hostname !== "127.0.0.1" ||
      remote.protocol !== "http:" ||
      (port && Number(remote.port) !== port)
    )
      throw Error("Unexpected embedded origin.");
    const health = await fetch(new URL("/healthz", remote), {
      signal: AbortSignal.timeout(5000),
    });
    if (!health.ok || (await health.json()).ok !== true)
      throw Error("Embedded server is not ready.");
    if (!port) {
      const tmp = config + "." + randomUUID();
      try {
        await writeFile(tmp, JSON.stringify({ port: Number(remote.port) }), {
          flag: "wx",
          mode: 0o600,
        });
        await link(tmp, config);
      } finally {
        await unlink(tmp).catch((e) => {
          if (e.code !== "ENOENT") throw e;
        });
      }
    }
    if (!stopping) {
      control?.serving();
      process.stdout.write(remote.origin + "\n");
    }
  }
  const code = await closed;
  if (shutdownError) throw shutdownError;
  if (code !== 0 || (probe ? !probeSha : !ready || !stopping))
    throw Error("Embedded server exited unexpectedly.");
} finally {
  process.stdin.pause();
  if (child.exitCode === null && child.signalCode === null)
    child.kill("SIGTERM");
  try {
    await closed;
  } finally {
    await generation?.close();
  }
}

if (probe) process.stdout.write("WORK_SYSTEM_PREFLIGHT_OK=" + probeSha + "\n");
if (backup) {
  try {
    const path = await backupStoppedGeneration(
      profile,
      control?.postmaster(),
      targetBuild,
    );
    process.stdout.write("WORK_SYSTEM_BACKUP=" + path + "\n");
  } catch (error) {
    process.exitCode = failureExitCode(error, 75);
  }
}
