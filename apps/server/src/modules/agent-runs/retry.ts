import { createHmac } from "node:crypto";
import { delegatedSessions } from "@work-system/db/schema/account";
import {
  queuedPrompts,
  agentRuns as runs,
} from "@work-system/db/schema/agent-runs";
import { threads } from "@work-system/db/schema/conversations";
import {
  pluginRunCredentials,
  pluginRuns,
  pluginToolCatalogs,
} from "@work-system/db/schema/plugins";
import type { agentRunCommands } from "@work-system/protocol/agent-runs";
import { and, desc, eq, inArray, sql } from "drizzle-orm";
import type { z } from "zod";
import { type CommandContext, CommandError } from "../../registry.ts";
import { deriveSecretKey } from "../../secret-key.ts";
import { hash } from "../account/auth.ts";
import { currentRequest } from "../account/request.ts";
import { emitThread, requireThread } from "../conversations/access.ts";
import { bindAttachments } from "../conversations/attachments.ts";
import { confirmedTools } from "../plugins/tool-catalog.ts";
import { registerRun } from "../plugins/widget-results.ts";
import { deviceHash, lockQueue, matchesDevice } from "./device.ts";
import { postingParent } from "./posting-parent.ts";

type Run = typeof runs.$inferSelect;
const conflict = () =>
  new CommandError(
    "conflict",
    "This run cannot be retried with this request.",
    409,
  );
