import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
  mkdir,
  open,
  readdir,
  readFile,
  rename,
  rm,
  stat,
  utimes,
} from "node:fs/promises";
import { join, relative, sep } from "node:path";
import { z } from "zod";
import { sizeLimit } from "./file-preview.ts";
import { LocalError } from "./http.ts";
import { checkSession, git, lifetime } from "./lifetime.ts";
import {
  type Mapping,
  relativePath,
  safePath,
  verifyRemote,
} from "./projects.ts";

// A pinned commit (06 FS-03) is a full SHA-1 or SHA-256 object name.
export const commitRef = z.string().regex(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/);
export const pinnedCommands = new Set([
  "local.files.read",
  "local.files.info",
  "local.files.chunk",
]);
// Content at a commit never changes, so a few recent blobs stay unpacked for
// chunked previews and the oldest are removed.
const cachedBlobs = 16;
const fetches = new Map<string, Promise<void>>();

function hasCommit(repo: string, sha: string) {
  return git(repo, "cat-file", "-e", `${sha}^{commit}`).then(
    () => true,
    () => false,
  );
}

// 06 FS-03: a pinned commit that this clone does not have is fetched from
// origin first. Concurrent readers of the same commit share one fetch.
async function ensureCommit(m: Mapping, sha: string) {
  if (await hasCommit(m.root, sha)) return;
  const key = `${m.root}\0${sha}`;
  let pending = fetches.get(key);
  if (!pending) {
    pending = (async () => {
      await verifyRemote(m);
      await git(
        m.root,
        "fetch",
        "--no-tags",
        "--no-recurse-submodules",
        "--no-write-fetch-head",
        "origin",
        sha,
      ).catch(() => checkSession());
    })().finally(() => fetches.delete(key));
    fetches.set(key, pending);
  }
  await pending;
  if (!(await hasCommit(m.root, sha)))
    throw new LocalError(
      "commit_unavailable",
      "This commit isn't available in the repository.",
      404,
    );
}

function repoPath(m: Mapping, root: string, path: string) {
  return relative(m.root, path ? safePath(root, path) : root)
    .split(sep)
    .join("/");
}

// 03 PT-07, D-44: GitHub omits the patch of a very large text change, so the
// reviewing device computes it between the PR's merge base and head commits,
// fetching either commit first when this clone does not have it.
export async function pullFileDiff(m: Mapping, input: unknown) {
  const { base, head, path, previousPath } = z
    .object({
      base: commitRef,
      head: commitRef,
      path: relativePath,
      previousPath: relativePath.optional(),
    })
    .parse(input);
  await ensureCommit(m, base);
  await ensureCommit(m, head);
  // git() already passes --literal-pathspecs, so the paths are used as given.
  const paths = previousPath ? [previousPath, path] : [path];
  const diff = await git(
    m.root,
    "diff",
    "--no-ext-diff",
    "--no-textconv",
    "--no-color",
    "--find-renames",
    base,
    head,
    "--",
    ...paths,
  );
  return { diff, isBinary: /^Binary files .* differ$/m.test(diff) };
}

async function treeEntry(m: Mapping, root: string, path: string, sha: string) {
  const repoFile = repoPath(m, root, path);
  const listed = await git(m.root, "ls-tree", "-l", "-z", sha, "--", repoFile);
  const match = /^(\d{6}) (\w+) ([0-9a-f]+) +(-|\d+)\t([^\0]*)\0$/.exec(listed);
  if (!match || match[5] !== repoFile)
    throw new LocalError("not_found", "File not found.", 404);
  const [, mode, type, object = "", size] = match;
  return {
    object,
    size: Number(size) || 0,
    regular: type === "blob" && (mode === "100644" || mode === "100755"),
    folder: type === "tree",
  };
}

// The entry at a project path of a pinned commit, fetched first if needed.
export async function pinnedEntry(
  m: Mapping,
  root: string,
  path: string,
  sha: string,
) {
  await ensureCommit(m, sha);
  return treeEntry(m, root, path, sha);
}

