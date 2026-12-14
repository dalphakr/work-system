import {
  cpSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join, relative, sep } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import { LocalError } from "./http.ts";
import { hash, id } from "./projects.ts";

const origin = z.url().refine((value) => {
  const url = new URL(value);
  return ["http:", "https:"].includes(url.protocol) && value === url.origin;
});
export const registrationKey = z.object({
  origin,
  workspaceId: id,
  memberId: id,
});
export const workCounts = z.object({
  dataChanges: z.int().nonnegative(),
  agentThreads: z.int().nonnegative(),
});
type Key = z.infer<typeof registrationKey>;
function base() {
  return (
    process.env.WORK_SYSTEM_LOCAL_DATA_DIR ||
    join(homedir(), "Library", "Application Support", "Work System", "Local")
  );
}
function checked(path: string, kind: "file" | "directory") {
  const info = lstatSync(path, { throwIfNoEntry: false });
  if (!info) return false;
  if (kind === "file" ? !info.isFile() : !info.isDirectory())
    throw new LocalError(
      "invalid_store",
      "Registration storage is unavailable.",
    );
  return true;
}

// A separate SQLite file keeps the lease alive across renaming a registration directory.
// SQLite releases it even when the process is killed.
function lease(name: string) {
  const dir = join(base(), ".leases");
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(join(dir, `${name}.sqlite`));
  try {
    db.exec("PRAGMA busy_timeout=0; BEGIN IMMEDIATE");
    return db;
  } catch (e) {
    db.close();
    if (
      e instanceof Error &&
      "errcode" in e &&
      (e.errcode === 5 || e.errcode === 6)
    )
      throw new LocalError(
        "storage_busy",
        "Registration storage is in use.",
        409,
      );
    throw e;
  }
}

function withDirectory<T>(
  serverOrigin: string,
  member: string,
  workspace: string | undefined,
  unique: boolean,
  use: (dir: string, storageKey: string) => T,
) {
  const pair = hash(JSON.stringify([serverOrigin, member]));
  const guard = lease(`scope-${pair}`);
  try {
    const legacy = join(base(), pair);
    const exists = checked(legacy, "directory");
    const marker = join(legacy, "workspace-id");
    const owner =
      exists && checked(marker, "file")
        ? readFileSync(marker, "utf8")
        : undefined;
    if (owner && !workspace)
      throw new LocalError(
        "workspace_required",
        "Bind the workspace registration first.",
        409,
      );
    if (!workspace || (owner === workspace && exists)) return use(legacy, pair);
    const key = hash(JSON.stringify([serverOrigin, workspace, member]));
    const scoped = join(base(), key);
    if (checked(scoped, "directory")) return use(scoped, key);
    if (exists && !owner) {
      if (!unique)
        throw new LocalError(
          "ambiguous_registration",
          "The previous local store has no verified workspace.",
          409,
        );
      writeFileSync(marker, workspace, { flag: "wx", mode: 0o600 });
      return use(legacy, pair);
    }
    return use(scoped, key);
  } finally {
    guard.close();
  }
}
const migrationIdSchema = z
  .string()
  .min(1)
  .max(128)
  .regex(/^[A-Za-z0-9_-]+$/);
const pendingMigrationMarker = ".migration-pending";
const connectionRootMarker = "connection-root";
const metadataOnlyFiles = new Set([
  "workspace-id",
  connectionRootMarker,
  pendingMigrationMarker,
]);

/**
 * Returns the original registration directory used to derive harness connection IDs
 * and external Codex project keys, keeping them stable after a server address move (02 A-63).
 */
export function connectionRoot(dir: string): string {
  const marker = join(dir, connectionRootMarker);
  if (checked(marker, "file")) {
    const saved = readFileSync(marker, "utf8").trim();
    if (saved) return saved;
  }
  return dir;
}

export function bindDirectory(
  serverOrigin: string,
  member: string,
  workspace?: string,
  unique = false,
) {
  return withDirectory(serverOrigin, member, workspace, unique, (dir, key) => {
    const lock = lease(`writer-${key}`);
    try {
      const discarded = join(
        base(),
        `.removed-${workspace ? hash(JSON.stringify([serverOrigin, workspace, member])) : key}`,
      );
      if (checked(discarded, "directory"))
        rmSync(discarded, { recursive: true });
      if (!checked(dir, "directory")) mkdirSync(dir, { mode: 0o700 });
      return { dir, lock };
    } catch (e) {
      lock.close();
      throw e;
    }
  });
}

