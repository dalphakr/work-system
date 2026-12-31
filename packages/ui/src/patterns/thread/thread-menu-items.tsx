import {
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
} from "@work-system/ui/components/ui/dropdown-menu";
import {
  AssigneeMenuItems,
  type AssigneeMenuItemsProps,
  IssuePriorityMenuItems,
  type IssuePriorityMenuItemsProps,
  IssueStatusMenuItems,
  type IssueStatusMenuItemsProps,
} from "@work-system/ui/patterns/issue/issue-menus";
import {
  type OpenMenuFrame,
  OpenMenuItems,
  type OpenMenuTarget,
} from "@work-system/ui/shell/open-menu-items";
import {
  BellIcon,
  BellOffIcon,
  BookmarkIcon,
  BookmarkMinusIcon,
  CalendarIcon,
  CircleDotIcon,
  CopyIcon,
  ExternalLinkIcon,
  GitBranchIcon,
  GitPullRequestClosedIcon,
  GitPullRequestDraftIcon,
  GitPullRequestIcon,
  InfoIcon,
  ListFilterIcon,
  ListPlusIcon,
  LockOpenIcon,
  MailIcon,
  MessageCircleIcon,
  PencilIcon,
  RotateCwIcon,
  SendIcon,
  SmilePlusIcon,
  SquareIcon,
  Trash2Icon,
  UserRoundIcon,
} from "lucide-react";
import type * as React from "react";
import { privateThreadShareHint } from "./thread-parts";

export type ThreadMenuAction =
  | "reply"
  | "add-reaction"
  | "share"
  | "copy-text"
  | "view-context"
  | "follow"
  | "unfollow"
  | "save-for-later"
  | "remove-from-later"
  | "mark-unread"
  | "edit"
  | "edit-and-resend"
  | "make-public"
  | "stop-agent"
  | "retry-run"
  | "stop-run"
  | "delete"
  | "create-issue"
  | "create-issue-in-project"
  | "set-current-issue"
  | "set-due-date"
  | "rename-issue"
  | "regenerate-title"
  | "copy-issue-id"
  | "copy-branch-name"
  | "remove-issue"
  | "ready-for-review"
  | "convert-to-draft"
  | "close-pull-request"
  | "reopen-pull-request"
  | "regenerate-summary"
  | "refresh-from-github"
  | "open-in-github";

/** Items of an Issue thread (03 스레드의 우클릭 메뉴에 더하는 항목). */
export interface ThreadMenuIssue {
  mode?: "full";
  /** Set as current issue: the issue is open, isn't current, and this is the desktop app. */
  canSetCurrent: boolean;
  /** The branch of the second line `Switches your local folder to {branch}`. */
  branch: string;
  /** A project member changes status, priority, due date, and title. */
  canEdit: boolean;
  /**
   * Change status shows. Defaults to canEdit. Pass true without canEdit for a
   * project member who can't write to GitHub but changes the status of an issue
   * whose pull requests change only data (03 ST-02, ST-08).
   */
  canChangeStatus?: boolean;
  statusMenu: IssueStatusMenuItemsProps;
  priorityMenu: IssuePriorityMenuItemsProps;
  /** Assign to… uses the same active project members and callbacks as My issues (IS-19). */
  assigneeMenu?: AssigneeMenuItemsProps;
  /** Copy branch name shows once a branch is assigned. */
  branchAssigned: boolean;
  /** Remove issue (03 IS-17). */
  canRemove: boolean;
  /** PR threads are under the Issue. Delete stays off unless this is false (03 IS-18). */
  hasPullRequests?: boolean;
}

/** An existing Issue on a surface that only connects individual editing actions. */
export interface ThreadMenuPartialIssue {
  mode: "partial";
  onRename?: () => void;
  onRegenerateTitle?: () => void;
  /** Opens the IS-17 confirmation when the viewer may remove this Issue designation. */
  onRemove?: () => void;
  /** Supply the active members and both selection callbacks when assignment is allowed. */
  assigneeMenu?: AssigneeMenuItemsProps;
  /** PR threads are under the Issue. Delete stays off unless this is false (03 IS-18). */
  hasPullRequests?: boolean;
}

