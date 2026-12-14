import { lstat, readdir, readFile } from "node:fs/promises";
import { join } from "node:path";

// WebKit's origin file contains the top and client origins. Each must be
// the same first-party http://127.0.0.1:<port>, never the registration page.
const loopback = Buffer.from(
  "04000000016874747009000000013132372e302e302e3101",
  "hex",
);
function gatewayPort(bytes) {
  const size = loopback.length + 2;
  if (
    bytes.length !== size * 2 ||
    !bytes.subarray(0, loopback.length).equals(loopback) ||
    !bytes.subarray(0, size).equals(bytes.subarray(size))
  )
    return 0;
  return bytes.readUInt16LE(loopback.length);
}

export async function gatewayDatabases(root, requireReadable = false) {
  const files = [];
  for (const entry of await readdir(root, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const dir = join(root, entry.name, entry.name);
    try {
      const originFile = join(dir, "origin");
      if (
        !(await lstat(dir)).isDirectory() ||
        !(await lstat(originFile)).isFile()
      )
        continue;
      const port = gatewayPort(await readFile(originFile));
      if (!port) continue;
      const local = join(dir, "LocalStorage");
      if (!(await lstat(local)).isDirectory()) continue;
      const path = join(local, "localstorage.sqlite3");
      const db = await lstat(path);
      if (!db.isFile()) continue;
      const wal = await lstat(path + "-wal").catch((error) => {
        if (error.code !== "ENOENT") throw error;
        return null;
      });
      if (wal && !wal.isFile()) continue;
      files.push({
        path,
        origin: `http://127.0.0.1:${port}`,
        time: Math.max(db.mtimeMs, wal?.mtimeMs ?? 0),
      });
    } catch (error) {
      // A store need not have local storage, and WebKit may remove an origin.
      if (requireReadable && !["ENOENT", "ENOTDIR"].includes(error.code))
        throw error;
    }
  }
  return files.sort((a, b) => b.time - a.time);
}

export function storedString(db, key) {
  const row = db.prepare("SELECT value FROM ItemTable WHERE key = ?").get(key);
  if (!row) return undefined;
  return typeof row.value === "string"
    ? row.value
    : Buffer.from(row.value).toString("utf16le");
}