export function listDataBranches(db: DatabaseSync) {
  return db
    .prepare(`SELECT rdb_id AS rdbId, branch, count(*) AS changeCount,min(recorded_at) AS oldestAt
    FROM working_data_changes GROUP BY rdb_id,branch ORDER BY rdb_id,branch`)
    .all();
}
type Counts = z.infer<typeof workCounts>;
function snapshot<T>(
  dir: string,
  writeLock: boolean,
  use: (counts: Counts) => T,
): T {
  if (!checked(dir, "directory"))
    return use({ dataChanges: 0, agentThreads: 0 });
  const file = join(dir, "private.sqlite");
  if (!checked(file, "file")) {
    if (readdirSync(dir).some((n) => !metadataOnlyFiles.has(n)))
      throw new LocalError(
        "invalid_store",
        "The local work database is missing.",
      );
    return use({ dataChanges: 0, agentThreads: 0 });
  }
  const db = new DatabaseSync(file, { readOnly: !writeLock });
  try {
    db.exec(
      `PRAGMA busy_timeout=3000; ${writeLock ? "BEGIN IMMEDIATE" : "BEGIN"}`,
    );
    const has = (table: string) =>
      !!db
        .prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?")
        .get(table);
    const queries = [
      `SELECT CASE json_extract(data,'$.kind') WHEN 'thread' THEN id ELSE COALESCE(json_extract(data,'$.aiThreadId'),json_extract(data,'$.parentThreadId')) END AS tid FROM outbox WHERE synced<>1`,
    ];
    if (has("device_queue"))
      queries.push(
        "SELECT q.thread_id FROM device_queue q JOIN queue_actions a USING(run_id) WHERE a.receipt IS NULL OR q.state IN ('registering','refused')",
      );
    if (has("run_delivery")) {
      const tracksRetired = db
        .prepare("PRAGMA table_info(run_delivery)")
        .all()
        .some((row) => row.name === "retired");
      queries.push(`SELECT r.thread_id FROM runs r JOIN run_delivery d ON r.id=d.run_id
        WHERE (d.done<>1 AND (d.bound=0 OR d.rejection IS NOT NULL OR d.flight IS NOT NULL OR d.last_state IS NOT json_extract(r.data,'$.state')
        OR d.position < (SELECT max(seq) FROM run_events e WHERE e.run_id=r.id)))
        ${tracksRetired ? "OR (d.done=1 AND d.retired=0 AND EXISTS (SELECT 1 FROM run_events e WHERE e.run_id=r.id AND e.seq>d.position AND json_extract(e.data,'$.afterParentEnd')=1))" : ""}`);
    }
    if (has("session_updates"))
      queries.push(
        `SELECT b.thread_id FROM session_bindings b JOIN session_updates u ON u.session_ref=b.ref WHERE u.synced<>1`,
      );
    const agentThreads = Number(
      db
        .prepare(
          `SELECT count(DISTINCT tid) AS n FROM (${queries.join(" UNION ALL ")})`,
        )
        .get()?.n,
    );
    const dataChanges = has("working_data_changes")
      ? listDataBranches(db).reduce((n, r) => n + Number(r.changeCount), 0)
      : 0;
    return use(workCounts.parse({ agentThreads, dataChanges }));
  } finally {
    db.close();
  }
}

function protectProjectRoots(dir: string) {
  const mappings = join(dir, "projects");
  if (!checked(mappings, "directory")) return;
  for (const entry of readdirSync(mappings).filter((n) =>
    n.endsWith(".json"),
  )) {
    const { root } = z
      .object({ root: z.string().refine(isAbsolute) })
      .parse(JSON.parse(readFileSync(join(mappings, entry), "utf8")));
    const rel = relative(dir, root);
    if (rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel))
      throw new LocalError(
        "mapped_folder",
        "A connected project is inside the registration store.",
        409,
      );
  }
}
export function countLocalWork(key: Key, unique: boolean) {
  return withDirectory(
    key.origin,
    key.memberId,
    key.workspaceId,
    unique,
    (dir) => snapshot(dir, false, (counts) => counts),
  );
}
export function removeIfUnchanged(
  key: Key,
  unique: boolean,
  expected: z.infer<typeof workCounts>,
) {
  return withDirectory(
    key.origin,
    key.memberId,
    key.workspaceId,
    unique,
    (dir, storageKey) => {
      const lock = lease(`writer-${storageKey}`);
      try {
        return snapshot(dir, true, (actual) => {
          if (
            actual.agentThreads !== expected.agentThreads ||
            actual.dataChanges !== expected.dataChanges
          )
            return { removed: false, counts: actual };
          const discarded = join(
            base(),
            `.removed-${hash(JSON.stringify([key.origin, key.workspaceId, key.memberId]))}`,
          );
          if (checked(discarded, "directory"))
            rmSync(discarded, { recursive: true });
          if (checked(dir, "directory")) {
            // Removing the receipt before recovery could strand a partially published drop.
            const journal = join(dir, "plugin-assets.sqlite");
            if (checked(journal, "file")) {
              const assets = new DatabaseSync(journal, { readOnly: true });
              try {
                if (assets.prepare("SELECT 1 FROM intents LIMIT 1").get())
                  throw new LocalError(
                    "storage_busy",
                    "Reconnect the project to finish recovering a file save.",
                    409,
                  );
              } finally {
                assets.close();
              }
            }
            protectProjectRoots(dir);
            renameSync(dir, discarded);
            // The rename commits removal. If cleanup is interrupted, retry on next use.
            try {
              rmSync(discarded, { recursive: true });
            } catch {
              /* detached from the registration */
            }
          }
          return { removed: true };
        });
      } finally {
        lock.close();
      }
    },
  );
}

