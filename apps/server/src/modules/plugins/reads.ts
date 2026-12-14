import { channels, threads } from "@work-system/db/schema/conversations";
import { accountCommands } from "@work-system/protocol/account";
import { contextCommands } from "@work-system/protocol/context";
import {
  conversationCommands as c,
  conversationThread,
} from "@work-system/protocol/conversations";
import { fileCommentCommands } from "@work-system/protocol/file-comments";
import { pluginCommands } from "@work-system/protocol/plugins";
import {
  fileCommands,
  issueCommands,
  pullCommands,
  reviewDetails,
} from "@work-system/protocol/projects";
import {
  searchCommands as s,
  searchPageSize,
} from "@work-system/protocol/search";
import {
  and,
  asc,
  count,
  desc,
  eq,
  inArray,
  isNull,
  or,
  sql,
} from "drizzle-orm";
import type { CommandContext, Registry } from "../../registry.ts";
import {
  direct,
  findThread,
  type Thread,
  visibleChannel,
  visiblePost,
} from "../conversations/access.ts";
import { listReadableAttachmentPosts } from "../conversations/attachments.ts";
import { latestPostRow, latestPostView } from "../conversations/dm-latest.ts";
import { isUnreadAfterCursor } from "../conversations/read-cursor.ts";
import {
  type TimelinePosition,
  type TimelineSide,
  timelineWindow,
} from "../conversations/timeline-window.ts";
import { threadViews } from "../conversations/views.ts";
import type { FileScope } from "./bridge.ts";
import type { FileIndex } from "./file-index.ts";
import {
  type FileKind,
  type LinkedFile,
  listCustomFiles,
  registered,
  scopedFileCommand,
} from "./files.ts";
import { forbidden, missing } from "./releases.ts";
import { getWidgetResult } from "./widget-results.ts";

type Scope = { threadId?: string; channelId?: string; file: boolean };
// Only conversation reads inherit the outer frame. Widget result lookup and
// file/attachment resource reads still use the view that requested them.
export function conversationReadScope(
  view: Pick<FileScope, "t"> & { parentScopes?: FileScope[] },
): Scope {
  const { t } = view.parentScopes?.[0] ?? view;
  return { threadId: t.threadId, channelId: t.channelId, file: !!t.file };
}
function visible(ctx: CommandContext, scope: Scope) {
  const bound = scope.threadId
    ? and(
        eq(threads.channelId, scope.channelId ?? ""),
        or(
          eq(threads.id, scope.threadId),
          sql`${scope.threadId}=any(${threads.path})`,
        ),
      )
    : scope.file && scope.channelId
      ? eq(threads.channelId, scope.channelId)
      : undefined;
  const shared = sql`not ${threads.isPrivate} and not exists(select 1 from ${threads} a where a.id=any(${threads.path}) and a.is_private) and exists(select 1 from ${channels} ch where ch.id=${threads.channelId} and ch.type not in ('dm','group_dm','self'))`;
  return and(visiblePost(ctx.actor.memberId), or(shared, bound));
}
async function channel(ctx: CommandContext, scope: Scope, id: string) {
  const row = await visibleChannel(ctx.db, ctx.actor, id);
  if (!row || (direct(row) && scope.channelId !== id)) throw missing();
  return row;
}
export async function scopedPost(
  ctx: CommandContext,
  scope: Scope,
  id: string,
) {
  const [t] = await ctx.db
    .select()
    .from(threads)
    .where(and(eq(threads.id, id), visible(ctx, scope)));
  if (!t || !(await findThread(ctx, id))) throw missing();
  return t;
}
async function permitted(ctx: CommandContext, scope: Scope, id: string) {
  try {
    await scopedPost(ctx, scope, id);
    return true;
  } catch (e) {
    if (e instanceof Error && "code" in e && e.code === "not_found")
      return false;
    throw e;
  }
}
async function render(ctx: CommandContext, scope: Scope, posts: Thread[]) {
  const raw = await threadViews(
    { ...ctx, pluginPosts: visible(ctx, scope) },
    posts,
  );
  const out = [];
  for (const p of raw) {
    const [replies] = await ctx.db
      .select({ n: count() })
      .from(threads)
      .where(
        and(
          eq(threads.parentThreadId, p.id),
          isNull(threads.deletedAt),
          visible(ctx, scope),
        ),
      );
    const links = await ctx.db
      .select({ channel: threads.channelId })
      .from(threads)
      .where(
        and(
          eq(threads.sourceThreadId, p.id),
          isNull(threads.deletedAt),
          visible(ctx, scope),
        ),
      );
    let shares = 0;
    for (const l of links)
      if (await visibleChannel(ctx.db, ctx.actor, l.channel)) shares++;
    const source =
      p.source && (await permitted(ctx, scope, p.source.id)) ? p.source : null;
    out.push(
      conversationThread.parse({
        ...p,
        source,
        shared: !!source,
        sourceDeleted: false,
        rootId: (await permitted(ctx, scope, p.rootId)) ? p.rootId : p.id,
        parentThreadId:
          p.parentThreadId && (await permitted(ctx, scope, p.parentThreadId))
            ? p.parentThreadId
            : null,
        replyCount: replies?.n ?? 0,
        shareCount: shares,
      }),
    );
  }
  return out;
}
// 07 PB-07: a list keeps only the posts in the view's range, rendered with
// the counts and links of that range. A feed row's parent line goes with its
// parent.
async function scopedThreads<
  T extends {
    id: string;
    parentFirstLine?: string | null;
    parentBodyPending?: true;
  },
