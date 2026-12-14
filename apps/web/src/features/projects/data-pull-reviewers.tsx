import {
  type DataPullReviewState,
  dataPullCommands,
} from "@work-system/protocol/data-pulls";
import { ActivityRow } from "@work-system/ui/patterns/pr/activity-row";
import type { Reviewer } from "@work-system/ui/patterns/pr/pr-types";

import { ReviewerPopoverContent } from "@work-system/ui/patterns/pr/reviewer-popover";
import type { ThreadPerson } from "@work-system/ui/patterns/thread/thread-parts";
import { failureText } from "../../action-failure";
import { CommandError, refusedInput } from "../../api";
import type { ScreenProps } from "../../feature";
import { LoadErrorLine } from "../../load-error";
import { createUuid } from "../../uuid";
import { activityTimestamp } from "../timestamps";
import { useAction, useData } from "./data";

export function useDataPullReviewers({
  p,
  pullId,
  reviews,
  person,
  membersLoadState,
  onRetryMembers,
}: {
  p: ScreenProps;
  pullId: string;
  reviews: DataPullReviewState["latestReviews"];
  person: (id: string) => ThreadPerson;
  membersLoadState?: "loading" | "error";
  onRetryMembers?: () => void;
}) {
  const full = useData(p, dataPullCommands.reviewRoster, {
    pullRequestId: pullId,
    includeThreadActivity: true,
  });
  const olderServer =
    full.error instanceof CommandError &&
    full.error.code === "invalid_input" &&
    /Unrecognized keys?:.*"includeThreadActivity"/.test(
      refusedInput(full.error),
    );
  const legacy = useData(
    p,
    dataPullCommands.reviewRoster,
    { pullRequestId: pullId },
    olderServer,
  );
  const roster = olderServer ? legacy : full;
  const action = useAction(p);
  if (roster.error) {
    // The standalone review feature is additive for an older server.
    if (roster.error instanceof CommandError && roster.error.status === 404)
      return { reviewers: [] };
    return {
      reviewers: [],
      activity: (
        <LoadErrorLine
          message="Couldn't load reviewers."
          error={roster.error}
          onRetry={() => void roster.refetch()}
        />
      ),
    };
  }
  if (!roster.data) return { reviewers: [] };
  const { canManage, candidates, pending, activities, validApproverIds } =
    roster.data;
  const approvals = new Set(validApproverIds);
  const requested = new Map(
    pending.map(({ memberId, requestId }) => [memberId, requestId]),
  );
  const decisions = new Map<string, Exclude<Reviewer["review"], "pending">>();
  for (const review of reviews)
    decisions.set(
      review.memberId,
      review.verdict === "approve" && approvals.has(review.memberId)
        ? "approved"
        : review.verdict === "request_changes"
          ? "changes-requested"
          : "commented",
    );
  const reviewers: Reviewer[] = [
    ...new Set([...requested.keys(), ...decisions.keys()]),
  ].map((id) => ({
    ...person(id),
    review: requested.has(id) ? "pending" : (decisions.get(id) ?? "commented"),
  }));
  function request(memberId: string, requestId?: string) {
    if (action.isPending) return;
    const input = {
      pullRequestId: pullId,
      memberId,
      requestId: requestId ?? createUuid(),
      remove: requestId !== undefined,
    };
    action.mutate(() => p.command(dataPullCommands.requestReview, input));
  }
  return {
    reviewers,
    submittedReviews: roster.data.submittedReviews,
    picker: canManage ? (
      <ReviewerPopoverContent
        candidates={candidates.map((id) => ({
          ...person(id),
          id,
          requested: requested.has(id),
          review: decisions.get(id),
        }))}
        emptyMessage="No one else in this project can review"
        loadState={membersLoadState}
        onRetry={onRetryMembers}
        onToggleReviewer={(id) => request(id, requested.get(id))}
        onRequestAgain={(id) => request(id)}
      />
    ) : undefined,
    activity: (
      <>
        {roster.data.stateActivity?.map((row) => {
          const label = {
            opened: "Opened",
            draft_opened: "Draft opened",
            draft: "Converted to draft",
            ready: "Marked as ready for review",
            merged: "Merged",
            closed: "Closed",
            reopened: "Reopened",
          }[row.kind];
          const kind =
            row.kind === "draft_opened"
              ? "draft-opened"
              : row.kind === "draft"
                ? "converted-to-draft"
                : row.kind === "ready"
                  ? "ready-for-review"
                  : row.kind;
          return (
            <div key={row.id} data-activity-id={row.id}>
              <ActivityRow
                kind={kind}
                actor={person(row.actorId)}
                {...activityTimestamp(row.createdAt)}
              >
                {label}
                {row.byIssueStatus && " by changing the issue status"}
              </ActivityRow>
            </div>
          );
        })}
        {action.error && (
          <p role="alert" className="text-sm text-destructive">
            {failureText("Couldn't update the review request.", action.error)}
          </p>
        )}
        {activities.length > 0 && (
          <section aria-label="Review request activity">
            {activities.map((row) => (
              <ActivityRow
                key={row.id}
                kind={row.kind}
                actor={person(row.actorId)}
                {...activityTimestamp(row.createdAt)}
              >
                {row.kind === "review-requested"
                  ? `Requested a review from ${person(row.memberId).name}`
                  : `Removed the review request for ${person(row.memberId).name}`}
              </ActivityRow>
            ))}
          </section>
        )}
      </>
    ),
  };
}
