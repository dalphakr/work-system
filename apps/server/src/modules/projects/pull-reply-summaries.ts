import { members, user } from "@work-system/db/schema/account";
import { channels, threads } from "@work-system/db/schema/conversations";
import {
  dataOnlyPulls,
  dataPullReviewRequests,
} from "@work-system/db/schema/data-pulls";
import {
  githubAccounts,
  privatePullDrafts,
  projectMembers,
  projectPulls,
  projectReviews,
  projects,
  pullActivities,
} from "@work-system/db/schema/projects";
import {
  type Issue,
  latestReviewResults,
  type PullReplySummary,
  pullState,
  requestedPeople,
  reviewerGroup,
  submittedPeople,
} from "@work-system/protocol/projects";
import {
  and,
  asc,
  eq,
  getTableColumns,
  inArray,
  isNotNull,
  isNull,
  or,
  sql,
} from "drizzle-orm";
import type { CommandContext } from "../../registry.ts";
import { visiblePost } from "../conversations/access.ts";
import { cloudAgentAuthors } from "../conversations/cloud-agent-access.ts";
import { dataPullStatuses } from "./home-reviews.ts";
import { mergeInProgress } from "./merge-policy.ts";

type VisiblePull = {
  pull: typeof projectPulls.$inferSelect & {
    requestedMemberIds?: string[];
    reviewerRequestedAt?: Record<string, string>;
  };
  merging: boolean;
};

/**
 * When each current review request was made (03 PT-03), by lower-case GitHub
 * login or member ID. A file request reads its latest `review_requested`
 * activity, whose time comes from GitHub's timeline when GitHub made it.
 */
export async function reviewerRequestTimes(
  ctx: CommandContext,
  pullIds: string[],
) {
  const times = new Map<string, Record<string, string>>();
  if (!pullIds.length) return times;
  // ISO strings, which every browser parses when ordering the group.
  const iso = (value: string) => new Date(value).toISOString();
  const login = sql<string>`lower(${pullActivities.details}->>'reviewerLogin')`;
  const files = await ctx.db
    .select({
      pullId: pullActivities.pullId,
      key: login,
      at: sql<string>`max(${pullActivities.createdAt})`.mapWith(iso),
    })
    .from(pullActivities)
    .where(
      and(
        inArray(pullActivities.pullId, pullIds),
        eq(pullActivities.kind, "review_requested"),
        isNotNull(login),
      ),
    )
    .groupBy(pullActivities.pullId, login);
  const data = await ctx.db
    .select({
      pullId: dataPullReviewRequests.pullId,
      key: dataPullReviewRequests.memberId,
      at: sql<string>`${dataPullReviewRequests.requestedAt}`.mapWith(iso),
    })
    .from(dataPullReviewRequests)
    .where(
      and(
        inArray(dataPullReviewRequests.pullId, pullIds),
        isNull(dataPullReviewRequests.endedAt),
      ),
    );
  for (const { pullId, key, at } of [...files, ...data])
    times.set(pullId, { ...times.get(pullId), [key]: at });
  return times;
}

async function visibleReviewGroups(ctx: CommandContext, pullIds: string[]) {
  // Match the visible timeline's order, including simultaneous GitHub imports.
  const rows = await ctx.db
    .select({
      pullId: projectReviews.pullId,
      authorId: projectReviews.authorId,
      githubAuthor: threads.githubAuthor,
      authorCloudAgentId: threads.authorCloudAgentId,
      storedAgent: threads.authorAgent,
      verdict: projectReviews.verdict,
      createdAt: sql<string>`coalesce(${threads.publishedAt}, ${threads.createdAt})::text`,
    })
    .from(projectReviews)
    .innerJoin(threads, eq(threads.id, projectReviews.threadId))
    .where(
      and(
        inArray(projectReviews.pullId, pullIds),
        eq(threads.parentThreadId, projectReviews.pullId),
        isNull(threads.deletedAt),
        eq(threads.isPrivate, false),
        visiblePost(ctx.actor.memberId),
      ),
    )
    .orderBy(
      asc(threads.createdAt),
      sql`length(${projectReviews.githubId})`,
      asc(projectReviews.githubId),
    );
  const agents = await cloudAgentAuthors(
    ctx,
    rows.map((row) => row.authorCloudAgentId),
  );
  const reviews = rows.map(({ authorCloudAgentId, storedAgent, ...row }) => ({
    ...row,
    ...(authorCloudAgentId ? agents(authorCloudAgentId, storedAgent) : {}),
  }));
  const byPull = new Map<string, typeof reviews>();
  for (const review of reviews) {
    const group = byPull.get(review.pullId);
    if (group) group.push(review);
    else byPull.set(review.pullId, [review]);
  }
  return {
    byPull,
    authors: [
      ...new Set(
        reviews.flatMap((r) =>
          r.authorId && !r.authorCloudAgent ? [r.authorId] : [],
        ),
      ),
    ],
  };
}

