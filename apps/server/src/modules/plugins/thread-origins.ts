import { pluginThreadOrigins } from "@work-system/db/schema/plugins";
import { inArray } from "drizzle-orm";
import type { CommandContext } from "../../registry.ts";

// Callers pass already authorized thread IDs; this helper returns presentation metadata only.
export async function threadPluginOrigins(ctx: CommandContext, ids: string[]) {
  const result = ids.length
    ? await ctx.db
        .select()
        .from(pluginThreadOrigins)
        .where(inArray(pluginThreadOrigins.threadId, ids))
    : [];
  return new Map(result.map((r) => [r.threadId, r]));
}
