import { readSync } from "node:fs";

// Read exactly one native bootstrap frame, leaving stdin open for its normal protocol.
export function readBootProof() {
  const bytes = Buffer.alloc(32);
  let offset = 0;
  while (offset < bytes.length) {
    const count = readSync(0, bytes, offset, bytes.length - offset);
    if (!count) throw Error("Incomplete integrated server bootstrap");
    offset += count;
  }
  const proof = bytes.toString("base64url");
  bytes.fill(0);
  return proof;
}
