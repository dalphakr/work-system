import { realpathSync } from "node:fs";
import { stat } from "node:fs/promises";
import { homedir } from "node:os";
import { join, sep } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import { LocalError } from "./http.ts";

export const workspaceNameInput = z.string().trim().min(1).max(200);

const storedRecord = z.object({
  path: z.string().min(1),
  custom: z.boolean(),
});

export type WorkspaceFolderRecord = z.infer<typeof storedRecord>;

export type WorkspaceFolderResult = {
  path: string;
  displayPath: string;
  custom: boolean;
};

/**
 * Converts a workspace name into a single safe directory name segment for
 * `~/Work System/{workspaceName}` (v0.1 04, rule 7-1).
 */
export function sanitizeWorkspaceFolderName(name?: string): string {
  const cleaned = (name ?? "")
    .trim()
    .replace(/[/\\:\0\r\n]+/g, "-")
    .replace(/^\.+|\.+$/g, "")
    .trim();
  if (!cleaned || cleaned === "." || cleaned === "..") return "Workspace";
  return cleaned;
}

function canonicalExisting(dir: string): string {
  try {
    return realpathSync(dir);
  } catch {
    return dir;
  }
}

/**
 * Computes the default workspace folder for non-project Agent runs (rule 7-1):
 * `~/Work System/{workspaceName}` in normal runs, or inside the isolated
 * registration directory when `WORK_SYSTEM_LOCAL_DATA_DIR` is set.
 */
export function defaultWorkspaceFolder(
  workspaceName: string | undefined,
  registrationDir: string,
  options?: { home?: string; localDataDir?: string | null },
): string {
  const isolated =
    options && "localDataDir" in options
      ? options.localDataDir
      : process.env.WORK_SYSTEM_LOCAL_DATA_DIR;
  const base = isolated
    ? canonicalExisting(registrationDir)
    : canonicalExisting(options?.home ?? homedir());
  return join(base, "Work System", sanitizeWorkspaceFolderName(workspaceName));
}

/** Formats a path with `~/` when it resides inside the user's home directory. */
export function displayWorkspaceFolder(
  folderPath: string,
  home?: string,
): string {
  const rawHome = home ?? homedir();
  const canonicalHome = canonicalExisting(rawHome);
  for (const candidate of [rawHome, canonicalHome]) {
    if (!candidate) continue;
    if (folderPath === candidate) return "~";
    if (folderPath.startsWith(`${candidate}${sep}`))
      return `~/${folderPath.slice(candidate.length + 1)}`;
  }
  return folderPath;
}

export function readWorkspaceFolderRecord(
  db: DatabaseSync,
): WorkspaceFolderRecord | undefined {
  const row = db.prepare("SELECT data FROM workspace_folder WHERE id=1").get();
  return row ? storedRecord.parse(JSON.parse(String(row.data))) : undefined;
}

export function saveWorkspaceFolderRecord(
  db: DatabaseSync,
  record: WorkspaceFolderRecord,
  overwrite: boolean,
): WorkspaceFolderRecord {
  const payload = JSON.stringify(storedRecord.parse(record));
  if (overwrite) {
    db.prepare(
      "INSERT INTO workspace_folder(id,data) VALUES(1,?) ON CONFLICT(id) DO UPDATE SET data=excluded.data",
    ).run(payload);
  } else {
    db.prepare(
      "INSERT OR IGNORE INTO workspace_folder(id,data) VALUES(1,?)",
    ).run(payload);
  }
  const saved = readWorkspaceFolderRecord(db);
  if (!saved)
    throw new LocalError(
      "invalid_store",
      "Could not save the workspace folder.",
    );
  return saved;
}

/** Verifies an existing working directory, preserving the stored path string. */
export async function verifyExistingDirectory(folder: string): Promise<string> {
  const info = await stat(folder).catch(() => null);
  if (!info?.isDirectory())
    throw new LocalError(
      "folder_missing",
      `The local folder ${folder} was not found.`,
      404,
    );
  return folder;
}
