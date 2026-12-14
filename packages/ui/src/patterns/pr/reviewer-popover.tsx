import { Button } from "@work-system/ui/components/ui/button";
import {
  Empty,
  EmptyContent,
  EmptyHeader,
  EmptyTitle,
} from "@work-system/ui/components/ui/empty";
import { Skeleton } from "@work-system/ui/components/ui/skeleton";
import type { IssueMember } from "@work-system/ui/patterns/issue/issue-types";
import { RotateCw } from "lucide-react";
import { MemberPickerContent } from "./member-picker";
import { type ReviewerState, reviewerStateLabel } from "./pr-types";

export type ReviewerCandidate = IssueMember & {
  /** The member is requested as a reviewer. */
  requested: boolean;
  /** Latest review the member submitted, if any. */
  review?: Exclude<ReviewerState, "pending">;
};

function candidateDescription(candidate: ReviewerCandidate) {
  if (candidate.requested) return reviewerStateLabel.pending;
  if (candidate.review !== undefined) {
    return reviewerStateLabel[candidate.review];
  }
  return undefined;
}

export type ReviewerPopoverContentProps = {
  /** Eligible project members, except the author. */
  candidates: ReviewerCandidate[];
  emptyMessage?: string;
  /** Requests a review, or removes the request when the member is already requested. */
  onToggleReviewer?: (memberId: string) => void;
  onRequestAgain?: (memberId: string) => void;
  /** The members are loading, or failed to load (v0.1 03, 리뷰어 Popover). */
  loadState?: "loading" | "error";
  /** Try again after the members failed to load. */
  onRetry?: () => void;
};

function ReviewerListState({
  loadState,
  onRetry,
}: {
  loadState: "loading" | "error";
  onRetry?: () => void;
}) {
  if (loadState === "loading") {
    return (
      <div aria-busy="true" className="flex flex-col p-1">
        {["w-32", "w-24", "w-28"].map((width) => (
          <div key={width} className="flex items-center gap-2 px-2 py-1.5">
            <Skeleton className="size-5 rounded-full" />
            <Skeleton className={`h-4 ${width}`} />
          </div>
        ))}
      </div>
    );
  }
  return (
    <Empty role="alert" className="min-h-0 py-6">
      <EmptyHeader>
        <EmptyTitle>Couldn't load members</EmptyTitle>
      </EmptyHeader>
      {onRetry && (
        <EmptyContent>
          <Button variant="outline" size="sm" onClick={onRetry}>
            <RotateCw data-icon="inline-start" />
            Try again
          </Button>
        </EmptyContent>
      )}
    </Empty>
  );
}

/** Opened from the reviewer avatar group of a pull request. */
export function ReviewerPopoverContent({
  candidates,
  emptyMessage = "No one else in this project has connected GitHub",
  onToggleReviewer,
  onRequestAgain,
  loadState,
  onRetry,
}: ReviewerPopoverContentProps) {
  return (
    <MemberPickerContent
      width="wide"
      placeholder="Search members"
      emptyMessage={emptyMessage}
      listState={
        loadState && (
          <ReviewerListState loadState={loadState} onRetry={onRetry} />
        )
      }
      onSelect={onToggleReviewer}
      options={candidates.map((candidate) => ({
        member: candidate,
        checked: candidate.requested,
        description: candidateDescription(candidate),
        action: candidate.review !== undefined && (
          <Button
            variant="ghost"
            size="icon-xs"
            aria-label={`Request again from ${candidate.name}`}
            title="Request again"
            onClick={(event) => {
              event.stopPropagation();
              onRequestAgain?.(candidate.id);
            }}
          >
            <RotateCw />
          </Button>
        ),
      }))}
    />
  );
}
