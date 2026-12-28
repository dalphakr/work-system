import type { Database } from "@work-system/db";
import {
  type ContextEdit,
  type ContextFact,
  channelContextRefreshes,
  channelContexts,
} from "@work-system/db/schema/context";
import { eq, sql } from "drizzle-orm";
import { context } from "../../context.js";
import type { CommandContext } from "../../registry.js";
import type { Channel } from "../conversations/access.js";
import { cachedChannel, storedChannel } from "./channel-cache.js";
import {
  activity,
  channelScope,
  loadPosts,
  type Post,
  watermark,
} from "./data.js";
import { candidates, project, selectEvidence } from "./grounded-memory.js";
import {
  checkSources,
  currentChannel,
  eligible,
  hash,
  liveSources,
  lock,
  maySummarize,
  validEdit,
  version,
} from "./memory-sources.js";

type Saved = typeof channelContexts.$inferSelect;
type ChannelPlan = {
  mark: Awaited<ReturnType<typeof watermark>>;
  sourceIds: string[];
  versions: string[];
  fresh: ContextFact[];
  carried: ContextFact[];
  manual: ContextEdit | null;
  original: ContextEdit | null;
  previous: string;
  stored: string;
  force: boolean;
};
const identity = (row: Saved | null) => hash(JSON.stringify(row));

async function current(ctx: CommandContext, id: string, plan: ChannelPlan) {
  const channel = await currentChannel(ctx, id);
  if (
    !channel ||
    !maySummarize(channel) ||
    identity(await storedChannel(ctx, id)) !== plan.stored
  )
    return false;
  return checkSources(
    ctx,
    await channelScope(ctx, channel),
    plan.sourceIds,
    plan.versions,
  );
}

export async function planChannel(
  ctx: CommandContext,
  channel: Channel,
  options: { force?: boolean; dailyCutoff?: Date } = {},
): Promise<{ plan: ChannelPlan } | { result: Saved | null }> {
  const scope = await channelScope(ctx, channel);
  const stored = await storedChannel(ctx, channel.id);
  const cached = await cachedChannel(ctx, scope);
  if (
    !maySummarize(channel) ||
    ctx.pluginPosts ||
    !(await lock(ctx, `channel-plan:${channel.id}`)) ||
    (await channelRefreshing(ctx, channel.id))
  )
    return { result: cached };
  const mark = await watermark(ctx);
  // A revision does not necessarily count as a new event. Invalid coverage
  // forces a rebuild, even below the normal 50-event threshold.
  const rebuild =
    !!stored && (!cached || (!cached.memory && cached.sourceIds.length > 0));
  const outstanding = await activity(
    ctx,
    scope,
    rebuild ? 0 : (cached?.coveredSequence ?? 0),
    mark.cursor,
  );
  if (
    !options.force &&
    !rebuild &&
    outstanding.length < 50 &&
    !outstanding.some(
      (e) => options.dailyCutoff && new Date(e.at) <= options.dailyCutoff,
    )
  )
    return { result: cached };
  const base = rebuild ? null : cached;
  const versions = new Map<string, string>();
  if (base?.memory) {
    const saved = base.memory.versions;
    base.sourceIds.forEach((id, i) => {
      const v = saved[i];
      if (v) versions.set(id, v);
    });
  }
  const fresh: Post[] = [];
  const inherited: ContextFact[] = [];
  const refreshed = new Set(
    outstanding
      .filter((e) => e.action === "updated context")
      .map((e) => e.channelId),
  );
  const touched = new Map<string, Set<string>>();
  for (const e of outstanding) {
    if (!e.threadId || e.action === "deleted" || e.action === "updated context")
      continue;
    const set = touched.get(e.channelId) ?? new Set<string>();
    set.add(e.threadId);
    touched.set(e.channelId, set);
  }
  for (const source of scope) {
    // Use an updated child's grounded excerpts once. An edited child stays
    // local to its channel. Recheck every inherited revision again at save.
    if (source.id !== channel.id && refreshed.has(source.id)) {
      const child = await cachedChannel(ctx, await channelScope(ctx, source));
      if (child?.memory && !child.editedBy) {
        const memory = child.memory;
        inherited.push(...memory.facts.filter((f) => !versions.has(f.id)));
        child.sourceIds.forEach((id, i) => {
          const v = memory.versions[i];
          if (v && !versions.has(id)) versions.set(id, v);
        });
      }
    }
    const ids = [...(touched.get(source.id) ?? [])].filter(
      (id) => !versions.has(id),
    );
    const all = rebuild || (options.force && !base);
    if (!ids.length && !all) continue;
    const posts = await loadPosts(ctx, source, {
      publicOnly: true,
      ...(all ? {} : { ids }),
    });
    for (const p of posts) {
      if (!eligible(p) || versions.has(p.id)) continue;
      versions.set(p.id, version(p));
      fresh.push(p);
    }
  }
  const original =
    stored?.manual ??
    (stored?.editedBy
      ? {
          text: stored.summary,
          by: stored.editedBy,
          at: stored.updatedAt.toISOString(),
          ids: stored.sourceIds,
          versions:
            stored.memory?.versions ??
            (cached
              ? stored.sourceIds.map((id) => versions.get(id) ?? "")
              : []),
        }
      : null);
  const manual = validEdit(original, versions);
  if (manual && manual.text.length > 3850) return { result: cached };
  const replaced = new Set(manual?.ids);
  const additions = [
    ...inherited.filter((f) => !replaced.has(f.id)),
    ...candidates(fresh.filter((p) => !replaced.has(p.id))),
  ];
  if (
    !additions.length &&
    !rebuild &&
    !outstanding.length &&
    cached?.state === "ready"
  )
    return { result: cached };
  return {
    plan: {
      mark,
      sourceIds: [...versions.keys()],
      versions: [...versions.values()],
      fresh: additions,
      carried: base?.memory?.facts ?? [],
      manual,
      original,
      previous: base?.summary ?? manual?.text ?? "",
      stored: identity(stored),
      force: options.force ?? false,
    },
  };
}

