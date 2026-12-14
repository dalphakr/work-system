import type { Database } from "@work-system/db";
import { members } from "@work-system/db/schema/account";
import { and, eq } from "drizzle-orm";
import { context } from "../../context.ts";
import { observeStructure, refreshIntervalMs } from "./catalog-cache.ts";

// Seed on startup and compare again every five minutes even with no open tab.
export function startStructureRefresh(
  db: Database,
  sqlAvailable: () => Promise<boolean>,
) {
  let running: Promise<void> | undefined;
  async function refresh() {
    const owners = await db
      .select({
        workspaceId: members.workspaceId,
        memberId: members.id,
        role: members.role,
      })
      .from(members)
      .where(and(eq(members.role, "owner"), eq(members.active, true)));
    for (const actor of owners) {
      await db
        .transaction((tx) =>
          observeStructure(
            context(tx, actor),
            actor.workspaceId,
            sqlAvailable,
            true,
          ),
        )
        .catch(() =>
          console.error(
            "Could not refresh Workspace RDB structure.",
            actor.workspaceId,
          ),
        );
    }
  }
  function tick() {
    running ??= refresh()
      .catch(() => console.error("Workspace RDB refresh failed."))
      .finally(() => {
        running = undefined;
      });
  }
  const timer = setInterval(tick, refreshIntervalMs);
  timer.unref();
  tick();
  return async () => {
    clearInterval(timer);
    await running;
  };
}
