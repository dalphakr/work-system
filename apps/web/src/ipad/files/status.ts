import git, { type ReadCommitResult } from "isomorphic-git";
import { pathSchema, type Repo, stale } from "./access.ts";
import { absolute, type Checkout, ignored, refSha, stat } from "./checkout.ts";

export type Change = {
  path: string;
  status: "added" | "deleted" | "modified" | "renamed";
  originalPath?: string;
};

// Read HEAD, index and disk in one walk. Do not refresh the index from a
// background view. A staged version is never discarded by a file operation.
export async function workingTree(c: Checkout) {
  const { fs, dir } = c.repo;
  const changes: Change[] = [];
  const files = new Set<string>();
  const folders = new Set<string>();
  const staged = new Set<string>();
  const removed = new Map<string, string[]>();

  await git.walk({
    fs,
    dir,
    trees: [
      git.TREE({ ref: "HEAD" }),
      git.WORKDIR({ refresh: false }),
      git.STAGE(),
    ],
    async map(path, [head, work, index]) {
      c.signal?.throwIfAborted();
      if (path === ".") return;
      if (!pathSchema.safeParse(path).success) return null;
      const [h, w, i] = await Promise.all([
        head?.type(),
        work?.type(),
        index?.type(),
      ]);
      if (h === "commit" || i === "commit" || w === "special") return null;
      if (
        !head &&
        !index &&
        work &&
        (await ignored(c.repo, path, w === "tree"))
      )
        return null;
      if (w === "tree") folders.add(path);
      if (h !== "blob" && i !== "blob" && w !== "blob") return;
      if (work && (await work.mode()) === 0o120000) return null;
      if (head && (await head.mode()) === 0o120000) return null;
      const before = h === "blob" ? await head?.oid() : undefined;
      const onDisk = w === "blob";
      const stage = i === "blob" ? await index?.oid() : undefined;
      if (
        stage !== before ||
        (stage && (await index?.mode()) !== (await head?.mode()))
      )
        staged.add(path);
      if (onDisk) files.add(path);
      if (before && !onDisk) {
        changes.push({ path, status: "deleted" });
        removed.set(before, [...(removed.get(before) ?? []), path]);
      } else if (onDisk && !before) {
        changes.push({ path, status: "added" });
      } else if (
        before &&
        (before !== (await work?.oid()) ||
          (await work?.mode()) !== (await head?.mode()) ||
          staged.has(path))
      ) {
        changes.push({ path, status: "modified" });
      }
    },
  });
  const ordered = changes.sort((a, b) =>
    a.path < b.path ? -1 : a.path > b.path ? 1 : 0,
  );
  const commentRenames: { path: string; originalPath: string }[] = [];
  const paired = new Set<string>();
  for (const candidates of removed.values()) candidates.sort();
  for (const change of ordered) {
    if (change.status !== "added" || !removed.size) continue;
    c.signal?.throwIfAborted();
    const object = await fs.promises.readFile(absolute(c.repo, change.path));
    if (!(object instanceof Uint8Array)) throw stale();
    const { oid } = await git.hashBlob({ object });
    const originalPath = removed.get(oid)?.shift();
    if (!removed.get(oid)?.length) removed.delete(oid);
    if (!originalPath) continue;
    paired.add(originalPath);
    change.originalPath = originalPath;
    change.status = "renamed";
    commentRenames.push({ path: change.path, originalPath });
  }
  for (const path of [...files, ...folders])
    folders.delete(path.slice(0, Math.max(0, path.lastIndexOf("/"))));
  const paths = [...files, ...Array.from(folders, (p) => `${p}/`)].sort();
  return {
    paths,
    changes: ordered.filter((change) => !paired.has(change.path)),
    commentRenames,
    staged,
  };
}

function linear(history: ReadCommitResult[], base: string) {
  const at = history.findIndex((item) => item.oid === base);
  if (
    at < 0 ||
    !history.slice(0, at).every(({ commit }) => commit.parent.length === 1)
  )
    return;
  return history.slice(0, at);
}

