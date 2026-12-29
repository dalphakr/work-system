import { z } from "zod";
import { LocalCommandError } from "../../features/local/client.ts";
import { createUuid } from "../../uuid.ts";
import {
  changed,
  exists,
  invalid,
  missing,
  pathSchema,
  type Repo,
  readOnly,
  stale,
  unsupported,
} from "./access.ts";
import {
  absolute,
  type Checkout,
  checkIgnored,
  checkout,
  etag,
  inspect,
  limit,
  pinned,
  read,
  sourceOf,
  stamp,
  stat,
} from "./checkout.ts";
import {
  requireTip,
  reviewed,
  type Selection,
  verifyRevision,
} from "./review.ts";
import { workingTree } from "./status.ts";

export const batch = z
  .array(
    z.strictObject({
      path: pathSchema,
      bytes: z.instanceof(Uint8Array),
      ifMatch: z.string().min(1).nullable(),
    }),
  )
  .min(1);
export type Write = { path: string; bytes: Uint8Array; ifMatch: string | null };

async function validate(c: Checkout, op: Write) {
  const info = await inspect(c.repo, op.path);
  if (op.ifMatch === null) {
    if (info) throw exists();
    await checkIgnored(c.repo, op.path);
    return null;
  }
  if (!info?.isFile()) throw changed();
  const current = await read(c, op.path);
  if (current.etag !== op.ifMatch) throw changed();
  return { bytes: current.bytes, mode: info.mode & 0o777 };
}

async function cleanupFolders(repo: Repo, created: string[]) {
  for (const path of created.reverse())
    await repo.fs.promises.rmdir(absolute(repo, path)).catch(() => {});
}

async function confirm(c: Checkout) {
  c.signal?.throwIfAborted();
  if (!c.repo.writable) throw readOnly();
  const actual = await checkout(c.repo, c.branch, c.signal);
  if (actual.headSha !== c.headSha) throw stale();
}

// The shared repository lock covers preflight through installation and rollback.
// Prepare all files in the same volume, outside the working tree. Install the
// first (document) entry last, after its referenced assets are in place.
export async function save(c: Checkout, files: Write[], restoreMode?: number) {
  if (!c.repo.writable) throw readOnly();
  const { repo } = c;
  const fs = repo.fs.promises;
  const seen = new Set<string>();
  const created: string[] = [];
  const temps = new Set<string>();
  const prepared = [];
  const installed: { target: string; backup?: string }[] = [];
  const results = [];
  const temp = () => absolute(repo, `.git/work-system-${createUuid()}.tmp`);
  try {
    for (const file of files) {
      c.signal?.throwIfAborted();
      const key = file.path.normalize("NFC").toLowerCase();
      if (seen.has(key)) throw invalid();
      seen.add(key);
      if (file.bytes.length > limit(file.path))
        throw new LocalCommandError(
          "too_large",
          "This file is too large to save.",
        );
      const prior = await validate(c, file);
      const mode = restoreMode ?? prior?.mode ?? 0o644;
      const target = absolute(repo, file.path);
      const next = temp();
      temps.add(next);
      await fs.writeFile(next, file.bytes, { mode });
      let backup: string | undefined;
      if (prior && files.length > 1) {
        backup = temp();
        temps.add(backup);
        await fs.writeFile(backup, prior.bytes, { mode: prior.mode });
      }
      prepared.push({ target, next, backup, file });
    }
    for (const { file } of prepared) await inspect(repo, file.path, created);
    await confirm(c);
    for (const { target, next, backup, file } of prepared.reverse()) {
      await validate(c, file);
      c.signal?.throwIfAborted();
      await fs.rename(next, target, file.ifMatch === null);
      temps.delete(next);
      installed.push({ target, backup });
      const info = await stat(repo, file.path);
      if (!info?.isFile()) throw changed();
      const version = stamp(sourceOf(c, file.path), info);
      results.push({ path: file.path, etag: etag(version, file.bytes) });
    }
    return results.reverse();
  } catch (error) {
    let incomplete = false;
    for (const { target, backup } of installed.reverse()) {
      if (backup) temps.delete(backup);
      try {
        if (backup) await fs.rename(backup, target);
        else if (files.length > 1) await fs.unlink(target);
      } catch {
        incomplete = true;
      }
    }
    await cleanupFolders(repo, created);
    if (incomplete)
      throw new LocalCommandError(
        "conflict",
        "The file operation was interrupted. Check the working copy before retrying.",
      );
    throw error;
  } finally {
    for (const path of temps) await fs.unlink(path).catch(() => {});
  }
}

