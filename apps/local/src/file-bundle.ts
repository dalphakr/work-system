import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { zipSync } from "fflate";
import { workingTree } from "./file-tree.ts";
import { LocalError } from "./http.ts";
import { safePath, verifyParent } from "./projects.ts";

const limit = 50 * 1024 * 1024;
const tooLarge = () =>
  new LocalError("too_large", "Bundle exceeds 50 MB.", 413);

// Archive only regular project files listed by Git, using bundle-relative names.
export async function readFileBundle(root: string, folder: string) {
  const tree = await workingTree(root, null);
  const deleted = new Set(
    tree.changes.filter((c) => c.status === "deleted").map((c) => c.path),
  );
  const entries: Record<string, Uint8Array> = Object.create(null);
  let size = 22;
  for (const path of tree.paths) {
    if (
      !path.startsWith(folder + "/") ||
      path.endsWith("/") ||
      deleted.has(path)
    )
      continue;
    const name = path.slice(folder.length + 1);
    const absolute = safePath(root, path);
    await verifyParent(root, absolute);
    const handle = await open(
      absolute,
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
    );
    try {
      const stat = await handle.stat();
      if (!stat.isFile())
        throw new LocalError(
          "unsupported_file",
          "Expected a regular project file.",
        );
      size += stat.size + 76 + 2 * Buffer.byteLength(name);
      if (size > limit) throw tooLarge();
      const bytes = Buffer.alloc(stat.size);
      let offset = 0;
      while (offset < bytes.length) {
        const { bytesRead } = await handle.read(
          bytes,
          offset,
          bytes.length - offset,
          offset,
        );
        if (!bytesRead)
          throw new LocalError(
            "file_changed",
            "The file changed during download.",
            409,
          );
        offset += bytesRead;
      }
      if ((await handle.stat()).ctimeMs !== stat.ctimeMs)
        throw new LocalError(
          "file_changed",
          "The file changed during download.",
          409,
        );
      entries[name] = bytes;
    } finally {
      await handle.close();
    }
  }
  if (!Object.keys(entries).length)
    throw new LocalError("not_found", "Bundle not found.", 404);
  const archive = zipSync(entries, { level: 0 });
  if (archive.length > limit) throw tooLarge();
  return { blob: Buffer.from(archive).toString("base64") };
}
