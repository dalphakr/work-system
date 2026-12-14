import { Buffer } from "node:buffer";
import { pluginReleases } from "@work-system/db/schema/plugins";
import type { pluginCommands } from "@work-system/protocol/plugins";
import { sql } from "drizzle-orm";
import { parse } from "yaml";
import type { z } from "zod";
import type { CommandContext } from "../../registry.ts";
import { assertRuntimeCaller } from "./device-runtime.ts";
import { catalog as releaseCatalog } from "./package.ts";
import { installed } from "./releases.ts";

type Input = z.output<typeof pluginCommands.skills.input>;

// The name and description a skill declares in its SKILL.md front matter.
// A skill without them is listed under its folder name (07 AG-04).
function describe(path: string, data: string | undefined) {
  const folder = path.split("/")[1] ?? path;
  const text = data ? Buffer.from(data, "base64").toString("utf8") : "";
  const front = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(text)?.[1];
  let fields: unknown;
  try {
    fields = front ? parse(front) : undefined;
  } catch {
    fields = undefined;
  }
  const field = (key: string) => {
    const value =
      fields && typeof fields === "object" ? Reflect.get(fields, key) : null;
    return typeof value === "string" ? value.trim() : "";
  };
  return {
    path,
    name: field("name") || folder,
    description: field("description"),
  };
}

// The skills of every enabled installation's active release, for the device
// that starts this member's Agent runs. A release the device already cached
// comes back without its files (07 AG-04).
export async function getSkills(ctx: CommandContext, input: Input) {
  assertRuntimeCaller(ctx, input);
  const cached = new Set(input.cachedReleaseIds);
  const plugins = [];
  for (const { plugin, catalog: raw } of await installed(ctx)) {
    const catalog = releaseCatalog.parse(raw);
    if (!plugin.enabled || !catalog.skills.length) continue;
    const releaseId = plugin.activeReleaseId;
    const whole = !cached.has(releaseId);
    const files = await ctx.db.execute<{ path: string; data: string }>(sql`
      select entry.key as path, entry.value as data
      from ${pluginReleases}, lateral jsonb_each_text(${pluginReleases.files}) as entry
      where ${pluginReleases.pluginId}=${plugin.id} and ${pluginReleases.id}=${releaseId}
        and (${whole} and starts_with(entry.key, 'skills/')
          or entry.key in (${sql.join(
            catalog.skills.map((path) => sql`${path}`),
            sql`, `,
          )}))
      order by entry.key collate "C"
    `);
    const data = new Map(files.map((file) => [file.path, file.data]));
    plugins.push({
      pluginId: plugin.id,
      releaseId,
      pluginName: catalog.metadata.displayName,
      skills: catalog.skills.map((path) => describe(path, data.get(path))),
      ...(whole && { files: Array.from(files) }),
    });
  }
  return { plugins };
}
