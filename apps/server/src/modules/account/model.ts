import { createHmac } from "node:crypto";
import type { Database, Transaction } from "@work-system/db";
import {
  models,
  modelUsage,
  serverLogins,
  workspaces,
} from "@work-system/db/schema/account";
import { threads, transcriptPosts } from "@work-system/db/schema/conversations";
import {
  aiModelCommands as commands,
  modelCommands,
  modelOptions,
  type modelPurpose,
} from "@work-system/protocol";
import { accountWindow } from "@work-system/protocol/account-windows";
import type { agentModelUsage } from "@work-system/protocol/agent-runs";
import type { modelCatalogItem } from "@work-system/protocol/ai-model";
import {
  and,
  asc,
  count,
  desc,
  eq,
  gte,
  isNotNull,
  isNull,
  lte,
  sql,
} from "drizzle-orm";
import type { z } from "zod";
import { context } from "../../context.ts";
import {
  type Actor,
  type CommandContext,
  CommandError,
  isAgentActor,
  type Registry,
  requireRole,
  type TransactionRunner,
} from "../../registry.js";
import { authSecret, deriveSecretKey } from "../../secret-key.ts";
import { findThread, visibleChannel } from "../conversations/access.ts";
import {
  deferHealth,
  modelEvent as event,
  observationTime,
  observedHealth,
  observeFailure,
  ProviderFailure,
  setHealth,
} from "./model-health.ts";
import {
  type Credentials,
  complete,
  discover,
  encrypt,
  endpoint,
  providerCatalog,
  readCredentials,
} from "./model-provider.js";
import { withModelSlot } from "./server-codex/admission.ts";
import { account, sampleText, serverModels } from "./server-codex/index.js";
import { limitReporter } from "./server-codex/limits.ts";
import {
  creationLogin,
  discardHome,
  listServerLogins,
  purgeServerLogins,
  requireSubscriptionConsent,
} from "./server-codex/logins.ts";
import {
  dedicatedCodexHome,
  homeKey,
  withConnection,
} from "./server-codex/rpc.ts";

type Row = typeof models.$inferSelect;
type Option = z.output<typeof modelOptions>[number];
type Target = { aiModelId: string; modelId: string };
type Create = z.output<typeof commands.create.input> & {
  personalAccountKey?: string;
};
const key = () => authSecret();
function available(row: Row) {
  if (
    row.serverCodex &&
    row.method === "subscription" &&
    row.provider === "chatgpt"
  )
    return row.scope === "workspace";
  return (
    row.scope === "workspace" &&
    row.method !== "subscription" &&
    row.provider !== "chatgpt" &&
    row.provider !== "claude"
  );
}
function denyGrant(): never {
  throw new CommandError(
    "workspace_subscription_pending",
    "Use the administrator login on this server. Personal credentials are not accepted.",
    409,
  );
}
function serverRegistration(
  scope: Row["scope"],
  method: Row["method"],
  provider: Row["provider"],
  input: { grant?: unknown; apiKey?: string; baseUrl?: string },
) {
  if (scope === "personal") {
    if (
      input.apiKey !== undefined ||
      input.grant !== undefined ||
      input.baseUrl !== undefined
    )
      throw new CommandError(
        "private_credentials",
        "Keep personal endpoints and credentials on your device.",
      );
    return false;
  }
  if (input.grant !== undefined) denyGrant();
  if (
    method !== "subscription" &&
    provider !== "chatgpt" &&
    provider !== "claude"
  )
    return false;
  if (
    provider !== "chatgpt" ||
    method !== "subscription" ||
    input.apiKey !== undefined ||
    input.baseUrl !== undefined
  )
    denyGrant();
  return true;
}
function choices(row: Pick<Row, "choices" | "modelId" | "alias">): Option[] {
  return row.choices.length
    ? row.choices
    : [{ modelId: row.modelId, alias: row.alias, enabled: true }];
}
function lostDefault(row: Row) {
  return (
    row.workspaceDefault &&
    !choices(row).some((c) => c.enabled && c.modelId === row.modelId)
  );
}
// Personal connections live on the device. Server subscriptions are bound to
// their own login directory, not to the placeholder in the endpoint column.
async function connection(row: Row): Promise<Credentials | null> {
  if (row.scope === "personal" || row.method === "subscription")
    return { baseUrl: "", apiKey: "" };
  // Installation and database failures must still fail the request. Isolate
  // only a single stored value that cannot be opened or decoded.
  const secret = await key();
  let saved: Credentials;
  try {
    saved = readCredentials(row, secret);
  } catch {
    return null;
  }
  return commands.create.input.shape.baseUrl.safeParse(saved.baseUrl).success
    ? saved
    : null;
}

function unreadableConnection(): never {
  throw new CommandError(
    "model_needs_attention",
    "The server can't read the saved connection for this model.",
    409,
  );
}

function healthState(row: Row) {
  const health = observedHealth(row);
  const expired = health.resumesAt && health.resumesAt.getTime() <= Date.now();
  const reason =
    row.serverCodex && row.scope === "workspace" && !row.subscriptionBound
      ? ("signed_out" as const)
      : lostDefault(row)
        ? ("default_model_unavailable" as const)
        : expired
          ? null
          : health.attentionReason === "monthly_limit"
            ? ("usage_limit" as const)
            : health.attentionReason;
  return {
    reason,
    resumesAt:
      reason === "usage_limit"
        ? (health.resumesAt?.toISOString() ?? null)
        : null,
  };
}
function enabledChoice(row: Row, modelId: string) {
  return choices(row).some((c) => c.enabled && c.modelId === modelId);
}
function targetKey(target: Target) {
  return `${target.aiModelId}/${target.modelId}`;
}
// Rule 12-23 (2): a model leaves the fallback order once it is no longer an
// enabled workspace model or once it is the default model.
function validFallback(all: Row[], order: ReadonlyArray<Target>) {
  const first = all.find(available);
  return order.filter((entry) => {
    const row = all.find((r) => r.id === entry.aiModelId);
    return (
      !!row &&
      available(row) &&
      enabledChoice(row, entry.modelId) &&
      !(row.id === first?.id && row.modelId === entry.modelId)
    );
  });
}
async function storedFallback(ctx: CommandContext) {
  const [workspace] = await ctx.db
    .select({ order: workspaces.modelFallbackOrder })
    .from(workspaces)
    .where(eq(workspaces.id, ctx.actor.workspaceId));
  return workspace?.order ?? [];
}
// Callers hold the workspace lock, as every model configuration change does.
async function pruneFallbackOrder(ctx: CommandContext) {
  const stored = await storedFallback(ctx);
  const kept = validFallback(await rows(ctx), stored);
  if (kept.length !== stored.length)
    await ctx.db
      .update(workspaces)
      .set({ modelFallbackOrder: kept })
      .where(eq(workspaces.id, ctx.actor.workspaceId));
}
// Rule 12-23 (7): a provider limit without a known reset is rechecked by
// calling the default again five minutes after the last check.
function recheckDue(row: Row) {
  const health = observedHealth(row);
  return (
    health === row &&
    healthState(row).reason === "usage_limit" &&
    !row.resumesAt &&
    (!row.healthObservedAt ||
      Date.parse(row.healthObservedAt) <= Date.now() - 300_000)
  );
}
// Rule 12-23: the default model, then the fallback order, keeping only the
// models the server can call now.
async function callableTargets(ctx: CommandContext, registrations?: Row[]) {
  const all = registrations ?? (await rows(ctx));
  const first = all.find(available);
  const targets: Target[] = [];
  const firstUnreadable = first && !(await connection(first));
  if (
    first &&
    !firstUnreadable &&
    (!healthState(first).reason || recheckDue(first))
  )
    targets.push({ aiModelId: first.id, modelId: first.modelId });
  for (const entry of validFallback(all, await storedFallback(ctx))) {
    const row = all.find((r) => r.id === entry.aiModelId);
    if (row && !healthState(row).reason && (await connection(row)))
      targets.push(entry);
  }
  return { first, firstUnreadable, targets };
}
// The model a server task starts with: the default model, or the first
// fallback the server can call while the default needs attention (12-23).
export async function readWorkspaceDefault(ctx: CommandContext) {
  const { first, firstUnreadable, targets } = await callableTargets(ctx);
  if (!first) return null;
  const [target] = targets;
  if (target)
    return {
      aiModelId: target.aiModelId,
      modelId: target.modelId,
      status: "ready" as const,
      reason: null,
      resumesAt: null,
    };
  return {
    aiModelId: first.id,
    modelId: first.modelId,
    status: "needs_attention" as const,
    ...(firstUnreadable
      ? { reason: "unreachable" as const, resumesAt: null }
      : healthState(first)),
  };
}
function personalTextModel(row: Row, memberId: string) {
  return (
    row.scope === "personal" &&
    row.creatorId === memberId &&
    row.method !== "subscription" &&
    row.provider !== "chatgpt" &&
    row.provider !== "claude"
  );
}

type RecordingTarget = Target & {
  modelScope: "workspace" | "personal";
  selectionKey: string | null;
  confirmedCost: boolean;
};
type RecordingChoice = Target & {
  name: string;
  costNotice?: "premium" | "unpriced";
  selectionKey?: string;
};