async function generate(
  ctx: CommandContext,
  id: string,
  plan: ChannelPlan,
  deadline: number,
  scheduled = false,
) {
  const chosen = plan.fresh.length
    ? await selectEvidence(ctx, {
        purpose: "channel_context",
        targetId: id,
        deadline,
        scheduled,
        previous: plan.previous,
        sources: plan.fresh,
        validate: (bound) => current(bound, id, plan),
      })
    : new Set<ContextFact>();
  if (!chosen) return null;
  return project(
    [...plan.carried, ...plan.fresh],
    4000,
    chosen,
    plan.manual?.text,
  );
}

export function summarizeChannel(
  db: Database,
  actor: CommandContext["actor"],
  channelId: string,
  plan: ChannelPlan,
  deadline: number,
) {
  return db.transaction((tx) =>
    generate(context(tx, actor), channelId, plan, deadline, true),
  );
}
// 04 8-2: the scheduled job marks the channel before it waits for the model,
// so every participant sees "Updating..." until saveChannel clears the mark.
export async function markChannelRefreshing(
  ctx: CommandContext,
  channelId: string,
) {
  const startedAt = new Date();
  await ctx.db
    .insert(channelContextRefreshes)
    .values({ channelId, startedAt })
    .onConflictDoUpdate({
      target: channelContextRefreshes.channelId,
      set: { startedAt },
    });
  await ctx.emit(
    "context.channelRefreshing",
    { channelId, startedAt: startedAt.toISOString() },
    { type: "channel", id: channelId },
  );
}
// A mark older than a minute belongs to a job that stopped before saving.
export async function channelRefreshing(
  ctx: CommandContext,
  channelId: string,
) {
  const [row] = await ctx.db
    .select({ channelId: channelContextRefreshes.channelId })
    .from(channelContextRefreshes)
    .where(
      sql`${channelContextRefreshes.channelId}=${channelId} and ${channelContextRefreshes.startedAt} > now() - interval '1 minute'`,
    );
  return !!row;
}
async function editLock(ctx: CommandContext, id: string) {
  await ctx.db.execute(
    sql`select pg_advisory_xact_lock(hashtextextended(${`context:channel:${id}`},0))`,
  );
}

