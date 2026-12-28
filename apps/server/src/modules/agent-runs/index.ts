import { isDeepStrictEqual } from "node:util";
import { delegatedSessions } from "@work-system/db/schema/account";
import {
  agentRunItems as log,
  queuedPrompts,
  agentRuns as runs,
} from "@work-system/db/schema/agent-runs";
import {
  channels,
  notifications,
  threads,
} from "@work-system/db/schema/conversations";
import {
  pluginRunCredentials,
  pluginRuns,
} from "@work-system/db/schema/plugins";
import {
  approvalScope,
  agentRunCommands as c,
  isSubagentItemId,
  maskLegacyRunImage,
  projectRunLog,
  promptSettings,
  RunDisplayLimits,
  type RunLogItem,
  type RunResolution,
  runLogItem,
  runResolution,
  subagentItemId,
} from "@work-system/protocol/agent-runs";
import {
  publicRunResolution,
  publicRunRowItem,
} from "@work-system/protocol/run-row-tools";
import { and, asc, desc, eq, gt, inArray, or, sql } from "drizzle-orm";
import type { z } from "zod";
import { rewriteConversationLinksForPreview } from "../../agent-private-links.ts";
import { context } from "../../context.ts";
import {
  type CommandContext,
  CommandError,
  type Registry,
} from "../../registry.ts";
import { recordAgentUsage } from "../account/model.ts";
import { currentRequest } from "../account/request.ts";
import { firstLine } from "../context/first-line.ts";
import { findThread, requireThread } from "../conversations/access.ts";
import { postThread } from "../conversations/threads.ts";
import { registerRun } from "../plugins/widget-results.ts";
import { requireProject } from "../projects/access.ts";
import { registerActionApproval } from "./actions.ts";
import {
  bindRunAccess,
  ownerContextAllowed,
  preparedContextAllowed,
} from "./context-bindings.ts";
import { deviceHash, lockQueue, matchesDevice } from "./device.ts";
import { boundImageIds } from "./images.ts";
import { postingParent } from "./posting-parent.ts";
import {
  checkAnswer,
  checkPublicAnswer,
  containedGrant,
  continuesLegacySearch,
  invalid,
  redactAccountLimits,
  storedEntry,
} from "./projection.ts";
import { recordChoice, registerPromptSettings } from "./prompt-settings.ts";
import { registerPublicActions } from "./public-actions.ts";
import { registerQueue } from "./queue.ts";
import { readableRunHarnesses, readsWorkSystemRuns } from "./read-harness.ts";
import { bindReservedTurn } from "./reserved-turn.ts";
import { issueResultSync } from "./result-sync.ts";
import { retry } from "./retry.ts";
import { ack, emit } from "./run-events.ts";
import { registerSessionRequests } from "./session-requests.ts";
import { preserveSideItem, registerSideHistory } from "./side-history.ts";
import { registerThreadEditAction } from "./thread-edit.ts";
import { writeAnswer } from "./write-answer.ts";

type Run = typeof runs.$inferSelect;
type Update = z.output<typeof c.update.input>;
const missing = () =>
  new CommandError("not_found", "Agent answer not found.", 404);
const denied = () =>
  new CommandError(
    "forbidden",
    "Only the originating device and member may do that.",
    403,
  );
const conflict = (message: string) =>
  new CommandError("conflict", message, 409);
const expired = () =>
  new CommandError(
    "approval_expired",
    "This request is no longer pending.",
    409,
  );
const terminal = (state: Run["state"]) =>
  ["completed", "interrupted", "failed"].includes(state);

async function visible(ctx: CommandContext, r: Run) {
  if (ctx.actor.workspaceId !== r.workspaceId) return null;
  const answer = await findThread(ctx, r.answerId);
  return answer &&
    !answer.deletedAt &&
    answer.parentThreadId === (r.parentThreadId ?? r.threadId) &&
    answer.authorId === r.ownerId &&
    answer.agentPostKind === "answer"
    ? answer
    : null;
}
async function writer(
  ctx: CommandContext,
  id: string,
  key: string,
  allowRetired = false,
) {
  if (ctx.actor.agentId) throw denied();
  const where = and(
    eq(runs.id, id),
    eq(runs.workspaceId, ctx.actor.workspaceId),
  );
  const [binding] = await ctx.db.select().from(runs).where(where);
  if (!binding || !(await visible(ctx, binding))) throw missing();
  if (
    binding.ownerId !== ctx.actor.memberId ||
    !matchesDevice(binding.deviceHash, key)
  )
    throw denied();
  // Publication also locks the answer before locking the journal.
  await requireThread(ctx, binding.answerId, "author");
  const [r] = await ctx.db.select().from(runs).where(where).for("update");
  if (!r || (r.retired && !allowRetired)) throw missing();
  return r;
}

