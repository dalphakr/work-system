import { spawn } from "node:child_process";
import { constants } from "node:fs";
import { open, readFile } from "node:fs/promises";
import { join } from "node:path";
import { LocalError } from "../http.ts";
import { blobFile, pinnedEntry, pinnedFiles } from "../pinned-files.ts";
import { missing, type PluginFileScope } from "./file-scope.ts";
import { contentEtag, type Target } from "./file-transaction.ts";
import { frontmatterAliases } from "./wiki-aliases.ts";

// 06 FS-03: a view of a pinned commit reads this device's Git objects at that
// commit. The working tree and its branch stay as they are, and the content of
// a commit never changes, so the Git object id is the file's version.
async function pinned(scope: PluginFileScope, target: Target) {
  const sha = target.grant.ref;
  if (!sha) throw missing();
  const { m } = await scope.projects.resolve(target.grant.projectId);
  const entry = await scope.projects.withGitAccount(
    m.projectId,
    async () => m.repository,
    () => pinnedEntry(m, target.root, target.grant.filePath, sha),
  );
  return { m, sha, entry, cacheDir: join(scope.projects.dir, "pinned-blobs") };
}

export async function pinnedFolder(scope: PluginFileScope, target: Target) {
  const { m, sha, entry } = await pinned(scope, target);
  if (!entry.folder) return null;
  return pinnedFiles(m, target.root, target.grant.filePath, sha);
}

// Project files of the pinned commit, relative to the project root.
export async function pinnedProjectFiles(
  scope: PluginFileScope,
  target: Target,
) {
  const sha = target.grant.ref;
  if (!sha) throw missing();
  const { m } = await scope.projects.resolve(target.grant.projectId);
  const entries = await scope.projects.withGitAccount(
    m.projectId,
    async () => m.repository,
    () => pinnedFiles(m, target.root, "", sha),
  );
  return {
    entries: new Map(entries.map((file) => [file.path, file.object])),
    readAliases: async (object: string) => {
      scope.signal.throwIfAborted();
      const child = spawn("git", ["cat-file", "blob", object], {
        cwd: m.root,
        stdio: ["ignore", "pipe", "ignore"],
        signal: scope.signal,
      });
      const closed = new Promise<number | null>((resolve, reject) => {
        child.once("error", reject);
        child.once("close", resolve);
      });
      // Join the process even when a short header ends before Git's stdout.
      try {
        const [aliases] = await Promise.all([
          frontmatterAliases(child.stdout).finally(() => {
            if (!child.stdout.readableEnded) child.kill();
          }),
          closed.then((code) => {
            scope.signal.throwIfAborted();
            if (code && child.stdout.readableEnded) throw missing();
          }),
        ]);
        return aliases;
      } finally {
        child.kill();
        await closed;
      }
    },
  };
}

export async function readPinned(
  scope: PluginFileScope,
  target: Target,
  limit?: number,
) {
  const { m, entry, cacheDir } = await pinned(scope, target);
  if (!entry.regular) throw missing();
  if (limit !== undefined && entry.size > limit)
    throw new LocalError(
      "too_large",
      "Document exceeds the preview limit.",
      413,
    );
  const bytes = await readFile(await blobFile(m.root, cacheDir, entry.object));
  return { bytes, etag: contentEtag(target, entry.object) };
}

export async function openPinned(scope: PluginFileScope, target: Target) {
  const { m, entry, cacheDir } = await pinned(scope, target);
  if (!entry.regular) throw missing();
  const file = await open(
    await blobFile(m.root, cacheDir, entry.object),
    constants.O_RDONLY | constants.O_NOFOLLOW,
  );
  return { file, size: entry.size, stamp: entry.object };
}
