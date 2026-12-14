import { randomUUID } from "node:crypto";
import { chmodSync, existsSync } from "node:fs";
import {
  link,
  lstat,
  mkdir,
  open,
  realpath,
  rename,
  rm,
  rmdir,
} from "node:fs/promises";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import { type Projects, safePath } from "../projects.ts";
import {
  absent,
  conflict,
  type Target,
  workingCopyLock,
} from "./file-transaction.ts";

const databasePath = (projects: Projects) =>
  join(projects.dir, "plugin-assets.sqlite");
export function assetDatabase(projects: Projects) {
  const file = databasePath(projects);
  const db = new DatabaseSync(file);
  chmodSync(file, 0o600);
  db.exec(`
    PRAGMA journal_mode=WAL;
    PRAGMA busy_timeout=3000;
    PRAGMA foreign_keys=ON;
    PRAGMA secure_delete=ON;
    CREATE TABLE IF NOT EXISTS operations(
      id TEXT PRIMARY KEY, frame TEXT NOT NULL, uri TEXT NOT NULL, source TEXT,
      folder TEXT, base TEXT, revision INTEGER, content TEXT, paths TEXT,
      state TEXT NOT NULL, created INTEGER NOT NULL, receipt TEXT, etag TEXT
    );
    CREATE INDEX IF NOT EXISTS asset_frame ON operations(frame, created);
    CREATE TABLE IF NOT EXISTS images(
      op TEXT REFERENCES operations(id), position INTEGER, name TEXT NOT NULL,
      bytes BLOB NOT NULL, PRIMARY KEY(op,position)
    );
    CREATE TABLE IF NOT EXISTS intents(id TEXT PRIMARY KEY, payload TEXT NOT NULL, phase TEXT NOT NULL);
  `);
  return db;
}
export function atomic<T>(db: DatabaseSync, action: () => T) {
  db.exec("BEGIN IMMEDIATE");
  try {
    const result = action();
    db.exec("COMMIT");
    return result;
  } catch (error) {
    if (db.isTransaction) db.exec("ROLLBACK");
    throw error;
  }
}
export function savedAssetRevision(
  projects: Projects,
  frame: string,
  uri: string,
  etag: string,
) {
  if (!existsSync(databasePath(projects))) return 0;
  const db = assetDatabase(projects);
  try {
    const row = db
      .prepare(
        "SELECT max(revision+1) AS revision FROM operations WHERE frame=? AND uri=? AND etag=? AND state='done'",
      )
      .get(frame, uri, etag);
    return Number(row?.revision ?? 0);
  } finally {
    db.close();
  }
}
export function retirePrepared(projects: Projects, frame?: string) {
  if (!existsSync(databasePath(projects))) return;
  const db = assetDatabase(projects);
  try {
    atomic(db, () => {
      db.prepare(
        "UPDATE operations SET state='canceled' WHERE state='prepared' AND (? IS NULL OR frame=?)",
      ).run(frame ?? null, frame ?? null);
      db.exec(
        "DELETE FROM images WHERE op IN (SELECT id FROM operations WHERE state='canceled')",
      );
    });
  } finally {
    db.close();
  }
}

const intentSchema = z.object({
  id: z.uuid(),
  project: z.string(),
  root: z.string(),
  document: z.string(),
  names: z.array(
    z
      .string()
      .min(1)
      .refine((n) => !n.startsWith(".") && !/[/\\:]/.test(n)),
  ),
  ids: z.array(z.uuid()),
  createFolder: z.boolean(),
  receipt: z.string(),
  etag: z.string(),
});
type Intent = z.infer<typeof intentSchema>;
type Phase = "staging" | "replacing" | "installed";
const stat = (path: string) =>
  lstat(path, { bigint: true }).catch((e) => {
    if (absent(e)) return null;
    throw e;
  });
async function directory(path: string) {
  if ((await realpath(path)) !== path || !(await lstat(path)).isDirectory())
    throw conflict();
}
async function syncDir(path: string) {
  const fd = await open(path, "r");
  try {
    await fd.sync();
  } finally {
    await fd.close();
  }
}
async function stage(path: string, bytes: Uint8Array, mode: number) {
  const fd = await open(path, "wx", 0o600);
  try {
    await fd.writeFile(bytes);
    await fd.chmod(mode);
    await fd.sync();
  } finally {
    await fd.close();
  }
}
function paths(tx: Intent) {
  const document = safePath(tx.root, tx.document);
  const parent = dirname(document);
  const dir = join(parent, `.ws-assets-${tx.id}`);
  return {
    document,
    parent,
    dir,
    assets: join(parent, "assets"),
    next: join(dir, "document"),
  };
}

