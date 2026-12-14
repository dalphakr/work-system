import {
  DropdownMenuContent,
  DropdownMenuItem,
} from "@work-system/ui/components/ui/dropdown-menu";
import { GitBranchIcon, ListTodoIcon, XIcon } from "lucide-react";

export type CurrentIssueMenuContentProps = {
  /** The Issue of the thread the composer belongs to, when it isn't the current issue. */
  threadIssueId?: string;
  /** The current issue of the project on this device. */
  currentIssueId?: string;
  onSetCurrentIssue?: () => void;
  onOpenCurrentIssue?: () => void;
  onClearCurrentIssue?: () => void;
};

/** Menu of the current issue button in the composer (03 현재 Issue 버튼). */
export function CurrentIssueMenuContent({
  threadIssueId,
  currentIssueId,
  onSetCurrentIssue,
  onOpenCurrentIssue,
  onClearCurrentIssue,
}: CurrentIssueMenuContentProps) {
  const showSet =
    threadIssueId !== undefined && threadIssueId !== currentIssueId;
  return (
    <DropdownMenuContent
      data-slot="current-issue-menu"
      align="end"
      className="w-auto"
    >
      {showSet && (
        <DropdownMenuItem onClick={onSetCurrentIssue}>
          <GitBranchIcon aria-hidden />
          Set {threadIssueId} as current issue
        </DropdownMenuItem>
      )}
      {currentIssueId && (
        <>
          <DropdownMenuItem onClick={onOpenCurrentIssue}>
            <ListTodoIcon aria-hidden />
            Open {currentIssueId}
          </DropdownMenuItem>
          <DropdownMenuItem onClick={onClearCurrentIssue}>
            <XIcon aria-hidden />
            Clear current issue
          </DropdownMenuItem>
        </>
      )}
    </DropdownMenuContent>
  );
}
