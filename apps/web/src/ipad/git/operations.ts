import git from "isomorphic-git";
import { z } from "zod";
import { LocalCommandError } from "../../features/local/client.ts";
import {
  address,
  authorize,
  changed,
  errorCode,
  invalid,
  pathSchema,
  stale,
} from "../files/access.ts";
import { checkout, read } from "../files/checkout.ts";
import { execute } from "../files/commands.ts";
import { patch } from "../files/diff.ts";
import { type Repo, requireRepository, withTabletRepo } from "./index.ts";
import { assigned, cleanupMerged, switchBranch } from "./ops/branches.ts";
import { commit, publish, type ReservePublication } from "./ops/commits.ts";
import { history } from "./ops/history.ts";
import { merge, requireIdle } from "./ops/merge.ts";
import {
  connect,
  disconnect,
  fetchBranches,
  listBranches,
  verifyTarget,
} from "./ops/network.ts";
import { recover } from "./ops/transaction.ts";
import { branchName, bytes, oid, snapshot, wrongBranch } from "./ops/tree.ts";

export { recover as recoverTabletGit } from "./ops/transaction.ts";
export type { ReservePublication };

const tasks = new Map<
  string,
  { controller: AbortController; percent: number }
>();
const task = z.object({ taskId: z.uuid() });
const readCommands = new Set([
  "branches",
  "listBranches",
  "history",
  "getStatus",
  "getFileDiff",
  "getDiff",
  "getPullDiff",
  "getMerge",
  "getBaseMerge",
  "readMergeFile",
  "readBaseMergeFile",
  "fetch",
  "link",
  "connectFolder",
  "clone",
  "unlink",
  "disconnectFolder",
]);
const mergeCommands = new Set([
  "merge",
  "pull",
  "getMerge",
  "readMergeFile",
  "resolve",
  "abortMerge",
  "completeMerge",
  "startBaseMerge",
  "getBaseMerge",
  "readBaseMergeFile",
  "writeResolution",
  "abortBaseMerge",
  "completeBaseMerge",
]);

async function pullDiff(repo: Repo, input: unknown) {
  const { base, head, path, previousPath } = z
    .object({
      base: oid,
      head: oid,
      path: pathSchema,
      previousPath: pathSchema.optional(),
    })
    .parse(input);
  const cache = {};
  for (const id of [base, head]) {
    try {
      await git.readCommit({ fs: repo.fs, dir: repo.dir, oid: id, cache });
    } catch (error) {
      if (errorCode(error) !== "NotFoundError") throw error;
      await fetchBranches(repo);
      break;
    }
  }
  const original = previousPath ?? path;
  const before = (await snapshot(repo, base, cache)).get(original);
  const after = (await snapshot(repo, head, cache)).get(path);
  if (!before && !after) throw stale();
  const result = await patch(
    path,
    original,
    before ? await bytes(repo, before, cache) : null,
    after ? await bytes(repo, after, cache) : null,
    before?.mode,
  );
  return { isBinary: false, ...result };
}

