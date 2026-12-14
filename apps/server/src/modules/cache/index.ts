import { events, user } from "@work-system/db/schema/account";
import { channelContexts } from "@work-system/db/schema/context";
import {
  channelMembers,
  channels,
  threads,
} from "@work-system/db/schema/conversations";
import { fileChannels } from "@work-system/db/schema/file-comments";
import { projectIssues, projects } from "@work-system/db/schema/projects";
import {
  type CacheChannelContext,
  type CacheChannelMeta,
  type CacheExportEntry,
  cacheCommands as c,
} from "@work-system/protocol/cache";
import type { DataContextLocation } from "@work-system/protocol/context";
import { isDataChannel } from "@work-system/protocol/data-channels";
import {
  issueIdentifier,
  type issueStatus,
} from "@work-system/protocol/projects";
import { and, asc, eq, gt, inArray, isNotNull, isNull, sql } from "drizzle-orm";
import type { z } from "zod";
import { postTimes } from "../../post-times.ts";
import type { CommandContext, Registry } from "../../registry.ts";
import { watermark } from "../context/data.ts";
import { dataChannelLocation } from "../context/location.ts";
import {
  type Channel,
  channelDisplayName,
  direct,
  hasVisibleContent,
  requireChannel,
  type Thread,
  visibleChannel,
  visiblePost,
} from "../conversations/access.ts";
import { cloudAgentAuthors } from "../conversations/cloud-agent-access.ts";
import {
  folderMain,
  projectParentChannels,
} from "../conversations/folder-main.ts";
import { participants } from "../conversations/people.ts";
import {
  dataChannelId,
  schemaChannelId,
  storedTableChannelAddress,
} from "../structured-data/channel-hierarchy.ts";

const statusLabels: Record<z.infer<typeof issueStatus>, string> = {
  backlog: "Backlog",
  todo: "To-do",
  in_progress: "In progress",
  need_review: "Need review",
  completed: "Completed",
  closed: "Closed",
};

const maxChangesEvents = 2000;

function stripLegacyWorkSummary(body: string, isAnswer: boolean) {
  return isAnswer
    ? body.replace(
        /^<details><summary>Work summary<\/summary>\n\n[\s\S]*?\n\n<\/details>(?:\n\n)?/,
        "",
      )
    : body;
}

async function resolveParentChannel(
  ctx: CommandContext,
  channel: Channel,
): Promise<{ id: string; name: string } | null> {
  if (
    (channel.type === "project" || channel.type === "file") &&
    channel.projectId
  ) {
    if (channel.type === "file") {
      const sameFolder = await folderMain(
        ctx,
        channel.projectId,
        channel.folderPath,
      );
      if (sameFolder && sameFolder.id !== channel.id)
        return { id: sameFolder.id, name: sameFolder.name };
    }
    const parents = await projectParentChannels(
      ctx,
      channel.projectId,
      channel.folderPath,
    );
    const nearest = parents.find((p) => p.id !== channel.id);
    if (nearest) return { id: nearest.id, name: nearest.name };
    return null;
  }
  if (isDataChannel(channel.type)) {
    const rdbChannelId = dataChannelId({ rdb: channel.workspaceId });
    if (channel.type === "table") {
      const addr = await storedTableChannelAddress(ctx, channel.id);
      if (addr) {
        const schema = await schemaChannelId(ctx, addr.rdb, addr.schema);
        const [schemaRow] = await ctx.db
          .select({ id: channels.id, name: channels.name })
          .from(channels)
          .where(eq(channels.id, schema.id));
        if (schemaRow) return schemaRow;
      }
    }
    if (channel.type !== "rdb") {
      const [rdbRow] = await ctx.db
        .select({ id: channels.id, name: channels.name })
        .from(channels)
        .where(eq(channels.id, rdbChannelId));
      if (rdbRow) return rdbRow;
    }
  }
  return null;
}

