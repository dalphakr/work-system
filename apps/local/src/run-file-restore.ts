import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import { LocalError } from "./http.ts";

const fileRestore = z.object({
  id: z.uuid(),
  threadId: z.uuid(),
  runId: z.uuid(),
  state: z.enum(["completed", "failed"]),
  files: z.array(z.string()),
  insertions: z.number().int().nonnegative().nullable(),
  deletions: z.number().int().nonnegative().nullable(),
  error: z.string().nullable(),
  finishedAt: z.string(),
});
export type FileRestore = z.infer<typeof fileRestore>;

/** One file a restore changes. A harness that can't tell leaves a detail null. */
export type RestoreFile = {
  path: string;
  /** "delete" for a file the run created. */
  action: "restore" | "delete" | null;
  /** The file changed again after the run, by a later run or a member. */
  changedLater: boolean | null;
};
/** What a harness can restore of a run's files now, or why it can't (04 4-14). */
export type RestorePlan =
  | { status: "unavailable"; reason: string; message: string }
  | {
      status: "available";
      files: RestoreFile[];
      insertions: number | null;
      deletions: number | null;
      /** Later runs whose file changes the restore also undoes. */
      laterRuns: number;
    };
/** A harness's way to restore one run's files. */
export type FileRestorer = {
  plan: () => Promise<RestorePlan>;
  apply: () => Promise<{ insertions?: number; deletions?: number }>;
};

/**
 * Undo file changes for every harness (04 4-14). The preview carries a version
 * of the plan. Restoring checks the plan again, restores only when the version
 * is the one the member confirmed, and keeps the outcome as its own record.
 */
export class RunFileRestores {
  private db: DatabaseSync;
  /** Threads with a restore in progress, so two restores never run at once. */
  private restoring = new Set<string>();
  constructor(db: DatabaseSync) {
    this.db = db;
    db.exec(
      "CREATE TABLE IF NOT EXISTS file_restores(id TEXT PRIMARY KEY,thread_id TEXT NOT NULL,data TEXT NOT NULL)",
    );
  }
  list(threadId: string) {
    return this.db
      .prepare(
        "SELECT data FROM file_restores WHERE thread_id=? ORDER BY rowid",
      )
      .all(threadId)
      .map((row) => fileRestore.parse(JSON.parse(String(row.data))));
  }
  /** local.agent.previewRestore and local.agent.restoreFiles for one run. */
  async run(
    threadId: string,
    runId: string,
    restorer: FileRestorer,
    busy: boolean,
    confirmed?: { requestId: string; version: string },
  ) {
    const prior =
      confirmed && this.receipt(confirmed.requestId, threadId, runId);
    if (prior) return prior;
    // Files change while a run works, so the preview and the restore wait for it.
    if (busy || this.restoring.has(threadId))
      throw new LocalError(
        "run_active",
        "Wait for the current run to finish.",
        409,
      );
    const plan = await restorer.plan();
    if (plan.status === "unavailable") {
      if (confirmed) throw new LocalError(plan.reason, plan.message, 409);
      return plan;
    }
    const version = createHash("sha256")
      .update(JSON.stringify(plan))
      .digest("hex");
    if (!confirmed) return { ...plan, version };
    if (confirmed.version !== version)
      throw new LocalError(
        "restore_changed",
        "The files to restore changed. Review them again.",
        409,
      );
    const record = {
      id: confirmed.requestId,
      threadId,
      runId,
      files: plan.files.map((file) => file.path),
    };
    this.restoring.add(threadId);
    try {
      const applied = await restorer.apply();
      return this.save({
        ...record,
        state: "completed",
        insertions: applied.insertions ?? plan.insertions,
        deletions: applied.deletions ?? plan.deletions,
        error: null,
        finishedAt: new Date().toISOString(),
      });
    } catch (error) {
      return this.save({
        ...record,
        state: "failed",
        insertions: null,
        deletions: null,
        error:
          error instanceof Error && error.message
            ? error.message
            : "Couldn't restore files.",
        finishedAt: new Date().toISOString(),
      });
    } finally {
      this.restoring.delete(threadId);
    }
  }
  /** The earlier restore with this request ID, so a resent request gets the same result. */
  private receipt(id: string, threadId: string, runId: string) {
    const row = this.db
      .prepare("SELECT data FROM file_restores WHERE id=?")
      .get(id);
    if (!row) return;
    const prior = fileRestore.parse(JSON.parse(String(row.data)));
    if (prior.threadId !== threadId || prior.runId !== runId)
      throw new LocalError(
        "conflict",
        "This request ID is already in use.",
        409,
      );
    return prior;
  }
  private save(restore: FileRestore) {
    this.db
      .prepare("INSERT INTO file_restores(id,thread_id,data) VALUES(?,?,?)")
      .run(restore.id, restore.threadId, JSON.stringify(restore));
    return restore;
  }
}