export async function saveChannel(
  ctx: CommandContext,
  channel: Channel,
  plan: ChannelPlan,
  summary: Awaited<ReturnType<typeof generate>>,
) {
  const id = channel.id;
  await editLock(ctx, id);
  await ctx.db
    .delete(channelContextRefreshes)
    .where(eq(channelContextRefreshes.channelId, id));
  if (!(await current(ctx, id, plan)))
    return cachedChannel(ctx, await channelScope(ctx, channel));
  const date = new Date();
  if (!summary) {
    const stored = await storedChannel(ctx, id);
    await ctx.db
      .insert(channelContexts)
      .values({ channelId: id, summary: "", state: "failed" })
      .onConflictDoUpdate({
        target: channelContexts.channelId,
        set: { state: "failed" },
      });
    if (plan.force || stored?.state !== "failed")
      await ctx.emit(
        "context.channelUpdated",
        { channelId: id, state: "failed", updatedAt: date.toISOString() },
        { type: "channel", id },
      );
    return cachedChannel(ctx, await channelScope(ctx, channel));
  }
  const values = {
    summary: summary.text,
    memory: { facts: summary.facts, versions: plan.versions },
    manual: plan.original,
    coveredSequence: plan.mark.cursor,
    coveredUntil: new Date(plan.mark.asOf),
    updatedAt: date,
    sourceIds: plan.sourceIds,
    state: "ready" as const,
    editedBy: plan.manual?.by ?? null,
  };
  const [row] = await ctx.db
    .insert(channelContexts)
    .values({ channelId: id, ...values })
    .onConflictDoUpdate({ target: channelContexts.channelId, set: values })
    .returning();
  await ctx.emit(
    "context.channelUpdated",
    { channelId: id, updatedAt: date.toISOString() },
    { type: "channel", id },
  );
  return row ?? null;
}

export async function refreshChannel(
  ctx: CommandContext,
  channel: Channel,
  options: { force?: boolean; dailyCutoff?: Date; deadline?: number } = {},
) {
  const planned = await planChannel(ctx, channel, options);
  if ("result" in planned) return planned.result;
  const summary = await generate(
    ctx,
    channel.id,
    planned.plan,
    options.deadline ?? Date.now() + 20000,
  );
  return saveChannel(ctx, channel, planned.plan, summary);
}

export async function editSummary(
  ctx: CommandContext,
  channel: Channel,
  summary: string,
) {
  const id = channel.id;
  await editLock(ctx, id);
  const now = new Date();
  const scope = await channelScope(ctx, channel);
  const cached = await cachedChannel(ctx, scope);
  const ids = cached?.sourceIds ?? [];
  const currentVersions = new Map(
    (await liveSources(ctx, scope, ids)).map((r) => [r.id, r.version]),
  );
  const versions =
    cached?.memory?.versions ?? ids.map((id) => currentVersions.get(id) ?? "");
  const values = {
    summary,
    coveredSequence: cached?.coveredSequence ?? 0,
    coveredUntil: cached?.coveredUntil ?? null,
    updatedAt: now,
    editedBy: ctx.actor.memberId,
    sourceIds: ids,
    state: "ready" as const,
    manual: {
      text: summary,
      by: ctx.actor.memberId,
      at: now.toISOString(),
      ids,
      versions,
    },
    memory: { versions, facts: [] },
  };
  await ctx.db
    .insert(channelContexts)
    .values({ channelId: id, ...values })
    .onConflictDoUpdate({ target: channelContexts.channelId, set: values });
  await ctx.emit(
    "context.channelUpdated",
    { channelId: id, updatedAt: now.toISOString() },
    { type: "channel", id },
  );
}
