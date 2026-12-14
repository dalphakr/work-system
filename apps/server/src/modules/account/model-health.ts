import { afterTransaction } from "@work-system/db";
import { models, workspaces } from "@work-system/db/schema/account";
import { and, eq, sql } from "drizzle-orm";
import { context } from "../../context.ts";
import { type CommandContext, CommandError } from "../../registry.ts";

export type ModelRow = typeof models.$inferSelect;
type Reason = NonNullable<ModelRow["attentionReason"]>;
export class ProviderFailure extends CommandError {
  constructor(
    readonly reason: Exclude<Reason, "monthly_limit">,
    message: string,
    readonly resumesAt: Date | null = null,
  ) {
    super("model_unavailable", message, 502);
  }
}

export function providerReset(headers: Headers, now = Date.now()) {
  const retry = headers.get("retry-after");
  if (retry) {
    const ms = /^\d+(\.\d+)?$/.test(retry)
      ? now + Number(retry) * 1000
      : Date.parse(retry);
    if (Number.isFinite(new Date(ms).getTime()) && ms >= now)
      return new Date(ms);
  }
  for (const name of [
    "anthropic-ratelimit-tokens-reset",
    "anthropic-ratelimit-requests-reset",
    "x-ratelimit-reset",
    "x-ratelimit-reset-tokens",
    "x-ratelimit-reset-requests",
  ]) {
    const raw = headers.get(name);
    if (!raw) continue;
    let ms: number;
    if (/^\d+$/.test(raw)) ms = Number(raw) * (raw.length <= 10 ? 1000 : 1);
    else if (/^(?:\d+(?:\.\d+)?(?:ms|s|m|h))+$/.test(raw)) {
      ms = now;
      for (const part of raw.matchAll(/(\d+(?:\.\d+)?)(ms|s|m|h)/g))
        ms +=
          Number(part[1]) *
          (part[2] === "ms"
            ? 1
            : part[2] === "s"
              ? 1000
              : part[2] === "m"
                ? 60000
                : 3600000);
    } else ms = Date.parse(raw);
    if (Number.isFinite(new Date(ms).getTime()) && ms >= now)
      return new Date(ms);
  }
  return null;
}

export async function modelEvent(ctx: CommandContext, row: ModelRow) {
  await ctx.emit(
    "aiModel.updated",
    { id: row.id },
    row.scope === "workspace"
      ? { type: "workspace" }
      : { type: "member", id: row.creatorId },
  );
  if (row.scope === "workspace")
    await ctx.emit(
      "workspace_model.updated",
      { id: row.id },
      { type: "workspace" },
    );
}

// Lock order matches model configuration changes. A completed observation for
// old credentials or an older call cannot overwrite a repair.
export async function setHealth(
  ctx: CommandContext,
  row: ModelRow,
  reason: Reason | null,
  resumesAt: Date | null,
  observedAt: string,
) {
  await ctx.db
    .select({ id: workspaces.id })
    .from(workspaces)
    .where(eq(workspaces.id, row.workspaceId))
    .for("update");
  const [current] = await ctx.db
    .select()
    .from(models)
    .where(
      and(
        eq(models.id, row.id),
        eq(models.scope, "workspace"),
        eq(models.secret, row.secret),
        eq(models.modelId, row.modelId),
        row.serverCodex
          ? eq(models.subscriptionGeneration, row.subscriptionGeneration)
          : undefined,
        sql`(${models.healthObservedAt} is null or ${models.healthObservedAt} <= ${observedAt}::timestamptz)`,
      ),
    )
    .for("update");
  if (!current) return;
  await ctx.db
    .update(models)
    .set({ attentionReason: reason, resumesAt, healthObservedAt: observedAt })
    .where(eq(models.id, row.id));
  if (
    current.attentionReason !== reason ||
    current.resumesAt?.getTime() !== resumesAt?.getTime()
  )
    await modelEvent(ctx, current);
}
export async function observationTime(ctx: CommandContext) {
  const [clock] = await ctx.db.execute<{ at: string }>(
    sql`select clock_timestamp()::text as at`,
  );
  if (!clock) throw new Error("Missing model observation clock");
  return clock.at;
}
export async function observeFailure(
  ctx: CommandContext,
  row: ModelRow,
  error: unknown,
) {
  let reason: Reason;
  if (error instanceof ProviderFailure) reason = error.reason;
  else if (
    error instanceof CommandError &&
    error.code === "server_codex_signed_out"
  )
    reason = "signed_out";
  else if (
    error instanceof CommandError &&
    error.code === "server_codex_unavailable"
  )
    reason = "unreachable";
  else return;
  if (reason === "credentials_rejected" && row.method !== "api_key")
    reason = row.serverCodex ? "signed_out" : "unreachable";
  const reset = error instanceof ProviderFailure ? error.resumesAt : null;
  await deferHealth(ctx, row, reason, reset);
}
// A rolled-back provider call releases its model row before its health event can
// commit. Queued callers in this server must see the failure across that gap.
type PendingHealth = Pick<
  ModelRow,
  | "modelId"
  | "secret"
  | "subscriptionGeneration"
  | "healthObservedAt"
  | "attentionReason"
  | "resumesAt"
>;
const pending = new Map<string, PendingHealth>();
export function observedHealth(row: ModelRow) {
  const p = pending.get(row.id);
  return p &&
    p.modelId === row.modelId &&
    p.secret === row.secret &&
    p.subscriptionGeneration === row.subscriptionGeneration &&
    p.healthObservedAt === row.healthObservedAt
    ? p
    : row;
}
export async function deferHealth(
  ctx: CommandContext,
  row: ModelRow,
  reason: Reason | null,
  resumesAt: Date | null,
) {
  const at = await observationTime(ctx);
  const actor = ctx.actor;
  const marker = {
    modelId: row.modelId,
    secret: row.secret,
    subscriptionGeneration: row.subscriptionGeneration,
    healthObservedAt: row.healthObservedAt,
    attentionReason: reason,
    resumesAt,
  };
  afterTransaction(async (db) => {
    try {
      await db.transaction((tx) =>
        setHealth(context(tx, actor), row, reason, resumesAt, at),
      );
    } finally {
      if (pending.get(row.id) === marker) pending.delete(row.id);
    }
  });
  pending.set(row.id, marker);
}
