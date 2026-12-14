import { execFile } from "node:child_process";
import { constants } from "node:fs";
import {
  access,
  lstat,
  mkdir,
  open,
  readdir,
  realpath,
  rename,
  rmdir,
} from "node:fs/promises";
import { basename, dirname, join, relative } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { promisify } from "node:util";
import { z } from "zod";
import { LocalError } from "./http.ts";
import { checkSession, git, gitInput } from "./lifetime.ts";
import { relativePath, safePath } from "./projects.ts";
import { closeSqliteConnections } from "./sqlite-connections.ts";

const run = promisify(execFile);
export type Change = {
  path: string;
  status: "added" | "modified" | "deleted" | "renamed";
  originalPath?: string;
};
const movedOrDeleted = () =>
  new LocalError("not_found", "This item was moved or deleted.", 404);
const permissionDenied = () =>
  new LocalError(
    "permission_denied",
    "You don't have permission to change this file.",
    403,
  );
const writeFailed = () =>
  new LocalError("write_failed", "Couldn't write to disk.", 409);
const permissionErrnos = new Set(["EACCES", "EPERM", "EROFS"]);
const diskErrnos = new Set(["ENOSPC", "EDQUOT", "EIO", "EFBIG"]);
// The reasons a failed create, move, Trash or discard shows in the file tree
// (06 FL-16). Other errors, such as a closed session, pass through unchanged.
export function fileSystemFailure(error: unknown): unknown {
  if (error instanceof LocalError) {
    if (error.code !== "git_failed") return error;
    // Git reports the failed write in its own words.
    return /Permission denied|Operation not permitted|Read-only file system/i.test(
      error.message,
    )
      ? permissionDenied()
      : writeFailed();
  }
  const code =
    error instanceof Error && "code" in error ? String(error.code) : "";
  if (code === "ENOENT") return movedOrDeleted();
  if (permissionErrnos.has(code)) return permissionDenied();
  if (diskErrnos.has(code)) return writeFailed();
  return error;
}
export async function verifyWritableFile(path: string) {
  // Replacing a directory entry does not check the original file's write access.
  try {
    await access(path, constants.W_OK);
  } catch (error) {
    throw fileSystemFailure(error);
  }
}
async function parent(root: string, path: string) {
  const full = safePath(root, path);
  const folder = await realpath(dirname(full)).catch((error: unknown) => {
    throw fileSystemFailure(error);
  });
  if (folder !== dirname(full))
    throw new LocalError(
      "invalid_path",
      "Folder not found or path crosses a symbolic link.",
    );
  return full;
}
export async function withFileParents<T>(
  root: string,
  path: string,
  create: () => Promise<T>,
) {
  safePath(root, path);
  const made: { folder: string; ino: number; dev: number }[] = [];
  let folder = root;
  try {
    for (const segment of path.split("/").slice(0, -1)) {
      checkSession();
      folder = join(folder, segment);
      const created = await mkdir(folder).then(
        () => true,
        (e) => {
          if (e.code !== "EEXIST") throw e;
          return false;
        },
      );
      const info = await lstat(folder);
      if ((await realpath(folder)) !== folder || !info.isDirectory())
        throw new LocalError(
          "invalid_path",
          "The parent is not a project folder.",
        );
      if (created) made.push({ folder, ino: info.ino, dev: info.dev });
    }
    return await create();
  } catch (error) {
    for (const entry of made.reverse()) {
      const info = await lstat(entry.folder).catch(() => undefined);
      if (
        info?.ino === entry.ino &&
        info.dev === entry.dev &&
        (await realpath(entry.folder).catch(() => null)) === entry.folder
      )
        await rmdir(entry.folder).catch(() => {});
    }
    throw fileSystemFailure(error);
  }
}
async function descendantCount(file: string) {
  const info = await lstat(file);
  if (!info.isDirectory()) return 0;
  const stack = [file];
  let count = 0;
  for (let current = stack.pop(); current; current = stack.pop()) {
    checkSession();
    const entries = await readdir(current, { withFileTypes: true });
    count += entries.length;
    for (const e of entries)
      if (e.isDirectory()) stack.push(join(current, e.name));
  }
  return count;
}
const exists = (p: string) =>
  lstat(p).then(
    () => true,
    () => false,
  );
