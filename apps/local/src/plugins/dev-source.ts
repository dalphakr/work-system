import { createHash } from "node:crypto";
import { lstat, readdir, realpath } from "node:fs/promises";
import { z } from "zod";
import { LocalError } from "../http.ts";
import { type Projects, safePath, verifyRemote } from "../projects.ts";
import {
  fileStamp,
  forbidden,
  openRegular,
  type ServerCommand,
} from "./file-scope.ts";

const limit = 100 * 1024 * 1024;
const invalid = () =>
  new LocalError(
    "invalid_plugin",
    "Choose a package containing only ordinary files and folders.",
  );
const changed = () =>
  new LocalError("conflict", "The plugin folder changed. Try again.", 409);
const user = z.object({
  workspace: z.object({ id: z.string() }),
  member: z.object({ id: z.string(), name: z.string(), email: z.string() }),
});
const project = z.object({
  id: z.string(),
  repository: z.string(),
  role: z.enum(["owner", "admin", "member"]),
  access: z.literal("granted"),
  archived: z.boolean(),
});

export async function devAccess(
  post: ServerCommand,
  member: string,
  workspace: string | undefined,
  projectId: string,
  write = false,
) {
  const me = user.parse(await post("me.get", {}));
  if (me.member.id !== member || (workspace && workspace !== me.workspace.id))
    throw forbidden();
  const result = project.safeParse(await post("projects.get", { projectId }));
  if (
    !result.success ||
    result.data.id !== projectId ||
    (write && result.data.archived)
  )
    throw forbidden();
  return { me, project: result.data };
}

export async function devFolder(
  projects: Projects,
  projectId: string,
  path: string,
  repository: string,
) {
  const { root, m } = await projects.resolve(projectId);
  if (m.repository.toLowerCase() !== repository.toLowerCase())
    throw forbidden();
  await verifyRemote(m);
  const folder = path ? safePath(root, path) : root;
  if (
    (await realpath(folder).catch(() => null)) !== folder ||
    !(await lstat(folder)).isDirectory()
  )
    throw invalid();
  return folder;
}

// Snapshot only the selected directory. Hash path lengths and byte lengths so that
// different package layouts cannot become the same release by concatenation.
export async function readDevSource(root: string, signal: AbortSignal) {
  const digest = createHash("sha256");
  const files: { path: string; bytes: Uint8Array }[] = [];
  const stamps = new Map<string, string>();
  let remaining = limit;
  async function visit(folder: string, prefix: string) {
    signal.throwIfAborted();
    if ((await realpath(folder)) !== folder) throw invalid();
    const before = await lstat(folder, { bigint: true });
    if (!before.isDirectory()) throw invalid();
    stamps.set(folder, fileStamp(before));
    for (const name of (await readdir(folder)).sort()) {
      signal.throwIfAborted();
      if (name.toLowerCase() === ".git") continue;
      const path = prefix ? `${prefix}/${name}` : name,
        full = safePath(root, path);
      const info = await lstat(full, { bigint: true });
      if (info.isDirectory()) {
        await visit(full, path);
        continue;
      }
      if (!info.isFile()) throw invalid();
      const { file, size, stamp } = await openRegular(full);
      try {
        if (size > remaining)
          throw new LocalError(
            "invalid_plugin",
            "Plugin package exceeds 100 MB.",
          );
        const bytes = Buffer.alloc(size);
        let offset = 0;
        while (offset < size) {
          signal.throwIfAborted();
          const { bytesRead } = await file.read(
            bytes,
            offset,
            size - offset,
            offset,
          );
          if (!bytesRead) throw changed();
          offset += bytesRead;
        }
        if (fileStamp(await file.stat({ bigint: true })) !== stamp)
          throw changed();
        stamps.set(full, stamp);
        remaining -= size;
        digest.update(JSON.stringify([path, size])).update(bytes);
        files.push({ path, bytes });
      } finally {
        await file.close();
      }
    }
  }
  await visit(root, "");
  for (const [path, stamp] of stamps) {
    signal.throwIfAborted();
    if (
      (await realpath(path).catch(() => null)) !== path ||
      fileStamp(await lstat(path, { bigint: true })) !== stamp
    )
      throw changed();
  }
  return { files, digest: digest.digest("hex") };
}
