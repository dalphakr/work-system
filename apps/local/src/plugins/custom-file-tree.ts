import { lstat, realpath } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { listedFileExtension } from "@work-system/protocol/plugins";
import { relativeFilePath } from "@work-system/protocol/projects";
import type { changes } from "../file-operations.ts";
import { checkSession, git } from "../lifetime.ts";
import { absent } from "./file-transaction.ts";

type Kind = "file" | "folder";
type Entry = { path: string; modifiedAt: number; children: string[] };

// Git supplies tracked and nonignored paths within the mapped project root. A
// tracked path may already be deleted, replaced by a symlink or a directory.
export async function customFileTree(
  root: string,
  extension: string | ReadonlySet<string>,
  kind: Kind,
  required: readonly (readonly string[])[],
  within = ".",
) {
  const names = (
    await git(
      root,
      "--literal-pathspecs",
      "ls-files",
      "-z",
      "--cached",
      "--others",
      "--exclude-standard",
      "--",
      within,
    )
  ).split("\0");
  const allowed = new Map<string, number>();
  const matches = (name: string) =>
    typeof extension === "string"
      ? name.toLowerCase().endsWith("." + extension)
      : extension.has(listedFileExtension(name));
  async function include(path: string, directory: boolean) {
    if (allowed.has(path)) return true;
    const full = join(root, path);
    const info = await lstat(full).catch((e) => {
      if (absent(e)) return null;
      throw e;
    });
    if (!info || !(directory ? info.isDirectory() : info.isFile()))
      return false;
    if ((await realpath(full).catch(() => null)) !== full) return false;
    allowed.set(path, info.mtimeMs);
    return true;
  }
  const roots = new Map<string, Entry>();
  const groups = new Map<string, string[]>();
  for (const path of new Set(names)) {
    checkSession();
    if (!relativeFilePath.safeParse(path).success) continue;
    const parts = path.split("/");
    if (kind === "file") {
      if (matches(path) && (await include(path, false)))
        roots.set(path, {
          path,
          modifiedAt: allowed.get(path) ?? 0,
          children: [],
        });
      continue;
    }
    if (!parts.slice(0, -1).some(matches)) continue;
    if (!(await include(path, false))) continue;
    for (let dir = dirname(path); dir !== "."; dir = dirname(dir)) {
      if (!(await include(dir, true))) break;
      if (!matches(basename(dir))) continue;
      const files = groups.get(dir) ?? [];
      files.push(path);
      groups.set(dir, files);
    }
  }
  for (const [path, children] of groups) {
    if (
      !required.some(
        (paths) =>
          paths.length && paths.every((p) => allowed.has(path + "/" + p)),
      )
    )
      continue;
    let modifiedAt = allowed.get(path) ?? 0;
    for (const child of children) {
      for (let name = child; name !== path; name = dirname(name))
        modifiedAt = Math.max(modifiedAt, allowed.get(name) ?? 0);
    }
    roots.set(path, { path, modifiedAt, children });
  }
  // Nested matching folders belong to the outermost valid custom file.
  return [...roots.values()].filter((entry) => {
    if (kind === "file") return true;
    for (let dir = dirname(entry.path); dir !== "."; dir = dirname(dir))
      if (roots.has(dir)) return false;
    return true;
  });
}

export function changeKinds(
  entries: readonly Entry[],
  kind: Kind,
  changeset: Awaited<ReturnType<typeof changes>>,
) {
  const result = new Map<string, "added" | "modified" | "renamed">();
  const paths = new Set(entries.map((e) => e.path));
  for (const change of changeset) {
    let path = change.path;
    if (kind === "folder") {
      while (path !== "." && !paths.has(path)) path = dirname(path);
    }
    if (!paths.has(path)) continue;
    const status = change.status === "deleted" ? "modified" : change.status;
    const previous = result.get(path);
    result.set(path, previous && previous !== status ? "modified" : status);
  }
  return result;
}