type Input = z.output<typeof agentRunCommands.retry.input>;
async function result(
  ctx: CommandContext,
  i: Input,
  next: Run,
  create: boolean,
) {
  const response = { runId: next.id, answerId: next.answerId };
  if (!i.delegation) return response;
  const request = currentRequest();
  // Bound to the initiating login session and this specific device request.
  // The database stores only its hash. Replaying a receipt never mints a second token.
  const payload = JSON.stringify([
    "retry",
    request.sessionId,
    next.id,
    i.newDeviceKey,
    i.requestId,
  ]);
  const token = createHmac(
    "sha256",
    deriveSecretKey(request.secret, "agent-retry-delegation"),
  )
    .update(payload)
    .digest("base64url");
  const tokenHash = hash(token);
  if (create) {
    const expiresAt = new Date(Date.now() + 3600000);
    await ctx.db.insert(delegatedSessions).values({
      tokenHash,
      expiresAt,
      sessionId: request.sessionId,
      agentId: i.delegation.agentId,
    });
    await registerRun(
      ctx,
      i.delegation.agentId,
      {
        id: next.id,
        answerId: next.answerId,
        threadId: next.threadId,
        ...(next.parentThreadId && { parentThreadId: next.parentThreadId }),
        tools: i.delegation.tools,
        catalog: i.delegation.catalog,
      },
      tokenHash,
      i.newDeviceKey,
    );
    return {
      ...response,
      delegation: { token, expiresAt: expiresAt.toISOString() },
    };
  }
  if (next.finishedAt) return response;
  const [grant] = await ctx.db
    .select({ expiresAt: delegatedSessions.expiresAt })
    .from(delegatedSessions)
    .where(eq(delegatedSessions.tokenHash, tokenHash));
  if (grant) {
    if (grant.expiresAt.getTime() <= Date.now()) return response;
    return {
      ...response,
      delegation: { token, expiresAt: grant.expiresAt.toISOString() },
    };
  }
  // Allow idempotent replays for retries issued before HKDF key derivation.
  const legacyToken = createHmac("sha256", request.secret)
    .update(payload)
    .digest("base64url");
  const [legacyGrant] = await ctx.db
    .select({ expiresAt: delegatedSessions.expiresAt })
    .from(delegatedSessions)
    .where(eq(delegatedSessions.tokenHash, hash(legacyToken)));
  if (!legacyGrant || legacyGrant.expiresAt.getTime() <= Date.now())
    return response;
  return {
    ...response,
    delegation: {
      token: legacyToken,
      expiresAt: legacyGrant.expiresAt.toISOString(),
    },
  };
}
export async function retry(
  ctx: CommandContext,
  i: z.output<typeof agentRunCommands.retry.input>,
  writer: (
    ctx: CommandContext,
    id: string,
    key: string,
    allowRetired?: boolean,
  ) => Promise<Run>,
  emit: (ctx: CommandContext, run: Run) => Promise<void>,
) {
  if (ctx.actor.agentId)
    throw new CommandError("forbidden", "Permission denied.", 403);
  const [scope] = await ctx.db
    .select({
      thread: runs.threadId,
      parent: runs.parentThreadId,
      answer: runs.answerId,
    })
    .from(runs)
    .where(
      and(eq(runs.id, i.runId), eq(runs.workspaceId, ctx.actor.workspaceId)),
    );
  if (!scope) throw new CommandError("not_found", "Agent run not found.", 404);
  await lockQueue(ctx, scope.thread);
  const root = await requireThread(ctx, scope.thread, "author");
  await postingParent(ctx, root, scope.parent ?? undefined);
  await ctx.db.execute(
    sql`select pg_advisory_xact_lock(hashtextextended(${scope.answer},0))`,
  );
  const old = await writer(ctx, i.runId, i.deviceKey, true);
  const [originalCatalog] = await ctx.db
    .select({ deviceId: pluginToolCatalogs.deviceId })
    .from(pluginRuns)
    .innerJoin(
      pluginToolCatalogs,
      eq(pluginToolCatalogs.id, pluginRuns.toolCatalogId),
    )
    .where(eq(pluginRuns.id, old.id));
  if (
    originalCatalog &&
    (originalCatalog.deviceId !== i.delegation?.catalog?.deviceId ||
      !matchesDevice(
        originalCatalog.deviceId,
        i.delegation?.catalog?.deviceKey,
      ))
  )
    throw new CommandError(
      "forbidden",
      "Retry on the original catalog device.",
      403,
    );
  const [existing] = await ctx.db
    .select()
    .from(runs)
    .where(eq(runs.retryOf, old.id));
  const digest = hash(
    JSON.stringify([
      i.requestId,
      i.newRunId,
      i.newDeviceKey,
      Date.parse(i.startedAt),
      i.delegation ?? null,
    ]),
  );
  if (existing) {
    if (existing.retired || existing.retryDigest !== digest) throw conflict();
    if (i.delegation?.catalog)
      await confirmedTools(ctx, i.delegation.catalog, i.delegation.tools);
    return result(ctx, i, existing, false);
  }
  if (
    old.retired ||
    !["interrupted", "failed"].includes(old.state) ||
    i.runId === i.newRunId ||
    i.deviceKey === i.newDeviceKey ||
    Date.parse(i.startedAt) < Date.parse(old.startedAt)
  )
    throw conflict();
  const [last] = await ctx.db
    .select({ id: runs.id })
    .from(runs)
    .where(and(eq(runs.threadId, old.threadId), eq(runs.retired, false)))
    .orderBy(desc(runs.startedAt), desc(runs.id))
    .limit(1);
  if (last?.id !== old.id) throw conflict();
  const [queued] = await ctx.db
    .select({ settings: queuedPrompts.settings })
    .from(queuedPrompts)
    .where(eq(queuedPrompts.runId, old.id));
  if (
    (
      await ctx.db
        .select({ id: pluginRuns.id })
        .from(pluginRuns)
        .where(eq(pluginRuns.id, i.newRunId))
    ).length
  )
    throw conflict();
  await ctx.db.update(runs).set({ retired: true }).where(eq(runs.id, old.id));
  await ctx.db
    .update(pluginRuns)
    .set({ retired: true })
    .where(eq(pluginRuns.id, old.id));
  await ctx.db
    .delete(delegatedSessions)
    .where(
      inArray(
        delegatedSessions.tokenHash,
        ctx.db
          .select({ hash: pluginRunCredentials.tokenHash })
          .from(pluginRunCredentials)
          .where(eq(pluginRunCredentials.runId, old.id)),
      ),
    );
  const [next] = await ctx.db
    .insert(runs)
    .values({
      id: i.newRunId,
      projectId: old.projectId,
      workspaceId: old.workspaceId,
      ownerId: old.ownerId,
      threadId: old.threadId,
      parentThreadId: old.parentThreadId,
      answerId: old.answerId,
      deviceHash: deviceHash(i.newDeviceKey),
      deviceName: old.deviceName,
      harness: old.harness,
      promptSettings: old.promptSettings ?? queued?.settings,
      settingsRevision: old.settingsRevision,
      startedAt: i.startedAt,
      retryOf: old.id,
      retryDigest: digest,
    })
    .onConflictDoNothing()
    .returning();
  if (!next) throw conflict();
  const [answer] = await ctx.db
    .update(threads)
    .set({
      body: "",
      editedAt: null,
      syncRevision: sql`${threads.syncRevision}+1`,
    })
    .where(eq(threads.id, old.answerId))
    .returning();
  if (!answer) throw conflict();
  await bindAttachments(ctx, answer);
  await emitThread(ctx, answer, "thread.updated");
  await emit(ctx, next);
  return result(ctx, i, next, true);
}