function acquireLeases(names: string[]) {
  const unique = [...new Set(names)].sort();
  const opened: DatabaseSync[] = [];
  try {
    for (const name of unique) opened.push(lease(name));
    return opened;
  } catch (error) {
    for (const db of opened.reverse()) db.close();
    throw error;
  }
}

function releaseLeases(leases: DatabaseSync[]) {
  for (const db of [...leases].reverse()) db.close();
}

function checkNoPendingAssetIntents(dir: string) {
  const journal = join(dir, "plugin-assets.sqlite");
  if (!checked(journal, "file")) return;
  const assets = new DatabaseSync(journal, { readOnly: true });
  try {
    if (assets.prepare("SELECT 1 FROM intents LIMIT 1").get())
      throw new LocalError(
        "storage_busy",
        "Reconnect the project to finish recovering a file save.",
        409,
      );
  } finally {
    assets.close();
  }
}

function readPendingMigration(dir: string) {
  const marker = join(dir, pendingMigrationMarker);
  if (!checked(marker, "file")) return null;
  try {
    return z
      .object({
        migrationId: migrationIdSchema,
        oldKey: registrationKey,
        newOrigin: origin,
      })
      .parse(JSON.parse(readFileSync(marker, "utf8")));
  } catch {
    return null;
  }
}

function sameKey(a: Key, b: Key) {
  return (
    a.origin === b.origin &&
    a.workspaceId === b.workspaceId &&
    a.memberId === b.memberId
  );
}

function replacePathPrefix(
  value: string,
  oldPrefixes: string[],
  newDir: string,
): string | null {
  for (const prefix of oldPrefixes) {
    if (value === prefix) return newDir;
    if (value.startsWith(`${prefix}${sep}`))
      return `${newDir}${value.slice(prefix.length)}`;
  }
  return null;
}

function rewriteMovedInternalPaths(
  targetSqlite: string,
  sourceDir: string,
  targetDir: string,
) {
  const oldPrefixes = new Set([sourceDir]);
  try {
    oldPrefixes.add(realpathSync(sourceDir));
  } catch {
    /* sourceDir path itself is sufficient */
  }
  const prefixes = [...oldPrefixes];
  const db = new DatabaseSync(targetSqlite);
  try {
    db.exec("PRAGMA busy_timeout=3000; BEGIN IMMEDIATE");
    const has = (table: string) =>
      !!db
        .prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?")
        .get(table);
    if (has("workspace_folder")) {
      const row = db
        .prepare("SELECT data FROM workspace_folder WHERE id=1")
        .get();
      if (row && typeof row.data === "string") {
        const parsed = JSON.parse(row.data);
        if (typeof parsed?.path === "string") {
          const moved = replacePathPrefix(parsed.path, prefixes, targetDir);
          if (moved) {
            parsed.path = moved;
            db.prepare("UPDATE workspace_folder SET data=? WHERE id=1").run(
              JSON.stringify(parsed),
            );
          }
        }
      }
    }
    if (has("threads")) {
      const rows = db.prepare("SELECT id, data FROM threads").all();
      const update = db.prepare("UPDATE threads SET data=? WHERE id=?");
      for (const row of rows) {
        if (typeof row.id !== "string" || typeof row.data !== "string")
          continue;
        const parsed = JSON.parse(row.data);
        if (typeof parsed?.cwd === "string") {
          const moved = replacePathPrefix(parsed.cwd, prefixes, targetDir);
          if (moved) {
            parsed.cwd = moved;
            update.run(JSON.stringify(parsed), row.id);
          }
        }
      }
    }
    db.exec("COMMIT");
  } catch (error) {
    try {
      db.exec("ROLLBACK");
    } catch {
      /* ignore rollback failure */
    }
    throw error;
  } finally {
    db.close();
  }
}