// Apply the connection-method contract again to stored registrations.
// A local_llm label alone must never exempt a first-party API from consent.
function transcriptionMethod(row: Row) {
  switch (row.method) {
    case "local_llm":
      return (
        row.provider === "ollama" ||
        row.provider === "lmstudio" ||
        (row.scope === "workspace" && row.provider === "compatible")
      );
    case "api_key":
      return (
        row.provider === "openai" ||
        row.provider === "anthropic" ||
        row.provider === "compatible"
      );
    case "subscription":
      return (
        row.scope === "workspace" &&
        row.provider === "chatgpt" &&
        row.serverCodex &&
        row.subscriptionBound
      );
  }
}

function transcriptionTextModel(id: string) {
  return !/(?:^|[-_./:])(?:embed(?:ding)?s?|rerank(?:er)?|moderation|whisper|transcribe|tts|realtime|audio|image|video|sora|dall-e)(?:$|[-_./:])/i.test(
    id,
  );
}

// The provider label alone does not establish where a local engine sends
// requests. Personal endpoints are intentionally unavailable to the server.
function directLocalRecording(row: Row, saved: Credentials) {
  if (row.scope !== "workspace" || !saved.baseUrl || saved.apiKey) return false;
  const { hostname, pathname } = new URL(saved.baseUrl);
  return (
    ["localhost", "127.0.0.1", "[::1]"].includes(hostname) &&
    /^\/v1\/?$/.test(pathname)
  );
}

