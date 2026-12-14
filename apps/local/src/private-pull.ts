import { access, readFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { changes, checkpointSqlite } from "./file-operations.ts";
import { LocalError } from "./http.ts";
import { git, reflogAction } from "./lifetime.ts";
import { hash, type Mapping, store, verifyRemote } from "./projects.ts";

interface Selection {
  paths: string[];
  message: string;
  branch: string;
}
const head = async (root: string) =>
  (await git(root, "rev-parse", "HEAD")).trimEnd();
const liveBranch = async (root: string) =>
  (await git(root, "branch", "--show-current")).trimEnd();
const changed = () =>
  new LocalError(
    "changes_changed",
    "The prepared branch or file selection has changed.",
    409,
  );
const oid = z.string().regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/);
const attempt = z.object({
  mapping: z.string(),
  branch: z.string(),
  selection: z.string(),
  before: oid,
  sha: oid.optional(),
  pushed: z.boolean(),
  privatePublication: z.literal(true).optional(),
});
type Attempt = z.infer<typeof attempt>;
async function load(file: string) {
  try {
    return attempt.parse(JSON.parse(await readFile(file, "utf8")));
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT")
      return;
    throw error;
  }
}

export async function commitSelection(
  root: string,
  { paths, message }: Selection,
) {
  const selected = [...new Set(paths)];
  // A database whose WAL cannot be merged is not committed (CF-25).
  for (const path of selected) await checkpointSqlite(root, path);
  const dirty = await changes(root);
  if (selected.some((path) => !dirty.some((f) => f.path === path)))
    throw new LocalError(
      "changes_changed",
      "Refresh your file selection.",
      409,
    );
  if (selected.length) {
    const added = selected.filter((path) =>
      dirty.some(
        (f) =>
          f.path === path && (f.status === "added" || f.status === "renamed"),
      ),
    );
    if (added.length) await git(root, "add", "-N", "--", ...added);
    const originals = dirty
      .filter((c) => selected.includes(c.path) && c.originalPath)
      .flatMap((c) => c.originalPath ?? []);
    await git(
      root,
      "commit",
      "--only",
      "-m",
      message,
      "--",
      ...selected,
      ...originals,
    );
  }
  return head(root);
}

export async function pushCommit(
  m: Mapping,
  root: string,
  branch: string,
  sha: string,
  onRebased?: (sha: string) => Promise<void>,
) {
  const push = (commit: string) =>
    git(root, "push", "origin", `${commit}:refs/heads/${branch}`);
  try {
    await push(sha);
    return sha;
  } catch (error) {
    if (
      !(error instanceof LocalError) ||
      !/non-fast-forward|fetch first/.test(error.message)
    )
      throw error;
  }
  await verifyRemote(m);
  await git(root, "fetch", "origin");
  if ((await liveBranch(root)) !== branch || (await head(root)) !== sha)
    throw changed();
  const gitDir = (await git(root, "rev-parse", "--absolute-git-dir")).trimEnd();
  const rebasing = async () => {
    for (const name of ["rebase-merge", "rebase-apply"]) {
      if (
        await access(join(gitDir, name)).then(
          () => true,
          () => false,
        )
      )
        return true;
    }
    return false;
  };
  if (await rebasing())
    throw new LocalError(
      "rebase_in_progress",
      "Finish the existing rebase first.",
      409,
    );
  try {
    await git(root, "rebase", `refs/remotes/origin/${branch}`);
  } catch (error) {
    if (await rebasing()) await git(root, "rebase", "--abort");
    throw error;
  }
  const rebased = await head(root);
  await onRebased?.(rebased);
  await push(rebased);
  return rebased;
}

function pullReceipt(dir: string, m: Mapping, threadId: string) {
  const key = hash(JSON.stringify([m.projectId, threadId]));
  const file = join(dir, "pull-attempts", `${key}.json`);
  const binding = hash(JSON.stringify([m.root, m.repository, m.projectPath]));
  return { key, file, binding };
}

