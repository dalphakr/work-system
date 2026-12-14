import { members, user } from "@work-system/db/schema/account";
import { channels, threads } from "@work-system/db/schema/conversations";
import {
  dataOnlyPulls,
  dataPullHistory,
  dataPullReviewRequests,
  dataPullReviews,
  dataPullUploads,
} from "@work-system/db/schema/data-pulls";
import {
  projectIssues,
  projectMembers,
  projectPulls,
  projects,
} from "@work-system/db/schema/projects";
import {
  type HomeDataPull,
  issueIdentifier,
  reviewerGroup,
  submittedPeople,
} from "@work-system/protocol/projects";
import {
  and,
  asc,
  eq,
  getTableColumns,
  inArray,
  isNull,
  type SQLWrapper,
  sql,
} from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import type { CommandContext } from "../../registry.ts";
import { visiblePost } from "../conversations/access.ts";
import { cloudAgentAuthors } from "../conversations/cloud-agent-access.ts";
import { readableBuiltin } from "../structured-data/builtin-access.ts";
import { dataReviewState } from "./data-pull-review-state.ts";

const activityAt = sql<string>`coalesce(${threads.publishedAt}, ${threads.createdAt})`;

// A Work System review is public independently of its data anchors (DR-20/21).
export function publicDataReviewBy(pullId: SQLWrapper, memberId: string) {
  return sql`exists (
    select 1 from ${dataPullReviews} r
    join ${threads} as review on review.id = r.thread_id
    where r.pull_id = ${pullId} and review.parent_thread_id = ${pullId}
      and review.author_id = ${memberId} and review.author_cloud_agent_id is null
      and not review.is_private and review.deleted_at is null and review.data_review_rdb_id is null
  )`;
}

export async function latestPullComments(ctx: CommandContext, ids: string[]) {
  if (!ids.length) return {};
  const rows = await ctx.db
    .select({
      pullId: threads.parentThreadId,
      at: sql<string>`max(${activityAt})::text`,
    })
    .from(threads)
    .where(
      and(
        inArray(threads.parentThreadId, ids),
        eq(threads.isPrivate, false),
        isNull(threads.deletedAt),
        visiblePost(ctx.actor.memberId),
      ),
    )
    .groupBy(threads.parentThreadId);
  return Object.fromEntries(rows.map((row) => [row.pullId, row.at]));
}

