import {
  AvatarBadge,
  AvatarGroup,
  AvatarGroupCount,
} from "@work-system/ui/components/ui/avatar";
import { Button } from "@work-system/ui/components/ui/button";
import { Popover, PopoverTrigger } from "@work-system/ui/components/ui/popover";
import { cn } from "@work-system/ui/lib/utils";
import { agentReviewNote } from "@work-system/ui/patterns/thread/thread-parts";
import { UserRoundPlus } from "lucide-react";
import type { ReactNode } from "react";
import { PersonAvatar } from "./person-avatar";
import {
  type Reviewer,
  type ReviewerState,
  reviewerStateLabel,
} from "./pr-types";

// Figma draws the dots with the solid badge colors, not the tinted badge surfaces.
const reviewerDot: Record<ReviewerState, string | null> = {
  approved: "bg-success",
  "changes-requested": "bg-destructive",
  commented: null,
  pending: "bg-(--badge-amber)",
};

export type ReviewerAvatarGroupProps = {
  reviewers: Reviewer[];
  /** `default` (32px) in the PR post, `sm` (24px) in the PR reply, `xs` (20px) in a Reviews row. */
  size?: "default" | "sm" | "xs";
  /**
   * ReviewerPopoverContent opened from the group. Without reviewers the group
   * becomes a Request a review button.
   */
  picker?: ReactNode;
  /** Marks the remaining avatars for compact Reviews rows to summarize. */
  collapseAfter?: number;
  className?: string;
};

/** Reviewers with dots for pending requests, approvals and change requests. Figma: Avatar Group. */
export function ReviewerAvatarGroup({
  reviewers,
  size = "default",
  picker,
  collapseAfter,
  className,
}: ReviewerAvatarGroupProps) {
  const overflow =
    collapseAfter === undefined ? [] : reviewers.slice(collapseAfter);
  const overflowDescription = overflow
    .map((reviewer) =>
      reviewer.cloudAgent
        ? `${reviewer.name} (Agent): ${reviewerStateLabel[reviewer.review]}. ${agentReviewNote}`
        : `${reviewer.name}: ${reviewerStateLabel[reviewer.review]}`,
    )
    .join(", ");
  const group = (
    <AvatarGroup
      data-slot="reviewers"
      aria-label="Reviewers"
      className={cn("shrink-0", className)}
    >
      {reviewers.map((reviewer, index) => {
        // Plain-text places name a cloud agent "{alias} (Agent)" (P-249). Its review has
        // no dot because it does not count toward merging (P-260).
        let description = `${reviewer.name}: ${reviewerStateLabel[reviewer.review]}`;
        let dot = reviewerDot[reviewer.review];
        if (reviewer.cloudAgent) {
          description = `${reviewer.name} (Agent): ${reviewerStateLabel[reviewer.review]}. ${agentReviewNote}`;
          dot = null;
        }
        return (
          <PersonAvatar
            key={reviewer.name}
            person={reviewer}
            size={size}
            data-reviewer-overflow={
              collapseAfter !== undefined && index >= collapseAfter
                ? ""
                : undefined
            }
            role="img"
            title={description}
            aria-label={description}
          >
            {dot !== null && <AvatarBadge className={dot} />}
          </PersonAvatar>
        );
      })}
      {overflow.length > 0 && (
        <AvatarGroupCount
          className="hidden"
          role="img"
          aria-label={overflowDescription}
          title={overflowDescription}
        >
          +{overflow.length}
        </AvatarGroupCount>
      )}
    </AvatarGroup>
  );
  if (picker === undefined) {
    return group;
  }
  return (
    <Popover>
      {reviewers.length === 0 ? (
        <PopoverTrigger
          render={
            <Button
              variant="ghost"
              size={size === "sm" ? "icon-sm" : "icon"}
              aria-label="Request a review"
              title="Request a review"
            />
          }
        >
          <UserRoundPlus />
        </PopoverTrigger>
      ) : (
        <PopoverTrigger
          render={
            <button
              type="button"
              aria-label="Reviewers"
              className="rounded-full outline-hidden focus-visible:ring-3 focus-visible:ring-ring/50"
            />
          }
        >
          {group}
        </PopoverTrigger>
      )}
      {picker}
    </Popover>
  );
}
