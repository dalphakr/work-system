import { user } from "@work-system/db/schema/account";
import {
  githubAccounts,
  githubApps,
  inlineComments,
  projectPulls,
  projectReviews,
} from "@work-system/db/schema/projects";
import { firstLine } from "@work-system/markdown/first-line";
import { eq, inArray } from "drizzle-orm";
import { z } from "zod";
import { type CommandContext, CommandError } from "../../registry.ts";
import { missing, requireThread } from "../conversations/access.ts";
import { requireGithubRepository } from "./access.ts";
import { readDiscussionReceipt, signDiscussion } from "./discussion-receipt.ts";
import { accountWhere, githubApp, memberToken, request } from "./github.ts";
import { bindPublishedPost } from "./github-discussion-posts.ts";
import { recoverInlineLinks } from "./inline-legacy.ts";
import { githubPages } from "./inline-review.ts";
import { pullAccess } from "./pulls.ts";

async function findInlineOriginal(ctx: CommandContext, ancestry: string[]) {
  if (!ancestry.length) return undefined;
  const [original] = await ctx.db
    .select({
      threadId: inlineComments.threadId,
      githubId: inlineComments.githubCommentId,
      pullId: projectReviews.pullId,
      reviewId: projectReviews.threadId,
    })
    .from(inlineComments)
    .innerJoin(
      projectReviews,
      eq(projectReviews.threadId, inlineComments.reviewId),
    )
    .where(inArray(inlineComments.threadId, ancestry));
  return original;
}

async function findParentPull(ctx: CommandContext, parentPath: string[]) {
  if (!parentPath.length) return undefined;
  const [pull] = await ctx.db
    .select({ threadId: projectPulls.threadId })
    .from(projectPulls)
    .where(inArray(projectPulls.threadId, parentPath));
  return pull;
}

// Match lockPullRows: lock project_issues and project_pulls before any thread
// under the PR so inline and discussion replies never deadlock with GitHub sync.
export async function lockInlineReviewPull(
  ctx: CommandContext,
  parentThreadId: string,
  channelId?: string,
) {
  const parent = await requireThread(ctx, parentThreadId);
  if (
    parent.isPrivate ||
    parent.deletedAt ||
    (channelId && parent.channelId !== channelId)
  )
    return false;
  const original = await findInlineOriginal(ctx, [...parent.path, parent.id]);
  if (original) {
    await requireThread(ctx, original.threadId);
    await pullAccess(ctx, original.pullId, true);
    return true;
  }
  const parentPull = await findParentPull(ctx, parent.path);
  if (!parentPull) return false;
  await pullAccess(ctx, parentPull.threadId, true);
  return true;
}