async function bind(
  ctx: CommandContext,
  i: z.output<typeof c.bind.input>,
  initial: "queued" | "running" = "running",
) {
  await lockQueue(ctx, i.threadId);
  if (ctx.actor.agentId) throw denied();
  await ctx.db.execute(
    sql`select pg_advisory_xact_lock(hashtextextended(${i.runId},419))`,
  );
  const [existing] = await ctx.db
    .select()
    .from(runs)
    .where(eq(runs.id, i.runId));
  const pin = async () => {
    if (i.delegation)
      await registerRun(
        ctx,
        i.delegation.agentId,
        {
          id: i.runId,
          threadId: i.threadId,
          parentThreadId: i.parentThreadId,
          answerId: i.answerId,
          tools: i.delegation.tools,
          catalog: i.delegation.catalog,
        },
        undefined,
        i.deviceKey,
      );
  };
  if (existing) {
    const r = await writer(ctx, i.runId, i.deviceKey);
    if (
      r.threadId !== i.threadId ||
      (i.projectId !== undefined && r.projectId !== i.projectId) ||
      (r.parentThreadId ?? r.threadId) !== (i.parentThreadId ?? i.threadId) ||
      r.answerId !== i.answerId ||
      r.harness !== i.harness ||
      Date.parse(r.startedAt) !== Date.parse(i.startedAt)
    )
      throw conflict("Run binding differs.");
    if (i.settings && !isDeepStrictEqual(r.promptSettings, i.settings))
      throw conflict("Run settings differ.");
    if (i.pluginMessageRequestId)
      await bindReservedTurn(ctx, i.pluginMessageRequestId, i, true);
    await pin();
    return {
      ...ack(r),
      ...(r.promptSettings
        ? {
            settingsApplied: r.settingsRevision !== null,
            settingsRevision: r.settingsRevision ?? undefined,
          }
        : {}),
    };
  }
  const root = await requireThread(ctx, i.threadId, "author");
  if (
    (i.settings &&
      (root.agentPostKind !== "thread" || i.settings.harness !== i.harness)) ||
    (!i.settings && i.settingsRevision !== undefined)
  )
    throw invalid("Invalid settings for this AI thread.");

  if (i.projectId) {
    await requireProject(ctx, i.projectId);
    const [channel] = await ctx.db
      .select({ projectId: channels.projectId })
      .from(channels)
      .where(eq(channels.id, root.channelId));
    if (channel?.projectId && channel.projectId !== i.projectId)
      throw invalid("The run project differs from the thread project.");
  }
  const parent = await postingParent(ctx, root, i.parentThreadId);
  await ctx.db.execute(
    sql`select pg_advisory_xact_lock(hashtextextended(${i.answerId},0))`,
  );
  const [delegation] = await ctx.db
    .select()
    .from(pluginRuns)
    .where(
      or(
        eq(pluginRuns.id, i.runId),
        and(eq(pluginRuns.answerId, i.answerId), eq(pluginRuns.retired, false)),
      ),
    );
  if (delegation) {
    if (
      (delegation.runDeviceHash &&
        !matchesDevice(delegation.runDeviceHash, i.deviceKey)) ||
      delegation.id !== i.runId ||
      delegation.answerId !== i.answerId ||
      delegation.threadId !== root.id ||
      (delegation.parentThreadId ?? root.id) !== parent.id ||
      delegation.workspaceId !== ctx.actor.workspaceId ||
      delegation.memberId !== ctx.actor.memberId
    )
      throw denied();
    const [credential] = await ctx.db
      .select({ id: delegatedSessions.sessionId })
      .from(pluginRunCredentials)
      .innerJoin(
        delegatedSessions,
        eq(delegatedSessions.tokenHash, pluginRunCredentials.tokenHash),
      )
      .where(
        and(
          eq(pluginRunCredentials.runId, i.runId),
          eq(delegatedSessions.sessionId, currentRequest().sessionId),
        ),
      );
    if (!credential) throw denied();
  }
  if (
    (
      await ctx.db
        .select({ id: threads.id })
        .from(threads)
        .where(eq(threads.id, i.answerId))
    ).length
  )
    throw conflict("Answer ID is already in use.");
  if (i.pluginMessageRequestId) {
    if (!root.isPrivate || root.agentPostKind !== "thread") throw denied();
    await bindReservedTurn(ctx, i.pluginMessageRequestId, i, false);
  }
  // A deep prompt may have arrived from the outbox after the device's startedAt.
  // Keep the thread timeline in posting order without changing the run clock.
  let postedAt = i.startedAt;
  if (parent.id !== root.id) {
    const [last] = await ctx.db
      .select({ at: threads.createdAt })
      .from(threads)
      .where(
        and(
          eq(threads.parentThreadId, parent.id),
          eq(threads.authorId, ctx.actor.memberId),
          eq(threads.agentPostKind, "prompt"),
        ),
      )
      .orderBy(desc(threads.createdAt))
      .limit(1);
    if (last && Date.parse(last.at) >= Date.parse(postedAt))
      postedAt = new Date(Date.parse(last.at) + 1).toISOString();
  }
  await postThread(ctx, {
    id: i.answerId,
    parentThreadId: parent.id,
    channelId: root.channelId,
    isPrivate: true,
    agentPostKind: "answer",
    authorAgent: i.agentName ?? i.harness,
    body: "",
    syncRevision: 1,
    createdAt: postedAt,
  });
  const [r] = await ctx.db
    .insert(runs)
    .values({
      id: i.runId,
      projectId: i.projectId,
      threadId: root.id,
      parentThreadId: parent.id === root.id ? null : parent.id,
      answerId: i.answerId,
      workspaceId: ctx.actor.workspaceId,
      ownerId: ctx.actor.memberId,
      deviceHash: deviceHash(i.deviceKey),
      state: initial,
      deviceName: i.deviceName,
      harness: i.harness,
      startedAt: i.startedAt,
    })
    .returning();
  if (!r) throw missing();
  await pin();
  await emit(ctx, r);
  const revision = i.settings
    ? await recordChoice(ctx, r.threadId, r.id, i.settings, i.settingsRevision)
    : null;
  return {
    ...ack(r),
    ...(i.settings
      ? {
          settingsApplied: revision !== null,
          settingsRevision: revision ?? undefined,
        }
      : {}),
  };
}
const pending = sql`${log.resolution}->>'status'='pending'`;
async function waitingState(ctx: CommandContext, r: Run, state: Run["state"]) {
  if (terminal(state)) return state;
  const [first] = await ctx.db
    .select({ kind: sql<string>`${log.entry}->'request'->>'kind'` })
    .from(log)
    .where(
      and(
        eq(log.runId, r.id),
        pending,
        sql`coalesce((${log.entry}->'request'->>'blocking')::boolean,true)`,
      ),
    )
    .orderBy(
      sql`case when ${log.entry}->'request'->>'kind' in ('question','mcp_input') then 1 else 0 end`,
    )
    .limit(1);
  if (first)
    return ["question", "mcp_input"].includes(first.kind)
      ? "waiting_input"
      : "waiting_approval";
  return state === "queued" ? state : "running";
}
async function notify(
  ctx: CommandContext,
  r: Run,
  state: string,
  requestId?: string,
) {
  const eventData = {
    type: "agent_run",
    state,
    runId: r.id,
    ...(requestId ? { requestId } : {}),
  };
  const where = and(
    eq(notifications.userId, r.ownerId),
    eq(notifications.threadId, r.answerId),
    eq(notifications.type, "agent_run"),
    eq(notifications.read, false),
  );
  // The notice names the Agent as its answer does, "{Prefix} {alias}" (04 1-6).
  // Answers from before that name was kept show the harness.
  const [answer] = await ctx.db
    .select({ agent: threads.authorAgent })
    .from(threads)
    .where(eq(threads.id, r.answerId));
  const actorAgent = answer?.agent ?? r.harness;
  const updated = await ctx.db
    .update(notifications)
    .set({ eventData, actorAgent, createdAt: new Date().toISOString() })
    .where(where)
    .returning({ id: notifications.id });
  if (!updated.length)
    await ctx.db.insert(notifications).values({
      id: crypto.randomUUID(),
      actorId: r.ownerId,
      userId: r.ownerId,
      actorAgent,
      threadId: r.answerId,
      type: "agent_run",
      eventData,
    });
  await ctx.emit("notification.created", {}, { type: "member", id: r.ownerId });
}
function publicJournalEntry(entry: RunLogItem) {
  return publicRunRowItem(maskLegacyRunImage(redactAccountLimits(entry)));
}
async function writeLog(
  ctx: CommandContext,
  r: Run,
  entries: RunLogItem[],
  late: boolean,
) {
  let lastSeq = r.lastSeq,
    cursor = r.cursor;
  const newRequests: { id: string; kind: string }[] = [];
  const childIds = entries.flatMap((entry) => {
    if (entry.kind === "subagent")
      return late || entry.seq > r.lastSeq ? [entry.itemId] : [];
    if (!late) return [];
    if (
      entry.kind === "request" ||
      !entry.nativeThreadId ||
      entry.parentItemId !== subagentItemId(entry.nativeThreadId)
    )
      throw conflict(
        "Only work from a known child thread can be sent after completion.",
      );
    return [entry.parentItemId];
  });
  // The writer holds the run lock throughout validation and insertion.
  const itemId = sql<string>`${log.entry}->>'itemId'`;
  const registered = childIds.length
    ? await ctx.db
        .select({ itemId })
        .from(log)
        .where(
          and(
            eq(log.runId, r.id),
            sql`${log.entry}->>'kind'='subagent'`,
            inArray(itemId, [...new Set(childIds)]),
          ),
        )
    : [];
  const children = new Set(registered.map((row) => row.itemId));
  if (late && childIds.some((id) => !children.has(id)))
    throw conflict("The child was not registered in this run.");
  const images = await boundImageIds(ctx, r.answerId, entries);
  for (const incoming of entries) {
    const raw = publicJournalEntry(incoming);
    const where = and(eq(log.runId, r.id), eq(log.seq, raw.seq));
    const [previous] =
      raw.seq <= lastSeq ? await ctx.db.select().from(log).where(where) : [];
    const prior = previous
      ? publicJournalEntry(runLogItem.parse(previous.entry))
      : undefined;
    if (prior && raw.revision < prior.revision) continue;
    if (!prior && raw.seq !== lastSeq + 1)
      throw conflict(`Send work log seq ${lastSeq + 1} first.`);
    if (
      prior &&
      (prior.itemId !== raw.itemId ||
        (prior.kind !== raw.kind && !continuesLegacySearch(prior, raw)) ||
        (prior.kind === "image" &&
          raw.kind === "image" &&
          (prior.detail.kind !== raw.detail.kind ||
            prior.nativeThreadId !== raw.nativeThreadId ||
            prior.nativeTurnId !== raw.nativeTurnId)) ||
        ((isSubagentItemId(prior.parentItemId) ||
          isSubagentItemId(raw.parentItemId)) &&
          prior.parentItemId !== raw.parentItemId) ||
        (prior.kind !== "subagent" &&
          prior.nativeRequestId !== raw.nativeRequestId) ||
        (prior.kind === "request" &&
          raw.kind === "request" &&
          prior.request.id !== raw.request.id))
    )
      throw conflict("Work log identity differs.");
    if (
      prior?.kind === "request" &&
      previous?.resolution &&
      runResolution.parse(previous.resolution).status !== "pending" &&
      raw.revision > prior.revision
    )
      continue;
    const [usage] =
      raw.kind === "file_change"
        ? await ctx.db
            .select({
              chars: sql<number>`coalesce(sum(${log.patchChars}),0)::integer`,
            })
            .from(log)
            .where(and(eq(log.runId, r.id), sql`${log.seq}<>${raw.seq}`))
        : [];
    const { entry, patchChars } = projectRunLog(
      storedEntry(raw),
      previous && prior?.revision === raw.revision
        ? previous.patchChars
        : 128000 - (usage?.chars ?? 0),
    );
    if (
      prior?.kind === "request" &&
      entry.kind === "request" &&
      !isDeepStrictEqual(prior.request, entry.request)
    )
      throw conflict("Pending request terms differ.");
    if (!runLogItem.safeParse(entry).success)
      throw invalid("Invalid work log projection.");
    if (
      entry.kind === "image" &&
      entry.detail.attachmentId &&
      prior?.revision !== entry.revision &&
      !images.has(entry.detail.attachmentId)
    )
      throw invalid("Expected an image attached to this answer.");
    if (prior) {
      if (prior.revision === entry.revision) {
        if (!isDeepStrictEqual(prior, entry))
          throw conflict("Work log revision differs.");
        continue;
      }
      await preserveSideItem(ctx, r.id, prior);
      await ctx.db
        .update(log)
        .set({ entry, patchChars, cursor: ++cursor })
        .where(where);
    } else {
      if (entry.kind === "subagent") {
        if (children.has(entry.itemId))
          throw conflict("This child thread already has a work log seq.");
        children.add(entry.itemId);
      }
      const requestId = entry.kind === "request" ? entry.request.id : null;
      const inserted = await ctx.db
        .insert(log)
        .values({
          runId: r.id,
          seq: entry.seq,
          cursor: ++cursor,
          entry,
          patchChars,
          requestId,
          resolution: requestId ? { status: "pending" } : null,
        })
        .onConflictDoNothing()
        .returning({ seq: log.seq });
      if (!inserted.length) throw conflict("Request ID is already in use.");
      if (entry.kind === "request") newRequests.push(entry.request);
      lastSeq = entry.seq;
    }
  }
  return { lastSeq, cursor, newRequests };
}

