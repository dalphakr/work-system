import type { Database } from "@work-system/db";
import {
  channels,
  threads,
  transcriptBatches,
  transcriptPosts,
} from "@work-system/db/schema/conversations";
import { and, eq, inArray, isNull, lt, lte, sql } from "drizzle-orm";
import { emitWorkspaceEvent } from "../../context.ts";
import { retainPrefix } from "./models.ts";

// The recording never reaches this process. If a device disappears mid-pass,
// leave one recoverable thread instead of a permanent progress indicator.
export async function interruptMissingDevices(db: Database) {
  return db.transaction(async (tx) => {
    // Only active processing needs a heartbeat. A model choice can wait.
    const stale = and(
      inArray(transcriptPosts.status, [
        "receiving",
        "separating",
        "organizing",
      ]),
      lt(transcriptPosts.progressAt, sql`now() - interval '5 minutes'`),
    );
    const rows = await tx
      .select({
        id: threads.id,
        channelId: threads.channelId,
        workspaceId: channels.workspaceId,
        author: threads.authorId,
        private: threads.isPrivate,
      })
      .from(transcriptPosts)
      .innerJoin(threads, eq(threads.id, transcriptPosts.rootId))
      .innerJoin(channels, eq(channels.id, threads.channelId))
      .where(and(stale, isNull(threads.deletedAt)))
      .limit(20);
    for (const row of rows) {
      if (!row.author) continue;
      const [locked] = await tx
        .select({ id: threads.id })
        .from(threads)
        .where(and(eq(threads.id, row.id), isNull(threads.deletedAt)))
        .for("update", { skipLocked: true });
      if (!locked) continue;
      const [updated] = await tx
        .update(transcriptPosts)
        .set({
          status: "failed",
          modelFailed: false,
          personalPending: null,
          error: "The recording device disconnected. Retry on that device.",
        })
        .where(and(eq(transcriptPosts.rootId, row.id), stale))
        .returning({ id: transcriptPosts.rootId });
      if (!updated) continue;
      await retainPrefix(tx, row.id);
      await emitWorkspaceEvent(
        tx,
        row.workspaceId,
        "thread.updated",
        { channelId: row.channelId, threadId: row.id },
        row.private
          ? { type: "member", id: row.author }
          : { type: "thread", id: row.id },
      );
    }
    await tx
      .delete(transcriptBatches)
      .where(lte(transcriptBatches.expiresAt, sql`statement_timestamp()`));
    return rows.length;
  });
}
export function monitorRecordingDevices(db: Database) {
  let busy: Promise<unknown> | undefined;
  const timer = setInterval(() => {
    if (!busy)
      busy = interruptMissingDevices(db)
        .catch(() => {
          console.warn("Unable to check transcription progress.");
        })
        .finally(() => {
          busy = undefined;
        });
  }, 60_000);
  timer.unref();
  return async () => {
    clearInterval(timer);
    await busy;
  };
}
