import { createHash } from "node:crypto";
import {
  pluginAssetOperations as operations,
  pluginViews,
} from "@work-system/db/schema/plugins";
import type { pluginAssetCheck } from "@work-system/protocol/plugins";
import { and, eq, inArray } from "drizzle-orm";
import type { z } from "zod";
import { type CommandContext, CommandError } from "../../registry.ts";
import { forbidden } from "./releases.ts";

const changed = () =>
  new CommandError(
    "conflict",
    "The document or its pending asset operation changed.",
    409,
  );
export async function verifyAssets(
  ctx: CommandContext,
  instanceId: string,
  uri: string,
  asset: z.output<typeof pluginAssetCheck>,
) {
  // Serializes prepare, cancel and commit against other operations and view retirement.
  const [view] = await ctx.db
    .select({ saving: pluginViews.savingOnly })
    .from(pluginViews)
    .where(eq(pluginViews.id, instanceId))
    .for("update");
  if (!view) throw forbidden();
  if (view.saving)
    throw new CommandError(
      "plugin_unavailable",
      "The plugin is no longer available.",
      409,
    );
  if (asset.phase === "cancel") {
    // A cancel may arrive before a delayed preparation for the same input.
    await ctx.db
      .insert(operations)
      .values({ id: asset.operationId, instanceId, canceled: true })
      .onConflictDoNothing();
    // The sidecar always cleans its staged bytes, even if this view has closed.
    await ctx.db
      .update(operations)
      .set({ canceled: true })
      .where(
        and(
          eq(operations.id, asset.operationId),
          eq(operations.instanceId, instanceId),
        ),
      );
    return;
  }
  const binding = createHash("sha256")
    .update(JSON.stringify([uri, asset.sourceKey, asset.ifMatch]))
    .digest("hex");
  if (asset.phase === "prepare") {
    await ctx.db
      .insert(operations)
      .values({
        id: asset.operationId,
        instanceId,
        revision: asset.revision,
        binding,
        contentHash: asset.contentHash,
      })
      .onConflictDoNothing();
    const [row] = await ctx.db
      .select()
      .from(operations)
      .where(eq(operations.id, asset.operationId));
    if (
      !row ||
      row.instanceId !== instanceId ||
      row.contentHash !== asset.contentHash
    )
      throw forbidden();
    if (
      row.revision !== asset.revision ||
      row.binding !== binding ||
      row.canceled
    )
      throw changed();
    return;
  }
  const ids = asset.operationIds;
  const rows = await ctx.db
    .select()
    .from(operations)
    .where(inArray(operations.id, ids));
  if (
    rows.length !== ids.length ||
    rows.some((row) => row.instanceId !== instanceId)
  )
    throw forbidden();
  // A retry must use exactly the same operation group and finalized document.
  const commitHash = createHash("sha256")
    .update(JSON.stringify([asset.documentHash, [...ids].sort()]))
    .digest("hex");
  if (
    rows.some(
      (row) =>
        row.canceled ||
        row.binding !== binding ||
        row.revision === null ||
        row.revision + 1 !== asset.revision ||
        (row.commitHash !== null && row.commitHash !== commitHash),
    )
  )
    throw changed();
  await ctx.db
    .update(operations)
    .set({ commitHash })
    .where(inArray(operations.id, ids));
}