async function trash(c: Checkout, path: string, revision: string) {
  const { repo } = c;
  const fs = repo.fs.promises;
  const base = ".git/work-system-trash";
  const info = await stat(repo, base);
  if (!info) await fs.mkdir(absolute(repo, base));
  else if (!info.isDirectory() || info.isSymbolicLink()) throw invalid();
  const created: string[] = [];
  let folder = base;
  try {
    for (const part of [createUuid(), ...path.split("/").slice(0, -1)]) {
      folder += `/${part}`;
      await fs.mkdir(absolute(repo, folder));
      created.push(folder);
    }
    await confirm(c);
    await verifyRevision(c, path, revision);
    await fs.rename(
      absolute(repo, path),
      absolute(repo, `${folder}/${path.split("/").at(-1)}`),
      true,
    );
  } catch (error) {
    await cleanupFolders(repo, created);
    throw error;
  }
}

async function discard(
  c: Checkout,
  path: string,
  restore: boolean,
  selection?: Selection,
  gitRevision?: string,
) {
  const { changes, staged } = await workingTree(c);
  const item = changes.find((row) => row.path === path);
  if (
    !item ||
    (restore && item.status !== "deleted") ||
    (selection &&
      (item.status !== selection.status ||
        item.originalPath !== selection.originalPath)) ||
    staged.has(path) ||
    (item.originalPath && staged.has(item.originalPath))
  )
    throw stale();
  const revision =
    selection?.revision ??
    gitRevision ??
    (item.status !== "deleted" ? (await read(c, path)).etag : undefined);
  if (item.status === "added") {
    if (!revision) throw stale();
    await trash(c, path, revision);
  } else {
    if (!c.headSha) throw stale();
    const target = item.originalPath ?? path;
    const { bytes, mode } = await pinned(c.repo, target, c.headSha);
    if (item.originalPath && revision) await verifyRevision(c, path, revision);
    const ifMatch = item.status === "modified" ? revision : null;
    if (ifMatch === undefined) throw stale();
    await save(
      c,
      [{ path: target, bytes, ifMatch }],
      mode === "100755" ? 0o755 : 0o644,
    );
    if (item.originalPath && revision) await trash(c, path, revision);
  }
  return { path };
}

export async function fileOperation(
  c: Checkout,
  name: string,
  path: string,
  input: unknown,
) {
  const { repo } = c;
  const fs = repo.fs.promises;
  // The repository screen has its own saved selection and Git command.
  if (name === "local.discard") {
    const { revision } = z
      .object({ revision: z.string().min(1).optional() })
      .parse(input);
    return discard(c, path, false, undefined, revision);
  }
  if (name === "local.files.restore") {
    requireTip(c, input);
    return discard(c, path, true);
  }
  if (name === "local.files.discard")
    return discard(c, path, false, reviewed(c, input));
  if (name === "local.files.mkdir") {
    const created: string[] = [];
    try {
      if (await inspect(repo, path, created)) throw exists();
      await checkIgnored(repo, path, true);
      await confirm(c);
      await fs.mkdir(absolute(repo, path));
      return { path };
    } catch (error) {
      await cleanupFolders(repo, created);
      throw error;
    }
  }
  const info = await inspect(repo, path);
  if (!info) throw missing();
  if (!info.isFile() && !info.isDirectory()) throw unsupported();
  await checkIgnored(repo, path, info.isDirectory());
  if (name === "local.files.itemCount") {
    const dirs = info.isDirectory() ? [path] : [];
    let count = 0;
    for (let dir = dirs.pop(); dir; dir = dirs.pop()) {
      c.signal?.throwIfAborted();
      for (const child of await fs.readdir(absolute(repo, dir))) {
        const current = pathSchema.parse(`${dir}/${child}`);
        const entry = await stat(repo, current);
        if (entry?.isDirectory() && !entry.isSymbolicLink()) dirs.push(current);
        count++;
      }
    }
    return { count };
  }
  if (name === "local.files.trash") {
    await trash(c, path, reviewed(c, input).revision);
    return { path };
  }
  if (name !== "local.files.move") throw invalid();
  const { revision } = reviewed(c, input);
  const { to } = z.object({ to: pathSchema }).parse(input);
  if (to.startsWith(`${path}/`))
    throw new LocalCommandError(
      "invalid_path",
      "Cannot move a folder into itself.",
    );
  if (await inspect(repo, to)) throw exists();
  const slash = to.lastIndexOf("/");
  if (slash >= 0 && !(await inspect(repo, to.slice(0, slash)))?.isDirectory())
    throw missing();
  await checkIgnored(repo, to, info.isDirectory());
  await confirm(c);
  await verifyRevision(c, path, revision);
  await fs.rename(absolute(repo, path), absolute(repo, to), true);
  return { path: to, originalPath: path };
}