function locateConfirmedSource(
  oldKey: Key,
  unique: boolean,
):
  | { kind: "confirmed"; dir: string; storageKey: string }
  | { kind: "empty" }
  | { kind: "ambiguous" } {
  const pair = hash(JSON.stringify([oldKey.origin, oldKey.memberId]));
  const legacy = join(base(), pair);
  const legacyExists = checked(legacy, "directory");
  const marker = join(legacy, "workspace-id");
  const owner =
    legacyExists && checked(marker, "file")
      ? readFileSync(marker, "utf8")
      : undefined;
  if (legacyExists && owner === oldKey.workspaceId)
    return { kind: "confirmed", dir: legacy, storageKey: pair };
  const scopedKey = hash(
    JSON.stringify([oldKey.origin, oldKey.workspaceId, oldKey.memberId]),
  );
  const scoped = join(base(), scopedKey);
  if (checked(scoped, "directory"))
    return { kind: "confirmed", dir: scoped, storageKey: scopedKey };
  if (legacyExists && !owner) {
    if (!unique) return { kind: "ambiguous" };
    writeFileSync(marker, oldKey.workspaceId, { flag: "wx", mode: 0o600 });
    return { kind: "confirmed", dir: legacy, storageKey: pair };
  }
  return { kind: "empty" };
}

/**
 * Phase 1 of A-63 local registration migration: copies confirmed local data into the
 * destination storage key while leaving the original directory completely intact.
 */
export function prepareRegistrationMigration(
  oldKey: Key,
  newOrigin: string,
  unique: boolean,
  migrationId: string,
) {
  const validOld = registrationKey.parse(oldKey);
  const validNewOrigin = origin.parse(newOrigin);
  const validId = migrationIdSchema.parse(migrationId);
  if (validOld.origin === validNewOrigin)
    throw new LocalError(
      "same_origin",
      "The new server address matches the current one.",
      400,
    );
  const oldPair = hash(JSON.stringify([validOld.origin, validOld.memberId]));
  const newPair = hash(JSON.stringify([validNewOrigin, validOld.memberId]));
  const oldScoped = hash(
    JSON.stringify([validOld.origin, validOld.workspaceId, validOld.memberId]),
  );
  const targetKey = hash(
    JSON.stringify([validNewOrigin, validOld.workspaceId, validOld.memberId]),
  );
  const locks = acquireLeases([
    `scope-${oldPair}`,
    `scope-${newPair}`,
    `writer-${oldPair}`,
    `writer-${oldScoped}`,
    `writer-${targetKey}`,
  ]);
  try {
    const source = locateConfirmedSource(validOld, unique);
    if (source.kind === "ambiguous")
      return { status: "ambiguous_preserved" as const, hasSource: false };
    if (source.kind === "empty")
      return { status: "empty" as const, hasSource: false };

    const targetLegacy = join(base(), newPair);
    if (checked(targetLegacy, "directory")) {
      const targetLegacyMarker = join(targetLegacy, "workspace-id");
      const targetLegacyOwner = checked(targetLegacyMarker, "file")
        ? readFileSync(targetLegacyMarker, "utf8")
        : undefined;
      if (targetLegacyOwner === validOld.workspaceId) {
        throw new LocalError(
          "target_exists",
          "Local data already exists for the target server address.",
          409,
        );
      }
    }

    const targetDir = join(base(), targetKey);
    if (checked(targetDir, "directory")) {
      const pending = readPendingMigration(targetDir);
      if (
        !pending ||
        !sameKey(pending.oldKey, validOld) ||
        pending.newOrigin !== validNewOrigin
      ) {
        throw new LocalError(
          "target_exists",
          "Local data already exists for the target server address.",
          409,
        );
      }
      rmSync(targetDir, { recursive: true, force: true });
    }

    checkNoPendingAssetIntents(source.dir);
    protectProjectRoots(source.dir);

    const sourceSqlite = join(source.dir, "private.sqlite");
    if (checked(sourceSqlite, "file")) {
      const db = new DatabaseSync(sourceSqlite);
      try {
        db.exec("PRAGMA busy_timeout=3000; PRAGMA wal_checkpoint(TRUNCATE);");
      } finally {
        db.close();
      }
    }

    const staging = join(base(), `.migrating-${targetKey}-${validId}`);
    if (checked(staging, "directory"))
      rmSync(staging, { recursive: true, force: true });
    try {
      cpSync(source.dir, staging, {
        recursive: true,
        filter: (src) =>
          !src.endsWith(".sqlite-wal") && !src.endsWith(".sqlite-shm"),
      });
      const rootFile = join(staging, connectionRootMarker);
      if (!checked(rootFile, "file")) {
        const hasIdentityDependentData =
          checked(join(staging, "private.sqlite"), "file") ||
          checked(join(staging, "harness-projects"), "directory") ||
          checked(join(staging, "codex-connected.json"), "file");
        if (hasIdentityDependentData) {
          writeFileSync(rootFile, connectionRoot(source.dir), { mode: 0o600 });
        }
      }
      const stagedSqlite = join(staging, "private.sqlite");
      if (checked(stagedSqlite, "file")) {
        rewriteMovedInternalPaths(stagedSqlite, source.dir, targetDir);
      }
      writeFileSync(
        join(staging, pendingMigrationMarker),
        JSON.stringify({
          migrationId: validId,
          oldKey: validOld,
          newOrigin: validNewOrigin,
        }),
        { mode: 0o600 },
      );
      renameSync(staging, targetDir);
    } catch (error) {
      rmSync(staging, { recursive: true, force: true });
      throw error;
    }
    return { status: "staged" as const, hasSource: true };
  } finally {
    releaseLeases(locks);
  }
}

