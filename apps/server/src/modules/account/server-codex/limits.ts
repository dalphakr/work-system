import {
  afterTransaction,
  type Database,
  transactionAnnouncements,
} from "@work-system/db";
import { models, workspaces } from "@work-system/db/schema/account";
import {
  type AccountWindow,
  accountWindow,
  mergeAccountWindows,
} from "@work-system/protocol/account-windows";
import { eq } from "drizzle-orm";
import { context } from "../../../context.ts";
import type { CommandContext } from "../../../registry.ts";

export function limitReporter(
  ctx: CommandContext,
  row: typeof models.$inferSelect,
) {
  const announcements = transactionAnnouncements();
  let latest: AccountWindow[] | undefined;
  let saved: AccountWindow[] | undefined;
  let writing: Promise<void> | undefined;
  async function persist(
    db: Database,
    incoming: AccountWindow[],
    opportunistic: boolean,
  ) {
    // A command may already hold the workspace or registration. A live notice
    // must never wait on those locks while occupying the announcements pool.
    const mode = opportunistic ? { skipLocked: true as const } : {};
    return db.transaction(async (tx) => {
      const [workspace] = await tx
        .select({ id: workspaces.id })
        .from(workspaces)
        .where(eq(workspaces.id, row.workspaceId))
        .for("update", mode);
      if (!workspace) return false;
      const [current] = await tx
        .select()
        .from(models)
        .where(eq(models.id, row.id))
        .for("no key update", mode);
      if (!current) return false;
      if (
        !current.subscriptionBound ||
        current.subscriptionGeneration !== row.subscriptionGeneration
      )
        return true;
      const previous = accountWindow.array().parse(current.accountWindows);
      const windows = mergeAccountWindows(previous, incoming);
      if (JSON.stringify(previous) !== JSON.stringify(windows)) {
        await tx
          .update(models)
          .set({ accountWindows: windows })
          .where(eq(models.id, row.id));
        await context(tx, ctx.actor).emit(
          "aiModel.updated",
          { id: row.id },
          { type: "workspace" },
        );
      }
      return true;
    });
  }
  async function publish() {
    while (latest && latest !== saved) {
      const snapshot = latest;
      if (!(await persist(announcements, snapshot, true))) return;
      saved = snapshot;
    }
  }
  // The final read and any notices skipped due to contention survive a
  // rollback. Do not repeat a successful live write.
  afterTransaction(async (db) => {
    await writing;
    if (latest && latest !== saved) await persist(db, latest, false);
  });
  return (windows: AccountWindow[]) => {
    latest = windows;
    writing ??= publish()
      .catch((error) =>
        console.error("Could not publish Codex quota windows", error),
      )
      .finally(() => {
        writing = undefined;
      });
  };
}
