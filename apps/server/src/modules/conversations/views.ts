import {
  channels,
  savedThreads,
  threadFollows,
  threads,
  threadTeamMentions,
} from "@work-system/db/schema/conversations";
import {
  projectIssues,
  projectMembers,
  projects,
  repositoryGrants,
} from "@work-system/db/schema/projects";
import { isDataChannel } from "@work-system/protocol/data-channels";
import {
  and,
  count,
  eq,
  inArray,
  isNotNull,
  isNull,
  ne,
  or,
  sql,
} from "drizzle-orm";
import { delegatedRead } from "../../delegated-posts.ts";
import { postTimes } from "../../post-times.ts";
import type { CommandContext } from "../../registry.ts";
import { threadPluginOrigins } from "../plugins/thread-origins.ts";
import { threadLinkCounts } from "../projects/thread-link-counts.ts";
import { rowAnchorViews } from "../structured-data/table-comments.ts";
import {
  channelView,
  sharedBranch,
  type Thread,
  visibleChannel,
  visiblePost,
} from "./access.ts";
import { bodyAttachmentStates } from "./attachments.ts";
import { cloudAgentAuthors } from "./cloud-agent-access.ts";
import { readableFileMentions } from "./file-mention-records.ts";
import { threadReactionGroups } from "./reactions.ts";
import type { InboxFilter } from "./scope.ts";

