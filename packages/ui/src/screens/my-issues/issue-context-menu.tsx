import {
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@work-system/ui/components/ui/alert-dialog";
import {
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuShortcut,
  ContextMenuSub,
  ContextMenuSubContent,
  ContextMenuSubTrigger,
} from "@work-system/ui/components/ui/context-menu";
import {
  AssigneeMenuItems,
  type AssigneeMenuItemsProps,
  IssuePriorityMenuItems,
  type IssuePriorityMenuItemsProps,
  IssueStatusMenuItems,
  type IssueStatusMenuItemsProps,
} from "@work-system/ui/patterns/issue/issue-menus";
import {
  CalendarIcon,
  CircleDotIcon,
  CopyIcon,
  GitBranchIcon,
  ListFilterIcon,
  PencilIcon,
  RotateCwIcon,
  Trash2Icon,
  UserRoundIcon,
} from "lucide-react";
import type { ReactNode } from "react";
import { type OpenAction, OpenContextMenuItems } from "./list-parts";

export type { AssigneeMenuItemsProps } from "@work-system/ui/patterns/issue/issue-menus";

export type IssueContextMenuAction =
  | OpenAction
  | "set-current"
  | "set-due-date"
  | "rename"
  | "regenerate-title"
  | "copy-id"
  | "copy-branch-name"
  | "remove";

export type IssueContextMenuContentProps = {
  onAction?: (action: IssueContextMenuAction) => void;
  /** Change status submenu. Same items as the status menu. */
  statusMenu?: IssueStatusMenuItemsProps;
  /**
   * Items of the Change status submenu in place of statusMenu, for hosts that
   * read the pull request only while the submenu is open.
   */
  statusMenuItems?: ReactNode;
  /** Set priority submenu. Same items as the priority menu. */
  priorityMenu: IssuePriorityMenuItemsProps;
  /** Assign to… submenu (IS-19). Leave it out for people who aren't project members. */
  assigneeMenu?: AssigneeMenuItemsProps;
  /**
   * Branch that Set as current issue switches the local folder to. Leave it out
   * when the issue is done, already current, or the device has no local folder.
   */
  branchToSwitch?: string;
  /** The issue has a branch, so Copy branch name shows. */
  hasBranch?: boolean;
  /** Remove issue shows for issues without pull requests, to the author, admins, and the owner (IS-17). */
  canRemove?: boolean;
  /** Leave it false while the host can't regenerate the title. */
  showRegenerateTitle?: boolean;
  /** Leave it out inside a Drawer tab (S-91). */
  showOpenInDrawer?: boolean;
  /**
   * Leave it false for people who haven't joined the project and in an archived
   * project (03 Issues 상태 표). Only the opening and copy items stay.
   */
  canEdit?: boolean;
  /**
   * Change status shows. Defaults to canEdit. Pass true without canEdit for a
   * project member who can't write to GitHub but changes the status of an issue
   * whose pull requests change only data (03 ST-02, ST-08).
   */
  canChangeStatus?: boolean;
};

/**
 * Right-click menu of an issue row and the more button of an Issue thread:
 * the S-91 opening items, then the Issue items of the spec. Figma: Context Menu
 * of My issues, reordered by the spec.
 */
export function IssueContextMenuContent({
  onAction,
  statusMenu,
  statusMenuItems,
  priorityMenu,
  assigneeMenu,
  branchToSwitch,
  hasBranch = false,
  canRemove = false,
  showRegenerateTitle = true,
  showOpenInDrawer,
  canEdit = true,
  canChangeStatus = canEdit,
}: IssueContextMenuContentProps) {
  return (
    <ContextMenuContent className="w-72">
      <OpenContextMenuItems
        onAction={onAction}
        showOpenInDrawer={showOpenInDrawer}
      />
      {canEdit && branchToSwitch !== undefined && (
        <ContextMenuItem onClick={() => onAction?.("set-current")}>
          <GitBranchIcon aria-hidden />
          <span className="flex min-w-0 flex-col">
            <span>Set as current issue</span>
            <span className="truncate text-muted-foreground">
              Switches your local folder to {branchToSwitch}
            </span>
          </span>
          <ContextMenuShortcut>C</ContextMenuShortcut>
        </ContextMenuItem>
      )}
      {canChangeStatus && (
        <ContextMenuSub>
          <ContextMenuSubTrigger>
            {/* flex-1 keeps the shortcut next to the submenu chevron. */}
            <CircleDotIcon aria-hidden />
            <span className="flex-1">Change status</span>
            <ContextMenuShortcut>⇧S</ContextMenuShortcut>
          </ContextMenuSubTrigger>
          <ContextMenuSubContent className="w-66">
            {statusMenuItems ??
              (statusMenu && <IssueStatusMenuItems {...statusMenu} />)}
          </ContextMenuSubContent>
        </ContextMenuSub>
      )}
      {canEdit && (
        <>
          <ContextMenuSub>
            <ContextMenuSubTrigger>
              <ListFilterIcon aria-hidden />
              <span className="flex-1">Set priority</span>
              <ContextMenuShortcut>P</ContextMenuShortcut>
            </ContextMenuSubTrigger>
            <ContextMenuSubContent className="w-50">
              <IssuePriorityMenuItems {...priorityMenu} />
            </ContextMenuSubContent>
          </ContextMenuSub>
          <ContextMenuItem onClick={() => onAction?.("set-due-date")}>
            <CalendarIcon aria-hidden />
            Set due date
            <ContextMenuShortcut>D</ContextMenuShortcut>
          </ContextMenuItem>
        </>
      )}
      {canEdit && assigneeMenu !== undefined && (
        <ContextMenuSub>
          <ContextMenuSubTrigger>
            <UserRoundIcon aria-hidden />
            <span className="flex-1">Assign to…</span>
            <ContextMenuShortcut>⇧A</ContextMenuShortcut>
          </ContextMenuSubTrigger>
          <ContextMenuSubContent className="w-56">
            <AssigneeMenuItems {...assigneeMenu} />
          </ContextMenuSubContent>
        </ContextMenuSub>
      )}
      <ContextMenuSeparator />
      {canEdit && (
        <ContextMenuItem onClick={() => onAction?.("rename")}>
          <PencilIcon aria-hidden />
          Rename issue
        </ContextMenuItem>
      )}
      {canEdit && showRegenerateTitle && (
        <ContextMenuItem onClick={() => onAction?.("regenerate-title")}>
          <RotateCwIcon aria-hidden />
          Regenerate title
        </ContextMenuItem>
      )}
      <ContextMenuItem onClick={() => onAction?.("copy-id")}>
        <CopyIcon aria-hidden />
        Copy issue ID
      </ContextMenuItem>
      {hasBranch && (
        <ContextMenuItem onClick={() => onAction?.("copy-branch-name")}>
          <CopyIcon aria-hidden />
          Copy branch name
        </ContextMenuItem>
      )}
      {canEdit && canRemove && (
        <>
          <ContextMenuSeparator />
          <ContextMenuItem
            variant="destructive"
            onClick={() => onAction?.("remove")}
          >
            <Trash2Icon aria-hidden />
            Remove issue
          </ContextMenuItem>
        </>
      )}
    </ContextMenuContent>
  );
}

/** Confirms Remove issue (IS-17). Put it in an AlertDialog. */
export function RemoveIssueDialogContent({
  issueId,
  onConfirm,
}: {
  issueId: string;
  onConfirm?: () => void;
}) {
  return (
    <AlertDialogContent>
      <AlertDialogHeader>
        <AlertDialogTitle>Remove issue {issueId}?</AlertDialogTitle>
        <AlertDialogDescription>
          The thread stays. The issue ID won't be reused
        </AlertDialogDescription>
      </AlertDialogHeader>
      <AlertDialogFooter>
        <AlertDialogCancel>Cancel</AlertDialogCancel>
        <AlertDialogAction variant="destructive" onClick={onConfirm}>
          Remove issue
        </AlertDialogAction>
      </AlertDialogFooter>
    </AlertDialogContent>
  );
}
