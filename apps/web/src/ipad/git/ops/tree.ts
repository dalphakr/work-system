import { sha1 } from "@noble/hashes/legacy.js";
import { hexToBytes } from "@noble/hashes/utils.js";
import git, { type TreeEntry } from "isomorphic-git";
import { z } from "zod";
import { LocalCommandError } from "../../../features/local/client.ts";
import { pathSchema, stale, text } from "../../files/access.ts";
import { absolute, type Checkout, inspect } from "../../files/checkout.ts";
import type { Repo } from "../index.ts";

export const oid = z.string().regex(/^[0-9a-f]{40}$/);
export const blob = z.object({ oid, mode: z.enum(["100644", "100755"]) });
export type BlobEntry = z.infer<typeof blob>;
export type Tree = Map<string, BlobEntry>;
export type Conflict = {
  ancestor?: BlobEntry;
  ours?: BlobEntry;
  theirs?: BlobEntry;
};
export const same = (a?: BlobEntry, b?: BlobEntry) =>
  a?.oid === b?.oid && a?.mode === b?.mode;
export const unsafe = () =>
  new LocalCommandError(
    "unsafe_tree",
    "This repository contains a file name, alias or file type that cannot be checked out safely on iPad.",
  );
export const dirty = () =>
  new LocalCommandError(
    "local_changes_present",
    "Choose how to handle your local changes first.",
  );
export const wrongBranch = () =>
  new LocalCommandError("wrong_branch", "Switch to this branch first.");
export const alias = (path: string) =>
  path
    .normalize("NFKC")
    .replace(/\p{Default_Ignorable_Code_Point}/gu, "")
    .toUpperCase()
    .toLowerCase()
    .normalize("NFD");
