import { createHash } from "node:crypto";
import {
  pluginViews,
  pluginReceivedWrites as writes,
} from "@work-system/db/schema/plugins";
import type {
  pluginCommands,
  pluginPendingSave,
} from "@work-system/protocol/plugins";
import { and, eq } from "drizzle-orm";
import type { z } from "zod";
import { type CommandContext, CommandError } from "../../registry.ts";
import { forbidden } from "./releases.ts";

export const pendingSaveOnly = () =>
  new CommandError(
    "plugin_unavailable",
    "Only the last pending edit can be saved.",
    409,
  );
const conflict = () =>
  new CommandError("conflict", "The pending edit changed.", 409);
type Pending = z.output<typeof pluginPendingSave>;
function digest(pending: Pending, sourceKey: string) {
  return createHash("sha256")
    .update(JSON.stringify([sourceKey, pending]))
    .digest("hex");
}
export async function recordEditing(
  ctx: CommandContext,
  id: string,
  folder: boolean,
  input: z.output<typeof pluginCommands.setEditing.input>,
) {
  const [view] = await ctx.db
    .select()
    .from(pluginViews)
    .where(eq(pluginViews.id, id))
    .for("update");
  if (!view) throw forbidden();
  if (view.savingOnly) throw pendingSaveOnly();
  const { dirty, pending, sourceKey } = input;
  if (pending && (!dirty || !sourceKey || Array.isArray(pending) !== folder))
    throw conflict();
  const revision =
    input.revision ??
    (pending && !Array.isArray(pending) ? pending.revision : undefined);
  if (pending && !Array.isArray(pending) && revision !== pending.revision)
    throw conflict();
  if (
    revision !== undefined &&
    view.pendingRevision !== null &&
    revision < view.pendingRevision
  )
    throw conflict();
  const next = pending && sourceKey ? digest(pending, sourceKey) : null;
  if (
    next &&
    revision !== undefined &&
    revision === view.pendingRevision &&
    view.pendingDigest &&
    next !== view.pendingDigest
  )
    throw conflict();
  await ctx.db
    .update(pluginViews)
    .set({
      dirty,
      pendingDigest:
        next ??
        (dirty && revision !== undefined && revision === view.pendingRevision
          ? view.pendingDigest
          : null),
      pendingRevision: dirty ? (revision ?? null) : null,
      ...(view.localReferenceVersion?.nonce &&
        ((dirty && revision !== view.localReferenceVersion.revision) ||
          (!dirty && view.dirty)) && {
          localReferenceVersion: { ...view.localReferenceVersion, nonce: null },
        }),
    })
    .where(eq(pluginViews.id, id));
}
export async function checkSave(
  ctx: CommandContext,
  id: string,
  root: string,
  folder: boolean,
  path: string,
  request: z.output<typeof pluginCommands.verifyView.input>,
) {
  const [view] = await ctx.db
    .select()
    .from(pluginViews)
    .where(eq(pluginViews.id, id))
    .for("update");
  if (!view) throw forbidden();
  const save = request.save;
  if (!save) {
    if (view.savingOnly) throw pendingSaveOnly();
    return;
  }
  const { pending, sourceKey, writeId } = save;
  if (Array.isArray(pending)) {
    if (
      !folder ||
      !path.startsWith(`${root}/`) ||
      !pending.some(
        (item) =>
          item.path === path.slice(root.length + 1) &&
          item.action === request.operation,
      )
    )
      throw forbidden();
  } else if (folder || root !== path || request.operation !== "write")
    throw forbidden();
  const proof = digest(pending, sourceKey);
  const where = and(eq(writes.instanceId, id), eq(writes.writeId, writeId));
  const [received] = await ctx.db.select().from(writes).where(where);
  if (received && received.digest !== proof) throw conflict();
  if (view.savingOnly && !received && view.pendingDigest !== proof)
    throw pendingSaveOnly();
  if (!received)
    await ctx.db
      .insert(writes)
      .values({ instanceId: id, writeId, digest: proof });
}
export async function finishSave(
  ctx: CommandContext,
  id: string,
  writeId: string,
) {
  await ctx.db
    .delete(writes)
    .where(and(eq(writes.instanceId, id), eq(writes.writeId, writeId)));
  return { ok: true as const };
}