export async function issueReviewSummaries(
  ctx: CommandContext,
  issueIds: string[],
) {
  const summaries = new Map<string, NonNullable<Issue["reviewSummary"]>>();
  if (!issueIds.length) return summaries;
  const rows = await ctx.db
    .select({
      id: projectPulls.threadId,
      issueId: projectPulls.issueId,
      state: projectPulls.state,
      mergeability: projectPulls.mergeability,
      checksState: projectPulls.checksState,
      reviewRequired: projectPulls.reviewRequired,
      dataVersion: projectPulls.dataVersion,
      merging: mergeInProgress(projectPulls.threadId),
    })
    .from(projectPulls)
    .innerJoin(threads, eq(threads.id, projectPulls.threadId))
    .where(
      and(
        inArray(projectPulls.issueId, issueIds),
        inArray(projectPulls.state, ["draft", "open"]),
        eq(threads.parentThreadId, projectPulls.issueId),
        eq(threads.type, "pr"),
        eq(threads.isPrivate, false),
        isNull(threads.deletedAt),
        isNotNull(threads.publishedAt),
        visiblePost(ctx.actor.memberId),
      ),
    );
  // PR-10 permits one public open PR. Never choose an arbitrary row in ambiguous legacy data.
  const targets = new Map<string, (typeof rows)[number] | null>();
  for (const row of rows)
    targets.set(row.issueId, targets.has(row.issueId) ? null : row);
  const candidates = [...targets.values()].filter(
    (row): row is (typeof rows)[number] =>
      row !== null &&
      row.state === "open" &&
      !row.merging &&
      row.dataVersion === 0 &&
      row.mergeability !== "unknown",
  );
  if (!candidates.length) return summaries;
  const { byPull } = await visibleReviewGroups(
    ctx,
    candidates.map((row) => row.id),
  );
  for (const row of candidates) {
    const state = pullState(row, latestReviewResults(byPull.get(row.id) ?? []));
    if (
      state === "changes-requested" ||
      (state === "ready-to-merge" && row.mergeability === "clean")
    )
      summaries.set(row.issueId, state);
  }
  return summaries;
}

