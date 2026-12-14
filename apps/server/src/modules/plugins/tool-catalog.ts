import { createHash } from "node:crypto";
import { pluginToolCatalogs } from "@work-system/db/schema/plugins";
import {
  type catalogDevice,
  offeredTool,
  type pluginCommands,
  type pluginRun,
  pluginToolAnnotations,
  type toolCatalogProof,
} from "@work-system/protocol/plugins";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { type CommandContext, CommandError } from "../../registry.ts";
import { matchesDevice } from "../agent-runs/device.ts";
import { observedCatalog } from "./device-runtime.ts";
import { catalog, type Tool } from "./package.ts";
import { forbidden, installation, installed, releaseInfo } from "./releases.ts";
import { connectionStatus } from "./remote-oauth.ts";

const metadata = z.object({
  ui: z
    .object({
      visibility: z.array(z.string()).optional(),
      resourceUri: z.string().optional(),
    })
    .optional(),
  "openai/outputTemplate": z.string().optional(),
});
export function modelResource(tool: Tool) {
  const m = metadata.parse(tool._meta ?? {});
  if (m.ui?.visibility && !m.ui.visibility.includes("model")) return undefined;
  const uri = m.ui?.resourceUri ?? m["openai/outputTemplate"];
  return uri?.startsWith("ui://") ? uri : null;
}
function authenticateDevice(
  ctx: CommandContext,
  proof: z.output<typeof catalogDevice>,
) {
  if (ctx.actor.agentId || !matchesDevice(proof.deviceId, proof.deviceKey))
    throw forbidden();
}
export async function getToolCatalog(
  ctx: CommandContext,
  device: z.output<typeof pluginCommands.toolCatalog.input>,
) {
  authenticateDevice(ctx, device);
  const tools: z.output<typeof offeredTool>[] = [];
  for (const { plugin: p, catalog: raw } of await installed(ctx)) {
    if (!p.enabled) continue;
    const base = catalog.parse(raw);
    const r =
      p.executionLocation === "device"
        ? await observedCatalog(ctx, p.activeReleaseId, device.deviceId, base)
        : base;
    if (
      p.sourceType === "remote" &&
      r.metadata.requiresOAuth &&
      !(
        await connectionStatus(ctx, {
          key: p.id,
          pluginId: p.id,
          endpoint: p.path,
        })
      ).connected
    )
      continue;
    for (const t of r.tools) {
      const resource = modelResource(t);
      if (resource === undefined) continue;
      const annotations = device.annotations
        ? pluginToolAnnotations.safeParse(t.annotations).data
        : undefined;
      tools.push({
        pluginId: p.id,
        pluginName: p.name,
        releaseId: p.activeReleaseId,
        toolName: t.name,
        resource,
        runOn: p.executionLocation,
        description: t.description,
        inputSchema: t.inputSchema,
        ...(annotations && { annotations }),
      });
    }
  }
  const digest = createHash("sha256")
    .update(JSON.stringify(tools))
    .digest("hex");
  const key = {
    workspaceId: ctx.actor.workspaceId,
    memberId: ctx.actor.memberId,
    deviceId: device.deviceId,
    digest,
  };
  const saved = await ctx.db
    .insert(pluginToolCatalogs)
    .values({ ...key, tools })
    .onConflictDoNothing()
    .returning({ id: pluginToolCatalogs.id });
  const [issued] = saved.length
    ? saved
    : await ctx.db
        .select({ id: pluginToolCatalogs.id })
        .from(pluginToolCatalogs)
        .where(
          and(
            eq(pluginToolCatalogs.workspaceId, key.workspaceId),
            eq(pluginToolCatalogs.memberId, key.memberId),
            eq(pluginToolCatalogs.deviceId, key.deviceId),
            eq(pluginToolCatalogs.digest, digest),
          ),
        );
  if (!issued) throw forbidden();
  return { toolCatalogId: issued.id, tools };
}
const invalid = () =>
  new CommandError(
    "invalid_input",
    "The device catalog does not verify the selected tool.",
  );
export async function confirmedTools(
  ctx: CommandContext,
  proof: z.output<typeof toolCatalogProof>,
  selected: z.output<typeof pluginRun.shape.tools>,
) {
  authenticateDevice(ctx, proof);
  return confirmedCatalogTools(ctx, proof, selected);
}
export async function confirmedCatalogTools(
  ctx: CommandContext,
  proof: Pick<z.output<typeof toolCatalogProof>, "toolCatalogId" | "deviceId">,
  selected: z.output<typeof pluginRun.shape.tools>,
) {
  const [record] = await ctx.db
    .select()
    .from(pluginToolCatalogs)
    .where(
      and(
        eq(pluginToolCatalogs.id, proof.toolCatalogId),
        eq(pluginToolCatalogs.workspaceId, ctx.actor.workspaceId),
        eq(pluginToolCatalogs.memberId, ctx.actor.memberId),
        eq(pluginToolCatalogs.deviceId, proof.deviceId),
      ),
    );
  if (!record) throw forbidden();
  const offered = z.array(offeredTool).parse(record.tools);
  const declared = [];
  for (const ref of selected) {
    const original = offered.find(
      (t) =>
        t.pluginId === ref.pluginId &&
        t.releaseId === ref.releaseId &&
        t.toolName === ref.toolName,
    );
    if (!original) throw invalid();
    const p = await installation(ctx, ref.pluginId, { lock: true });
    if (!p.enabled) throw forbidden();
    const r = await releaseInfo(ctx, p, ref.releaseId);
    if (
      p.sourceType === "remote" &&
      r.catalog.metadata.requiresOAuth &&
      !(
        await connectionStatus(ctx, {
          key: p.id,
          pluginId: p.id,
          endpoint: p.path,
        })
      ).connected
    )
      throw forbidden();
    if (
      p.executionLocation !== original.runOn ||
      (original.runOn === "device" && p.activeReleaseId !== ref.releaseId)
    )
      throw forbidden();
    const tools =
      p.executionLocation === "device"
        ? (await observedCatalog(ctx, ref.releaseId, proof.deviceId, r.catalog))
            .tools
        : r.catalog.tools;
    const t = tools.find((t) => t.name === ref.toolName);
    if (!t || modelResource(t) !== original.resource) throw invalid();
    declared.push({
      ...ref,
      pluginName: original.pluginName,
      resource: original.resource,
    });
  }
  return declared;
}
