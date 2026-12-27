import { createHash, randomUUID } from "node:crypto";
import {
  link,
  lstat,
  mkdir,
  open,
  realpath,
  rename,
  rm,
  rmdir,
  unlink,
} from "node:fs/promises";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { verifyWritableFile } from "../file-operations.ts";
import { LocalError } from "../http.ts";
import { hash } from "../projects.ts";
import {
  fileStamp,
  forbidden,
  missing,
  openRegular,
  type PluginFileScope,
  type ReceivedSave,
} from "./file-scope.ts";

export type Target = Awaited<ReturnType<PluginFileScope["verify"]>>;
export const conflict = () =>
  new LocalError("conflict", "The file or its source changed.", 409);
const SQLITE_HEADER = Buffer.from("SQLite format 3\0", "ascii");
function isSqliteBytes(bytes: Buffer | null | undefined) {
  return Boolean(
    bytes &&
      bytes.length >= SQLITE_HEADER.length &&
      bytes.subarray(0, SQLITE_HEADER.length).equals(SQLITE_HEADER),
  );
}
export function absent(error: unknown) {
  return error instanceof Error && "code" in error && error.code === "ENOENT";
}
export const contentEtag = (target: Target, digest: string) =>
  hash(JSON.stringify([target.source, target.grant.filePath, digest]));
const revision = (target: Target, bytes: Buffer) =>
  contentEtag(target, hash(bytes));

export type Observation = { stamp: string; etag: string };

async function present(target: Target) {
  // An absent ancestor counts as deletion only inside the verified working copy.
  let path = target.root;
  for (const part of target.grant.filePath.split("/")) {
    path = join(path, part);
    const info = await lstat(path).catch((error) => {
      if (absent(error)) return null;
      throw missing();
    });
    if (!info) return false;
    if (info.isSymbolicLink() || (path !== target.path && !info.isDirectory()))
      throw missing();
  }
  return true;
}

// Recheck the path after the server round trip. Never publish bytes from
// a descriptor that was replaced or edited while permission was in flight.
export async function confirmSnapshot(
  target: Target,
  stamp: string | undefined,
) {
  if (!(await present(target))) {
    if (stamp !== undefined) throw conflict();
    return;
  }
  if (stamp === undefined) throw conflict();
  const current = await openRegular(target.path);
  await current.file.close();
  if (current.stamp !== stamp) throw conflict();
}

export async function observeFile(
  target: Target,
  previous: Observation,
  signal: AbortSignal,
): Promise<Observation | null> {
  if (!(await present(target))) return null;
  const { file, stamp, size } = await openRegular(target.path);
  try {
    if (stamp === previous.stamp) return previous;
    const digest = createHash("sha256");
    const chunk = Buffer.allocUnsafe(64 * 1024);
    let remaining = size;
    while (remaining > 0) {
      signal.throwIfAborted();
      const { bytesRead } = await file.read(
        chunk,
        0,
        Math.min(chunk.length, remaining),
      );
      if (!bytesRead) throw conflict();
      digest.update(chunk.subarray(0, bytesRead));
      remaining -= bytesRead;
    }
    if (fileStamp(await lstat(target.path, { bigint: true })) !== stamp)
      throw conflict();
    return { stamp, etag: contentEtag(target, digest.digest("hex")) };
  } finally {
    await file.close();
  }
}

export async function snapshot(target: Target, limit?: number) {
  const info = await lstat(target.path).catch((error) => {
    if (absent(error)) return null;
    throw error;
  });
  if (!info) return null;
  const { file, stamp, size } = await openRegular(target.path);
  try {
    let bytes: Buffer;
    if (limit === undefined) bytes = await file.readFile();
    else {
      if (size > limit)
        throw new LocalError(
          "too_large",
          "Document exceeds the preview limit.",
          413,
        );
      bytes = Buffer.allocUnsafe(size);
      for (let offset = 0; offset < size; ) {
        const { bytesRead } = await file.read(
          bytes,
          offset,
          size - offset,
          offset,
        );
        if (!bytesRead) throw conflict();
        offset += bytesRead;
      }
    }
    const stat = await file.stat({ bigint: true });
    if (fileStamp(stat) !== stamp) throw conflict();
    return {
      bytes,
      etag: revision(target, bytes),
      stamp,
      mode: info.mode & 0o777,
    };
  } finally {
    await file.close();
  }
}

