import { user } from "@work-system/db/schema/account";
import {
  channels,
  threads,
  transcriptTurns,
} from "@work-system/db/schema/conversations";
import { dataOnlyPulls } from "@work-system/db/schema/data-pulls";
import {
  projectIssues,
  projectPulls,
  projects,
} from "@work-system/db/schema/projects";
import { firstLine } from "@work-system/markdown/first-line";
import {
  type searchCommands,
  searchPageSize,
} from "@work-system/protocol/search";
import {
  and,
  asc,
  count,
  desc,
  eq,
  inArray,
  isNotNull,
  isNull,
  ne,
  notInArray,
  or,
  sql,
} from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import type { z } from "zod";
import {
  conversationAddressHintPattern,
  rewriteConversationLinksForPreview,
  stripConversationLinks,
} from "../../agent-private-links.ts";
import { delegatedRead } from "../../delegated-posts.ts";
import type { CommandContext } from "../../registry.ts";
import { visiblePost } from "../conversations/access.ts";
import { cloudAgentAuthors } from "../conversations/cloud-agent-access.ts";
import { channelLocationTarget } from "../conversations/location.ts";
import {
  transcriptionReceipt,
  transcriptionViews,
} from "../conversations/transcript-views.ts";
import { rowAnchorViews } from "../structured-data/table-comments.ts";
import {
  cappedCount,
  searchLocation,
  visibleSearchChannels,
} from "./channels.ts";
import {
  contains,
  excerpt,
  fieldsMatchQuery,
  markdownText,
  matchFields,
  plainMarkdownText,
  textContains,
} from "./text.ts";

type Input = z.output<typeof searchCommands.threads.input>;
type Output = z.output<typeof searchCommands.threads.output>;

const dateInterval = {
  week: sql`interval '7 days'`,
  month: sql`interval '1 month'`,
  year: sql`interval '1 year'`,
};