>(ctx: CommandContext, scope: Scope, items: T[]) {
  if (!items.length) return [];
  const rows = await ctx.db
    .select()
    .from(threads)
    .where(
      and(
        inArray(
          threads.id,
          items.map((item) => item.id),
        ),
        visible(ctx, scope),
      ),
    );
  const views = new Map(
    (await render(ctx, scope, rows)).map((view) => [view.id, view]),
  );
  const kept = [];
  for (const item of items) {
    const view = views.get(item.id);
    if (!view) continue;
    kept.push({
      ...item,
      ...view,
      ...("parentFirstLine" in item && {
        parentFirstLine: view.parentThreadId ? item.parentFirstLine : null,
      }),
      ...("parentBodyPending" in item && {
        parentBodyPending: view.parentThreadId
          ? item.parentBodyPending
          : undefined,
      }),
    });
  }
  return kept;
}
// Paged home lists count their offset among the posts the view may read, so
// hidden posts never leave a short or empty page before the end.
async function scopedPages<T>(
  read: (offset: number, limit: number) => Promise<T[]>,
  keep: (page: T[]) => Promise<T[]>,
  offset: number,
  limit: number,
) {
  const pageSize = 100;
  const found: T[] = [];
  let next = 0;
  while (found.length < offset + limit) {
    const page = await read(next, pageSize);
    found.push(...(await keep(page)));
    if (page.length < pageSize) break;
    next += page.length;
  }
  return found.slice(offset, offset + limit);
}
const time = sql`coalesce(${threads.publishedAt},${threads.createdAt})`;
async function timeline(
  ctx: CommandContext,
  scope: Scope,
  channelId: string,
  parentId: string | null,
  position: TimelinePosition,
  limit: number,
) {
  await channel(ctx, scope, channelId);
  const cursorId =
    position.before ??
    position.after ??
    (position.around && "threadId" in position.around
      ? position.around.threadId
      : undefined);
  const at =
    position.around && "at" in position.around ? position.around.at : null;
  const cursor = cursorId ? await scopedPost(ctx, scope, cursorId) : null;
  if (
    cursor &&
    (cursor.channelId !== channelId ||
      (parentId && cursor.parentThreadId !== parentId))
  )
    throw missing();
  const rowKey = sql`(${time},${threads.createdAt},${threads.id})`;
  const bound = (side: TimelineSide) => {
    if (!side) return undefined;
    if (at)
      return side === "before"
        ? sql`${time} < ${at}::timestamptz`
        : sql`${time} >= ${at}::timestamptz`;
    if (!cursor) return undefined;
    const anchor = sql`(${cursor.publishedAt ?? cursor.createdAt}::timestamptz,${cursor.createdAt}::timestamptz,${cursor.id})`;
    if (side === "before") return sql`${rowKey} < ${anchor}`;
    return side === "after"
      ? sql`${rowKey} > ${anchor}`
      : sql`${rowKey} >= ${anchor}`;
  };
  const read = (side: TimelineSide, count: number) =>
    ctx.db
      .select()
      .from(threads)
      .where(
        and(
          eq(threads.channelId, channelId),
          visible(ctx, scope),
          isNull(threads.deletedAt),
          parentId
            ? eq(threads.parentThreadId, parentId)
            : or(
                isNull(threads.parentThreadId),
                eq(threads.sendToChannel, true),
              ),
          bound(side),
        ),
      )
      .orderBy(
        ...(side === "after" || side === "from"
          ? [asc(time), asc(threads.createdAt), asc(threads.id)]
          : [desc(time), desc(threads.createdAt), desc(threads.id)]),
      )
      .limit(count);
  const { items, ...cursors } = await timelineWindow(
    position,
    limit,
    read,
    (row) => row.id,
  );
  return { threads: await render(ctx, scope, items), ...cursors };
}
export async function scopedCommand(
  registry: Registry,
  ctx: CommandContext,
  scope: Scope,
  name: string,
  input: Record<string, unknown>,
  types: FileKind[],
  file?: LinkedFile,
  instanceId?: string,
  fileIndex?: FileIndex,
) {
  if (name === pluginCommands.getResult.name)
    return getWidgetResult(
      ctx,
      pluginCommands.getResult.input.parse(input),
      scope,
    );
  if (name === "customFile.list") {
    const { extension, kind } = pluginCommands.listFiles.input.parse(input);
    return listCustomFiles(ctx, { extension, kind }, fileIndex, types, file);
  }
  if (name === "thread.get") {
    const t = await scopedPost(
      ctx,
      scope,
      c.getThread.input.parse(input).threadId,
    );
    const ancestors = t.path.length
      ? await ctx.db
          .select()
          .from(threads)
          .where(
            and(
              eq(threads.channelId, t.channelId),
              inArray(threads.id, t.path),
              visible(ctx, scope),
            ),
          )
          .orderBy(asc(sql`cardinality(${threads.path})`))
      : [];
    return {
      thread: (await render(ctx, scope, [t]))[0],
      ancestors: await render(ctx, scope, ancestors),
    };
  }
  if (name === c.listThreads.name) {
    const { around, ...q } = c.listThreads.input.parse(input);
    // Plugin views read threads only. Sub-channel events (01 C-23) belong to
    // the channel feed.
    if (around && "eventId" in around) throw missing();
    return timeline(ctx, scope, q.channelId, null, { ...q, around }, q.limit);
  }
  if (name === c.listReplies.name) {
    const q = c.listReplies.input.parse(input);
    const t = await scopedPost(ctx, scope, q.threadId);
    return timeline(
      ctx,
      scope,
      t.channelId,
      t.id,
      { before: q.before },
      q.limit,
    );
  }
  if (name === s.threads.name) {
    const q = s.threads.input.parse(input);
    if (q.channel) await channel(ctx, scope, q.channel);
    const found = [];
    let offset: number | null = 0;
    while (
      offset !== null &&
      found.length < Math.max(101, q.offset + searchPageSize + 1)
    ) {
      const page = s.threads.output.parse(
        await registered(registry, name, { ...q, offset }, ctx),
      );
      for (const hit of page.results) {
        if (!(await permitted(ctx, scope, hit.id))) continue;
        found.push({
          ...hit,
          parent:
            hit.parent && (await permitted(ctx, scope, hit.parent.id))
              ? hit.parent
              : null,
        });
      }
      if (page.nextOffset !== null && page.nextOffset <= offset) break;
      offset = page.nextOffset;
    }
    return {
      results: found.slice(q.offset, q.offset + searchPageSize),
      count: Math.min(100, found.length),
      countCapped: found.length > 100,
      nextOffset:
        found.length > q.offset + searchPageSize
          ? q.offset + searchPageSize
          : null,
    };
  }
  if (
    name === c.listDirect.name ||
    name === c.listChannels.name ||
    name === c.getChannel.name
  ) {
    if (name === c.getChannel.name)
      await channel(ctx, scope, c.getChannel.input.parse(input).channelId);
    const result = await registered(registry, name, input, ctx);
    const list =
      name === c.getChannel.name
        ? [c.getChannel.output.parse(result)]
        : c.listChannels.output.parse(result);
    const allowed = list.filter(
      (ch) =>
        !["dm", "self", "group_dm"].includes(ch.type) ||
        ch.id === scope.channelId,
    );
    const output = [];
    for (const ch of allowed) {
      const [unread] = await ctx.db
        .select({ n: count() })
        .from(threads)
        .where(
          and(
            eq(threads.channelId, ch.id),
            visible(ctx, scope),
            isNull(threads.deletedAt),
            sql`${threads.authorId}<>${ctx.actor.memberId}`,
            ch.lastReadAt
              ? isUnreadAfterCursor({
                  lastReadAt: ch.lastReadAt,
                  lastReadCreatedAt: ch.lastReadCreatedAt ?? null,
                  lastReadId: ch.lastReadId ?? null,
                  lastReadExclusive: ch.lastReadExclusive ?? false,
                })
              : sql`false`,
          ),
        );
      output.push({
        ...ch,
        // 05 DM-26: a plugin view's latest post comes from its PB-07 range.
        ...(name === c.listDirect.name && {
          latestPost: await latestPostView(
            ctx,
            await latestPostRow(ctx, ch.id, visible(ctx, scope)),
            visible(ctx, scope),
          ),
        }),
        unreadCount: unread?.n ?? 0,
        unread: !!unread?.n,
        unreadNotifications: 0,
      });
    }
    return name === c.getChannel.name ? output[0] : output;
  }
  if (name === s.members.name) {
    const hits = s.members.output.parse(
      await registered(registry, name, input, ctx),
    );
    const groups = hits.groups.filter((g) => g.id === scope.channelId);
    return {
      ...hits,
      groups,
      count: Math.min(100, hits.members.length + groups.length),
      countCapped: hits.members.length + groups.length > 100,
    };
  }
  if (name === s.channels.name) {
    const hits = s.channels.output.parse(
      await registered(registry, name, input, ctx),
    );
    const results = hits.results.filter(
      (ch) =>
        !["dm", "self", "group_dm"].includes(ch.type) ||
        ch.id === scope.channelId,
    );
    return {
      ...hits,
      results,
      count: Math.min(100, results.length),
      countCapped: results.length > 100,
    };
  }
  const aliases: Record<string, string> = {
    "file.read": fileCommands.read.name,
    "file.listTree": fileCommands.listTree.name,
    "project.list": "projects.list",
    "project.browse": "projects.browse",
    "project.get": "projects.get",
    "issue.get": issueCommands.get.name,
    "issue.list": issueCommands.list.name,
    "pullRequest.get": pullCommands.get.name,
    "pullRequest.getDiff": pullCommands.files.name,
    "pullRequest.getSummary": reviewDetails.summary.name,
    "pullRequest.listMine": pullCommands.list.name,
  };
  const actual = aliases[name] ?? name;
  if (
    actual === fileCommands.read.name ||
    actual === fileCommands.listTree.name
  )
    return scopedFileCommand(
      registry,
      ctx,
      actual,
      input,
      types,
      file,
      instanceId,
    );
  const range = visible(ctx, scope);
  switch (actual) {
    case accountCommands.getSession.name: {
      const me = accountCommands.getSession.output.parse(
        await registered(registry, actual, input, ctx),
      );
      // The remembered places name the member's own conversations, DMs too.
      return { ...me, preferences: { ...me.preferences, navigation: {} } };
    }
    case c.listMembers.name:
      await channel(ctx, scope, c.listMembers.input.parse(input).channelId);
      return registered(registry, actual, input, ctx);
    case contextCommands.getChannel.name: {
      const { channelId } = contextCommands.getChannel.input.parse(input);
      // A direct conversation's summary covers posts outside a bound thread.
      if (direct(await channel(ctx, scope, channelId))) throw missing();
      return registered(registry, actual, input, ctx);
    }
    case contextCommands.getThread.name: {
      const q = contextCommands.getThread.input.parse(input);
      const post = await scopedPost(ctx, scope, q.threadId);
      // In a direct conversation only the bound thread is in range, so there
      // is no earlier context to read.
      const skipPreceding =
        q.parts.includes("preceding") &&
        direct(await channel(ctx, scope, post.channelId));
      const parts = skipPreceding
        ? q.parts.filter((part) => part !== "preceding")
        : q.parts;
      const found = contextCommands.getThread.output.parse(
        parts.length
          ? await registered(
              registry,
              actual,
              { ...q, parts },
              { ...ctx, pluginPosts: range },
            )
          : { threadId: q.threadId, summaries: {} },
      );
      return skipPreceding
        ? {
            ...found,
            preceding: "",
            summaries: { ...found.summaries, preceding: null },
          }
        : found;
    }
    case c.listReactions.name:
      await scopedPost(ctx, scope, c.listReactions.input.parse(input).threadId);
      return registered(registry, actual, input, ctx);
    case c.listShares.name: {
      await scopedPost(ctx, scope, c.listShares.input.parse(input).threadId);
      const shares = c.listShares.output.parse(
        await registered(registry, actual, input, ctx),
      );
      return scopedThreads(ctx, scope, shares);
    }
    case c.listFiles.name:
      await scopedPost(ctx, scope, c.listFiles.input.parse(input).threadId);
      return registered(registry, actual, input, {
        ...ctx,
        pluginPosts: range,
      });
    case c.fileMentions.name: {
      const found = c.fileMentions.output.parse(
        await registered(registry, actual, input, ctx),
      );
      return { threads: await scopedThreads(ctx, scope, found.threads) };
    }
    case c.attachment.name: {
      const { id } = c.attachment.input.parse(input);
      let readable = false;
      for (const post of await listReadableAttachmentPosts(ctx, id))
        if (await permitted(ctx, scope, post.id)) readable = true;
      if (!readable) throw missing();
      return registered(registry, actual, input, ctx);
    }
    case c.followed.name: {
      const q = c.followed.input.parse(input);
      return scopedPages(
        async (offset, limit) =>
          c.followed.output.parse(
            await registered(registry, actual, { ...q, offset, limit }, ctx),
          ),
        (page) => scopedThreads(ctx, scope, page),
        q.offset,
        q.limit,
      );
    }
    case c.sent.name: {
      const q = c.sent.input.parse(input);
      if (q.channelId) await channel(ctx, scope, q.channelId);
      return scopedPages(
        async (offset, limit) =>
          c.sent.output.parse(
            await registered(registry, actual, { ...q, offset, limit }, ctx),
          ),
        (page) => scopedThreads(ctx, scope, page),
        q.offset,
        q.limit,
      );
    }
    case c.later.name: {
      const q = c.later.input.parse(input);
      return scopedPages(
        async (offset, limit) =>
          c.later.output.parse(
            await registered(registry, actual, { ...q, offset, limit }, ctx),
          ),
        (page) => scopedThreads(ctx, scope, page),
        q.offset,
        q.limit,
      );
    }
    case c.notifications.name: {
      const q = c.notifications.input.parse(input);
      return scopedPages(
        async (offset, limit) =>
          c.notifications.output.parse(
            await registered(registry, actual, { ...q, offset, limit }, ctx),
          ),
        async (page) => {
          const posts = new Map(
            (
              await scopedThreads(
                ctx,
                scope,
                page.map((note) => note.thread),
              )
            ).map((post) => [post.id, post]),
          );
          const kept = [];
          for (const note of page) {
            const thread = posts.get(note.thread.id);
            if (!thread) continue;
            kept.push({
              ...note,
              thread,
              issue:
                note.issue && (await permitted(ctx, scope, note.issue.id))
                  ? note.issue
                  : null,
              pull:
                note.pull && (await permitted(ctx, scope, note.pull.id))
                  ? note.pull
                  : null,
            });
          }
          return kept;
        },
        q.offset,
        q.limit,
      );
    }
    case fileCommentCommands.get.name: {
      const info = fileCommentCommands.get.output.parse(
        await registered(registry, actual, input, ctx),
      );
      if (!info.channelId) return info;
      const anchors = [];
      for (const anchor of info.anchors)
        if (await permitted(ctx, scope, anchor.threadId)) anchors.push(anchor);
      const [total] = await ctx.db
        .select({ n: count() })
        .from(threads)
        .where(
          and(
            eq(threads.channelId, info.channelId),
            isNull(threads.parentThreadId),
            isNull(threads.deletedAt),
            range,
          ),
        );
      return { ...info, anchors, threadCount: total?.n ?? 0 };
    }
    case issueCommands.get.name: {
      const found = issueCommands.get.output.parse(
        await registered(registry, actual, input, ctx),
      );
      await scopedPost(ctx, scope, found.threadId);
      return found;
    }
    case issueCommands.list.name:
    case "issue.listMine":
    case "issue.listInThread": {
      const { threadId, ...rest } = input;
      const q = issueCommands.list.input.parse({
        ...rest,
        ...(actual === "issue.listMine" && { mine: true }),
        ...(actual === "issue.listInThread" && { ancestorId: threadId }),
      });
      if (q.ancestorId) await scopedPost(ctx, scope, q.ancestorId);
      return registered(registry, issueCommands.list.name, q, {
        ...ctx,
        pluginPosts: range,
      });
    }
    case reviewDetails.summary.name: {
      const q = reviewDetails.summary.input.parse(input);
      // Generating a summary is a model call, not a read.
      if (q.regenerate) throw forbidden();
      await scopedPost(ctx, scope, q.pullId);
      return registered(registry, actual, q, ctx);
    }
    case pullCommands.get.name:
    case pullCommands.files.name:
      await scopedPost(ctx, scope, pullCommands.get.input.parse(input).pullId);
      return registered(registry, actual, input, ctx);
    case pullCommands.list.name: {
      const q = pullCommands.list.input.parse(input);
      if (q.issueId) await scopedPost(ctx, scope, q.issueId);
      const found = pullCommands.list.output.parse(
        await registered(registry, actual, q, ctx),
      );
      const readable = async <T extends { threadId: string }>(rows: T[]) => {
        const kept = [];
        for (const row of rows)
          if (await permitted(ctx, scope, row.threadId)) kept.push(row);
        return kept;
      };
      const pulls = await readable(found.pulls);
      const dataPulls = found.homeReviews
        ? await readable(found.homeReviews.dataPulls)
        : [];
      const shown = new Set(
        [...pulls, ...dataPulls].map((pull) => pull.threadId),
      );
      return {
        ...found,
        pulls,
        ...(found.homeReviews && {
          homeReviews: {
            dataPulls,
            commentActivity: Object.fromEntries(
              Object.entries(found.homeReviews.commentActivity).filter(([id]) =>
                shown.has(id),
              ),
            ),
          },
        }),
        ...(found.replySummaries && {
          replySummaries: await readable(found.replySummaries),
        }),
        ...(found.dataPull && {
          dataPull: (await permitted(ctx, scope, found.dataPull.threadId))
            ? found.dataPull
            : null,
        }),
      };
    }
  }
  // Only reads with a known privacy projection may cross the iframe bridge.
  if (
    [
      "member.get",
      "member.list",
      "workspace.get",
      "projects.list",
      "projects.browse",
      "projects.get",
      "plugin.list",
      "plugin.get",
    ].includes(actual)
  )
    return registered(registry, actual, input, ctx);
  throw forbidden();
}
