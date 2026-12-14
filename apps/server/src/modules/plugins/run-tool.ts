import { pluginToolCatalogs } from "@work-system/db/schema/plugins";
import {
  offeredTool,
  pluginCommands,
  pluginToolAnnotations,
  runToolArgs,
} from "@work-system/protocol/plugins";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import {
  type CommandContext,
  CommandError,
  type Registry,
} from "../../registry.ts";
import { caller } from "./bridge.ts";
import { askMember } from "./input-requests.ts";
import { forbidden, installation, releaseInfo } from "./releases.ts";
import { withInstalledClient } from "./remote.ts";
import { connectionRequired } from "./remote-client.ts";
import { connectionStatus } from "./remote-oauth.ts";
import { modelResource } from "./tool-catalog.ts";
import { currentRun } from "./widget-results.ts";

async function resolve(
  ctx: CommandContext,
  args: z.output<typeof runToolArgs>,
) {
  const { run } = await currentRun(ctx);
  const ref = run.tools.find(
    (t) => t.pluginId === args.pluginId && t.toolName === args.toolName,
  );
  if (!run.toolCatalogId || !ref) throw forbidden();
  const [snapshot] = await ctx.db
    .select({ tools: pluginToolCatalogs.tools })
    .from(pluginToolCatalogs)
    .where(
      and(
        eq(pluginToolCatalogs.id, run.toolCatalogId),
        eq(pluginToolCatalogs.memberId, run.memberId),
        eq(pluginToolCatalogs.workspaceId, run.workspaceId),
      ),
    );
  const offer =
    snapshot &&
    z
      .array(offeredTool)
      .parse(snapshot.tools)
      .find(
        (t) =>
          t.pluginId === ref.pluginId &&
          t.releaseId === ref.releaseId &&
          t.toolName === ref.toolName,
      );
  if (!offer || offer.runOn !== "server") throw forbidden();
  const p = await installation(ctx, ref.pluginId, { lock: true });
  if (!p.enabled || p.executionLocation !== "server") throw forbidden();
  if (p.activeReleaseId !== ref.releaseId)
    throw new CommandError(
      "release_changed",
      "Start a run with the current plugin release.",
      409,
    );
  const release = await releaseInfo(ctx, p, ref.releaseId);
  const tool = release.catalog.tools.find((t) => t.name === ref.toolName);
  if (!tool || modelResource(tool) !== offer.resource) throw forbidden();
  if (
    p.sourceType === "remote" &&
    release.catalog.metadata.requiresOAuth &&
    !(
      await connectionStatus(ctx, {
        key: p.id,
        pluginId: p.id,
        endpoint: p.path,
      })
    ).connected
  )
    throw connectionRequired();
  const hints = pluginToolAnnotations.safeParse(tool.annotations);
  return {
    p,
    release,
    effect: {
      pluginId: p.id,
      releaseId: release.id,
      pluginDisplayName: release.catalog.metadata.displayName,
      toolName: ref.toolName,
      toolTitle:
        (typeof tool.title === "string" && tool.title) ||
        (hints.success && hints.data.title) ||
        ref.toolName,
      input: args.input,
      // The card shows a tool the plugin marks destructive (04 15-2).
      ...(hints.success && hints.data.destructiveHint && { destructive: true }),
    },
    requiresApproval: !hints.success || hints.data.readOnlyHint !== true,
  };
}
export function registerRunTool(registry: Registry) {
  const cmd = pluginCommands.callRunTool;
  registry.onAgentAction(cmd.name, async (raw, ctx) => {
    const { requiresApproval, effect } = await resolve(
      ctx,
      runToolArgs.parse(raw),
    );
    return { requiresApproval, effect };
  });
  registry.register(cmd, async (args, ctx) => {
    if (
      ctx.approvedAction?.command !== cmd.name ||
      ctx.approvedAction.callId !== args.callId
    )
      throw forbidden();
    const { p, release } = await resolve(ctx, args);
    const who = await caller(ctx);
    // The tool can ask the member for input in the Agent's reply (07 PB-09).
    const asking = askMember(
      ctx,
      { callId: args.callId },
      { pluginId: p.id, displayName: release.catalog.metadata.displayName },
    );
    try {
      return await withInstalledClient(ctx, p, release, async (client) =>
        cmd.output.parse(
          await client.rpc(
            "tools/call",
            {
              name: args.toolName,
              arguments: args.input,
              _meta: { "work-system/caller": who },
            },
            undefined,
            asking.onRequest,
          ),
        ),
      );
    } finally {
      asking.end();
    }
  });
}
