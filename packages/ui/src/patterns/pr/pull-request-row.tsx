import {
  Item,
  ItemActions,
  ItemContent,
  ItemMedia,
  ItemTitle,
} from "@work-system/ui/components/ui/item";
import { Spinner } from "@work-system/ui/components/ui/spinner";
import { cn } from "@work-system/ui/lib/utils";
import { ListGroup } from "@work-system/ui/patterns/issue/issue-group";
import {
  IssueLink,
  type IssueLinkProps,
  issueLinkContainerClassName,
} from "@work-system/ui/patterns/issue/issue-link";
import { ReviewSummaryBadge } from "@work-system/ui/patterns/issue/issue-row";
import {
  ThreadAuthorName,
  type ThreadPerson,
  type ThreadSize,
  ThreadStackAvatar,
} from "@work-system/ui/patterns/thread/thread-parts";
import {
  Check,
  CircleCheck,
  GitMerge,
  GitPullRequest,
  GitPullRequestClosed,
  GitPullRequestDraft,
  type LucideIcon,
  UserRound,
  X,
} from "lucide-react";
import type { ComponentProps, ReactNode } from "react";
import { LineChanges } from "./changed-files";
import { PRTimestamp } from "./pr-timestamp";
import type { PullRequestState, Reviewer } from "./pr-types";
import { ReviewerAvatarGroup } from "./reviewer-avatar-group";

export type PullRequestRowData = {
  id: string;
  /** Issue ID of the pull request, for example "PRA-002". */
  issueId: string;
  /** Title of the issue. */
  title: string;
  state: PullRequestState;
  /** To review shows the author. */
  author?: ThreadPerson;
  /** Created shows the reviewers. */
  reviewers?: Reviewer[];
  additions?: number;
  deletions?: number;
  /** Relative time of the last commit, review, comment, or state change, for example "2 hours ago". */
  lastActivity: string;
  compactActivity?: string;
  lastActivityTitle?: string;
};

/** PR tab icon of PT-09: draft, open, merged, or closed. */
export function PullRequestIcon({
  state,
  className,
}: {
  state: PullRequestState;
  className?: string;
}) {
  if (state === "merging") {
    return (
      <Spinner className={cn("size-4 text-secondary-foreground", className)} />
    );
  }
  if (state === "draft") {
    return (
      <GitPullRequestDraft
        aria-hidden
        className={cn("size-4 text-secondary-foreground", className)}
      />
    );
  }
  if (state === "merged") {
    return (
      <GitMerge
        aria-hidden
        className={cn("size-4 text-secondary-foreground", className)}
      />
    );
  }
  if (state === "closed") {
    return (
      <GitPullRequestClosed
        aria-hidden
        className={cn("size-4 text-secondary-foreground", className)}
      />
    );
  }
  return (
    <GitPullRequest
      aria-hidden
      className={cn("size-4 text-success-foreground", className)}
    />
  );
}

/** Other props go to the row element, so a ContextMenuTrigger can render the row. */
export type PullRequestRowProps = Pick<IssueLinkProps, "href" | "onOpen"> &
  Omit<ComponentProps<"div">, "children" | "className"> & {
    pullRequest: PullRequestRowData;
    /** Only the standard (main-tab) list may switch to the wide arrangement. */
    size?: ThreadSize;
    /** The pull request is open in the split tab. */
    selected?: boolean;
    className?: string;
  };

