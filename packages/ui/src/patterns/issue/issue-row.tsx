import "./project-list-rows.css";
import { Badge } from "@work-system/ui/components/ui/badge";
import {
  DropdownMenu,
  DropdownMenuTrigger,
} from "@work-system/ui/components/ui/dropdown-menu";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemMedia,
} from "@work-system/ui/components/ui/item";
import { cn } from "@work-system/ui/lib/utils";
import type { ThreadSize } from "@work-system/ui/patterns/thread/thread-parts";
import { Check, TriangleAlert, X } from "lucide-react";
import type { ComponentProps, ReactNode } from "react";
import { IssueAssigneeButton } from "./issue-assignee";
import { IssueDueDateBadge } from "./issue-due-badge";
import { IssueIcons } from "./issue-icons";
import {
  type IssueLinkProps,
  IssueTitle,
  issueLinkContainerClassName,
} from "./issue-link";
import type {
  IssuePendingAction,
  IssueReviewSummary,
  IssueSummary,
} from "./issue-types";

export type IssueRowData = IssueSummary & {
  /** Review result of the linked pull request. Hidden while a merge or close is running. */
  reviewSummary?: IssueReviewSummary;
  isPrivate?: boolean;
  /** Relative time the issue was completed or closed. Replaces the badges in the Done section. */
  endedAt?: string;
};

/**
 * Other props go to the row element, so a ContextMenuTrigger can render the row
 * with `render={<IssueRow … />}`.
 */
export type IssueRowProps = Pick<IssueLinkProps, "href" | "onOpen"> &
  Omit<ComponentProps<"div">, "children" | "className"> & {
    issue: IssueRowData;
    /** Defaults to issue.titlePending when the caller passes the query result. */
    titlePending?: boolean;
    /** Inline editor supplied by the host while renaming this issue (IS-09). */
    titleEditor?: ReactNode;
    /** Only the standard (main-tab) list may switch to the wide arrangement. */
    size?: ThreadSize;
    /** The issue is open in the split tab. */
    selected?: boolean;
    /** Shows the assignee button before the due date. The project's Issues show it, My issues doesn't. */
    showAssignee?: boolean;
    priorityMenu?: ReactNode;
    statusMenu?: ReactNode;
    /** AssigneePopoverContent opened from the assignee's avatar. */
    assigneePicker?: ReactNode;
    /** DropdownMenuContent opened from the Merge failed badge. */
    mergeFailureMenu?: ReactNode;
    /** PopoverContent opened from the due date badge. */
    duePicker?: ReactNode;
    className?: string;
  };

/** Ready to merge or Changes requested, shown on issue and pull request rows. */
export function ReviewSummaryBadge({
  summary,
}: {
  summary: IssueReviewSummary;
}) {
  const changesRequested = summary === "changes-requested";
  const label = changesRequested ? "Changes requested" : "Ready to merge";
  const Icon = changesRequested ? X : Check;
  return (
    <Badge
      data-slot="review-summary-badge"
      variant={changesRequested ? "destructive" : "green"}
      title={label}
      aria-label={label}
    >
      <Icon aria-hidden />
      <span data-slot="review-summary-label">{label}</span>
    </Badge>
  );
}

/** Merging, Closing, or the Merge failed badge with its menu (LI-05, ST-09). */
export function IssuePendingBadge({
  pending,
  menu,
}: {
  pending: IssuePendingAction;
  menu?: ReactNode;
}) {
  if (pending === "merging") {
    return <Badge variant="secondary">Merging</Badge>;
  }
  if (pending === "closing") {
    return <Badge variant="secondary">Closing</Badge>;
  }
  const badge = (
    <Badge
      variant="destructive"
      className="relative z-10"
      render={<button type="button" />}
    >
      <TriangleAlert />
      Merge failed
    </Badge>
  );
  if (menu === undefined) {
    return badge;
  }
  return (
    <DropdownMenu>
      <DropdownMenuTrigger render={badge} />
      {menu}
    </DropdownMenu>
  );
}

/**
 * An issue as one line of an issue list. Figma: Issue Row (candidate pattern of My issues).
 */