export async function threadViews(
  ctx: CommandContext,
  rows: Thread[],
  filter?: InboxFilter,
) {
  if (!rows.length) return [];
  const access = delegatedRead(ctx);
  if (access) {
    await access.check(
      rows.flatMap((r) => [
        r.id,
        ...r.path,
        ...(r.sourceThreadId ? [r.sourceThreadId] : []),
      ]),
    );
    rows = rows.filter((r) => !access.hidden(r.id));
    if (!rows.length) return [];
  }
  const ids = rows.map((row) => row.id);
  const allowed = await access?.filter(
    or(
      inArray(threads.parentThreadId, ids),
      inArray(threads.sourceThreadId, ids),
    ),
  );
  const visibleRows = rows.filter((row) => !row.deletedAt);
  const anchors = await rowAnchorViews(ctx, visibleRows);
  const sources = await threadPluginOrigins(
    ctx,
    visibleRows.map((row) => row.id),
  );
  const counts = await threadLinkCounts(
    ctx,
    visibleRows,
    filter?.excludePrivateThreads,
  );
  const repliers = ctx.db
    .select({
      parentId: threads.parentThreadId,
      authorId: threads.authorId,
      cloudAgentId: threads.authorCloudAgentId,
      githubAuthor: sql<Thread["githubAuthor"]>`(array_agg(
        ${threads.githubAuthor} order by coalesce(${threads.publishedAt}, ${threads.createdAt}) desc, ${threads.id} desc
      ))[1]`.as("reply_github_author"),
      alias: sql<string | null>`(array_agg(${threads.authorAgent} order by
        coalesce(${threads.publishedAt}, ${threads.createdAt}) desc, ${threads.id} desc))[1]`.as(
        "reply_alias",
      ),
      latest:
        sql`max(coalesce(${threads.publishedAt}, ${threads.createdAt}))`.as(
          "latest_reply",
        ),
      total: count().as("reply_total"),
    })
    .from(threads)
    .where(
      and(
        inArray(threads.parentThreadId, ids),
        allowed,
        visiblePost(ctx.actor.memberId),
        sharedBranch(filter?.excludePrivateThreads),
        isNull(threads.deletedAt),
        ne(threads.type, "activity"),
      ),
    )
    .groupBy(
      threads.parentThreadId,
      threads.authorId,
      threads.authorCloudAgentId,
      sql`${threads.githubAuthor}->>'id'`,
    )
    .as("visible_repliers");
  const ranked = ctx.db
    .select({
      parentId: repliers.parentId,
      authorId: repliers.authorId,
      cloudAgentId: repliers.cloudAgentId,
      githubAuthor: repliers.githubAuthor,
      alias: repliers.alias,
      latest: repliers.latest,
      total: repliers.total,
      memberRank: sql`row_number() over (
        partition by ${repliers.parentId}, ${repliers.authorId}
        order by ${repliers.latest} desc, ${repliers.cloudAgentId}
      )`.as("member_rank"),
    })
    .from(repliers)
    .as("ranked_repliers");
  type ReplyAuthor = {
    authorId: Thread["authorId"];
    cloudAgentId: Thread["authorCloudAgentId"];
    githubAuthor: Thread["githubAuthor"];
    alias: string | null;
  };
  const replies = await ctx.db
    .select({
      id: ranked.parentId,
      latest: sql<string>`max(${ranked.latest})`.mapWith(threads.createdAt),
      total: sql<number>`sum(${ranked.total})`.mapWith(Number),
      authorIds: sql<string[]>`array_to_json((array_agg(${ranked.authorId}
        order by ${ranked.latest} desc, ${ranked.authorId})
        filter (where ${ranked.authorId} is not null and ${ranked.memberRank} = 1))[1:3])`,
      authors: sql<ReplyAuthor[]>`array_to_json((array_agg(json_build_object(
        'authorId', ${ranked.authorId}, 'cloudAgentId', ${ranked.cloudAgentId},
        'githubAuthor', ${ranked.githubAuthor}, 'alias', ${ranked.alias}
      ) order by ${ranked.latest} desc, ${ranked.authorId}, ${ranked.cloudAgentId},
        ${ranked.githubAuthor}) filter (where ${ranked.authorId} is not null
          or ${ranked.githubAuthor} is not null))[1:3])`,
    })
    .from(ranked)
    .groupBy(ranked.parentId);
  const replyByThread = new Map(replies.map((reply) => [reply.id, reply]));
  const shares = await ctx.db
    .select({ id: threads.sourceThreadId, total: count() })
    .from(threads)
    .where(
      and(
        inArray(threads.sourceThreadId, ids),
        allowed,
        sharedBranch(filter?.excludePrivateThreads),
        isNotNull(threads.publishedAt),
        isNull(threads.deletedAt),
      ),
    )
    .groupBy(threads.sourceThreadId);
  const reactions = await threadReactionGroups(ctx, ids);
  const branchIds = [...new Set(rows.flatMap((t) => [...t.path, t.id]))];
  const issueRows = await ctx.db
    .select({
      id: threads.id,
      issueId: projectIssues.threadId,
      access: repositoryGrants.state,
      member: projectMembers.userId,
      archived: projects.archived,
      channelArchived: channels.archived,
      channelType: channels.type,
      belowPr: sql<boolean>`exists (select 1 from ${threads} as ancestor where ancestor.id = any(${threads.path}) and ancestor.type = 'pr')`,
    })
    .from(threads)
    .innerJoin(channels, eq(threads.channelId, channels.id))
    .innerJoin(projects, eq(channels.projectId, projects.id))
    .leftJoin(
      repositoryGrants,
      and(
        eq(repositoryGrants.projectId, projects.id),
        eq(repositoryGrants.memberId, ctx.actor.memberId),
      ),
    )
    .leftJoin(projectIssues, eq(threads.id, projectIssues.threadId))
    .leftJoin(
      projectMembers,
      and(
        eq(projectMembers.projectId, projects.id),
        eq(projectMembers.userId, ctx.actor.memberId),
      ),
    )
    .where(
      and(
        inArray(threads.id, ids),
        inArray(channels.type, ["project", "file"]),
      ),
    );
  const issueByThread = new Map(issueRows.map((item) => [item.id, item]));
  const follows = await ctx.db
    .select()
    .from(threadFollows)
    .where(
      and(
        eq(threadFollows.userId, ctx.actor.memberId),
        inArray(threadFollows.threadId, branchIds),
      ),
    );
  const saved = await ctx.db
    .select()
    .from(savedThreads)
    .where(
      and(
        eq(savedThreads.userId, ctx.actor.memberId),
        inArray(savedThreads.threadId, ids),
      ),
    );
  const mentions = await readableFileMentions(
    ctx,
    rows.filter((row) => !row.deletedAt),
  );
  const teamMentions = await ctx.db
    .select()
    .from(threadTeamMentions)
    .where(inArray(threadTeamMentions.threadId, ids));
  // A page may contain many cards for the same original or channel. Batch
  // the post lookup, then authorize and label each distinct source room once.
  const originalIds = [
    ...new Set(
      visibleRows.flatMap((row) =>
        row.sourceThreadId && !access?.hidden(row.sourceThreadId)
          ? [row.sourceThreadId]
          : [],
      ),
    ),
  ];
  const originals = originalIds.length
    ? await ctx.db
        .select({ post: threads, type: channels.type })
        .from(threads)
        .innerJoin(channels, eq(channels.id, threads.channelId))
        .where(
          and(
            inArray(threads.id, originalIds),
            visiblePost(ctx.actor.memberId),
            sharedBranch(filter?.excludePrivateThreads),
          ),
        )
    : [];
  const byId = new Map(originals.map((record) => [record.post.id, record]));
  const locations = new Map<string, string>();
  for (const id of new Set(originals.map((row) => row.post.channelId))) {
    const channel = await visibleChannel(ctx.db, ctx.actor, id);
    if (channel) locations.set(id, (await channelView(ctx, channel)).name);
  }
  const cloudAgentAuthor = await cloudAgentAuthors(ctx, [
    ...rows.map((row) => row.authorCloudAgentId),
    ...originals.map(({ post }) => post.authorCloudAgentId),
    ...replies.flatMap(({ authors }) =>
      (authors ?? []).map(({ cloudAgentId }) => cloudAgentId),
    ),
  ]);
  const results = [];
  for (const row of rows) {
    const originalRecord =
      row.sourceThreadId && !row.deletedAt
        ? byId.get(row.sourceThreadId)
        : undefined;
    const original = originalRecord?.post;
    const source =
      original && locations.has(original.channelId) ? original : null;
    if (!row.deletedAt) access?.record(row.id, row.body);
    if (source && !source.deletedAt) access?.record(source.id, source.body);
    const sourceAuthor = source
      ? cloudAgentAuthor(source.authorCloudAgentId, source.authorAgent)
      : null;
    const location = source ? (locations.get(source.channelId) ?? "") : "";
    const closest = [...row.path, row.id].findLast((id) =>
      follows.some((f) => f.threadId === id),
    );
    const bookmark = saved.find((item) => item.threadId === row.id);
    const savedState = bookmark
      ? bookmark.completed
        ? ("completed" as const)
        : ("saved" as const)
      : null;
    const designation = issueByThread.get(row.id);
    const times = postTimes(row);
    const replyActivity = replyByThread.get(row.id);
    const selected = mentions.get(row.id);
    const teams = row.deletedAt
      ? []
      : teamMentions
          .filter((team) => team.threadId === row.id)
          .map(({ organization, slug }) => ({ organization, slug }));
    results.push({
      ...(row.dataReviewRdbId && { dataReviewDiscussion: true as const }),
      linkCounts: counts.get(row.id) ?? {
        issues: 0,
        draftPullRequests: 0,
        openPullRequests: 0,
        mergedPullRequests: 0,
      },
      ...(selected && {
        file_mentions: selected.map(({ project, ...entry }) => entry),
      }),
      ...(teams.length > 0 && { teamMentions: teams }),
      isIssue: !!designation?.issueId,
      canCreateIssue:
        !!designation?.member &&
        designation.access === "granted" &&
        !designation.issueId &&
        !designation.archived &&
        !designation.channelArchived &&
        !designation.belowPr &&
        row.type === "thread" &&
        (!row.sourceThreadId ||
          (designation.channelType === "project" &&
            originalRecord != null &&
            isDataChannel(originalRecord.type))) &&
        !row.deletedAt &&
        (!row.isPrivate || row.authorId === ctx.actor.memberId),
      savedState,
      isFollowing: follows.some((f) => f.threadId === closest && f.following),
      ...row,
      ...(access?.hidden(row.parentThreadId) && { parentThreadId: null }),
      ...(access?.hidden(row.rootId) && { rootId: row.id }),
      ...cloudAgentAuthor(row.authorCloudAgentId, row.authorAgent),
      ...anchors.get(row.id),
      viaPlugin: sources.get(row.id)?.displayName ?? null,
      createdAt: new Date(times.posted_at).toISOString(),
      publishedAt: row.publishedAt
        ? new Date(row.publishedAt).toISOString()
        : null,
      editedAt: times.updated_at
        ? new Date(times.updated_at).toISOString()
        : null,
      shared: !!row.sourceThreadId,
      sourceDeleted: !!source?.deletedAt,
      source:
        source && !source.deletedAt
          ? {
              id: source.id,
              channelId: source.channelId,
              body: source.body,
              location,
              postedAt: new Date(
                source.publishedAt ?? source.createdAt,
              ).toISOString(),
              authorAgent: source.authorAgent,
              authorCloudAgent: null,
              ...sourceAuthor,
              authorId: source.authorId,
              githubAuthor: source.githubAuthor,
            }
          : null,
      replyCount: replyActivity?.total ?? 0,
      ...((filter?.excludePrivateThreads || filter?.excludeRunEvents) && {
        lastReplyAt: replyActivity?.latest ?? null,
      }),
      replyAuthorIds: replyActivity?.authorIds ?? [],
      replyAuthors: (replyActivity?.authors ?? []).map(
        ({ authorId, cloudAgentId, githubAuthor, alias }) => ({
          authorId,
          githubAuthor,
          ...cloudAgentAuthor(cloudAgentId, alias),
        }),
      ),
      shareCount: shares.find((r) => r.id === row.id)?.total ?? 0,
      reactions: reactions(row.id),
    });
  }
  const states = await bodyAttachmentStates(ctx, [
    ...visibleRows,
    ...results.flatMap((row) => (row.source ? [row.source] : [])),
  ]);
  return results.map((row) => ({
    ...row,
    ...(states.has(row.id) && { attachmentStates: states.get(row.id) }),
    source:
      row.source && states.has(row.source.id)
        ? { ...row.source, attachmentStates: states.get(row.source.id) }
        : row.source,
  }));
}
export async function threadView(ctx: CommandContext, row: Thread) {
  const [view] = await threadViews(ctx, [row]);
  if (!view) throw new Error("Missing thread view.");
  return view;
}