export async function homeDataPulls(
  ctx: CommandContext,
  section: "created" | "toReview",
): Promise<HomeDataPull[]> {
  const { workspaceId, memberId } = ctx.actor;
  const issue = alias(threads, "review_issue");
  const ownRequest = sql<boolean>`exists (
    select 1 from ${dataPullReviewRequests} r where r.pull_id = ${dataOnlyPulls.threadId}
      and r.member_id = ${memberId} and r.ended_at is null
  )`;
  const rows = await ctx.db
    .select({
      pull: getTableColumns(dataOnlyPulls),
      thread: getTableColumns(threads),
      project: {
        id: projects.id,
        prefix: projects.identifier,
        role: projectMembers.role,
        archived: projects.archived,
      },
      channel: { id: channels.id, archived: channels.archived },
      issueTitle: projectIssues.title,
      issueNumber: projectIssues.number,
      requested: ownRequest,
      activityAt: sql<string>`greatest(
        ${activityAt}, ${dataOnlyPulls.stateChangedAt},
        (select max(h.created_at) from ${dataPullHistory} h where h.pull_id = ${dataOnlyPulls.threadId}),
        (select max(u.created_at) from ${dataPullUploads} u where u.pull_id = ${dataOnlyPulls.threadId}),
        (select max(greatest(r.requested_at, case when r.removed_by is not null then r.ended_at end))
          from ${dataPullReviewRequests} r where r.pull_id = ${dataOnlyPulls.threadId})
      )::text`,
    })
    .from(dataOnlyPulls)
    .innerJoin(threads, eq(threads.id, dataOnlyPulls.threadId))
    .innerJoin(projectIssues, eq(projectIssues.threadId, dataOnlyPulls.issueId))
    .innerJoin(issue, eq(issue.id, projectIssues.threadId))
    .innerJoin(projects, eq(projects.id, projectIssues.projectId))
    .innerJoin(
      channels,
      and(
        eq(channels.id, threads.channelId),
        eq(channels.workspaceId, workspaceId),
        eq(channels.projectId, projects.id),
      ),
    )
    .innerJoin(
      projectMembers,
      and(
        eq(projectMembers.projectId, projects.id),
        eq(projectMembers.userId, memberId),
      ),
    )
    .leftJoin(projectPulls, eq(projectPulls.threadId, dataOnlyPulls.threadId))
    .where(
      and(
        eq(projects.workspaceId, workspaceId),
        eq(projects.archived, false),
        isNull(projectPulls.threadId),
        eq(threads.type, "pr"),
        eq(threads.parentThreadId, issue.id),
        eq(threads.channelId, issue.channelId),
        isNull(issue.deletedAt),
        isNull(threads.deletedAt),
        eq(threads.isPrivate, false),
        visiblePost(memberId),
        section === "created"
          ? eq(threads.authorId, memberId)
          : and(
              eq(dataOnlyPulls.state, "open"),
              sql`${threads.authorId} is distinct from ${memberId} and (
                ${ownRequest} or ${publicDataReviewBy(dataOnlyPulls.threadId, memberId)}
              )`,
            ),
      ),
    );
  if (!rows.length) return [];

  const recent = rows.filter(({ pull, activityAt }) => {
    if (pull.state !== "closed" && pull.state !== "merged") return true;
    const endedAt = pull.stateChangedAt ?? activityAt;
    return Date.parse(endedAt) >= Date.now() - 14 * 86400000;
  });
  const comments = await latestPullComments(
    ctx,
    recent.map(({ pull }) => pull.threadId),
  );
  const statuses = await dataPullStatuses(ctx, recent);
  return recent.flatMap((row) => {
    const { pull, project, thread } = row;
    const status = statuses.get(pull.threadId);
    if (!status) return [];
    const commentAt = comments[pull.threadId];
    return [
      {
        threadId: pull.threadId,
        issueId: pull.issueId,
        issueIdentifier: issueIdentifier(project.prefix, row.issueNumber),
        issueTitle: row.issueTitle,
        authorId: thread.authorId,
        ...status,
        // The reader adds the data lines of this version, as in the header.
        ...(pull.state === "open" && { dataVersion: pull.version }),
        requested: row.requested,
        activityAt:
          commentAt && Date.parse(commentAt) > Date.parse(row.activityAt)
            ? commentAt
            : row.activityAt,
      },
    ];
  });
}

type DataPullStatusRow = {
  pull: typeof dataOnlyPulls.$inferSelect;
  thread: typeof threads.$inferSelect;
  project: { id: string; role: string | null; archived: boolean };
  channel: { id: string; archived: boolean };
};

/**
 * The status and reviewer group of data-only pull requests, the same in
 * Reviews and in an Issue's replies (03 PT-02, PT-03, PT-08 with 08 DR-12).
 */
