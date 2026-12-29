import git from "isomorphic-git";
import { z } from "zod";
import { LocalCommandError } from "../../../features/local/client.ts";
import { digest, pathSchema, stale } from "../../files/access.ts";
import { type Checkout, refSha } from "../../files/checkout.ts";
import { workingTree } from "../../files/status.ts";
import { fetchBranches, listBranches, remoteTip } from "./network.ts";
import { apply, moveBranch, readRecord, refPath } from "./transaction.ts";
import {
  alias,
  blob,
  branchName,
  dirty,
  indexBytes,
  oid,
  same,
  snapshot,
  workEntry,
  wrongBranch,
} from "./tree.ts";

export const assigned =
  /^(?:issue\/[a-z][a-z0-9]*-\d+|[a-z][a-z0-9]*-\d+(?:-[a-z0-9][a-z0-9-]{0,39})?)$/;
const issue = z.object({
  branch: branchName,
  issueKey: z.string().regex(/^[a-z][a-z0-9]*-\d+$/i),
});
export function requireIssue(c: Checkout, input: unknown) {
  const { issueKey, branch } = issue.parse(input);
  const key = issueKey.toLowerCase();
  if (
    branch === c.repo.identity.defaultBranch ||
    !assigned.test(branch) ||
    branch.includes("--") ||
    (branch !== key &&
      branch !== `issue/${key}` &&
      !branch.startsWith(`${key}-`))
  )
    throw wrongBranch();
  return branch;
}
export async function ancestor(c: Checkout, base: string, head: string) {
  return (
    base === head ||
    git.isDescendent({
      fs: c.repo.fs,
      dir: c.repo.dir,
      oid: head,
      ancestor: base,
    })
  );
}

const stash = z.object({
  branch: branchName,
  head: oid,
  files: z.array(z.tuple([pathSchema, blob.nullable()])),
});
const stashFile = (name: string) => `.git/work-system-stash-${digest([name])}`;
const conflict = () =>
  new LocalCommandError(
    "conflict",
    "These edits overlap changes on the other branch. Commit them or leave them on this branch first.",
  );
