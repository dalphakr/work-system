import {
  type ContextFact,
  channelContexts,
  contextSegments,
} from "@work-system/db/schema/context";
import { and, desc, eq, sql } from "drizzle-orm";
import type { CommandContext } from "../../registry.js";
import type { Post } from "./data.js";
import { compactFact } from "./evidence-text.ts";
import { candidates, project, selectEvidence } from "./grounded-memory.js";
import { checkPosts, eligible, hash, lock, version } from "./memory-sources.js";

const width = 24;
const retained = 128;
const leafLimit = 1600;
const summaryLimit = 3000;
type Range = { posts: Post[]; facts: ContextFact[]; hit: boolean };

// Excerpts cite exactly one post. A narrower selection can reuse a leaf
// without importing any of the text or IDs of its excluded neighbours.
// Regroup contiguous runs of individually verified posts in selection order.
async function ranges(ctx: CommandContext, rootId: string, posts: Post[]) {
  const saved = await ctx.db
    .select()
    .from(contextSegments)
    .where(
      and(
        eq(contextSegments.rootId, rootId),
        sql`${contextSegments.createdAt} > now() - interval '30 days'`,
      ),
    )
    .orderBy(desc(contextSegments.createdAt))
    .limit(retained);
  const versions = posts.map(version);
  const positions = new Map(posts.map((p, i) => [p.id, i]));
  const hits = new Map<number, ContextFact[]>();
  for (const row of saved) {
    const byId = new Map<string, ContextFact[]>();
    for (const f of row.memory.facts) {
      const group = byId.get(f.id) ?? [];
      group.push(f);
      byId.set(f.id, group);
    }
    for (const [i, id] of row.ids.entries()) {
      const position = positions.get(id);
      if (
        position === undefined ||
        versions[position] !== row.memory.versions[i]
      )
        continue;
      const facts = byId.get(id) ?? [];
      if (!hits.has(position) || (!hits.get(position)?.length && facts.length))
        hits.set(position, facts);
    }
  }
  const result: Range[] = [];
  for (let start = 0; start < posts.length; ) {
    const hit = hits.has(start);
    let end = start + 1;
    while (end < posts.length && end - start < width && hits.has(end) === hit)
      end++;
    const rows = posts.slice(start, end);
    const facts = rows.flatMap((_, i) => hits.get(start + i) ?? []);
    // If the original selection only cited a neighbour, rank the narrow
    // selection locally. Never substitute an out-of-scope quote.
    if (hit && !facts.length)
      facts.push(...project(candidates(rows), leafLimit).facts);
    result.push({ posts: rows, facts, hit });
    start = end;
  }
  return result;
}

async function saveRanges(ctx: CommandContext, rootId: string, fresh: Range[]) {
  if (!fresh.length) return;
  const values = fresh.slice(-retained).map((r) => {
    const ids = r.posts.map((p) => p.id);
    return {
      key: hash(JSON.stringify([rootId, ids])),
      rootId,
      ids,
      memory: { versions: r.posts.map(version), facts: r.facts },
    };
  });
  await ctx.db
    .insert(contextSegments)
    .values(values)
    .onConflictDoUpdate({
      target: contextSegments.key,
      set: {
        memory: sql`excluded.memory`,
        createdAt: sql`clock_timestamp()`,
      },
    });
  await ctx.db.execute(sql`delete from ${contextSegments} where root_id=${rootId} and
    (created_at <= now() - interval '30 days' or key in (
      select key from ${contextSegments} where root_id=${rootId}
      order by created_at desc, key offset ${retained}
    ))`);
}

// A channel refresh in the same assembly may already have ranked every
// missing post. Use only the ranking of independently matched quotations.
// Rebuild from the selected posts, never from the broader summary text.
async function channelRanking(
  ctx: CommandContext,
  channelId: string,
  parts: Range[],
) {
  const [row] = await ctx.db
    .select({
      ids: channelContexts.sourceIds,
      memory: channelContexts.memory,
    })
    .from(channelContexts)
    .where(
      and(
        eq(channelContexts.channelId, channelId),
        eq(channelContexts.state, "ready"),
        sql`${channelContexts.editedBy} is null and ${channelContexts.updatedAt} > now() - interval '30 days'`,
      ),
    );
  if (!row?.memory) return;
  const saved = row.memory;
  const versions = new Map(row.ids.map((id, i) => [id, saved.versions[i]]));
  for (const part of parts)
    for (const p of part.posts) if (versions.get(p.id) !== version(p)) return;
  const key = (f: ContextFact) => JSON.stringify([f.id, f.at, f.kind, f.quote]);
  const selected = new Set(saved.facts.map(key));
  return new Set(
    parts.flatMap((r) => r.facts.filter((f) => selected.has(key(f)))),
  );
}