function premiumRecordingModel(id: string) {
  const name = id
    .toLowerCase()
    .replace(/^(?:openai|anthropic)\//, "")
    .replace(/:latest$/, "");
  const openai = name.replace(/-\d{4}-\d{2}-\d{2}$/, "");
  const claude = name.replace(/-(?:\d{8}|latest)$/, "");
  return (
    /^gpt-(?:5\.6|6(?:\.\d)?)-(?:sol|astra)$/.test(openai) ||
    /^(?:gpt-5(?:\.[1-6])?-pro|o[13]-pro)$/.test(openai) ||
    /^claude-(?:3-opus|(?:opus|fable)-[45](?:[-.]\d)?)$/.test(claude)
  );
}

function transcriptionCost(
  row: Row,
  id: string,
  saved: Credentials,
): RecordingChoice["costNotice"] {
  if (row.provider === "compatible") return "unpriced";
  // Personal first-party API endpoints are fixed by the Mac.
  if (
    row.method === "api_key" &&
    row.scope === "workspace" &&
    saved.baseUrl !== endpoint(row.provider, row.method)
  )
    return "unpriced";
  if (premiumRecordingModel(id)) return "premium";
  if (row.method === "local_llm")
    return directLocalRecording(row, saved) ? undefined : "unpriced";
  if (row.provider === "openai" || row.provider === "chatgpt") {
    const family = id.replace(/-\d{4}-\d{2}-\d{2}$/, "");
    if (/^gpt-(?:5\.6|6(?:\.\d)?)-luna$/.test(family)) return;
    if (/^gpt-(?:4o-mini|(?:4\.1|5|5\.4)-(?:mini|nano))$/.test(family)) return;
  } else {
    const family = id.replace(/-(?:\d{8}|latest)$/, "");
    if (/^claude-(?:3(?:-5)?-haiku|haiku-[45]-5)$/.test(family)) return;
  }
  return row.method === "subscription" ? undefined : "unpriced";
}

function recordingChoice(row: Row, option: Option, saved: Credentials) {
  const costNotice = transcriptionCost(row, option.modelId, saved);
  return {
    aiModelId: row.id,
    modelId: option.modelId,
    name: option.alias,
    ...(costNotice && { costNotice }),
  };
}

// A settings edit may reseal unchanged credentials. Bind the route to the
// recording even for connections that do not require a key on the wire.
async function recordingSelectionKey(
  row: Row,
  modelId: string,
  saved: Credentials,
  defaultId = row.modelId,
) {
  return createHmac("sha256", await key())
    .update("work-system:transcription-selection:v1\0")
    .update(
      JSON.stringify([
        row.workspaceId,
        row.scope,
        row.id,
        row.method,
        row.provider,
        row.serverCodex ? row.subscriptionEmail : null,
        row.scope === "workspace" ? defaultId : null,
        modelId,
        transcriptionCost(row, modelId, saved) ?? null,
        saved.baseUrl,
        saved.apiKey,
      ]),
    )
    .digest("base64url");
}

// Admission includes available quota. Receipt and publication check the
// authorization again, but do not charge or admit another provider call.
export async function transcriptionRegistration(
  ctx: CommandContext,
  target: RecordingTarget,
  lock = false,
) {
  const query = ctx.db
    .select()
    .from(models)
    .where(
      and(
        eq(models.workspaceId, ctx.actor.workspaceId),
        eq(models.id, target.aiModelId),
        eq(models.scope, target.modelScope),
      ),
    );
  const [row] = await (lock ? query.for("update") : query);
  if (
    !row ||
    !transcriptionMethod(row) ||
    !enabledChoice(row, target.modelId) ||
    !transcriptionTextModel(target.modelId) ||
    (target.modelScope === "personal"
      ? !personalTextModel(row, ctx.actor.memberId)
      : !available(row) || (row.serverCodex && !row.subscriptionBound))
  )
    throw new CommandError(
      "model_unavailable",
      "The selected transcription model is unavailable.",
      409,
    );
  const saved = (await connection(row)) ?? unreadableConnection();
  const notice = transcriptionCost(row, target.modelId, saved);
  if (notice && !target.confirmedCost)
    throw new CommandError(
      "confirmation_required",
      "Confirm the model cost for this recording first.",
      409,
    );
  // Legacy receipts already pin both IDs. Only a route with no cost notice
  // may continue without a fingerprint. New receipts always have one.
  if (target.selectionKey === null && !notice && !target.confirmedCost)
    return row;
  if (
    target.confirmedCost !== !!notice ||
    target.selectionKey !==
      (await recordingSelectionKey(row, target.modelId, saved))
  ) {
    // Distinguish a former default from a changed provider or credential.
    if (
      row.scope === "workspace" &&
      row.modelId !== target.modelId &&
      target.selectionKey ===
        (await recordingSelectionKey(
          row,
          target.modelId,
          saved,
          target.modelId,
        ))
    )
      throw new CommandError(
        "default_model_changed",
        "The selected workspace model changed. Check this recording's model.",
        409,
      );
    throw new CommandError(
      "model_unavailable",
      "The selected transcription connection changed.",
      409,
    );
  }
  return row;
}

const startOfMonth = () => {
  const now = new Date();
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
};

export async function admitPersonalTranscription(
  ctx: CommandContext,
  target: RecordingTarget & { rootId: string },
) {
  // The caller has reserved its own post in this transaction. Lock the
  // registration after that post, in the same order as usage settlement.
  const row = await transcriptionRegistration(ctx, target, true);
  if (healthState(row).reason)
    throw new CommandError(
      "model_unavailable",
      "The selected model needs attention.",
      409,
    );
  if (row.monthlyLimit) {
    // Settlement clears the reservation and records usage atomically.
    // A failed, deleted or interrupted root no longer owns a grant.
    const [pending] = await ctx.db
      .select({ id: transcriptPosts.rootId })
      .from(transcriptPosts)
      .innerJoin(threads, eq(threads.id, transcriptPosts.rootId))
      .where(
        and(
          eq(transcriptPosts.aiModelId, row.id),
          eq(transcriptPosts.modelScope, "personal"),
          eq(threads.authorId, ctx.actor.memberId),
          isNull(threads.deletedAt),
          isNotNull(transcriptPosts.personalPending),
          sql`${transcriptPosts.rootId} <> ${target.rootId}`,
          sql`${transcriptPosts.status} not in ('ready','failed')`,
        ),
      )
      .limit(1);
    if (pending)
      throw new CommandError(
        "model_quota_pending",
        "Another recording is using this model's allowance. Retry when it finishes.",
        409,
      );
    if ((await tokensSince(ctx, row, startOfMonth())) >= row.monthlyLimit)
      throw new CommandError(
        "model_limit_reached",
        "The monthly token limit was reached.",
        429,
      );
  }
  const [recent] = await ctx.db
    .select({ calls: count() })
    .from(modelUsage)
    .where(
      and(
        eq(modelUsage.memberId, ctx.actor.memberId),
        eq(modelUsage.personalOwnerId, ctx.actor.memberId),
        eq(modelUsage.purpose, "transcription"),
        eq(modelUsage.aiModelId, row.id),
        gte(modelUsage.createdAt, new Date(Date.now() - 60_000)),
      ),
    );
  if ((recent?.calls ?? 0) >= 120)
    throw new CommandError(
      "model_busy",
      "Too many model requests. Try again shortly.",
      429,
    );
}

export async function recordTranscriptionUsage(
  ctx: CommandContext,
  target: RecordingTarget & { rootId: string },
  receipt: {
    callId: string;
    inputTokens: number | null;
    outputTokens: number | null;
  },
) {
  await lockWorkspace(ctx);
  const row = await transcriptionRegistration(ctx, target, true);
  if (row.scope !== "personal")
    throw new CommandError("forbidden", "Use your personal model.", 403);
  const used = row.monthlyLimit
    ? await tokensSince(ctx, row, startOfMonth())
    : 0;
  const [inserted] = await ctx.db
    .insert(modelUsage)
    .values({
      id: receipt.callId,
      personalOwnerId: row.creatorId,
      aiModelId: row.id,
      modelId: target.modelId,
      purpose: "transcription",
      targetId: target.rootId,
      memberId: ctx.actor.memberId,
      inputTokens: receipt.inputTokens,
      outputTokens: receipt.outputTokens,
    })
    .onConflictDoNothing()
    .returning({ id: modelUsage.id });
  if (!inserted)
    throw new CommandError(
      "conflict",
      "The model call was already recorded.",
      409,
    );
  await warnMonthlyLimit(
    ctx,
    row,
    used,
    (receipt.inputTokens ?? 0) + (receipt.outputTokens ?? 0),
  );
}

// Return only display names and opaque registrations. A personal provider
// is invoked by the Mac's direct text client, never by an Agent harness.
export async function transcriptionOptions(
  ctx: CommandContext,
  scope?: "workspace" | "personal",
  requested?: Target,
) {
  const all = await rows(ctx);
  const [selected, ...remaining] =
    scope === "personal" ? [] : (await callableTargets(ctx, all)).targets;
  const month = startOfMonth();
  const withinQuota = async (row: Row) =>
    !row.monthlyLimit ||
    (await tokensSince(ctx, row, month)) < row.monthlyLimit;
  const personal: RecordingChoice[] = [];
  const workspaceChoices: (RecordingChoice & { selectionKey: string })[] = [];
  let personalKey: string | undefined;
  for (const row of all) {
    if (
      (scope && scope !== row.scope) ||
      !transcriptionMethod(row) ||
      (requested && requested.aiModelId !== row.id)
    )
      continue;
    if (row.scope === "workspace") {
      // Rule 12-23 chooses the registration before transcription compares
      // prices. Never search a different connection for a cheaper model.
      if (row.id !== selected?.aiModelId) continue;
    } else if (
      !personalTextModel(row, ctx.actor.memberId) ||
      healthState(row).reason
    )
      continue;
    if (!(await withinQuota(row))) continue;
    const saved = await connection(row);
    if (!saved) continue;
    for (const item of choices(row)) {
      if (
        !item.enabled ||
        !transcriptionTextModel(item.modelId) ||
        (requested && requested.modelId !== item.modelId)
      )
        continue;
      const choice = recordingChoice(row, item, saved);
      if (row.scope === "personal") {
        personal.push(choice);
        if (requested)
          personalKey = await recordingSelectionKey(row, item.modelId, saved);
      } else {
        const selectionKey = await recordingSelectionKey(
          row,
          item.modelId,
          saved,
        );
        workspaceChoices.push({ ...choice, selectionKey });
      }
    }
  }
  const byCost = (a: RecordingChoice, b: RecordingChoice) =>
    Number(!!a.costNotice) - Number(!!b.costNotice);
  personal.sort(byCost);
  workspaceChoices.sort(
    (a, b) =>
      byCost(a, b) ||
      Number(b.modelId === selected?.modelId) -
        Number(a.modelId === selected?.modelId),
  );
  const [workspace] = workspaceChoices;
  let hasFallback = false;
  if (!scope && workspace) {
    for (const backup of remaining) {
      if (
        targetKey(backup) === targetKey(workspace) ||
        !transcriptionTextModel(backup.modelId)
      )
        continue;
      const row = all.find((candidate) => candidate.id === backup.aiModelId);
      if (row && transcriptionMethod(row) && (await withinQuota(row))) {
        hasFallback = true;
        break;
      }
    }
  }
  return { workspaceChoices, personal, hasFallback, personalKey };
}

export async function checkTranscriptionTarget(
  ctx: CommandContext,
  target: Target,
): Promise<void> {
  // An explicit alternative stays valid inside the callable registration,
  // even when the economical recommendation is a different model.
  const {
    workspaceChoices: [live],
  } = await transcriptionOptions(ctx, "workspace", target);
  if (
    !live ||
    ("selectionKey" in target &&
      target.selectionKey !== null &&
      target.selectionKey !== live.selectionKey)
  )
    throw new CommandError(
      "default_model_changed",
      "The selected workspace model changed. Check this recording's model.",
      409,
    );
}

async function describe(row: Row) {
  const saved = await connection(row);
  const { reason, resumesAt } = saved
    ? healthState(row)
    : { reason: "unreachable" as const, resumesAt: null };
  return {
    id: row.id,
    ownerId: row.creatorId,
    scope: row.scope,
    method: row.method,
    provider: row.provider,
    models: choices(row),
    baseUrl: saved?.baseUrl || null,
    keyLast4: !saved || row.scope === "personal" ? "" : row.keyLast4,
    ...(!saved && { credentialsUnreadable: true as const }),
    monthlyLimit: row.monthlyLimit,
    ...(row.serverCodex &&
      row.subscriptionBound && {
        accountWindows: accountWindow.array().parse(row.accountWindows),
      }),
    workspaceDefault: available(row) && row.workspaceDefault,
    status: reason
      ? ("needs_attention" as const)
      : row.scope === "workspace" && !available(row)
        ? ("pending" as const)
        : ("ready" as const),
    reason,
    resumesAt,
    defaultModelId: row.modelId,
  };
}
async function lockWorkspace(ctx: CommandContext) {
  await ctx.db
    .select({ id: workspaces.id })
    .from(workspaces)
    .where(eq(workspaces.id, ctx.actor.workspaceId))
    .for("update");
}
async function rows(ctx: CommandContext) {
  return ctx.db
    .select()
    .from(models)
    .where(eq(models.workspaceId, ctx.actor.workspaceId))
    .orderBy(
      desc(models.workspaceDefault),
      asc(models.createdAt),
      asc(models.id),
    );
}
async function lookup(ctx: CommandContext, id: string, write = false) {
  const [row] = await ctx.db
    .select()
    .from(models)
    .where(
      and(eq(models.workspaceId, ctx.actor.workspaceId), eq(models.id, id)),
    );
  if (
    !row ||
    (row.scope === "personal" && row.creatorId !== ctx.actor.memberId)
  )
    throw new CommandError("not_found", "Model not found.", 404);
  if (write && row.creatorId !== ctx.actor.memberId)
    requireRole(ctx.actor, "owner", "admin");
  return row;
}
export async function recordAgentUsage(
  ctx: CommandContext,
  run: { id: string; threadId: string; ownerId: string },
  report: z.output<typeof agentModelUsage>,
) {
  await lockWorkspace(ctx);
  const [row] = await ctx.db
    .select()
    .from(models)
    .where(
      and(
        eq(models.id, report.aiModelId),
        eq(models.workspaceId, ctx.actor.workspaceId),
        eq(models.creatorId, run.ownerId),
      ),
    )
    .for("update");
  if (!row) throw new CommandError("not_found", "Model not found.", 404);
  if (
    !choices(row).some(
      (choice) => choice.enabled && choice.modelId === report.modelId,
    )
  )
    throw new CommandError(
      "invalid_input",
      "Model is not enabled for this registration.",
    );
  const month = new Date();
  month.setUTCDate(1);
  month.setUTCHours(0, 0, 0, 0);
  const used = row.monthlyLimit ? await tokensSince(ctx, row, month) : 0;
  await ctx.db.insert(modelUsage).values({
    runId: run.id,
    personalOwnerId: row.scope === "personal" ? row.creatorId : null,
    aiModelId: report.aiModelId,
    modelId: report.modelId,
    purpose: "agent_run",
    memberId: run.ownerId,
    targetId: run.threadId,
    inputTokens: report.inputTokens,
    outputTokens: report.outputTokens,
  });
  await warnMonthlyLimit(
    ctx,
    row,
    used,
    (report.inputTokens ?? 0) + (report.outputTokens ?? 0),
  );
}
function lastModel(): never {
  throw new CommandError(
    "last_workspace_model",
    "Keep at least one enabled workspace model.",
    409,
  );
}
function defaultInUse(): never {
  throw new CommandError(
    "default_model_in_use",
    "Choose another workspace default first.",
    409,
  );
}
async function checkAliases(
  ctx: CommandContext,
  options: Option[],
  owner: string,
  except?: string,
) {
  const names = new Set(options.map((o) => o.alias.toLowerCase()));
  if (
    (await rows(ctx)).some(
      (row) =>
        row.creatorId === owner &&
        row.id !== except &&
        choices(row).some((o) => names.has(o.alias.toLowerCase())),
    )
  )
    throw new CommandError("alias_taken", "Choose a unique model alias.", 409);
}
async function verify(
  provider: Row["provider"],
  method: Row["method"],
  c: Credentials,
  options: Option[],
  legacy = false,
  homeId?: string,
) {
  if (method === "subscription") {
    if (provider !== "chatgpt" || !homeId) denyGrant();
    const catalog = new Set((await serverModels(homeId)).map((m) => m.id));
    if (options.some((m) => m.enabled && !catalog.has(m.modelId)))
      throw new CommandError(
        "model_unavailable",
        "Select a model listed by server Codex.",
        409,
      );
    return;
  }
  if (method === "api_key" && !c.apiKey)
    throw new CommandError("credentials_required", "Enter the API key.");
  try {
    if (!legacy) {
      const catalog = await discover(provider, c);
      if (options.some((o) => o.enabled && !catalog.has(o.modelId)))
        throw new CommandError(
          "model_unavailable",
          "The selected model is not in the provider catalog.",
          502,
        );
    }
    const selected = options.find((o) => o.enabled);
    if (selected && (method !== "local_llm" || legacy))
      await complete(
        provider,
        c,
        selected.modelId,
        "Reply with OK.",
        undefined,
        undefined,
        true,
      );
  } catch (error) {
    if (error instanceof CommandError) throw error;
    throw new CommandError(
      "model_unavailable",
      "Invalid response from the model provider.",
      502,
    );
  }
}
// Runs before the provider request without the workspace lock, so errors
// surface early, and again under the lock to decide what is saved.
async function createState(
  input: Create,
  ctx: CommandContext,
  serverCodex: boolean,
) {
  if (input.loginId) {
    const [prior] = await ctx.db
      .select()
      .from(models)
      .where(
        and(
          eq(models.workspaceId, ctx.actor.workspaceId),
          eq(models.creatorId, ctx.actor.memberId),
          eq(models.registrationLoginId, input.loginId),
          eq(models.serverCodex, true),
        ),
      );
    if (prior) return { prior };
  }
  const login = serverCodex
    ? await creationLogin(ctx, input.loginId)
    : undefined;
  const existing = (await rows(ctx)).some(available);
  if (!existing) requireRole(ctx.actor, "owner");
  if (!existing && input.scope !== "workspace")
    throw new CommandError(
      "workspace_model_required",
      "Add a workspace model first.",
      409,
    );
  await checkAliases(ctx, input.models, ctx.actor.memberId);
  return { prior: undefined, login, existing };
}
async function create(input: Create, ctx: CommandContext, legacy = false) {
  const serverCodex = serverRegistration(
    input.scope,
    input.method,
    input.provider,
    input,
  );
  if (input.loginId && !serverCodex) denyGrant();
  if (serverCodex) requireSubscriptionConsent(input.acceptedRisk);
  const unlocked = await createState(input, ctx, serverCodex);
  if (unlocked.prior) return unlocked.prior;
  const url =
    input.scope === "personal" || input.method === "subscription"
      ? ""
      : endpoint(input.provider, input.method, input.baseUrl);
  const credential: Credentials = {
    baseUrl: url,
    apiKey: input.apiKey ?? "",
  };
  const choice = input.models.find((m) => m.enabled) ?? input.models[0];
  if (!choice) throw new CommandError("invalid_input", "Select a model.");
  const check = (loginId?: string) =>
    verify(
      input.provider,
      input.method,
      credential,
      input.models,
      legacy,
      loginId,
    );
  if (input.scope === "workspace") {
    if (!choice.enabled) lastModel();
    // 3.1-c: the provider request (up to 30 seconds) runs before the
    // workspace lock, so other registrations are not held behind it.
    await check(unlocked.login?.id);
  }
  await lockWorkspace(ctx);
  const { prior, login, existing } = await createState(input, ctx, serverCodex);
  if (prior) return prior;
  if (input.scope === "workspace" && login?.id !== unlocked.login?.id)
    await check(login?.id);
  const [row] = await ctx.db
    .insert(models)
    .values({
      workspaceId: ctx.actor.workspaceId,
      creatorId: ctx.actor.memberId,
      scope: input.scope,
      method: input.method,
      id: login?.id,
      codexHome: login ? dedicatedCodexHome(login.id) : null,
      subscriptionPlan: login?.plan,
      personalAccountKey: input.personalAccountKey,
      registrationLoginId: login?.id,
      subscriptionBound: !!login,
      subscriptionEmail: login?.accountEmail,
      serverCodex,
      provider: input.provider,
      baseUrl: "",
      secret: encrypt(JSON.stringify(credential), await key()),
      keyLast4: credential.apiKey.slice(-4),
      modelId: choice.modelId,
      alias: choice.alias,
      choices: input.models,
      monthlyLimit: input.monthlyLimit,
      workspaceDefault: !existing && input.scope === "workspace",
    })
    .returning();
  if (!row) throw new Error("Model was not saved");
  if (login)
    await ctx.db.delete(serverLogins).where(eq(serverLogins.id, login.id));
  if (!existing && input.scope === "workspace")
    await ctx.db
      .update(serverLogins)
      .set({ expiresAt: new Date(Date.now() + 86400000) })
      .where(
        and(
          eq(serverLogins.workspaceId, ctx.actor.workspaceId),
          eq(serverLogins.succeeded, true),
          isNull(serverLogins.expiresAt),
        ),
      );
  await event(ctx, row);
  return row;
}
// Runs once without the workspace lock for the provider request, and again
// under the lock to decide what is saved.
async function updatePlan(
  input: z.output<typeof commands.update.input>,
  ctx: CommandContext,
  legacy: boolean,
) {
  const old = await lookup(ctx, input.aiModelId, true);
  const scope = input.scope ?? old.scope,
    options = input.models ?? choices(old);
  const serverCodex = serverRegistration(
    scope,
    old.method,
    old.provider,
    input,
  );
  let selected =
    options.find((i) => i.enabled && i.modelId === old.modelId) ??
    options.find((i) => i.enabled) ??
    options[0];
  if (!selected) throw new CommandError("invalid_input", "Select a model.");
  const isDefault =
    available(old) &&
    (old.workspaceDefault || (await rows(ctx)).find(available)?.id === old.id);
  if (isDefault) {
    if (scope === "personal") {
      if ((await rows(ctx)).filter(available).length === 1) lastModel();
      defaultInUse();
    }
    const current = options.find((c) => c.modelId === old.modelId);
    if (!current || (!current.enabled && !lostDefault(old))) defaultInUse();
    selected = current;
  }
  if (
    scope === "workspace" &&
    !selected.enabled &&
    !(isDefault && lostDefault(old))
  )
    lastModel();
  await checkAliases(ctx, options, old.creatorId, old.id);
  let credential =
    scope === "personal" ? { apiKey: "", baseUrl: "" } : await connection(old);
  if (!credential) {
    // Never re-seal a missing value on a settings-only edit. The caller
    // must supply a complete replacement and pass the normal provider check.
    if (
      ((old.method === "api_key" || old.keyLast4) && !input.apiKey) ||
      ((old.provider === "compatible" || old.method === "local_llm") &&
        !input.baseUrl)
    )
      unreadableConnection();
    credential = {
      baseUrl: endpoint(old.provider, old.method, input.baseUrl),
      apiKey: input.apiKey ?? "",
    };
  }
  if (old.scope === "personal" && scope === "workspace" && !serverCodex)
    credential.baseUrl = endpoint(old.provider, old.method, input.baseUrl);
  if (
    input.baseUrl &&
    input.baseUrl !== credential.baseUrl &&
    input.apiKey === undefined &&
    credential.apiKey
  )
    throw new CommandError(
      "api_key_required",
      "Provide credentials for the new endpoint.",
    );
  if (input.baseUrl)
    credential.baseUrl = endpoint(old.provider, old.method, input.baseUrl);
  if (input.apiKey !== undefined) credential.apiKey = input.apiKey;
  if (serverCodex) {
    credential.apiKey = "";
    credential.baseUrl = "";
  }
  const verification: Parameters<typeof verify> | undefined = serverCodex
    ? [old.provider, old.method, credential, options, false, homeKey(old)]
    : scope === "workspace" &&
        (input.apiKey !== undefined ||
          input.baseUrl ||
          scope !== old.scope ||
          input.models)
      ? [old.provider, old.method, credential, options, legacy]
      : undefined;
  return {
    old,
    scope,
    options,
    serverCodex,
    selected,
    isDefault,
    credential,
    verification,
  };
}
async function update(
  input: z.output<typeof commands.update.input>,
  ctx: CommandContext,
  legacy = false,
) {
  // 3.1-c: the provider request (up to 30 seconds) runs before the workspace
  // lock. It runs again under the lock only if the row changed meanwhile.
  const unlocked = await updatePlan(input, ctx, legacy);
  if (unlocked.verification) await verify(...unlocked.verification);
  await lockWorkspace(ctx);
  const {
    old,
    scope,
    options,
    serverCodex,
    selected,
    isDefault,
    credential,
    verification,
  } = await updatePlan(input, ctx, legacy);
  if (
    verification &&
    JSON.stringify(verification) !== JSON.stringify(unlocked.verification)
  )
    await verify(...verification);
  const today = new Date();
  const limit =
    scope !== old.scope && input.monthlyLimit === undefined
      ? old.monthlyLimit
      : input.monthlyLimit;
  const localQuota =
    limit === undefined
      ? undefined
      : limit !== null &&
        (await tokensSince(
          ctx,
          { ...old, scope },
          new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), 1)),
        )) >= limit;
  const repaired =
    scope !== old.scope ||
    scope === "personal" ||
    ((old.attentionReason === "credentials_rejected" ||
      old.attentionReason === "unreachable" ||
      old.attentionReason === "signed_out") &&
      (serverCodex ||
        input.apiKey !== undefined ||
        !!input.baseUrl ||
        !!input.models));
  const [row] = await ctx.db
    .update(models)
    .set({
      ...((repaired ||
        (localQuota === false && old.attentionReason === "monthly_limit")) && {
        attentionReason: null,
        resumesAt: null,
      }),
      ...(localQuota &&
        scope === "workspace" && {
          attentionReason: "monthly_limit" as const,
          resumesAt: new Date(
            Date.UTC(today.getUTCFullYear(), today.getUTCMonth() + 1, 1),
          ),
        }),
      healthObservedAt: sql`clock_timestamp()`,
      scope,
      ...(!serverCodex && {
        subscriptionBound: false,
        subscriptionEmail: null,
        subscriptionPlan: null,
        codexHome: null,
        registrationLoginId: null,
      }),
      serverCodex,
      choices: options,
      alias: selected.alias,
      modelId: selected.modelId,
      monthlyLimit: input.monthlyLimit,
      secret: encrypt(JSON.stringify(credential), await key()),
      keyLast4: credential.apiKey.slice(-4),
      baseUrl: "",
      workspaceDefault: scope === "workspace" && isDefault,
    })
    .where(eq(models.id, old.id))
    .returning();
  if (!row) throw new Error("Model disappeared");
  if (old.serverCodex && !serverCodex) {
    await ctx.db.delete(serverLogins).where(eq(serverLogins.targetId, old.id));
    discardHome(old.id, true, homeKey(old));
  }
  if (scope !== old.scope) await event(ctx, old);
  await pruneFallbackOrder(ctx);
  await event(ctx, row);
  return row;
}
async function remove(id: string, ctx: CommandContext) {
  await lockWorkspace(ctx);
  const row = await lookup(ctx, id, true);
  if (available(row)) {
    const list = (await rows(ctx)).filter(available);
    if (list.length === 1) lastModel();
    if (list[0]?.id === id) defaultInUse();
  }
  await ctx.db.delete(models).where(eq(models.id, id));
  if (row.serverCodex) discardHome(row.id, true, homeKey(row));
  await pruneFallbackOrder(ctx);
  await event(ctx, row);
  return { ok: true as const };
}
function legacy(row: Row, baseUrl: string) {
  return {
    id: row.id,
    ownerId: row.creatorId,
    modelId: row.modelId,
    alias: row.alias,
    baseUrl,
    keyLast4: row.keyLast4,
  };
}
// Usage visibility, warnings and admission must read the same ledger.
function billingScope(row: Row) {
  return and(
    eq(modelUsage.aiModelId, row.id),
    row.scope === "personal"
      ? eq(modelUsage.personalOwnerId, row.creatorId)
      : isNull(modelUsage.personalOwnerId),
  );
}