// Each published image retains a hard link in the private transaction directory.
// Rollback can unlink precisely our inodes, even if a different writer reused a name.
async function settle(db: DatabaseSync, tx: Intent, phase: Phase) {
  const { parent, dir, assets, next } = paths(tx);
  await directory(parent);
  const staged = await stat(dir);
  if (staged) await directory(dir);
  const installed =
    phase === "installed" ||
    (phase === "replacing" && staged && !(await stat(next)));
  const folder = await stat(assets);
  if (folder?.isDirectory() && staged) await directory(assets);
  if (!installed && phase === "replacing")
    db.prepare("UPDATE intents SET phase='staging' WHERE id=?").run(tx.id);
  if (installed && phase !== "installed")
    db.prepare("UPDATE intents SET phase='installed' WHERE id=?").run(tx.id);
  if (staged) {
    for (const [i, name] of tx.names.entries()) {
      const temp = join(dir, String(i));
      const own = await stat(temp);
      if (own && !installed && folder?.isDirectory()) {
        const file = join(assets, name);
        const actual = await stat(file);
        if (
          actual?.isFile() &&
          own.ino === actual.ino &&
          own.dev === actual.dev
        )
          await rm(file);
      }
      if (own) await rm(temp);
    }
    if (await stat(next)) await rm(next);
    await rmdir(dir);
  }
  if (!installed && folder?.isDirectory() && tx.createFolder)
    await rmdir(assets).catch((e) => {
      if (!absent(e) && e.code !== "ENOTEMPTY") throw e;
    });
  await syncDir(parent);
  atomic(db, () => {
    for (const id of tx.ids) {
      db.prepare(
        "UPDATE operations SET state=?,receipt=?,etag=? WHERE id=?",
      ).run(
        installed ? "done" : "canceled",
        installed ? tx.receipt : null,
        installed ? tx.etag : null,
        id,
      );
      db.prepare("DELETE FROM images WHERE op=?").run(id);
    }
    db.prepare("DELETE FROM intents WHERE id=?").run(tx.id);
  });
}

export async function resetAssetSession(projects: Projects) {
  await rm(join(projects.dir, "asset-inspection"), {
    recursive: true,
    force: true,
  });
  await recoverAssetWrites(projects);
  retirePrepared(projects);
}

export async function recoverAssetWrites(projects: Projects) {
  if (!existsSync(databasePath(projects))) return;
  const db = assetDatabase(projects);
  try {
    for (const row of db.prepare("SELECT payload,phase FROM intents").all()) {
      const tx = intentSchema.parse(JSON.parse(z.string().parse(row.payload)));
      // A removed mapping never grants recovery access to the previous folder.
      const mapped = await projects.resolve(tx.project).catch(() => null);
      if (mapped?.root !== tx.root) continue;
      const lock = await workingCopyLock(projects.dir, tx.root);
      try {
        await settle(
          db,
          tx,
          z.enum(["staging", "replacing", "installed"]).parse(row.phase),
        );
      } finally {
        lock.close();
      }
    }
  } finally {
    db.close();
  }
}

export async function installAssetWrite(
  db: DatabaseSync,
  target: Target,
  ids: string[],
  document: Buffer,
  mode: number,
  names: string[],
  receipt: string,
  etag: string,
  recheck: () => Promise<void>,
) {
  const parent = dirname(target.path),
    folder = join(parent, "assets");
  await directory(parent);
  const createFolder = !(await stat(folder));
  if (!createFolder) await directory(folder);
  const tx: Intent = {
    id: randomUUID(),
    root: target.root,
    document: target.grant.filePath,
    project: target.grant.projectId,
    ids,
    names,
    createFolder,
    receipt,
    etag,
  };
  const { dir, next } = paths(tx);
  atomic(db, () => {
    for (const id of ids)
      db.prepare(
        "UPDATE operations SET state='committing' WHERE id=? AND state='prepared'",
      ).run(id);
    db.prepare("INSERT INTO intents VALUES(?,?,'staging')").run(
      tx.id,
      JSON.stringify(tx),
    );
  });
  let phase: Phase = "staging";
  try {
    await mkdir(dir, { mode: 0o700 });
    await stage(next, document, mode);
    let i = 0;
    const bytesFor = db.prepare(
      "SELECT bytes FROM images WHERE op=? AND position=?",
    );
    for (const id of ids) {
      for (const { position } of db
        .prepare("SELECT position FROM images WHERE op=? ORDER BY position")
        .all(id)) {
        const row = bytesFor.get(id, z.int().nonnegative().parse(position));
        if (!(row?.bytes instanceof Uint8Array)) throw conflict();
        await directory(dir);
        await stage(
          join(dir, String(i++)),
          row.bytes,
          0o666 & ~process.umask(),
        );
      }
    }
    if (i !== names.length) throw conflict();
    await recheck();
    if (createFolder) await mkdir(folder);
    for (const [index, name] of names.entries()) {
      await directory(dir);
      await directory(folder);
      // Publish without replacing a file created after preparation.
      await link(join(dir, String(index)), join(folder, name)).catch((e) => {
        if (e.code === "EEXIST") throw conflict();
        throw e;
      });
    }
    await syncDir(dir);
    await syncDir(folder);
    await syncDir(parent);
    await directory(dir);
    await directory(folder);
    for (const [index, name] of names.entries()) {
      const temp = await stat(join(dir, String(index))),
        final = await stat(join(folder, name));
      if (
        !temp ||
        !final?.isFile() ||
        temp.dev !== final.dev ||
        temp.ino !== final.ino
      )
        throw conflict();
    }
    await recheck();
    db.prepare("UPDATE intents SET phase='replacing' WHERE id=?").run(tx.id);
    phase = "replacing";
    await rename(next, target.path);
    await syncDir(parent);
    await syncDir(dir);
    phase = "installed";
    db.prepare("UPDATE intents SET phase='installed' WHERE id=?").run(tx.id);
  } finally {
    await settle(db, tx, phase);
  }
}
