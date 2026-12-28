import type { DatabaseSync } from "node:sqlite";
import { z } from "zod";

const row = z.object({ summary: z.string(), through: z.string().nullable() });

/**
 * The latest compaction summary of each Work System harness thread. The
 * summary stands in for the thread's runs up to and including through.
 */
export class PiSummaries {
  private db: DatabaseSync;
  constructor(db: DatabaseSync) {
    this.db = db;
    db.exec(
      "CREATE TABLE IF NOT EXISTS pi_summaries(thread_id TEXT PRIMARY KEY,summary TEXT NOT NULL,through TEXT)",
    );
  }
  read(threadId: string) {
    const found = this.db
      .prepare("SELECT summary,through FROM pi_summaries WHERE thread_id=?")
      .get(threadId);
    return found ? row.parse(found) : undefined;
  }
  clear(threadId: string) {
    this.db.prepare("DELETE FROM pi_summaries WHERE thread_id=?").run(threadId);
  }
  /** A summary that covers no further run keeps the earlier boundary. */
  save(threadId: string, summary: string, through: string | null) {
    this.db
      .prepare(
        "INSERT INTO pi_summaries(thread_id,summary,through) VALUES(?,?,?) ON CONFLICT(thread_id) DO UPDATE SET summary=excluded.summary,through=COALESCE(excluded.through,pi_summaries.through)",
      )
      .run(threadId, summary, through);
  }
}
