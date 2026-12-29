import git, { type ReadCommitResult } from "isomorphic-git";
import { pathSchema } from "../../files/access.ts";
import { type Checkout, refSha } from "../../files/checkout.ts";

async function changedPaths(
  c: Checkout,
  entry: ReadCommitResult,
  cache: object,
) {
  const { fs, dir } = c.repo;
  const [parent] = entry.commit.parent;
  const paths: string[] = [];
  await git.walk({
    fs,
    dir,
    cache,
    trees: [
      git.TREE({ ref: entry.oid }),
      ...(parent ? [git.TREE({ ref: parent })] : []),
    ],
    async map(path, [after, before]) {
      c.signal?.throwIfAborted();
      if (path === ".") return;
      if (
        after &&
        before &&
        (await after.oid()) === (await before.oid()) &&
        (await after.mode()) === (await before.mode())
      )
        return null;
      if (
        (after && (await after.type()) !== "tree") ||
        (before && (await before.type()) !== "tree")
      ) {
        paths.push(pathSchema.parse(path));
      }
    },
  });
  return paths.sort();
}

function complete(
  rows: ReadCommitResult[],
  ids: Set<string>,
  shared: Set<string>,
) {
  return rows.every(
    (row) =>
      shared.has(row.oid) || row.commit.parent.every((id) => ids.has(id)),
  );
}

/** Compare full graphs on divergence. Only expand trees for the most recent entries. */
export async function history(c: Checkout) {
  const { branch, headSha, repo } = c;
  if (!headSha) return { branch, headSha, unpushed: 0, commits: [] };
  const { fs, dir } = repo;
  const cache = {};
  const upstream =
    (await refSha(repo, "refs/remotes/origin/" + branch)) ??
    (await refSha(repo, "refs/remotes/origin/" + repo.identity.defaultBranch));
  const records = (ref: string, depth?: number) =>
    git.log({ fs, dir, cache, ref, depth });
  let rows = await records(headSha, 21);
  let local = new Set<string>();
  let known = true;
  if (upstream !== headSha) {
    const boundary = rows.findIndex((item) => item.oid === upstream);
    if (
      boundary >= 0 &&
      rows.slice(0, boundary).every((r) => r.commit.parent.length === 1)
    ) {
      local = new Set(rows.slice(0, boundary).map((item) => item.oid));
    } else {
      c.signal?.throwIfAborted();
      rows = await records(headSha);
      const remote = upstream ? await records(upstream) : [];
      const ours = new Set(rows.map((row) => row.oid));
      const theirs = new Set(remote.map((row) => row.oid));
      known = complete(rows, ours, theirs) && complete(remote, theirs, ours);
      local = new Set(
        rows.filter((row) => !theirs.has(row.oid)).map((row) => row.oid),
      );
    }
  }
  const commits = [];
  for (const row of rows.slice(0, 20)) {
    c.signal?.throwIfAborted();
    const paths = await changedPaths(c, row, cache);
    commits.push({
      sha: row.oid,
      message: row.commit.message.trimEnd(),
      author: row.commit.author.name,
      paths,
      local: known && local.has(row.oid),
    });
  }
  return { branch, headSha, commits, unpushed: known ? local.size : null };
}
