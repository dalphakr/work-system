import { Spinner } from "@work-system/ui/components/ui/spinner";
import { cn } from "@work-system/ui/lib/utils";
import {
  Circle,
  CircleCheck,
  CircleDashed,
  CircleDot,
  CircleX,
  GitMerge,
  GitPullRequest,
  GitPullRequestDraft,
  type LucideIcon,
} from "lucide-react";
import type { IssuePullRequestStage, IssueStatus } from "./issue-types";

const statusIcon: Record<IssueStatus, LucideIcon> = {
  backlog: CircleDashed,
  todo: Circle,
  "in-progress": CircleDot,
  "need-review": GitPullRequest,
  completed: CircleCheck,
  closed: CircleX,
};

function itemIcon(
  status: IssueStatus,
  pullRequest: IssuePullRequestStage | undefined,
): LucideIcon {
  if (status === "in-progress" && pullRequest === "draft") {
    return GitPullRequestDraft;
  }
  if (status === "completed" && pullRequest === "merged") {
    return GitMerge;
  }
  return statusIcon[status];
}

export type IssueStatusIconProps = {
  status: IssueStatus;
  /**
   * `item` is used inside issue items and rows and reflects the linked pull
   * request. `group` is the plain status icon of an issue group title.
   */
  variant?: "item" | "group";
  pullRequest?: IssuePullRequestStage;
  /** Shows a spinner while a status change waits for GitHub to merge or close the pull request. */
  pending?: boolean;
  className?: string;
};

export function IssueStatusIcon({
  status,
  variant = "item",
  pullRequest,
  pending = false,
  className,
}: IssueStatusIconProps) {
  if (pending) {
    return (
      <Spinner className={cn("size-4 text-secondary-foreground", className)} />
    );
  }
  const Icon =
    variant === "item" ? itemIcon(status, pullRequest) : statusIcon[status];
  return (
    <Icon
      aria-hidden
      className={cn(
        "size-4",
        variant === "group" && "text-muted-foreground",
        variant === "item" && "text-secondary-foreground",
        variant === "item" &&
          status === "need-review" &&
          pullRequest === "open" &&
          "text-success-foreground",
        className,
      )}
    />
  );
}
