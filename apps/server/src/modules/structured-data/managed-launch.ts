// Bootstrap capability for the dedicated macOS service, before spawning children.
import { execFileSync } from "node:child_process";
import {
  closeSync,
  fstatSync,
  lstatSync,
  readFileSync,
  readSync,
  realpathSync,
} from "node:fs";
import { Socket } from "node:net";
import { dirname, join } from "node:path";
import { installedRelease } from "../../installed-release.ts";

const managed = "/Library/Application Support/Work System Managed";
function descriptor(value: string | undefined) {
  if (!value || !/^[1-9][0-9]*$/.test(value)) return;
  const fd = Number(value);
  return Number.isSafeInteger(fd) && fd >= 3 ? fd : undefined;
}
function owned(
  path: string,
  uids: number[],
  kind: "dir" | "file",
  mode?: number,
) {
  const stat = lstatSync(path);
  if (
    realpathSync(path) !== path ||
    !uids.includes(stat.uid) ||
    (kind === "dir" ? !stat.isDirectory() : !stat.isFile()) ||
    (mode === undefined ? !!(stat.mode & 0o022) : (stat.mode & 0o7777) !== mode)
  )
    return false;
  // fs.stat does not expose Darwin extended ACLs. ls -de prints each entry
  // on a separate line, including an inherited entry.
  return !execFileSync("/bin/ls", ["-lde", path], {
    encoding: "utf8",
    env: { LC_ALL: "C" },
    timeout: 2000,
  })
    .trimEnd()
    .includes("\n");
}

/** Return only an inherited control socket attested by the root launcher.
 * Ordinary checkouts, external PostgreSQL and the original installation do not opt in. */
export function inheritedReadControl(dataDir: string, codePath: string) {
  const proof = descriptor(process.env.WORK_SYSTEM_SERVE_PROOF_FD);
  const control = descriptor(process.env.WORK_SYSTEM_SERVE_CONTROL_FD);
  delete process.env.WORK_SYSTEM_SERVE_PROOF_FD;
  delete process.env.WORK_SYSTEM_SERVE_CONTROL_FD;
  const root = join(managed, "Server");
  if (proof === undefined || control === undefined || proof === control) return;
  let socket: Socket | undefined;
  let claimedProof = false,
    claimedControl = false;
  try {
    // Never close application-owned descriptors on the strength of an env number.
    const stat = fstatSync(proof);
    if (
      !stat.isFile() ||
      stat.uid !== 0 ||
      stat.nlink !== 0 ||
      (stat.mode & 0o7777) !== 0o400
    )
      return;
    claimedProof = true;
    if (!fstatSync(control).isSocket()) return;
    claimedControl = true;
    if (
      process.platform !== "darwin" ||
      dirname(dataDir) !== join(root, "db") ||
      process.env.DATABASE_URL
    )
      return;
    const uid = process.geteuid?.();
    if (!uid || uid !== process.getuid?.()) return;
    const expected = Buffer.from(
      `work-system-managed-serve-v1 ${process.ppid} ${uid}\n`,
    );
    if (stat.size !== expected.length || expected.length > 128) return;
    const receipt = Buffer.alloc(expected.length);
    if (
      readSync(proof, receipt, 0, receipt.length, 0) !== receipt.length ||
      !receipt.equals(expected)
    )
      return;
    closeSync(proof);
    claimedProof = false;
    const enrollment = join(managed, "enrollment.json");
    if (
      !owned(managed, [0], "dir", 0o755) ||
      lstatSync(managed).gid !== 0 ||
      !owned(enrollment, [0], "file", 0o444) ||
      lstatSync(enrollment).size > 4096
    )
      return;
    const registration = JSON.parse(readFileSync(enrollment, "utf8"));
    if (registration.version !== 1 || registration.uid !== uid) return;
    const sha = installedRelease(dataDir, codePath);
    if (
      !sha ||
      codePath !==
        join(root, "releases", sha, "apps", "server", "src", "start.ts")
    )
      return;
    for (const dir of [root, dirname(dataDir), dataDir])
      if (!owned(dir, [uid], "dir", 0o700)) return;
    for (let path = codePath; path !== root; path = dirname(path)) {
      if (!owned(path, [uid, 0], path === codePath ? "file" : "dir")) return;
    }
    socket = new Socket({ fd: control, readable: true, writable: true });
    if (socket.remoteFamily) {
      socket.destroy();
      return;
    }
    socket.once("error", () => socket?.destroy());
    // A grant before our ready frame is invalid, including during DB startup.
    socket.once("data", prematureReadControl);
    return socket;
  } catch {
    return;
  } finally {
    if (claimedProof) {
      try {
        closeSync(proof);
      } catch {}
    }
    if (claimedControl && !socket) {
      try {
        closeSync(control);
      } catch {}
    }
  }
}

export function prematureReadControl(this: Socket) {
  this.destroy();
}