// Match project()'s compact branch at both stages. A leaf may already
// have lost quotations in a broader selection. A raw gap starts a new
// group, just as it does when segmentSummaries coalesces adjacent hits.
function fullyQuoted(parts: Range[], missing: Range[]) {
  const planned = new Set(missing);
  let used = 0;
  for (const part of parts) {
    if (!part.hit && !planned.has(part)) {
      used = 0;
      continue;
    }
    const { posts, facts } = part;
    if (
      facts.length !== posts.length ||
      !facts.every(
        (f, i) =>
          f.kind === "Discussion" &&
          f.id === posts[i]?.id &&
          f.quote === posts[i]?.body,
      )
    )
      return false;
    const length = facts.map(compactFact).join("\n").length;
    if (length > leafLimit) return false;
    used += length + (used ? 1 : 0);
    if (used > summaryLimit) return false;
  }
  return true;
}

// Whole following summaries roll up these same leaves. A small uncovered
// edge stays raw on partial selections, especially when merely appending.
export async function rangeMemory(
  ctx: CommandContext,
  anchor: Post,
  selected: Post[],
  deadline: number,
  full = false,
) {
  const ids = new Set(selected.map((p) => p.id));
  if (
    !eligible(anchor) ||
    !selected.length ||
    selected.some(
      (p) =>
        !eligible(p) ||
        p.channelId !== anchor.channelId ||
        p.rootId !== anchor.rootId,
    ) ||
    ids.size !== selected.length
  )
    return [];
  const characters = selected.reduce((n, p) => n + p.body.length, 0);
  if (!full && selected.length < 8 && characters < 6000) return [];
  const parts = await ranges(ctx, anchor.rootId, selected);
  const canBuild = full || selected.length > 24 || characters > 8000;
  const missing = parts.filter(
    (r) =>
      !r.hit &&
      canBuild &&
      (full ||
        r.posts.length >= 8 ||
        r.posts.some((p) => p.body.length > 6000)),
  );
  const scope = ids.has(anchor.id) ? selected : [anchor, ...selected];
  ids.add(anchor.id);
  const valid = (bound: CommandContext) =>
    checkPosts(bound, anchor.channelId, scope);
  if (
    missing.length &&
    Date.now() < deadline &&
    (await lock(ctx, `ranges:${anchor.rootId}`))
  ) {
    for (const r of missing) r.facts = candidates(r.posts);
    let chosen = await channelRanking(ctx, anchor.channelId, missing);
    if (!chosen && missing.some((r) => r.facts.length)) {
      // An omitted parent proves this is a partial view. A complete tree
      // or a whole-summary update (including manual edits) still needs
      // its producer. Keep both source checks even without a model wait.
      if (
        !full &&
        selected.some((p) => p.parentId && !ids.has(p.parentId)) &&
        fullyQuoted(parts, missing)
      ) {
        if (
          Date.now() < deadline &&
          (await valid(ctx)) &&
          Date.now() < deadline
        )
          chosen = new Set();
      } else {
        chosen =
          (await selectEvidence(ctx, {
            targetId: anchor.id,
            purpose: "thread_context",
            deadline,
            sources: missing.flatMap((r) => r.facts),
            validate: valid,
          })) ?? undefined;
      }
    }
    if (chosen) {
      if (!(await valid(ctx))) return [];
      for (const r of missing) {
        r.facts = project(r.facts, leafLimit, chosen).facts;
        r.hit = r.facts.length > 0;
      }
      await saveRanges(
        ctx,
        anchor.rootId,
        missing.filter((r) => r.hit),
      );
      return parts.filter((r) => r.hit);
    }
  }
  const hits = parts.filter((r) => r.hit);
  return hits.length && (await valid(ctx)) ? hits : [];
}

export async function segmentSummaries(
  ctx: CommandContext,
  anchor: Post,
  selected: Post[],
  deadline: number,
) {
  const parts = await rangeMemory(ctx, anchor, selected, deadline);
  // Coalesce adjacent ranges into a single representation. Holes must
  // remain raw in the caller and must not change the order of the discussion.
  const groups: { ids: string[]; facts: ContextFact[] }[] = [];
  const index = new Map(selected.map((p, i) => [p.id, i]));
  for (const part of parts) {
    const group = groups.at(-1);
    const last = group?.ids.at(-1);
    const first = part.posts[0];
    const ids = part.posts.map((p) => p.id);
    if (
      group &&
      last &&
      first &&
      (index.get(last) ?? -2) + 1 === index.get(first.id)
    ) {
      group.ids.push(...ids);
      group.facts.push(...part.facts);
    } else groups.push({ ids, facts: [...part.facts] });
  }
  return groups
    .map(({ ids, facts }) => ({ ids, ...project(facts, summaryLimit) }))
    .filter((r) => r.text);
}