/** Items of a PR thread (03 PR-13). */
export interface ThreadMenuPullRequest {
  state: "draft" | "open" | "closed" | "merged";
  /** Ready for review, Convert to draft, Close, and Reopen (03 PR-13). */
  canChangeState: boolean;
  /** The pull request exists on GitHub, so the thread can't be deleted (03 PR-14). */
  onGitHub: boolean;
}

export interface ThreadMenuItemsProps {
  /** The frame that holds the thread. Open in drawer leaves a drawer out (02 S-91). */
  frame: OpenMenuFrame;
  /** The opening items of 02 S-91. */
  onOpen?: (target: OpenMenuTarget) => void;
  onCopyLink?: () => void;
  /** A row of a channel feed, which offers Mark as unread. */
  inChannelFeed?: boolean;
  /** The viewer can reply here. */
  canReply?: boolean;
  /** The viewer is a participant of the channel and can react. */
  canReact?: boolean;
  /** The viewer wrote the thread: Edit, Make public, and Delete. */
  isAuthor?: boolean;
  /** Generated posts are managed at the recording root. */
  generated?: boolean;
  transcriptActions?: React.ReactNode;
  /**
   * The owner's prompt of a finished run in their AI thread or side chat,
   * including the side chat's root prompt (04 4-13, D-36). Edit and resend
   * fills the composer to send it as a new side chat.
   */
  canEditAndResend?: boolean;
  /** An AI thread with an unfinished run that this device runs: Stop agent (04 화면, 우클릭 메뉴). */
  canStopAgent?: boolean;
  /**
   * An Agent reply: Retry for a run that can run again (04 6-3), Stop while it runs on this
   * device.
   */
  agentReply?: { canRetry?: boolean; canStop?: boolean };
  /** Share stays visible with its reason on a Private thread (01 T-45). */
  isPrivate?: boolean;
  /** Omit Share for a deleted post or an activity. */
  showShare?: boolean;
  /** The viewer has access to the thread's Context (04, 8-14). */
  canViewContext?: boolean;
  /** The viewer follows the thread, so the menu offers Unfollow thread (05 FW-02). */
  followed?: boolean;
  /** The thread is in Later, so the menu offers Remove from Later (05 HV). */
  saved?: boolean;
  /** Make public waits until the Private parent is public (01 공개 전환 Dialog). */
  parentIsPrivate?: boolean;
  /** Create new issue (03 IS-02, IS-04). */
  canCreateIssue?: boolean;
  /**
   * A thread of a data channel offers Create issue in project… where Create
   * new issue goes. It's off with its reason on a Private thread (08 DC-11).
   */
  canCreateIssueInProject?: boolean;
  issue?: ThreadMenuIssue | ThreadMenuPartialIssue;
  pullRequest?: ThreadMenuPullRequest;
  onAction?: (action: ThreadMenuAction) => void;
}

/**
 * The right-click menu of a thread row, reply row, or opened post (01
 * 스레드의 우클릭 메뉴, 03). Put the items in a ContextMenuContent, or in the
 * DropdownMenuContent of the thread tab's More button (02 S-93). Items the
 * viewer can't do are left out.
 */
