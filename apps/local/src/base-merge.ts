import { isUtf8 } from "node:buffer";
import { randomUUID } from "node:crypto";
import {
  access,
  chmod,
  readFile,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { dirname, join } from "node:path";
import { z } from "zod";
import { LocalError } from "./http.ts";
import { git, reflogAction } from "./lifetime.ts";
import {
  assignedBranch,
  branch,
  fileData,
  folderIdentity,
  hash,
  type Mapping,
  relativePath,
  safePath,
  store,
  verifyRemote,
} from "./projects.ts";

const commitId = z.string().regex(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/u);

export const baseMergeTarget = z.strictObject({
  projectId: z.uuid(),
  pullId: z.uuid(),
  expectedMemberId: z.uuid(),
  branch: z.lazy(() => assignedBranch),
  expectedHeadSha: commitId,
  expectedBaseSha: commitId,
});

const indexStage = z.tuple([
  z.string().regex(/^\d{6}$/u),
  commitId,
  z.enum(["1", "2", "3"]),
]);

// The merge index owns the three inputs. Read only object IDs reported by
// Git for this merge, without interpreting a path as an object reference.
type Blob = { mode: string; id: string };
type Stages = Partial<Record<"1" | "2" | "3", Blob>>;

export async function unmergedFiles(root: string) {
  const records = await git(root, "ls-files", "--unmerged", "-z");
  const files = new Map<string, Stages>();
  for (const record of records.split("\0")) {
    if (!record) continue;
    const separator = record.indexOf("\t");
    const path = record.slice(separator + 1);
    const parsed = indexStage.safeParse(record.slice(0, separator).split(" "));
    if (separator < 0 || !path || !parsed.success)
      throw new LocalError(
        "invalid_merge_index",
        "Couldn't read merge conflicts.",
        409,
      );
    const [mode, id, stage] = parsed.data;
    const stages = files.get(path) ?? {};
    stages[stage] = { mode, id };
    files.set(path, stages);
  }
  return files;
}

type Target = z.infer<typeof baseMergeTarget>;
const mergeReceipt = z.object({
  target: baseMergeTarget,
  id: z.uuid(),
  folder: z.string(),
  baseBranch: z.string(),
  index: z
    .object({ conflicts: z.array(z.string()), other: z.string() })
    .optional(),
  commit: commitId.optional(),
  pushed: z.literal(true).optional(),
});
type Receipt = z.infer<typeof mergeReceipt>;

const changed = () =>
  new LocalError(
    "pull_request_changed",
    "The pull request changed. Refresh it and try again.",
    409,
  );
const inProgress = () =>
  new LocalError(
    "merge_in_progress",
    "Finish or cancel the Git operation already in this folder.",
    409,
  );
const rev = async (root: string, ref: string) =>
  (await git(root, "rev-parse", "--verify", ref)).trimEnd();
const mergeSubject = (id: string) => `Work System conflict resolution ${id}`;

async function gitPath(root: string, name: string) {
  return (
    await git(root, "rev-parse", "--path-format=absolute", "--git-path", name)
  ).trimEnd();
}

async function gitOperation(root: string) {
  for (const operation of [
    "MERGE_HEAD",
    "rebase-merge",
    "rebase-apply",
    "CHERRY_PICK_HEAD",
    "REVERT_HEAD",
    "sequencer",
  ]) {
    if (
      await access(await gitPath(root, operation)).then(
        () => true,
        () => false,
      )
    )
      return operation;
  }
}

async function currentIssue(root: string, target: Target) {
  if ((await branch(root)) !== target.branch)
    throw new LocalError(
      "wrong_branch",
      "Switch to this issue branch first.",
      409,
    );
  if ((await rev(root, "HEAD")) !== target.expectedHeadSha) throw changed();
}

async function clean(root: string) {
  // Include untracked files and dirty submodules even if Git config hides them.
  if (
    await git(
      root,
      "status",
      "--porcelain=v1",
      "-z",
      "--untracked-files=all",
      "--ignore-submodules=none",
    )
  )
    throw new LocalError(
      "local_changes_present",
      "Commit or leave your local changes first",
      409,
    );
}

async function fetchTips(m: Mapping, { target }: Receipt) {
  const root = m.root;
  const refs = `refs/work-system/base-merges/${randomUUID()}`;
  try {
    await verifyRemote(m);
    await git(
      root,
      "fetch",
      "--atomic",
      "--no-tags",
      "--no-prune",
      "--no-recurse-submodules",
      "--no-write-fetch-head",
      "--refmap=",
      "origin",
      `+refs/heads/${target.branch}:${refs}/head`,
      `+refs/heads/${m.defaultBranch}:${refs}/base`,
    ).catch((error) => {
      if (
        error instanceof LocalError &&
        /couldn't find remote ref/.test(error.message)
      )
        throw changed();
      throw error;
    });
    const [head, base] = await Promise.all([
      rev(root, `${refs}/head`),
      rev(root, `${refs}/base`),
    ]);
    return { head, base };
  } finally {
    for (const name of ["head", "base"])
      await git(root, "update-ref", "-d", `${refs}/${name}`).catch(() => {});
  }
}

async function readReceipt(path: string) {
  try {
    return mergeReceipt.parse(JSON.parse(await readFile(path, "utf8")));
  } catch (error) {
    if (
      !error ||
      typeof error !== "object" ||
      !("code" in error) ||
      error.code !== "ENOENT"
    )
      throw error;
  }
}

function sameTarget(saved: Receipt, target: Target, folder: string) {
  return (
    saved.folder === folder &&
    saved.target.projectId === target.projectId &&
    saved.target.pullId === target.pullId &&
    saved.target.expectedMemberId === target.expectedMemberId &&
    saved.target.branch === target.branch &&
    saved.target.expectedHeadSha === target.expectedHeadSha &&
    saved.target.expectedBaseSha === target.expectedBaseSha
  );
}

async function ownsMerge(root: string, saved: Receipt) {
  const [mergeHead, subject] = await Promise.all([
    readFile(await gitPath(root, "MERGE_HEAD"), "utf8"),
    readFile(await gitPath(root, "MERGE_MSG"), "utf8"),
  ]).catch(() => []);
  return (
    mergeHead?.trimEnd() === saved.target.expectedBaseSha &&
    subject?.split("\n", 1)[0] === mergeSubject(saved.id)
  );
}

async function indexOutsideConflicts(root: string, conflicts: string[]) {
  const entries = (
    await git(
      root,
      "diff",
      "--cached",
      "--raw",
      "--no-abbrev",
      "--no-ext-diff",
      "--no-renames",
      "-z",
      "HEAD",
      "--",
    )
  ).split("\0");
  const ignored = new Set(conflicts);
  const retained = [];
  for (let i = 1; i < entries.length; i += 2) {
    const path = entries[i];
    if (path && !ignored.has(path)) retained.push(entries[i - 1], path);
  }
  return hash(JSON.stringify(retained));
}

async function checkIndex(root: string, saved: Receipt) {
  const index = saved.index;
  if (!index) throw inProgress();
  if ((await indexOutsideConflicts(root, index.conflicts)) !== index.other)
    throw new LocalError(
      "local_changes_present",
      "Unstage changes outside the conflicted files first.",
      409,
    );
}

async function mergeView(root: string, saved: Receipt) {
  return {
    mergeId: saved.id,
    state: "merging" as const,
    files: [...(await unmergedFiles(root)).keys()],
  };
}

const maxText = 64 * 1024;
const mergeLookup = baseMergeTarget.pick({
  projectId: true,
  pullId: true,
  expectedMemberId: true,
});
const mergeHandle = baseMergeTarget.extend({ mergeId: z.uuid() });
const mergeFile = mergeHandle.extend({ path: z.lazy(() => relativePath) });
const resolution = mergeFile.extend({
  revision: z.hex().length(64),
  content: z
    .string()
    .refine(
      (value) => Buffer.byteLength(value) <= maxText && !value.includes("\0"),
    ),
});

const fileChanged = () =>
  new LocalError(
    "file_changed",
    "The file changed on disk. Reload before accepting.",
    409,
  );

async function workingConflict(root: string, saved: Receipt, path: string) {
  if (!saved.index?.conflicts.includes(path))
    throw new LocalError(
      "not_found",
      "This file isn't part of the merge.",
      404,
    );
  const stages = (await unmergedFiles(root)).get(path);
  if (!stages) return { state: "resolved" as const };
  if (
    Object.values(stages).some(
      ({ mode }) => mode !== "100644" && mode !== "100755",
    )
  )
    return { state: "manual" as const };
  const file = await fileData(root, path).catch(() => undefined);
  if (
    !file ||
    file.bytes.length > maxText ||
    !isUtf8(file.bytes) ||
    file.bytes.includes(0)
  )
    return { state: "manual" as const };
  return {
    state: "unmerged" as const,
    stages,
    mode: file.mode,
    revision: hash(JSON.stringify([stages, file.mode, hash(file.bytes)])),
    current: file.bytes.toString("utf8"),
  };
}

async function readStage(root: string, stage: Blob | undefined) {
  if (!stage) return null;
  if (Number(await git(root, "cat-file", "-s", stage.id)) > maxText) return;
  const value = await git(root, "cat-file", "blob", stage.id);
  // Git's text wrapper substitutes invalid UTF-8 sequences. Leave such
  // files to the editor along with other binary blobs.
  if (!value.includes("\0") && !value.includes("\uFFFD")) return value;
}

async function readMergeFile(root: string, saved: Receipt, path: string) {
  const file = await workingConflict(root, saved, path);
  if (file.state !== "unmerged") return { path, state: file.state };
  const [ancestor, issue, base] = await Promise.all([
    readStage(root, file.stages["1"]),
    readStage(root, file.stages["2"]),
    readStage(root, file.stages["3"]),
  ]);
  if (ancestor === undefined || issue === undefined || base === undefined)
    return { path, state: "manual" as const };
  return {
    path,
    state: file.state,
    revision: file.revision,
    current: file.current,
    ancestor,
    issue,
    base,
  };
}

async function acceptFile(
  root: string,
  saved: Receipt,
  { path, revision, content }: z.infer<typeof resolution>,
  prepare: () => Promise<void>,
) {
  const file = await workingConflict(root, saved, path);
  if (file.state !== "unmerged" || file.revision !== revision)
    throw fileChanged();
  const destination = safePath(root, path);
  const temp = join(dirname(destination), `.work-system-${randomUUID()}`);
  try {
    await writeFile(temp, content, { flag: "wx", mode: file.mode });
    await chmod(temp, file.mode);
    await prepare();
    const live = await workingConflict(root, saved, path);
    if (live.state !== "unmerged" || live.revision !== revision)
      throw fileChanged();
    await rename(temp, destination);
    await git(root, "add", "--", path);
    return mergeView(root, saved);
  } finally {
    await rm(temp, { force: true });
  }
}

const commitAction = (id: string) => `work-system-base-merge:${id}`;

async function localMergeCommit(root: string, saved: Receipt) {
  const sha = await rev(root, "HEAD");
  if (sha === saved.target.expectedHeadSha) return;
  if (
    saved.commit
      ? sha !== saved.commit
      : !(
          await git(root, "reflog", "show", "-1", "--format=%gs", "HEAD")
        ).startsWith(`${commitAction(saved.id)}:`)
  )
    throw changed();
  const parents = (
    await git(root, "rev-list", "--parents", "-1", sha)
  ).trimEnd();
  if (
    parents !==
    `${sha} ${saved.target.expectedHeadSha} ${saved.target.expectedBaseSha}`
  )
    throw changed();
  return sha;
}

async function readyToCommit(root: string, saved: Receipt) {
  await currentIssue(root, saved.target);
  if (!(await ownsMerge(root, saved))) throw inProgress();
  if ((await unmergedFiles(root)).size)
    throw new LocalError(
      "merge_conflicts_remain",
      "Resolve the remaining conflicts before completing the merge.",
      409,
    );
  await checkIndex(root, saved);
  // Git commits the index. If a resolved path was edited again, wait for
  // the member to stage the current version rather than omit that edit.
  const dirty = (
    await git(root, "diff", "--no-ext-diff", "--name-only", "-z", "--")
  ).split("\0");
  if (saved.index?.conflicts.some((path) => dirty.includes(path)))
    throw new LocalError(
      "local_changes_present",
      "Stage the latest changes to the resolved files first.",
      409,
    );
}

async function completeMerge(
  m: Mapping,
  saved: Receipt,
  receiptPath: string,
  authorize: () => void | Promise<void>,
  requireIdle: () => void,
) {
  const { target } = saved;
  const root = m.root;
  if (saved.pushed && saved.commit)
    return { state: "pushed" as const, sha: saved.commit };

  requireIdle();
  let sha = saved.commit ?? (await localMergeCommit(root, saved));
  if (!sha) await readyToCommit(root, saved);
  const tips = await fetchTips(m, saved);
  await authorize();
  requireIdle();
  if (
    sha &&
    (tips.head === sha ||
      (await git(root, "merge-base", "--is-ancestor", sha, tips.head).then(
        () => true,
        () => false,
      )))
  ) {
    await store(receiptPath, { ...saved, commit: sha, pushed: true });
    return { state: "pushed" as const, sha };
  }
  if ((await branch(root)) !== target.branch)
    throw new LocalError(
      "wrong_branch",
      "Switch to this issue branch first.",
      409,
    );
  if (
    tips.head !== target.expectedHeadSha ||
    tips.base !== target.expectedBaseSha
  )
    throw changed();

  await verifyRemote(m, true);
  if (!sha) {
    await readyToCommit(root, saved);
    requireIdle();
    await reflogAction.run(commitAction(saved.id), () =>
      git(
        root,
        "commit",
        "-m",
        `Merge ${m.defaultBranch} into ${target.branch}`,
      ),
    );
    sha = await localMergeCommit(root, saved);
    if (!sha) throw changed();
  } else if ((await localMergeCommit(root, saved)) !== sha) throw changed();

  await store(receiptPath, { ...saved, commit: sha });
  await authorize();
  requireIdle();
  await verifyRemote(m, true);
  if (
    (await folderIdentity(root)) !== saved.folder ||
    (await branch(root)) !== target.branch ||
    (await localMergeCommit(root, saved)) !== sha
  )
    throw changed();
  const ref = `refs/heads/${target.branch}`;
  // The two verified parents anchor this to a fast-forward of the approved
  // head. A lease also rejects a remote rewind or deletion during the push.
  await git(
    root,
    "push",
    "--no-follow-tags",
    "--no-recurse-submodules",
    `--force-with-lease=${ref}:${target.expectedHeadSha}`,
    "origin",
    `${sha}:${ref}`,
  );
  await store(receiptPath, { ...saved, commit: sha, pushed: true });
  return { state: "pushed" as const, sha };
}

export async function baseMergeCommand(
  dir: string,
  m: Mapping,
  name:
    | "local.getBaseMerge"
    | "local.startBaseMerge"
    | "local.abortBaseMerge"
    | "local.completeBaseMerge"
    | "local.readBaseMergeFile"
    | "local.writeResolution",
  input: unknown,
  authorize: () => void | Promise<void>,
  requireIdle: () => void,
  forAgent = false,
) {
  const root = m.root;
  const receiptPath = join(dir, "base-merges", `${hash(m.projectId)}.json`);
  if (name === "local.getBaseMerge") {
    const lookup = mergeLookup.parse(input);
    const saved = await readReceipt(receiptPath);
    if (
      !saved?.index ||
      saved.target.projectId !== lookup.projectId ||
      saved.target.pullId !== lookup.pullId ||
      saved.target.expectedMemberId !== lookup.expectedMemberId ||
      saved.baseBranch !== m.defaultBranch ||
      saved.folder !== (await folderIdentity(root)) ||
      saved.target.branch !== (await branch(root))
    )
      return null;
    const commit = await localMergeCommit(root, saved);
    const merging = !commit && (await ownsMerge(root, saved));
    if (!commit && !merging) return null;
    const remaining = merging ? [...(await unmergedFiles(root)).keys()] : [];
    await authorize();
    return {
      target: saved.target,
      mergeId: saved.id,
      baseBranch: saved.baseBranch,
      files: saved.index.conflicts,
      remaining,
      pushed: Boolean(saved.pushed && commit),
      committed: Boolean(commit),
      ...(commit && { commit }),
    };
  }
  const target =
    name === "local.startBaseMerge"
      ? baseMergeTarget.parse(input)
      : name === "local.readBaseMergeFile"
        ? mergeFile.parse(input)
        : name === "local.writeResolution"
          ? resolution.parse(input)
          : mergeHandle.parse(input);
  const mergeId = "mergeId" in target ? target.mergeId : undefined;
  const identity = await folderIdentity(root);
  const saved = await readReceipt(receiptPath);
  const matches =
    saved &&
    sameTarget(saved, target, identity) &&
    saved.baseBranch === m.defaultBranch;
  if (name === "local.completeBaseMerge") {
    if (!matches || !saved || saved.id !== mergeId || !saved.index)
      throw inProgress();
    return completeMerge(m, saved, receiptPath, authorize, requireIdle);
  }
  const existing = await gitOperation(root);
  const owned =
    matches &&
    saved &&
    existing === "MERGE_HEAD" &&
    (await ownsMerge(root, saved));

  const inProject = (path: string) =>
    !m.projectPath || path.startsWith(`${m.projectPath}/`);
  async function started(receipt: Receipt, files: string[]) {
    const result = { mergeId: receipt.id, state: "merging" as const, files };
    if (!forAgent) return result;
    const conflicts = [];
    for (const path of files) {
      conflicts.push(
        inProject(path)
          ? await readMergeFile(root, receipt, path)
          : { path, state: "manual" as const },
      );
    }
    await authorize();
    requireIdle();
    await currentIssue(root, receipt.target);
    if (!(await ownsMerge(root, receipt))) throw inProgress();
    return { ...result, conflicts };
  }

  if (name === "local.readBaseMergeFile" || name === "local.writeResolution") {
    if (!saved?.index || !owned || saved.id !== mergeId) throw inProgress();
    const verify = async () => {
      requireIdle();
      await currentIssue(root, saved.target);
      if (!(await ownsMerge(root, saved))) throw inProgress();
    };
    await verify();
    if (name === "local.writeResolution") {
      const accepted = resolution.parse(input);
      if (forAgent && !inProject(accepted.path))
        throw new LocalError(
          "forbidden",
          "This file is outside the linked project folder.",
          403,
        );
      return acceptFile(root, saved, accepted, async () => {
        await authorize();
        await verify();
      });
    }
    const value = await readMergeFile(root, saved, mergeFile.parse(input).path);
    await authorize();
    await verify();
    return value;
  }

  if (name === "local.abortBaseMerge") {
    if (!saved || saved.id !== mergeId || !owned) throw inProgress();
    requireIdle();
    await currentIssue(root, target);
    if (!(await ownsMerge(root, saved))) throw inProgress();
    await checkIndex(root, saved);
    await git(root, "merge", "--abort");
    await rm(receiptPath);
    return { state: "aborted" as const };
  }

  requireIdle();
  await currentIssue(root, target);
  if (existing) {
    if (!saved?.index || !owned) throw inProgress();
    return started(saved, [...(await unmergedFiles(root)).keys()]);
  }
  await clean(root);
  const next: Receipt = {
    target,
    id: randomUUID(),
    folder: identity,
    baseBranch: m.defaultBranch,
  };
  const tips = await fetchTips(m, next);
  if (
    tips.head !== target.expectedHeadSha ||
    tips.base !== target.expectedBaseSha
  )
    throw changed();
  await authorize();
  requireIdle();
  if ((await folderIdentity(root)) !== identity) throw changed();
  await currentIssue(root, target);
  if (await gitOperation(root)) throw inProgress();
  await clean(root);
  await store(receiptPath, next);
  try {
    requireIdle();
    await git(
      root,
      "-c",
      "rerere.enabled=false",
      "merge",
      "--no-ff",
      "--no-commit",
      "--no-autostash",
      "--no-overwrite-ignore",
      "-m",
      mergeSubject(next.id),
      target.expectedBaseSha,
    );
  } catch (error) {
    if (!(await ownsMerge(root, next))) {
      await rm(receiptPath, { force: true });
      throw error;
    }
  }
  if (!(await ownsMerge(root, next))) {
    await rm(receiptPath);
    throw changed();
  }
  const conflicts = [...(await unmergedFiles(root)).keys()];
  next.index = {
    conflicts,
    other: await indexOutsideConflicts(root, conflicts),
  };
  await store(receiptPath, next);
  return started(next, conflicts);
}
