import { threads } from "@work-system/db/schema/conversations";
import {
  inlineComments,
  projectReviews,
} from "@work-system/db/schema/projects";
import { and, eq, isNull } from "drizzle-orm";
import type { CommandContext } from "../../registry.ts";
import { CommandError } from "../../registry.ts";
import { githubApp, installationToken } from "./github.ts";
import { githubPages, remoteInline } from "./inline-review.ts";

// Older reviews have the GitHub review id but no per-comment identifier.
// Only a unique original anchor and body on both sides can restore that link.
export async function recoverInlineLinks(
  ctx: CommandContext,
  repo: string,
  number: number,
  reviewId: string,
) {
  const recovered = new Map<
    string,
    { githubCommentId: string; githubNodeId: string; hunk: string }
  >();
  const local = await ctx.db
    .select({
      threadId: inlineComments.threadId,
      headSha: inlineComments.headSha,
      line: inlineComments.line,
      path: inlineComments.path,
      side: inlineComments.side,
      hunk: inlineComments.hunk,
      body: threads.body,
      githubReviewId: projectReviews.githubId,
      githubCommentId: inlineComments.githubCommentId,
    })
    .from(inlineComments)
    .innerJoin(
      projectReviews,
      eq(projectReviews.threadId, inlineComments.reviewId),
    )
    .innerJoin(threads, eq(threads.id, inlineComments.threadId))
    .where(eq(inlineComments.reviewId, reviewId));
  const first = local[0];
  if (!first) return recovered;
  try {
    const token = await installationToken(await githubApp(ctx, repo));
    const rows = await githubPages(
      `/repos/${repo}/pulls/${number}/reviews/${first.githubReviewId}/comments`,
      token,
      remoteInline,
    );
    for (const item of local) {
      if (item.githubCommentId) continue;
      const matches = rows.filter(
        (row) =>
          !row.in_reply_to_id &&
          row.original_commit_id === item.headSha &&
          row.path === item.path &&
          row.side === item.side &&
          row.original_line === item.line &&
          row.body === item.body,
      );
      const match = matches[0];
      if (
        matches.length !== 1 ||
        !match ||
        local.some(
          (other) =>
            other.threadId !== item.threadId &&
            (other.githubCommentId === String(match.id) ||
              (other.body === item.body &&
                other.headSha === item.headSha &&
                other.path === item.path &&
                other.side === item.side &&
                other.line === item.line)),
        )
      )
        continue;
      const fields = {
        githubCommentId: String(match.id),
        githubNodeId: match.node_id,
        hunk: item.hunk || match.diff_hunk,
      };
      await ctx.db
        .update(inlineComments)
        .set(fields)
        .where(
          and(
            eq(inlineComments.threadId, item.threadId),
            isNull(inlineComments.githubCommentId),
          ),
        );
      recovered.set(item.threadId, fields);
    }
  } catch (error) {
    if (!(error instanceof CommandError)) throw error;
  }
  return recovered;
}
