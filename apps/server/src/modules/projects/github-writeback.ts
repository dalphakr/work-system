import { createHash } from "node:crypto";
import type { threads } from "@work-system/db/schema/conversations";
import {
  githubDiscussionPosts,
  inlineComments,
  projectPulls,
  projectReviews,
} from "@work-system/db/schema/projects";
import { and, eq } from "drizzle-orm";
import { type CommandContext, CommandError } from "../../registry.ts";
import { requireGithubRepository } from "./access.ts";
import { memberToken, request } from "./github.ts";
import { pullAccess } from "./pulls.ts";

type ThreadRow = typeof threads.$inferSelect;

function bodyDigest(body: string) {
  return createHash("sha256").update(body).digest("hex");
}

/**
 * 03 PR-12, RV-11, RV-12: pushes edits to a PR description, submitted review,
 * inline comment, or synced PR comment to GitHub before persisting in Work System.
 */
export async function syncEditedThreadToGitHub(
  ctx: CommandContext,
  thread: ThreadRow,
  body: string,
) {
  if (thread.isPrivate) return;
  if (thread.type === "pr") {
    const [pr] = await ctx.db
      .select({ threadId: projectPulls.threadId })
      .from(projectPulls)
      .where(eq(projectPulls.threadId, thread.id));
    if (!pr) return;
    const { pull, project } = await pullAccess(ctx, pr.threadId, true);
    requireGithubRepository(project);
    const token = await memberToken(ctx);
    await request(
      `/repos/${project.repository}/pulls/${pull.number}`,
      token,
      "PATCH",
      { body },
    );
    return;
  }
  if (thread.type !== "thread") return;
  const [review] = await ctx.db
    .select({
      pullId: projectReviews.pullId,
      githubId: projectReviews.githubId,
    })
    .from(projectReviews)
    .where(eq(projectReviews.threadId, thread.id));
  if (review?.githubId) {
    const { pull, project } = await pullAccess(ctx, review.pullId, true);
    requireGithubRepository(project);
    const token = await memberToken(ctx);
    await request(
      `/repos/${project.repository}/pulls/${pull.number}/reviews/${review.githubId}`,
      token,
      "PUT",
      { body },
    );
    return;
  }
  const [inline] = await ctx.db
    .select({
      pullId: projectReviews.pullId,
      githubId: inlineComments.githubCommentId,
    })
    .from(inlineComments)
    .innerJoin(
      projectReviews,
      eq(projectReviews.threadId, inlineComments.reviewId),
    )
    .where(eq(inlineComments.threadId, thread.id));
  if (inline?.githubId) {
    const { project } = await pullAccess(ctx, inline.pullId, true);
    requireGithubRepository(project);
    const token = await memberToken(ctx);
    await request(
      `/repos/${project.repository}/pulls/comments/${inline.githubId}`,
      token,
      "PATCH",
      { body },
    );
    return;
  }
  const [binding] = await ctx.db
    .select()
    .from(githubDiscussionPosts)
    .where(
      and(
        eq(githubDiscussionPosts.threadId, thread.id),
        eq(githubDiscussionPosts.deleted, false),
      ),
    );
  if (!binding) return;
  const { project } = await pullAccess(ctx, binding.pullId, true);
  requireGithubRepository(project);
  const token = await memberToken(ctx);
  const endpoint =
    binding.kind === "review_comment"
      ? `/repos/${project.repository}/pulls/comments/${binding.githubId}`
      : `/repos/${project.repository}/issues/comments/${binding.githubId}`;
  await request(endpoint, token, "PATCH", { body });
  await ctx.db
    .update(githubDiscussionPosts)
    .set({
      remoteDigest: bodyDigest(body),
      remoteUpdatedAt: new Date().toISOString(),
    })
    .where(eq(githubDiscussionPosts.threadId, thread.id));
}

/**
 * 03 PR-14, RV-11, RV-12: blocks deleting submitted PR reviews, and deletes
 * synced inline/PR comments on GitHub before deleting in Work System.
 */
export async function syncDeletedThreadToGitHub(
  ctx: CommandContext,
  thread: ThreadRow,
) {
  if (thread.isPrivate) return;
  const [review] = await ctx.db
    .select({ threadId: projectReviews.threadId })
    .from(projectReviews)
    .where(eq(projectReviews.threadId, thread.id));
  if (review)
    throw new CommandError(
      "invalid_input",
      "Submitted reviews cannot be deleted.",
    );
  const [inline] = await ctx.db
    .select({
      pullId: projectReviews.pullId,
      githubId: inlineComments.githubCommentId,
    })
    .from(inlineComments)
    .innerJoin(
      projectReviews,
      eq(projectReviews.threadId, inlineComments.reviewId),
    )
    .where(eq(inlineComments.threadId, thread.id));
  if (inline?.githubId) {
    const { project } = await pullAccess(ctx, inline.pullId, true);
    requireGithubRepository(project);
    const token = await memberToken(ctx);
    await request(
      `/repos/${project.repository}/pulls/comments/${inline.githubId}`,
      token,
      "DELETE",
    );
    return;
  }
  const [binding] = await ctx.db
    .select()
    .from(githubDiscussionPosts)
    .where(
      and(
        eq(githubDiscussionPosts.threadId, thread.id),
        eq(githubDiscussionPosts.deleted, false),
      ),
    );
  if (!binding) return;
  const { project } = await pullAccess(ctx, binding.pullId, true);
  requireGithubRepository(project);
  const token = await memberToken(ctx);
  const endpoint =
    binding.kind === "review_comment"
      ? `/repos/${project.repository}/pulls/comments/${binding.githubId}`
      : `/repos/${project.repository}/issues/comments/${binding.githubId}`;
  await request(endpoint, token, "DELETE");
  await ctx.db
    .update(githubDiscussionPosts)
    .set({ deleted: true })
    .where(eq(githubDiscussionPosts.threadId, thread.id));
}
