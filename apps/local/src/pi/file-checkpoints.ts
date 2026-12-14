import { createHash } from "node:crypto";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, relative } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import type { FileRestorer, RestorePlan } from "../run-file-restore.ts";

const checkpointRow = z.object({
  path: z.string(),
  before: z.instanceof(Uint8Array).nullable(),
  after: z.string(),
});

function hash(content: string | Uint8Array) {
  return createHash("sha256").update(content).digest("hex");
}
// What a checkpoint notes for a file the run deleted.
const absent = "absent";

async function currentHash(path: string) {
  try {
    return hash(await readFile(path));
  } catch (e) {
    if (e instanceof Error && "code" in e && e.code === "ENOENT") return absent;
    throw e;
  }
}

/**
 * The files a Work System harness run changed with its write and edit tools,
 * as they were before the run first changed them, so the run's file changes
 * can be undone (04 4-14). Changes made by shell commands aren't tracked.
 */
export class PiFileCheckpoints {
  private db: DatabaseSync;
  constructor(db: DatabaseSync) {
    this.db = db;
    db.exec(
      "CREATE TABLE IF NOT EXISTS pi_file_checkpoints(run_id TEXT NOT NULL,path TEXT NOT NULL,before BLOB,after TEXT,restored INTEGER NOT NULL DEFAULT 0,PRIMARY KEY(run_id,path))",
    );
  }
  /** Keeps the file as it was before the run first changed it. A missing file is kept as null. */
  async keep(runId: string, path: string) {
    const kept = this.db
      .prepare("SELECT 1 FROM pi_file_checkpoints WHERE run_id=? AND path=?")
      .get(runId, path);
    if (kept) return;
    const before = await readFile(path).catch((e: unknown) => {
      if (e instanceof Error && "code" in e && e.code === "ENOENT") return null;
      throw e;
    });
    this.db
      .prepare(
        "INSERT OR IGNORE INTO pi_file_checkpoints(run_id,path,before,after) VALUES(?,?,?,NULL)",
      )
      .run(runId, path, before);
  }
  /** Notes what the run left in the file, to tell later changes apart. Undefined content is a deleted file. */
  wrote(runId: string, path: string, content: string | undefined) {
    this.db
      .prepare(
        "UPDATE pi_file_checkpoints SET after=? WHERE run_id=? AND path=?",
      )
      .run(content === undefined ? absent : hash(content), runId, path);
  }
  private kept(runId: string) {
    return this.db
      .prepare(
        "SELECT path,before,after FROM pi_file_checkpoints WHERE run_id=? AND after IS NOT NULL AND restored=0 ORDER BY path",
      )
      .all(runId)
      .map((row) => checkpointRow.parse(row));
  }
  private restored(runId: string) {
    return !!this.db
      .prepare(
        "SELECT 1 FROM pi_file_checkpoints WHERE run_id=? AND restored=1",
      )
      .get(runId);
  }
  /**
   * Restores the run's files as they were before it. laterRunIds are the
   * thread's runs after this one, whose changes to the same files the restore
   * also removes. A restored run has nothing left to restore.
   */
  restorer(
    runId: string,
    cwd: string,
    laterRunIds: readonly string[],
  ): FileRestorer {
    return {
      plan: async (): Promise<RestorePlan> => {
        const kept = this.kept(runId);
        if (!kept.length && this.restored(runId))
          return {
            status: "unavailable",
            reason: "restored",
            message: "These files were already restored.",
          };
        if (!kept.length)
          return {
            status: "unavailable",
            reason: "no_checkpoint",
            message: "No file checkpoint is available for this run.",
          };
        const paths = new Set(kept.map((file) => file.path));
        const laterRuns = laterRunIds.filter((later) =>
          this.kept(later).some((file) => paths.has(file.path)),
        ).length;
        const files = await Promise.all(
          kept.map(async (file) => {
            const shown = relative(cwd, file.path);
            return {
              path:
                shown.startsWith("..") || isAbsolute(shown) ? file.path : shown,
              action: file.before ? ("restore" as const) : ("delete" as const),
              changed: (await currentHash(file.path)) !== file.after,
            };
          }),
        );
        // A file that no longer holds what the run wrote is never overwritten (04 4-14).
        const changed = files.filter((file) => file.changed);
        if (changed.length)
          return {
            status: "unavailable",
            reason: "changed_after_run",
            message: `These files changed after this run, so they can’t be restored: ${changed.map((file) => file.path).join(", ")}.`,
          };
        return {
          status: "available",
          files: files.map(({ path, action }) => ({
            path,
            action,
            changedLater: false,
          })),
          insertions: null,
          deletions: null,
          laterRuns,
        };
      },
      apply: async () => {
        for (const file of this.kept(runId)) {
          if (file.before) {
            await mkdir(dirname(file.path), { recursive: true });
            await writeFile(file.path, file.before);
          } else await rm(file.path, { force: true });
        }
        this.db
          .prepare("UPDATE pi_file_checkpoints SET restored=1 WHERE run_id=?")
          .run(runId);
        return {};
      },
    };
  }
}
