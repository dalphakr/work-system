import { threads } from "@work-system/db/schema/conversations";
import {
  githubDiscussionPosts,
  inlineComments,
  projectReviews,
} from "@work-system/db/schema/projects";
import { reviewDetails as c } from "@work-system/protocol/projects";
import { and, asc, count, eq, inArray, isNull, sql } from "drizzle-orm";

import type { Registry } from "../../registry.ts";
import { visiblePost } from "../conversations/access.ts";
import { cloudAgentAuthors } from "../conversations/cloud-agent-access.ts";
import { isGeneratedReviewSummary } from "./github-discussion-posts.ts";
import { recoverInlineLinks } from "./inline-legacy.ts";
import { inlinePositions } from "./inline-positions.ts";
import { readPullActivities } from "./pull-activity.ts";
import { registerPullSummary } from "./pull-summary.ts";
import { pullAccess } from "./pulls.ts";
import { readDataReviewComments } from "./review-data-comments.ts";

export function registerReviewDetails(registry: Registry) {
  registry.register(
    c.timeline,
    async ({ pullId, includeDataComments, includeDataContext }, ctx) => {
      const { pull, project } = await pullAccess(ctx, pullId);
      const read = await readPullActivities(ctx, project, pull);
      const actingAgents = await cloudAgentAuthors(
        ctx,
        read.map((row) => row.cloudAgentId),
      );
      const activities = read.map((row) => {
        if (!row.cloudAgentId) return row;
        const agent = actingAgents(row.cloudAgentId, row.agentAlias ?? null);
        return {
          ...row,
          actorCloudAgent: agent.authorCloudAgent,
          actorAgent: agent.authorAgent,
        };
      });
      const reviewRows = await ctx.db
        .select({
          threadId: projectReviews.threadId,
          authorId: projectReviews.authorId,
          githubAuthor: threads.githubAuthor,
          authorCloudAgentId: threads.authorCloudAgentId,
          storedAgent: threads.authorAgent,
          verdict: projectReviews.verdict,
          headSha: projectReviews.headSha,
          body: threads.body,
          remoteDigest: githubDiscussionPosts.remoteDigest,
          createdAt: threads.createdAt,
        })
        .from(projectReviews)
        .innerJoin(threads, eq(threads.id, projectReviews.threadId))
        .leftJoin(
          githubDiscussionPosts,
          and(
            eq(githubDiscussionPosts.threadId, projectReviews.threadId),
            eq(githubDiscussionPosts.pullId, pullId),
            eq(githubDiscussionPosts.parentThreadId, pullId),
            eq(githubDiscussionPosts.githubId, projectReviews.githubId),
            eq(githubDiscussionPosts.kind, "review"),
            eq(githubDiscussionPosts.deleted, false),
          ),
        )
        .where(
          and(
            eq(projectReviews.pullId, pullId),
            isNull(threads.deletedAt),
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
        reviewRows.map((row) => row.authorCloudAgentId),
      );
      const reviews = reviewRows.map(
        ({ authorCloudAgentId, storedAgent, remoteDigest, ...row }) => ({
          ...row,
          ...(includeDataComments &&
            includeDataContext &&
            isGeneratedReviewSummary(remoteDigest, row.body) && {
              generatedDataSummary: true as const,
            }),
          ...(authorCloudAgentId
            ? agents(authorCloudAgentId, storedAgent)
            : {}),
        }),
      );
      const comments = await ctx.db
        .select({
          threadId: inlineComments.threadId,
          reviewId: inlineComments.reviewId,
          githubCommentId: inlineComments.githubCommentId,
          githubNodeId: inlineComments.githubNodeId,
          originalHunk: inlineComments.hunk,
          path: inlineComments.path,
          authorId: threads.authorId,
          githubAuthor: threads.githubAuthor,
          createdAt: threads.createdAt,
          line: inlineComments.line,
          side: inlineComments.side,
          headSha: inlineComments.headSha,
          body: threads.body,
        })
        .from(inlineComments)
        .innerJoin(
          projectReviews,
          eq(inlineComments.reviewId, projectReviews.threadId),
        )
        .innerJoin(threads, eq(threads.id, inlineComments.threadId))
        .where(
          and(
            eq(projectReviews.pullId, pullId),
            isNull(threads.deletedAt),
            visiblePost(ctx.actor.memberId),
          ),
        )
        .orderBy(asc(threads.createdAt));
      const legacyReviews = new Set(
        comments
          .filter(
            (c) => project.repositoryInstalled !== false && !c.githubCommentId,
          )
          .map((c) => c.reviewId),
      );
      for (const reviewId of legacyReviews) {
        const recovered = await recoverInlineLinks(
          ctx,
          project.repository,
          pull.number,
          reviewId,
        );
        for (const c of comments) {
          const match = recovered.get(c.threadId);
          if (match) {
            c.githubCommentId = match.githubCommentId;
            c.githubNodeId = match.githubNodeId;
            c.originalHunk = match.hunk;
          }
        }
      }
      const replyCounts = comments.length
        ? await ctx.db
            .select({ parent: threads.parentThreadId, total: count() })
            .from(threads)
            .where(
              and(
                inArray(
                  threads.parentThreadId,
                  comments.map((c) => c.threadId),
                ),
                visiblePost(ctx.actor.memberId),
                isNull(threads.deletedAt),
              ),
            )
            .groupBy(threads.parentThreadId)
        : [];
      const counts = new Map(replyCounts.map((r) => [r.parent, r.total]));
      const positions = await inlinePositions(
        ctx,
        project.repository,
        pull.nodeId,
        project.repositoryInstalled === false
          ? []
          : comments.flatMap((c) => (c.githubNodeId ? [c.githubNodeId] : [])),
      );
      return {
        ...(includeDataComments &&
          (await readDataReviewComments(
            ctx,
            pullId,
            reviews.map((r) => r.threadId),
            includeDataContext,
          ))),
        activities,
        reviews,
        comments: comments.map(
          ({ githubNodeId, githubCommentId, ...comment }) => {
            const node = githubNodeId ? positions.get(githubNodeId) : undefined;
            const positionHeadSha = node?.pullRequest.headRefOid;
            const position = node?.outdated
              ? null
              : node?.line && positionHeadSha
                ? {
                    headSha: positionHeadSha,
                    line: node.line,
                    path: node.path,
                    side: comment.side,
                  }
                : undefined;
            return {
              ...comment,
              githubCommentId: githubCommentId ?? undefined,
              ...(position !== undefined ? { position, positionHeadSha } : {}),
              replyCount: counts.get(comment.threadId) ?? 0,
            };
          },
        ),
      };
    },
  );
  registerPullSummary(registry);
}
