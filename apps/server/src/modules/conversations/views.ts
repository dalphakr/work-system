import {
  channels,
  savedThreads,
  threadFollows,
  threads,
  threadTeamMentions,
  transcriptPosts,
  transcriptTurns,
} from "@work-system/db/schema/conversations";
import {
  projectIssues,
  projectMembers,
  projects,
  repositoryGrants,
} from "@work-system/db/schema/projects";
import { isDataChannel } from "@work-system/protocol/data-channels";
import type { TranscriptionSpeaker } from "@work-system/protocol/transcriptions";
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
import { projectLinks } from "../context/excerpt-links.ts";
import { threadPluginOrigins } from "../plugins/thread-origins.ts";
import { threadLinkCounts } from "../projects/thread-link-counts.ts";
import { rowAnchorViews } from "../structured-data/table-comments.ts";
import {
  channelView,
  missing,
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
import {
  failedTranscriptModels,
  transcriptionViews,
} from "./transcript-views.ts";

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
  let visibleRows = rows.filter((row) => !row.deletedAt);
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
  // Local answers share the member's ID. Only an explicit answer gets its
  // own identity: prompts and posts made through tools can carry a name too.
  const localAnswerName = sql<string | null>`case
    when ${threads.agentPostKind} = 'answer' and ${threads.authorCloudAgentId} is null
    then coalesce(nullif(trim(${threads.authorAgent}), ''), 'Agent') end`;
  const repliers = ctx.db
    .select({
      parentId: threads.parentThreadId,
      // A guest has no account. Group by local speaker ID, never by name.
      authorId: sql<string | null>`case when ${transcriptTurns.threadId} is null
        then ${threads.authorId} else ${transcriptTurns.memberId} end`.as(
        "reply_author_id",
      ),
      speaker:
        sql<TranscriptionSpeaker | null>`case when ${transcriptTurns.speakerId} is not null then
        jsonb_strip_nulls(jsonb_build_object('id', ${transcriptTurns.speakerId}, 'name', ${transcriptTurns.speakerName}, 'memberId', ${transcriptTurns.memberId}))
        end`.as("reply_speaker"),
      cloudAgentId: threads.authorCloudAgentId,
      githubAuthor: sql<Thread["githubAuthor"]>`(array_agg(
        ${threads.githubAuthor} order by coalesce(${threads.publishedAt}, ${threads.createdAt}) desc, ${threads.id} desc
      ))[1]`.as("reply_github_author"),
      localAnswerName: localAnswerName.as("reply_local_answer_name"),
      cloudAlias: sql<string | null>`(array_agg(${threads.authorAgent} order by
        coalesce(${threads.publishedAt}, ${threads.createdAt}) desc, ${threads.id} desc)
        filter (where ${threads.authorCloudAgentId} is not null))[1]`.as(
        "reply_cloud_alias",
      ),
      latest:
        sql`max(coalesce(${threads.publishedAt}, ${threads.createdAt}))`.as(
          "latest_reply",
        ),
      total: count().as("reply_total"),
    })
    .from(threads)
    .leftJoin(transcriptTurns, eq(transcriptTurns.threadId, threads.id))
    .where(
      and(
        inArray(threads.parentThreadId, ids),
        allowed,
        ctx.pluginPosts,
        visiblePost(ctx.actor.memberId),
        sharedBranch(filter?.excludePrivateThreads),
        isNull(threads.deletedAt),
        ne(threads.type, "activity"),
      ),
    )
    .groupBy(
      threads.parentThreadId,
      threads.authorId,
      transcriptTurns.speakerId,
      transcriptTurns.memberId,
      transcriptTurns.speakerName,
      sql`(${transcriptTurns.threadId} is null)`,
      threads.authorCloudAgentId,
      localAnswerName,
      sql`${threads.githubAuthor}->>'id'`,
    )
    .as("visible_repliers");
  const ranked = ctx.db
    .select({
      parentId: repliers.parentId,
      authorId: repliers.authorId,
      speaker: repliers.speaker,
      cloudAgentId: repliers.cloudAgentId,
      githubAuthor: repliers.githubAuthor,
      localAnswerName: repliers.localAnswerName,
      cloudAlias: repliers.cloudAlias,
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
    localAnswerName: string | null;
    cloudAlias: string | null;
    speaker: TranscriptionSpeaker | null;
  };
  const replyFields = {
    latest: sql<string>`max(${ranked.latest})`.mapWith(threads.createdAt),
    total: sql<number>`sum(${ranked.total})`.mapWith(Number),
    authorIds: sql<string[]>`array_to_json((array_agg(${ranked.authorId}
        order by ${ranked.latest} desc, ${ranked.authorId})
        filter (where ${ranked.authorId} is not null and ${ranked.memberRank} = 1))[1:3])`,
    authors: sql<ReplyAuthor[]>`array_to_json((array_agg(json_build_object(
        'authorId', ${ranked.authorId}, 'speaker', ${ranked.speaker}, 'cloudAgentId', ${ranked.cloudAgentId},
        'githubAuthor', ${ranked.githubAuthor}, 'localAnswerName', ${ranked.localAnswerName},
        'cloudAlias', ${ranked.cloudAlias}
      ) order by ${ranked.latest} desc, ${ranked.authorId}, ${ranked.cloudAgentId},
        ${ranked.localAnswerName}, ${ranked.githubAuthor}, ${ranked.speaker})
        filter (where ${ranked.authorId} is not null or ${ranked.speaker} is not null
          or ${ranked.githubAuthor} is not null))[1:3])`,
  };
  const replies = await ctx.db
    .select({ id: ranked.parentId, ...replyFields })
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
        ctx.pluginPosts,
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
            ctx.pluginPosts,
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
  const transcripts = await transcriptionViews(ctx, [
    ...visibleRows.map((post) => post.id),
    ...originals.flatMap(({ post }) =>
      locations.has(post.channelId) && !post.deletedAt ? [post.id] : [],
    ),
  ]);
  // Under READ COMMITTED, completion can land between the page, the
  // reply aggregate and the receipt. Publication advances the root and
  // receipt revisions together. Refresh only roots that crossed that boundary.
  const changed = new Set<string>();
  function checkRoot(row: Thread) {
    const receipt = transcripts.get(row.id);
    if (
      receipt?.status === "ready" &&
      receipt.rootId === row.id &&
      row.syncRevision < receipt.revision
    )
      changed.add(row.id);
  }
  if (transcripts.size) {
    for (const row of visibleRows) checkRoot(row);
    for (const { post } of originals) checkRoot(post);
  }
  if (changed.size) {
    const roots = [...changed];
    const current = await ctx.db
      .select({
        id: threads.id,
        body: threads.body,
        syncRevision: threads.syncRevision,
        ...replyFields,
      })
      .from(threads)
      .innerJoin(transcriptPosts, eq(transcriptPosts.rootId, threads.id))
      .leftJoin(
        ranked,
        and(eq(ranked.parentId, threads.id), inArray(ranked.parentId, roots)),
      )
      .where(
        and(
          inArray(threads.id, roots),
          eq(transcriptPosts.status, "ready"),
          eq(threads.isPrivate, transcriptPosts.isPrivate),
          isNull(threads.deletedAt),
          visiblePost(ctx.actor.memberId),
          sharedBranch(filter?.excludePrivateThreads),
          ctx.pluginPosts,
          access?.condition(),
        ),
      )
      .groupBy(threads.id);
    if (current.length !== roots.length) missing();
    const fresh = new Map(current.map((r) => [r.id, r]));
    for (const row of current) replyByThread.set(row.id, row);
    const refresh = (row: Thread) => {
      const updated = fresh.get(row.id);
      return updated
        ? { ...row, body: updated.body, syncRevision: updated.syncRevision }
        : row;
    };
    rows = rows.map(refresh);
    visibleRows = rows.filter((row) => !row.deletedAt);
    for (const record of originals) record.post = refresh(record.post);
  }
  const cloudAgentAuthor = await cloudAgentAuthors(ctx, [
    ...rows.map((row) => row.authorCloudAgentId),
    ...originals.map(({ post }) => post.authorCloudAgentId),
    ...(changed.size ? [...replyByThread.values()] : replies).flatMap(
      ({ authors }) => (authors ?? []).map(({ cloudAgentId }) => cloudAgentId),
    ),
  ]);
  const failures = await failedTranscriptModels(ctx, visibleRows, transcripts);
  // A plugin's range can be narrower than the signed-in member's. Use
  // the same batch of authorized link targets for posts and shared sources.
  const shown = ctx.pluginPosts
    ? await projectLinks(ctx, [
        ...visibleRows.map((row) => row.body),
        ...originals.flatMap(({ post }) =>
          !post.deletedAt && locations.has(post.channelId) ? [post.body] : [],
        ),
      ])
    : undefined;
  if (shown) {
    for (const post of transcripts.values()) {
      if (post?.turn) post.turn.text = shown(post.turn.text).text;
    }
  }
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
        !transcripts.has(row.id) &&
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
      body: shown ? shown(row.body).text : row.body,
      ...(transcripts.has(row.id) && {
        transcription: failures.get(row.id) ?? transcripts.get(row.id),
      }),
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
              ...(transcripts.has(source.id) && {
                transcription: transcripts.get(source.id),
              }),
              channelId: source.channelId,
              body: shown ? shown(source.body).text : source.body,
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
      replyAuthors: (replyActivity?.authors ?? []).map((author) => ({
        authorId: author.authorId,
        ...(author.speaker && { speaker: author.speaker }),
        githubAuthor: author.githubAuthor,
        ...(author.localAnswerName !== null && {
          agentPostKind: "answer" as const,
        }),
        ...cloudAgentAuthor(
          author.cloudAgentId,
          author.localAnswerName ?? author.cloudAlias,
        ),
      })),
      shareCount: shares.find((r) => r.id === row.id)?.total ?? 0,
      reactions: reactions(row.id),
    });
  }
  const states = await bodyAttachmentStates(ctx, [
    ...visibleRows.filter((row) => !transcripts.has(row.id)),
    ...results.flatMap((row) =>
      row.source && !transcripts.has(row.source.id) ? [row.source] : [],
    ),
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