async function buildChannelMeta(
  ctx: CommandContext,
  channel: Channel,
): Promise<CacheChannelMeta> {
  const [projectRow] = channel.projectId
    ? await ctx.db
        .select({
          id: projects.id,
          name: projects.name,
          identifier: projects.identifier,
        })
        .from(projects)
        .where(eq(projects.id, channel.projectId))
    : [];
  const people = direct(channel) ? await participants(ctx, channel.id) : [];
  const displayName = channelDisplayName(channel, people, ctx.actor.memberId);

  let folderName = displayName;
  if (channel.type === "self") {
    folderName = "self";
  } else if (channel.type === "file") {
    const [fileRow] = await ctx.db
      .select({ path: fileChannels.path })
      .from(fileChannels)
      .where(eq(fileChannels.channelId, channel.id));
    if (fileRow) {
      folderName = projectRow
        ? `${projectRow.identifier}-${fileRow.path}`
        : fileRow.path;
    }
  }

  const parentChannel = await resolveParentChannel(ctx, channel);
  const location = await dataChannelLocation(ctx, channel);

  return {
    id: channel.id,
    name: displayName,
    folder_name: folderName,
    type: channel.type,
    project: projectRow ?? null,
    parent_channel: parentChannel,
    ...(location ? { location } : {}),
    status: "ready",
    updated_at: new Date().toISOString(),
  };
}

async function buildChannelContext(
  ctx: CommandContext,
  channelId: string,
): Promise<CacheChannelContext | null> {
  const [row] = await ctx.db
    .select()
    .from(channelContexts)
    .where(eq(channelContexts.channelId, channelId));
  if (!row) return null;
  return {
    summary: row.summary,
    coveredUntil: row.coveredUntil ? row.coveredUntil.toISOString() : null,
    updatedAt: row.updatedAt.toISOString(),
    state: row.state,
  };
}

async function resolveReadableSources(
  ctx: CommandContext,
  sourceIds: readonly string[],
): Promise<Map<string, { id: string; location?: DataContextLocation }>> {
  const unique = [...new Set(sourceIds)];
  const map = new Map<string, { id: string; location?: DataContextLocation }>();
  if (!unique.length) return map;

  const sourceRows = await ctx.db
    .select({
      id: threads.id,
      channelId: threads.channelId,
      deletedAt: threads.deletedAt,
    })
    .from(threads)
    .where(
      and(
        inArray(threads.id, unique),
        visiblePost(ctx.actor.memberId),
        isNull(threads.deletedAt),
      ),
    );
  const channelCache = new Map<string, Channel | null>();
  const locationCache = new Map<string, DataContextLocation | undefined>();
  for (const source of sourceRows) {
    let ch = channelCache.get(source.channelId);
    if (ch === undefined) {
      ch = await visibleChannel(ctx.db, ctx.actor, source.channelId);
      channelCache.set(source.channelId, ch);
    }
    if (!ch) continue;
    let loc = locationCache.get(source.channelId);
    if (!locationCache.has(source.channelId)) {
      loc = await dataChannelLocation(ctx, ch);
      locationCache.set(source.channelId, loc);
    }
    map.set(source.id, { id: source.id, ...(loc ? { location: loc } : {}) });
  }
  return map;
}