/** A pull request as one line of Reviews. Same structure as the Issue row. */
export function PullRequestRow({
  pullRequest,
  size = "standard",
  href,
  onOpen,
  selected = false,
  className,
  ...rowProps
}: PullRequestRowProps) {
  const reviewers = pullRequest.reviewers ?? [];
  return (
    <Item
      {...rowProps}
      data-slot="pull-request-row"
      data-list-size={size}
      render={<li />}
      size="xs"
      variant={selected ? "muted" : "default"}
      aria-current={selected ? "true" : undefined}
      className={cn(
        "grid min-w-0 grid-cols-list-item items-center in-data-[slot=issue-list]:col-span-full",
        issueLinkContainerClassName,
        className,
      )}
    >
      <ItemMedia
        data-slot="pull-request-meta"
        className="min-w-33 justify-start gap-1"
      >
        <span
          data-slot="list-row-icons"
          className="flex size-7 shrink-0 items-center justify-center"
        >
          <PullRequestIcon state={pullRequest.state} />
        </span>
        <span
          data-list-row-id=""
          className="shrink-0 text-sm text-muted-foreground"
        >
          {pullRequest.issueId}
        </span>
      </ItemMedia>
      <ItemContent
        data-slot="list-row-title"
        className="min-w-0 @max-2xl:col-span-2"
      >
        <ItemTitle className="block w-full truncate" title={pullRequest.title}>
          <IssueLink href={href} onOpen={onOpen}>
            {pullRequest.title}
          </IssueLink>
        </ItemTitle>
      </ItemContent>
      <ItemActions
        data-slot="pull-request-status-slot"
        className="min-w-0 gap-2"
      >
        <span
          data-slot="review-row-narrow-id"
          className="hidden shrink-0 truncate text-xs text-muted-foreground tabular-nums"
          title={pullRequest.issueId}
        >
          {pullRequest.issueId}
        </span>
        {(pullRequest.state === "ready-to-merge" ||
          pullRequest.state === "changes-requested") && (
          <div data-slot="review-row-badge" className="shrink-0">
            <ReviewSummaryBadge summary={pullRequest.state} />
          </div>
        )}
        <div data-slot="review-row-extras" className="min-w-0 flex-1">
          <div
            data-slot="review-row-detail-track"
            className="flex h-6 min-w-0 items-center gap-x-2"
          >
            {(pullRequest.author !== undefined || reviewers.length > 0) && (
              <div
                data-slot="review-row-people"
                className="flex h-6 min-w-0 max-w-full items-center gap-1"
              >
                {pullRequest.author !== undefined && (
                  <>
                    <span
                      role="img"
                      aria-label={pullRequest.author.name}
                      title={pullRequest.author.name}
                    >
                      <span aria-hidden="true" className="flex">
                        <ThreadStackAvatar
                          person={pullRequest.author}
                          size="xs"
                        />
                      </span>
                    </span>
                    {pullRequest.author.isGitHub && (
                      <ThreadAuthorName
                        person={pullRequest.author}
                        className="max-w-28 truncate text-xs"
                      />
                    )}
                  </>
                )}
                {reviewers.length > 0 && (
                  <ReviewerAvatarGroup
                    reviewers={reviewers}
                    size="xs"
                    collapseAfter={1}
                    className="min-w-0 max-w-full"
                  />
                )}
              </div>
            )}
            {pullRequest.additions !== undefined &&
              pullRequest.deletions !== undefined && (
                <div
                  data-slot="review-row-counts"
                  className="ml-auto flex h-6 shrink-0 items-center"
                >
                  <LineChanges
                    additions={pullRequest.additions}
                    deletions={pullRequest.deletions}
                  />
                </div>
              )}
          </div>
        </div>
        <PRTimestamp
          title={pullRequest.lastActivityTitle}
          compactText={pullRequest.compactActivity}
          href={href}
          onOpen={onOpen}
          className="review-row-time ml-auto shrink-0 text-right text-xs whitespace-nowrap text-muted-foreground tabular-nums"
        >
          {pullRequest.lastActivity}
        </PRTimestamp>
      </ItemActions>
    </Item>
  );
}

/** Groups of Reviews (LI-08): To review, then Created. */
export type PullRequestGroupKind =
  | "review-requested"
  | "reviewed"
  | "ready-to-merge"
  | "changes-requested"
  | "waiting-for-review"
  | "draft"
  | "merged"
  | "closed";

const groupTitle: Record<
  PullRequestGroupKind,
  { label: string; icon: LucideIcon }
> = {
  "review-requested": { label: "Review requested", icon: UserRound },
  reviewed: { label: "Reviewed", icon: CircleCheck },
  "ready-to-merge": { label: "Ready to merge", icon: Check },
  "changes-requested": { label: "Changes requested", icon: X },
  "waiting-for-review": { label: "Waiting for review", icon: GitPullRequest },
  draft: { label: "Draft", icon: GitPullRequestDraft },
  merged: { label: "Merged", icon: GitMerge },
  closed: { label: "Closed", icon: GitPullRequestClosed },
};

export type PullRequestGroupProps = {
  kind: PullRequestGroupKind;
  count: number;
  /** PullRequestRow elements. */
  children: ReactNode;
  className?: string;
};

/** Pull requests of one Reviews group under a title row. */
export function PullRequestGroup({ kind, ...props }: PullRequestGroupProps) {
  const { label, icon: Icon } = groupTitle[kind];
  return (
    <ListGroup
      icon={<Icon aria-hidden className="size-4 text-muted-foreground" />}
      label={label}
      {...props}
    />
  );
}