export function ThreadMenuItems({
  frame,
  onOpen,
  onCopyLink,
  inChannelFeed = false,
  canReply = false,
  canReact = false,
  isAuthor = false,
  generated = false,
  transcriptActions,
  canEditAndResend = false,
  canStopAgent = false,
  agentReply,
  isPrivate = false,
  showShare = true,
  canViewContext = true,
  followed = false,
  saved = false,
  parentIsPrivate = false,
  canCreateIssue = false,
  canCreateIssueInProject = false,
  issue,
  pullRequest,
  onAction,
}: ThreadMenuItemsProps) {
  // Issue threads with PR threads and PR threads on GitHub can't be deleted (03 IS-18, PR-14).
  const deleteBlocked =
    (issue !== undefined && issue.hasPullRequests !== false) ||
    pullRequest?.onGitHub === true;
  const showCreateIssue = canCreateIssue && !issue;
  let onRemoveIssue: (() => void) | undefined;
  let issueItems: React.ReactNode = null;
  if (issue?.mode === "partial") {
    onRemoveIssue = issue.onRemove;
    const menu = issue.assigneeMenu;
    const assigneeMenu =
      menu?.onAssigneeChange && menu.onClearAssignee ? menu : undefined;
    if (issue.onRename || issue.onRegenerateTitle || assigneeMenu) {
      issueItems = (
        <IssueAssigneeAndRenameItems
          assigneeMenu={assigneeMenu}
          onRename={issue.onRename}
          onRegenerateTitle={issue.onRegenerateTitle}
        />
      );
    }
  } else if (issue) {
    if (issue.canRemove) onRemoveIssue = () => onAction?.("remove-issue");
    issueItems = <IssueItems issue={issue} onAction={onAction} />;
  }

  return (
    <>
      <OpenMenuItems frame={frame} onOpen={onOpen} onCopyLink={onCopyLink} />
      <DropdownMenuSeparator />
      {canReply ? (
        <MenuAction
          icon={<MessageCircleIcon aria-hidden />}
          label="Reply"
          shortcut="R"
          onSelect={() => onAction?.("reply")}
        />
      ) : null}
      {canReact ? (
        <MenuAction
          icon={<SmilePlusIcon aria-hidden />}
          label="Add reaction"
          onSelect={() => onAction?.("add-reaction")}
        />
      ) : null}
      {showShare && (
        <MenuAction
          icon={<SendIcon aria-hidden />}
          label="Share"
          shortcut="S"
          disabled={isPrivate}
          description={isPrivate ? privateThreadShareHint : undefined}
          onSelect={() => onAction?.("share")}
        />
      )}
      <MenuAction
        icon={<CopyIcon aria-hidden />}
        label="Copy text"
        onSelect={() => onAction?.("copy-text")}
      />
      {canViewContext && (
        <MenuAction
          icon={<InfoIcon aria-hidden />}
          label="View context"
          onSelect={() => onAction?.("view-context")}
        />
      )}
      {transcriptActions}
      {inChannelFeed ? (
        <MenuAction
          icon={<MailIcon aria-hidden />}
          label="Mark as unread"
          shortcut="U"
          onSelect={() => onAction?.("mark-unread")}
        />
      ) : null}
      {followed ? (
        <MenuAction
          icon={<BellOffIcon aria-hidden />}
          label="Unfollow thread"
          shortcut="F"
          onSelect={() => onAction?.("unfollow")}
        />
      ) : (
        <MenuAction
          icon={<BellIcon aria-hidden />}
          label="Follow thread"
          shortcut="F"
          onSelect={() => onAction?.("follow")}
        />
      )}
      {saved ? (
        <MenuAction
          icon={<BookmarkMinusIcon aria-hidden />}
          label="Remove from Later"
          shortcut="A"
          onSelect={() => onAction?.("remove-from-later")}
        />
      ) : (
        <MenuAction
          icon={<BookmarkIcon aria-hidden />}
          label="Save for later"
          shortcut="A"
          onSelect={() => onAction?.("save-for-later")}
        />
      )}
      {isAuthor && !generated ? (
        <MenuAction
          icon={<PencilIcon aria-hidden />}
          label="Edit"
          shortcut="E"
          onSelect={() => onAction?.("edit")}
        />
      ) : null}
      {canEditAndResend ? (
        <MenuAction
          icon={<SendIcon aria-hidden />}
          label="Edit and resend"
          onSelect={() => onAction?.("edit-and-resend")}
        />
      ) : null}
      {isAuthor && isPrivate && !generated ? (
        <MenuAction
          icon={<LockOpenIcon aria-hidden />}
          label="Make public"
          description={
            parentIsPrivate ? "Make the parent thread public first." : undefined
          }
          disabled={parentIsPrivate}
          onSelect={() => onAction?.("make-public")}
        />
      ) : null}
      {agentReply?.canRetry ? (
        <MenuAction
          icon={<RotateCwIcon aria-hidden />}
          label="Retry"
          onSelect={() => onAction?.("retry-run")}
        />
      ) : null}
      {agentReply?.canStop ? (
        <MenuAction
          icon={<SquareIcon aria-hidden />}
          label="Stop"
          onSelect={() => onAction?.("stop-run")}
        />
      ) : null}
      {canStopAgent ? (
        <MenuAction
          icon={<SquareIcon aria-hidden />}
          label="Stop agent"
          onSelect={() => onAction?.("stop-agent")}
        />
      ) : null}
      {showCreateIssue ||
      canCreateIssueInProject ||
      issueItems ||
      pullRequest ? (
        <DropdownMenuSeparator />
      ) : null}
      {showCreateIssue ? (
        <MenuAction
          icon={<ListPlusIcon aria-hidden />}
          label="Create new issue"
          shortcut="I"
          onSelect={() => onAction?.("create-issue")}
        />
      ) : null}
      {canCreateIssueInProject ? (
        <MenuAction
          icon={<ListPlusIcon aria-hidden />}
          label="Create issue in project…"
          disabled={isPrivate}
          description={isPrivate ? privateThreadShareHint : undefined}
          onSelect={() => onAction?.("create-issue-in-project")}
        />
      ) : null}
      {issueItems}
      {pullRequest ? (
        <PullRequestItems pullRequest={pullRequest} onAction={onAction} />
      ) : null}
      {isAuthor || onRemoveIssue ? <DropdownMenuSeparator /> : null}
      {onRemoveIssue ? (
        <MenuAction
          icon={<Trash2Icon aria-hidden />}
          label="Remove issue"
          destructive
          onSelect={onRemoveIssue}
        />
      ) : null}
      {isAuthor ? (
        <MenuAction
          icon={<Trash2Icon aria-hidden />}
          label="Delete"
          description={
            issue?.hasPullRequests
              ? "This issue has pull requests and can't be deleted"
              : undefined
          }
          shortcut="⌘⌫"
          destructive
          disabled={deleteBlocked}
          onSelect={() => onAction?.("delete")}
        />
      ) : null}
    </>
  );
}

