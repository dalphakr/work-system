import { reservePrivatePullPublication } from "@work-system/protocol/private-pull-publication";
import git from "isomorphic-git";
import { z } from "zod";
import { LocalCommandError } from "../../../features/local/client.ts";
import { digest, pathSchema, scopeOf, stale } from "../../files/access.ts";
import type { Checkout } from "../../files/checkout.ts";
import { workingTree } from "../../files/status.ts";
import { assigned } from "./branches.ts";
import { push } from "./network.ts";
import { apply, type Metadata, readRecord, refPath } from "./transaction.ts";
import {
  branchName,
  commitObject,
  dirty,
  indexBytes,
  oid,
  snapshot,
  validateTree,
  workEntry,
  wrongBranch,
} from "./tree.ts";

const selection = z.object({
  branch: branchName,
  paths: z.array(pathSchema).max(5000),
  message: z
    .string()
    .trim()
    .min(1)
    .max(500)
    .refine((m) => !m.includes("\0")),
});
type Selection = z.infer<typeof selection>;
const required = () =>
  new LocalCommandError(
    "commit_required",
    "Prepare the commit on this iPad first.",
  );
const attempt = z.object({
  branch: branchName,
  sha: oid,
  selection: z.string(),
  scope: z.string(),
  private: z.boolean(),
  pushed: z.boolean(),
  publicationId: z.string().optional(),
});
export type ReservePublication = (
  request: Omit<
    z.input<typeof reservePrivatePullPublication.input>,
    "deviceId" | "deviceKey"
  >,
  signal?: AbortSignal,
) => Promise<unknown>;

async function prepare(
  c: Checkout,
  { branch, paths, message }: Selection,
  metadata: Metadata,
) {
  if (c.branch !== branch) throw wrongBranch();
  if (!paths.length) {
    if (!c.headSha) throw required();
    return c.headSha;
  }
  const work = await workingTree(c);
  const changes = new Map(work.changes.map((item) => [item.path, item]));
  const selected = new Set(paths);
  for (const path of paths) {
    const item = changes.get(path);
    if (!item) throw stale();
    if (item.originalPath) selected.add(item.originalPath);
  }
  const files = await snapshot(c.repo, c.headSha);
  for (const path of selected) {
    if (work.staged.has(path)) throw dirty();
    const value = await workEntry(c.repo, path, true);
    if (value) files.set(path, value);
    else files.delete(path);
  }
  const sha = await commitObject(c, files, message);
  // Keep unrelated staged changes in the index, outside the new commit.
  if (work.staged.size) {
    for (const path of work.staged) files.delete(path);
    await git.walk({
      fs: c.repo.fs,
      dir: c.repo.dir,
      trees: [git.STAGE()],
      async map(path, [entry]) {
        if (!work.staged.has(path) || !entry || (await entry.type()) === "tree")
          return;
        const mode = await entry.mode();
        if (mode !== 0o100644 && mode !== 0o100755) throw dirty();
        files.set(path, {
          oid: await entry.oid(),
          mode: mode === 0o100755 ? "100755" : "100644",
        });
      },
    });
    validateTree(files);
  }
  metadata.set(".git/index", indexBytes(files));
  metadata.set(refPath(branch), `${sha}\n`);
  return sha;
}

export async function commit(c: Checkout, name: string, input: unknown) {
  const { branch } = selection.pick({ branch: true }).parse(input);
  if (c.branch !== branch) throw wrongBranch();
  let sha = c.headSha;
  if (name !== "push") {
    const data = selection.parse(input);
    if (!data.paths.length && name === "commit") throw stale();
    const metadata: Metadata = new Map();
    sha = await prepare(c, data, metadata);
    if (metadata.size) await apply(c.repo, metadata);
  }
  if (!sha) throw required();
  return name === "commit" ? { branch, sha } : push(c.repo, branch, sha);
}

export async function publish(
  c: Checkout,
  name: string,
  input: unknown,
  reserve?: ReservePublication,
) {
  const { threadId, expectedMemberId, dataTargets, draft } = z
    .object({
      threadId: z.string().min(1).max(250),
      expectedMemberId: z.string().min(1),
      dataTargets: z.array(z.uuidv7()).default([]),
      draft: z.boolean().optional(),
    })
    .parse(input);
  const { repo, branch } = c;
  if (
    branch === repo.identity.defaultBranch ||
    !assigned.test(branch) ||
    branch.includes("--")
  )
    throw wrongBranch();
  const isPrivate = name.includes("Private");
  const requested = name.startsWith("prepare")
    ? selection.parse(input)
    : undefined;
  const scope = scopeOf(repo.identity);
  const path = `.git/work-system-publish-${digest([threadId])}`;
  const prior = await readRecord(repo, path, attempt);
  if (!prior && !requested) throw required();
  if (
    (prior && prior.branch !== branch) ||
    (requested && requested.branch !== branch)
  )
    throw wrongBranch();
  const key =
    requested &&
    digest([branch, [...new Set(requested.paths)].sort(), requested.message]);
  if (
    prior &&
    (prior.scope !== scope ||
      prior.private !== isPrivate ||
      (key && prior.selection !== key) ||
      (!prior.pushed && prior.sha !== c.headSha))
  )
    throw stale();
  let publicationId: string | undefined;
  if (isPrivate) {
    if (!reserve)
      throw new LocalCommandError(
        "account_required",
        "Connect this device to publish the private pull request.",
      );
    if (requested && !prior) {
      const { changes, staged } = await workingTree(c);
      const dirtyPaths = new Set(changes.map((item) => item.path));
      if (
        requested.paths.some(
          (path) => !dirtyPaths.has(path) || staged.has(path),
        )
      )
        throw stale();
    }
    const result = reservePrivatePullPublication.output.parse(
      await reserve(
        {
          projectId: repo.identity.projectId,
          threadId,
          branch,
          paths: requested?.paths,
          dataTargets,
          draft,
        },
        c.signal,
      ),
    );
    if (
      (result.published && !prior?.pushed) ||
      (prior && prior.publicationId !== result.publicationId)
    )
      throw stale();
    publicationId = result.publicationId;
  }
  if (expectedMemberId !== repo.identity.memberId) throw stale();
  if (requested && key && !prior) {
    const metadata: Metadata = new Map();
    const sha = await prepare(c, requested, metadata);
    metadata.set(
      path,
      JSON.stringify({
        branch,
        sha,
        selection: key,
        scope,
        private: isPrivate,
        pushed: false,
        publicationId,
      }),
    );
    await apply(repo, metadata);
    return { branch, sha, publicationId };
  }
  if (!prior) throw required();
  if (!requested && !prior.pushed) {
    await push(repo, branch, prior.sha);
    await apply(
      repo,
      new Map([[path, JSON.stringify({ ...prior, pushed: true })]]),
    );
  }
  return { branch, sha: prior.sha, publicationId };
}
