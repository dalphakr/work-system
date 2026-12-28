import { createHash } from "node:crypto";
import {
  contextAccess as access,
  contextBindings as bindings,
  contextVersionBlocks as blocks,
  type SourceVersion,
  type StoredVersions,
} from "@work-system/db/schema/agent-context-access";
import { agentMentionReplies } from "@work-system/db/schema/agent-mention-replies";
import { agentRuns } from "@work-system/db/schema/agent-runs";
import { and, eq, inArray, sql } from "drizzle-orm";
import { type CommandContext, CommandError } from "../../registry.ts";
import { findThread, visibleChannel } from "../conversations/access.ts";
import {
  type ContextDependency,
  dependencyKey,
  selectedVersion,
  VersionBatch,
} from "./context-revisions.ts";
import {
  currentVersion,
  deliveries,
  matches,
  type SourcePolicy,
} from "./context-sources.ts";

export type { ContextDependency } from "./context-revisions.ts";

type Anchor = { channelId: string; threadId?: string };
type Policy = "public" | "items" | SourcePolicy;
type Sources = Map<string, string>;
export const maxSources = 16384;

export function changed(): never {
  throw new CommandError(
    "context_changed",
    "Conversation access or contents changed. Please retry.",
    409,
  );
}

function eligible(
  row: Awaited<ReturnType<typeof deliveries>>[number],
  policy?: Policy,
) {
  if (row.deleted || (policy === "public" && row.privateTree)) return false;
  if (policy === "items" && !row.run) return false;
  if (
    row.run &&
    (row.owner !== row.author ||
      (row.state !== "completed" &&
        !(
          policy === "items" &&
          (row.state === "running" ||
            row.state === "waiting_input" ||
            row.state === "waiting_approval")
        )))
  )
    return false;
  if (!row.binding) return !row.legacyShare;
  return (
    (policy !== "public" || !row.toolVersions) &&
    !!row.receipt &&
    !!row.versions &&
    row.destination === row.channel &&
    row.member === row.author &&
    (row.run ? !row.boundAgent : !!row.cloud && row.boundAgent === row.cloud)
  );
}

// Never authorize a source by a receipt. Read all current versions once per
// batch, even for overlapping chains or many answers from the same session.
export async function unavailableAnswerIds(
  ctx: CommandContext,
  answerIds: readonly string[],
  policy?: Policy,
): Promise<Set<string>> {
  const denied = new Set(answerIds);
  if (!answerIds.length) return denied;
  const channels = new Map<string, boolean>();
  for await (const { rows, groups } of deliveryBatches(ctx, answerIds)) {
    const pending = [];
    const distinct = new Set<SourceVersion[]>();
    for (const row of rows) {
      denied.delete(row.id);
      if (
        !(
          row.run ||
          row.binding ||
          row.kind === "answer" ||
          row.cloud ||
          row.agent
        )
      )
        continue;
      if (!eligible(row, policy)) {
        denied.add(row.id);
        continue;
      }
      if (row.resourceCheck && !channels.has(row.channel))
        channels.set(
          row.channel,
          !!(await visibleChannel(ctx.db, ctx.actor, row.channel)),
        );
      if (row.resourceCheck && !channels.get(row.channel)) denied.add(row.id);
      else if (row.versions) {
        const parts = [...groups(row.versions), ...groups(row.toolVersions)];
        if (!parts.length) {
          denied.add(row.id);
          continue;
        }
        pending.push({ id: row.id, parts });
        for (const part of parts) distinct.add(part);
      }
    }
    if (pending.length) {
      const sources = new VersionBatch();
      const invalid = new Set<SourceVersion[]>();
      for (const part of distinct) {
        if (
          policy === "public" &&
          part.some(([, v]) => !v.startsWith("public:"))
        )
          invalid.add(part);
        else for (const [id, v] of part) sources.add(id, v);
      }
      const live = await sources.read(
        ctx,
        typeof policy === "function" ? policy : undefined,
      );
      for (const part of distinct)
        if (part.some(([id, v]) => !matches(live.get(id), v)))
          invalid.add(part);
      for (const row of pending)
        if (row.parts.some((part) => invalid.has(part))) denied.add(row.id);
    }
  }
  return denied;
}

export function addSource(sources: Sources, id: string, version: string) {
  // A full, validated answer subsumes an item of the same attempt. Never
  // replace a stronger requirement with just the frozen item revision.
  const old = sources.get(id);
  if (old && old !== version) {
    if (version.startsWith("item:") || version === `public:${old}`) return;
    if (old === `public:${version}`) {
      sources.set(id, version);
      return;
    }
    if (!old.startsWith("item:")) changed();
  }
  sources.set(id, version);
  if (sources.size > maxSources) changed();
}

