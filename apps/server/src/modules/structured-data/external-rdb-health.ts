import { randomUUID } from "node:crypto";
import type { Database } from "@work-system/db";
import { externalRdbs as connections } from "@work-system/db/schema/external-rdb";
import { and, asc, eq, isNull, or, sql } from "drizzle-orm";
import { emitWorkspaceEvent } from "../../context.ts";
import { inspectExternalHealth } from "./external-rdb.ts";

// Each active registration is claimed once per minute across server instances.
// Do not hold a product transaction open while waiting on another database.
async function claim(db: Database, cutoff: string) {
  return db.transaction(async (tx) => {
    const [row] = await tx
      .select({ id: connections.id })
      .from(connections)
      .where(
        and(
          isNull(connections.archivedAt),
          or(
            isNull(connections.checkedAt),
            sql`${connections.checkedAt} < ${cutoff}::timestamptz`,
          ),
        ),
      )
      .orderBy(sql`${connections.checkedAt} nulls first`, asc(connections.id))
      .limit(1)
      .for("update", { skipLocked: true });
    if (!row) return;
    const [claimed] = await tx
      .update(connections)
      .set({ checkedAt: sql`clock_timestamp()`, checkId: randomUUID() })
      .where(eq(connections.id, row.id))
      .returning();
    return claimed;
  });
}
export async function checkExternalDatabases(
  db: Database,
  stopped: () => boolean = () => false,
) {
  const [clock] = await db.execute<{ cutoff: string }>(
    sql`select date_trunc('minute',clock_timestamp())::text cutoff`,
  );
  if (!clock) throw new Error("Database clock unavailable.");
  const cutoff = clock.cutoff;
  async function next() {
    while (!stopped()) {
      const row = await claim(db, cutoff);
      if (!row?.checkId) return;
      const checkId = row.checkId;
      const health = await inspectExternalHealth(row).catch(() => undefined);
      const unavailable = health === undefined;
      if (
        row.unavailable === unavailable &&
        (!health ||
          (row.canWrite === health.canWrite &&
            row.serverVersion === health.serverVersion))
      )
        continue;
      await db.transaction(async (tx) => {
        const [changed] = await tx
          .update(connections)
          .set({ unavailable, ...health })
          .where(
            and(
              eq(connections.id, row.id),
              eq(connections.checkId, checkId),
              isNull(connections.archivedAt),
            ),
          )
          .returning({ id: connections.id });
        if (changed)
          await emitWorkspaceEvent(
            tx,
            row.workspaceId,
            "rdb.updated",
            {
              rdbId: row.id,
              status: unavailable ? "unavailable" : "available",
              can_write: health?.canWrite ?? row.canWrite,
            },
            { type: "rdb", id: row.id },
          );
      });
    }
  }
  const workers = await Promise.allSettled([next(), next()]);
  for (const worker of workers)
    if (worker.status === "rejected") throw worker.reason;
}
export function startExternalRdbHealth(db: Database) {
  let stopped = false;
  let running: Promise<void> | undefined;
  const tick = () => {
    running ??= checkExternalDatabases(db, () => stopped)
      .catch(() => console.error("External database status check failed."))
      .finally(() => {
        running = undefined;
      });
  };
  const timer = setInterval(tick, 60_000);
  timer.unref();
  tick();
  return async () => {
    stopped = true;
    clearInterval(timer);
    await running;
  };
}
