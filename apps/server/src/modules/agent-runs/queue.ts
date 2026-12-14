import { createHash } from "node:crypto";
import {
  agentRuns,
  queuedPrompts,
  queueReceipts,
} from "@work-system/db/schema/agent-runs";
import { threads } from "@work-system/db/schema/conversations";
import { pluginPromptRequests } from "@work-system/db/schema/plugins";
import {
  agentRunCommands as c,
  promptSettings,
} from "@work-system/protocol/agent-runs";
import { and, asc, eq, gt, inArray, isNull, lt, ne, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import type { z } from "zod";
import {
  type CommandContext,
  CommandError,
  type Registry,
} from "../../registry.ts";
import { indexThreadBody } from "../../thread-body-parts.ts";
import {
  emitThread,
  requireThread,
  visiblePost,
} from "../conversations/access.ts";
import { postThread } from "../conversations/threads.ts";
import { lockQueue } from "./device.ts";
import { postingParent } from "./posting-parent.ts";
import { recordChoice } from "./prompt-settings.ts";
import { readableRunHarnesses } from "./read-harness.ts";

type Run = typeof agentRuns.$inferSelect;
type Result = z.output<typeof c.enqueue.output>;
type Enqueue = z.output<typeof c.enqueue.input>;
type Action =
  | z.output<typeof c.editQueued.input>
  | z.output<typeof c.claimQueued.input>;
type ActionName = "edit" | "cancel" | "claim";
type Commands = {
  bind: (
    ctx: CommandContext,
    i: Enqueue,
    initial: "queued",
  ) => Promise<unknown>;
  writer: (ctx: CommandContext, id: string, key: string) => Promise<Run>;
  emit: (ctx: CommandContext, r: Run) => Promise<void>;
};
const conflict = () =>
  new CommandError(
    "conflict",
    "This queue request has already been used.",
    409,
  );
const missing = () =>
  new CommandError("not_found", "Queued prompt is unavailable.", 404);
async function receipt(
  ctx: CommandContext,
  input: Enqueue | Action,
  name: string,
) {
  const { deviceKey, ...body } = input;
  const digest = createHash("sha256")
    .update(JSON.stringify([name, body]))
    .digest("hex");
  const where = and(
    eq(queueReceipts.runId, input.runId),
    eq(queueReceipts.requestId, input.requestId),
  );
  const [row] = await ctx.db.select().from(queueReceipts).where(where);
  if (row && row.digest !== digest) throw conflict();
  return {
    previous: row ? c.enqueue.output.parse(row.result) : undefined,
    async save(result: Result) {
      await ctx.db.insert(queueReceipts).values({
        runId: input.runId,
        requestId: input.requestId,
        digest,
        result,
      });
      return result;
    },
  };
}
async function enqueue(ctx: CommandContext, input: Enqueue, api: Commands) {
  if (ctx.actor.agentId)
    throw new CommandError(
      "forbidden",
      "Only the originating member may queue a prompt.",
      403,
    );
  if (
    input.settings.harness !== input.harness ||
    input.promptId === input.answerId ||
    !input.prompt.trim()
  )
    throw new CommandError("invalid_input", "Invalid queued prompt.");
  await lockQueue(ctx, input.threadId);
  const root = await requireThread(ctx, input.threadId, "author");
  if (root.agentPostKind !== "thread") throw missing();
  const parent = await postingParent(ctx, root, input.parentThreadId);
  const [existing] = await ctx.db
    .select({ id: agentRuns.id })
    .from(agentRuns)
    .where(eq(agentRuns.id, input.runId));
  if (existing) await api.writer(ctx, input.runId, input.deviceKey);
  const ack = await receipt(ctx, input, "enqueue");
  if (ack.previous) return ack.previous;
  if (existing) throw conflict();
  await ctx.db.execute(
    sql`select pg_advisory_xact_lock(hashtextextended(${input.promptId},0))`,
  );
  const [reserved] = await ctx.db
    .select({ runId: pluginPromptRequests.turnRunId })
    .from(pluginPromptRequests)
    .where(eq(pluginPromptRequests.promptId, input.promptId));
  if (reserved?.runId) throw conflict();
  const [previous] = await ctx.db
    .select()
    .from(threads)
    .where(eq(threads.id, input.promptId));
  if (previous) {
    if (
      previous.parentThreadId !== parent.id ||
      previous.authorId !== ctx.actor.memberId ||
      previous.channelId !== root.channelId ||
      previous.agentPostKind !== "prompt" ||
      previous.deletedAt ||
      !previous.isPrivate ||
      previous.body !== input.prompt
    )
      throw conflict();
  } else {
    await postThread(ctx, {
      id: input.promptId,
      parentThreadId: parent.id,
      channelId: root.channelId,
      body: input.prompt,
      isPrivate: true,
      agentPostKind: "prompt",
      syncRevision: 1,
      createdAt: input.startedAt,
    });
  }
  await api.bind(ctx, input, "queued");
  await ctx.db.insert(queuedPrompts).values({
    runId: input.runId,
    threadId: root.id,
    promptId: input.promptId,
    settings: input.settings,
  });
  return ack.save({
    runId: input.runId,
    revision: 1,
    state: "queued",
    outcome: "queued",
  });
}
async function blocked(
  ctx: CommandContext,
  run: Run,
  queue: typeof queuedPrompts.$inferSelect,
) {
  const [active] = await ctx.db
    .select({ id: agentRuns.id })
    .from(agentRuns)
    .where(
      and(
        eq(agentRuns.threadId, run.threadId),
        ne(agentRuns.id, run.id),
        inArray(agentRuns.state, [
          "running",
          "waiting_input",
          "waiting_approval",
        ]),
        gt(agentRuns.lastSeenAt, sql`clock_timestamp() - interval '2 minutes'`),
      ),
    )
    .limit(1);
  if (active) return true;
  const [prior] = await ctx.db
    .select({ id: agentRuns.id })
    .from(queuedPrompts)
    .innerJoin(agentRuns, eq(agentRuns.id, queuedPrompts.runId))
    .where(
      and(
        eq(queuedPrompts.threadId, run.threadId),
        lt(queuedPrompts.position, queue.position),
        eq(agentRuns.state, "queued"),
        gt(agentRuns.lastSeenAt, sql`clock_timestamp() - interval '2 minutes'`),
      ),
    )
    .limit(1);
  return !!prior;
}
async function change(
  ctx: CommandContext,
  i: Action,
  action: ActionName,
  api: Commands,
) {
  const [queue] = await ctx.db
    .select()
    .from(queuedPrompts)
    .where(eq(queuedPrompts.runId, i.runId));
  if (!queue) throw missing();
  await lockQueue(ctx, queue.threadId);
  const r = await api.writer(ctx, i.runId, i.deviceKey);
  const [q] = await ctx.db
    .select()
    .from(queuedPrompts)
    .where(eq(queuedPrompts.runId, r.id))
    .for("update");
  if (!q) throw missing();
  const ack = await receipt(ctx, i, action);
  if (ack.previous) return ack.previous;
  const current = { runId: r.id, state: r.state, revision: q.revision };
  if (r.state !== "queued" || q.revision !== i.expectedRevision)
    return { ...current, outcome: "conflict" as const };
  if (action === "claim" && (await blocked(ctx, r, q)))
    return { ...current, outcome: "waiting" as const };
  const revision = q.revision + 1;
  const now = new Date().toISOString();
  const state =
    action === "claim"
      ? "running"
      : action === "cancel"
        ? "interrupted"
        : "queued";
  const prompt = await requireThread(ctx, q.promptId, "author");
  if (
    prompt.parentThreadId !== (r.parentThreadId ?? r.threadId) ||
    prompt.agentPostKind !== "prompt"
  )
    throw missing();
  if ("prompt" in i) {
    await recordChoice(ctx, r.threadId, r.id, i.settings, undefined, true);
    await ctx.db
      .update(threads)
      .set({
        body: i.prompt,
        editedAt: now,
        syncRevision: sql`${threads.syncRevision}+1`,
      })
      .where(eq(threads.id, q.promptId));
    await indexThreadBody(ctx.db, q.promptId, i.prompt);
  }
  if ("agentName" in i && i.agentName) {
    // The answer has no body until the run starts, so it takes the edited
    // prompt's Agent (04 1-6).
    const [answer] = await ctx.db
      .update(threads)
      .set({ authorAgent: i.agentName })
      .where(eq(threads.id, r.answerId))
      .returning();
    if (!answer) throw missing();
    await emitThread(ctx, answer, "thread.updated");
  }
  if (action === "cancel") {
    const [answer] = await ctx.db
      .update(threads)
      .set({
        body: "Canceled before start",
        editedAt: now,
        syncRevision: sql`${threads.syncRevision}+1`,
      })
      .where(eq(threads.id, r.answerId))
      .returning();
    if (!answer) throw missing();
    await emitThread(ctx, answer, "thread.updated");
  }
  await ctx.db
    .update(queuedPrompts)
    .set({ revision, ...("settings" in i ? { settings: i.settings } : {}) })
    .where(eq(queuedPrompts.runId, r.id));
  const [updated] = await ctx.db
    .update(agentRuns)
    .set({
      state,
      lastSeenAt: now,
      finishedAt: action === "cancel" ? now : null,
      ...(action === "claim" ? { startedAt: now } : {}),
      ...("settings" in i ? { harness: i.settings.harness } : {}),
      cursor: sql`${agentRuns.cursor}+1`,
    })
    .where(eq(agentRuns.id, r.id))
    .returning();
  if (!updated) throw missing();
  await emitThread(ctx, prompt, "thread.updated");
  await api.emit(ctx, updated);
  return ack.save({
    runId: r.id,
    revision,
    state,
    outcome:
      action === "claim"
        ? "claimed"
        : action === "edit"
          ? "edited"
          : "canceled",
  });
}
async function listQueued(ctx: CommandContext, threadId: string) {
  if (ctx.actor.agentId)
    throw new CommandError(
      "forbidden",
      "Only the thread owner may read queued prompts.",
      403,
    );
  const root = await requireThread(ctx, threadId);
  if (
    root.authorId !== ctx.actor.memberId ||
    root.agentPostKind !== "thread" ||
    root.deletedAt
  )
    throw missing();
  const answer = alias(threads, "queued_answer");
  // Both posts share a parent and author, so they have the same private ancestor checks.
  const rows = await ctx.db
    .select({
      runId: queuedPrompts.runId,
      threadId: queuedPrompts.threadId,
      answerId: agentRuns.answerId,
      promptId: queuedPrompts.promptId,
      parentThreadId: agentRuns.parentThreadId,
      prompt: threads.body,
      revision: queuedPrompts.revision,
      settings: queuedPrompts.settings,
    })
    .from(queuedPrompts)
    .innerJoin(agentRuns, eq(agentRuns.id, queuedPrompts.runId))
    .innerJoin(threads, eq(threads.id, queuedPrompts.promptId))
    .innerJoin(answer, eq(answer.id, agentRuns.answerId))
    .where(
      and(
        eq(queuedPrompts.threadId, root.id),
        eq(agentRuns.threadId, root.id),
        eq(agentRuns.workspaceId, ctx.actor.workspaceId),
        eq(agentRuns.ownerId, ctx.actor.memberId),
        eq(agentRuns.state, "queued"),
        eq(agentRuns.retired, false),
        readableRunHarnesses(),
        eq(threads.channelId, root.channelId),
        eq(threads.authorId, ctx.actor.memberId),
        eq(threads.agentPostKind, "prompt"),
        isNull(threads.deletedAt),
        visiblePost(ctx.actor.memberId),
        eq(
          threads.parentThreadId,
          sql`coalesce(${agentRuns.parentThreadId},${agentRuns.threadId})`,
        ),
        eq(answer.parentThreadId, threads.parentThreadId),
        eq(answer.channelId, root.channelId),
        eq(answer.authorId, ctx.actor.memberId),
        eq(answer.agentPostKind, "answer"),
        isNull(answer.deletedAt),
      ),
    )
    .orderBy(asc(queuedPrompts.position));
  return {
    items: rows.map(({ parentThreadId, settings, ...item }) => ({
      ...item,
      ...(parentThreadId && { parentThreadId }),
      settings: promptSettings.parse(settings),
    })),
  };
}

export function registerQueue(registry: Registry, api: Commands) {
  registry.register(c.listQueued, (i, ctx) => listQueued(ctx, i.threadId));
  registry.register(c.enqueue, (i, ctx) => enqueue(ctx, i, api));
  registry.register(c.editQueued, (i, ctx) => change(ctx, i, "edit", api));
  registry.register(c.cancelQueued, (i, ctx) => change(ctx, i, "cancel", api));
  registry.register(c.claimQueued, (i, ctx) => change(ctx, i, "claim", api));
}
