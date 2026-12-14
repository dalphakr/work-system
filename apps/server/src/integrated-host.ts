import { timingSafeEqual } from "node:crypto";
import { fstatSync } from "node:fs";
import { Socket } from "node:net";

const header = "x-work-system-host-proof";

// A boot capability supplied by the integrated launcher through a dedicated
// pipe. Drop the descriptor before spawning any server-owned child process.
export async function inheritedHostProof() {
  const descriptor = process.env.WORK_SYSTEM_HOST_PROOF_FD;
  delete process.env.WORK_SYSTEM_HOST_PROOF_FD;
  if (process.env.WORK_SYSTEM_INTEGRATED !== "1" || descriptor !== "3") return;
  const stat = fstatSync(3);
  if (!stat.isFIFO() && !stat.isSocket())
    throw new Error("Expected the launcher proof pipe.");
  const socket = new Socket({ fd: 3, readable: true, writable: false });
  const timer = setTimeout(
    () => socket.destroy(new Error("Host proof pipe timed out.")),
    5000,
  );
  const chunks: Buffer[] = [];
  let length = 0;
  try {
    for await (const chunk of socket) {
      if (!Buffer.isBuffer(chunk)) throw new Error("Invalid host proof.");
      length += chunk.length;
      if (length > 43) throw new Error("Invalid host proof.");
      chunks.push(chunk);
    }
    const value = Buffer.concat(chunks).toString("latin1");
    if (
      !/^[A-Za-z0-9_-]{43}$/.test(value) ||
      Buffer.from(value, "base64url").toString("base64url") !== value
    )
      throw new Error("Invalid host proof.");
    return Buffer.from(value);
  } finally {
    clearTimeout(timer);
    socket.destroy();
  }
}

export function consumeHostProof(headers: Headers, expected?: Buffer) {
  const value = headers.get(header);
  headers.delete(header);
  if (!expected || value?.length !== 43) return false;
  const supplied = Buffer.from(value);
  return (
    supplied.length === expected.length && timingSafeEqual(supplied, expected)
  );
}
