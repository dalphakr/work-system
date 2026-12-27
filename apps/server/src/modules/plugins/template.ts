import { pluginReleases } from "@work-system/db/schema/plugins";
import { validFileTemplate } from "@work-system/plugin-runtime";
import type { pluginCommands } from "@work-system/protocol/plugins";
import { selectFileTemplate } from "@work-system/protocol/projects";
import { sql } from "drizzle-orm";
import type { z } from "zod";
import {
  type CommandContext,
  CommandError,
  isAgentActor,
} from "../../registry.ts";
import { requireProject } from "../projects/access.ts";
import {
  forbidden,
  listActiveFileTypes,
  lockPluginChanges,
  missing,
  readReleaseFile,
} from "./releases.ts";

export async function getTemplate(
  ctx: CommandContext,
  input: z.output<typeof pluginCommands.getTemplate.input>,
) {
  if (isAgentActor(ctx.actor)) throw forbidden();
  // Default selection and activation use the same lock; return one release's snapshot.
  await lockPluginChanges(ctx);
  await requireProject(ctx, input.projectId, true);
  const types = await listActiveFileTypes(ctx);
  const type = selectFileTemplate(
    input.pluginId ? types.filter((t) => t.pluginId === input.pluginId) : types,
    input.extension,
    input.kind,
  );
  if (!type?.template) throw missing();
  if (input.releaseId && input.releaseId !== type.releaseId) {
    throw new CommandError(
      "revision_changed",
      "The active template has changed.",
      409,
    );
  }
  if (type.kind === "file") {
    const { pluginId, releaseId, template: path } = type;
    const data = await readReleaseFile(ctx, pluginId, releaseId, path);
    const bytes = Buffer.from(data, "base64");
    // Older installations could declare arbitrary, unchecked file templates.
    if (
      type.required.length ||
      bytes.toString("base64") !== data ||
      !validFileTemplate(type.extension, path, bytes)
    )
      throw new CommandError(
        "invalid_plugin",
        "The active file template is invalid.",
        409,
      );
    return { pluginId, releaseId, files: [{ path, data }] };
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