async function tokensSince(ctx: CommandContext, row: Row, month: Date) {
  const [usage] = await ctx.db
    .select({
      tokens:
        sql<number>`coalesce(sum(coalesce(${modelUsage.inputTokens},0)+coalesce(${modelUsage.outputTokens},0)),0)::bigint`.mapWith(
          Number,
        ),
    })
    .from(modelUsage)
    .where(and(billingScope(row), gte(modelUsage.createdAt, month)));
  return usage?.tokens ?? 0;
}
async function warnMonthlyLimit(
  ctx: CommandContext,
  row: Row,
  used: number,
  added: number,
) {
  if (
    row.monthlyLimit &&
    used < row.monthlyLimit * 0.8 &&
    used + added >= row.monthlyLimit * 0.8
  )
    await ctx.emit(
      "aiModel.limitWarning",
      { id: row.id },
      { type: "member", id: row.creatorId },
    );
}
async function storeCallHealth(
  ctx: CommandContext,
  row: Row,
  reason: Row["attentionReason"],
  resumesAt: Date | null,
) {
  await ctx.db
    .update(models)
    .set({
      attentionReason: reason,
      resumesAt,
      healthObservedAt: sql`clock_timestamp()`,
    })
    .where(eq(models.id, row.id));
  if (
    reason !== row.attentionReason ||
    resumesAt?.getTime() !== row.resumesAt?.getTime()
  )
    await event(ctx, row);
}
const purposeAliases = {
  channel_summary: "channel_context",
  pull_request: "pr_description",
  agent: "agent_run",
} as const;
type ModelPrompt = string | (() => Promise<string>);