// Regular files of a pinned commit under a project folder ("" for the project
// root), with paths relative to that folder. Symlinks and submodules are left out.
export async function pinnedFiles(
  m: Mapping,
  root: string,
  folder: string,
  sha: string,
) {
  await ensureCommit(m, sha);
  const base = repoPath(m, root, folder);
  const prefix = base ? `${base}/` : "";
  const listed = await git(
    m.root,
    "ls-tree",
    "-r",
    "-l",
    "-z",
    sha,
    ...(prefix ? ["--", prefix] : []),
  );
  const files: { path: string; object: string; size: number }[] = [];
  for (const line of listed.split("\0")) {
    const match = /^(\d{6}) (\w+) ([0-9a-f]+) +(-|\d+)\t(.*)$/s.exec(line);
    if (!match) continue;
    const [, mode, type, object = "", size, full = ""] = match;
    if (
      type !== "blob" ||
      (mode !== "100644" && mode !== "100755") ||
      !full.startsWith(prefix) ||
      full.includes("\\")
    )
      continue;
    files.push({
      path: full.slice(prefix.length),
      object,
      size: Number(size) || 0,
    });
  }
  return files;
}

export async function blobFile(repo: string, cacheDir: string, object: string) {
  const file = join(cacheDir, object);
  if (
    await stat(file).then(
      (s) => s.isFile(),
      () => false,
    )
  ) {
    const now = new Date();
    await utimes(file, now, now);
    return file;
  }
  await mkdir(cacheDir, { recursive: true, mode: 0o700 });
  const temp = join(cacheDir, `${object}.${randomUUID()}.tmp`);
  const handle = await open(temp, "wx", 0o600);
  try {
    await new Promise<void>((resolve, reject) => {
      const child = spawn("git", ["cat-file", "blob", object], {
        cwd: repo,
        stdio: ["ignore", handle.fd, "ignore"],
        env: { ...process.env, GIT_TERMINAL_PROMPT: "0", LC_ALL: "C" },
      });
      const signal = lifetime.getStore();
      const stop = () => child.kill("SIGKILL");
      signal?.addEventListener("abort", stop, { once: true });
      child.once("error", reject);
      child.once("close", (code) => {
        signal?.removeEventListener("abort", stop);
        if (code === 0) resolve();
        else
          reject(
            new LocalError("git_failed", "Git could not read the file.", 409),
          );
      });
    });
    await handle.close();
    checkSession();
    await rename(temp, file);
  } finally {
    await handle.close().catch(() => {});
    await rm(temp, { force: true });
  }
  const names = (await readdir(cacheDir)).filter((n) => !n.endsWith(".tmp"));
  const entries = await Promise.all(
    names.map(async (name) => ({
      name,
      time: (await stat(join(cacheDir, name)).catch(() => null))?.mtimeMs ?? 0,
    })),
  );
  entries.sort((a, b) => b.time - a.time);
  for (const { name } of entries.slice(cachedBlobs))
    if (name !== object) await rm(join(cacheDir, name), { force: true });
  return file;
}

// Reads a project file at a pinned commit from this device's clone. The result
// is read-only, and the working tree and its branch are left as they are.
export async function pinnedFileCommand(
  name: string,
  m: Mapping,
  root: string,
  path: string,
  sha: string,
  input: unknown,
  cacheDir: string,
) {
  await ensureCommit(m, sha);
  const item = await treeEntry(m, root, path, sha);
  const snapshot = {
    size: item.size,
    stamp: item.object,
    regular: item.regular,
    tooLarge: item.size > sizeLimit(path),
  };
  if (name === "local.files.info") return snapshot;
  if (name === "local.files.chunk") {
    const read = z
      .object({
        offset: z.number().int().nonnegative(),
        length: z
          .number()
          .int()
          .min(1)
          .max(512 * 1024),
        stamp: z.string(),
      })
      .parse(input);
    if (!snapshot.regular || snapshot.tooLarge)
      throw new LocalError("unsupported_file", "Preview is unavailable.", 400);
    if (read.stamp !== item.object)
      throw new LocalError("file_changed", "File changed while loading.", 409);
    const handle = await open(await blobFile(m.root, cacheDir, item.object));
    try {
      const out = Buffer.alloc(
        Math.min(read.length, Math.max(0, item.size - read.offset)),
      );
      const { bytesRead } = await handle.read(out, 0, out.length, read.offset);
      return { data: out.subarray(0, bytesRead).toString("base64") };
    } finally {
      await handle.close();
    }
  }
  if (!item.regular || item.size > 4 * 1024 * 1024)
    throw new LocalError("unsupported_file", "Cannot preview this file.");
  return {
    bytes: await readFile(await blobFile(m.root, cacheDir, item.object)),
  };
}
