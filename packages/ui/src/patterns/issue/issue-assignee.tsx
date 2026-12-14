import { Button } from "@work-system/ui/components/ui/button";
import { Popover, PopoverTrigger } from "@work-system/ui/components/ui/popover";
import { cn } from "@work-system/ui/lib/utils";
import { MemberPickerContent } from "@work-system/ui/patterns/pr/member-picker";
import { PersonAvatar } from "@work-system/ui/patterns/pr/person-avatar";
import { UserRound } from "lucide-react";
import type { ReactNode } from "react";
import type { IssueMember } from "./issue-types";

export type IssueAssigneeButtonProps = {
  /** Undefined or null shows the No assignee icon. */
  assignee?: IssueMember | null;
  /** AssigneePopoverContent opened from the button. Without it the button is not interactive. */
  picker?: ReactNode;
  disabled?: boolean;
};

/**
 * The assignee button of an issue item and row: the assignee's extra small
 * avatar, or a user-round icon when nobody is assigned (IS-19).
 */
export function IssueAssigneeButton({
  assignee,
  picker,
  disabled,
}: IssueAssigneeButtonProps) {
  const label = assignee ? `Assignee: ${assignee.name}` : "No assignee";
  const content = assignee ? (
    <PersonAvatar person={assignee} size="xs" />
  ) : (
    <UserRound className="text-muted-foreground" />
  );
  if (picker === undefined) {
    return (
      <span
        role="img"
        aria-label={label}
        title={label}
        className={cn(
          "flex size-7 shrink-0 items-center justify-center",
          "[&>svg]:size-4",
        )}
      >
        {content}
      </span>
    );
  }
  return (
    <Popover>
      <PopoverTrigger
        disabled={disabled}
        render={
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={label}
            title={label}
            className="relative z-10"
          />
        }
      >
        {content}
      </PopoverTrigger>
      {picker}
    </Popover>
  );
}

export type AssigneePopoverContentProps = {
  /**
   * Active members of the issue's project: the viewer first, then the others by
   * name (IS-19). A deactivated assignee keeps "(deactivated)" after the name.
   */
  members: IssueMember[];
  /** Undefined or null when nobody is assigned. */
  assigneeId?: string | null;
  onAssigneeChange?: (memberId: string) => void;
  /** Shows No assignee first in the list and is called when it's picked (IS-19). */
  onClearAssignee?: () => void;
};

/** The assignee menu: search, No assignee, then the members. Same pattern as the reviewer popover. */
export function AssigneePopoverContent({
  members,
  assigneeId,
  onAssigneeChange,
  onClearAssignee,
}: AssigneePopoverContentProps) {
  return (
    <MemberPickerContent
      placeholder="Search members"
      emptyMessage="No members in this project"
      noneOption={
        onClearAssignee === undefined
          ? undefined
          : {
              label: "No assignee",
              checked: !assigneeId,
              onSelect: onClearAssignee,
            }
      }
      onSelect={onAssigneeChange}
      options={members.map((member) => ({
        member,
        checked: member.id === assigneeId,
      }))}
    />
  );
}
