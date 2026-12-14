import { Separator } from "@work-system/ui/components/ui/separator";
import { cn } from "@work-system/ui/lib/utils";
import type { ReactNode } from "react";
import { PRStatus } from "./pr-status";
import type { PullRequestState, Reviewer } from "./pr-types";
import { ReviewerAvatarGroup } from "./reviewer-avatar-group";

export type ReviewSummaryProps = {
  state: PullRequestState;
  /** Base branch for "Conflicts with {base}". */
  baseBranch?: string;
  reviewers: Reviewer[];
  /** `default` in the PR post, `sm` in the PR reply of an Issue thread. */
  size?: "default" | "sm";
  /** MergeButton. Only the PR post shows it. */
  mergeButton?: ReactNode;
  /** ReviewerPopoverContent opened from the reviewers. */
  reviewerPicker?: ReactNode;
  dataApply?: { failure?: ReactNode };
  className?: string;
};

/** Status, reviewers, and merge action at the end of a PR header. Figma: Review Summary. */
export function ReviewSummary({
  state,
  baseBranch,
  reviewers,
  size = "default",
  mergeButton,
  reviewerPicker,
  dataApply,
  className,
}: ReviewSummaryProps) {
  return (
    <div
      data-slot="review-summary"
      className={cn(
        "flex shrink-0 items-center gap-4",
        className,
        dataApply &&
          "w-full gap-2 @max-[480px]/pr-post:flex-col @max-[480px]/pr-post:items-stretch",
      )}
    >
      <PRStatus
        state={state}
        baseBranch={baseBranch}
        size={size}
        className={
          dataApply &&
          "min-w-0 px-0 [&>svg]:shrink-0 [&>span]:whitespace-normal [&>span]:wrap-anywhere [&>svg]:text-muted-foreground"
        }
      />
      {(reviewers.length > 0 || reviewerPicker !== undefined) && (
        <>
          <Separator
            orientation="vertical"
            className={dataApply && "@max-[480px]/pr-post:hidden"}
          />
          <ReviewerAvatarGroup
            reviewers={reviewers}
            size={size}
            picker={reviewerPicker}
          />
        </>
      )}
      {dataApply ? (
        <>
          {dataApply.failure !== undefined && (
            <div data-slot="merge-failure-row" className="w-full">
              {dataApply.failure}
            </div>
          )}
          <div
            data-slot="data-apply-actions"
            className={cn(
              "min-w-0 @max-[480px]/pr-post:w-full has-data-[slot=merge-failure]:w-full",
              dataApply.failure !== undefined && "w-full",
            )}
          >
            {mergeButton}
          </div>
        </>
      ) : (
        mergeButton
      )}
    </div>
  );
}