export const branchName = z
  .string()
  .min(1)
  .max(255)
  .refine(
    (name) =>
      name !== "@" &&
      alias(name) !== "head" &&
      !name.startsWith("-") &&
      !name.startsWith("refs/") &&
      !name.includes("..") &&
      !name.includes("@{") &&
      !/[ ~^:?*[\x7f]/u.test(name) &&
      !name
        .split("/")
        .some(
          (part) =>
            part.startsWith(".") || part.endsWith(".") || /\.lock$/i.test(part),
        ) &&
      pathSchema.safeParse(name).success,
  );
export function checkPath(path: string) {
  if (
    !pathSchema.safeParse(path).success ||
    path.includes("\uFFFD") ||
    path.split("/").some((part) => {
      const key = alias(part);
      return (
        !key ||
        key === ".git" ||
        /[\\/:\x7f]|[ .]$/u.test(key) ||
        /^\.?git~\d+$/u.test(key)
      );
    })
  )
    throw unsafe();
  return path;
}

// Check every level, including implicit directories and names that differ
// only by filesystem normalization. Never give unvalidated paths to checkout.
export function validateTree(tree: Tree) {
  const spelling = new Map<string, string>();
  for (const path of tree.keys()) {
    checkPath(path);
    let prefix = "";
    for (const part of path.split("/")) {
      prefix = prefix ? `${prefix}/${part}` : part;
      const key = alias(prefix);
      const old = spelling.get(key);
      if ((old && old !== prefix) || (prefix !== path && tree.has(prefix)))
        throw unsafe();
      spelling.set(key, prefix);
    }
  }
}

export async function snapshot(repo: Repo, sha: string | null, cache = {}) {
  const files: Tree = new Map();
  if (!sha) return files;
  const { fs, dir } = repo;
  const { commit } = await git.readCommit({
    fs,
    dir,
    oid: oid.parse(sha),
    cache,
  });
  async function visit(id: string, prefix: string) {
    const { tree } = await git.readTree({ fs, dir, oid: oid.parse(id), cache });
    const seen = new Set<string>();
    for (const item of tree) {
      const key = alias(item.path);
      if (seen.has(key) || item.path.includes("/")) throw unsafe();
      seen.add(key);
      const path = checkPath(prefix + item.path);
      if (item.type === "tree" && item.mode === "040000")
        await visit(item.oid, `${path}/`);
      else if (
        item.type === "blob" &&
        (item.mode === "100644" || item.mode === "100755")
      )
        files.set(path, { oid: oid.parse(item.oid), mode: item.mode });
      else throw unsafe();
    }
  }
  await visit(commit.tree, "");
  return files;
}

export async function bytes(repo: Repo, entry: BlobEntry, cache = {}) {
  const { blob } = await git.readBlob({
    fs: repo.fs,
    dir: repo.dir,
    oid: entry.oid,
    cache,
  });
  if ((await git.hashBlob({ object: blob })).oid !== entry.oid) throw stale();
  return blob;
}

export async function workEntry(
  repo: Repo,
  path: string,
  save = false,
): Promise<BlobEntry | undefined> {
  const info = await inspect(repo, checkPath(path));
  if (!info) return;
  if (!info.isFile() || info.isSymbolicLink()) throw unsafe();
  const object = await repo.fs.promises.readFile(absolute(repo, path));
  if (object.length !== info.size) throw stale();
  const id = save
    ? await git.writeBlob({ fs: repo.fs, dir: repo.dir, blob: object })
    : (await git.hashBlob({ object })).oid;
  return { oid: id, mode: info.mode & 0o111 ? "100755" : "100644" };
}

async function writeTree(repo: Repo, files: Tree) {
  validateTree(files);
  const levels = new Map<string, TreeEntry[]>([["", []]]);
  for (const [path, value] of files) {
    const slash = path.lastIndexOf("/");
    const dir = path.slice(0, slash + 1);
    let prefix = dir;
    while (!levels.has(prefix)) {
      levels.set(prefix, []);
      prefix = prefix.slice(0, prefix.lastIndexOf("/", prefix.length - 2) + 1);
    }
    levels
      .get(dir)
      ?.push({ ...value, type: "blob", path: path.slice(slash + 1) });
  }
  for (const [dir, tree] of [...levels].sort(
    ([a], [b]) => b.length - a.length,
  )) {
    const id = await git.writeTree({ fs: repo.fs, dir: repo.dir, tree });
    if (!dir) return id;
    const offset = dir.lastIndexOf("/", dir.length - 2) + 1;
    levels.get(dir.slice(0, offset))?.push({
      path: dir.slice(offset, -1),
      type: "tree",
      mode: "040000",
      oid: id,
    });
  }
  throw stale();
}

export async function commitObject(
  c: Checkout,
  files: Tree,
  message: string,
  other?: string,
) {
  const { repo, headSha } = c;
  const tree = await writeTree(repo, files);
  const { name, email } = repo.author;
  if (!name.trim() || !email.trim() || /[<>\r\n\0]/.test(name + email))
    throw new LocalCommandError(
      "account_required",
      "Check your Git author name and email.",
    );
  const author = {
    name,
    email,
    timestamp: Math.floor(Date.now() / 1000),
    timezoneOffset: new Date().getTimezoneOffset(),
  };
  const parent = headSha ? [headSha] : [];
  if (other) parent.push(other);
  return git.writeCommit({
    fs: repo.fs,
    dir: repo.dir,
    commit: {
      message: `${message.trim()}\n`,
      tree,
      parent,
      author,
      committer: author,
    },
  });
}

// Emit a standard Git index v2 in one write. The zero stat cache makes Git
// recheck disk contents, including edits brought to a different branch.
// updateIndex cannot represent all three conflict stages as one operation.
export function indexBytes(
  files: Tree,
  conflicts = new Map<string, Conflict>(),
) {
  const entries: {
    name: Uint8Array;
    entry: BlobEntry;
    stage: number;
    length: number;
  }[] = [];
  let size = 12;
  const add = (path: string, entry: BlobEntry | undefined, stage: number) => {
    if (!entry) return;
    const name = text.encode(checkPath(path));
    const length = Math.ceil((63 + name.length) / 8) * 8;
    size += length;
    entries.push({ name, entry, stage, length });
  };
  for (const [path, entry] of files)
    if (!conflicts.has(path)) add(path, entry, 0);
  for (const [path, conflict] of conflicts) {
    add(path, conflict.ancestor, 1);
    add(path, conflict.ours, 2);
    add(path, conflict.theirs, 3);
  }
  entries.sort((a, b) => {
    for (let i = 0; i < Math.min(a.name.length, b.name.length); i++) {
      const d = (a.name[i] ?? 0) - (b.name[i] ?? 0);
      if (d) return d;
    }
    return a.name.length - b.name.length || a.stage - b.stage;
  });
  const result = new Uint8Array(size + 20);
  const view = new DataView(result.buffer);
  result.set(text.encode("DIRC"));
  view.setUint32(4, 2);
  view.setUint32(8, entries.length);
  let at = 12;
  for (const { name, entry, stage, length } of entries) {
    view.setUint32(at + 24, Number.parseInt(entry.mode, 8));
    result.set(hexToBytes(entry.oid), at + 40);
    view.setUint16(at + 60, (stage << 12) | Math.min(4095, name.length));
    result.set(name, at + 62);
    at += length;
  }
  result.set(sha1(result.subarray(0, size)), size);
  return result;
}