export async function dataPullStatuses(
  ctx: CommandContext,
  rows: DataPullStatusRow[],
) {
  const { workspaceId, memberId } = ctx.actor;
  const statuses = new Map<string, Pick<HomeDataPull, "state" | "reviewers">>();
  if (!rows.length) return statuses;
  const ids = rows.map(({ pull }) => pull.threadId);
  const reviews = await ctx.db
    .select({
      pullId: dataPullReviews.pullId,
      authorId: threads.authorId,
      name: user.name,
      avatarSrc: user.image,
      authorCloudAgentId: threads.authorCloudAgentId,
      storedAgent: threads.authorAgent,
      verdict: dataPullReviews.verdict,
      createdAt: activityAt,
    })
    .from(dataPullReviews)
    .innerJoin(threads, eq(threads.id, dataPullReviews.threadId))
    .leftJoin(members, eq(members.id, threads.authorId))
    .leftJoin(user, eq(user.id, members.id))
    .where(
      and(
        inArray(dataPullReviews.pullId, ids),
        eq(threads.parentThreadId, dataPullReviews.pullId),
        eq(threads.isPrivate, false),
        isNull(threads.deletedAt),
        visiblePost(memberId),
      ),
    )
    .orderBy(asc(activityAt), asc(threads.id));
  const agents = await cloudAgentAuthors(
    ctx,
    reviews.map((row) => row.authorCloudAgentId),
  );
  const people = new Map(
    reviews.map((row) => [
      row.authorId,
      {
        name: row.name ?? "Member",
        avatarSrc: row.avatarSrc ?? undefined,
      },
    ]),
  );
  const pending = await ctx.db
    .select({
      pullId: dataPullReviewRequests.pullId,
      memberId: members.id,
      name: user.name,
      avatarSrc: user.image,
      requestedAt: dataPullReviewRequests.requestedAt,
    })
    .from(dataPullReviewRequests)
    .innerJoin(
      dataOnlyPulls,
      eq(dataOnlyPulls.threadId, dataPullReviewRequests.pullId),
    )
    .innerJoin(projectIssues, eq(projectIssues.threadId, dataOnlyPulls.issueId))
    .innerJoin(
      projectMembers,
      and(
        eq(projectMembers.projectId, projectIssues.projectId),
        eq(projectMembers.userId, dataPullReviewRequests.memberId),
      ),
    )
    .innerJoin(
      members,
      and(
        eq(members.id, projectMembers.userId),
        eq(members.workspaceId, workspaceId),
        eq(members.active, true),
      ),
    )
    .innerJoin(user, eq(user.id, members.id))
    .where(
      and(
        inArray(dataPullReviewRequests.pullId, ids),
        isNull(dataPullReviewRequests.endedAt),
      ),
    )
    .orderBy(
      asc(dataPullReviewRequests.requestedAt),
      asc(dataPullReviewRequests.id),
    );
  const builtin = await readableBuiltin(ctx, workspaceId, false);
  for (const { pull, thread, project, channel } of rows) {
    const visibleReviews = reviews
      .filter((review) => review.pullId === pull.threadId)
      .map(
        ({
          authorId,
          authorCloudAgentId,
          storedAgent,
          verdict,
          createdAt,
        }) => ({
          authorId,
          verdict,
          createdAt,
          ...(authorCloudAgentId
            ? agents(authorCloudAgentId, storedAgent)
            : {}),
        }),
      );
    const rule =
      pull.state === "open" ||
      visibleReviews.some((r) => r.verdict === "approve")
        ? await dataReviewState(
            ctx,
            pull,
            thread,
            project,
            channel,
            builtin?.summary ?? null,
            true,
          )
        : undefined;
    let state: HomeDataPull["state"];
    if (rule && pull.state === "open") {
      // The same status as the pull request's header (03 PT-02 with 08 DR-12),
      // whether or not this viewer can merge it.
      const review = rule.state;
      if (review.awaitingApproval) state = "review-required";
      else if (review.changesRequested) state = "changes-requested";
      else if (review.approval === "current") state = "ready-to-merge";
      else state = "ready-for-review";
    } else state = pull.state === "open" ? "ready-for-review" : pull.state;
    const reviewers = submittedPeople(
      visibleReviews,
      (id) => people.get(id) ?? { name: "Member" },
    );
    for (const [memberId, reviewer] of reviewers) {
      if (
        reviewer.review === "approved" &&
        !reviewer.cloudAgent &&
        !rule?.validApproverIds.has(memberId)
      )
        reviewers.set(memberId, { ...reviewer, review: "commented" });
    }
    const requested = pending
      .filter((r) => r.pullId === pull.threadId)
      .map(({ memberId, name, avatarSrc, requestedAt }) => ({
        key: memberId,
        name,
        avatarSrc: avatarSrc ?? undefined,
        requestedAt,
      }));
    statuses.set(pull.threadId, {
      state,
      reviewers: reviewerGroup(reviewers, visibleReviews, requested),
    });
  }
  return statuses;
}