export async function callWorkspaceModel(
  ctx: CommandContext,
  input: {
    purpose: z.output<typeof modelPurpose> | keyof typeof purposeAliases;
    prompt: ModelPrompt;
    scheduled?: boolean;
    id?: string;
    targetId?: string;
    signal?: AbortSignal;
    expectedDefault?: { aiModelId: string; modelId: string };
  },
) {
  const purpose =
    input.purpose === "agent" ||
    input.purpose === "pull_request" ||
    input.purpose === "channel_summary"
      ? purposeAliases[input.purpose]
      : input.purpose;
  const ids = await rows(ctx);
  const configured = ids.find(
    (r) =>
      available(r) &&
      (!input.id || r.id === input.id) &&
      (purpose !== "agent_run" || ctx.actor.memberId === r.creatorId),
  );
  const expected = input.expectedDefault;
  if (
    purpose === "transcription" &&
    (!expected || input.id !== expected.aiModelId)
  )
    throw new CommandError(
      "model_unavailable",
      "Use the recording’s selected model.",
      409,
    );
  if (expected) await checkExpected(ctx, expected, purpose);
  if (!configured)
    throw new CommandError(
      "workspace_model_required",
      "Add an available workspace model first.",
      409,
    );
  // A call for a named model or a member's own Agent model never falls back.
  const pinned = !!input.id || purpose === "agent_run";
  const selected = pinned ? undefined : await readWorkspaceDefault(ctx);
  let target: Target = expected ??
    selected ?? { aiModelId: configured.id, modelId: configured.modelId };
  const stream =
    purpose === "pr_description" || purpose === "conflict_resolution"
      ? ctx.textStream
      : undefined;
  const signal =
    input.signal && stream
      ? AbortSignal.any([input.signal, stream.signal])
      : (stream?.signal ?? input.signal);
  let streamed = false;
  const write =
    stream &&
    (async (text: string) => {
      streamed = true;
      await stream.write(text);
    });
  const tried = new Set<string>();
  for (;;) {
    tried.add(targetKey(target));
    try {
      const config = ids.find((model) => model.id === target.aiModelId);
      const parallel = !!config?.serverCodex && !config.monthlyLimit;
      const invoke = () =>
        callTarget(ctx, target, {
          purpose,
          prompt: input.prompt,
          scheduled: input.scheduled,
          parallel,
          targetId: input.targetId,
          signal,
          write,
          expected: tried.size === 1 ? expected : undefined,
        });
      if (!parallel) return await invoke();
      // A disconnect cancels a queued subscription call. Once sent, keep
      // the provider deadline independent so usage and receipts can settle.
      const admission = ctx.admissionSignal;
      const wait =
        signal && admission
          ? AbortSignal.any([signal, admission])
          : (signal ?? admission);
      return await withModelSlot(target.aiModelId, wait, invoke);
    } catch (error) {
      if (pinned || streamed || signal?.aborted) throw error;
      // Rule 12-23 (5): only a model that became unavailable during the task
      // hands it to the next model in the order, which runs it from the start.
      const failed = targetKey(target);
      const callable = (await callableTargets(ctx)).targets;
      const next = callable.find((t) => !tried.has(targetKey(t)));
      if (!next || callable.some((t) => targetKey(t) === failed)) throw error;
      target = next;
    }
  }
}
async function checkExpected(
  ctx: CommandContext,
  expected: Target,
  purpose: z.output<typeof modelPurpose>,
) {
  if (purpose === "transcription")
    return checkTranscriptionTarget(ctx, expected);
  const latest = await readWorkspaceDefault(ctx);
  if (
    !latest ||
    latest.aiModelId !== expected.aiModelId ||
    latest.modelId !== expected.modelId
  )
    throw new CommandError(
      "default_model_changed",
      "The workspace default changed. Recheck the queued task.",
      409,
    );
  if (latest.status === "needs_attention")
    throw new CommandError(
      "model_needs_attention",
      "The workspace default needs attention.",
      409,
    );
}
async function saveUsage(
  ctx: CommandContext,
  target: Target,
  purpose: z.output<typeof modelPurpose>,
  call: { targetId?: string; scheduled?: boolean },
  result: { inputTokens: number | null; outputTokens: number | null },
) {
  await ctx.db.insert(modelUsage).values({
    aiModelId: target.aiModelId,
    modelId: target.modelId,
    purpose,
    targetId: call.targetId,
    memberId: call.scheduled ? null : ctx.actor.memberId,
    inputTokens: result.inputTokens,
    outputTokens: result.outputTokens,
  });
}

function transcriptionText(text: string, credential: Credentials) {
  // Never expose an echoed workspace credential to the recording device.
  return credential.apiKey && text.includes(credential.apiKey) ? "" : text;
}

function concurrentApi(row: Row) {
  return (
    row.method === "api_key" &&
    !row.serverCodex &&
    !row.monthlyLimit &&
    row.provider !== "ollama" &&
    row.provider !== "lmstudio"
  );
}

