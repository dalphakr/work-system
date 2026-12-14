import type { pluginCommands } from "@work-system/protocol/plugins";
import { relativeFilePath } from "@work-system/protocol/projects";
import type { z } from "zod";
import type { CommandContext, Registry } from "../../registry.ts";
import { verifiedView } from "./bridge.ts";
import { mime } from "./files.ts";
import {
  forbidden,
  installation,
  missing,
  readReleaseFile,
  releaseInfo,
} from "./releases.ts";

function requireIconReader(ctx: CommandContext, expectedMemberId?: string) {
  if (
    ctx.actor.agentId ||
    (expectedMemberId && expectedMemberId !== ctx.actor.memberId)
  )
    throw forbidden();
}

function iconPath(raw: string | null) {
  const path = raw?.replace(/^\.\//, "");
  if (!path || !relativeFilePath.safeParse(path).success) throw missing();
  return path;
}

export async function installationIcon(
  ctx: CommandContext,
  {
    pluginId,
    releaseId,
    expectedMemberId,
  }: z.output<typeof pluginCommands.installationIcon.input>,
) {
  requireIconReader(ctx, expectedMemberId);
  const plugin = await installation(ctx, pluginId, { lock: "share" });
  if (!plugin.enabled || plugin.activeReleaseId !== releaseId) throw missing();
  const { catalog } = await releaseInfo(ctx, plugin, releaseId);
  if (catalog.metadata.icon === null) return null;
  const path = iconPath(catalog.metadata.icon);
  const mimeType = mime(path);
  if (!mimeType.startsWith("image/")) throw missing();
  return {
    mimeType,
    data: await readReleaseFile(ctx, plugin.id, releaseId, path),
  };
}

export async function fileTypeIcon(
  registry: Registry,
  ctx: CommandContext,
  {
    pluginId,
    releaseId,
    kind,
    extension,
    expectedMemberId,
    viewId,
  }: z.output<typeof pluginCommands.fileTypeIcon.input>,
) {
  requireIconReader(ctx, expectedMemberId);
  if (viewId) {
    const { input, t } = await verifiedView(registry, ctx, viewId);
    const file = t.file ?? t.attachment;
    if (
      "deviceSession" in input ||
      !file ||
      input.pluginId !== pluginId ||
      input.releaseId !== releaseId ||
      (input.folder ? "folder" : "file") !== kind ||
      !file.name.toLowerCase().endsWith(`.${extension}`)
    )
      throw missing();
  }
  const plugin = await installation(ctx, pluginId, { lock: "share" });
  if (!plugin.enabled || (!viewId && plugin.activeReleaseId !== releaseId))
    throw missing();
  const { catalog } = await releaseInfo(ctx, plugin, releaseId);
  const type = catalog.metadata.fileTypes.find(
    (t) => t.kind === kind && t.extension === extension,
  );
  if (!type) throw missing();
  const path = iconPath(type.icon ?? catalog.metadata.icon);
  if (!path.toLowerCase().endsWith(".svg")) throw missing();
  const data = await readReleaseFile(ctx, plugin.id, releaseId, path);
  return { mimeType: "image/svg+xml" as const, data };
}
