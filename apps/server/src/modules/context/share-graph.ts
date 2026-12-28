import { type CommandContext, CommandError } from "../../registry.ts";
import {
  type Channel,
  findThread,
  requireChannel,
  type Thread,
} from "../conversations/access.ts";
import { cachedChannel } from "./channel-cache.ts";
import {
  channelScope,
  loadPosts,
  type Post,
  recentRoots,
  replayExclusions,
  sharedThreadPolicy,
} from "./data.ts";
import { dataChannelLocation } from "./location.ts";
import { currentChannel } from "./memory-sources.ts";
import { digest } from "./representation.ts";
import { type Part, planScope, priority } from "./scope.ts";
import { branchCost, shareCapacity } from "./share-route.ts";

// P-249: the connector's member access is an upper bound. Narrow every
// hop to the Cloud Agent and the mentioning member before following it.
export type Readable = {
  channelContext: boolean;
  post(p: Post): boolean;
  source(thread: Thread): Promise<boolean>;
};
export const publicOnly: Readable = {
  channelContext: true,
  post: (p) => p.public,
  source: async () => false,
};

// Guarded published answers may be readable by this specific Cloud actor,
// but remain ineligible for any stored public summary.
function admitted(readable: Readable, post: Post) {
  return readable.post(
    readable !== publicOnly && "protectedPublic" in post && post.protectedPublic
      ? { ...post, public: true }
      : post,
  );
}

export type Options = {
  requested: ReadonlySet<Part>;
  readable?: Readable;
  excludePrivateThreads?: boolean;
  coveredUntil?: string | null;
  excluded: ReadonlySet<string>;
  branches?: string[];
  replay?: string[];
};
export const allParts = new Set<Part>(["preceding", "body", "following"]);

// A concurrently edited sibling may have become a relevant correction.
// Re-run only the pure selection step, never the materializer or ranker.
// Include every selected source, even when a later step replaces a group
// with a summary or a safer projection, plus the exact path to each share.
function selection(
  posts: Post[],
  anchor: Post | undefined,
  recent: string[],
  requested: ReadonlySet<Part>,
  excluded: ReadonlySet<string>,
) {
  const { chain, slices, direct } = planScope(
    posts,
    anchor,
    recent,
    requested,
    excluded,
  );
  const ids = new Set(
    chain.filter((p) => !excluded.has(p.id)).map((p) => p.id),
  );
  const groups = slices.map((s) => {
    const rows = s.rows.map((p) => p.id);
    for (const id of rows) ids.add(id);
    return [s.part, s.role, s.anchor.id, rows];
  });
  return digest([
    groups,
    posts.filter((p) => ids.has(p.id)),
    [...direct].filter((id) => ids.has(id)),
  ]);
}

export async function frame(
  ctx: CommandContext,
  channel: Channel,
  target: Thread | undefined,
  options: Options,
  via?: string,
  into?: string,
) {
  const { readable, requested, excludePrivateThreads } = options;
  const policy =
    readable?.source ?? sharedThreadPolicy(ctx, excludePrivateThreads);
  const excluded = via
    ? await replayExclusions(
        ctx,
        channel.id,
        options.replay ?? [...options.excluded],
        options.branches,
      )
    : options.excluded;
  const recent =
    !requested.has("preceding") ||
    target?.parentThreadId ||
    via ||
    readable?.channelContext === false
      ? []
      : await recentRoots(ctx, channel.id, {
          except: target?.id,
          before: target ? (target.publishedAt ?? target.createdAt) : undefined,
          after: options.coveredUntil,
          publicOnly: readable === publicOnly,
          excludePrivateThreads,
        });
  const roots = target ? [target.rootId, ...recent] : recent;
  const loaded = roots.length
    ? await loadPosts(ctx, channel, {
        rootIds: roots,
        policy,
        excludePrivateThreads,
      })
    : [];
  const posts = readable ? loaded.filter((p) => admitted(readable, p)) : loaded;
  const current = posts.find((p) => p.id === target?.id);
  if (target && !current && readable !== publicOnly) {
    if (via) return;
    throw new CommandError("not_found", "Thread not found.", 404);
  }
  // A non-persistable anchor may still have public material above it.
  const anchor =
    current ??
    (target && readable === publicOnly
      ? loaded.find((p) => p.id === target.id)
      : undefined);
  const { chain, slices, direct } = planScope(
    posts,
    anchor,
    recent,
    requested,
    excluded,
  );
  // Compare against the pre-materialization plan. The groups in the
  // working copy may later be merged, sliced or superseded by an edit.
  const unchanged = (fresh: Post[]) => {
    const next = anchor && fresh.find((p) => p.id === anchor.id);
    if (anchor && !next) return false;
    return (
      selection(posts, anchor, recent, requested, excluded) ===
      selection(fresh, next, recent, requested, excluded)
    );
  };
  return {
    channel,
    posts,
    unchanged,
    visibleIds: new Set(posts.map((p) => p.id)),
    current,
    chain,
    slices,
    direct,
    via,
    into,
    excluded,
    readable,
    policy,
    excludePrivateThreads,
    hops: [] as string[],
  };
}
export type Frame = NonNullable<Awaited<ReturnType<typeof frame>>>;

