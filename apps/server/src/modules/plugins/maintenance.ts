import { rm } from "node:fs/promises";
import { join } from "node:path";
import type { Database } from "@work-system/db";
import {
  pluginConnections,
  pluginDataRemovals,
  pluginMediaGrants,
  pluginToolResults,
} from "@work-system/db/schema/plugins";
import { eq, lt } from "drizzle-orm";
import { expiredUnboundResult } from "./result-expiry.ts";
import { stopAllPlugins } from "./runtime.ts";
import { dataRoot } from "./sandbox.ts";
export async function collectRemovedData(db: Database) {
  await db.transaction(async (tx) => {
    await tx
      .delete(pluginConnections)
      .where(lt(pluginConnections.expiresAt, new Date()));
    await tx
      .delete(pluginMediaGrants)
      .where(lt(pluginMediaGrants.expiresAt, new Date()));
    await tx.delete(pluginToolResults).where(expiredUnboundResult());
    const pending = await tx
      .select()
      .from(pluginDataRemovals)
      .limit(20)
      .for("update", { skipLocked: true });
    for (const { pluginId } of pending) {
      await rm(join(dataRoot(), "plugin-runtime", "data", pluginId), {
        recursive: true,
        force: true,
      });
      await tx
        .delete(pluginDataRemovals)
        .where(eq(pluginDataRemovals.pluginId, pluginId));
    }
  });
}
export function startPluginMaintenance(db: Database) {
  let running: Promise<void> | undefined;
  const tick = () => {
    running ??= collectRemovedData(db)
      .catch(() => console.error("Plugin data cleanup failed."))
      .finally(() => {
        running = undefined;
      });
  };
  const timer = setInterval(tick, 10000);
  timer.unref();
  tick();
  return async () => {
    clearInterval(timer);
    await stopAllPlugins();
    await running;
  };
}