export async function pullReplySummaries(
  ctx: CommandContext,
  issueId: string,
  project: { id: string; defaultBranch: string },
  rows: VisiblePull[],
): Promise<PullReplySummary[]> {
  const drafts = await ctx.db
    .select({
      threadId: privatePullDrafts.threadId,
      draft: privatePullDrafts.draft,
    })
    .from(privatePullDrafts)
    .innerJoin(threads, eq(threads.id, privatePullDrafts.threadId))
    .where(
      and(
        eq(privatePullDrafts.issueId, issueId),
        eq(threads.parentThreadId, issueId),
        eq(threads.type, "pr"),
        eq(threads.isPrivate, true),
        eq(threads.authorId, ctx.actor.memberId),
        isNull(threads.deletedAt),
        visiblePost(ctx.actor.memberId),
      ),
    );
  const summaries: PullReplySummary[] = drafts.map((draft) => ({
    threadId: draft.threadId,
    issueId,
    isPrivate: true,
    headSha: null,
    state: draft.draft ? "draft" : "ready-for-review",
    baseBranch: project.defaultBranch,
    reviewers: [],
  }));
  summaries.push(...(await dataOnlyReplySummaries(ctx, issueId, project)));
  if (!rows.length) return summaries;

  const { byPull, authors } = await visibleReviewGroups(
    ctx,
    rows.map(({ pull }) => pull.threadId),
  );
  const roster = await ctx.db
    .select({
      userId: members.id,
      name: user.name,
      avatar: user.image,
      githubLogin: githubAccounts.login,
      projectMember: projectMembers.userId,
    })
    .from(members)
    .innerJoin(user, eq(user.id, members.id))
    .leftJoin(
      projectMembers,
      and(
        eq(projectMembers.userId, members.id),
        eq(projectMembers.projectId, project.id),
      ),
    )
    .leftJoin(
      githubAccounts,
      and(
        eq(githubAccounts.memberId, members.id),
        eq(githubAccounts.workspaceId, ctx.actor.workspaceId),
      ),
    )
    .where(
      and(
        eq(members.workspaceId, ctx.actor.workspaceId),
        or(isNotNull(projectMembers.userId), inArray(members.id, authors)),
      ),
    );
  const people = new Map(
    roster.map((r) => [
      r.userId,
      { name: r.name, avatarSrc: r.avatar ?? undefined },
    ]),
  );
  const person = (id: string) => people.get(id) ?? { name: id };
  const assignedMembers = roster.filter((r) => r.projectMember !== null);
  for (const { pull, merging } of rows) {
    const decisions = byPull.get(pull.threadId) ?? [];
    const reviewers = reviewerGroup(
      submittedPeople(decisions, person),
      decisions,
      requestedPeople(pull, assignedMembers, person),
    );
    summaries.push({
      threadId: pull.threadId,
      issueId,
      isPrivate: false,
      headSha: pull.headSha,
      baseBranch: pull.baseBranch,
      // The reader adds the data lines of this version, as in the header.
      ...(pull.dataVersion > 0 && { dataVersion: pull.dataVersion }),
      state:
        merging && pull.state === "open"
          ? "merging"
          : pullState(pull, latestReviewResults(decisions)),
      reviewers,
    });
  }
  return summaries;
}

// Data-only pull requests have no GitHub pull request (03 PR-15).
async function dataOnlyReplySummaries(
  ctx: CommandContext,
  issueId: string,
  project: { id: string; defaultBranch: string },
): Promise<PullReplySummary[]> {
  const rows = await ctx.db
    .select({
      pull: getTableColumns(dataOnlyPulls),
      thread: getTableColumns(threads),
      project: {
        id: projects.id,
        role: projectMembers.role,
        archived: projects.archived,
      },
      channel: { id: channels.id, archived: channels.archived },
    })
    .from(dataOnlyPulls)
    .innerJoin(threads, eq(threads.id, dataOnlyPulls.threadId))
    .innerJoin(projects, eq(projects.id, project.id))
    .innerJoin(channels, eq(channels.id, threads.channelId))
    .leftJoin(
      projectMembers,
      and(
        eq(projectMembers.projectId, projects.id),
        eq(projectMembers.userId, ctx.actor.memberId),
      ),
    )
    .leftJoin(projectPulls, eq(projectPulls.threadId, dataOnlyPulls.threadId))
    .where(
      and(
        eq(dataOnlyPulls.issueId, issueId),
        isNull(projectPulls.threadId),
        eq(threads.parentThreadId, issueId),
        eq(threads.type, "pr"),
        eq(threads.isPrivate, false),
        isNull(threads.deletedAt),
        visiblePost(ctx.actor.memberId),
      ),
    );
  const statuses = await dataPullStatuses(ctx, rows);
  return rows.flatMap(({ pull }) => {
    const status = statuses.get(pull.threadId);
    if (!status) return [];
    return [
      {
        threadId: pull.threadId,
        issueId,
        isPrivate: false,
        headSha: null,
        baseBranch: project.defaultBranch,
        ...(pull.state === "open" && { dataVersion: pull.version }),
        ...status,
      },
    ];
  });
}