function IssueAssigneeAndRenameItems({
  assigneeMenu,
  onRename,
  onRegenerateTitle,
}: Pick<
  ThreadMenuPartialIssue,
  "assigneeMenu" | "onRename" | "onRegenerateTitle"
>) {
  return (
    <>
      {assigneeMenu && (
        <DropdownMenuSub>
          <DropdownMenuSubTrigger>
            <UserRoundIcon aria-hidden />
            <span className="flex-1">Assign to…</span>
            <DropdownMenuShortcut>⇧A</DropdownMenuShortcut>
          </DropdownMenuSubTrigger>
          <DropdownMenuSubContent className="w-56">
            <AssigneeMenuItems {...assigneeMenu} />
          </DropdownMenuSubContent>
        </DropdownMenuSub>
      )}
      {onRename && (
        <MenuAction
          icon={<PencilIcon aria-hidden />}
          label="Rename issue"
          onSelect={onRename}
        />
      )}
      {onRegenerateTitle && (
        <MenuAction
          icon={<RotateCwIcon aria-hidden />}
          label="Regenerate title"
          onSelect={onRegenerateTitle}
        />
      )}
    </>
  );
}

function IssueItems({
  issue,
  onAction,
}: {
  issue: ThreadMenuIssue;
  onAction?: (action: ThreadMenuAction) => void;
}) {
  return (
    <>
      {issue.canSetCurrent ? (
        <MenuAction
          icon={<GitBranchIcon aria-hidden />}
          label="Set as current issue"
          description={`Switches your local folder to ${issue.branch}`}
          shortcut="C"
          onSelect={() => onAction?.("set-current-issue")}
        />
      ) : null}
      {(issue.canChangeStatus ?? issue.canEdit) ? (
        <DropdownMenuSub>
          <DropdownMenuSubTrigger>
            {/* flex-1 keeps the shortcut next to the submenu chevron. */}
            <CircleDotIcon aria-hidden />
            <span className="flex-1">Change status</span>
            <DropdownMenuShortcut>⇧S</DropdownMenuShortcut>
          </DropdownMenuSubTrigger>
          <DropdownMenuSubContent className="w-66">
            <IssueStatusMenuItems {...issue.statusMenu} />
          </DropdownMenuSubContent>
        </DropdownMenuSub>
      ) : null}
      {issue.canEdit ? (
        <>
          <DropdownMenuSub>
            <DropdownMenuSubTrigger>
              <ListFilterIcon aria-hidden />
              <span className="flex-1">Set priority</span>
              <DropdownMenuShortcut>P</DropdownMenuShortcut>
            </DropdownMenuSubTrigger>
            <DropdownMenuSubContent className="w-50">
              <IssuePriorityMenuItems {...issue.priorityMenu} />
            </DropdownMenuSubContent>
          </DropdownMenuSub>
          <MenuAction
            icon={<CalendarIcon aria-hidden />}
            label="Set due date"
            shortcut="D"
            onSelect={() => onAction?.("set-due-date")}
          />
          <IssueAssigneeAndRenameItems
            assigneeMenu={issue.assigneeMenu}
            onRename={() => onAction?.("rename-issue")}
          />
          <MenuAction
            icon={<RotateCwIcon aria-hidden />}
            label="Regenerate title"
            onSelect={() => onAction?.("regenerate-title")}
          />
        </>
      ) : null}
      <MenuAction
        icon={<CopyIcon aria-hidden />}
        label="Copy issue ID"
        onSelect={() => onAction?.("copy-issue-id")}
      />
      {issue.branchAssigned ? (
        <MenuAction
          icon={<CopyIcon aria-hidden />}
          label="Copy branch name"
          onSelect={() => onAction?.("copy-branch-name")}
        />
      ) : null}
    </>
  );
}