/**
 * Phase 2 of A-63 local registration migration: commits the staged destination
 * and removes the confirmed original directory. Idempotent for crash recovery.
 */
export function finalizeRegistrationMigration(
  oldKey: Key,
  newOrigin: string,
  unique: boolean,
  migrationId: string,
) {
  const validOld = registrationKey.parse(oldKey);
  const validNewOrigin = origin.parse(newOrigin);
  const validId = migrationIdSchema.parse(migrationId);
  const oldPair = hash(JSON.stringify([validOld.origin, validOld.memberId]));
  const newPair = hash(JSON.stringify([validNewOrigin, validOld.memberId]));
  const oldScoped = hash(
    JSON.stringify([validOld.origin, validOld.workspaceId, validOld.memberId]),
  );
  const targetKey = hash(
    JSON.stringify([validNewOrigin, validOld.workspaceId, validOld.memberId]),
  );
  const locks = acquireLeases([
    `scope-${oldPair}`,
    `scope-${newPair}`,
    `writer-${oldPair}`,
    `writer-${oldScoped}`,
    `writer-${targetKey}`,
  ]);
  try {
    const targetDir = join(base(), targetKey);
    const targetExists = checked(targetDir, "directory");
    if (targetExists) {
      rmSync(join(targetDir, pendingMigrationMarker), { force: true });
    }
    rmSync(join(base(), `.migrating-${targetKey}-${validId}`), {
      recursive: true,
      force: true,
    });
    const source = locateConfirmedSource(validOld, unique);
    if (source.kind === "confirmed" && targetExists) {
      protectProjectRoots(source.dir);
      const discarded = join(base(), `.removed-${oldScoped}`);
      if (checked(discarded, "directory"))
        rmSync(discarded, { recursive: true, force: true });
      renameSync(source.dir, discarded);
      try {
        rmSync(discarded, { recursive: true, force: true });
      } catch {
        /* detached from the old registration */
      }
    }
    return { finalized: true };
  } finally {
    releaseLeases(locks);
  }
}

/**
 * Rollback of Phase 1 when migration fails or crashes before Keychain commit.
 * Removes only directories explicitly marked as pending for this migration.
 */
export function abortRegistrationMigration(
  oldKey: Key,
  newOrigin: string,
  migrationId: string,
) {
  const validOld = registrationKey.parse(oldKey);
  const validNewOrigin = origin.parse(newOrigin);
  const validId = migrationIdSchema.parse(migrationId);
  const targetKey = hash(
    JSON.stringify([validNewOrigin, validOld.workspaceId, validOld.memberId]),
  );
  const locks = acquireLeases([`writer-${targetKey}`]);
  try {
    rmSync(join(base(), `.migrating-${targetKey}-${validId}`), {
      recursive: true,
      force: true,
    });
    const targetDir = join(base(), targetKey);
    if (checked(targetDir, "directory")) {
      const pending = readPendingMigration(targetDir);
      if (
        pending &&
        sameKey(pending.oldKey, validOld) &&
        pending.newOrigin === validNewOrigin
      ) {
        rmSync(targetDir, { recursive: true, force: true });
      }
    }
    return { aborted: true };
  } finally {
    releaseLeases(locks);
  }
}
