import { pluginReleases } from "@work-system/db/schema/plugins";
import type { pluginCommands } from "@work-system/protocol/plugins";
import { sql } from "drizzle-orm";
import type { z } from "zod";
import { type CommandContext, CommandError } from "../../registry.ts";
import { requireProject } from "../projects/access.ts";
import {
  forbidden,
  listActiveFileTypes,
  lockPluginChanges,
  missing,
} from "./releases.ts";

export async function getTemplate(
  ctx: CommandContext,
  input: z.output<typeof pluginCommands.getTemplate.input>,
) {
  if (ctx.actor.agentId) throw forbidden();
  await requireProject(ctx, input.projectId, true);
  // Default selection and activation use the same lock; return one release's snapshot.
  await lockPluginChanges(ctx);
  const types = await listActiveFileTypes(ctx);
  const type = types.find(
    (t) =>
      t.kind === input.kind &&
      t.extension === input.extension &&
      (input.pluginId ? t.pluginId === input.pluginId : t.isDefault),
  );
  if (!type?.template) throw missing();
  if (input.releaseId && input.releaseId !== type.releaseId) {
    throw new CommandError(
      "revision_changed",
      "The active template has changed.",
      409,
    );
  }
  const prefix = `${type.template}/`;
  const files = await ctx.db.execute<{ path: string; data: string }>(sql`
    select substring(entry.key from char_length(${prefix}::text)+1) as path, entry.value as data
    from ${pluginReleases}, lateral jsonb_each_text(${pluginReleases.files}) as entry
    where ${pluginReleases.pluginId}=${type.pluginId} and ${pluginReleases.id}=${type.releaseId}
      and starts_with(entry.key, ${prefix})
    order by entry.key collate "C"
  `);
  const paths = new Set(files.map((file) => file.path));
  if (!files.length || type.required.some((path) => !paths.has(path))) {
    throw new CommandError(
      "invalid_plugin",
      "The active folder template is incomplete.",
      409,
    );
  }
  return {
    pluginId: type.pluginId,
    releaseId: type.releaseId,
    files: Array.from(files),
  };
}