export async function shareGraph(
  ctx: CommandContext,
  main: Frame,
  options: Options,
) {
  const frames = [main];
  if (
    !options.requested.has("preceding") ||
    main.readable === publicOnly ||
    main.readable?.channelContext === false
  )
    return frames;
  const seen = new Set(main.chain.map((p) => p.id));
  let remaining = shareCapacity - (main.current ? branchCost(main.current) : 0);
  // Only follow cards on the direct path. Following unrelated sibling cards
  // would extend the caller's scope to arbitrary channels.
  for (const current of frames) {
    if (remaining <= 0) break;
    for (const card of current.chain) {
      const id = card.sourceThreadId;
      if (
        card.deletedAt ||
        current.excluded.has(card.id) ||
        !id ||
        seen.has(id) ||
        options.excluded.has(id)
      )
        continue;
      seen.add(id);
      const source = await findThread(ctx, id, options.excludePrivateThreads);
      if (
        !source ||
        source.deletedAt ||
        branchCost(source) > remaining ||
        (options.readable && !(await options.readable.source(source)))
      )
        continue;
      const channel = await requireChannel(ctx, source.channelId);
      const next = await frame(
        ctx,
        channel,
        source,
        { ...options, requested: allParts },
        card.id,
        current.via ? current.current?.id : undefined,
      );
      if (!next?.current || next.excluded.has(id)) continue;
      remaining -= branchCost(source);
      next.hops = [
        ...current.hops,
        ...(current.hops.at(-1) === card.id ? [] : [card.id]),
        source.id,
      ];
      frames.push(next);
    }
  }
  // Overlapping paths, same-channel shares and cycles all use the most
  // direct representation. Resolve this before scheduling summary work.
  const owners = new Map<string, { frame: Frame; rank: number }>();
  for (const f of frames)
    for (const slice of f.slices)
      for (const p of slice.rows) {
        const rank = priority(slice.role, p, f.direct.has(p.id));
        if ((owners.get(p.id)?.rank ?? Infinity) > rank)
          owners.set(p.id, { frame: f, rank });
      }
  for (const f of frames) {
    for (const slice of f.slices)
      slice.rows = slice.rows.filter((p) => owners.get(p.id)?.frame === f);
    f.slices = f.slices.filter((s) => s.rows.length);
  }
  return frames;
}

export async function channelSnapshot(
  ctx: CommandContext,
  channel: Channel,
  excluded: ReadonlySet<string>,
) {
  const scope = await channelScope(ctx, channel);
  const saved = await cachedChannel(ctx, scope);
  const cached = saved?.sourceIds.some((id) => excluded.has(id)) ? null : saved;
  const location = await dataChannelLocation(ctx, channel);
  return { scope, cached, location };
}

export function stale(): never {
  throw new CommandError(
    "context_changed",
    "Conversation access or contents changed. Please retry.",
    409,
  );
}

// Model awaits run without locking membership or conversation rows. Fail
// closed if a source, its visibility or an intermediate share changed.
export async function validateFrames(ctx: CommandContext, frames: Frame[]) {
  for (const f of frames) {
    const channel = await currentChannel(ctx, f.channel.id);
    if (
      !channel ||
      channel.name !== f.channel.name ||
      channel.projectId !== f.channel.projectId ||
      channel.type !== f.channel.type ||
      channel.rdbId !== f.channel.rdbId
    )
      stale();
    if (f.via && f.current) {
      const source = await findThread(
        ctx,
        f.current.id,
        f.excludePrivateThreads,
      );
      if (
        !source ||
        source.deletedAt ||
        (f.readable && !(await f.readable.source(source)))
      )
        stale();
    }
    if (!f.posts.length) continue;
    const fresh = await loadPosts(ctx, channel, {
      ids: f.posts.map((p) => p.id),
      policy: f.policy,
      excludePrivateThreads: f.excludePrivateThreads,
    });
    if (fresh.length === f.posts.length && digest(fresh) === digest(f.posts))
      continue;
    const reader = f.readable;
    const visible = reader ? fresh.filter((p) => admitted(reader, p)) : fresh;
    if (!f.unchanged(visible)) stale();
  }
}