async function run(
  repo: Repo,
  name: string,
  input: unknown,
  signal?: AbortSignal,
  reserve?: ReservePublication,
  includeConflicts = false,
) {
  const args = address.parse(input);
  const delegated =
    name.startsWith("files.") ||
    ["getStatus", "getFileDiff", "getDiff", "discard"].includes(name);
  authorize(repo, args, undefined, !delegated && !readCommands.has(name));
  verifyTarget(repo, input);
  if (
    !delegated &&
    (args.ref || args.refOrigin || args.fileSource === "remote")
  )
    throw invalid();
  if (name === "clone" || name === "link" || name === "connectFolder") {
    const { method, taskId } = z
      .object({
        method: z.enum(["clone", "existing"]).optional(),
        taskId: z.uuid().optional(),
      })
      .parse(input);
    const progress = taskId ? tasks.get(taskId) : undefined;
    return connect(
      repo,
      name !== "clone" && method !== "clone",
      ({ loaded, total }) => {
        if (progress && total)
          progress.percent = Math.min(99, Math.floor((100 * loaded) / total));
      },
      signal,
    );
  }
  await recover(repo);
  await requireRepository(repo);
  const c = await checkout(repo, undefined, signal);
  const guard = z
    .object({
      expectedHeadSha: oid.nullish(),
      expectedBranch: branchName.optional(),
    })
    .parse(input);
  if (guard.expectedBranch && guard.expectedBranch !== c.branch)
    throw wrongBranch();
  if (!mergeCommands.has(name) || name === "merge" || name === "pull") {
    if (
      guard.expectedHeadSha !== undefined &&
      guard.expectedHeadSha !== c.headSha
    )
      throw stale();
  }
  if (
    name === "discard" ||
    name === "files.discard" ||
    name === "files.restore"
  ) {
    await requireIdle(c);
    const { path, revision } = z
      .object({ path: pathSchema, revision: z.string().optional() })
      .parse(input);
    if (revision !== undefined && (await read(c, path)).etag !== revision)
      throw changed();
  }
  if (delegated) return execute(repo, `local.${name}`, input, signal);
  if (name === "branches" || name === "listBranches") return listBranches(repo);
  if (name === "history") return history(c);
  if (name === "getPullDiff") return pullDiff(repo, input);
  if (name === "fetch") return fetchBranches(repo);
  if (name === "unlink" || name === "disconnectFolder") return disconnect(repo);
  if (!branchName.safeParse(c.branch).success) throw wrongBranch();
  if (mergeCommands.has(name)) {
    const result = await merge(c, name, input);
    if (
      includeConflicts &&
      result &&
      "mergeId" in result &&
      "files" in result
    ) {
      const conflicts = [];
      for (const path of result.files)
        conflicts.push(
          await merge(c, "readBaseMergeFile", {
            ...z.looseObject({}).parse(input),
            mergeId: result.mergeId,
            path,
          }),
        );
      return { ...result, conflicts };
    }
    return result;
  }
  await requireIdle(c);
  switch (name) {
    case "setCurrentIssue":
    case "clearCurrentIssue":
    case "switchBranch":
    case "createBranch":
      return switchBranch(c, name, input);
    case "cleanupMerged":
      return cleanupMerged(c, input);
    case "commit":
    case "commitAndPush":
    case "push":
      return commit(c, name, input);
    case "preparePullCommit":
    case "pushPullCommit":
    case "preparePrivatePullCommit":
    case "pushPrivatePullCommit":
      return publish(c, name, input, reserve);
    default:
      throw new LocalCommandError("not_found", "Unknown Git command.");
  }
}

// Called only by the trusted tablet command dispatcher. Identity, origin,
// filesystem and HTTP authorization come from the lease, never the payload.
export async function tabletGit(
  name: string,
  input: unknown,
  signal?: AbortSignal,
  reserve?: ReservePublication,
): Promise<unknown> {
  const command = name.replace(/^local\.(?:repo\.)?/, "");
  let id: string | undefined;
  try {
    signal?.throwIfAborted();
    const data = structuredClone(input);
    if (command === "cloneProgress" || command === "cancelClone") {
      const active = tasks.get(task.parse(data).taskId);
      if (command === "cloneProgress") return { percent: active?.percent };
      active?.controller.abort();
      return { cancelled: !!active };
    }
    const { projectId, branch } = address.parse(data);
    if (
      name === "local.repo.commitAndPush" &&
      (!branch || !assigned.test(branch) || branch.includes("--"))
    )
      throw wrongBranch();
    if (["connectFolder", "link", "clone"].includes(command)) {
      const { taskId } = task.partial().parse(data);
      if (taskId) {
        if (tasks.has(taskId)) throw invalid();
        id = taskId;
        const controller = new AbortController();
        tasks.set(id, { controller, percent: 0 });
        signal = signal
          ? AbortSignal.any([signal, controller.signal])
          : controller.signal;
      }
    }
    return await withTabletRepo(
      projectId,
      (repo) =>
        run(
          repo,
          command,
          data,
          signal,
          reserve,
          name === "local.repo.startBaseMerge",
        ),
      signal,
      command === "connectFolder"
        ? z
            .object({
              method: z.enum(["clone", "existing"]),
              grantId: z.string().min(1),
            })
            .optional()
            .parse(
              data && typeof data === "object" && "grantId" in data
                ? data
                : undefined,
            )
        : undefined,
    );
  } catch (error) {
    if (signal?.aborted) {
      if (id && tasks.get(id)?.controller.signal.aborted)
        throw new LocalCommandError("cancelled", "Clone cancelled.");
      signal.throwIfAborted();
    }
    if (error instanceof z.ZodError) throw invalid();
    if (errorCode(error) === "ENOSPC")
      throw new LocalCommandError(
        "storage_full",
        "Free up iPad storage and try again.",
      );
    if (error instanceof LocalCommandError && !/^E[A-Z]+$/.test(error.code))
      throw error;
    throw new LocalCommandError(
      "git_failed",
      "Could not complete this Git operation. Check the working copy and try again.",
    );
  } finally {
    if (id) tasks.delete(id);
  }
}
