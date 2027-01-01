import { agentMentionReplies } from "@work-system/db/schema/agent-mention-replies";
import { threads } from "@work-system/db/schema/conversations";
import { dataPullReviews } from "@work-system/db/schema/data-pulls";
import {
  inlineComments,
  privateReviewDrafts,
  projectReviews,
} from "@work-system/db/schema/projects";
import { and, eq, sql } from "drizzle-orm";
import { z } from "zod";
import type { CommandContext } from "../../registry.ts";
import { emitThread } from "../conversations/access.ts";
import { notifyReview } from "../conversations/pull-notifications.ts";
import {
  boundDiscussionBody,
  readDiscussionReceipt,
} from "./discussion-receipt.ts";
import type { GitHubCredential } from "./github.ts";
import {
  discussionBindings,
  memberFor,
  remoteComment,
  removeMissing,
  saveDiscussionPost,
} from "./github-discussion-posts.ts";
import { recoverInlineLinks } from "./inline-legacy.ts";
import { githubPages } from "./inline-review.ts";
import { actorFields, githubUser } from "./pull-activity.ts";
import { localReviewText } from "./review-data-footer.ts";

const reviewSchema = z.object({
  id: z.number().int().positive(),
  state: z.enum([
    "PENDING",
    "APPROVED",
    "CHANGES_REQUESTED",
    "COMMENTED",
    "DISMISSED",
  ]),
  body: z.string().nullable(),
  user: githubUser,
  submitted_at: z.iso.datetime({ offset: true }).nullish(),
  commit_id: z.string().nullish(),
});
const inlineSchema = remoteComment.extend({
  node_id: z.string(),
  pull_request_review_id: z.number().int().positive(),
  in_reply_to_id: z.number().int().positive().nullish(),
  path: z.string(),
  side: z.enum(["LEFT", "RIGHT"]).nullish(),
  original_line: z.number().int().positive().nullish(),
  original_commit_id: z.string(),
  diff_hunk: z.string(),
});
const verdict = {
  APPROVED: "approve",
  CHANGES_REQUESTED: "request_changes",
  COMMENTED: "comment",
  DISMISSED: "dismissed",
} as const;

export async function recoverPost(
  ctx: CommandContext,
  key: string,
  kind: "review" | "review_comment" | "issue_comment",
  pullId: string,
  userId: number,
  raw: string,
  bound?: { threadId: string; memberId: string | null },
) {
  if (!raw.startsWith("<!-- work-system-discussion:")) return;
  const githubId = String(userId);
  const memberId = bound?.memberId ?? (await memberFor(ctx, githubId));
  if (!memberId) return;
  const receipt = readDiscussionReceipt(
    key,
    { kind, pullId, githubId, memberId },
    raw,
  );
  if (!receipt) return;
  if (bound) return bound.threadId === receipt.id ? receipt : undefined;
  // A Comment without inline comments is a PR comment on GitHub (03 RV-05).
  if (kind !== "review_comment" && receipt.parent === pullId) {
    const [draft] = await ctx.db
      .select({ id: privateReviewDrafts.id })
      .from(privateReviewDrafts)
      .where(
        and(
          eq(privateReviewDrafts.id, receipt.id),
          eq(privateReviewDrafts.authorId, memberId),
          eq(privateReviewDrafts.pullId, pullId),
          eq(privateReviewDrafts.state, "private"),
        ),
      );
    // GitHub can accept a submission before its HTTP response is lost. The
    // author's retry publishes the reserved IDs and their chosen reply scope.
    if (draft) return { ...receipt, privateReview: true };
  }
  // The remote write can succeed while the native Agent reply rolls back.
  // Leave its signed, reserved ID to the authorized retry instead of importing
  // a human-authored copy under that ID.
  if (kind === "review_comment" && z.uuid().safeParse(receipt.id).success) {
    const [pending] = await ctx.db
      .select({ id: agentMentionReplies.requestId })
      .from(agentMentionReplies)
      .where(
        and(
          eq(agentMentionReplies.workspaceId, ctx.actor.workspaceId),
          eq(agentMentionReplies.deliveryId, receipt.id),
          eq(agentMentionReplies.memberId, memberId),
          eq(agentMentionReplies.threadId, receipt.parent),
          eq(agentMentionReplies.completed, false),
        ),
      );
    if (pending) return { ...receipt, pendingAgentReply: true };
  }
  const [occupied] = await ctx.db
    .select({ id: threads.id })
    .from(threads)
    .where(eq(threads.id, receipt.id));
  return occupied ? undefined : receipt;
}

