import { isDeepStrictEqual } from "node:util";
import { members } from "@work-system/db/schema/account";
import {
  type pluginCommands,
  type pluginFileItem,
  pluginMentionItem,
} from "@work-system/protocol/plugins";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import {
  type CommandContext,
  CommandError,
  type Registry,
} from "../../registry.ts";
import { requireChannel } from "../conversations/access.ts";
import { listProjects } from "../projects/access.ts";
import { caller, verifiedView } from "./bridge.ts";
import type { FileIndex } from "./file-index.ts";
import { listCustomFiles } from "./files.ts";
import { appVisible, type Tool } from "./package.ts";
import {
  forbidden,
  installation,
  missing,
  recognizedTypes,
  releaseInfo,
} from "./releases.ts";
import { withInstalledClient } from "./remote.ts";

type Source = z.infer<typeof pluginCommands.getMentionSource.input>;
type File = z.infer<typeof pluginFileItem>;

async function current(registry: Registry, ctx: CommandContext, input: Source) {
  if (ctx.actor.agentId) throw forbidden();
  const [member] = await ctx.db
    .select({ active: members.active })
    .from(members)
    .where(
      and(
        eq(members.id, ctx.actor.memberId),
        eq(members.workspaceId, ctx.actor.workspaceId),
      ),
    );
  if (!member?.active) throw forbidden();
  if ("channelId" in input) {
    await requireChannel(ctx, input.channelId, true);
  } else {
    const view = await verifiedView(registry, ctx, input.viewId);
    if (view.input.entrypoint !== "file" || !view.t.file?.writable)
      throw forbidden();
  }
  const p = await installation(ctx, input.pluginId);
  if (!p.enabled) throw missing();
  if (p.activeReleaseId !== input.releaseId)
    throw new CommandError(
      "release_changed",
      "Reload the app to search this release.",
      409,
    );
  return p;
}

function searchable(tool: Tool | undefined) {
  return (
    tool &&
    appVisible(tool) &&
    z.object({ readOnlyHint: z.literal(true) }).safeParse(tool.annotations)
      .success
  );
}

async function recheck(
  registry: Registry,
  ctx: CommandContext,
  input: Source,
  files: File[],
) {
  await current(registry, ctx, input);
  if (!files.length) return;
  const projects = new Map(
    (await listProjects(ctx, false, false)).map((p) => [p.id, p.identifier]),
  );
  if (files.some((f) => projects.get(f.projectId) !== f.projectIdentifier))
    throw missing();
}

function ownLink(uri: string, name: string) {
  const url = URL.parse(uri);
  return (
    url?.protocol === "plugin:" &&
    url.host === name &&
    !url.username &&
    !url.password
  );
}

export async function mentionSearch(
  registry: Registry,
  ctx: CommandContext,
  input: Source & { query?: string },
  index?: FileIndex,
) {
  const p = await current(registry, ctx, input);
  const release = await releaseInfo(ctx, p);
  const { metadata, tools } = release.catalog;
  const unavailable = { searchTool: null, items: [] };
  if (metadata.runOn === null || p.executionLocation === "device")
    return unavailable;
  return withInstalledClient(ctx, p, release, async (client) => {
    const searchTool = client.mentionSearchTool;
    if (!searchTool) return unavailable;
    const saved = tools.find((t) => t.name === searchTool);
    if (!searchable(saved)) return unavailable;
    const live = (await client.listTools()).find((t) => t.name === searchTool);
    if (
      !searchable(live) ||
      !isDeepStrictEqual(saved?.inputSchema, live?.inputSchema)
    )
      return unavailable;
    if (input.query === undefined) {
      await current(registry, ctx, input);
      return { searchTool, items: [] };
    }
    const types = await recognizedTypes(ctx, p, metadata.fileTypes);
    const files: File[] = [];
    for (const type of types) {
      const { items } = await listCustomFiles(ctx, type, index, types);
      files.push(...items);
    }
    const who = await caller(ctx);
    await recheck(registry, ctx, input, files);
    const response = await client.rpc("tools/call", {
      name: searchTool,
      arguments: { query: input.query },
      _meta: {
        "work-system/caller": who,
        "work-system/mentionFiles": files.map(({ name, resourceUri }) => ({
          name,
          resourceUri,
        })),
      },
    });
    await recheck(registry, ctx, input, files);
    const result = z
      .object({ items: z.array(pluginMentionItem) })
      .safeParse(response.structuredContent);
    if (response.isError || !result.success)
      throw new CommandError(
        "invalid_plugin",
        "The app returned an invalid mention search result.",
        502,
      );
    return {
      searchTool,
      items: result.data.items.filter((item) => ownLink(item.uri, p.name)),
    };
  });
}
