import { members } from "@work-system/db/schema/account";
import { builtinRdbMembers } from "@work-system/db/schema/builtin-rdb";
import { channelMembers, threads } from "@work-system/db/schema/conversations";
import {
  type dataOnlyPulls,
  dataPullReviews,
} from "@work-system/db/schema/data-pulls";
import { projectMembers, projectPulls } from "@work-system/db/schema/projects";
import type { DataPullReviewState } from "@work-system/protocol/data-pulls";
import type { RdbSummary } from "@work-system/protocol/rdb";
import { and, desc, eq, isNull, sql } from "drizzle-orm";
import type { CommandContext } from "../../registry.ts";
import { membership, visiblePost } from "../conversations/access.ts";

import { externalPullAccess, rdbIds } from "./pull-rdb-access.ts";

type Pull = typeof dataOnlyPulls.$inferSelect;
export async function dataReviewState(
  ctx: CommandContext,
  pull: Pull,
  thread: typeof threads.$inferSelect,
  project: { id: string; role: string | null; archived: boolean },
  channel: { id: string; archived: boolean },
  rdb: RdbSummary | null,
  available: boolean,
  forCompletion = false,
): Promise<{
  state: DataPullReviewState;
  validApproverIds: Set<string>;
}> {
  // RV-07: retain the most recent decision per reviewer. A later comment
  // never displaces a decision, but is shown for a comment-only reviewer.
  const reviews = await ctx.db
    .selectDistinctOn([threads.authorId], {
      memberId: threads.authorId,
      threadId: threads.id,
      dataVersion: dataPullReviews.version,
      fileHead: projectPulls.headSha,
      reviewHead: dataPullReviews.headSha,
      verdict: dataPullReviews.verdict,
      externalMemberships: dataPullReviews.externalMemberships,
      rdbMemberAtSubmission: dataPullReviews.rdbMemberAtSubmission,
      active: members.active,
      role: members.role,
      projectMember: projectMembers.userId,
      channelMember: channelMembers.userId,
      rdbMember: builtinRdbMembers.memberId,
    })
    .from(dataPullReviews)
    .leftJoin(projectPulls, eq(projectPulls.threadId, dataPullReviews.pullId))
    .innerJoin(threads, eq(threads.id, dataPullReviews.threadId))
    .leftJoin(
      members,
      and(
        eq(members.id, threads.authorId),
        eq(members.workspaceId, ctx.actor.workspaceId),
      ),
    )
    .leftJoin(
      projectMembers,
      and(
        eq(projectMembers.projectId, project.id),
        eq(projectMembers.userId, members.id),
      ),
    )
    .leftJoin(
      channelMembers,
      and(
        eq(channelMembers.channelId, channel.id),
        eq(channelMembers.userId, members.id),
      ),
    )
    .leftJoin(builtinRdbMembers, eq(builtinRdbMembers.memberId, members.id))
    .where(
      and(
        eq(dataPullReviews.pullId, pull.threadId),
        eq(threads.parentThreadId, pull.threadId),
        eq(threads.channelId, thread.channelId),
        eq(threads.isPrivate, false),
        isNull(threads.deletedAt),
        // A cloud Agent's review never counts toward merging (P-260).
        isNull(threads.authorCloudAgentId),
        visiblePost(ctx.actor.memberId),
      ),
    )
    .orderBy(
      threads.authorId,
      desc(sql`${dataPullReviews.verdict} <> 'comment'`),
      desc(threads.createdAt),
      desc(threads.id),
    );
  const latestReviews: DataPullReviewState["latestReviews"] = [];
  let approval: DataPullReviewState["approval"] = "none",
    changesRequested = false;
  const ids = rdbIds(pull.changes);
  const builtin = ids.includes(ctx.actor.workspaceId);
  const external = ids.filter((id) => id !== ctx.actor.workspaceId);
  const required = new Set<string>();
  const readableExternal = new Set<string>();
  const validApproverIds = new Set<string>();
  const approved = new Set<string>();
  let externalMember = true;
  for (const id of external) {
    const access = await externalPullAccess(ctx, id);
    if (!access?.my_role) externalMember = false;
    if (access && access.status !== "archived") readableExternal.add(id);
    if (!access || access.require_review) required.add(id);
  }
  let externalStale = false;
  let externalCurrent = false;
  for (const review of reviews) {
    if (!review.memberId) continue;
    latestReviews.push({
      threadId: review.threadId,
      memberId: review.memberId,
      dataVersion: review.dataVersion,
      verdict: review.verdict,
    });
    if (
      !review.active ||
      !review.projectMember ||
      !review.channelMember ||
      review.memberId === thread.authorId
    )
      continue;
    if (review.verdict === "request_changes") changesRequested = true;
    if (review.verdict === "approve") {
      for (const id of review.externalMemberships ?? []) {
        if (
          !external.includes(id) ||
          !(await externalPullAccess(ctx, id, review.memberId))?.my_role
        )
          continue;
        if (
          review.dataVersion === pull.version &&
          (!review.fileHead || review.fileHead === review.reviewHead)
        ) {
          externalCurrent = true;
          if (readableExternal.has(id)) validApproverIds.add(review.memberId);
          if (required.has(id)) approved.add(id);
        } else externalStale = true;
      }
    }
    if (
      !builtin ||
      review.verdict !== "approve" ||
      !review.rdbMemberAtSubmission ||
      !(review.role === "owner" || review.rdbMember)
    )
      continue;
    if (
      review.dataVersion === pull.version &&
      (!review.fileHead || review.fileHead === review.reviewHead)
    ) {
      approval = "current";
      if (rdb) validApproverIds.add(review.memberId);
    } else if (approval === "none") approval = "stale";
  }
  const builtinApproved = approval === "current";
  if (!builtin)
    approval =
      externalCurrent && approved.size === required.size
        ? "current"
        : externalStale
          ? "stale"
          : "none";
  else if (required.size > approved.size && approval === "current")
    approval = externalStale ? "stale" : "none";
  // P-308: a reviewer learns which databases their own approval doesn't
  // count for because they aren't a member there (08 DR-12).
  const own = reviews.find(
    (review) =>
      review.memberId === ctx.actor.memberId &&
      review.memberId !== thread.authorId &&
      review.verdict === "approve" &&
      review.active &&
      review.projectMember &&
      review.channelMember,
  );
  let uncountedApproval: DataPullReviewState["uncountedApproval"];
  if (own) {
    const uncounted = { rdbIds: [] as string[], restricted: false };
    if (
      builtin &&
      rdb?.require_review &&
      !(own.rdbMemberAtSubmission && (own.role === "owner" || own.rdbMember))
    )
      uncounted.rdbIds.push(ctx.actor.workspaceId);
    for (const id of required) {
      const counted =
        (own.externalMemberships ?? []).includes(id) &&
        !!(await externalPullAccess(ctx, id, ctx.actor.memberId))?.my_role;
      if (counted) continue;
      if (readableExternal.has(id)) uncounted.rdbIds.push(id);
      else uncounted.restricted = true;
    }
    if (uncounted.rdbIds.length || uncounted.restricted)
      uncountedApproval = uncounted;
  }
  const awaiting = { rdbIds: [] as string[], restricted: false };
  if (builtin && rdb?.require_review && !builtinApproved)
    awaiting.rdbIds.push(ctx.actor.workspaceId);
  for (const id of required) {
    if (approved.has(id)) continue;
    if (readableExternal.has(id)) awaiting.rdbIds.push(id);
    else awaiting.restricted = true;
  }
  // A cloud Agent requests merges via approval cards rather than writing
  // directly (P-134); a local Agent's delegated run inherits its owner's role.
  const canWrite =
    !!project.role && !project.archived && !ctx.authenticatedMentionAgent;
  const open = pull.state === "open";
  const canReview: DataPullReviewState["canReview"] = [];
  if (
    available &&
    (open || pull.state === "closed" || pull.state === "merged") &&
    canWrite &&
    !channel.archived &&
    (await membership(ctx.db, ctx.actor.memberId, channel.id))
  ) {
    canReview.push("comment");
    if (open && thread.authorId !== ctx.actor.memberId)
      canReview.push("approve", "request_changes");
  }
  let reason: DataPullReviewState["mergeBlockReason"] = null;
  if (!open) reason = "not_open";
  else if (!canWrite) reason = "project_write_required";
  else if (!externalMember || (builtin && !rdb?.my_role))
    reason = "membership_required";
  else if (!available) reason = "unavailable";
  else if (changesRequested && !forCompletion) reason = "changes_requested";
  else if (
    (builtin && rdb?.require_review && !builtinApproved) ||
    approved.size !== required.size
  )
    reason = approval === "stale" ? "stale_approval" : "review_required";
  else if (changesRequested) reason = "changes_requested";
  return {
    state: {
      state: pull.state,
      approval,
      changesRequested,
      latestReviews,
      canReview,
      mergeAllowed: reason === null,
      mergeBlockReason: reason,
      ...(uncountedApproval && { uncountedApproval }),
      ...((awaiting.rdbIds.length > 0 || awaiting.restricted) && {
        awaitingApproval: awaiting,
      }),
    },
    validApproverIds,
  };
}
