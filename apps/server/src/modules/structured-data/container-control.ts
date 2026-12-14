// File descriptors refer to the launcher's held directory lock and private socket.
import {
  fstatSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  statSync,
} from "node:fs";
import { Socket } from "node:net";
import { generationWriteOverlay } from "@work-system/db/write-overlay";
import { z } from "zod";
import { prematureReadControl } from "./managed-launch.ts";

export function inheritedContainerControl(dataDir: string, code: string) {
  const lease = process.env.WORK_SYSTEM_CONTAINER_LEASE;
  delete process.env.WORK_SYSTEM_CONTAINER_LEASE;
  if (lease === undefined) return;
  const match = /^(\d+):(\d+):([0-9a-f]{32})$/.exec(lease);
  if (
    !match ||
    process.platform !== "linux" ||
    !process.getuid?.() ||
    process.env.DATABASE_URL ||
    dataDir !== "/data" ||
    code !== "/app/apps/server/src/start.ts" ||
    realpathSync(code) !== code
  )
    throw Error("Invalid container launch.");
  const lock = Number(match[1]),
    fd = Number(match[2]);
  const generation = match[3];
  const dir = statSync(dataDir, { bigint: true });
  const held = fstatSync(lock, { bigint: true });
  const parent = "/proc/" + process.ppid;
  const args = readFileSync(parent + "/cmdline", "utf8").split("\0");
  const info = readFileSync("/proc/self/fdinfo/" + lock, "utf8");
  if (
    !generation ||
    lock < 3 ||
    fd < 3 ||
    lock === fd ||
    realpathSync(parent + "/exe") !== realpathSync("/usr/bin/python3") ||
    args.length !== 4 ||
    args[0] !== "/usr/bin/python3" ||
    args[1] !== "-I" ||
    args[2] !== "/app/ops/standalone-serve.py" ||
    args[3] !== "" ||
    !held.isDirectory() ||
    dir.dev !== held.dev ||
    dir.ino !== held.ino ||
    !new RegExp(
      "^lock:\\s+\\d+: FLOCK\\s+ADVISORY\\s+WRITE " + process.ppid + " ",
      "m",
    ).test(info) ||
    !fstatSync(fd).isSocket()
  )
    throw Error("Unverified container launcher.");
  const root = "/app/apps/server/dist";
  const { commit } = z
    .object({ commit: z.string().regex(/^[0-9a-f]{40}$/) })
    .parse(
      JSON.parse(readFileSync(root + "/included-plugins/index.json", "utf8")),
    );
  const { build } = z
    .object({ build: z.string() })
    .parse(JSON.parse(readFileSync(root + "/release.json", "utf8")));
  if (build !== commit.slice(0, 12))
    throw Error("Unexpected container release.");
  const socket = new Socket({ fd, readable: true, writable: true });
  if (socket.remoteFamily) throw Error("Expected a local control socket.");
  socket.once("error", () => socket.destroy());
  socket.once("data", prematureReadControl);
  const directory = mkdtempSync("/tmp/work-system-sql-");
  const overlay = generationWriteOverlay(directory);
  return { socket, release: commit, generation, overlay, directory };
}
