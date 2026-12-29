import { sha1 } from "@noble/hashes/legacy.js";
import { bytesToHex } from "@noble/hashes/utils.js";
import git, { type ProgressCallback } from "isomorphic-git";
import { z } from "zod";
import { LocalCommandError } from "../../../features/local/client.ts";
import { createUuid } from "../../../uuid.ts";
import { errorCode, stale } from "../../files/access.ts";
import { checkout, refSha } from "../../files/checkout.ts";
import { remoteUrl } from "../disk.ts";
import { type Repo, requireRepository } from "../index.ts";
import {
  apply,
  type Metadata,
  moveBranch,
  removeScratch,
} from "./transaction.ts";
import {
  alias,
  branchName,
  indexBytes,
  oid,
  snapshot,
  unsafe,
  wrongBranch,
} from "./tree.ts";

export const mismatch = () =>
  new LocalCommandError(
    "wrong_repository",
    "This checkout does not match the project repository.",
  );
const remotePrefix = "refs/remotes/origin/";
export const remoteTip = (repo: Repo, branch: string) =>
  refSha(repo, remotePrefix + branchName.parse(branch));
export function verifyTarget(repo: Repo, input: unknown) {
  const request = z
    .object({
      repository: z.string().optional(),
      defaultBranch: z.string().optional(),
      projectPath: z.literal("").optional(),
    })
    .parse(input);
  const { repository, defaultBranch } = repo.identity;
  if (
    !/^[a-z0-9][a-z0-9-]*\/[a-z0-9._-]+$/i.test(repository) ||
    [".", ".."].includes(repository.split("/")[1] ?? "") ||
    (request.repository !== undefined &&
      request.repository.toLowerCase() !== repository.toLowerCase()) ||
    (request.defaultBranch !== undefined &&
      request.defaultBranch !== defaultBranch)
  )
    throw mismatch();
  branchName.parse(defaultBranch);
}
async function networkFailure(error: unknown, push = false): Promise<never> {
  if (
    error instanceof LocalCommandError &&
    [
      "forbidden",
      "account_required",
      "github_connection_required",
      "github_account_required",
      "github_account_missing",
      "github_account_expired",
      "github_authorization_failed",
      "wrong_account",
      "cancelled",
      "storage_full",
      "unsafe_tree",
      "pull_request_changed",
      "wrong_repository",
      "changes_changed",
    ].includes(error.code)
  )
    throw new LocalCommandError(
      error.code,
      "Check your project and GitHub access and try again.",
    );
  if (errorCode(error) === "PushRejectedError")
    throw new LocalCommandError(
      "non_fast_forward",
      "Fetch and merge the remote changes before pushing. Your local commit is saved.",
    );
  if (errorCode(error) === "ENOSPC") throw error;
  throw new LocalCommandError(
    push ? "push_failed" : "fetch_failed",
    push
      ? "Could not confirm the push. Your local commit is saved. Fetch and check the branch before retrying."
      : "Could not fetch the repository. Check your connection and GitHub access.",
  );
}

async function auditRemote(repo: Repo) {
  const { fs, dir } = repo;
  const config = (path: string) => git.getConfigAll({ fs, dir, path });
  const [urls, push, fetch, proxy] = await Promise.all([
    config("remote.origin.url"),
    config("remote.origin.pushurl"),
    config("remote.origin.fetch"),
    config("http.corsProxy"),
  ]);
  if (
    urls.length !== 1 ||
    urls[0] !== remoteUrl(repo.identity) ||
    push.length ||
    proxy.length ||
    fetch.length !== 1 ||
    fetch[0] !== "+refs/heads/*:refs/remotes/origin/*"
  )
    throw mismatch();
}

export async function listBranches(repo: Repo) {
  const { fs, dir } = repo;
  const local = await git.listBranches({ fs, dir });
  const remote = (await git.listBranches({ fs, dir, remote: "origin" })).filter(
    (name) => name !== "HEAD",
  );
  const { branch, headSha } = await checkout(repo);
  return {
    branch,
    headSha,
    defaultBranch: repo.identity.defaultBranch,
    local,
    remote,
  };
}