export async function rememberContextAccess(
  ctx: CommandContext,
  anchor: Anchor,
  ids: readonly string[],
  previous?: string,
  frozenItemAnswerIds: readonly string[] = [],
  journalIds: readonly string[] = [],
  dependencies: readonly ContextDependency[] = [],
): Promise<string | undefined> {
  if (
    !(
      ids.length ||
      frozenItemAnswerIds.length ||
      journalIds.length ||
      dependencies.length
    )
  )
    return;
  if (anchor.threadId) {
    const post = await findThread(ctx, anchor.threadId);
    if (!post || post.deletedAt || post.channelId !== anchor.channelId)
      changed();
  } else if (!(await visibleChannel(ctx.db, ctx.actor, anchor.channelId)))
    changed();
  const sources = await sourceVersions(
    ctx,
    ids,
    frozenItemAnswerIds,
    journalIds,
    anchor.channelId,
    dependencies,
  );
  return saveAccess(ctx, anchor, sources, previous);
}

export async function sourceVersions(
  ctx: CommandContext,
  ids: readonly string[],
  frozenItemAnswerIds: readonly string[] = [],
  journalIds: readonly string[] = [],
  channelId?: string,
  dependencies: readonly ContextDependency[] = [],
) {
  const protectedIds = new Set([...ids, ...frozenItemAnswerIds]);
  const full = new Set([...ids, ...journalIds]);
  const direct = [...new Set([...full, ...frozenItemAnswerIds])];
  if ((!direct.length && !dependencies.length) || direct.length > maxSources)
    changed();
  const publicSources = new Set<string>();
  const sources: Sources = new Map();
  const itemClaims: Sources = new Map();
  // The same answer may be carried by both a legacy exact-version receipt
  // and a new attempt receipt. Verify both before merging their scopes.
  const answers: Sources = new Map();
  // Prior answers are themselves versioned sources. Flatten their private
  // dependencies too, so a second paraphrase cannot sever the original path.
  let found = 0;
  for await (const { rows, groups } of deliveryBatches(ctx, direct)) {
    found += rows.length;
    const inherited = new Set<SourceVersion[]>();
    for (const row of rows) {
      if (
        !protectedIds.has(row.id) &&
        row.channel === channelId &&
        row.workspaceChannel &&
        !row.privateTree
      )
        publicSources.add(row.id);
      if (
        row.binding ||
        row.kind === "answer" ||
        row.run ||
        row.cloud ||
        row.agent
      ) {
        const item = !full.has(row.id);
        if (
          !eligible(row, item ? "items" : undefined) ||
          (item && row.owner !== ctx.actor.memberId)
        )
          changed();
        if (row.binding && !groups(row.versions).length) changed();
        for (const part of [
          ...groups(row.versions),
          ...groups(row.toolVersions),
        ])
          inherited.add(part);
      }
    }
    for (const part of inherited)
      for (const [id, v] of part) {
        if (v.startsWith("answer:") || v.startsWith("public:answer:")) {
          addSource(answers, id, v);
          continue;
        }
        if (v.startsWith("item:")) {
          if (itemClaims.has(id) && itemClaims.get(id) !== v) changed();
          itemClaims.set(id, v);
        }
        addSource(sources, id, v);
      }
  }
  if (found !== direct.length) changed();
  const all = new VersionBatch(direct);
  for (const [id, v] of sources) all.add(id, v);
  for (const [id, v] of answers) all.add(id, v);
  for (const dep of dependencies) all.include(dep.kind, dep.id);
  if (all.size > maxSources) changed();
  const live = await all.read(ctx);
  for (const dep of dependencies) {
    const key = dependencyKey(dep);
    const version = live.get(key)?.version;
    if (
      !version?.startsWith("ctx:") ||
      (dep.kind !== "channel" && selectedVersion(dep) !== version)
    )
      changed();
    addSource(sources, key, version);
  }
  for (const [id, v] of sources) {
    const current = live.get(id);
    if (!matches(current, v)) changed();
    if (current?.answer) sources.set(id, currentVersion(current, v));
  }
  for (const [id, v] of answers) {
    if (!matches(live.get(id), v)) changed();
    addSource(sources, id, v);
  }
  for (const [id, v] of itemClaims) if (!matches(live.get(id), v)) changed();
  for (const id of direct) {
    const current = live.get(id);
    const v = full.has(id)
      ? (current?.answer ?? current?.version)
      : current?.item;
    if (!v) changed();
    addSource(sources, id, publicSources.has(id) ? `public:${v}` : v);
  }
  return sources;
}