// Health and remaining quota govern new calls. Delivery of an already
// charged answer must still match the configured default, or the same
// explicitly configured fallback. Never select another provider here.
export async function checkTranscriptionRoute(
  ctx: CommandContext,
  target: Target,
) {
  const all = await rows(ctx);
  const primary = all.find(available);
  const selected = all.find((row) => row.id === target.aiModelId);
  if (!primary || !selected || !available(selected)) changedRoute();
  const order =
    primary.id === selected.id
      ? []
      : validFallback(all, await storedFallback(ctx));
  const position = order.findIndex((item) => item.aiModelId === selected.id);
  if (primary.id !== selected.id && position < 0) changedRoute();
  return JSON.stringify([
    primary.id,
    primary.modelId,
    order.slice(0, position + 1),
    selected.modelId,
    selected.subscriptionGeneration,
  ]);
}

function changedRoute(): never {
  throw new CommandError(
    "default_model_changed",
    "The selected workspace model changed. Check this recording's model.",
    409,
  );
}

// Keep the registration lock for local engines and metered accounts. A
// subscription also retains the shared admission and quota-window reporter.
export async function dispatchTranscription(
  actor: Actor,
  transaction: TransactionRunner,
  commit: TransactionRunner,
  target: RecordingTarget & { rootId: string },
  prompt: (ctx: CommandContext) => Promise<string>,
  admissionSignal?: AbortSignal,
) {
  const targetId = target.rootId;
  const signal = AbortSignal.timeout(90_000);
  const { prepared, route } = await transaction(async (tx) => {
    const ctx = context(tx, actor);
    const row = await transcriptionRegistration(ctx, target);
    const route = await checkTranscriptionRoute(ctx, target);
    if (!concurrentApi(row)) return { route };
    const text = await prompt(ctx);
    await checkTranscriptionTarget(ctx, target);
    const latest = await transcriptionRegistration(ctx, target);
    if (!concurrentApi(latest)) return { route };
    const credential = (await connection(latest)) ?? unreadableConnection();
    return { route, prepared: { row: latest, credential, text } };
  });
  const verifyRoute = async (ctx: CommandContext) => {
    if ((await checkTranscriptionRoute(ctx, target)) !== route) changedRoute();
  };
  if (!prepared)
    return commit(async (tx) => {
      admissionSignal?.throwIfAborted();
      const ctx = { ...context(tx, actor), admissionSignal };
      const text = await callWorkspaceModel(ctx, {
        purpose: "transcription",
        targetId,
        id: target.aiModelId,
        expectedDefault: target,
        signal,
        prompt: () => prompt(ctx),
      });
      return { text, verifyRoute };
    });

  // Nothing holds a database connection while the provider is working.
  const { row, credential, text } = prepared;
  admissionSignal?.throwIfAborted();
  signal.throwIfAborted();
  const result = await complete(
    row.provider,
    credential,
    target.modelId,
    text,
    signal,
    undefined,
    false,
    "transcription",
  ).catch(async (error: unknown) => {
    if (!signal.aborted && error instanceof ProviderFailure)
      await commit(async (tx) => {
        const ctx = context(tx, actor);
        // Other calls may have received a longer Retry-After while this
        // request was in flight. Never shorten that cooldown on a late 5xx.
        const [current] = await tx
          .select()
          .from(models)
          .where(eq(models.id, row.id));
        if (
          !current ||
          current.secret !== row.secret ||
          !concurrentApi(current)
        )
          return;
        const health = observedHealth(current);
        if (
          health.attentionReason === "usage_limit" &&
          (!health.resumesAt || health.resumesAt > new Date()) &&
          (!error.resumesAt ||
            (health.resumesAt && health.resumesAt >= error.resumesAt))
        )
          return;
        await observeFailure(ctx, row, error);
      });
    throw error;
  });

  // Account for a completed request even if its recipient has since lost
  // access. A response cannot repair a newer failure or a rotated connection.
  const valid = await commit(async (tx) => {
    const ctx = context(tx, actor);
    const [current] = await tx
      .select()
      .from(models)
      .where(
        and(eq(models.id, row.id), eq(models.workspaceId, actor.workspaceId)),
      )
      .for("no key update");
    if (!current) return false;
    await saveUsage(ctx, target, "transcription", { targetId }, result);
    if (
      !available(current) ||
      current.provider !== row.provider ||
      current.method !== row.method ||
      current.serverCodex !== row.serverCodex ||
      !enabledChoice(current, target.modelId)
    )
      return false;
    const saved = await connection(current);
    if (
      saved?.apiKey !== credential.apiKey ||
      saved.baseUrl !== credential.baseUrl
    )
      return false;
    // A newly configured cap applies to the next admission. Count this
    // paid response against it without losing the recorder's receipt.
    if (current.monthlyLimit) {
      const month = startOfMonth();
      if ((await tokensSince(ctx, current, month)) >= current.monthlyLimit) {
        month.setUTCMonth(month.getUTCMonth() + 1);
        await deferHealth(ctx, current, "monthly_limit", month);
      }
      return true;
    }
    if (
      current.healthObservedAt === row.healthObservedAt &&
      current.attentionReason
    )
      await deferHealth(ctx, current, null, null);
    return true;
  });
  if (!valid)
    throw new CommandError(
      "model_unavailable",
      "The model registration changed during the task.",
      409,
    );
  return {
    text: transcriptionText(result.text, credential),
    verifyRoute,
  };
}

