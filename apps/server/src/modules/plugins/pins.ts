import { lockTarget } from "@work-system/db";
import { members } from "@work-system/db/schema/account";
import { pluginReleases, plugins } from "@work-system/db/schema/plugins";
import { and, asc, eq, inArray } from "drizzle-orm";
import { type CommandContext, CommandError } from "../../registry.ts";
import { catalog } from "./package.ts";
import { globalStatus } from "./releases.ts";

export async function checkPins(ctx: CommandContext, ids: string[]) {
  if (!ids.length) return;
  // Serialize pin updates with installation removal without locking other accounts.
  const apps = await ctx.db
    .select({
      id: plugins.id,
      enabled: plugins.enabled,
      executionLocation: plugins.executionLocation,
      catalog: pluginReleases.catalog,
    })
    .from(plugins)
    .innerJoin(pluginReleases, eq(plugins.activeReleaseId, pluginReleases.id))
    .where(
      and(
        eq(plugins.workspaceId, ctx.actor.workspaceId),
        inArray(plugins.id, ids),
      ),
    )
    .orderBy(asc(plugins.id))
    .for("share", { of: lockTarget(plugins) });
  const [member] = await ctx.db
    .select({ pins: members.pinnedPlugins })
    .from(members)
    .where(eq(members.id, ctx.actor.memberId))
    .for("no key update");
  const previous = new Set(member?.pins ?? []);
  // Pins accept the apps the Custom Apps list opens as Global, including a
  // device installation no device has started yet.
  if (
    apps.length !== ids.length ||
    apps.some(
      (app) =>
        !previous.has(app.id) &&
        (!app.enabled ||
          globalStatus(app, catalog.parse(app.catalog).metadata) === "absent"),
    )
  )
    throw new CommandError("not_found", "This app cannot be pinned.", 404);
}
