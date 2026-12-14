import { Button } from "@work-system/ui/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuTrigger,
} from "@work-system/ui/components/ui/dropdown-menu";
import type { ReactNode } from "react";
import { IssuePriorityIcon } from "./issue-priority-icon";
import { IssueStatusIcon } from "./issue-status-icon";
import {
  type IssuePriority,
  type IssuePullRequestStage,
  type IssueStatus,
  issuePriorityLabel,
  issueStatusLabel,
} from "./issue-types";

type IssueIconButtonProps = {
  label: string;
  /** DropdownMenuContent opened from the button. Without it the icon is not interactive. */
  menu?: ReactNode;
  disabled?: boolean;
  children: ReactNode;
};

function IssueIconButton({
  label,
  menu,
  disabled = false,
  children,
}: IssueIconButtonProps) {
  if (menu === undefined) {
    return (
      <span
        role="img"
        aria-label={label}
        title={label}
        className="flex size-7 items-center justify-center"
      >
        {children}
      </span>
    );
  }
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        disabled={disabled}
        render={
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={label}
            title={label}
          />
        }
      >
        {children}
      </DropdownMenuTrigger>
      {menu}
    </DropdownMenu>
  );
}

export type IssueIconsProps = {
  priority: IssuePriority;
  status: IssueStatus;
  pullRequest?: IssuePullRequestStage;
  /** A status change waits for GitHub to merge or close the pull request. The status shows a spinner and cannot be changed. */
  pending?: boolean;
  /** Property changes are unavailable while the issue's generated fields are pending. */
  disabled?: boolean;
  priorityMenu?: ReactNode;
  statusMenu?: ReactNode;
};

/** Priority and status icons at the start of an issue item or row. */
export function IssueIcons({
  priority,
  status,
  pullRequest,
  pending = false,
  disabled,
  priorityMenu,
  statusMenu,
}: IssueIconsProps) {
  return (
    <div
      data-slot="issue-icons"
      className="relative z-10 flex shrink-0 items-center"
    >
      <IssueIconButton
        label={`Priority: ${issuePriorityLabel[priority]}`}
        menu={priorityMenu}
        disabled={disabled}
      >
        <IssuePriorityIcon priority={priority} />
      </IssueIconButton>
      <IssueIconButton
        label={`Status: ${issueStatusLabel[status]}`}
        menu={statusMenu}
        disabled={disabled || pending}
      >
        <IssueStatusIcon
          status={status}
          pullRequest={pullRequest}
          pending={pending}
        />
      </IssueIconButton>
    </div>
  );
}