function PullRequestItems({
  pullRequest,
  onAction,
}: {
  pullRequest: ThreadMenuPullRequest;
  onAction?: (action: ThreadMenuAction) => void;
}) {
  const { state, canChangeState } = pullRequest;
  return (
    <>
      {canChangeState && state === "draft" ? (
        <MenuAction
          icon={<GitPullRequestIcon aria-hidden />}
          label="Ready for review"
          onSelect={() => onAction?.("ready-for-review")}
        />
      ) : null}
      {canChangeState && state === "open" ? (
        <MenuAction
          icon={<GitPullRequestDraftIcon aria-hidden />}
          label="Convert to draft"
          onSelect={() => onAction?.("convert-to-draft")}
        />
      ) : null}
      {canChangeState && (state === "draft" || state === "open") ? (
        <MenuAction
          icon={<GitPullRequestClosedIcon aria-hidden />}
          label="Close pull request"
          onSelect={() => onAction?.("close-pull-request")}
        />
      ) : null}
      {canChangeState && state === "closed" ? (
        <MenuAction
          icon={<GitPullRequestIcon aria-hidden />}
          label="Reopen pull request"
          onSelect={() => onAction?.("reopen-pull-request")}
        />
      ) : null}
      <MenuAction
        icon={<RotateCwIcon aria-hidden />}
        label="Regenerate summary"
        onSelect={() => onAction?.("regenerate-summary")}
      />
      <MenuAction
        icon={<RotateCwIcon aria-hidden />}
        label="Refresh from GitHub"
        onSelect={() => onAction?.("refresh-from-github")}
      />
      <MenuAction
        icon={<ExternalLinkIcon aria-hidden />}
        label="Open in GitHub"
        onSelect={() => onAction?.("open-in-github")}
      />
      <MenuAction
        icon={<CopyIcon aria-hidden />}
        label="Copy branch name"
        onSelect={() => onAction?.("copy-branch-name")}
      />
    </>
  );
}

/** A menu item with an optional second line and shortcut (02 S-92). */
function MenuAction({
  icon,
  label,
  description,
  shortcut,
  disabled = false,
  destructive = false,
  onSelect,
}: {
  icon: React.ReactNode;
  label: string;
  description?: string;
  shortcut?: string;
  disabled?: boolean;
  destructive?: boolean;
  onSelect: () => void;
}) {
  let content: React.ReactNode = label;
  if (description !== undefined) {
    content = (
      <span className="flex min-w-0 flex-1 flex-col">
        <span>{label}</span>
        <span className="text-muted-foreground">{description}</span>
      </span>
    );
  }
  return (
    <DropdownMenuItem
      variant={destructive ? "destructive" : "default"}
      disabled={disabled}
      onClick={disabled ? undefined : onSelect}
    >
      {icon}
      {content}
      {shortcut ? (
        <DropdownMenuShortcut>{shortcut}</DropdownMenuShortcut>
      ) : null}
    </DropdownMenuItem>
  );
}
