import { relativeFilePath } from "@work-system/protocol/projects";
import { z } from "zod";
import { CommandError } from "../../registry.ts";
import { listRepositoryTree, treeReader } from "./file-tree.ts";
import { GithubError, request } from "./github.ts";
import { resolveCommitTree } from "./plugin-source.ts";

const sha = z.string().regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/);
const file = z.object({
  filename: z.string(),
  previous_filename: z.string().optional(),
  status: z.string(),
});
const comparison = z.object({
  status: z.enum(["ahead", "behind", "diverged", "identical"]),
  files: z.array(file),
  merge_base_commit: z.object({ sha }),
  total_commits: z.number().int().nonnegative(),
});
const commitFiles = z.object({
  sha,
  parents: z.array(z.object({ sha })),
  files: z.array(file),
});
type Rename = { oldPath: string; newPath: string };

function rewindNames(
  tracked: Map<string, string>,
  files: z.infer<typeof file>[],
) {
  const previous = new Map(tracked),
    moved = new Map<string, string>();
  for (const f of files) {
    const final = tracked.get(f.filename);
    if (!final) continue;
    if (["added", "copied", "renamed"].includes(f.status))
      previous.delete(f.filename);
    if (f.status === "renamed" && f.previous_filename)
      moved.set(f.previous_filename, final);
  }
  return new Map([...previous, ...moved]);
}

// Follow only unresolved names when a large comparison omits a rename with edits.
// Each commit's file list describes the transition from its first parent.
async function traceNames(
  get: (suffix: string) => Promise<unknown>,
  tip: string,
  base: string,
  candidates: Set<string>,
  commitCount: number,
) {
  let tracked = new Map([...candidates].map((name) => [name, name]));
  for (
    let count = 0;
    tip !== base && tracked.size && count < commitCount;
    count++
  ) {
    const files: z.infer<typeof file>[] = [];
    let parent: string | undefined;
    for (let page = 1; ; page++) {
      const commit = commitFiles.parse(
        await get(`commits/${tip}?per_page=100&page=${page}`),
      );
      if (commit.sha !== tip)
        throw new CommandError(
          "revision_changed",
          "The source commit changed.",
          409,
        );
      parent = commit.parents[0]?.sha;
      files.push(...commit.files);
      if (commit.files.length < 100) break;
    }
    if (!parent) return new Map<string, string>();
    tracked = rewindNames(tracked, files);
    tip = parent;
  }
  return tip === base ? tracked : new Map<string, string>();
}

export async function changedFiles(
  repo: string,
  before: string,
  after: string,
  token: string,
) {
  const get = (suffix: string) => request(`/repos/${repo}/${suffix}`, token);
  const compare = async (base: string, head: string) =>
    comparison.parse(await get(`compare/${base}...${head}?per_page=1`));
  let diff: z.infer<typeof comparison> | undefined;
  try {
    diff = await compare(before, after);
  } catch (error) {
    // Unrelated histories have no merge base. Verify both endpoints from the
    // Git object database before treating the ref replacement as a tree change.
    if (
      !(
        error instanceof GithubError &&
        error.upstreamStatus === 404 &&
        /no (common ancestor|merge base)/i.test(error.message)
      )
    )
      throw error;
  }
  const paths = new Set<string>();
  const renames: Rename[] = [];
  const added = new Set<string>(),
    removed = new Set<string>();
  const usable = (path: string) => relativeFilePath.safeParse(path).success;
  function addFile(change: z.infer<typeof file>, reverse = false) {
    const dest = change.filename,
      src = change.previous_filename;
    if (usable(dest)) {
      paths.add(dest);
      if (["added", "copied", "renamed"].includes(change.status))
        (reverse ? removed : added).add(dest);
      if (change.status === "removed") (reverse ? added : removed).add(dest);
    }
    if (change.status === "renamed" && src) {
      if (usable(src)) {
        paths.add(src);
        (reverse ? added : removed).add(src);
      }
      if (usable(dest) && usable(src))
        renames.push(
          reverse
            ? { oldPath: dest, newPath: src }
            : { oldPath: src, newPath: dest },
        );
    }
  }
  const reverse = diff?.status === "behind";
  const forward = reverse ? await compare(after, before) : diff;
  if (
    forward?.status === "ahead" &&
    forward.files.length < 300 &&
    forward.files.every(
      (f) =>
        [
          "added",
          "copied",
          "removed",
          "modified",
          "changed",
          "unchanged",
        ].includes(f.status) ||
        (f.status === "renamed" && !!f.previous_filename),
    )
  ) {
    for (const change of forward.files) addFile(change, reverse);
    return { paths: [...paths].sort(), renames, added, removed };
  }
  // A three-dot diff omits the old side of a force push; the comparison API
  // also caps the number of files. Compare both immutable trees in those cases.
  const git = (suffix: string) => get("git/" + suffix);
  const readTree = treeReader(git);
  async function snapshot(commit: string) {
    const root = await resolveCommitTree(git, commit);
    const { entries } = await listRepositoryTree(readTree, root);
    return new Map(entries.map((item) => [item.path, item]));
  }
  const previous = await snapshot(before),
    current = await snapshot(after);
  for (const path of new Set([...previous.keys(), ...current.keys()])) {
    const old = previous.get(path),
      next = current.get(path);
    if (old?.sha === next?.sha && old?.mode === next?.mode) continue;
    paths.add(path);
    if (!old) added.add(path);
    if (!next) removed.add(path);
  }
  const additions = new Set(added),
    removals = new Set(removed);
  // Only move a discussion when its source disappeared and its target is new.
  function rename(oldPath: string, newPath: string) {
    if (!removed.has(oldPath) || !added.has(newPath)) return;
    renames.push({ oldPath, newPath });
    removed.delete(oldPath);
    added.delete(newPath);
  }
  // Match removed and added paths through the common ancestor. A truncated
  // comparison can omit edited renames, so follow their per-commit records.
  if (diff && removed.size && added.size) {
    const base = diff.merge_base_commit.sha;
    const earlier =
      diff.status === "diverged"
        ? await compare(after, before)
        : reverse
          ? forward
          : undefined;
    async function origins(
      candidates: Set<string>,
      tip: string,
      side?: z.infer<typeof comparison>,
    ) {
      const result = new Map([...candidates].map((name) => [name, name]));
      if (!side || tip === base) return result;
      if (side.files.length >= 300)
        return traceNames(get, tip, base, candidates, side.total_commits);
      return rewindNames(result, side.files);
    }
    const sources = await origins(removed, before, earlier);
    const targets = await origins(added, after, reverse ? undefined : diff);
    for (const [original, old] of sources) {
      const dest = targets.get(original);
      if (dest) rename(old, dest);
    }
  }
  // Recover exact moves omitted by GitHub's file cap. Identical duplicate
  // blobs cannot identify a unique source and destination.
  function uniqueBlobs(files: typeof current, candidates: Set<string>) {
    const map = new Map<string, string | null>();
    for (const path of candidates) {
      const item = files.get(path);
      if (item) map.set(item.sha, map.has(item.sha) ? null : path);
    }
    return map;
  }
  const destinations = uniqueBlobs(current, added);
  for (const [id, old] of uniqueBlobs(previous, removed)) {
    const dest = destinations.get(id);
    if (old && dest) rename(old, dest);
  }
  return {
    paths: [...paths].sort(),
    renames,
    added: additions,
    removed: removals,
  };
}