async function sameParent(path: string) {
  const parent = dirname(path);
  if ((await realpath(parent)) !== parent) throw missing();
}
async function parents(target: Target, created: string[]) {
  let folder = target.root;
  for (const part of target.grant.filePath.split("/").slice(0, -1)) {
    folder = join(folder, part);
    try {
      await mkdir(folder);
      created.push(folder);
    } catch (error) {
      if (
        !(error instanceof Error && "code" in error && error.code === "EEXIST")
      )
        throw error;
    }
    if (
      (await realpath(folder)) !== folder ||
      !(await lstat(folder)).isDirectory()
    )
      throw missing();
  }
}

async function stage(path: string, bytes: Buffer, mode?: number) {
  await sameParent(path);
  const temp = join(dirname(path), `.ws-edit-${randomUUID()}`);
  const file = await open(temp, "wx", 0o600);
  try {
    await file.writeFile(bytes);
    await file.chmod(mode ?? 0o666 & ~process.umask());
    return temp;
  } catch (error) {
    await unlink(temp);
    throw error;
  } finally {
    await file.close();
  }
}

type Change = {
  target: Target;
  before: Awaited<ReturnType<typeof snapshot>>;
  bytes: Buffer | null;
};
export type Mutation = {
  uri: string;
  operation: "write" | "delete";
  ifMatch?: string | null;
  bytes: Buffer | null;
  revision: number;
};

export async function workingCopyLock(dir: string, root: string) {
  const lockDir = join(dirname(dir), "working-copy-locks");
  await mkdir(lockDir, { recursive: true, mode: 0o700 });
  const lock = new DatabaseSync(join(lockDir, `${hash(root)}.sqlite`));
  try {
    lock.exec("BEGIN IMMEDIATE");
    return lock;
  } catch (error) {
    lock.close();
    if (error instanceof Error && "errcode" in error && error.errcode === 5)
      throw conflict();
    throw error;
  }
}

// Match server-issued URI segments without treating an encoded slash as a child.
function segments(uri: string) {
  try {
    return uri.split("/").map((value) => {
      const decoded = decodeURIComponent(value);
      if (decoded.includes("/")) throw forbidden();
      return decoded;
    });
  } catch {
    throw forbidden();
  }
}

function receivedSave(
  binding: Awaited<ReturnType<PluginFileScope["writeBinding"]>>,
  operations: Mutation[],
  first: Mutation,
): ReceivedSave | undefined {
  if (!binding.root) return; // Servers predating writeRoot keep their active-view checks.
  const root = segments(binding.root.uri);
  const base = { writeId: randomUUID(), sourceKey: binding.source };
  const relative = (uri: string) => {
    const parts = segments(uri);
    if (!root.every((part, i) => parts[i] === part)) throw forbidden();
    return parts.slice(root.length).join("/");
  };
  if (binding.root.kind === "file") {
    if (operations.length !== 1 || relative(first.uri)) throw forbidden();
    if (first.bytes === null) return; // A single-file grant has no deferred delete.
    return {
      ...base,
      pending: {
        revision: first.revision,
        ifMatch: first.ifMatch ?? null,
        contentHash: hash(first.bytes),
      },
    };
  }
  const pending = operations.map((item) => {
    const path = relative(item.uri);
    if (!path) throw forbidden();
    if (item.bytes !== null)
      return {
        action: "write" as const,
        path,
        ifMatch: item.ifMatch ?? null,
        contentHash: hash(item.bytes),
      };
    if (!item.ifMatch) throw conflict();
    return { action: "delete" as const, path, ifMatch: item.ifMatch };
  });
  return { ...base, pending };
}

export async function commitFiles(
  scope: PluginFileScope,
  viewId: string,
  mutations: Mutation[],
  checkTarget: (target: Target, mutation: Mutation) => void,
) {
  const first = mutations[0];
  if (!first)
    throw new LocalError("invalid_input", "Expected a file operation.");
  const binding = await scope.writeBinding({ viewId, uri: first.uri });
  const save = receivedSave(binding, mutations, first);
  try {
    return await replaceFiles(
      scope,
      viewId,
      mutations,
      first,
      save,
      checkTarget,
    );
  } finally {
    if (save) await scope.finishWrite(viewId, save.writeId);
  }
}

