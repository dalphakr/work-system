import { lstat, realpath } from "node:fs/promises";
import {
  folderAssetPath,
  listedFileExtension,
  type pluginCommands,
} from "@work-system/protocol/plugins";
import type { z } from "zod";
import { ignoredProjectPaths } from "../lifetime.ts";
import { verifyParents } from "../native-files.ts";
import { safePath } from "../projects.ts";
import { customFileTree } from "./custom-file-tree.ts";
import { missing } from "./file-scope.ts";

export type FolderAsset = NonNullable<
  z.output<typeof pluginCommands.verifyView.output>["folderAsset"]
>;

export async function checkFolderDocument(root: string, folder: FolderAsset) {
  if (!folderAssetPath(folder.path, folder.extensions)) throw missing();
  const required = folder.required.map((item) => `${folder.path}/${item}`);
  verifyParents(root, required);
  if ((await ignoredProjectPaths(root, required)).size) throw missing();
  const entries = await customFileTree(
    root,
    listedFileExtension(folder.path),
    "folder",
    [folder.required],
    folder.path,
  );
  if (!entries.some(({ path }) => path === folder.path)) throw missing();
}

// Even tracked files can subsequently become ignored. Never offer those,
// hard links, nested checkouts or files inside another compound document.
export async function visibleAssets(
  root: string,
  folder: FolderAsset,
  paths: string[],
) {
  const candidates = paths.filter((path) =>
    folderAssetPath(path, folder.extensions),
  );
  const visible = new Set<string>();
  if (!candidates.length) return visible;
  const ignored = await ignoredProjectPaths(root, candidates);
  for (const path of candidates) {
    if (ignored.has(path)) continue;
    try {
      verifyParents(root, [path]);
      const full = safePath(root, path);
      const info = await lstat(full);
      if (info.isFile() && info.nlink === 1 && (await realpath(full)) === full)
        visible.add(path);
    } catch {
      // Inaccessible or concurrently removed items are not picker candidates.
    }
  }
  return visible;
}

export async function checkFolderAsset(
  root: string,
  folder: FolderAsset,
  path: string,
) {
  if (!folderAssetPath(path, folder.extensions)) throw missing();
  const files = await customFileTree(
    root,
    listedFileExtension(path),
    "file",
    [],
    path,
  );
  if (
    !files.some((entry) => entry.path === path) ||
    !(await visibleAssets(root, folder, [path])).has(path)
  )
    throw missing();
}
