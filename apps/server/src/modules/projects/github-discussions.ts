import { projectPulls } from "@work-system/db/schema/projects";
import { eq } from "drizzle-orm";
import type { CommandContext } from "../../registry.ts";
import { requireGithubRepository } from "./access.ts";
import { boundDiscussionBody } from "./discussion-receipt.ts";
import { emitAfterLocks } from "./emit-after-locks.ts";
import {
  type GitHubCredential,
  githubApp,
  installationToken,
} from "./github.ts";
import {
  discussionBindings,
  remoteComment,
  removeMissing,
  saveDiscussionPost,
} from "./github-discussion-posts.ts";
import { recoverPost, syncGithubReviews } from "./github-review-sync.ts";
import { githubPages } from "./inline-review.ts";
import { lockPullRows, pullAccess } from "./pulls.ts";

async function syncIssueComments(
  ctx: CommandContext,
  pullId: string,
  endpoint: string,
  number: number,
  token: GitHubCredential,
  key: string,
) {
  const listing = `${endpoint}/issues/${number}/comments`;
  const rows = await githubPages(listing, token, remoteComment);
  const bindings = await discussionBindings(ctx, pullId, "issue_comment");
  for (const row of rows) {
    // A Comment sent from Work System carries a signed receipt (03 RV-05), so
    // its delivery binds to the post the sender saved, or recovers its ID.
    const saved = bindings.get(String(row.id));
    const receipt = await recoverPost(
      ctx,
      key,
      "issue_comment",
      pullId,
      row.user.id,
      row.body,
      saved,
    );
    if (receipt && "privateReview" in receipt) continue;
    const recoveredId = receipt?.parent === pullId ? receipt.id : undefined;
    const nativeId = saved?.threadId ?? recoveredId;
    await saveDiscussionPost(ctx, {
      pullId,
      kind: "issue_comment",
      parentThreadId: pullId,
      bindings,
      recoveredId,
      row: nativeId
        ? { ...row, body: boundDiscussionBody(row.body, nativeId, pullId) }
        : row,
    });
  }
  await removeMissing(
    ctx,
    bindings,
    new Set(rows.map((row) => String(row.id))),
    `${endpoint}/issues/comments`,
    listing,
    token,
  );
}

export function refreshDiscussions(
  ctx: CommandContext,
  pullId: string,
  installation?: string,
) {
  return emitAfterLocks(ctx, (held) => refresh(held, pullId, installation));
}

async function refresh(
  ctx: CommandContext,
  pullId: string,
  installation?: string,
) {
  await lockPullRows(ctx, pullId);
  const { project, pull, thread } = await pullAccess(ctx, pullId);
  if (project.archived || thread.isPrivate || !thread.publishedAt) return;
  requireGithubRepository(project);
  const app = await githubApp(ctx, project.repository);
  const token = installation ?? (await installationToken(app));
  await syncIssueComments(
    ctx,
    pullId,
    `/repos/${project.repository}`,
    pull.number,
    token,
    app.clientSecret,
  );
  await syncGithubReviews(
    ctx,
    pullId,
    project.repository,
    pull.number,
    token,
    app.clientSecret,
  );
  if (pull.discussionPending)
    await ctx.db
      .update(projectPulls)
      .set({ discussionPending: false })
      .where(eq(projectPulls.threadId, pullId));
}