async function buildExportEntries(
  ctx: CommandContext,
  rows: readonly Thread[],
): Promise<CacheExportEntry[]> {
  if (!rows.length) return [];

  const authorIds = [
    ...new Set(rows.map((r) => r.authorId).filter((v): v is string => !!v)),
  ];
  const userRows = authorIds.length
    ? await ctx.db
        .select({ id: user.id, name: user.name })
        .from(user)
        .where(inArray(user.id, authorIds))
    : [];
  const userNames = new Map(userRows.map((u) => [u.id, u.name]));

  const cloudAuthors = await cloudAgentAuthors(
    ctx,
    rows.map((r) => r.authorCloudAgentId),
  );

  const threadIds = rows.map((r) => r.id);
  const issueRows = await ctx.db
    .select({
      threadId: projectIssues.threadId,
      number: projectIssues.number,
      status: projectIssues.status,
      identifier: projects.identifier,
    })
    .from(projectIssues)
    .innerJoin(projects, eq(projects.id, projectIssues.projectId))
    .where(inArray(projectIssues.threadId, threadIds));
  const issueByThread = new Map(
    issueRows.map((row) => [
      row.threadId,
      {
        id: issueIdentifier(row.identifier, row.number),
        status: statusLabels[row.status],
      },
    ]),
  );

  // Determine closest AI thread ancestor (including self) for ai_thread_id (04 13-10, 13-13).
  const candidateIds = [...new Set(rows.flatMap((r) => [...r.path, r.id]))];
  const aiRoots = candidateIds.length
    ? await ctx.db
        .select({ id: threads.id })
        .from(threads)
        .where(
          and(
            inArray(threads.id, candidateIds),
            eq(threads.agentPostKind, "thread"),
          ),
        )
    : [];
  const aiRootSet = new Set(aiRoots.map((r) => r.id));

  const sourceIds = rows
    .filter((r) => !r.deletedAt && r.sourceThreadId)
    .map((r) => r.sourceThreadId as string);
  const readableSources = await resolveReadableSources(ctx, sourceIds);

  return rows.map((row) => {
    const deleted = row.deletedAt !== null;
    const cloud = cloudAuthors(row.authorCloudAgentId, row.authorAgent);
    const agent = cloud.authorAgent;
    const author = cloud.authorCloudAgent
      ? (cloud.authorAgent ?? "Agent")
      : row.authorId
        ? (userNames.get(row.authorId) ?? row.authorId)
        : (row.githubAuthor?.login ?? "Unknown");
    const aiThreadId =
      [...row.path, row.id].findLast((id) => aiRootSet.has(id)) ?? null;
    const times = postTimes(row);
    const postedAt = new Date(times.posted_at).toISOString();
    const editedAt = times.updated_at
      ? new Date(times.updated_at).toISOString()
      : null;
    const source =
      !deleted && row.sourceThreadId
        ? readableSources.get(row.sourceThreadId)
        : undefined;
    const isAnswer = row.agentPostKind === "answer";
    const body = deleted ? "" : stripLegacyWorkSummary(row.body, isAnswer);

    // 04 13-10: `body` MUST be the last field in the serialized JSON line.
    const post = {
      id: row.id,
      parent_id: row.parentThreadId,
      channel_id: row.channelId,
      author,
      agent,
      ai_thread_id: aiThreadId,
      posted_at: postedAt,
      edited_at: editedAt,
      visibility: row.isPrivate ? ("private" as const) : ("public" as const),
      type: row.type,
      issue: deleted ? null : (issueByThread.get(row.id) ?? null),
      shared_from: source ? source.id : null,
      deleted,
      body,
    };

    return {
      rootId: row.rootId,
      authorId: row.authorId,
      agentPostKind: row.agentPostKind,
      ...(source?.location ? { sharedFromLocation: source.location } : {}),
      post,
    };
  });
}

function eventStringField(
  payload: Record<string, unknown>,
  key: string,
): string | null {
  const value = payload[key];
  return typeof value === "string" && value.length > 0 ? value : null;
}