// Different desktop sessions may map the same working copy. An OS-released
// SQLite writer lock serializes their compare-and-swap, including rollback.
async function replaceFiles(
  scope: PluginFileScope,
  viewId: string,
  mutations: Mutation[],
  first: Mutation,
  save: ReceivedSave | undefined,
  checkTarget: (target: Target, mutation: Mutation) => void,
) {
  const changes: Change[] = [];
  const verify = (m: Mutation) =>
    scope.verify({ viewId, uri: m.uri }, m.operation, save);
  const initial = await verify(first);
  if (save && initial.source !== save.sourceKey) throw conflict();
  const lock = await workingCopyLock(scope.projects.dir, initial.root);
  const created: string[] = [];
  const applied: Change[] = [];
  const staged = new Map<Change, string>();
  const seen = new Set<string>();
  try {
    for (const m of mutations) {
      const target = m === first ? initial : await verify(m);
      checkTarget(target, m);
      if (initial.source !== target.source || seen.has(target.path))
        throw conflict();
      seen.add(target.path);
      const before = await snapshot(target);
      if (isSqliteBytes(before?.bytes) || isSqliteBytes(m.bytes))
        throw new LocalError(
          "invalid_input",
          "SQLite files cannot be overwritten or deleted through file resources.",
        );
      if (
        (before?.etag ?? null) !== (m.ifMatch ?? null) ||
        (!before && m.operation === "delete")
      )
        throw conflict();
      changes.push({ target, before, bytes: m.bytes });
    }
    for (const c of changes) {
      if (c.bytes === null) continue;
      await parents(c.target, created);
      staged.set(c, await stage(c.target.path, c.bytes, c.before?.mode));
    }
    for (const c of changes) {
      const { target, before, bytes } = c;
      const current = await scope.verify(
        { viewId, uri: target.grant.resourceUri },
        bytes === null ? "delete" : "write",
        save,
      );
      if (target.source !== current.source || target.path !== current.path)
        throw conflict();
      if ((await snapshot(current))?.etag !== before?.etag) throw conflict();
      await sameParent(target.path);
      if (bytes !== null && before) await verifyWritableFile(target.path);
      scope.check(viewId);
      const temp = staged.get(c);
      if (bytes === null) await unlink(target.path);
      else if (temp && before) await rename(temp, target.path);
      else if (temp) await link(temp, target.path);
      else throw new Error("Missing staged file.");
      applied.push(c);
    }
    return changes.map(({ target, bytes }) => ({
      uri: target.grant.resourceUri,
      etag: bytes === null ? null : revision(target, bytes),
    }));
  } catch (error) {
    // Restore only our own change. An independent filesystem edit wins.
    // Each restore runs on its own so one failure does not leave the rest.
    const failures: unknown[] = [];
    for (const c of applied.reverse()) {
      try {
        const current = await snapshot(c.target);
        if (
          (current?.etag ?? null) !==
          (c.bytes === null ? null : revision(c.target, c.bytes))
        )
          continue;
        await sameParent(c.target.path);
        if (!c.before) await unlink(c.target.path);
        else {
          const temp = await stage(
            c.target.path,
            c.before.bytes,
            c.before.mode,
          );
          try {
            if (current) await rename(temp, c.target.path);
            else await link(temp, c.target.path);
          } finally {
            await rm(temp, { force: true });
          }
        }
      } catch (failure) {
        failures.push(failure);
      }
    }
    if (failures.length)
      throw new AggregateError(
        [error, ...failures],
        "The change could not be fully rolled back.",
      );
    throw error;
  } finally {
    // Cleanup failures leave a hidden temp file. They must not replace the
    // committed result or the original error, so every entry is still tried.
    try {
      for (const [change, temp] of staged) {
        await sameParent(change.target.path)
          .then(() => rm(temp, { force: true }))
          .catch(() => {});
      }
      for (const dir of created.reverse()) await rmdir(dir).catch(() => {});
    } finally {
      lock.close();
    }
  }
}