const sqliteHeader = Buffer.from("SQLite format 3\0");
const sqliteSidecarSuffix = /-(?:wal|shm|journal)$/;
// A SQLite database is recognized by its first 16 bytes, never by extension (CF-23).
async function isSqlite(file: string) {
  const handle = await open(file, "r").catch(() => null);
  if (!handle) return false;
  try {
    const { bytesRead, buffer } = await handle.read(Buffer.alloc(16), 0, 16, 0);
    return bytesRead === 16 && buffer.equals(sqliteHeader);
  } catch {
    return false;
  } finally {
    await handle.close();
  }
}
// SQLite's -wal, -shm and -journal files stay out of the change list and
// commits (CF-25). The database file next to them is the only change.
export async function isSqliteSidecar(root: string, path: string) {
  const match = sqliteSidecarSuffix.exec(path);
  const base = relativePath.safeParse(path.slice(0, match?.index));
  return Boolean(match) && base.success && isSqlite(join(root, base.data));
}
const databaseBusy = () =>
  new LocalError(
    "database_busy",
    "The database file is still being written. Try again.",
    409,
  );
// Merges a pending WAL into the database file so the file alone holds the
// data before Git reads it (CF-25). Returns whether there was a WAL to merge.
export async function checkpointSqlite(root: string, path: string) {
  const file = safePath(root, path);
  const wal = await lstat(`${file}-wal`).catch(() => null);
  if (!wal?.isFile() || !wal.size || !(await isSqlite(file))) return false;
  const db = new DatabaseSync(file, { timeout: 1000 });
  try {
    const result = db.prepare("PRAGMA wal_checkpoint(TRUNCATE)").get();
    if (result?.busy) throw databaseBusy();
  } finally {
    db.close();
  }
  return true;
}
// Before Git replaces or restores a database file, the WAL and any hot journal
// are merged and no other connection may still hold the file (CF-25). Closing
// the last connection removes -wal and -shm, so leftovers mean one is open.
export async function releaseSqlite(root: string, path: string) {
  await closeSqliteConnections(root);
  const file = safePath(root, path);
  if (!(await isSqlite(file))) return;
  try {
    const db = new DatabaseSync(file, { timeout: 1000 });
    try {
      db.prepare("SELECT count(*) FROM sqlite_master").get();
      if (db.prepare("PRAGMA wal_checkpoint(TRUNCATE)").get()?.busy)
        throw databaseBusy();
    } finally {
      db.close();
    }
  } catch (error) {
    // SQLITE_BUSY (5) and SQLITE_LOCKED (6): another connection is writing.
    if (
      error instanceof Error &&
      "errcode" in error &&
      (error.errcode === 5 || error.errcode === 6)
    )
      throw databaseBusy();
    throw error;
  }
  const journal = await lstat(`${file}-journal`).catch(() => null);
  if (
    (await exists(`${file}-wal`)) ||
    (await exists(`${file}-shm`)) ||
    journal?.size
  )
    throw databaseBusy();
}
// Every database in the working copy that still has a sidecar, including
// ignored ones, is released before a branch switch (CF-25, 06 FB-04).
export async function releaseWorkingCopySqlite(root: string) {
  await closeSqliteConnections(root);
  const listed = [
    ...(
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
    ).split("\0"),
    ...(
      await git(
        root,
        "ls-files",
        "-z",
        "--others",
        "--ignored",
        "--exclude-standard",
        "--directory",
        "--",
        ".",
      )
    ).split("\0"),
  ];
  const databases = new Set<string>();
  for (const path of listed) {
    const match = sqliteSidecarSuffix.exec(path);
    const base = relativePath.safeParse(path.slice(0, match?.index));
    if (match && base.success) databases.add(base.data);
  }
  for (const path of databases) await releaseSqlite(root, path);
}
export async function hasUnmergedConflicts(root: string) {
  const out = await git(root, "ls-files", "-u", "--", ".").catch(() => "");
  return out.trim().length > 0;
}
async function statusRows(root: string) {
  const raw = (
    await git(
      root,
      "--no-optional-locks",
      "status",
      "--porcelain=v1",
      "--find-renames",
      "-z",
      "--untracked-files=all",
      "--",
      ".",
    )
  ).split("\0");
  const prefix = (await git(root, "rev-parse", "--show-prefix")).trimEnd();
  const result: Change[] = [];
  for (let i = 0; i < raw.length; i++) {
    const row = raw[i];
    if (!row) continue;
    const xy = row.slice(0, 2),
      path = row.slice(3).slice(prefix.length);
    if (xy.includes("R") || xy.includes("C")) {
      const original = (raw[++i] ?? "").slice(prefix.length);
      result.push(
        xy.includes("R")
          ? { path, status: "renamed", originalPath: original }
          : { path, status: "added" },
      );
      continue;
    }
    result.push({
      path,
      status: xy.includes("D")
        ? "deleted"
        : xy.includes("A") || xy === "??"
          ? "added"
          : "modified",
    });
  }
  return result;
}
function ignoredPaths(root: string) {
  // Sidecars excluded via .git/info/exclude stay out of git status (CF-27).
  // Checkpoint ignored -wal files next to non-ignored databases so WAL-only
  // edits still surface the database as modified.
  return git(
    root,
    "ls-files",
    "-z",
    "--others",
    "--ignored",
    "--exclude-standard",
    "--directory",
    "--",
    ".",
  );
}
async function walBases(
  root: string,
  rows: readonly Change[],
  ignored: string,
) {
  const bases = new Set<string>();
  for (const row of rows)
    if (row.path.endsWith("-wal")) bases.add(row.path.slice(0, -4));
  for (const path of ignored.split("\0")) {
    if (!path.endsWith("-wal")) continue;
    const base = relativePath.safeParse(path.slice(0, -4));
    if (!base.success || bases.has(base.data)) continue;
    const baseIgnored = await git(
      root,
      "check-ignore",
      "-q",
      "--",
      base.data,
    ).then(
      () => true,
      () => false,
    );
    if (!baseIgnored) bases.add(base.data);
  }
  return bases;
}
export async function changes(root: string): Promise<Change[]> {
  // Both Git scans are independent. Finish them before any checkpoint writes
  // to the working tree and refresh the status afterward if needed.
  const [initialRows, ignored] = await Promise.all([
    statusRows(root),
    ignoredPaths(root),
  ]);
  let merged = false;
  for (const base of await walBases(root, initialRows, ignored)) {
    // A busy database keeps its last committed state in the list. Committing
    // checkpoints again and reports the failure.
    if (await checkpointSqlite(root, base).catch(() => false)) merged = true;
  }
  const rows = merged ? await statusRows(root) : initialRows;
  const result: Change[] = [];
  for (const row of rows)
    if (!(await isSqliteSidecar(root, row.path))) result.push(row);
  const deleted = result.filter((c) => c.status === "deleted");
  if (!deleted.length || !result.some((c) => c.status === "added"))
    return result;
  const old = new Map<string, string[]>();
  const targets = new Set(deleted.map((c) => c.path));
  const head = await git(root, "ls-tree", "-rz", "HEAD", "--", ".");
  for (const line of head.split("\0")) {
    const tab = line.indexOf("\t");
    if (tab < 0) continue;
    const path = line.slice(tab + 1);
    if (!targets.has(path)) continue;
    const sha = line.slice(0, tab).split(" ")[2];
    if (sha) old.set(sha, [...(old.get(sha) ?? []), path]);
  }
  const consumed = new Set<string>();
  for (const added of result.filter((c) => c.status === "added")) {
    const full = await parent(root, added.path);
    if (!(await lstat(full).catch(() => null))?.isFile()) continue;
    const sha = (
      await git(root, "hash-object", "--no-filters", "--", added.path)
    ).trim();
    const candidate = old.get(sha)?.shift();
    if (candidate) {
      added.status = "renamed";
      added.originalPath = candidate;
      consumed.add(candidate);
    }
  }
  return result.filter((c) => c.status !== "deleted" || !consumed.has(c.path));
}
export async function emptyDirectories(root: string) {
  const empty: string[] = [];
  let dirs = [""];
  while (dirs.length) {
    const next: string[] = [];
    for (const dir of dirs) {
      const entries = await readdir(join(root, dir), {
        withFileTypes: true,
      }).catch(() => []);
      if (dir && (!entries.length || entries.some((e) => e.name === ".git"))) {
        empty.push(`${dir}/`);
        continue;
      }
      for (const e of entries)
        if (e.name.toLowerCase() !== ".git" && e.isDirectory())
          next.push(dir ? `${dir}/${e.name}` : e.name);
    }
    dirs = [];
    for (let i = 0; i < next.length; i += 128) {
      const batch = next.slice(i, i + 128);
      const ignored = new Set(
        (
          await gitInput
            .run(`${batch.map((p) => `${p}/`).join("\0")}\0`, () =>
              git(root, "check-ignore", "-z", "--stdin"),
            )
            .catch(() => "")
        )
          .split("\0")
          .map((p) => p.replace(/\/$/, "")),
      );
      dirs.push(...batch.filter((p) => !ignored.has(p)));
    }
  }
  return empty;
}
async function trash(file: string) {
  const script =
    'ObjC.import("Foundation");function run(args){const error=$();if(!$.NSFileManager.defaultManager.trashItemAtURLResultingItemURLError($.NSURL.fileURLWithPath($(args[0])),null,error))throw new Error("trash_error:"+error.code);}';
  await run(
    "/usr/bin/osascript",
    ["-l", "JavaScript", "-e", script, "--", file],
    { timeout: 30000 },
  ).catch((error: unknown) => {
    // Foundation's NSFileNoSuchFileError (4) and NSFileWriteNoPermissionError (513).
    const code =
      error instanceof Error && "stderr" in error
        ? /trash_error:(\d+)/.exec(String(error.stderr))?.[1]
        : undefined;
    if (code === "4") throw movedOrDeleted();
    if (code === "513") throw permissionDenied();
    throw writeFailed();
  });
}
export async function revealProjectFolder(root: string) {
  checkSession();
  await run("/usr/bin/open", ["-a", "Finder", root], { timeout: 15000 }).catch(
    () => {
      throw new LocalError(
        "finder_unavailable",
        "Could not open the project folder in Finder.",
        409,
      );
    },
  );
  return { ok: true };
}
export function assertPathNamesWithinLimit(path: string) {
  if (path.split("/").some((segment) => Buffer.byteLength(segment) > 255))
    throw new LocalError("invalid_input", "Name is too long.");
}
export async function fileOperation(
  name: string,
  root: string,
  input: unknown,
  authorize: () => void | Promise<void> = checkSession,
) {
  const { path } = z.object({ path: relativePath }).parse(input);
  const file = safePath(root, path);
  const ignored = await git(root, "check-ignore", "-q", "--", path).then(
    () => true,
    () => false,
  );
  if (ignored) throw new LocalError("ignored_file", "This path is ignored.");
  checkSession();
  if (name === "local.files.mkdir") {
    assertPathNamesWithinLimit(path);
    await authorize();
    return withFileParents(root, path, async () => {
      await authorize();
      await parent(root, path);
      await mkdir(file).catch((error) => {
        if (error?.code === "EEXIST")
          throw new LocalError(
            "already_exists",
            "A file or folder with this name already exists.",
            409,
          );
        throw fileSystemFailure(error);
      });
      return { path };
    });
  }
  await parent(root, path);
  if (name === "local.files.itemCount")
    return { count: await descendantCount(file) };
  if (name === "local.files.move") {
    const { to } = z.object({ to: relativePath }).parse(input);
    assertPathNamesWithinLimit(basename(to));
    const dest = await parent(root, to);
    if (
      relative(file, dest).split("/")[0] !== ".." &&
      (
        await lstat(file).catch((error: unknown) => {
          throw fileSystemFailure(error);
        })
      ).isDirectory()
    )
      throw new LocalError("invalid_path", "Cannot move a folder into itself.");
    if (
      await git(root, "check-ignore", "-q", "--", to).then(
        () => true,
        () => false,
      )
    )
      throw new LocalError("ignored_file", "The destination is ignored.");
    await authorize();
    await parent(root, to);
    await parent(root, path);
    if (await exists(dest))
      throw new LocalError(
        "already_exists",
        "A file with this name already exists.",
        409,
      );
    await rename(file, dest).catch((error: unknown) => {
      throw fileSystemFailure(error);
    });
    return { path: to, originalPath: path };
  }
  if (name === "local.files.trash") {
    await authorize();
    await parent(root, path);
    await lstat(file).catch((error: unknown) => {
      throw fileSystemFailure(error);
    });
    await trash(file);
    return { path };
  }
  if (name === "local.files.reveal" || name === "local.files.open") {
    const info = await lstat(file);
    const reveal = name === "local.files.reveal";
    if (!reveal && (!info.isFile() || (await realpath(file)) !== file))
      throw new LocalError("unsupported_file", "Cannot open this file.");
    const media =
      /\.(?:pdf|png|jpe?g|gif|webp|avif|bmp|ico|mp[34]|wav|m4[av]|ogg|flac|mov|webm)$/i.test(
        basename(file),
      );
    await authorize();
    await run(
      "/usr/bin/open",
      [...(reveal ? ["-R"] : media ? [] : ["-t"]), file],
      { timeout: 15000 },
    );
    return { ok: true };
  }
  const change = (await changes(root)).find((c) => c.path === path);
  if (
    !change ||
    (name === "local.files.restore" && change.status !== "deleted")
  )
    throw new LocalError(
      "changes_changed",
      "Refresh the file changes first.",
      409,
    );
  await authorize();
  await parent(root, path);
  try {
    if (name === "local.files.discard") await releaseSqlite(root, path);
    if (change.status === "renamed" || change.status === "added") {
      if (await exists(file)) await trash(file);
      if (
        await git(root, "ls-files", "--error-unmatch", "--", path).then(
          () => true,
          () => false,
        )
      )
        await git(root, "restore", "--staged", "--source=HEAD", "--", path);
      if (change.originalPath)
        await git(
          root,
          "restore",
          "--staged",
          "--worktree",
          "--source=HEAD",
          "--",
          change.originalPath,
        );
    } else
      await git(
        root,
        "restore",
        "--staged",
        "--worktree",
        "--source=HEAD",
        "--",
        path,
      );
  } catch (error) {
    throw fileSystemFailure(error);
  }
  return { path };
}