async function compare(repo: Repo, head: string | null, other: string | null) {
  if (!head || !other) return null;
  if (head === other) return { ahead: 0, behind: 0, messages: [] };
  const { fs, dir } = repo;
  const cache = {};
  const history = (ref: string, depth?: number) =>
    git.log({ fs, dir, ref, depth, cache });
  const messages = (commits: ReadCommitResult[]) =>
    commits.map((item) => item.commit.message.replace(/\n$/, "")).reverse();
  // Avoid walking the entire repository for the common fast-forward case.
  const ahead = linear(await history(head, 32), other);
  if (ahead)
    return { ahead: ahead.length, behind: 0, messages: messages(ahead) };
  const behind = linear(await history(other, 32), head);
  if (behind) return { ahead: 0, behind: behind.length, messages: [] };
  const ours = await history(head);
  const theirs = await history(other);
  const left = new Set(ours.map((item) => item.oid));
  const right = new Set(theirs.map((item) => item.oid));
  const unique = ours.filter((item) => !right.has(item.oid));
  const remote = theirs.filter((item) => !left.has(item.oid));
  // A shallow boundary is safe only in the shared part of the histories.
  if (
    unique.some((item) =>
      item.commit.parent.some((parent) => !left.has(parent)),
    ) ||
    remote.some((item) =>
      item.commit.parent.some((parent) => !right.has(parent)),
    )
  )
    return null;
  return {
    ahead: unique.length,
    behind: remote.length,
    messages: messages(unique),
  };
}

export async function comparison(c: Checkout) {
  const { repo, branch, headSha } = c;
  const remote = (branch: string) =>
    refSha(repo, `refs/remotes/origin/${branch}`);
  const base = await remote(repo.identity.defaultBranch);
  const upstream = branch ? await remote(branch) : null;
  const againstBase = await compare(repo, headSha, base);
  const againstUpstream =
    base === upstream ? againstBase : await compare(repo, headSha, upstream);
  return {
    aheadOfBase: againstBase?.ahead ?? null,
    behindBase: againstBase?.behind ?? null,
    unpushed: againstUpstream?.ahead ?? null,
    behind: againstUpstream?.behind ?? null,
    aheadCommitMessages: againstBase?.messages ?? null,
    ...(!againstBase && {
      comparisonError:
        "The default branch or commit history is unavailable. Fetch and try again.",
    }),
  };
}

export function checkoutInfo(c: Checkout) {
  return {
    connected: true,
    branch: c.branch,
    headSha: c.headSha,
    folderPath: c.repo.folderPath ?? c.repo.dir,
  };
}

// A merge can still be open after its last conflict was resolved. The stage
// bits in the already validated Git index distinguish that state from an
// unmerged file. isomorphic-git supports index versions 2 and 3.
async function unmerged(repo: Repo) {
  const path = ".git/index";
  if (!(await stat(repo, path))) return false;
  const data = await repo.fs.promises.readFile(absolute(repo, path));
  if (!(data instanceof Uint8Array)) throw stale();
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const version = view.getUint32(4);
  if (version !== 2 && version !== 3) throw stale();
  const count = view.getUint32(8);
  let at = 12;
  for (let i = 0; i < count; i++) {
    const flags = view.getUint16(at + 60);
    if (flags & 0x3000) return true;
    const entryName = at + 62 + (flags & 0x4000 ? 2 : 0);
    const end = data.indexOf(0, entryName);
    if (end < 0) throw stale();
    at += Math.ceil((end + 1 - at) / 8) * 8;
  }
  return false;
}

export async function status(c: Checkout, checkoutOnly: boolean) {
  if (checkoutOnly) return checkoutInfo(c);
  const { changes } = await workingTree(c);
  return {
    ...checkoutInfo(c),
    changes,
    ...(await comparison(c)),
    conflicted: await unmerged(c.repo),
  };
}
