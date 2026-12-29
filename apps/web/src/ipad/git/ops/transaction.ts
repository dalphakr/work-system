import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex } from "@noble/hashes/utils.js";
import { z } from "zod";
import { LocalCommandError } from "../../../features/local/client.ts";
import { createUuid } from "../../../uuid.ts";
import { stale, text } from "../../files/access.ts";
import { absolute, stat } from "../../files/checkout.ts";
import type { Repo } from "../index.ts";
import {
  bytes,
  checkPath,
  same,
  type Tree,
  unsafe,
  validateTree,
  workEntry,
} from "./tree.ts";

const pending = ".git/work-system-pending";
const journal = z.object({
  id: z.uuid(),
  files: z.array(
    z.object({
      path: z.string(),
      existed: z.boolean(),
      after: z.string().nullable(),
    }),
  ),
});
type Journal = z.infer<typeof journal>;
export type Metadata = Map<string, string | Uint8Array | null>;
export const refPath = (branch: string) => `.git/refs/heads/${branch}`;
export function moveBranch(branch: string, sha: string): Metadata {
  return new Map([
    [refPath(branch), `${sha}\n`],
    [".git/HEAD", `ref: refs/heads/${branch}\n`],
  ]);
}

function safeTarget(path: string) {
  if (path.startsWith(".git/")) {
    if (
      !/^\.git\/(?:HEAD|index|MERGE_HEAD|MERGE_MSG|refs\/(?:heads|remotes\/origin)\/.+|work-system-[a-z0-9-]+)$/.test(
        path,
      ) ||
      path === pending
    )
      throw unsafe();
    checkPath(path.slice(5));
  } else checkPath(path);
}
export async function readRecord<T>(
  repo: Repo,
  path: string,
  schema: z.ZodType<T>,
) {
  if (!(await stat(repo, path))) return;
  const json = await repo.fs.promises.readFile(absolute(repo, path));
  return schema.parse(JSON.parse(new TextDecoder().decode(json)));
}
async function parents(repo: Repo, path: string) {
  let prefix = "";
  for (const part of path.split("/").slice(0, -1)) {
    prefix = prefix ? `${prefix}/${part}` : part;
    const entry = await stat(repo, prefix);
    if (!entry) await repo.fs.promises.mkdir(absolute(repo, prefix));
    else if (!entry.isDirectory() || entry.isSymbolicLink()) throw unsafe();
  }
}

export async function removeScratch(repo: Repo, path: string) {
  const fs = repo.fs.promises;
  const info = await fs.lstat(path);
  if (info.isDirectory() && !info.isSymbolicLink()) {
    for (const part of await fs.readdir(path)) {
      if (
        part === "." ||
        part === ".." ||
        part.includes("/") ||
        part.includes("\\")
      )
        throw unsafe();
      await removeScratch(repo, `${path}/${part}`);
    }
    await fs.rmdir(path);
  } else await fs.unlink(path);
}

const scratch = (id: string) => `.git/work-system-txn-${id}`;
const fingerprint = (data: Uint8Array) => bytesToHex(sha256(data));

// The native bridge offers individual atomic renames. Keep the old files
// intact until the last ref, index and receipt are installed. An interrupted
// transition can be rolled back with the next lease, without a hard reset.
export async function recover(repo: Repo) {
  const saved = await readRecord(repo, pending, journal);
  if (!saved) return;
  const fs = repo.fs.promises;
  const folder = scratch(saved.id);
  for (const [i, { path, existed, after }] of [
    ...saved.files.entries(),
  ].reverse()) {
    safeTarget(path);
    const backup = `${folder}/old-${i}`;
    const file = absolute(repo, path);
    if (existed && !(await stat(repo, backup))) continue;
    if (!existed && (await stat(repo, `${folder}/new-${i}`))) continue;
    if (await stat(repo, path)) {
      if (!after || fingerprint(await fs.readFile(file)) !== after)
        throw new LocalCommandError(
          "recovery_required",
          "A file changed during an interrupted checkout. Both versions have been kept.",
        );
      await fs.unlink(file);
    }
    if (existed) await fs.rename(absolute(repo, backup), file, true);
  }
  await fs.unlink(absolute(repo, pending));
  await removeScratch(repo, absolute(repo, folder)).catch(() => {});
}

export async function apply(
  repo: Repo,
  metadata: Metadata,
  before?: Tree,
  after?: Tree,
) {
  const fs = repo.fs.promises;
  const id = createUuid();
  const folder = scratch(id);
  const dir = absolute(repo, folder);
  const log: Journal = { id, files: [] };
  if (after) validateTree(after);
  const prepare = async (
    path: string,
    value: Uint8Array | null,
    mode?: number,
  ) => {
    safeTarget(path);
    const old = await stat(repo, path);
    if (old && (!old.isFile() || old.isSymbolicLink())) throw unsafe();
    if (value) {
      await parents(repo, path);
      await fs.writeFile(`${dir}/new-${log.files.length}`, value, {
        mode,
        flag: "wx",
      });
    }
    log.files.push({
      path,
      existed: !!old,
      after: value ? fingerprint(value) : null,
    });
  };
  await fs.mkdir(dir);
  let installed = false;
  try {
    if (before && after) {
      const cache = {};
      for (const path of new Set([...before.keys(), ...after.keys()])) {
        const old = before.get(path),
          next = after.get(path);
        if (same(old, next)) continue;
        // This includes ignored files and paths missing from the Git index.
        if (!same(old, await workEntry(repo, path))) throw stale();
        await prepare(
          path,
          next ? await bytes(repo, next, cache) : null,
          next?.mode === "100755" ? 0o755 : 0o644,
        );
      }
    }
    for (const [path, value] of metadata)
      await prepare(
        path,
        typeof value === "string" ? text.encode(value) : value,
      );
    await fs.writeFile(absolute(repo, pending), JSON.stringify(log), {
      flag: "wx",
    });
    installed = true;
    for (const [i, item] of log.files.entries()) {
      const file = absolute(repo, item.path);
      if (item.existed) await fs.rename(file, `${dir}/old-${i}`, true);
      if (item.after) await fs.rename(`${dir}/new-${i}`, file, true);
    }
    await fs.unlink(absolute(repo, pending));
    installed = false;
  } catch (error) {
    if (installed) await recover(repo);
    throw error;
  } finally {
    if (!installed && !(await stat(repo, pending).catch(() => true)))
      await removeScratch(repo, dir).catch(() => {});
  }
}