export async function syncGithubReviews(
  ctx: CommandContext,
  pullId: string,
  repo: string,
  number: number,
  token: GitHubCredential,
  key: string,
) {
  const api = `/repos/${repo}/pulls`;
  const path = `${api}/${number}`;
  const pages = await githubPages(`${path}/reviews`, token, reviewSchema);
  const reviews = new Map(pages.map((row) => [row.id, row]));
  const comments = await githubPages(`${path}/comments`, token, inlineSchema);
  const bindings = await discussionBindings(ctx, pullId, "review");
  const anchors = await discussionBindings(ctx, pullId, "review_comment");
  const locals = await ctx.db
    .select({
      review: projectReviews,
      thread: threads,
      noteCount: sql<
        number | null
      >`jsonb_array_length(${dataPullReviews.dataComments})`,
    })
    .from(projectReviews)
    .innerJoin(threads, eq(threads.id, projectReviews.threadId))
    .leftJoin(
      dataPullReviews,
      and(
        eq(dataPullReviews.threadId, projectReviews.threadId),
        eq(dataPullReviews.pullId, projectReviews.pullId),
        eq(dataPullReviews.headSha, projectReviews.headSha),
      ),
    )
    .where(eq(projectReviews.pullId, pullId));
  const localReviews = new Map(locals.map((row) => [row.review.githubId, row]));
  const reviewParents = new Map<string, string>();
  for (const review of reviews.values()) {
    if (review.state === "PENDING") continue;
    if (!review.submitted_at || !review.commit_id)
      throw Error("Missing submitted GitHub review revision");
    const id = String(review.id);
    const local = localReviews.get(id);
    const decision = verdict[review.state];
    // Strip only the marker of the bound native review. A marker in an unrelated
    // GitHub user's text is never an authorization to take over a local post.
    const saved = bindings.get(id);
    const receipt = await recoverPost(
      ctx,
      key,
      "review",
      pullId,
      review.user.id,
      review.body ?? "",
      saved,
    );
    if (receipt && "privateReview" in receipt) continue;
    const recoveredId = receipt?.parent === pullId ? receipt.id : undefined;
    const nativeId = local?.thread.id ?? recoveredId;
    let body = review.body ?? "";
    if (nativeId && body.endsWith(`<!-- work-system-review:${nativeId} -->`)) {
      body = boundDiscussionBody(body, nativeId, pullId).replace(
        /\n\n<!-- work-system-review-content:[a-f0-9]{64} -->\n<!-- work-system-review:[^\n]* -->$/,
        "",
      );
    }
    const authored = localReviewText(
      body,
      pullId,
      local?.thread.id,
      receipt,
      local?.noteCount,
    );
    const generatedSummary = !authored && !!body;
    body = authored;
    if (!body)
      body =
        review.state === "APPROVED"
          ? "Approved"
          : review.state === "DISMISSED" && local?.thread.body === "Approved"
            ? "Approved"
            : "Review comments";
    const post = await saveDiscussionPost(ctx, {
      pullId,
      kind: "review",
      parentThreadId: pullId,
      bindings,
      native: local?.thread,
      recoveredId,
      generatedSummary,
      row: {
        ...review,
        body,
        created_at: review.submitted_at,
        updated_at: review.submitted_at,
      },
    });
    if (!post) continue;
    reviewParents.set(id, post.threadId);
    if (!local) {
      await ctx.db.insert(projectReviews).values({
        threadId: post.threadId,
        pullId,
        githubId: id,
        authorId: post.memberId,
        headSha: review.commit_id,
        verdict: decision,
      });
      // A review written on GitHub tells the PR's author (05 NT-10).
      await notifyReview(ctx, post.threadId, decision, {
        actorId: post.memberId,
        account: actorFields(review.user),
      });
    } else if (
      local.review.verdict !== decision &&
      // A cloud Agent's decision is sent to GitHub as a comment (P-260).
      !(local.thread.authorCloudAgentId && review.state === "COMMENTED")
    ) {
      await ctx.db
        .update(projectReviews)
        .set({ verdict: decision })
        .where(eq(projectReviews.threadId, post.threadId));
      await emitThread(ctx, local.thread, "thread.updated");
    }
  }

  const originals = await ctx.db
    .select({ inline: inlineComments, thread: threads })
    .from(inlineComments)
    .innerJoin(threads, eq(threads.id, inlineComments.threadId))
    .innerJoin(
      projectReviews,
      eq(projectReviews.threadId, inlineComments.reviewId),
    )
    .where(eq(projectReviews.pullId, pullId));
  for (const reviewId of new Set(
    originals
      .filter((r) => !r.inline.githubCommentId)
      .map((r) => r.inline.reviewId),
  )) {
    const recovered = await recoverInlineLinks(ctx, repo, number, reviewId);
    for (const row of originals)
      row.inline.githubCommentId ??=
        recovered.get(row.thread.id)?.githubCommentId ?? null;
  }
  const nativeById = new Map(
    originals.map((r) => [r.inline.githubCommentId, r.thread]),
  );
  // The replies endpoint always attaches a reply to the top-level inline comment.
  const ordered = [
    ...comments.filter((c) => !c.in_reply_to_id),
    ...comments.filter((c) => c.in_reply_to_id),
  ];
  for (const comment of ordered) {
    const id = String(comment.id);
    const root = comment.in_reply_to_id
      ? anchors.get(String(comment.in_reply_to_id))
      : undefined;
    const parent = comment.in_reply_to_id
      ? root?.threadId
      : reviewParents.get(String(comment.pull_request_review_id));
    if (!parent) continue;
    let native = nativeById.get(id);
    const saved = anchors.get(id);
    let direct = saved?.parentThreadId ?? parent;
    const receipt =
      root && !saved
        ? await recoverPost(
            ctx,
            key,
            "review_comment",
            pullId,
            comment.user.id,
            comment.body,
            saved,
          )
        : undefined;
    if (receipt && "pendingAgentReply" in receipt) continue;
    let recoveredId: string | undefined;
    if (receipt && root) {
      const [target] = await ctx.db
        .select()
        .from(threads)
        .where(eq(threads.id, receipt.parent));
      if (
        target &&
        (target.id === root.threadId || target.path.includes(root.threadId)) &&
        target.path.includes(pullId) &&
        !target.isPrivate &&
        !target.deletedAt
      ) {
        direct = target.id;
        recoveredId = receipt.id;
      }
    }
    const sourceBody = saved
      ? boundDiscussionBody(comment.body, saved.threadId, saved.parentThreadId)
      : recoveredId && receipt
        ? receipt.body
        : comment.body;
    const replyMarker = /\n\n<!-- work-system-inline-reply:([\w-]+) -->$/.exec(
      sourceBody,
    );
    if (root && !saved && !recoveredId && replyMarker?.[1]) {
      const candidateId = replyMarker[1];
      const [candidate] = await ctx.db
        .select()
        .from(threads)
        .where(eq(threads.id, candidateId));
      if (
        candidate?.parentThreadId &&
        !candidate.githubAuthor &&
        candidate.authorId &&
        candidate.authorId ===
          (await memberFor(ctx, String(comment.user.id))) &&
        candidate.body === sourceBody.slice(0, replyMarker.index) &&
        !Array.from(anchors.values()).some(
          (binding) => binding.threadId === candidateId,
        ) &&
        candidate.path.includes(root.threadId) &&
        candidate.path.includes(pullId) &&
        !candidate.isPrivate
      ) {
        native = candidate;
        direct = candidate.parentThreadId;
      }
    }
    const nativeMarker =
      /\n\n<!-- work-system-inline:([\w-]+):\d+:[a-f0-9]{24} -->$/.exec(
        sourceBody,
      );
    const marker = root
      ? replyMarker &&
        replyMarker[1] === (saved?.threadId ?? native?.id ?? recoveredId)
        ? replyMarker
        : undefined
      : nativeMarker && nativeMarker[1] === parent
        ? nativeMarker
        : undefined;
    const body = marker ? sourceBody.slice(0, marker.index) : sourceBody;
    const post = await saveDiscussionPost(ctx, {
      pullId,
      kind: "review_comment",
      parentThreadId: direct,
      bindings: anchors,
      remoteParentId: String(
        comment.in_reply_to_id ?? comment.pull_request_review_id,
      ),
      native,
      recoveredId,
      row: { ...comment, body },
    });
    if (
      post &&
      !root &&
      !native &&
      !saved &&
      comment.original_line &&
      comment.side
    )
      await ctx.db.insert(inlineComments).values({
        threadId: post.threadId,
        reviewId: parent,
        path: comment.path,
        line: comment.original_line,
        side: comment.side,
        headSha: comment.original_commit_id,
        hunk: comment.diff_hunk,
        githubCommentId: id,
        githubNodeId: comment.node_id,
      });
  }
  await removeMissing(
    ctx,
    anchors,
    new Set(comments.map((c) => String(c.id))),
    `${api}/comments`,
    `${path}/comments`,
    token,
  );
}