export async function findThreads(
  input: Input,
  ctx: CommandContext,
): Promise<Output> {
  const { query, channel, project, author, type, date, sort, offset } = input;
  const rooms = await visibleSearchChannels(
    ctx,
    and(
      channel ? eq(channels.id, channel) : undefined,
      project ? eq(channels.projectId, project) : undefined,
    ),
  );
  if (!rooms.length)
    return { results: [], nextOffset: null, ...cappedCount(0) };

  const parent = alias(threads, "search_parent");
  const postingTime = sql<string>`coalesce(${threads.publishedAt}, ${threads.createdAt})`;
  const issueIdentifier = sql<string | null>`
    case when ${projectIssues.number} is not null then
      ${projects.identifier} || '-' || lpad(${projectIssues.number}::text, greatest(3, length(${projectIssues.number}::text)), '0')
    end
  `;
  const searchable = ctx.db.$with("searchable_threads").as(
    ctx.db
      .select({
        id: threads.id,
        authorId: threads.authorId,
        githubAuthor: threads.githubAuthor,
        authorName:
          sql<string>`coalesce(${user.name}, ${threads.githubAuthor}->>'login', 'Unknown author')`.as(
            "search_author",
          ),
        authorAgent: threads.authorAgent,
        agentPostKind: threads.agentPostKind,
        authorCloudAgentId: threads.authorCloudAgentId,
        channelId: threads.channelId,
        isPrivate: sql<boolean>`(
          ${threads.isPrivate} or exists (
            select 1 from ${threads} ancestor
            where ancestor.id = any(${threads.path}) and ancestor.is_private
          )
        )`.as("search_private"),
        createdAt: threads.createdAt,
        publishedAt: threads.publishedAt,
        parentId: threads.parentThreadId,
        parentAgentPostKind: sql<string | null>`${parent.agentPostKind}`.as(
          "search_parent_agent_post_kind",
        ),
        rawParentBody: sql<string | null>`${parent.body}`.as(
          "search_raw_parent_body",
        ),
        parentLine:
          sql<string>`split_part(${markdownText(parent.body)}, chr(10), 1)`.as(
            "search_parent_line",
          ),
        rawBody: threads.body,
        body: markdownText(threads.body).as("search_body"),
        issueId: issueIdentifier.as("search_issue_id"),
        issueTitle: sql<string | null>`${projectIssues.title}`.as(
          "search_issue_title",
        ),
        pullTitle: sql<
          string | null
        >`coalesce(${projectPulls.title}, ${dataOnlyPulls.title})`.as(
          "search_pull_title",
        ),
        pullState: sql<
          typeof projectPulls.$inferSelect.state | null
        >`coalesce(${projectPulls.state}, ${dataOnlyPulls.state})`.as(
          "search_pull_state",
        ),
        projectName: sql<string | null>`${projects.name}`.as(
          "search_project_name",
        ),
        time: postingTime.as("search_time"),
      })
      .from(threads)
      .innerJoin(channels, eq(channels.id, threads.channelId))
      .leftJoin(user, eq(user.id, threads.authorId))
      .leftJoin(transcriptTurns, eq(transcriptTurns.threadId, threads.id))
      .leftJoin(projects, eq(projects.id, channels.projectId))
      .leftJoin(projectIssues, eq(projectIssues.threadId, threads.id))
      .leftJoin(projectPulls, eq(projectPulls.threadId, threads.id))
      .leftJoin(dataOnlyPulls, eq(dataOnlyPulls.threadId, threads.id))
      .leftJoin(
        parent,
        and(
          eq(parent.id, threads.parentThreadId),
          eq(parent.channelId, threads.channelId),
          isNull(parent.deletedAt),
        ),
      )
      .where(
        and(
          inArray(
            threads.channelId,
            rooms.map((room) => room.id),
          ),
          visiblePost(ctx.actor.memberId),
          ctx.pluginPosts,
          isNull(threads.deletedAt),
          ne(threads.type, "activity"),
          // Match a spoken line only to its explicitly linked speaker.
          // The post owner and the original receipt stay with the recorder.
          author
            ? or(
                and(
                  isNull(transcriptTurns.threadId),
                  eq(threads.authorId, author),
                ),
                eq(transcriptTurns.memberId, author),
              )
            : undefined,
          type === "top_level" ? isNull(threads.parentThreadId) : undefined,
          type === "issue" ? isNotNull(projectIssues.threadId) : undefined,
          type === "pr" ? eq(threads.type, "pr") : undefined,
          date === "any"
            ? undefined
            : sql`${postingTime} >= current_timestamp - ${dateInterval[date]}`,
        ),
      ),
  );
  const fields = [
    searchable.body,
    searchable.issueId,
    searchable.issueTitle,
    searchable.pullTitle,
  ];
  const matching = ctx.db.$with("matching_threads").as(
    ctx.db
      .select()
      .from(searchable)
      .where(
        and(
          matchFields(query, fields),
          input.excludePrivateThreads
            ? eq(searchable.isPrivate, false)
            : undefined,
        ),
      ),
  );
  const orderedFields = [
    matching.body,
    matching.issueId,
    matching.issueTitle,
    matching.pullTitle,
  ];
  const phrase = query.replaceAll('"', "");
  // 01 T-10·D-45, 05 SR-03: exclude conversation link labels from matching and
  // relevance ranking without altering stored post text.
  const hinted = await ctx.db
    .with(searchable, matching)
    .select({
      id: matching.id,
      rawBody: matching.rawBody,
      issueId: matching.issueId,
      issueTitle: matching.issueTitle,
      pullTitle: matching.pullTitle,
    })
    .from(matching)
    .where(sql`${matching.rawBody} ~* ${conversationAddressHintPattern}`);
  const excludedIds: string[] = [];
  const demotedIds: string[] = [];
  for (const row of hinted) {
    const stripped = stripConversationLinks(row.rawBody);
    if (stripped === null) continue;
    const searchBody = plainMarkdownText(stripped);
    const candidateFields = [
      searchBody,
      row.issueId,
      row.issueTitle,
      row.pullTitle,
    ];
    if (!fieldsMatchQuery(query, candidateFields)) {
      excludedIds.push(row.id);
      continue;
    }
    if (
      sort === "relevance" &&
      (row.issueId ?? "").toLowerCase() !== phrase.toLowerCase() &&
      !candidateFields.some((value) => textContains(value, phrase))
    ) {
      demotedIds.push(row.id);
    }
  }
  // Remove protected hits before computing ranks, counts and offsets. A
  // filtered snippet alone still exposes a match through search totals.
  const access = delegatedRead(ctx);
  if (access) {
    const candidates = await ctx.db
      .with(searchable, matching)
      .select({ id: matching.id })
      .from(matching)
      .where(
        or(
          eq(matching.agentPostKind, "answer"),
          isNotNull(matching.authorAgent),
          isNotNull(matching.authorCloudAgentId),
        ),
      );
    const ids = candidates.map((row) => row.id);
    await access.check(ids);
    excludedIds.push(...ids.filter((id) => access.hidden(id)));
  }
  const excluded = excludedIds.length
    ? notInArray(matching.id, excludedIds)
    : undefined;
  const rank = sql`case
    when lower(${matching.issueId}) = lower(${phrase}) then 0
    when ${demotedIds.length ? sql`${notInArray(matching.id, demotedIds)} and ` : sql``}${or(...orderedFields.map((value) => contains(value, phrase)))} then 1
    else 2 end`;
  const byTime = sort === "oldest" ? asc : desc;
  const sample = ctx.db
    .select({ id: matching.id })
    .from(matching)
    .where(excluded)
    .limit(101)
    .as("search_count_sample");
  const [rows, totals] = await Promise.all([
    ctx.db
      .with(searchable, matching)
      .select()
      .from(matching)
      .where(excluded)
      .orderBy(
        ...(sort === "relevance" ? [asc(rank)] : []),
        byTime(matching.time),
        byTime(matching.id),
      )
      .limit(searchPageSize + 1)
      .offset(offset),
    ctx.db.with(searchable, matching).select({ total: count() }).from(sample),
  ]);

  const page = rows.slice(0, searchPageSize);
  await access?.check(
    page.flatMap((row) => (row.parentId ? [row.parentId] : [])),
  );
  const previewSources: string[] = [];
  for (const result of page) {
    previewSources.push(result.rawBody);
    if (access?.hidden(result.parentId)) {
      result.parentId = null;
      result.rawParentBody = null;
    }
    if (result.rawParentBody !== null)
      previewSources.push(result.rawParentBody);
  }
  // 01 T-10·D-45, 05 SR-07: replace inaccessible or missing conversation link
  // labels with "Private conversation" in excerpts and parent first lines.
  const rewrittenPreviews = await rewriteConversationLinksForPreview(
    ctx,
    previewSources,
  );
  const roomsById = new Map(rooms.map((room) => [room.id, room]));
  const cloudAgentAuthor = await cloudAgentAuthors(
    ctx,
    page.map((result) => result.authorCloudAgentId),
  );
  const anchors = await rowAnchorViews(
    ctx,
    page.map((result) => ({ id: result.id, channelId: result.channelId })),
  );
  const transcripts = await transcriptionViews(
    ctx,
    page.map((row) => row.id),
    "search",
  );
  const descriptions = new Map<string, Promise<string>>();
  const targets = new Map<string, ReturnType<typeof channelLocationTarget>>();
  const results: Output["results"] = [];
  for (const result of page) {
    const room = roomsById.get(result.channelId);
    if (!room) continue;
    let label = descriptions.get(room.id);
    if (!label) {
      label = searchLocation(ctx, room, result.projectName);
      descriptions.set(room.id, label);
    }
    let target = targets.get(room.id);
    if (!target) {
      target = channelLocationTarget(ctx, room);
      targets.set(room.id, target);
    }
    const anchor = anchors.get(result.id);
    const rewrittenBody = rewrittenPreviews.get(result.rawBody);
    const displayBody =
      rewrittenBody !== undefined
        ? plainMarkdownText(rewrittenBody)
        : result.body;
    const rewrittenParent =
      result.rawParentBody !== null
        ? rewrittenPreviews.get(result.rawParentBody)
        : undefined;
    const parentFirstLine =
      rewrittenParent !== undefined
        ? firstLine(rewrittenParent, undefined, Number.POSITIVE_INFINITY) ||
          "Deleted thread"
        : result.parentLine.trim() || "Deleted thread";
    access?.record(result.id, result.rawBody);
    if (result.rawParentBody !== null)
      access?.record(result.parentId, result.rawParentBody);
    const preview = excerpt(
      displayBody,
      [result.issueId, result.issueTitle, result.pullTitle],
      query,
    );
    const transcription = transcripts.get(result.id);
    // A tag or a private conversation label stripped from the preview must
    // not reappear through the transcript metadata of the search hit.
    if (transcription?.turn) {
      transcription.turn.text = preview.snippet || transcriptionReceipt;
      // The topic title is also the parent post. A masked parent line must
      // not be recoverable through the duplicate title on a speech hit.
      if (!result.parentId || rewrittenParent !== undefined)
        transcription.turn.topicTitle = undefined;
    }
    results.push({
      id: result.id,
      ...(transcription && { transcription }),
      authorId: result.authorId,
      githubAuthor: result.authorId ? null : result.githubAuthor,
      authorName: result.authorName,
      ...cloudAgentAuthor(result.authorCloudAgentId, result.authorAgent),
      channelId: room.id,
      ...(result.agentPostKind === "thread" &&
        !result.rawBody.trim() && { bodyPending: true }),
      channelType: room.type,
      location: await label,
      locationTarget: await target,
      ...(anchor && {
        row_anchor: anchor.row_anchor,
        ...(anchor.row_deleted !== undefined && {
          row_deleted: anchor.row_deleted,
        }),
      }),
      isPrivate: result.isPrivate,
      publishedAt: result.publishedAt
        ? new Date(result.publishedAt).toISOString()
        : null,
      createdAt: new Date(result.publishedAt ?? result.createdAt).toISOString(),
      parent: result.parentId
        ? {
            id: result.parentId,
            firstLine: parentFirstLine,
            ...(result.parentAgentPostKind === "thread" &&
              result.rawParentBody !== null &&
              !result.rawParentBody.trim() && { bodyPending: true }),
          }
        : null,
      issue:
        result.issueId && result.issueTitle
          ? { identifier: result.issueId, title: result.issueTitle }
          : null,
      pull:
        result.pullTitle && result.pullState
          ? {
              title: result.pullTitle,
              state:
                result.pullState === "files_merged" ? "open" : result.pullState,
            }
          : null,
      ...preview,
    });
  }
  return {
    results,
    nextOffset: rows.length > searchPageSize ? offset + searchPageSize : null,
    ...cappedCount(totals[0]?.total ?? 0),
  };
}