async function syncChildLog(
  ctx: CommandContext,
  i: z.output<typeof c.syncChildLog.input>,
) {
  const r = await writer(ctx, i.runId, i.deviceKey);
  if (!terminal(r.state))
    throw conflict("Send active child work through the run update.");
  const { lastSeq, cursor } = await writeLog(ctx, r, i.workLog, true);
  if (cursor === r.cursor) return ack(r);
  // The terminal updateSeq can still have an outstanding result-sync receipt.
  const [next] = await ctx.db
    .update(runs)
    .set({ lastSeq, cursor })
    .where(eq(runs.id, r.id))
    .returning();
  if (!next) throw missing();
  await emit(ctx, next);
  return ack(next);
}

async function update(ctx: CommandContext, i: Update) {
  const r = await writer(ctx, i.runId, i.deviceKey);
  const hasResultManifest =
    i.pendingResults !== undefined ||
    i.pendingUpdateSeq !== undefined ||
    i.catalog !== undefined;
  if (
    hasResultManifest &&
    (!i.state ||
      !terminal(i.state) ||
      !i.catalog ||
      !i.pendingResults ||
      !i.pendingUpdateSeq ||
      i.pendingUpdateSeq <= i.updateSeq)
  )
    throw invalid("Incomplete terminal result registration.");
  if (i.modelUsage && (!i.state || !terminal(i.state)))
    throw invalid("Report model usage with a terminal update.");
  if (i.updateSeq <= r.updateSeq)
    return hasResultManifest
      ? { ...ack(r), ...(await issueResultSync(ctx, r, i, false)) }
      : ack(r);
  if (i.updateSeq !== r.updateSeq + 1 && !i.workLog?.length)
    throw conflict(`Send updateSeq ${r.updateSeq + 1} first.`);
  if (terminal(r.state)) throw conflict("Run is already finished.");
  if (r.state === "queued" || i.state === "queued") {
    const [queued] = await ctx.db
      .select({ id: queuedPrompts.runId })
      .from(queuedPrompts)
      .where(eq(queuedPrompts.runId, r.id));
    if (
      queued &&
      (r.state !== "queued" ||
        (i.state && i.state !== "queued") ||
        i.contextAccessId !== undefined ||
        i.body !== undefined ||
        i.usage ||
        i.workLog?.length ||
        i.error ||
        i.durationMs ||
        i.expireRequestIds?.length)
    )
      throw conflict("Claim the queued prompt before updating its run.");
  }
  const guarded =
    (i.contextAccessId ||
      i.body !== undefined ||
      i.workLog?.length ||
      i.state === "completed") &&
    (await bindRunAccess(ctx, r, i.contextAccessId));
  // Image entries in this update may reference attachments newly bound by its body.
  if (i.body !== undefined) await writeAnswer(ctx, r, i.updateSeq, i.body);
  // Do not project protected source IDs or omission hints into shared logs,
  // including a retry from an older device that still sends them.
  const entries = (i.workLog ?? []).map((entry) =>
    guarded && entry.kind === "context"
      ? { ...entry, detail: { ...entry.detail, threadIds: [], omitted: [] } }
      : entry,
  );
  const journal = await writeLog(ctx, r, entries, false);
  const { lastSeq, newRequests } = journal;
  let cursor = journal.cursor;
  const now = new Date().toISOString();
  const state = i.state ?? r.state;
  const ids = i.expireRequestIds ?? [];
  if (terminal(state) || ids.length) {
    const open = await ctx.db
      .select({ seq: log.seq })
      .from(log)
      .where(
        and(
          eq(log.runId, r.id),
          pending,
          terminal(state) ? undefined : inArray(log.requestId, ids),
        ),
      )
      .orderBy(asc(log.seq));
    for (const row of open)
      await ctx.db
        .update(log)
        .set({ cursor: ++cursor, resolution: { status: "expired", at: now } })
        .where(and(eq(log.runId, r.id), eq(log.seq, row.seq)));
  }
  const [next] = await ctx.db
    .update(runs)
    .set({
      state: await waitingState(ctx, r, state),
      updateSeq: i.updateSeq,
      lastSeq,
      cursor: ++cursor,
      lastSeenAt: now,
      finishedAt: terminal(state) ? now : null,
      usage: i.usage,
      error: i.error
        ? new RunDisplayLimits().text(i.error, 4000, "error")
        : i.error,
      durationMs: i.durationMs,
    })
    .where(eq(runs.id, r.id))
    .returning();
  if (!next) throw missing();
  if (i.modelUsage) await recordAgentUsage(ctx, next, i.modelUsage);
  const latestRequest = newRequests.findLast(
    (request) => !ids.includes(request.id),
  );
  if (next.state === "completed" || next.state === "failed")
    await notify(ctx, next, next.state);
  else if (!terminal(next.state) && latestRequest)
    await notify(
      ctx,
      next,
      ["question", "mcp_input"].includes(latestRequest.kind)
        ? "waiting_input"
        : "waiting_approval",
      latestRequest.id,
    );
  await emit(ctx, next);
  if (terminal(next.state))
    await ctx.db
      .delete(delegatedSessions)
      .where(
        inArray(
          delegatedSessions.tokenHash,
          ctx.db
            .select({ hash: pluginRunCredentials.tokenHash })
            .from(pluginRunCredentials)
            .where(eq(pluginRunCredentials.runId, r.id)),
        ),
      );
  return hasResultManifest
    ? { ...ack(next), ...(await issueResultSync(ctx, next, i, true)) }
    : ack(next);
}
async function respond(
  ctx: CommandContext,
  i: z.output<typeof c.respond.input>,
) {
  const r = await writer(ctx, i.runId, i.deviceKey);
  const where = and(eq(log.runId, r.id), eq(log.requestId, i.requestId));
  const [row] = await ctx.db.select().from(log).where(where);
  if (!row) throw missing();
  const e = runLogItem.parse(row.entry);
  if (e.kind !== "request") throw missing();
  const prior = runResolution.parse(row.resolution);
  const limits = new RunDisplayLimits();
  const resolution: RunResolution = {
    status: "resolved",
    at:
      prior.status === "resolved"
        ? (i.resolvedAt ?? prior.at)
        : (i.resolvedAt ?? new Date().toISOString()),
    outcome: i.outcome ?? "answered",
    ...(i.granted !== undefined
      ? { granted: limits.fields(i.granted, "granted") }
      : {}),
    ...(i.scope ? { scope: i.scope } : {}),
    responseId: i.responseId,
    ...(i.feedback !== undefined
      ? { feedback: limits.text(i.feedback, 4000, "feedback") }
      : {}),
    ...(i.choiceId === undefined ? {} : { choiceId: i.choiceId }),
    ...(i.answer === undefined
      ? {}
      : { answer: limits.fields(i.answer, "answer") }),
  };
  if (limits.cuts.length && resolution.status === "resolved")
    resolution.truncation = limits.cuts;
  if (prior.status === "resolved" && isDeepStrictEqual(prior, resolution))
    return { requestId: i.requestId, resolution: prior, cursor: row.cursor };
  if (prior.status !== "pending" || terminal(r.state)) throw expired();
  if (
    e.request.choices.length &&
    !e.request.choices.some((c) => c.id === i.choiceId)
  )
    throw invalid("Choose an offered response.");
  if (i.choiceId && !e.request.choices.some((c) => c.id === i.choiceId))
    throw invalid("Unknown response choice.");
  // A Work System card's choice is the approval scope it grants (04 9-5).
  const workSystemCard = e.method === "workSystem/action/requestApproval";
  if (workSystemCard && i.scope && i.scope !== i.choiceId)
    throw invalid("Choose an offered permission scope.");
  // Cards synced before their scopes were recorded list them only as choices.
  const legacyCardScope =
    workSystemCard &&
    !e.request.scopes.length &&
    approvalScope.safeParse(i.scope).success;
  if (i.scope && !e.request.scopes.includes(i.scope) && !legacyCardScope)
    throw invalid("Choose an offered permission scope.");
  if (i.granted !== undefined) {
    checkAnswer(i.granted);
    if (
      e.request.kind === "permissions" &&
      !containedGrant(e.request.permissions, i.granted)
    )
      throw invalid("The grant exceeds the requested permissions.");
  }
  if (i.answer !== undefined) checkPublicAnswer(e.request, i.answer);
  await ctx.db
    .update(log)
    .set({ cursor: r.cursor + 1, resolution })
    .where(where);
  const [next] = await ctx.db
    .update(runs)
    .set({ cursor: r.cursor + 1, state: await waitingState(ctx, r, r.state) })
    .where(eq(runs.id, r.id))
    .returning();
  if (!next) throw missing();
  await emit(ctx, next);
  return { requestId: i.requestId, resolution, cursor: next.cursor };
}
async function pendingCounts(ctx: CommandContext, runId: string) {
  const [counts] = await ctx.db
    .select({
      inputs: sql<number>`count(*) filter (where ${log.entry}->'request'->>'kind' in ('question','mcp_input'))::integer`,
      approvals: sql<number>`count(*) filter (where ${log.entry}->'request'->>'kind' not in ('question','mcp_input'))::integer`,
    })
    .from(log)
    .where(and(eq(log.runId, runId), pending));
  return counts;
}
// A queued run has an explicit prompt. Otherwise use the first visible prompt
// in the owner's thread while the generated thread title is still pending.
async function activityPrompt(
  ctx: CommandContext,
  r: Run,
  promptId: string | null,
) {
  const parent = r.parentThreadId ?? r.threadId;
  // Posting time can be later than the start on an offline device.
  const [candidate] = promptId
    ? [{ id: promptId }]
    : await ctx.db
        .select({ id: threads.id })
        .from(threads)
        .where(
          and(
            eq(threads.parentThreadId, parent),
            eq(threads.authorId, r.ownerId),
            eq(threads.agentPostKind, "prompt"),
          ),
        )
        .orderBy(asc(threads.createdAt), asc(threads.id))
        .limit(1);
  if (!candidate) return undefined;
  const prompt = await findThread(ctx, candidate.id);
  if (
    !prompt ||
    prompt.deletedAt ||
    prompt.authorId !== r.ownerId ||
    prompt.parentThreadId !== parent ||
    prompt.agentPostKind !== "prompt"
  )
    return undefined;
  const safe = await rewriteConversationLinksForPreview(ctx, [prompt.body]);
  return firstLine(safe.get(prompt.body) ?? prompt.body) || undefined;
}
async function list(ctx: CommandContext, state: "active" | "recent") {
  const result = [];
  const supported = readableRunHarnesses();
  let before: { startedAt: string; id: string } | undefined;
  for (;;) {
    const batch = await ctx.db
      .select({
        r: runs,
        body: threads.body,
        promptId: queuedPrompts.promptId,
        channelId: channels.id,
        channelName: channels.name,
        folderPath: channels.folderPath,
        projectId: channels.projectId,
      })
      .from(runs)
      .innerJoin(threads, eq(threads.id, runs.threadId))
      .leftJoin(queuedPrompts, eq(queuedPrompts.runId, runs.id))
      .innerJoin(channels, eq(channels.id, threads.channelId))
      .where(
        and(
          eq(runs.workspaceId, ctx.actor.workspaceId),
          eq(runs.ownerId, ctx.actor.memberId),
          eq(runs.retired, false),
          supported,
          state === "recent"
            ? sql`${runs.finishedAt} is not null`
            : sql`${runs.finishedAt} is null`,
          before
            ? sql`(${runs.startedAt},${runs.id}) < (${before.startedAt}::timestamptz,${before.id}::uuid)`
            : undefined,
        ),
      )
      .orderBy(desc(runs.startedAt), desc(runs.id))
      .limit(50);
    const previews = await rewriteConversationLinksForPreview(
      ctx,
      batch.map(({ body }) => body),
    );
    for (const { r, body, promptId, ...location } of batch) {
      if (!(await visible(ctx, r))) continue;
      const counts = await pendingCounts(ctx, r.id);
      // 01 D-45: rewrite conversation links before the title becomes plain text.
      const shown = previews.get(body) ?? body;
      const title = firstLine(shown, undefined, Number.POSITIVE_INFINITY);
      const promptPreview = title
        ? undefined
        : await activityPrompt(ctx, r, promptId);
      result.push({
        ...ack(r),
        ...location,
        title,
        ...(promptPreview && { promptPreview }),
        threadId: r.threadId,
        ...(r.parentThreadId && { parentThreadId: r.parentThreadId }),
        answerId: r.answerId,
        deviceName: r.deviceName,
        harness: r.harness,
        startedAt: new Date(r.startedAt).toISOString(),
        finishedAt: r.finishedAt ? new Date(r.finishedAt).toISOString() : null,
        durationMs: r.durationMs,
        error: r.error,
        pendingApprovals: counts?.approvals ?? 0,
        pendingInputs: counts?.inputs ?? 0,
      });
      if (state === "recent" && result.length === 50) return { runs: result };
    }
    const last = batch.at(-1)?.r;
    if (!last || batch.length < 50) return { runs: result };
    before = { startedAt: last.startedAt, id: last.id };
  }
}
async function get(ctx: CommandContext, i: z.output<typeof c.get.input>) {
  if (i.checkContextAccess) {
    return {
      run: null,
      items: [],
      nextCursor: 0,
      hasMore: false,
      ...(await ownerContextAllowed(ctx, i.answerId, i.checkContextAccess)),
    };
  }
  let answer = await findThread(ctx, i.answerId);
  if (!answer || answer.deletedAt) throw missing();
  const [r] = await ctx.db
    .select()
    .from(runs)
    .where(
      and(
        eq(runs.answerId, i.answerId),
        eq(runs.retired, false),
        eq(runs.workspaceId, ctx.actor.workspaceId),
      ),
    )
    .for("share");
  if (r) {
    answer = await visible(ctx, r);
    if (!answer) throw missing();
  }
  if (!r || (r.harness === "work-system" && !readsWorkSystemRuns()))
    return { run: null, items: [], nextCursor: 0, hasMore: false };
  const [queue] =
    r.ownerId === ctx.actor.memberId && !ctx.actor.agentId
      ? await ctx.db
          .select({
            promptId: queuedPrompts.promptId,
            revision: queuedPrompts.revision,
            settings: queuedPrompts.settings,
          })
          .from(queuedPrompts)
          .where(eq(queuedPrompts.runId, r.id))
      : [];
  const storedSettings = r.promptSettings ?? queue?.settings;
  const logsVisible = r.ownerId === ctx.actor.memberId || r.logsPublic;
  const counts = logsVisible ? await pendingCounts(ctx, r.id) : null;
  const rows = logsVisible
    ? await ctx.db
        .select()
        .from(log)
        .where(and(eq(log.runId, r.id), gt(log.cursor, i.after)))
        .orderBy(asc(log.cursor))
        .limit(i.limit + 1)
    : [];
  const items = rows.slice(0, i.limit).map((row) => {
    const entry = publicJournalEntry(runLogItem.parse(row.entry));
    const resolution =
      row.resolution === null ? null : runResolution.parse(row.resolution);
    return {
      entry,
      resolution: publicRunResolution(entry, resolution),
      cursor: row.cursor,
    };
  });
  const images = await boundImageIds(
    ctx,
    r.answerId,
    items.map((row) => row.entry),
  );
  for (const row of items) {
    const e = row.entry;
    if (
      e.kind === "image" &&
      e.detail.attachmentId &&
      !images.has(e.detail.attachmentId)
    )
      row.entry = { ...e, detail: { kind: e.detail.kind } };
  }
  const hasMore = rows.length > i.limit;
  return {
    run: {
      ...ack(r),
      ...(r.ownerId === ctx.actor.memberId && !ctx.actor.agentId
        ? {
            settings: storedSettings
              ? promptSettings.parse(storedSettings)
              : null,
          }
        : {}),
      ...(queue
        ? {
            queue: { ...queue, settings: promptSettings.parse(queue.settings) },
          }
        : {}),
      threadId: r.threadId,
      ...(r.parentThreadId && { parentThreadId: r.parentThreadId }),
      answerId: r.answerId,
      harness: r.harness,
      deviceName: r.deviceName,
      startedAt: new Date(r.startedAt).toISOString(),
      finishedAt: r.finishedAt ? new Date(r.finishedAt).toISOString() : null,
      error: logsVisible ? r.error : null,
      durationMs: r.durationMs,
      body: answer.body,
      usage: logsVisible ? r.usage : null,
      logsVisible,
      pendingApprovals: counts?.approvals ?? 0,
      pendingInputs: counts?.inputs ?? 0,
      ...(!logsVisible ? { lastSeq: 0, cursor: 0, updateSeq: 0 } : {}),
    },
    items,
    nextCursor: hasMore
      ? (items.at(-1)?.cursor ?? i.after)
      : logsVisible
        ? r.cursor
        : 0,
    hasMore,
  };
}
export async function publishRunLogs(
  ctx: CommandContext,
  answerIds: string[],
  includeWorkLogs: boolean,
) {
  if (!answerIds.length) return;
  const rows = await ctx.db
    .select()
    .from(runs)
    .where(
      and(
        eq(runs.workspaceId, ctx.actor.workspaceId),
        eq(runs.ownerId, ctx.actor.memberId),
        inArray(runs.answerId, answerIds),
        eq(runs.retired, false),
      ),
    )
    .orderBy(asc(runs.id))
    .for("update");
  for (const r of rows) {
    if (!terminal(r.state)) throw conflict("Wait for the agent to finish.");
    await ctx.db
      .update(runs)
      .set({ logsPublic: includeWorkLogs })
      .where(eq(runs.id, r.id));
  }
}
export function register(registry: Registry) {
  registerActionApproval(registry);
  registerThreadEditAction(registry);
  registerPublicActions(registry);
  registerPromptSettings(registry);
  registerQueue(registry, { bind, writer, emit });
  registerSessionRequests(registry);
  registerSideHistory(registry);
  registry.register(c.syncChildLog, (i, ctx) => syncChildLog(ctx, i));
  registry.register(c.list, ({ state }, ctx) => list(ctx, state));
  registry.register(c.retry, (input, ctx) => retry(ctx, input, writer, emit));
  registry.register(c.bind, (i, ctx) => bind(ctx, i));
  registry.register(c.update, (i, ctx) => update(ctx, i));
  registry.register(c.get, (i, ctx) => get(ctx, i));
  registry.register(c.checkPreparedContext, async (i, ctx) => ({
    allowed: await preparedContextAllowed(ctx, i),
  }));
  registry.register(c.respond, (i, ctx) => respond(ctx, i));
  registry.onVisibility("agentRun", async (tx, actor, id) => {
    const [r] = await tx
      .select()
      .from(runs)
      .where(and(eq(runs.id, id), eq(runs.workspaceId, actor.workspaceId)));
    return (
      !!r &&
      !r.retired &&
      (actor.memberId === r.ownerId || r.logsPublic) &&
      !!(await visible(context(tx, actor), r))
    );
  });
}
