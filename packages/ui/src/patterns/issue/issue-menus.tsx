import { ContextMenuItem } from "@work-system/ui/components/ui/context-menu";
import {
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
} from "@work-system/ui/components/ui/dropdown-menu";
import { PersonAvatar } from "@work-system/ui/patterns/pr/person-avatar";
import { Check, GitPullRequest, RotateCw, UserRound } from "lucide-react";
import type { ReactNode } from "react";
import { IssuePriorityIcon } from "./issue-priority-icon";
import { IssueStatusIcon } from "./issue-status-icon";
import {
  type IssueMember,
  type IssuePriority,
  type IssuePullRequestStage,
  type IssueStatus,
  issuePriorityLabel,
  issueStatusLabel,
} from "./issue-types";

type MenuOptionProps = {
  icon: ReactNode;
  label: string;
  /** Second line that tells what the choice does. */
  description?: string;
  checked?: boolean;
  disabled?: boolean;
  onClick?: () => void;
};

/** Menu item with a 20px icon column, a label with an optional second line, and a check for the current value. */
function MenuOption({
  icon,
  label,
  description,
  checked = false,
  disabled = false,
  onClick,
}: MenuOptionProps) {
  return (
    <DropdownMenuItem disabled={disabled} onClick={onClick}>
      <span className="flex w-5 shrink-0 justify-center">{icon}</span>
      <span className="flex min-w-0 flex-1 flex-col">
        <span>{label}</span>
        {description !== undefined && (
          <span className="text-muted-foreground">{description}</span>
        )}
      </span>
      {checked && (
        <span className="flex w-5 shrink-0 justify-center">
          <Check aria-label="Current" />
        </span>
      )}
    </DropdownMenuItem>
  );
}

const menuStatuses: IssueStatus[] = [
  "backlog",
  "todo",
  "in-progress",
  "need-review",
  "completed",
  "closed",
];

export type IssueStatusMenuItemsProps = {
  status: IssueStatus;
  onStatusChange?: (status: IssueStatus) => void;
  /**
   * Stage of the issue's pull request. Need review, Completed, and Closed then
   * say on a second line what happens to it. Completed merges an open pull request.
   */
  pullRequest?: IssuePullRequestStage;
  /**
   * Why Completed can't merge the pull request: the ST-08 reason, for example
   * "Conflicts with main" or "Changes requested in review". Completed is then
   * disabled and shows the reason. A draft pull request is always a reason.
   */
  completeBlockedReason?: string;
};

/** Second lines of the status menu by the pull request the change would update. */
function statusDescriptions(
  pullRequest: IssuePullRequestStage | undefined,
  blockedReason: string | undefined,
): Partial<Record<IssueStatus, string>> {
  if (pullRequest === "draft") {
    return {
      "need-review": "Marks the draft pull request as ready for review",
      completed: blockedReason,
      closed: "Closes the linked pull request",
    };
  }
  if (pullRequest === "open") {
    return {
      completed: blockedReason ?? "Merges the linked pull request",
      closed: "Closes the linked pull request",
    };
  }
  // A merged pull request whose data isn't applied yet still blocks Completed (ST-08).
  return { completed: blockedReason };
}

/** Items of the status menu. The right-click menu reuses them in its Change status submenu. */
export function IssueStatusMenuItems({
  status,
  onStatusChange,
  pullRequest,
  completeBlockedReason,
}: IssueStatusMenuItemsProps) {
  const blockedReason =
    pullRequest === "draft"
      ? (completeBlockedReason ?? "Pull request is still a draft")
      : completeBlockedReason;
  const descriptions = statusDescriptions(pullRequest, blockedReason);
  return menuStatuses.map((option) => (
    <MenuOption
      key={option}
      icon={
        <IssueStatusIcon
          status={option}
          variant="group"
          className="text-foreground"
        />
      }
      label={issueStatusLabel[option]}
      description={descriptions[option]}
      checked={option === status}
      disabled={option === "completed" && blockedReason !== undefined}
      onClick={() => onStatusChange?.(option)}
    />
  ));
}

/** Status menu of an issue. Figma: Status Menu. */
export function IssueStatusMenuContent(props: IssueStatusMenuItemsProps) {
  return (
    <DropdownMenuContent className="w-66">
      <IssueStatusMenuItems {...props} />
    </DropdownMenuContent>
  );
}

const menuPriorities: IssuePriority[] = ["none", "high", "medium", "low"];

export type IssuePriorityMenuItemsProps = {
  priority: IssuePriority;
  onPriorityChange?: (priority: IssuePriority) => void;
};

/** Items of the priority menu. The right-click menu reuses them in its Set priority submenu. */
export function IssuePriorityMenuItems({
  priority,
  onPriorityChange,
}: IssuePriorityMenuItemsProps) {
  return menuPriorities.map((option) => (
    <MenuOption
      key={option}
      icon={<IssuePriorityIcon priority={option} />}
      label={issuePriorityLabel[option]}
      checked={option === priority}
      onClick={() => onPriorityChange?.(option)}
    />
  ));
}

/** Priority menu of an issue. Figma: Priority Menu. */
export function IssuePriorityMenuContent(props: IssuePriorityMenuItemsProps) {
  return (
    <DropdownMenuContent className="w-50">
      <IssuePriorityMenuItems {...props} />
    </DropdownMenuContent>
  );
}

export type AssigneeMenuItemsProps = {
  /** Active project members: the viewer first, then the others by name (IS-19). */
  members: IssueMember[];
  /** Undefined or null when nobody is assigned. */
  assigneeId?: string | null;
  onAssigneeChange?: (memberId: string) => void;
  /** Called when No assignee is picked (IS-19). */
  onClearAssignee?: () => void;
};

/**
 * Items of the Assign to… submenu: No assignee, then the members with their
 * avatar. The assignee popover of the issue item has the same list with search.
 */
export function AssigneeMenuItems({
  members,
  assigneeId,
  onAssigneeChange,
  onClearAssignee,
}: AssigneeMenuItemsProps) {
  return (
    <>
      <ContextMenuItem onClick={onClearAssignee}>
        <UserRound className="text-muted-foreground" />
        <span className="flex-1">No assignee</span>
        {!assigneeId && <Check aria-label="Current" />}
      </ContextMenuItem>
      {members.map((member) => (
        <ContextMenuItem
          key={member.id}
          onClick={() => onAssigneeChange?.(member.id)}
        >
          <PersonAvatar person={member} size="xs" />
          <span className="min-w-0 flex-1 truncate">{member.name}</span>
          {member.id === assigneeId && <Check aria-label="Current" />}
        </ContextMenuItem>
      ))}
    </>
  );
}

export type MergeFailureMenuContentProps = {
  /** Why the merge failed, for example "Conflicts with main". */
  reason: string;
  onRetry?: () => void;
  onOpenPullRequest?: () => void;
};

/** Menu of the Merge failed badge. Figma: Merge Failure Menu. */
export function MergeFailureMenuContent({
  reason,
  onRetry,
  onOpenPullRequest,
}: MergeFailureMenuContentProps) {
  return (
    <DropdownMenuContent className="w-50">
      <DropdownMenuGroup>
        <DropdownMenuLabel>{reason}</DropdownMenuLabel>
        <DropdownMenuSeparator />
        <MenuOption icon={<RotateCw />} label="Try again" onClick={onRetry} />
        <MenuOption
          icon={<GitPullRequest />}
          label="Open pull request"
          onClick={onOpenPullRequest}
        />
      </DropdownMenuGroup>
    </DropdownMenuContent>
  );
}
