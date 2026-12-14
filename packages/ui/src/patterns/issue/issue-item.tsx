import { Badge } from "@work-system/ui/components/ui/badge";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemMedia,
} from "@work-system/ui/components/ui/item";
import { cn } from "@work-system/ui/lib/utils";
import type { ReactNode } from "react";
import { IssueAssigneeButton } from "./issue-assignee";
import { IssueDueDateBadge } from "./issue-due-badge";
import { IssueIcons } from "./issue-icons";
import {
  type IssueLinkProps,
  IssueTitle,
  issueLinkContainerClassName,
} from "./issue-link";
import { IssuePendingBadge } from "./issue-row";
import type { IssueSummary } from "./issue-types";

export type IssueItemProps = Pick<IssueLinkProps, "href" | "onOpen"> & {
  issue: IssueSummary;
  /** Defaults to issue.titlePending when the caller passes the query result. */
  titlePending?: boolean;
  /** Inline editor supplied by the host while renaming this issue (IS-09). */
  titleEditor?: ReactNode;
  priorityMenu?: ReactNode;
  statusMenu?: ReactNode;
  /** AssigneePopoverContent opened from the assignee button. */
  assigneePicker?: ReactNode;
  /** PopoverContent opened from the due date badge. */
  duePicker?: ReactNode;
  className?: string;
};

/**
 * One-line summary of an issue attached to a thread. Figma: Issue Item. The
 * assignee button before the due date is not in Figma yet (P-022). While a merge
 * or close runs, the status shows a spinner and a badge (ST-07).
 */
export function IssueItem({
  issue,
  titlePending = issue.titlePending,
  titleEditor,
  href,
  onOpen,
  priorityMenu,
  statusMenu,
  assigneePicker,
  duePicker,
  className,
}: IssueItemProps) {
  const running = issue.pending === "merging" || issue.pending === "closing";
  return (
    <Item
      data-slot="issue-item"
      variant="outline"
      className={cn("flex-nowrap", issueLinkContainerClassName, className)}
    >
      <ItemMedia
        data-slot="issue-meta"
        className="min-w-30.5 justify-start gap-1"
      >
        <IssueIcons
          priority={issue.priority}
          status={issue.status}
          pullRequest={issue.pullRequest}
          pending={running}
          disabled={titlePending}
          priorityMenu={priorityMenu}
          statusMenu={statusMenu}
        />
        <span className="shrink-0 text-sm text-muted-foreground">
          {issue.id}
        </span>
      </ItemMedia>
      <ItemContent className="min-w-0">
        {titleEditor ?? (
          <IssueTitle
            issue={issue}
            titlePending={titlePending}
            href={href}
            onOpen={onOpen}
          />
        )}
      </ItemContent>
      <ItemActions data-slot="issue-actions" className="gap-2">
        {(issue.pending === "merging" || issue.pending === "closing") && (
          <IssuePendingBadge pending={issue.pending} />
        )}
        {issue.isCurrent === true && <Badge variant="secondary">Current</Badge>}
        <IssueAssigneeButton
          assignee={issue.assignee}
          picker={assigneePicker}
          disabled={titlePending}
        />
        <IssueDueDateBadge
          due={issue.due}
          picker={duePicker}
          disabled={titlePending}
        />
      </ItemActions>
    </Item>
  );
}
