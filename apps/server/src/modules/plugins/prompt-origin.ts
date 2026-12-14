import { createHash } from "node:crypto";
import {
  pluginPromptRequests,
  pluginThreadOrigins,
  pluginViews,
} from "@work-system/db/schema/plugins";
import type { conversationCommands } from "@work-system/protocol/conversations";
import type { pluginCommands } from "@work-system/protocol/plugins";
import { and, eq, sql } from "drizzle-orm";
import type { z } from "zod";
import {
  type CommandContext,
  CommandError,
  type Registry,
} from "../../registry.ts";
import { postingParent } from "../agent-runs/posting-parent.ts";
import { confirmReservedPrompt } from "../agent-runs/reserved-turn.ts";
import { requireThread, type Thread } from "../conversations/access.ts";
import { verifiedView } from "./bridge.ts";
import { forbidden, installation, missing } from "./releases.ts";

type Reserve = z.output<typeof pluginCommands.reserveThreadPrompt.input>;
type Sync = z.output<typeof conversationCommands.syncPrivate.input>;
const digest = (value: string) =>
  createHash("sha256").update(value).digest("hex");
const conflict = () =>
  new CommandError(
    "conflict",
    "This prompt request does not match the original message.",
    409,
  );

export async function reserveThreadPrompt(
  registry: Registry,
  ctx: CommandContext,
  input: Reserve,
) {
  if (ctx.actor.agentId || !input.body.trim()) throw forbidden();
  const actor = ctx.actor;
  const parentId = input.parentThreadId ?? input.threadId;
  const viewHash = digest(input.viewId),
    bodyHash = digest(input.body);
  const root = await requireThread(ctx, input.threadId, "author");
  if (root.agentPostKind !== "thread" || !root.isPrivate) throw forbidden();
  await postingParent(ctx, root, parentId);
  await ctx.db.execute(
    sql`select pg_advisory_xact_lock(hashtextextended(${input.requestId},127))`,
  );
  const [saved] = await ctx.db
    .select()
    .from(pluginPromptRequests)
    .where(eq(pluginPromptRequests.requestId, input.requestId));
  if (saved) {
    if (
      saved.memberId !== actor.memberId ||
      saved.workspaceId !== actor.workspaceId
    )
      throw missing();
    if (
      saved.threadId !== root.id ||
      saved.parentThreadId !== parentId ||
      saved.viewHash !== viewHash ||
      saved.bodyHash !== bodyHash
    )
      throw conflict();
    return { requestId: saved.requestId, promptId: saved.promptId };
  }
  const view = await verifiedView(registry, ctx, input.viewId);
  const ticket = view.input;
  if (
    "deviceSession" in ticket ||
    !ticket.instanceId ||
    ticket.entrypoint !== "thread" ||
    view.t.threadId !== root.id
  )
    throw forbidden();
  const plugin = await installation(ctx, ticket.pluginId, { lock: "share" });
  if (!plugin.enabled || plugin.activeReleaseId !== ticket.releaseId)
    throw forbidden();
  const [active] = await ctx.db
    .select({ id: pluginViews.id })
    .from(pluginViews)
    .where(
      and(
        eq(pluginViews.id, ticket.instanceId),
        eq(pluginViews.installedPluginId, plugin.id),
        eq(pluginViews.savingOnly, false),
      ),
    )
    .for("share");
  if (!active) throw forbidden();
  const [reserved] = await ctx.db
    .insert(pluginPromptRequests)
    .values({
      requestId: input.requestId,
      workspaceId: actor.workspaceId,
      memberId: actor.memberId,
      threadId: root.id,
      parentThreadId: parentId,
      viewHash,
      bodyHash,
      pluginId: plugin.id,
      pluginName: view.name,
      displayName: view.displayName,
    })
    .returning({
      requestId: pluginPromptRequests.requestId,
      promptId: pluginPromptRequests.promptId,
    });
  if (!reserved) throw new Error("The prompt reservation was not saved.");
  return reserved;
}

export async function promptOrigin(
  ctx: CommandContext,
  input: Sync,
  existing?: Thread,
) {
  if (input.pluginMessageTurn && !input.pluginMessageRequestId)
    throw conflict();
  if (!input.pluginMessageRequestId && existing) return;
  const [request] = await ctx.db
    .select()
    .from(pluginPromptRequests)
    .where(eq(pluginPromptRequests.promptId, input.id))
    .for("update");
  if (!request && !input.pluginMessageRequestId) return;
  if (
    !request ||
    request.memberId !== ctx.actor.memberId ||
    request.workspaceId !== ctx.actor.workspaceId ||
    ctx.actor.agentId
  )
    throw missing();
  if (
    input.pluginMessageRequestId !== request.requestId ||
    input.kind !== "prompt" ||
    input.revision !== 1 ||
    input.agentName !== undefined ||
    input.aiThreadId !== request.threadId ||
    input.parentThreadId !== request.parentThreadId ||
    digest(input.body) !== request.bodyHash
  )
    throw conflict();
  if (existing) {
    const [origin] = await ctx.db
      .select({ id: pluginThreadOrigins.pluginId })
      .from(pluginThreadOrigins)
      .where(eq(pluginThreadOrigins.threadId, existing.id));
    if (existing.agentPostKind !== "prompt" || origin?.id !== request.pluginId)
      throw conflict();
    if (input.pluginMessageTurn)
      await confirmReservedPrompt(ctx, request, input.pluginMessageTurn, true);
    return;
  }
  const root = await requireThread(ctx, request.threadId, "author");
  if (
    !root.isPrivate ||
    root.agentPostKind !== "thread" ||
    root.channelId !== input.channelId
  )
    throw forbidden();
  if (input.pluginMessageTurn)
    await confirmReservedPrompt(ctx, request, input.pluginMessageTurn, false);
  else if (request.turnRunId) throw conflict();
  return {
    threadId: input.id,
    pluginId: request.pluginId,
    pluginName: request.pluginName,
    displayName: request.displayName,
  };
}