export function register(registry: Registry) {
  registry.register(c.listDirectChannels, async (_, ctx) => {
    // Closing a conversation only changes its sidebar visibility (05 DM-08).
    const joined = await ctx.db
      .select({ id: channels.id })
      .from(channelMembers)
      .innerJoin(channels, eq(channels.id, channelMembers.channelId))
      .where(
        and(
          eq(channels.workspaceId, ctx.actor.workspaceId),
          eq(channelMembers.userId, ctx.actor.memberId),
          inArray(channels.type, ["dm", "group_dm", "self"]),
        ),
      );
    return joined.map((ch) => ch.id);
  });
  registry.register(
    c.exportChannel,
    async ({ channelId, cursor, limit }, ctx) => {
      const channel = await requireChannel(ctx, channelId);
      const mark = await watermark(ctx);
      const channelMeta = await buildChannelMeta(ctx, channel);
      const context = await buildChannelContext(ctx, channel.id);

      const effectiveAt = sql<string>`coalesce(${threads.publishedAt}, ${threads.createdAt})`;
      const cursorClause = cursor
        ? sql`(${effectiveAt} > ${cursor.postedAt}::timestamptz or (${effectiveAt} = ${cursor.postedAt}::timestamptz and ${threads.id} > ${cursor.id}))`
        : undefined;

      const rawRows = await ctx.db
        .select()
        .from(threads)
        .where(
          and(
            eq(threads.channelId, channel.id),
            visiblePost(ctx.actor.memberId),
            hasVisibleContent(ctx.actor.memberId),
            cursorClause,
          ),
        )
        .orderBy(asc(effectiveAt), asc(threads.id))
        .limit(limit + 1);

      const hasMore = rawRows.length > limit;
      const pageRows = hasMore ? rawRows.slice(0, limit) : rawRows;
      const entries = await buildExportEntries(ctx, pageRows);
      const last = entries.at(-1);
      const nextCursor =
        hasMore && last
          ? { postedAt: last.post.posted_at, id: last.post.id }
          : null;

      return {
        channel: channelMeta,
        context,
        posts: entries,
        nextCursor,
        cursor: mark.cursor,
      };
    },
  );

  registry.register(c.listChanges, async ({ channelIds, cursor }, ctx) => {
    const uniqueChannelIds = [...new Set(channelIds)];
    const mark = await watermark(ctx);

    const readableChannels = new Map<string, Channel>();
    const revokedChannelIds: string[] = [];
    for (const channelId of uniqueChannelIds) {
      const ch = await visibleChannel(ctx.db, ctx.actor, channelId);
      if (ch) readableChannels.set(channelId, ch);
      else revokedChannelIds.push(channelId);
    }

    if (!readableChannels.size) {
      return {
        cursor: mark.cursor,
        revokedChannelIds,
        resyncChannelIds: [],
        channels: [],
        contexts: [],
        upsertPosts: [],
        deletedPosts: [],
        sharedChanges: [],
      };
    }

    const readableIds = [...readableChannels.keys()];
    const eventRows = await ctx.db
      .select({
        sequence: events.sequence,
        type: events.type,
        payload: events.payload,
        audience: events.audience,
      })
      .from(events)
      .where(
        and(
          eq(events.workspaceId, ctx.actor.workspaceId),
          gt(events.sequence, cursor),
        ),
      )
      .orderBy(asc(events.sequence))
      .limit(maxChangesEvents + 1);

    if (eventRows.length > maxChangesEvents) {
      return {
        cursor: mark.cursor,
        revokedChannelIds,
        resyncChannelIds: readableIds,
        channels: [],
        contexts: [],
        upsertPosts: [],
        deletedPosts: [],
        sharedChanges: [],
      };
    }

    const touchedThreadIds = new Set<string>();
    const eventChannelHint = new Map<string, string>();
    const publishedRoots = new Set<string>();
    const touchedContextChannels = new Set<string>();
    const touchedMetaChannels = new Set<string>();
    let refreshAllMeta = false;

    for (const ev of eventRows) {
      const a = ev.audience;
      if (
        (a.type === "member" && a.id !== ctx.actor.memberId) ||
        (a.type === "aiThreadOwner" && a.id !== ctx.actor.memberId) ||
        ((a.type === "admins" || a.type === "adminSession") &&
          ctx.actor.role === "member")
      ) {
        continue;
      }
      const payload = ev.payload ?? {};
      const chId = eventStringField(payload, "channelId");
      const threadId = eventStringField(payload, "threadId");

      if (
        ev.type === "context.channelUpdated" &&
        chId &&
        readableChannels.has(chId)
      ) {
        touchedContextChannels.add(chId);
      }

      if (
        ev.type === "channel.updated" ||
        ev.type === "channel.moved" ||
        ev.type === "channel.mainChanged" ||
        ev.type === "channel.archived" ||
        ev.type === "channel.unarchived"
      ) {
        if (chId && readableChannels.has(chId)) touchedMetaChannels.add(chId);
        else refreshAllMeta = true;
      }

      if (
        ev.type.startsWith("projects.") ||
        ev.type.startsWith("rdb.") ||
        ev.type.startsWith("member.")
      ) {
        refreshAllMeta = true;
      }

      if (threadId) {
        if (!chId || readableChannels.has(chId)) {
          touchedThreadIds.add(threadId);
          if (chId) eventChannelHint.set(threadId, chId);
          if (ev.type === "thread.published") publishedRoots.add(threadId);
        }
      }
    }

    // Load touched threads (and check their ancestors for deleted placeholder transitions).
    const candidateThreadIds = new Set(touchedThreadIds);
    const allDbTouched = candidateThreadIds.size
      ? await ctx.db
          .select({
            id: threads.id,
            channelId: threads.channelId,
            rootId: threads.rootId,
            path: threads.path,
            isPrivate: threads.isPrivate,
            authorId: threads.authorId,
          })
          .from(threads)
          .where(inArray(threads.id, [...candidateThreadIds]))
      : [];

    const dbMetaById = new Map(allDbTouched.map((r) => [r.id, r]));
    const publishedRootIds = new Set<string>();
    const missingAncestors = new Set<string>();
    for (const row of allDbTouched) {
      if (!readableChannels.has(row.channelId)) continue;
      if (row.isPrivate && row.authorId !== ctx.actor.memberId) continue;
      for (const ancestorId of row.path) {
        candidateThreadIds.add(ancestorId);
        if (!dbMetaById.has(ancestorId)) missingAncestors.add(ancestorId);
      }
      if (publishedRoots.has(row.id)) publishedRootIds.add(row.rootId);
    }

    if (missingAncestors.size) {
      const ancestorRows = await ctx.db
        .select({
          id: threads.id,
          channelId: threads.channelId,
          rootId: threads.rootId,
          path: threads.path,
          isPrivate: threads.isPrivate,
          authorId: threads.authorId,
        })
        .from(threads)
        .where(inArray(threads.id, [...missingAncestors]));
      for (const row of ancestorRows) dbMetaById.set(row.id, row);
    }

    if (publishedRootIds.size) {
      const treeRows = await ctx.db
        .select({
          id: threads.id,
          channelId: threads.channelId,
          rootId: threads.rootId,
          isPrivate: threads.isPrivate,
          authorId: threads.authorId,
        })
        .from(threads)
        .where(
          and(
            inArray(threads.rootId, [...publishedRootIds]),
            inArray(threads.channelId, readableIds),
          ),
        );
      for (const r of treeRows) {
        if (r.isPrivate && r.authorId !== ctx.actor.memberId) continue;
        candidateThreadIds.add(r.id);
        dbMetaById.set(r.id, { ...r, path: [] });
      }
    }

    const visibleRows = candidateThreadIds.size
      ? await ctx.db
          .select()
          .from(threads)
          .where(
            and(
              inArray(threads.id, [...candidateThreadIds]),
              inArray(threads.channelId, readableIds),
              visiblePost(ctx.actor.memberId),
              hasVisibleContent(ctx.actor.memberId),
            ),
          )
      : [];
    const visibleIdSet = new Set(visibleRows.map((r) => r.id));

    const upsertPosts = await buildExportEntries(ctx, visibleRows);
    const deletedPosts: Array<{
      channelId: string;
      rootId: string | null;
      id: string;
    }> = [];

    for (const tid of candidateThreadIds) {
      if (visibleIdSet.has(tid)) continue;
      const meta = dbMetaById.get(tid);
      if (meta?.isPrivate && meta.authorId !== ctx.actor.memberId) continue;
      const chId = meta?.channelId ?? eventChannelHint.get(tid);
      if (!chId || !readableChannels.has(chId)) continue;
      deletedPosts.push({
        channelId: chId,
        rootId: meta?.rootId ?? null,
        id: tid,
      });
    }

    // 04 13-12 & P-056: evaluate shared_from visibility for shared threads in readable channels.
    const sharedRows = await ctx.db
      .select({
        id: threads.id,
        channelId: threads.channelId,
        rootId: threads.rootId,
        sourceThreadId: threads.sourceThreadId,
      })
      .from(threads)
      .where(
        and(
          inArray(threads.channelId, readableIds),
          isNotNull(threads.sourceThreadId),
          isNull(threads.deletedAt),
          visiblePost(ctx.actor.memberId),
        ),
      );
    const readableSources = await resolveReadableSources(
      ctx,
      sharedRows.map((r) => r.sourceThreadId as string),
    );
    const sharedChanges = sharedRows.map((r) => {
      const source = readableSources.get(r.sourceThreadId as string);
      return {
        channelId: r.channelId,
        rootId: r.rootId,
        id: r.id,
        sharedFrom: source ? source.id : null,
        ...(source?.location ? { sharedFromLocation: source.location } : {}),
      };
    });

    const metaChannelIds = refreshAllMeta
      ? readableIds
      : [...touchedMetaChannels];
    const updatedChannels: CacheChannelMeta[] = [];
    for (const chId of metaChannelIds) {
      const ch = readableChannels.get(chId);
      if (ch) updatedChannels.push(await buildChannelMeta(ctx, ch));
    }

    const updatedContexts: Array<{
      channelId: string;
      context: CacheChannelContext | null;
    }> = [];
    for (const chId of touchedContextChannels) {
      updatedContexts.push({
        channelId: chId,
        context: await buildChannelContext(ctx, chId),
      });
    }

    return {
      cursor: mark.cursor,
      revokedChannelIds,
      resyncChannelIds: [],
      channels: updatedChannels,
      contexts: updatedContexts,
      upsertPosts,
      deletedPosts,
      sharedChanges,
    };
  });
}
