import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex } from "@noble/hashes/utils.js";
import { gitCommitSha } from "@work-system/protocol/git-ref";
import { projectMediaFormat } from "@work-system/protocol/project-media";
import {
  serverPreviewFormat,
  serverPreviewLimits,
} from "@work-system/protocol/server-preview";
import git from "isomorphic-git";
import { LocalCommandError } from "../../features/local/client.ts";
import {
  changed,
  digest,
  errorCode,
  invalid,
  missing,
  pathSchema,
  type Repo,
  scopeOf,
  unsupported,
} from "./access.ts";

export type Checkout = {
  repo: Repo;
  branch: string;
  headSha: string | null;
  signal?: AbortSignal;
};

export async function refSha(repo: Repo, ref: string) {
  try {
    return gitCommitSha.parse(
      await git.resolveRef({ fs: repo.fs, dir: repo.dir, ref }),
    );
  } catch (error) {
    if (errorCode(error) === "NotFoundError") return null;
    throw error;
  }
}
export async function checkout(
  repo: Repo,
  requested?: string,
  signal?: AbortSignal,
): Promise<Checkout> {
  const { fs, dir } = repo;
  const branch = (await git.currentBranch({ fs, dir })) ?? "";
  const headSha = await refSha(repo, "HEAD");
  if (requested !== undefined && branch !== requested)
    throw new LocalCommandError(
      "wrong_branch",
      "Switch to this issue branch first.",
    );
  signal?.throwIfAborted();
  return { repo, branch, headSha, signal };
}
export function sourceOf(c: Checkout, path: string, ref?: string | null) {
  return digest([
    scopeOf(c.repo.identity),
    c.repo.dir,
    path,
    ref ? ["ref", ref] : ["branch", c.branch || c.headSha],
  ]);
}
export function limit(path: string) {
  return (
    projectMediaFormat(path)?.limit ??
    (serverPreviewFormat(path) === "image"
      ? 20 * 1024 ** 2
      : serverPreviewLimits.text)
  );
}
export const absolute = (repo: Repo, path: string) => `${repo.dir}/${path}`;
export async function stat(repo: Repo, path: string) {
  try {
    return await repo.fs.promises.lstat(absolute(repo, path));
  } catch (error) {
    if (errorCode(error) === "ENOENT") return null;
    throw error;
  }
}
export type Stat = NonNullable<Awaited<ReturnType<typeof stat>>>;

export async function inspect(
  repo: Repo,
  path: string,
  createParents?: string[],
) {
  pathSchema.parse(path);
  let parent = "";
  for (const part of path.split("/")) {
    parent = parent ? `${parent}/${part}` : part;
    const info = await stat(repo, parent);
    if (info?.isSymbolicLink()) throw unsupported();
    if (parent === path) return info;
    if (!info) {
      if (!createParents) return null;
      await repo.fs.promises.mkdir(absolute(repo, parent));
      createParents.push(parent);
    } else if (!info.isDirectory()) throw invalid();
  }
  throw invalid();
}
export async function ignored(repo: Repo, path: string, directory = false) {
  if (!path) return false;
  const { fs, dir } = repo;
  return git.isIgnored({ fs, dir, filepath: directory ? `${path}/` : path });
}
export async function checkIgnored(
  repo: Repo,
  path: string,
  directory = false,
) {
  if (!(await ignored(repo, path, directory))) return;
  const { fs, dir } = repo;
  // A tracked file stays available when a later ignore rule matches it.
  if (
    (await git.listFiles({ fs, dir })).some(
      (file) => file === path || (directory && file.startsWith(`${path}/`)),
    )
  )
    return;
  throw new LocalCommandError("ignored_file", "This path is ignored.");
}

export function stamp(source: string, info: Stat) {
  return digest([
    source,
    info.size,
    info.mtimeMs,
    "ctimeMs" in info ? info.ctimeMs : null,
    "ino" in info ? info.ino : null,
  ]);
}

export function etag(stamp: string, bytes: Uint8Array) {
  return digest([stamp, bytesToHex(sha256(bytes))]);
}

// Resolve a path from a commit's tree. Never read through a symlink, a
// submodule or an arbitrary object ID supplied in place of a commit.
export async function entry(repo: Repo, path: string, ref: string) {
  const { fs, dir } = repo;
  const { commit } = await git.readCommit({ fs, dir, oid: ref });
  const slash = path.lastIndexOf("/");
  const filepath = slash < 0 ? undefined : path.slice(0, slash);
  const name = path.slice(slash + 1);
  const { tree } = await git.readTree({ fs, dir, oid: commit.tree, filepath });
  const found = tree.find((item) => item.path === name);
  if (!found) throw missing();
  if (
    found.type !== "blob" ||
    (found.mode !== "100644" && found.mode !== "100755")
  )
    throw unsupported();
  return found;
}
export async function pinned(repo: Repo, path: string, ref: string) {
  try {
    const { oid, mode } = await entry(repo, path, ref);
    const { blob } = await git.readBlob({ fs: repo.fs, dir: repo.dir, oid });
    return { bytes: blob, mode, oid };
  } catch (error) {
    if (errorCode(error) === "NotFoundError")
      throw new LocalCommandError(
        "commit_unavailable",
        "This commit isn't available in the repository.",
      );
    throw error;
  }
}

type Slice = { offset: number; length: number; stamp: string };

export async function preview(
  c: Checkout,
  path: string,
  ref?: string | null,
  range?: Slice,
  infoOnly = false,
) {
  const { repo, signal } = c;
  const source = sourceOf(c, path, ref);
  const fixed = ref ? await pinned(repo, path, ref) : null;
  const info = fixed ? null : await inspect(repo, path);
  if (!info && !fixed) throw missing();
  if (info) await checkIgnored(repo, path, info.isDirectory());
  const size = info?.size ?? fixed?.bytes.length ?? 0;
  const snapshot = {
    size,
    regular: info?.isFile() ?? true,
    tooLarge: size > limit(path),
    stamp: info ? stamp(source, info) : digest([source, fixed?.oid]),
  };
  if (infoOnly) return { source, snapshot, bytes: new Uint8Array() };
  if (!snapshot.regular) throw unsupported();
  if (snapshot.tooLarge)
    throw new LocalCommandError("too_large", "This file is too large to open.");
  if (range && range.stamp !== snapshot.stamp) throw changed();
  const start = Math.min(size, range?.offset ?? 0);
  const count = Math.min(size - start, range?.length ?? size);
  signal?.throwIfAborted();
  const file = absolute(repo, path);
  const fs = repo.fs.promises;
  const bytes = fixed
    ? fixed.bytes.subarray(start, start + count)
    : !count
      ? new Uint8Array()
      : range
        ? await fs.readRange(file, start, count)
        : await fs.readFile(file);
  if (!(bytes instanceof Uint8Array) || bytes.length !== count) throw changed();
  if (info) {
    const end = await stat(repo, path);
    if (!end?.isFile() || stamp(source, end) !== snapshot.stamp)
      throw changed();
  }
  signal?.throwIfAborted();
  return { source, snapshot, bytes };
}

export async function read(c: Checkout, path: string, ref?: string | null) {
  const { source, snapshot, bytes } = await preview(c, path, ref);
  return {
    identity: { ...c.repo.identity, checkoutBranch: c.branch },
    bytes,
    etag: etag(snapshot.stamp, bytes),
    source,
    writable: !ref && c.repo.writable,
  };
}
