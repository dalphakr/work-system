import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex } from "@noble/hashes/utils.js";
import { gitCommitSha } from "@work-system/protocol/git-ref";
import { z } from "zod";
import { digest, missing, pathSchema, stale, unsupported } from "./access.ts";
import {
  absolute,
  type Checkout,
  checkIgnored,
  inspect,
  type Stat,
  sourceOf,
  stamp,
  stat,
} from "./checkout.ts";
import { workingTree } from "./status.ts";

const tip = z.object({
  expectedWorkspaceId: z.string().min(1),
  expectedMemberId: z.string().min(1),
  expectedBranch: z.string().min(1),
  expectedHeadSha: gitCommitSha.nullable(),
});
const selection = z.object({
  revision: z.string().min(1),
  status: z.enum(["modified", "added", "renamed"]).optional(),
  originalPath: pathSchema.optional(),
});
export type Selection = z.infer<typeof selection>;

export function requireTip(c: Checkout, input: unknown) {
  const result = tip.safeParse(input);
  if (
    !result.success ||
    result.data.expectedHeadSha !== c.headSha ||
    result.data.expectedBranch !== c.branch ||
    result.data.expectedWorkspaceId !== c.repo.identity.workspaceId ||
    result.data.expectedMemberId !== c.repo.identity.memberId
  )
    throw stale();
  return { expectedBranch: c.branch, expectedHeadSha: c.headSha };
}

export function reviewed(c: Checkout, input: unknown) {
  requireTip(c, input);
  const review = selection.safeParse(input);
  if (!review.success) throw stale();
  return review.data;
}

// Use the same content-bound revision as local.files.read, including for files
// too large to preview. A rename or deletion need not load them all at once.
async function fileRevision(c: Checkout, path: string, info: Stat) {
  const hash = sha256.create();
  const source = sourceOf(c, path);
  const before = stamp(source, info);
  const fs = c.repo.fs.promises;
  const full = absolute(c.repo, path);
  const block = 512 * 1024;
  for (let offset = 0; offset < info.size; offset += block) {
    c.signal?.throwIfAborted();
    const length = Math.min(block, info.size - offset);
    const bytes =
      info.size <= block
        ? await fs.readFile(full)
        : await fs.readRange(full, offset, length);
    if (bytes.length !== length) throw stale();
    hash.update(bytes);
  }
  const end = await stat(c.repo, path);
  if (!end?.isFile() || before !== stamp(source, end)) throw stale();
  return digest([before, bytesToHex(hash.digest())]);
}

// A directory timestamp alone does not change when a child is edited in
// place. Include every descendant, even ignored files that would move too.
async function target(c: Checkout, path: string) {
  const root = await inspect(c.repo, path);
  if (!root) throw missing();
  await checkIgnored(c.repo, path, root.isDirectory());
  if (root.isFile())
    return { revision: await fileRevision(c, path, root), count: 0 };
  if (!root.isDirectory()) throw unsupported();
  const entries: string[] = [];
  const pending = [path];
  while (pending.length) {
    c.signal?.throwIfAborted();
    const folder = pending.pop();
    if (!folder) throw stale();
    const node = await stat(c.repo, folder);
    if (!node?.isDirectory() || node.isSymbolicLink()) throw stale();
    const source = sourceOf(c, folder);
    const before = stamp(source, node);
    entries.push(before);
    const names = await c.repo.fs.promises.readdir(absolute(c.repo, folder));
    for (const name of names.sort()) {
      const child = pathSchema.parse(`${folder}/${name}`);
      const info = await stat(c.repo, child);
      if (!info || info.isSymbolicLink()) throw stale();
      if (info.isDirectory()) pending.push(child);
      else if (info.isFile()) entries.push(await fileRevision(c, child, info));
      else throw unsupported();
    }
    const end = await stat(c.repo, folder);
    if (!end || stamp(source, end) !== before) throw stale();
  }
  return { revision: digest(entries), count: entries.length - 1 };
}

export async function review(c: Checkout, path: string, input: unknown) {
  const at = requireTip(c, input);
  const { action } = z
    .object({ action: z.enum(["discard-changes", "delete", "rename", "move"]) })
    .parse(input);
  const file = await target(c, path);
  if (action !== "discard-changes") return { ...at, ...file };
  const tree = await workingTree(c);
  const item = tree.changes.find((row) => row.path === path);
  if (!item || item.status === "deleted" || tree.staged.has(path))
    throw stale();
  return {
    ...at,
    ...file,
    status: item.status,
    originalPath: item.originalPath,
  };
}

export async function verifyRevision(
  c: Checkout,
  path: string,
  revision: string,
) {
  if ((await target(c, path)).revision !== revision) throw stale();
  c.signal?.throwIfAborted();
}