export async function saveAccess(
  ctx: CommandContext,
  anchor: Anchor,
  sources: Sources,
  previous?: string,
) {
  const { workspaceId, memberId, role, agentId } = ctx.actor;
  const evidence = {
    workspaceId,
    memberId,
    role,
    agentId: agentId ?? null,
    channelId: anchor.channelId,
    threadId: anchor.threadId ?? null,
    versions: [...sources].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
  };
  const fingerprint = createHash("sha256")
    .update(JSON.stringify(evidence))
    .digest("hex");
  // Equal reads share a private snapshot. Only fresh assemblies renew the
  // window for new bindings. Once bound, replays always check live sources.
  const expiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000);
  const [old] = await ctx.db
    .select({
      id: access.id,
      fingerprint: access.fingerprint,
      expiresAt: access.expiresAt,
    })
    .from(access)
    .where(
      previous ? eq(access.id, previous) : eq(access.fingerprint, fingerprint),
    );
  if (
    old?.fingerprint === fingerprint &&
    old.expiresAt.getTime() > Date.now() + 3600000
  )
    return old.id;
  const stored = await storeVersions(ctx, evidence.versions);
  const [row] = await ctx.db
    .insert(access)
    .values({ ...evidence, versions: stored, fingerprint, expiresAt })
    .onConflictDoUpdate({ target: access.fingerprint, set: { expiresAt } })
    .returning({ id: access.id });
  if (!row) changed();
  await reapExpired(ctx);
  return row.id;
}

async function reapExpired(ctx: CommandContext) {
  // Do bounded, opportunistic cleanup. A late Cloud reply to an expired
  // read must fail closed, so keep a tombstone until the request goes away.
  await ctx.db.execute(sql`delete from ${bindings} where id in (
    select b.id from ${bindings} b
    left join ${agentMentionReplies} m on m.request_id=b.request_id
    left join ${agentRuns} r on r.id=b.run_id
    where (b.answer_id is null and (m.request_id is null or m.cancelled_at is not null))
      or ((r.retired or r.state in ('failed','interrupted')) and r.last_seen_at < now()-interval '24 hours')
    limit 64 for update of b skip locked)`);
  await ctx.db.execute(sql`update ${access} set versions='[]'::jsonb, fingerprint='expired:' || id::text
    where id in (select a.id from ${access} a where a.expires_at < now()
      and a.versions <> '[]'::jsonb
      and exists (select from ${bindings} b where b.access_id=a.id and b.answer_id is null)
      and not exists (select from ${bindings} b where b.access_id=a.id and b.answer_id is not null)
      order by a.expires_at limit 64 for update skip locked)`);
  await ctx.db.execute(sql`delete from ${access} where id in (
    select a.id from ${access} a where a.expires_at < now()
    and not exists (select from ${bindings} b where b.access_id = a.id)
    order by a.expires_at limit 64 for update skip locked)`);
  // Pin a small group of old blocks first. Check references in a fresh
  // statement after locking, so a concurrent receipt cannot lose a block.
  const candidates = await ctx.db
    .select({ key: blocks.key })
    .from(blocks)
    .where(
      and(
        eq(blocks.workspaceId, ctx.actor.workspaceId),
        sql`${blocks.checkedAt}<now()-interval '24 hours'`,
      ),
    )
    .orderBy(blocks.checkedAt)
    .limit(64)
    .for("update", { skipLocked: true });
  if (!candidates.length) return;
  const keys = candidates.map((r) => r.key);
  await ctx.db.delete(blocks).where(
    and(
      inArray(blocks.key, keys),
      sql`not exists (select from ${access} a where jsonb_typeof(a.versions)='object'
      and a.versions @> jsonb_build_object('blocks',jsonb_build_array(${blocks.key})))`,
      sql`not exists (select from ${bindings} b where jsonb_typeof(b.tool_versions)='object'
      and b.tool_versions @> jsonb_build_object('blocks',jsonb_build_array(${blocks.key})))`,
    ),
  );
  await ctx.db
    .update(blocks)
    .set({ checkedAt: sql`now()` })
    .where(inArray(blocks.key, keys));
}