// The caller invokes this for a public reply inside its thread transaction.
// Ordinary conversations, private replies, and reactions need no GitHub write.
export async function prepareInlineReviewReply(
  ctx: CommandContext,
  input: { id: string; parentThreadId: string; body: string },
) {
  const parent = await requireThread(ctx, input.parentThreadId, "write");
  const original = await findInlineOriginal(ctx, [...parent.path, parent.id]);
  if (!original) {
    // 03 RV-10: replies under a review post or PR comment post as quoted PR issue comments.
    const parentPull = await findParentPull(ctx, parent.path);
    if (!parentPull || ctx.authenticatedMentionAgent) return;
    const [appRow] = await ctx.db
      .select({ workspaceId: githubApps.workspaceId })
      .from(githubApps)
      .where(eq(githubApps.workspaceId, ctx.actor.workspaceId));
    if (!appRow) return;
    const { pull, project } = await pullAccess(ctx, parentPull.threadId, true);
    requireGithubRepository(project);
    const token = await memberToken(ctx);
    const [actor] = await ctx.db
      .select({ id: githubAccounts.githubId })
      .from(githubAccounts)
      .where(accountWhere(ctx));
    if (!actor) return missing();
    let authorName = parent.githubAuthor?.login ?? "Someone";
    if (parent.authorId) {
      const [author] = await ctx.db
        .select({ name: user.name })
        .from(user)
        .where(eq(user.id, parent.authorId));
      if (author?.name) authorName = author.name;
    }
    const parentLine = firstLine(parent.body);
    const quoted = parentLine
      ? `> **${authorName}**: ${parentLine}\n\n${input.body}`
      : `> **${authorName}**\n\n${input.body}`;
    return {
      body: input.body,
      publish: async () => {
        const posted = z
          .object({ id: z.number().int().positive() })
          .parse(
            await request(
              `/repos/${project.repository}/issues/${pull.number}/comments`,
              token,
              "POST",
              { body: quoted },
            ),
          );
        await bindPublishedPost(ctx, {
          pullId: pull.threadId,
          kind: "issue_comment",
          remoteParentId: undefined,
          githubId: String(posted.id),
          threadId: input.id,
          parentThreadId: parent.id,
          githubAuthorId: actor.id,
          body: quoted,
        });
        return String(posted.id);
      },
    };
  }
  await requireThread(ctx, original.threadId);
  const { pull, project } = await pullAccess(ctx, original.pullId, true);
  requireGithubRepository(project);
  const agent = ctx.authenticatedMentionAgent;
  const grant = agent?.githubInlineReply;
  if (agent && (!grant || grant.repositoryId !== project.repositoryId))
    throw new CommandError(
      "forbidden",
      "This connection cannot publish a GitHub inline reply here.",
      403,
    );
  const token = await memberToken(ctx);
  const [actor] = await ctx.db
    .select({ id: githubAccounts.githubId })
    .from(githubAccounts)
    .where(accountWhere(ctx));
  if (!actor) return missing();
  if (grant) {
    const user = z
      .object({ id: z.int().positive() })
      .parse(await request("/user", token));
    if (actor.id !== grant.accountId || String(user.id) !== grant.accountId)
      throw new CommandError(
        "forbidden",
        "The connected GitHub account does not match this grant.",
        403,
      );
  }
  const githubId =
    original.githubId ??
    (
      await recoverInlineLinks(
        ctx,
        project.repository,
        pull.number,
        original.reviewId,
      )
    ).get(original.threadId)?.githubCommentId;
  if (!githubId)
    throw new CommandError(
      "inline_comment_unavailable",
      "Couldn't locate this inline comment on GitHub.",
      409,
    );
  const path = `/repos/${project.repository}/pulls/${pull.number}/comments`;
  const marker = `<!-- work-system-inline-reply:${input.id} -->`;
  const legacy = `${input.body}\n\n${marker}`;
  const key = (await githubApp(ctx)).clientSecret;
  const source = {
    pullId: pull.threadId,
    kind: "review_comment" as const,
    githubId: actor.id,
    memberId: ctx.actor.memberId,
  };
  const body = signDiscussion(key, source, input.id, parent.id, legacy);
  const rows = await githubPages(
    path,
    token,
    z.object({
      id: z.number(),
      body: z.string(),
      in_reply_to_id: z.number().optional(),
      user: z.object({ id: z.number() }),
    }),
  );
  const previous = rows.find(
    (row) =>
      (agent || String(row.user.id) === actor.id) && row.body.endsWith(marker),
  );
  let acceptedBody = input.body;
  if (previous) {
    const conflict = () =>
      new CommandError(
        "conflict",
        "The reply identifier is already in use.",
        409,
      );
    if (
      String(previous.user.id) !== actor.id ||
      String(previous.in_reply_to_id) !== githubId
    )
      throw conflict();
    if (agent) {
      // Redelivery may generate different text; recover the originally signed body.
      const receipt = readDiscussionReceipt(key, source, previous.body);
      const suffix = `\n\n${marker}`;
      if (
        !receipt ||
        receipt.id !== input.id ||
        receipt.parent !== parent.id ||
        !receipt.body.endsWith(suffix)
      )
        throw conflict();
      acceptedBody = receipt.body.slice(0, -suffix.length);
    } else if (previous.body !== body && previous.body !== legacy) {
      throw conflict();
    }
  }
  return {
    body: acceptedBody,
    publish: async () => {
      const reply =
        previous ??
        z.object({ id: z.number(), in_reply_to_id: z.number() }).parse(
          await request(`${path}/${githubId}/replies`, token, "POST", {
            body,
          }),
        );
      if (String(reply.in_reply_to_id) !== githubId)
        throw new CommandError(
          "github_error",
          "GitHub returned a different parent comment.",
          502,
        );
      await bindPublishedPost(ctx, {
        pullId: pull.threadId,
        kind: "review_comment",
        remoteParentId: githubId,
        githubId: String(reply.id),
        threadId: input.id,
        parentThreadId: parent.id,
        githubAuthorId: actor.id,
        body: acceptedBody,
      });
      return String(reply.id);
    },
  };
}

export async function publishInlineReviewReply(
  ctx: CommandContext,
  input: { id: string; parentThreadId: string; body: string },
) {
  return (await prepareInlineReviewReply(ctx, input))?.publish();
}
