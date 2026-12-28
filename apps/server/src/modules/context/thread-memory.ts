import {
  type ContextEdit,
  threadContexts,
} from "@work-system/db/schema/context";
import { eq, inArray } from "drizzle-orm";
import type { CommandContext } from "../../registry.js";
import type { Post } from "./data.js";
import { candidates, project, selectEvidence } from "./grounded-memory.js";
import {
  checkPosts,
  eligible,
  fingerprint,
  hash,
  lock,
  validEdit,
  version,
} from "./memory-sources.js";
import { rangeMemory } from "./segments.js";

export type Cache = typeof threadContexts.$inferSelect;

// The previous format is only needed to recognize a pre-upgrade explicit
// edit. Machine summaries without per-source evidence must be rebuilt.
function legacyHash(posts: Post[]) {
  return hash(
    JSON.stringify(
      posts.map((p) => ({
        id: p.id,
        parent: p.parentId,
        author: p.author ?? p.authorId,
        agent: p.agent,
        time: p.publishedAt ?? p.createdAt,
        type: p.type,
        issue: p.issueTitle
          ? {
              number: p.issueNumber,
              title: p.issueTitle,
              status: p.issueStatus,
            }
          : undefined,
        pr: p.prTitle
          ? { number: p.prNumber, title: p.prTitle, state: p.prState }
          : undefined,
        body: p.body,
      })),
    ),
  );
}

export function covered(cache: Cache | undefined, replies: Post[]) {
  if (!cache?.followingSummary || !cache.coveredIds.length) return false;
  const rows = new Map(replies.filter(eligible).map((p) => [p.id, p]));
  const used = cache.coveredIds.flatMap((id) => rows.get(id) ?? []);
  if (used.length !== cache.coveredIds.length) return false;
  return (
    cache.followingHash === fingerprint(used) ||
    (!!cache.followingEditedBy &&
      !cache.followingMemory &&
      cache.followingHash === legacyHash(used))
  );
}
export function bodySummary(cache: Cache | undefined, p: Post) {
  if (!eligible(p) || !cache?.bodySummary || cache.threadId !== p.id)
    return null;
  return cache.bodyHash === fingerprint([p]) ||
    (!!cache.bodyEditedBy &&
      !cache.bodyMemory &&
      cache.bodyHash === legacyHash([p]))
    ? cache.bodySummary
    : null;
}

export function manualEdit(
  text: string,
  by: string,
  at: Date,
  posts: Post[],
): ContextEdit {
  return {
    text,
    by,
    at: at.toISOString(),
    ids: posts.map((p) => p.id),
    versions: posts.map(version),
  };
}

async function bodyUpdate(
  ctx: CommandContext,
  post: Post,
  deadline: number,
  row?: Cache,
) {
  const sources = candidates([post]);
  if (!sources.length) return;
  const chosen = await selectEvidence(ctx, {
    purpose: "thread_context",
    targetId: post.id,
    deadline,
    sources,
    validate: (bound) => checkPosts(bound, post.channelId, [post]),
  });
  if (!chosen) return;
  const { text, facts } = project(sources, 2000, chosen);
  if (!text) return;
  return {
    bodyHash: fingerprint([post]),
    bodySummary: text,
    bodyUpdatedAt: new Date(),
    bodyEditedBy: null,
    bodyMemory: { versions: [version(post)], facts },
    // Preserve an older explicit edit even when its source was superseded.
    bodyManual:
      row?.bodyManual ??
      (row?.bodyEditedBy && row.bodySummary
        ? {
            text: row.bodySummary,
            by: row.bodyEditedBy,
            at: (row.bodyUpdatedAt ?? row.updatedAt).toISOString(),
            ids: [post.id],
            versions: [],
          }
        : null),
  };
}