async function callTarget(
  ctx: CommandContext,
  target: Target,
  call: {
    purpose: z.output<typeof modelPurpose>;
    prompt: ModelPrompt;
    scheduled?: boolean;
    parallel: boolean;
    targetId?: string;
    signal?: AbortSignal;
    write?: (text: string) => Promise<void>;
    expected?: Target;
  },
) {
  const { purpose, signal } = call;
  const registration = ctx.db
    .select()
    .from(models)
    .where(eq(models.id, target.aiModelId));
  const [row] = call.parallel
    ? await registration
    : await registration.for("update");
  if (call.parallel && row && (!row.serverCodex || row.monthlyLimit))
    throw new CommandError(
      "model_unavailable",
      "The model configuration changed. Try again.",
      409,
    );
  if (call.expected) await checkExpected(ctx, call.expected, purpose);
  if (!row || !available(row))
    throw new CommandError("not_found", "Model unavailable.", 404);
  if (row.serverCodex && !row.subscriptionBound)
    throw new CommandError(
      "server_codex_signed_out",
      "Sign in to this subscription again.",
      409,
    );
  if (lostDefault(row))
    throw new CommandError(
      "default_model_unavailable",
      "The workspace default model is no longer available. Choose another default.",
      409,
    );
  if (!enabledChoice(row, target.modelId))
    throw new CommandError(
      "model_unavailable",
      "Enable a model before using this connection.",
      409,
    );

  const now = new Date();
  const month = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
  const used = row.monthlyLimit ? await tokensSince(ctx, row, month) : 0;
  if (row.monthlyLimit && used >= row.monthlyLimit) {
    await deferHealth(
      ctx,
      row,
      "monthly_limit",
      new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1)),
    );
    throw new CommandError(
      "model_limit_reached",
      "The monthly token limit was reached.",
      429,
    );
  }
  if (
    row.attentionReason === "usage_limit" &&
    row.resumesAt &&
    row.resumesAt > now
  )
    throw new CommandError(
      "model_limit_reached",
      "The provider usage limit was reached.",
      429,
    );
  const credential = (await connection(row)) ?? unreadableConnection();
  signal?.throwIfAborted();
  const verifySubscription = async (lock: boolean) => {
    const query = ctx.db.select().from(models).where(eq(models.id, row.id));
    const [current] = await (lock ? query.for("share") : query);
    if (
      !current?.subscriptionBound ||
      !current.serverCodex ||
      current.scope !== "workspace" ||
      current.subscriptionGeneration !== row.subscriptionGeneration ||
      current.secret !== row.secret ||
      !enabledChoice(current, target.modelId)
    ) {
      throw new CommandError(
        "model_unavailable",
        "The model registration changed during the task.",
        409,
      );
    }
  };
  const run = async () => {
    if (row.serverCodex) {
      // No transcript crosses into the subscription until its ephemeral
      // thread exists and both provider and recording grants are current.
      const text =
        purpose === "transcription"
          ? async () => {
              if (call.parallel) await verifySubscription(false);
              if (call.expected)
                await checkExpected(ctx, call.expected, purpose);
              return typeof call.prompt === "string"
                ? call.prompt
                : call.prompt();
            }
          : typeof call.prompt === "string"
            ? call.prompt
            : await call.prompt();
      return sampleText(
        homeKey(row),
        target.modelId,
        text,
        signal,
        call.write,
        limitReporter(ctx, row),
      );
    }
    const prompt =
      typeof call.prompt === "string" ? call.prompt : await call.prompt();
    signal?.throwIfAborted();
    return complete(
      row.provider,
      credential,
      target.modelId,
      prompt,
      signal,
      call.write,
      false,
      purpose === "transcription" ? "transcription" : undefined,
    );
  };
  const result = await run().catch(async (error: unknown) => {
    if (!signal?.aborted) await observeFailure(ctx, row, error);
    throw error;
  });
  signal?.throwIfAborted();
  if (call.parallel) {
    // The provider call holds no registration lock. Recheck in configuration
    // lock order before committing a result for the observed account.
    await lockWorkspace(ctx);
    await verifySubscription(true);
  }
  const total = used + (result.inputTokens ?? 0) + (result.outputTokens ?? 0);
  if (row.monthlyLimit && total >= row.monthlyLimit)
    await storeCallHealth(
      ctx,
      row,
      "monthly_limit",
      new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1)),
    );
  else if (call.parallel) {
    await deferHealth(ctx, row, null, null);
  } else if (row.attentionReason) await storeCallHealth(ctx, row, null, null);
  else
    await ctx.db
      .update(models)
      .set({ healthObservedAt: sql`clock_timestamp()` })
      .where(eq(models.id, row.id));
  await saveUsage(ctx, target, purpose, call, result);
  await warnMonthlyLimit(ctx, row, used, total - used);
  return purpose === "transcription"
    ? transcriptionText(result.text, credential)
    : result.text;
}
async function refreshCatalog(
  ctx: CommandContext,
  row: Row,
  verified?: readonly string[],
) {
  const credential = (await connection(row)) ?? unreadableConnection();
  const catalog: z.output<typeof modelCatalogItem>[] = verified
    ? verified.map((id) => ({ id, displayName: id }))
    : await (row.serverCodex
        ? serverModels(homeKey(row))
        : providerCatalog(row.provider, credential)
      ).catch(async (error: unknown) => {
        await observeFailure(ctx, row, error);
        throw error;
      });
  const ids = new Set(catalog.map((model) => model.id));
  await lockWorkspace(ctx);
  const [latest] = await ctx.db
    .select()
    .from(models)
    .where(eq(models.id, row.id));
  if (latest?.scope !== "workspace")
    throw new CommandError("not_found", "Model unavailable.", 404);
  if (
    latest.secret !== row.secret ||
    latest.healthObservedAt !== row.healthObservedAt ||
    latest.workspaceDefault !== row.workspaceDefault ||
    latest.modelId !== row.modelId
  )
    return latest;
  const old = choices(row);
  const reservedAliases = new Set(
    (await rows(ctx))
      .filter((r) => r.creatorId === row.creatorId)
      .flatMap((r) => choices(r).map((c) => c.alias.toLowerCase())),
  );
  function availableAlias(modelId: string) {
    const base = modelId.slice(0, 40);
    let alias = base;
    for (let n = 2; reservedAliases.has(alias.toLowerCase()); n++) {
      const suffix = ` (${n})`;
      alias = base.slice(0, 40 - suffix.length) + suffix;
    }
    reservedAliases.add(alias.toLowerCase());
    return alias;
  }
  const refreshOptions: Option[] = catalog.map(
    ({ id: modelId, displayName, efforts }) => {
      const previous = old.find((c) => c.modelId === modelId);
      return {
        modelId,
        alias: previous?.alias ?? availableAlias(displayName.trim() || modelId),
        enabled: previous?.enabled ?? false,
        displayName: verified
          ? previous?.displayName
          : displayName.trim().slice(0, 256) || undefined,
        efforts: efforts ?? previous?.efforts,
      };
    },
  );
  for (const option of old) {
    if (!ids.has(option.modelId))
      refreshOptions.push({ ...option, enabled: false });
  }
  const refreshed = modelOptions.parse(refreshOptions);
  await checkAliases(ctx, refreshed, row.creatorId, row.id);
  const current = refreshed.find((c) => c.modelId === row.modelId);
  const selected =
    !row.workspaceDefault && !current?.enabled
      ? (refreshed.find((c) => c.enabled) ?? current)
      : current;
  const [updated] = await ctx.db
    .update(models)
    .set({
      ...((row.attentionReason === "unreachable" ||
        row.attentionReason === "signed_out") && {
        attentionReason: null,
        resumesAt: null,
      }),
      healthObservedAt: sql`clock_timestamp()`,
      choices: refreshed,
      modelId: selected?.modelId ?? row.modelId,
      alias: selected?.alias ?? row.alias,
    })
    .where(eq(models.id, row.id))
    .returning();
  if (!updated) throw new Error("Model disappeared");
  await event(ctx, updated);
  return updated;
}
async function ensureAgentSubscription(
  input: z.output<typeof commands.ensureAgentSubscription.input>,
  ctx: CommandContext,
) {
  if (ctx.actor.agentId)
    throw new CommandError(
      "forbidden",
      "Confirm the harness account as a member.",
      403,
    );
  const { memberId, workspaceId } = ctx.actor;
  const accountKeyPayload = JSON.stringify([
    "agent-subscription",
    workspaceId,
    memberId,
    input.provider,
    input.accountEmail,
  ]);
  const masterSecret = await key();
  const personalAccountKey = createHmac(
    "sha256",
    deriveSecretKey(masterSecret, "agent-personal-subscription"),
  )
    .update(accountKeyPayload)
    .digest("hex");
  const legacyPersonalAccountKey = createHmac("sha256", masterSecret)
    .update(accountKeyPayload)
    .digest("hex");
  await lockWorkspace(ctx);
  const own = (await rows(ctx)).filter(
    (row) =>
      row.creatorId === memberId &&
      row.provider === input.provider &&
      row.method === "subscription",
  );
  const enabled = (row: Row) =>
    choices(row).some(
      (option) => option.enabled && option.modelId === input.model.modelId,
    );
  const shared = own.filter(
    (row) =>
      row.scope === "workspace" &&
      row.serverCodex &&
      row.subscriptionEmail?.trim().toLowerCase() === input.accountEmail,
  );
  if (shared.length) {
    for (const row of shared) {
      if (!enabled(row) || !row.subscriptionBound) continue;
      const current = await withConnection(homeKey(row), account).catch(
        (error: unknown) => {
          if (error instanceof CommandError) return null;
          throw error;
        },
      );
      if (current?.email?.trim().toLowerCase() === input.accountEmail)
        return row;
    }
    throw new CommandError(
      "model_unavailable",
      "Check the workspace subscription login and enabled models.",
      409,
    );
  }
  const existing = own.find(
    (row) =>
      row.scope === "personal" &&
      (row.personalAccountKey === personalAccountKey ||
        row.personalAccountKey === legacyPersonalAccountKey),
  );
  if (existing) {
    if (!enabled(existing))
      throw new CommandError(
        "model_unavailable",
        "Enable the selected model on this registration.",
        409,
      );
    return existing;
  }
  return create(
    {
      scope: "personal",
      provider: input.provider,
      method: "subscription",
      models: [{ ...input.model, enabled: true }],
      personalAccountKey,
    },
    ctx,
  );
}
export function registerModels(registry: Registry) {
  registry.register(commands.ensureAgentSubscription, async (input, ctx) => ({
    model: await describe(await ensureAgentSubscription(input, ctx)),
  }));
  registry.register(commands.connect, async (input, ctx) => {
    if (isAgentActor(ctx.actor) && input.apiKey !== undefined)
      throw new CommandError(
        "forbidden",
        "Agents cannot supply model credentials.",
        403,
      );
    if (!(await workspaceHasModel(ctx.db))) requireRole(ctx.actor, "owner");
    const connection: Credentials = {
      apiKey: input.apiKey ?? "",
      baseUrl: endpoint(input.provider, input.method, input.baseUrl),
    };
    if (input.method === "api_key" && !connection.apiKey)
      throw new CommandError("credentials_required", "Enter the API key.");
    const catalog = await providerCatalog(input.provider, connection);
    if (!catalog.length)
      throw new CommandError(
        "model_unavailable",
        "The provider returned no models.",
        502,
      );
    if (input.method === "api_key") {
      const test = input.modelId
        ? catalog.find((m) => m.id === input.modelId)
        : (catalog.find(
            (m) =>
              /^(gpt-|claude-|o[1-9])/.test(m.id) &&
              !/(audio|image|realtime|transcrib|tts)/i.test(m.id),
          ) ?? catalog[0]);
      if (!test)
        throw new CommandError(
          "model_unavailable",
          "The selected model is unavailable.",
          502,
        );
      try {
        await complete(
          input.provider,
          connection,
          test.id,
          "Reply with OK.",
          undefined,
          undefined,
          true,
        );
      } catch (e) {
        if (e instanceof CommandError) throw e;
        throw new CommandError(
          "model_unavailable",
          "The provider did not return a text response.",
          502,
        );
      }
    }
    return { models: catalog };
  });
  registry.register(commands.create, async (input, ctx) => {
    if (
      isAgentActor(ctx.actor) &&
      (input.apiKey !== undefined ||
        input.grant !== undefined ||
        input.loginId !== undefined ||
        (input.scope === "workspace" && input.method === "subscription"))
    )
      throw new CommandError(
        "forbidden",
        "Agents cannot supply model credentials or server login IDs.",
        403,
      );
    return describe(await create(input, ctx));
  });
  registry.register(commands.update, async (input, ctx) => {
    if (
      isAgentActor(ctx.actor) &&
      (input.apiKey !== undefined || input.grant !== undefined)
    )
      throw new CommandError(
        "forbidden",
        "Agents cannot supply model credentials.",
        403,
      );
    return describe(await update(input, ctx));
  });
  registry.register(commands.list, async (_, ctx) => {
    const all = (await rows(ctx)).filter(
      (r) => r.scope === "workspace" || r.creatorId === ctx.actor.memberId,
    );
    const first = all.find(available);
    return {
      models: await Promise.all(all.map(describe)),
      serverLogins: await listServerLogins(ctx),
      default: first ? { aiModelId: first.id, modelId: first.modelId } : null,
      fallbackOrder: validFallback(all, await storedFallback(ctx)),
    };
  });
  registry.register(
    commands.setDefault,
    async ({ aiModelId, modelId }, ctx) => {
      requireRole(ctx.actor, "owner", "admin");
      await lockWorkspace(ctx);
      const old = await lookup(ctx, aiModelId);
      const choice = choices(old).find(
        (c) => c.modelId === modelId && c.enabled,
      );
      if (!available(old) || !choice)
        throw new CommandError(
          "invalid_input",
          "Select an enabled workspace model.",
        );
      await ctx.db
        .update(models)
        .set({ workspaceDefault: false })
        .where(eq(models.workspaceId, ctx.actor.workspaceId));
      const [row] = await ctx.db
        .update(models)
        .set({ workspaceDefault: true, modelId, alias: choice.alias })
        .where(eq(models.id, old.id))
        .returning();
      if (!row) throw new Error("Model disappeared");
      await pruneFallbackOrder(ctx);
      await event(ctx, row);
      return describe(row);
    },
  );
  registry.register(commands.setFallbackOrder, async ({ order }, ctx) => {
    requireRole(ctx.actor, "owner", "admin");
    await lockWorkspace(ctx);
    const unique = new Set(order.map(targetKey)).size === order.length;
    if (!unique || validFallback(await rows(ctx), order).length < order.length)
      throw new CommandError(
        "invalid_input",
        "Choose enabled workspace models other than the default, once each.",
      );
    const saved = order.map(({ aiModelId, modelId }) => ({
      aiModelId,
      modelId,
    }));
    await ctx.db
      .update(workspaces)
      .set({ modelFallbackOrder: saved })
      .where(eq(workspaces.id, ctx.actor.workspaceId));
    await ctx.emit("aiModel.updated", {}, { type: "workspace" });
    return { order: saved };
  });
  registry.register(commands.remove, ({ aiModelId }, ctx) =>
    remove(aiModelId, ctx),
  );
  registry.register(commands.refresh, async (input, ctx) => {
    const row = await lookup(ctx, input.aiModelId, true);
    const options = input.models;
    if (row.scope === "workspace") {
      if (!available(row)) denyGrant();
      return describe(await refreshCatalog(ctx, row));
    }
    if (!options?.length)
      throw new CommandError("invalid_input", "No models available.");
    return describe(await update({ aiModelId: row.id, models: options }, ctx));
  });
  registry.register(commands.listUsage, async (input, ctx) => {
    const row = await lookup(ctx, input.aiModelId);
    const where = and(
      billingScope(row),
      input.from ? gte(modelUsage.createdAt, new Date(input.from)) : undefined,
      input.to ? lte(modelUsage.createdAt, new Date(input.to)) : undefined,
    );
    const group =
      input.groupBy === "model"
        ? modelUsage.modelId
        : input.groupBy === "purpose"
          ? modelUsage.purpose
          : sql<string>`to_char(${modelUsage.createdAt} at time zone 'UTC','YYYY-MM-DD')`;
    const groups = await ctx.db
      .select({
        key: group,
        calls: sql<number>`count(*)`.mapWith(Number),
        inputMeasuredCalls:
          sql<number>`count(${modelUsage.inputTokens})`.mapWith(Number),
        outputMeasuredCalls:
          sql<number>`count(${modelUsage.outputTokens})`.mapWith(Number),
        inputTokens:
          sql<number>`coalesce(sum(${modelUsage.inputTokens}),0)`.mapWith(
            Number,
          ),
        outputTokens:
          sql<number>`coalesce(sum(${modelUsage.outputTokens}),0)`.mapWith(
            Number,
          ),
      })
      .from(modelUsage)
      .where(where)
      .groupBy(group);
    const records = await ctx.db
      .select()
      .from(modelUsage)
      .where(where)
      .orderBy(desc(modelUsage.createdAt))
      .limit(50);
    return {
      groups,
      records: await Promise.all(
        records.map(async (r) => {
          const target = !r.targetId
            ? null
            : r.purpose === "channel_context"
              ? await visibleChannel(ctx.db, ctx.actor, r.targetId)
              : await findThread(ctx, r.targetId);
          return {
            ...r,
            targetId: target?.id ?? null,
            createdAt: r.createdAt.toISOString(),
          };
        }),
      ),
      monthlyLimit: row.monthlyLimit,
    };
  });
  registry.register(modelCommands.get, async (_, ctx) => {
    const all = (await rows(ctx)).filter((r) => available(r) && !r.serverCodex);
    // The legacy wire format requires a usable URL and has no health field.
    const list = [];
    for (const row of all) {
      const saved = await connection(row);
      if (saved) list.push(legacy(row, saved.baseUrl));
    }
    return { model: list[0] ?? null, models: list };
  });
  registry.register(modelCommands.set, async (input, ctx) => {
    const option = {
      modelId: input.modelId,
      alias: input.alias,
      enabled: true,
    };
    const row = input.id
      ? await update(
          {
            aiModelId: input.id,
            models: [option],
            baseUrl: input.baseUrl,
            apiKey: input.apiKey,
          },
          ctx,
          true,
        )
      : await create(
          {
            provider: "compatible",
            method: input.apiKey ? "api_key" : "local_llm",
            scope: "workspace",
            baseUrl: input.baseUrl,
            apiKey: input.apiKey,
            models: [option],
          },
          ctx,
          true,
        );
    return legacy(row, input.baseUrl);
  });
  registry.register(modelCommands.remove, ({ id }, ctx) => remove(id, ctx));
}
export async function workspaceHasModel(db: Transaction) {
  return !!(
    await db
      .select({ id: models.id })
      .from(models)
      .where(
        and(
          eq(models.scope, "workspace"),
          sql`((${models.serverCodex} and ${models.method}='subscription' and ${models.provider}='chatgpt') or (${models.method} <> 'subscription' and ${models.provider} not in ('chatgpt','claude')))`,
        ),
      )
      .limit(1)
  )[0];
}

