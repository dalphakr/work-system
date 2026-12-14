import { lstat } from "node:fs/promises";
import type { Change } from "./file-operations.ts";
import {
  changes,
  emptyDirectories,
  isSqliteSidecar,
} from "./file-operations.ts";
import { git } from "./lifetime.ts";
import { relativePath, safePath } from "./projects.ts";

type Rename = { path: string; originalPath: string };

async function committedRenames(root: string, base: string | null) {
  const renames = new Map<string, string>();
  if (!base) return renames;
  const head = await git(root, "rev-parse", "--verify", "HEAD").catch(
    () => null,
  );
  if (!head || head.trim() === base) return renames;
  const parts = (
    await git(
      root,
      "diff",
      "--relative",
      "--no-ext-diff",
      "--find-renames",
      "--diff-filter=R",
      "--name-status",
      "-z",
      base,
      head.trim(),
      "--",
      ".",
    )
  ).split("\0");
  for (let i = 0; i + 2 < parts.length; i += 3) {
    const status = parts[i],
      original = relativePath.safeParse(parts[i + 1]),
      next = relativePath.safeParse(parts[i + 2]);
    if (status && /^R\d+$/.test(status) && original.success && next.success)
      renames.set(next.data, original.data);
  }
  return renames;
}

export async function workingTree(root: string, base: string | null) {
  const paths = new Set(
    (
      await git(
        root,
        "ls-files",
        "-z",
        "--cached",
        "--others",
        "--exclude-standard",
        "--",
        ".",
      )
    )
      .split("\0")
      .filter(Boolean),
  );
  for (const path of paths)
    if (await isSqliteSidecar(root, path)) paths.delete(path);
  const updated = await changes(root);
  const moves = updated.filter(
    (c): c is Change & Rename =>
      c.status === "renamed" && typeof c.originalPath === "string",
  );
  const committed = await committedRenames(root, base);
  const origins = new Map(committed);
  for (const { originalPath } of moves) {
    origins.delete(originalPath);
    // A separate untracked file can legitimately reoccupy the old name.
    if (
      paths.has(originalPath) &&
      !(await lstat(safePath(root, originalPath)).catch((e) => {
        if (e.code !== "ENOENT" && e.code !== "ENOTDIR") throw e;
        return null;
      }))
    )
      paths.delete(originalPath);
  }
  for (const { path, originalPath } of moves)
    origins.set(path, committed.get(originalPath) ?? originalPath);
  const commentRenames: Rename[] = [];
  for (const [path, originalPath] of origins) {
    if (path !== originalPath && paths.has(path))
      commentRenames.push({ path, originalPath });
  }
  for (const path of await emptyDirectories(root)) paths.add(path);
  return { paths: [...paths].sort(), changes: updated, commentRenames };
}