async function discussionUpdate(
  ctx: CommandContext,
  anchor: Post,
  replies: Post[],
  row: Cache | undefined,
  valid: boolean,
  deadline: number,
) {
  const versions = new Map(replies.map((p) => [p.id, version(p)]));
  const priorIds = new Set(row?.coveredIds);
  const prior = replies.filter((p) => priorIds.has(p.id));
  const original =
    row?.followingManual ??
    (row?.followingEditedBy && row.followingSummary
      ? manualEdit(
          row.followingSummary,
          row.followingEditedBy,
          row.followingUpdatedAt ?? row.updatedAt,
          valid ? prior : [],
        )
      : null);
  const edit = original?.ids.length ? validEdit(original, versions) : null;
  if (edit && edit.text.length > 2850) return;
  const carried =
    valid && row?.followingMemory ? row.followingMemory.facts : [];
  const skip = valid ? priorIds : new Set(edit?.ids);
  const next = replies.filter((p) => !skip.has(p.id));
  const leaves = await rangeMemory(ctx, anchor, next, deadline, true);
  if (leaves.reduce((n, r) => n + r.posts.length, 0) !== next.length) return;
  const { facts, text } = project(
    [...carried, ...leaves.flatMap((r) => r.facts)],
    3000,
    new Set(),
    edit?.text,
  );
  if (!text || (next.length && !facts.length)) return;
  return {
    followingHash: fingerprint(replies),
    followingSummary: text,
    followingEditedBy: edit?.by ?? null,
    followingUpdatedAt: new Date(),
    coveredIds: replies.map((p) => p.id),
    followingMemory: { versions: [...versions.values()], facts },
    followingManual: original,
  };
}

export async function threadSummaries(
  ctx: CommandContext,
  posts: Post[],
  targets: Post[],
  deadline: number,
  plan: {
    bodyIds?: ReadonlySet<string>;
    followingIds?: ReadonlySet<string>;
  } = {},
) {
  const unique = new Map(targets.filter(eligible).map((p) => [p.id, p]));
  const map = new Map(
    (unique.size
      ? await ctx.db
          .select()
          .from(threadContexts)
          .where(inArray(threadContexts.threadId, [...unique.keys()]))
      : []
    ).map((row) => [row.threadId, row]),
  );
  const planned = new Set<string>();
  for (const p of unique.values()) {
    if (Date.now() >= deadline) break;
    const cached = map.get(p.id);
    const needsBody =
      (!plan.bodyIds || plan.bodyIds.has(p.id)) &&
      p.body.length > 12000 &&
      !bodySummary(cached, p);
    const consider =
      (!plan.followingIds || plan.followingIds.has(p.id)) &&
      !p.path.some((id) => planned.has(id));
    const replies = consider
      ? posts.filter(
          (r) =>
            eligible(r) && r.channelId === p.channelId && r.path.includes(p.id),
        )
      : [];
    const valid = covered(cached, replies);
    const needsFollowing = valid
      ? replies.length - (cached?.coveredIds.length ?? 0) > 20
      : replies.length > 30 ||
        replies.reduce((n, r) => n + r.body.length, 0) > 24000;
    if (!needsBody && !needsFollowing) continue;
    if (needsFollowing) planned.add(p.id);
    // Serialize generation separately from edits. A writer can commit during
    // provider latency. Compare the actual row again under the edit lock.
    if (!(await lock(ctx, `generate:${p.id}`))) continue;
    const body = needsBody
      ? await bodyUpdate(ctx, p, deadline, cached)
      : undefined;
    const following = needsFollowing
      ? await discussionUpdate(ctx, p, replies, cached, valid, deadline)
      : undefined;
    if (!body && !following) continue;
    if (!(await lock(ctx, `thread:${p.id}`))) {
      map.delete(p.id);
      continue;
    }
    const [latest] = await ctx.db
      .select()
      .from(threadContexts)
      .where(eq(threadContexts.threadId, p.id));
    if (JSON.stringify(latest) !== JSON.stringify(cached)) {
      if (latest) map.set(p.id, latest);
      else map.delete(p.id);
      continue;
    }
    if (
      !(await checkPosts(ctx, p.channelId, following ? [p, ...replies] : [p]))
    ) {
      map.delete(p.id);
      continue;
    }
    const update = { ...body, ...following, updatedAt: new Date() };
    const [saved] = await ctx.db
      .insert(threadContexts)
      .values({ threadId: p.id, ...update })
      .onConflictDoUpdate({ target: threadContexts.threadId, set: update })
      .returning();
    if (saved) map.set(p.id, saved);
  }
  return map;
}