// isomorphic-git writes remote refs before it finishes indexing a pack.
// Delay publishing those refs until the pack and advertised commits exist.
export async function fetchBranches(repo: Repo, onProgress?: ProgressCallback) {
  await auditRemote(repo);
  const { dir, http } = repo;
  const disk = repo.fs.promises;
  const updates: Metadata = new Map();
  const prefix = `${dir}/.git/`;
  const refs = prefix + remotePrefix;
  const names = new Map<string, string>();
  const fs = {
    promises: {
      ...disk,
      async writeFile(path: string, data: string | Uint8Array) {
        if (path.startsWith(refs)) {
          const name = path.slice(refs.length);
          if (name !== "HEAD") branchName.parse(name);
          const key = alias(name);
          if (names.has(key) && names.get(key) !== name) throw unsafe();
          names.set(key, name);
          const value = (
            typeof data === "string" ? data : new TextDecoder().decode(data)
          ).trimEnd();
          if (name === "HEAD" && value.startsWith(`ref: ${remotePrefix}`))
            branchName.parse(value.slice(5 + remotePrefix.length));
          else oid.parse(value);
          updates.set(`.git/${remotePrefix}${name}`, `${value}\n`);
          return;
        }
        const pack = /^objects\/pack\/pack-([0-9a-f]{40})\.(pack|idx)$/.exec(
          path.slice(prefix.length),
        );
        if (
          !path.startsWith(prefix) ||
          !pack ||
          typeof data === "string" ||
          data.length < 20
        )
          throw mismatch();
        const checksum = bytesToHex(sha1(data.subarray(0, -20)));
        if (
          checksum !== bytesToHex(data.subarray(-20)) ||
          (pack[2] === "pack" && pack[1] !== checksum)
        )
          throw stale();
        await disk.writeFile(path, data);
      },
      async unlink(path: string) {
        if (path !== `${prefix}shallow`) throw mismatch();
        return disk.unlink(path);
      },
      async rmdir(): Promise<never> {
        throw mismatch();
      },
    },
  };
  const existing = await git.listBranches({
    fs: repo.fs,
    dir,
    remote: "origin",
  });
  const result = await git
    .fetch({
      dir,
      fs,
      http,
      url: remoteUrl(repo.identity),
      remote: "origin",
      remoteRef: `refs/heads/${repo.identity.defaultBranch}`,
      singleBranch: false,
      tags: false,
      onProgress,
    })
    .catch((error) => networkFailure(error));
  if (existing.length && !result.fetchHead)
    throw new LocalCommandError(
      "fetch_failed",
      "The remote did not advertise a default branch.",
    );
  const cache = {};
  for (const [path, value] of updates) {
    if (typeof value !== "string" || value.startsWith("ref: ")) continue;
    const id = value.trim();
    if ((await refSha(repo, path.slice(5))) === id) updates.delete(path);
    else await git.readCommit({ fs: repo.fs, dir, oid: id, cache });
  }
  for (const name of existing) {
    if (!names.has(alias(name)))
      updates.set(`.git/${remotePrefix}${name}`, null);
    else if (names.get(alias(name)) !== name) throw unsafe();
  }
  if (updates.size) await apply(repo, updates);
  return { fetched: true, headSha: result.fetchHead };
}

async function exists(repo: Repo, path: string) {
  try {
    await repo.fs.promises.lstat(path);
    return true;
  } catch (error) {
    if (errorCode(error) === "ENOENT") return false;
    throw error;
  }
}
const parked = "/disconnected";
export async function connect(
  repo: Repo,
  existing: boolean,
  onProgress?: ProgressCallback,
  signal?: AbortSignal,
) {
  const { dir, fs } = repo;
  const disk = fs.promises;
  if (await exists(repo, dir)) {
    if (!existing)
      throw new LocalCommandError(
        "already_connected",
        "This iPad already has a working copy.",
      );
    await requireRepository(repo);
  } else if (existing) {
    await requireRepository({ ...repo, dir: parked });
    await disk.rename(parked, dir, true);
  } else {
    if (await exists(repo, parked))
      throw new LocalCommandError(
        "already_exists",
        "Reconnect the existing working copy to keep your edits.",
      );
    const stage = { ...repo, dir: `/clone-${createUuid()}` };
    const branch = repo.identity.defaultBranch;
    await disk.mkdir(stage.dir);
    try {
      // Explicit clone phases keep even the initial checkout behind validation.
      await git.init({ fs, dir: stage.dir, defaultBranch: branch });
      await git.addRemote({
        fs,
        dir: stage.dir,
        remote: "origin",
        url: remoteUrl(repo.identity),
      });
      const fetched = await fetchBranches(stage, onProgress);
      const sha = await remoteTip(stage, branch);
      if (fetched.headSha !== sha) throw mismatch();
      if (sha) {
        const files = await snapshot(stage, sha);
        const metadata = moveBranch(branch, sha);
        metadata.set(".git/index", indexBytes(files));
        await apply(stage, metadata, new Map(), files);
        if ((await checkout(stage, branch)).headSha !== sha) throw stale();
      }
      await requireRepository(stage);
      signal?.throwIfAborted();
      await disk.rename(stage.dir, dir, true);
    } catch (error) {
      await removeScratch(repo, stage.dir).catch(() => {});
      throw error;
    }
  }
  return { connected: true };
}
export async function disconnect(repo: Repo) {
  await repo.fs.promises.rename(repo.dir, parked, true);
  return { connected: false };
}
export async function push(
  repo: Repo,
  branch: string,
  sha: string,
  expectedRemote?: string,
) {
  await auditRemote(repo);
  const { fs, dir, http } = repo;
  const ref = `refs/heads/${branchName.parse(branch)}`;
  const url = remoteUrl(repo.identity);
  if ((await checkout(repo, branch)).headSha !== sha) throw wrongBranch();
  await git
    .push({
      fs,
      dir,
      http,
      remote: "origin",
      ref,
      remoteRef: ref,
      url,
      force: false,
      onPrePush(info) {
        if (
          info.url !== url ||
          info.localRef.ref !== ref ||
          info.localRef.oid !== sha ||
          info.remoteRef.ref !== ref
        )
          throw mismatch();
        if (expectedRemote && info.remoteRef.oid !== expectedRemote)
          throw new LocalCommandError(
            "pull_request_changed",
            "Refresh the pull request and try again.",
          );
        return true;
      },
    })
    .catch((error) => networkFailure(error, true));
  return { branch, sha };
}