const options = z.object({ changes: z.enum(["bring", "leave"]).optional() });
export async function switchBranch(c: Checkout, name: string, input: unknown) {
  const { repo, branch, headSha } = c;
  const { changes } = options.parse(input);
  const issueSwitch =
    name === "setCurrentIssue" || name === "clearCurrentIssue";
  const create = name === "createBranch";
  const target =
    name === "clearCurrentIssue"
      ? repo.identity.defaultBranch
      : name === "setCurrentIssue"
        ? requireIssue(c, input)
        : z.object({ branch: branchName }).parse(input).branch;
  if (target === branch && !create) return { branch };
  if (!headSha)
    throw new LocalCommandError(
      "commit_required",
      "Make the initial commit first.",
    );
  const work = await workingTree(c);
  if (work.staged.size || (work.changes.length && !changes)) throw dirty();
  if (issueSwitch) await fetchBranches(repo);
  const branches = await listBranches(repo);
  const names = [...branches.local, ...branches.remote];
  if (names.some((n) => alias(n) === alias(target) && (create || n !== target)))
    throw new LocalCommandError(
      "already_exists",
      "A branch with this name already exists.",
    );
  const local = await refSha(repo, `refs/heads/${target}`);
  const remote = await remoteTip(repo, target);
  let next = create ? headSha : (local ?? remote);
  if (!next || (issueSwitch && !remote))
    throw new LocalCommandError(
      "branch_missing",
      "Fetch the project and check that the branch still exists.",
    );
  const saved = await readRecord(repo, stashFile(target), stash);
  // Give a returning member their parked edits on the exact branch they
  // left. Pull afterwards, once they can inspect or commit those edits.
  let restoredBehind = false;
  let diverged = false;
  if (local && remote && local !== remote) {
    if (await ancestor(c, local, remote)) {
      restoredBehind = !!saved;
      next = saved ? local : remote;
    } else diverged = !(await ancestor(c, remote, local));
  }
  const cache = {};
  const original = await snapshot(repo, headSha, cache);
  const files = await snapshot(repo, next, cache);
  const before = new Map(original);
  const after = new Map(files);
  const metadata = moveBranch(target, next);
  metadata.set(".git/index", indexBytes(files));
  const edits = new Set(
    work.changes.flatMap((item) =>
      item.originalPath ? [item.path, item.originalPath] : [item.path],
    ),
  );
  const leaving: z.infer<typeof stash> = { branch, head: headSha, files: [] };
  for (const path of edits) {
    const value = await workEntry(repo, path, changes === "leave");
    if (value) before.set(path, value);
    else before.delete(path);
    if (changes === "leave") leaving.files.push([path, value ?? null]);
    else {
      if (!same(original.get(path), files.get(path))) throw conflict();
      if (value) after.set(path, value);
      else after.delete(path);
    }
  }
  if (leaving.files.length) {
    if (await readRecord(repo, stashFile(branch), stash)) throw conflict();
    metadata.set(stashFile(branch), JSON.stringify(leaving));
  }
  if (saved) {
    if (saved.branch !== target) throw stale();
    const at = await snapshot(repo, saved.head, cache);
    for (const [path, value] of saved.files) {
      if (
        (changes === "bring" && edits.has(path)) ||
        !same(files.get(path), at.get(path))
      )
        throw conflict();
      if (value) after.set(path, value);
      else after.delete(path);
    }
    metadata.set(stashFile(target), null);
  }
  await apply(repo, metadata, before, after);
  return {
    branch: target,
    diverged,
    ...(restoredBehind && {
      warning:
        "Restored your saved edits. Commit them before pulling the latest changes.",
    }),
  };
}

export async function cleanupMerged(c: Checkout, input: unknown) {
  const { repo } = c;
  const branch = requireIssue(c, input);
  const { issueKey, headSha } = issue.extend({ headSha: oid }).parse(input);
  const local = await refSha(repo, `refs/heads/${branch}`);
  if (!local) return { outcome: "already_deleted" };
  const unsafe = { outcome: "has_unmerged_commits" };
  if (!(await ancestor(c, local, headSha))) return unsafe;
  // Never remove the only local reference to work this device has not
  // observed on the server, even if a caller supplies the local SHA.
  const published = await remoteTip(repo, branch);
  const onBase = await remoteTip(repo, repo.identity.defaultBranch);
  if (
    !(published && (await ancestor(c, local, published))) &&
    !(onBase && (await ancestor(c, local, onBase)))
  )
    return unsafe;
  const keep = {
    outcome: "kept_dirty",
    message: `${issueKey} was merged. Your local changes are still on ${branch}`,
  };
  if (await readRecord(repo, stashFile(branch), stash)) return keep;
  if (c.branch !== branch) {
    await git.deleteBranch({ fs: repo.fs, dir: repo.dir, ref: branch });
    return { outcome: "deleted" };
  }
  const work = await workingTree(c);
  if (work.changes.length || work.staged.size) return keep;
  const base = repo.identity.defaultBranch;
  await fetchBranches(repo);
  const tip = await remoteTip(repo, base);
  const here = await refSha(repo, `refs/heads/${base}`);
  if (
    !tip ||
    (here && !(await ancestor(c, here, tip))) ||
    (await readRecord(repo, stashFile(base), stash))
  )
    return unsafe;
  const metadata = moveBranch(base, tip);
  const files = await snapshot(repo, tip);
  metadata.set(".git/index", indexBytes(files));
  metadata.set(refPath(branch), null);
  await apply(repo, metadata, await snapshot(repo, local), files);
  return {
    outcome: "switched_and_deleted",
    branch: base,
    message: `${issueKey} was merged. Switched to ${base}`,
  };
}