export function IssueRow({
  issue,
  titlePending = issue.titlePending,
  titleEditor,
  size = "standard",
  href,
  onOpen,
  selected = false,
  showAssignee = false,
  priorityMenu,
  statusMenu,
  assigneePicker,
  mergeFailureMenu,
  duePicker,
  className,
  ...rowProps
}: IssueRowProps) {
  const running = issue.pending === "merging" || issue.pending === "closing";
  const hasStatus =
    issue.reviewSummary !== undefined ||
    issue.pending !== undefined ||
    issue.isPrivate === true ||
    issue.isCurrent === true;
  const hasBadges = hasStatus || showAssignee || issue.due !== undefined;

  return (
    <Item
      {...rowProps}
      data-slot="issue-row"
      data-list-size={size}
      data-has-badges={(issue.endedAt === undefined && hasStatus) || undefined}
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
        data-slot="issue-meta"
        className="min-w-33 justify-start gap-1"
      >
        <div data-slot="list-row-icons" className="flex items-center gap-1">
          <IssueIcons
            priority={issue.priority}
            status={issue.status}
            pullRequest={issue.pullRequest}
            pending={running}
            disabled={titlePending}
            priorityMenu={priorityMenu}
            statusMenu={statusMenu}
          />
        </div>
        <span
          data-slot="issue-id"
          data-list-row-id=""
          className="shrink-0 text-sm text-muted-foreground tabular-nums"
        >
          {issue.id}
        </span>
      </ItemMedia>
      <ItemContent
        data-slot="list-row-title"
        className="min-w-0 @max-xl:col-span-2"
      >
        {titleEditor ?? (
          <IssueTitle
            issue={issue}
            titlePending={titlePending}
            href={href}
            onOpen={onOpen}
            showTitleOnHover
          />
        )}
      </ItemContent>
      {issue.endedAt !== undefined && (
        <ItemActions
          data-slot="issue-status-slot"
          className="gap-2 text-sm text-muted-foreground @max-xl:col-span-2 @max-xl:col-start-2 justify-end"
        >
          {showAssignee && (
            <span data-slot="issue-assignee">
              <IssueAssigneeButton
                assignee={issue.assignee}
                picker={assigneePicker}
                disabled={titlePending}
              />
            </span>
          )}
          <span data-slot="issue-ended">{issue.endedAt}</span>
        </ItemActions>
      )}
      {issue.endedAt === undefined && hasBadges && (
        <ItemActions
          data-slot="issue-status-slot"
          className="relative z-10 min-w-0 flex-wrap justify-end gap-y-1 @max-xl:col-span-2 @max-xl:col-start-2 @max-xl:row-start-2"
        >
          {hasStatus && (
            <div
              data-slot="issue-status"
              className="mr-auto flex min-w-0 flex-wrap items-center gap-2 gap-y-1 @xl:mr-0"
            >
              {issue.pending === undefined &&
                issue.reviewSummary !== undefined && (
                  <ReviewSummaryBadge summary={issue.reviewSummary} />
                )}
              {issue.pending !== undefined && (
                <IssuePendingBadge
                  pending={issue.pending}
                  menu={mergeFailureMenu}
                />
              )}
              {(issue.isCurrent === true || issue.isPrivate === true) && (
                <div
                  data-slot="issue-optional-badges"
                  className="flex flex-wrap items-center gap-2"
                >
                  {issue.isPrivate === true && (
                    <Badge data-slot="issue-private" variant="secondary">
                      Private
                    </Badge>
                  )}
                  {issue.isCurrent === true && (
                    <Badge data-slot="issue-current" variant="secondary">
                      Current
                    </Badge>
                  )}
                </div>
              )}
            </div>
          )}
          {showAssignee && (
            <span data-slot="issue-assignee">
              <IssueAssigneeButton
                assignee={issue.assignee}
                picker={assigneePicker}
                disabled={titlePending}
              />
            </span>
          )}
          {(issue.due !== undefined || showAssignee) && (
            <div
              data-slot="issue-due"
              className="flex min-w-20 shrink-0 justify-end"
            >
              <IssueDueDateBadge
                due={issue.due}
                picker={duePicker}
                disabled={titlePending}
              />
            </div>
          )}
        </ItemActions>
      )}
    </Item>
  );
}
