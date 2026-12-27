import {
  accessSync,
  constants,
  lstatSync,
  readdirSync,
  realpathSync,
} from "node:fs";
import { basename, dirname, extname, join } from "node:path";
import { isCompanionImage } from "@work-system/protocol/plugin-companions";
import { fileStamp } from "../file-access.ts";
import { assertPathNamesWithinLimit } from "../file-operations.ts";
import { git } from "../lifetime.ts";
import {
  checkPaths,
  directory,
  projectPath,
  verifyParents,
} from "../native-files.ts";
import { safePath } from "../projects.ts";
import { forbidden } from "./file-scope.ts";
import { conflict } from "./file-transaction.ts";

const fold = (name: string) => name.normalize("NFKC").toLowerCase();
const suffix = (name: string) => extname(name).slice(1).toLowerCase();
const stem = (name: string) => basename(name, extname(name));

function related(name: string, base: string) {
  const extension = suffix(fold(name));
  return (
    fold(stem(name)) === fold(base) &&
    (isCompanionImage(extension) || extension === "xmp" || extension === "acr")
  );
}

function participant(root: string, path: string, sidecar: boolean) {
  const full = safePath(root, path);
  const stat = lstatSync(full, { bigint: true });
  if (
    !stat.isFile() ||
    stat.nlink !== 1n ||
    realpathSync(full) !== full ||
    (sidecar && (stat.mode & 0o7111n) !== 0n)
  )
    throw forbidden();
  accessSync(full, constants.R_OK);
  return { path, stamp: fileStamp(stat), mode: Number(stat.mode & 0o777n) };
}

// Never traverse a project to find a match. Even on a case-insensitive
// volume, use the actual directory entry and require exact stem spelling.
export function companionPaths(root: string, path: string, sources: string[]) {
  if (!projectPath.safeParse(path).success) throw forbidden();
  verifyParents(root, [path]);
  const folder = dirname(path),
    parent = dirname(safePath(root, path));
  const base = stem(path);
  const id = directory(parent);
  if (!base || base.endsWith(".") || !base.trim()) throw forbidden();
  type Item = ReturnType<typeof participant>;
  let primary: Item | undefined;
  let sidecar: Item | undefined;
  let guard: Item | undefined;
  for (const name of readdirSync(parent)) {
    if (!related(name, base)) continue;
    if (stem(name) !== base) throw conflict();
    const extension = suffix(name);
    const item = participant(root, join(folder, name), extension === "xmp");
    if (extension === "xmp") {
      if (sidecar) throw conflict();
      sidecar = item;
    } else if (extension === "acr") {
      if (guard) throw conflict();
      guard = item;
    } else {
      if (primary || !sources.includes(extension)) throw conflict();
      primary = item;
    }
  }
  if (primary?.path !== path && sidecar?.path !== path) throw conflict();
  const destination = sidecar?.path ?? join(folder, `${base}.xmp`);
  assertPathNamesWithinLimit(destination);
  if (!projectPath.safeParse(destination).success) throw forbidden();
  return { id, primary, sidecar, guard, destination };
}

// Disk enumeration detects hidden collisions. Git independently checks
// visibility and retains claims on deleted, unmerged or staged-away names.
export async function checkCompanionTree(
  root: string,
  set: ReturnType<typeof companionPaths>,
) {
  const { primary, sidecar, guard, destination } = set;
  const paths = new Set([destination]);
  if (primary) paths.add(primary.path);
  if (guard) paths.add(guard.path);
  await checkPaths(root, [...paths]);
  if (!sidecar) paths.delete(destination);
  const folder = dirname(destination);
  const matches = (path: string) =>
    dirname(path) === folder && related(basename(path), stem(destination));
  const entries = await git(
    root,
    "ls-files",
    "-z",
    "--stage",
    "--others",
    "--exclude-standard",
    "--",
    folder,
  );
  for (const entry of entries.split("\0")) {
    if (!entry) continue;
    const tracked = /^(\d+) [a-f0-9]+ (\d)\t/.exec(entry);
    const path = tracked ? entry.slice(tracked[0].length) : entry;
    if (!matches(path)) continue;
    if (
      !paths.delete(path) ||
      (tracked &&
        (tracked[2] !== "0" ||
          (path === destination && tracked[1] !== "100644") ||
          !["100644", "100755"].includes(tracked[1] ?? "")))
    )
      throw conflict();
  }
  if (paths.size) throw forbidden();
  const deletions = await git(
    root,
    "diff",
    "--cached",
    "--no-renames",
    "--relative",
    "--name-only",
    "--diff-filter=D",
    "-z",
    "--",
    folder,
  );
  if (deletions.split("\0").some(matches)) throw conflict();
}