// Bucket by ID separately from the legacy version hash. Keep unrelated
// groups stable when one post enters or leaves a long history. Each group
// has at most 128 nonrecursive [id, revision] pairs. Small sets stay inline.
const blockSize = 128;
export async function storeVersions(
  ctx: CommandContext,
  versions: SourceVersion[],
): Promise<StoredVersions> {
  if (versions.length > maxSources) changed();
  if (versions.length <= blockSize) return versions;
  const { workspaceId, memberId, role, agentId } = ctx.actor;
  const buckets = Array.from({ length: 32 }, (): SourceVersion[] => []);
  for (const pair of versions) {
    const hash = createHash("sha256").update(pair[0]).digest();
    const bucket = buckets[hash.readUInt8(0) % buckets.length];
    if (!bucket) changed();
    bucket.push(pair);
  }
  const pending = new Map<string, SourceVersion[]>();
  for (const bucket of buckets) {
    bucket.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    for (let begin = 0; begin < bucket.length; begin += blockSize) {
      const part = bucket.slice(begin, begin + blockSize);
      const key = createHash("sha256")
        .update(
          JSON.stringify([workspaceId, memberId, role, agentId ?? null, part]),
        )
        .digest("base64url");
      pending.set(key, part);
    }
  }
  // Pin already shared groups until their new parent is durable. Sorting
  // misses also keeps two concurrent inserts in the same lock order.
  const keys = [...pending.keys()].sort();
  const present = await ctx.db
    .select({ key: blocks.key })
    .from(blocks)
    .where(and(eq(blocks.workspaceId, workspaceId), inArray(blocks.key, keys)))
    .orderBy(blocks.key)
    .for("key share");
  for (const row of present) pending.delete(row.key);
  if (pending.size)
    await ctx.db
      .insert(blocks)
      .values(
        [...pending]
          .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
          .map(([key, versions]) => ({ key, workspaceId, versions })),
      )
      .onConflictDoNothing();
  return { blocks: keys, count: versions.length };
}

// Read each immutable group once for this request. The returned arrays
// retain identity so checking many overlapping manifests visits each group
// just once, regardless of the number of answers pointing to it.
export async function loadGroups(
  ctx: CommandContext,
  lists: (StoredVersions | null | undefined)[],
) {
  const keys = new Set<string>();
  for (const list of lists) {
    if (!list || Array.isArray(list)) continue;
    if (
      list.count > maxSources ||
      !list.blocks.length ||
      list.blocks.length > 32 + maxSources / blockSize
    )
      changed();
    for (const key of list.blocks) keys.add(key);
  }
  const parts = new Map<string, SourceVersion[]>();
  if (keys.size) {
    const rows = await ctx.db
      .select({ key: blocks.key, versions: blocks.versions })
      .from(blocks)
      .where(
        and(
          eq(blocks.workspaceId, ctx.actor.workspaceId),
          sql`${blocks.key}=any(array(select jsonb_array_elements_text(${JSON.stringify([...keys])}::jsonb)))`,
        ),
      );
    for (const row of rows) {
      if (!row.versions.length || row.versions.length > blockSize) changed();
      parts.set(row.key, row.versions);
    }
  }
  return (list: StoredVersions | null | undefined): SourceVersion[][] => {
    if (!list) return [];
    if (Array.isArray(list)) return list.length ? [list] : [];
    let count = 0;
    const groups = list.blocks.map((key) => {
      const part = parts.get(key);
      if (!part) changed();
      count += part.length;
      return part;
    });
    if (count !== list.count) changed();
    return groups;
  };
}

// Bound unrelated histories too. A highly overlapping batch uses one lookup
// of its distinct groups. Disjoint principals cannot multiply a single fetch
// by the maximum number of references per delivery.
async function* deliveryBatches(ctx: CommandContext, ids: readonly string[]) {
  const limit = 1024;
  for (let start = 0; start < ids.length; start += limit) {
    const page = await deliveries(ctx, ids.slice(start, start + limit));
    let begin = 0;
    const keys = new Set<string>();
    for (let index = 0; index < page.length; index++) {
      const row = page[index];
      if (!row) changed();
      const more = [row.versions, row.toolVersions].flatMap((list) =>
        !list || Array.isArray(list) ? [] : list.blocks,
      );
      if (keys.size + more.length > limit && index > begin) {
        yield await groupWindow(ctx, page.slice(begin, index));
        begin = index;
        keys.clear();
      }
      for (const key of more) keys.add(key);
    }
    if (begin < page.length) yield await groupWindow(ctx, page.slice(begin));
  }
}

async function groupWindow(
  ctx: CommandContext,
  rows: Awaited<ReturnType<typeof deliveries>>,
) {
  const groups = await loadGroups(
    ctx,
    rows.flatMap((r) => [r.versions, r.toolVersions]),
  );
  return { rows, groups };
}