export async function checkPushedPull(
  dir: string,
  m: Mapping,
  attemptId: string,
  branch: string,
  sha: string,
) {
  const { file, binding } = pullReceipt(dir, m, attemptId);
  const saved = await load(file);
  if (
    !saved?.pushed ||
    saved.mapping !== binding ||
    saved.branch !== branch ||
    saved.sha !== sha
  )
    throw changed();
}

export type PrivatePublicationGate = (
  branch: string,
  paths?: string[],
) => Promise<{ publicationId: string; published: boolean }>;

export async function privatePull(
  dir: string,
  m: Mapping,
  root: string,
  threadId: string,
  selection?: Selection,
  gate?: PrivatePublicationGate,
) {
  const { key, file, binding } = pullReceipt(dir, m, threadId);
  const marker = `work-system-publish-${key}`;
  let state = await load(file);
  const selected =
    selection &&
    hash(
      JSON.stringify([
        selection.branch,
        [...new Set(selection.paths)].sort(),
        selection.message,
      ]),
    );
  if (
    state &&
    (state.mapping !== binding || (state.privatePublication && !gate))
  )
    throw changed();
  if (!state && (!selection || !selected))
    throw new LocalError(
      "commit_required",
      "Prepare the PR commit on this device first.",
      409,
    );
  const branch = state?.branch ?? selection?.branch;
  if (!branch || branch !== (await liveBranch(root)))
    throw new LocalError(
      "wrong_branch",
      "Switch to this issue branch first.",
      409,
    );
  const current = await head(root);
  if (state && selected && selected !== state.selection) {
    if (state.sha || current !== state.before || selection?.branch !== branch)
      throw changed();
    state = undefined;
  }
  if (
    gate &&
    selection &&
    !state?.sha &&
    current === (state?.before ?? current)
  ) {
    const dirty = await changes(root);
    if (
      selection.paths.some((path) => !dirty.some((file) => file.path === path))
    )
      throw new LocalError(
        "changes_changed",
        "Refresh your file selection.",
        409,
      );
  }
  const publication = await gate?.(branch, selection?.paths);
  const publicationId = publication?.publicationId;
  if (publication?.published) {
    if (!state?.pushed || !state.sha) throw changed();
    return { branch, sha: state.sha, publicationId };
  }
  if (!state) {
    if (!selected) throw changed();
    state = {
      mapping: binding,
      branch,
      before: current,
      selection: selected,
      pushed: false,
      ...(gate && { privatePublication: true }),
    };
    await store(file, state);
  }
  let sha = state.sha;
  if (!state.pushed && current !== (sha ?? state.before)) {
    // Recover a commit or successful rebase interrupted before its receipt was saved.
    const tip = (
      await git(
        root,
        "reflog",
        "show",
        "-1",
        "--format=%H%x00%gs",
        `refs/heads/${branch}`,
      )
    ).trimEnd();
    if (
      !tip.startsWith(`${current}\0${marker}: `) &&
      !tip.startsWith(`${current}\0${marker} (finish):`)
    )
      throw changed();
    sha = current;
    state.sha = current;
    await store(file, state);
  }
  if (selection) {
    if (!sha) {
      sha = await reflogAction.run(marker, () =>
        commitSelection(root, selection),
      );
      state.sha = sha;
      await store(file, state);
    }
    return { branch, sha, ...(publicationId && { publicationId }) };
  }
  if (!sha)
    throw new LocalError(
      "commit_required",
      "Prepare the PR commit on this device first.",
      409,
    );
  if (state.pushed)
    return { branch, sha, ...(publicationId && { publicationId }) };
  const receipt: Attempt = state;
  const prepared = sha;
  sha = await reflogAction.run(marker, () =>
    pushCommit(m, root, branch, prepared, async (updated) => {
      receipt.sha = updated;
      await store(file, receipt);
    }),
  );
  await store(file, { ...receipt, sha, pushed: true });
  return { branch, sha, ...(publicationId && { publicationId }) };
}