export async function applySubscriptionLogin(
  ctx: CommandContext,
  id: string,
  email: string | null,
  plan: string | null,
  ids: string[],
) {
  const [row] = await ctx.db
    .update(models)
    .set({
      subscriptionBound: true,
      subscriptionGeneration: sql`${models.subscriptionGeneration} + 1`,
      accountWindows: [],
      subscriptionEmail: email,
      subscriptionPlan: plan,
      healthObservedAt: sql`clock_timestamp()`,
    })
    .where(
      and(
        eq(models.workspaceId, ctx.actor.workspaceId),
        eq(models.id, id),
        eq(models.serverCodex, true),
      ),
    )
    .returning();
  if (!row) throw new CommandError("not_found", "Subscription not found.", 404);
  return refreshCatalog(ctx, row, ids);
}
export async function reconcileServerLogin(
  ctx: CommandContext,
  id: string,
  state: string,
) {
  const row = await lookup(ctx, id);
  if (!row.serverCodex || row.scope !== "workspace") return;
  if (state === "signed_in") {
    if (
      row.attentionReason === "signed_out" ||
      row.attentionReason === "unreachable"
    )
      await refreshCatalog(ctx, row);
  } else if (state === "unavailable" || state === "signed_out") {
    const reason = state === "signed_out" ? "signed_out" : "unreachable";
    if (row.attentionReason !== reason)
      await setHealth(ctx, row, reason, null, await observationTime(ctx));
  }
}
export async function checkModelRecovery(db: Database, now = new Date()) {
  await purgeServerLogins(db, now);
  const candidates = await db
    .select()
    .from(models)
    .where(
      and(eq(models.scope, "workspace"), isNotNull(models.attentionReason)),
    )
    .orderBy(asc(models.id));
  for (const candidate of candidates) {
    const due = candidate.resumesAt && candidate.resumesAt <= now;
    const probe =
      (!candidate.serverCodex || candidate.subscriptionBound) &&
      (candidate.attentionReason === "unreachable" ||
        candidate.attentionReason === "signed_out") &&
      (!candidate.healthObservedAt ||
        Date.parse(candidate.healthObservedAt) <= now.getTime() - 300000);
    if (!due && !probe) continue;
    await db
      .transaction(async (tx) => {
        const ctx = context(tx, {
          memberId: candidate.creatorId,
          workspaceId: candidate.workspaceId,
          role: "member",
        });
        const [row] = await tx
          .select()
          .from(models)
          .where(eq(models.id, candidate.id));
        if (
          row?.scope !== "workspace" ||
          row.healthObservedAt !== candidate.healthObservedAt ||
          row.secret !== candidate.secret
        )
          return;
        if (due)
          await setHealth(ctx, row, null, null, await observationTime(ctx));
        else await refreshCatalog(ctx, row);
      })
      .catch((error: unknown) => {
        if (!(error instanceof CommandError)) throw error;
      });
  }
}
export function startModelRecovery(db: Database) {
  let running: Promise<void> | undefined;
  const tick = () => {
    if (!running)
      running = checkModelRecovery(db)
        .catch((e: unknown) =>
          console.error(
            "Workspace model recovery failed",
            e instanceof Error ? e.name : "unknown",
          ),
        )
        .finally(() => {
          running = undefined;
        });
  };
  const timer = setInterval(tick, 30_000);
  timer.unref();
  tick();
  return async () => {
    clearInterval(timer);
    await running;
  };
}
