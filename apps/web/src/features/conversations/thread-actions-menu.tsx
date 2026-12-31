import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  type ConversationThread,
  conversationCommands as c,
} from "@work-system/protocol/conversations";
import { isDataChannel } from "@work-system/protocol/data-channels";
import { type Issue, issueCommands } from "@work-system/protocol/projects";
import { Button } from "@work-system/ui/components/ui/button";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuTrigger,
} from "@work-system/ui/components/ui/context-menu";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@work-system/ui/components/ui/dropdown-menu";
import { LaterCompletionMenuItem } from "@work-system/ui/patterns/feed/later-completion";
import {
  type ThreadMenuAction,
  ThreadMenuItems,
  type ThreadMenuItemsProps,
} from "@work-system/ui/patterns/thread/thread-menu-items";
import {
  Ellipsis,
  EllipsisVertical,
  RotateCwIcon,
  SendIcon,
  SquareIcon,
} from "lucide-react";
import {
  createContext,
  type ReactNode,
  useContext,
  useRef,
  useState,
} from "react";
import { copyText } from "../../clipboard";
import type { ScreenProps } from "../../feature";
import { useFramePlacement } from "../../frame-header";
import { isIPad } from "../../ipad/platform.ts";
import { LocationLink, locationUrl } from "../../location-link";
import { useIssueUpdate } from "../projects/complete-issue";
import { type Connection, projectKey, useData } from "../projects/data";
import { IssueDueDatePopoverContent } from "../projects/issue-due-picker";
import { useThreadIssueRemoval } from "../projects/issue-removal";
import {
  IssueTitleEditor,
  useRegenerateIssueTitle,
} from "../projects/issue-rename";
import { IssueShortcutPopover } from "../projects/issue-shortcuts";
import { useProjectIssueStatusMenu } from "../projects/issue-status-menu";
import { useThreadIssueAssignee } from "../projects/thread-issue";
import { requestReplyFocus } from "./composer-focus";
import { key, threadLocation } from "./data";
import { rememberPressedButton } from "./emoji-picker";
import {
  acceptsRowShortcut,
  openRowContextMenu,
  singleKeyRowAction,
} from "./row-shortcuts";
import { ThreadContext } from "./thread-context";
import type { Selected } from "./thread-menu";
import {
  useDisplayedThreadPreferences,
  useThreadPreference,
} from "./thread-preferences";
import { useThreadRowOpen } from "./thread-row-open";
import { TranscriptMenu, useMeetingReader } from "./transcription/reader";

const Items = createContext<{
  full: ReactNode;
  more?: ReactNode;
  root?: boolean;
} | null>(null);
export function ThreadMore({
  author,
  header,
  disabled,
}: {
  header?: boolean;
  author?: string;
  disabled?: boolean;
}) {
  const items = useContext(Items);
  const placement = useFramePlacement();
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <Button
            size={
              header
                ? placement === "floating"
                  ? "icon-xs"
                  : "icon-lg"
                : "icon-sm"
            }
            variant="ghost"
            aria-label={
              author ? `More actions for ${author}` : "Thread actions"
            }
            disabled={disabled}
          />
        }
      >
        {header || author ? <EllipsisVertical /> : <Ellipsis />}
      </DropdownMenuTrigger>
      <DropdownMenuContent
        data-ipad-thread-menu={isIPad() ? "" : undefined}
        side={isIPad() ? "left" : "bottom"}
        align={isIPad() ? "center" : "end"}
        sideOffset={isIPad() ? 8 : 4}
        className={items?.root ? "w-56" : "w-64"}
      >
        {items?.more ?? items?.full}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export function ThreadBodyLink(p: Parameters<typeof LocationLink>[0]) {
  const contextMenuItems = useContext(Items)?.full;
  return (
    <LocationLink
      {...p}
      contextMenuItems={
        contextMenuItems ? (
          <div className="w-64">{contextMenuItems}</div>
        ) : undefined
      }
    />
  );
}

type AgentReplyMenuHandlers = {
  onRetry?: () => Promise<void> | void;
  onStop?: () => void;
};

/** Maps local Agent menu callbacks onto ThreadMenuItems props (04 1303, 1306). */
export function agentMenuProps({
  onStopAgent,
  agentReply,
}: {
  onStopAgent?: () => void;
  agentReply?: AgentReplyMenuHandlers;
}): Pick<ThreadMenuItemsProps, "canStopAgent" | "agentReply"> {
  const canRetry = !!agentReply?.onRetry;
  const canStop = !!agentReply?.onStop;
  return {
    canStopAgent: !!onStopAgent,
    agentReply: canRetry || canStop ? { canRetry, canStop } : undefined,
  };
}

type SurfaceProps = Pick<ScreenProps, "command" | "session" | "navigate"> & {
  thread: ConversationThread;
  children: ReactNode;
  select: (action: Selected) => void;
  enabled?: boolean;
  writable?: boolean;
  channelFeed?: boolean;
  visibleReplyId?: string;
  parentPrivate?: boolean;
  resendPrompt?: () => void;
  onStopAgent?: () => void;
  agentReply?: AgentReplyMenuHandlers;
  onRenameIssue?: (threadId: string) => void;
  later?: (completed: boolean) => void;
  /** 01 행 포커스, 05 단축키: makes list rows focusable for Arrow/Enter/Shift+F10 and F/A/C. */
  rowFocusable?: boolean;
  /** Lets an ancestor supply its own click surface while retaining this menu. */
  ancestor?: boolean;
};

type IssueEdits = Extract<
  NonNullable<ThreadMenuItemsProps["issue"]>,
  { mode: "partial" }
>;

export function ThreadActionSurface(p: SurfaceProps) {
  if (p.thread.isIssue && !p.thread.deletedAt && p.enabled !== false)
    return <IssueActionSurface {...p} />;
  return <ActionSurface {...p} />;
}

function IssueActionSurface(p: SurfaceProps) {
  const regenerateTitle = useRegenerateIssueTitle(p);
  const issue = useData(p, issueCommands.get, { threadId: p.thread.id });
  const current =
    issue.isSuccess && issue.data.threadId === p.thread.id
      ? issue.data
      : undefined;
  const { canEdit, canChangeStatus, assigneeMenu, error } =
    useThreadIssueAssignee(p, current);
  const { onRemove, dialog } = useThreadIssueRemoval(p, current);
  const edits: IssueEdits | undefined =
    current && canEdit
      ? {
          mode: "partial",
          onRename: p.onRenameIssue
            ? () => p.onRenameIssue?.(p.thread.id)
            : undefined,
          onRegenerateTitle: () => regenerateTitle(p.thread.id),
          assigneeMenu,
        }
      : undefined;
  if (current?.hasStandaloneDataPull && canChangeStatus) {
    return (
      <StandaloneIssueSurface
        {...p}
        issue={current}
        edits={edits}
        error={error}
      />
    );
  }
  return (
    <>
      <ActionSurface
        {...p}
        issueEdits={edits}
        onRemoveIssue={onRemove}
        issueHasPullRequests={current?.hasPullRequests}
      />
      {dialog}
      {error && <p role="alert">{error.message}</p>}
    </>
  );
}

type StatusBinding = {
  connection: Connection;
  issue: Issue;
  update: ReturnType<typeof useIssueUpdate>["update"];
  edits?: IssueEdits;
  openDue: () => void;
};
function StandaloneIssueSurface(
  p: SurfaceProps & { issue: Issue; edits?: IssueEdits; error: Error | null },
) {
  const { update, dialog, action } = useIssueUpdate(
    p,
    "thread",
    p.issue.pullRequest === "open",
  );
  const [dueAnchor, setDueAnchor] = useState<DOMRect>();
  const anchor = useRef<HTMLDivElement>(null);
  const [renaming, setRenaming] = useState(false);
  return (
    <>
      <div ref={anchor}>
        <ActionSurface
          {...p}
          statusBinding={{
            connection: p,
            issue: p.issue,
            update,
            edits: p.edits && {
              ...p.edits,
              onRename: p.edits.onRename ?? (() => setRenaming(true)),
            },
            openDue: () =>
              setDueAnchor(anchor.current?.getBoundingClientRect()),
          }}
        />
      </div>
      {renaming && (
        <IssueTitleEditor
          p={p}
          issue={p.issue}
          close={() => setRenaming(false)}
        />
      )}
      {dueAnchor && (
        <IssueShortcutPopover
          rect={dueAnchor}
          close={() => setDueAnchor(undefined)}
        >
          <IssueDueDatePopoverContent
            dueDate={p.issue.dueDate}
            onChange={(dueDate) => {
              update(p.issue, { dueDate });
              setDueAnchor(undefined);
            }}
          />
        </IssueShortcutPopover>
      )}
      {dialog}
      {(action.error || p.error) && (
        <p role="alert">{(action.error ?? p.error)?.message}</p>
      )}
    </>
  );
}
function BoundThreadMenuItems({
  binding,
  ...props
}: ThreadMenuItemsProps & { binding?: StatusBinding }) {
  return binding ? (
    <StandaloneIssueMenuItems {...props} binding={binding} />
  ) : (
    <ThreadMenuItems {...props} />
  );
}
function StandaloneIssueMenuItems({
  binding,
  ...props
}: ThreadMenuItemsProps & { binding: StatusBinding }) {
  const { connection, issue, update, edits } = binding;
  const statusMenu = useProjectIssueStatusMenu({
    p: connection,
    issue,
    stage: issue.pullRequest,
    onChange: (status) => update(issue, { status }),
  });
  return (
    <ThreadMenuItems
      {...props}
      issue={{
        canEdit: !!edits,
        canChangeStatus: true,
        statusMenu,
        priorityMenu: {
          priority: issue.priority,
          onPriorityChange: (priority) => update(issue, { priority }),
        },
        assigneeMenu: edits?.assigneeMenu,
        canSetCurrent: false,
        branch: issue.branch ?? "",
        branchAssigned: !!issue.branch,
        canRemove: false,
        hasPullRequests: true,
      }}
    />
  );
}

function ActionSurface(
  p: SurfaceProps & {
    statusBinding?: StatusBinding;
    issueEdits?: IssueEdits;
    onRemoveIssue?: () => void;
    issueHasPullRequests?: boolean;
  },
) {
  const { thread } = p;
  const displayed = useDisplayedThreadPreferences(p, thread.id)(thread);
  const updatePreference = useThreadPreference(p);
  const client = useQueryClient();
  const placement = useFramePlacement();
  const busy = useRef(new Set<string>());
  const row = useRef<HTMLDivElement>(null);
  const [error, setError] = useState("");
  const [created, setCreated] = useState<string | null>(null);
  const [opened, setOpened] = useState(false);
  const [contextOpen, setContextOpen] = useState(false);
  const room = useQuery({
    queryKey: [...key(p), "channel", thread.channelId],
    queryFn: ({ signal }) =>
      p.command(c.getChannel, { channelId: thread.channelId }, signal),
    enabled: p.enabled !== false && opened && p.writable === undefined,
  });
  // canPost is the server's write check: joined, not archived, and the
  // project not archived (01 C-10, D-37). A deleted thread takes no writes.
  const writable = p.writable ?? (!!room.data?.canPost && !thread.deletedAt);
  const visibleThread = !thread.deletedAt && thread.type !== "activity";
  const sourceType =
    thread.subChannel?.type ?? (room.isSuccess ? room.data.type : undefined);
  const canCreateIssueInProject =
    visibleThread && !!sourceType && isDataChannel(sourceType);
  const isAuthor =
    thread.authorId === p.session.member.id &&
    writable &&
    !thread.transcription?.turn;
  // Matches the menu's Delete: an Issue with pull requests can't be deleted (03 IS-18).
  const deleteBlocked = !!thread.isIssue && p.issueHasPullRequests !== false;
  const loc = threadLocation(thread);
  const rowOpen = useThreadRowOpen(
    loc,
    !!p.rowFocusable && !p.ancestor && p.enabled !== false,
  );
  async function action(a: ThreadMenuAction) {
    if (busy.current.has(a)) return;
    setError("");
    const input = { threadId: thread.id };
    busy.current.add(a);
    let invalidate = false;
    try {
      switch (a) {
        case "create-issue-in-project":
          if (canCreateIssueInProject && !thread.isPrivate)
            p.select({ thread, operation: a });
          return;
        case "create-issue": {
          if (!thread.canCreateIssue || created) return;
          const issue = await p.command(issueCommands.attach, input);
          setCreated(issue.identifier);
          await client.invalidateQueries({ queryKey: projectKey(p) });
          invalidate = true;
          break;
        }
        case "copy-issue-id":
          if (p.statusBinding) await copyText(p.statusBinding.issue.identifier);
          return;
        case "copy-branch-name":
          if (p.statusBinding?.issue.branch)
            await copyText(p.statusBinding.issue.branch);
          return;
        case "rename-issue":
          p.statusBinding?.edits?.onRename?.();
          return;
        case "regenerate-title":
          p.statusBinding?.edits?.onRegenerateTitle?.();
          return;
        case "set-due-date":
          p.statusBinding?.openDue();
          return;
        case "copy-text":
          await copyText(thread.body);
          return;
        case "view-context":
          if (visibleThread) setContextOpen(true);
          return;
        case "reply":
          requestReplyFocus(thread.id);
          p.navigate(loc, { element: "thread" });
          return;
        case "follow":
        case "unfollow":
          updatePreference({ ...input, kind: "follow", value: a === "follow" });
          return;
        case "save-for-later":
        case "remove-from-later":
          updatePreference({
            ...input,
            kind: "save",
            value: a === "save-for-later",
          });
          return;
        case "mark-unread":
          await p.command(c.markRead, {
            ...input,
            channelId: thread.channelId,
            unread: true,
          });
          invalidate = true;
          break;
        case "make-public":
          p.select({ thread, operation: "publish" });
          return;
        case "add-reaction":
          p.select({
            thread,
            operation: "react",
            // The menu closes, so the picker opens at the row's reaction button.
            anchor:
              row.current?.querySelector(
                '[data-slot="root-post-reactions"] [aria-label="Add reaction"], [data-slot="thread-actions"] > button',
              ) ?? row.current,
          });
          return;
        case "edit":
        case "delete":
          p.select({ thread, operation: a });
          return;
        case "share":
          if (visibleThread && !thread.isPrivate)
            p.select({ thread, operation: a });
          return;
        case "edit-and-resend":
          p.resendPrompt?.();
          return;
        case "stop-agent":
          p.onStopAgent?.();
          return;
        case "stop-run":
          p.agentReply?.onStop?.();
          return;
        case "retry-run":
          await p.agentReply?.onRetry?.();
          return;
        default:
          return;
      }
      if (a === "create-issue") setCreated(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't update this thread.");
    } finally {
      busy.current.delete(a);
    }
    if (invalidate) void client.invalidateQueries({ queryKey: key(p) });
  }
  const copyLink = () =>
    void copyText(locationUrl(loc).href).catch(() =>
      setError("Couldn't copy link."),
    );
  const reader = useMeetingReader();
  const compact =
    !!reader &&
    p.enabled !== false &&
    visibleThread &&
    thread.transcription?.status === "ready";
  const items = (
    <>
      {p.enabled !== false && thread.transcription && (
        <TranscriptMenu row={thread} />
      )}
      {p.enabled !== false && (
        <BoundThreadMenuItems
          binding={p.statusBinding}
          frame={placement === "split" ? "main" : placement}
          onOpen={(target) =>
            p.navigate(loc, {
              element: "thread",
              target: target === "default" ? undefined : target,
            })
          }
          onCopyLink={copyLink}
          canReply={writable}
          canReact={writable}
          inChannelFeed={p.channelFeed && writable && !thread.isPrivate}
          isPrivate={thread.isPrivate}
          showShare={visibleThread}
          canViewContext={visibleThread}
          isAuthor={isAuthor}
          generated={!!thread.transcription}
          followed={displayed.isFollowing}
          saved={!!displayed.savedState}
          parentIsPrivate={p.parentPrivate && thread.type !== "pr"}
          issue={
            thread.isIssue
              ? {
                  mode: "partial",
                  ...(writable && p.issueEdits),
                  onRegenerateTitle: p.issueEdits?.onRegenerateTitle,
                  onRemove: p.onRemoveIssue,
                  hasPullRequests: p.issueHasPullRequests,
                }
              : undefined
          }
          canCreateIssue={!!thread.canCreateIssue && !created}
          canCreateIssueInProject={canCreateIssueInProject}
          canEditAndResend={!!p.resendPrompt}
          {...agentMenuProps(p)}
          onAction={(a) => void action(a)}
        />
      )}
      {/* A post not yet synced to the server still offers its local actions. */}
      {p.enabled === false && p.resendPrompt && (
        <DropdownMenuItem onClick={p.resendPrompt}>
          <SendIcon aria-hidden />
          Edit and resend
        </DropdownMenuItem>
      )}
      {p.enabled === false && p.agentReply?.onRetry && (
        <DropdownMenuItem onClick={() => void action("retry-run")}>
          <RotateCwIcon aria-hidden />
          Retry
        </DropdownMenuItem>
      )}
      {p.enabled === false && p.agentReply?.onStop && (
        <DropdownMenuItem onClick={() => void action("stop-run")}>
          <SquareIcon aria-hidden />
          Stop
        </DropdownMenuItem>
      )}
      {p.enabled === false && p.onStopAgent && (
        <DropdownMenuItem onClick={() => void action("stop-agent")}>
          <SquareIcon aria-hidden />
          Stop agent
        </DropdownMenuItem>
      )}
      {p.later && (
        <LaterCompletionMenuItem
          completed={displayed.savedState === "completed"}
          onCompletedChange={p.later}
        />
      )}
    </>
  );

  const hasLocalActions =
    !!p.resendPrompt ||
    !!p.onStopAgent ||
    !!p.agentReply?.onRetry ||
    !!p.agentReply?.onStop;
  if (p.enabled === false && !hasLocalActions) return p.children;
  return (
    <Items.Provider
      value={{
        full: items,
        root: compact && !thread.transcription?.turn,
        more: compact ? (
          <TranscriptMenu
            row={thread}
            onCopy={copyLink}
            onReply={writable ? () => void action("reply") : undefined}
          />
        ) : undefined,
      }}
    >
      <ContextMenu
        onOpenChange={(open, details) => {
          // Let the row hold open the configured destination. The ellipsis
          // remains available to touch, keyboard and pointer users.
          if (
            open &&
            isIPad() &&
            p.rowFocusable &&
            details.event.type === "touchstart"
          ) {
            details.cancel();
            return;
          }
          if (open) setOpened(true);
        }}
      >
        <ContextMenuTrigger
          ref={row}
          render={
            <div
              data-visible-reply={p.visibleReplyId}
              data-thread-row-focus={p.rowFocusable ? thread.id : undefined}
              tabIndex={p.rowFocusable ? 0 : undefined}
            />
          }
          className={
            p.rowFocusable
              ? "relative isolate block select-text rounded-sm outline-hidden focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset hover:bg-thread-selected"
              : "block select-text"
          }
          {...rowOpen}
          onPointerDownCapture={() => {
            if (p.writable === undefined) setOpened(true);
          }}
          onClickCapture={rememberPressedButton}
          onFocusCapture={() => {
            if (p.writable === undefined) setOpened(true);
          }}
          onKeyDown={(event) => {
            if (
              !p.rowFocusable ||
              p.enabled === false ||
              (isIPad() &&
                (event.nativeEvent.isComposing || event.keyCode === 229))
            )
              return;
            if (
              (event.key === "F10" && event.shiftKey) ||
              event.key === "ContextMenu"
            ) {
              event.preventDefault();
              openRowContextMenu(event.currentTarget);
              return;
            }
            if (
              event.key === "Enter" &&
              event.target === event.currentTarget &&
              !event.metaKey &&
              !event.ctrlKey &&
              !event.altKey
            ) {
              event.preventDefault();
              p.navigate(loc, { element: "thread" });
              return;
            }
            const key = event.key.toLowerCase();
            // 01 단축키: ⌘⌫ deletes the selected row like the menu's Delete.
            if (
              key === "backspace" &&
              event.metaKey &&
              !event.ctrlKey &&
              !event.altKey &&
              !event.shiftKey &&
              event.target === event.currentTarget
            ) {
              if (isAuthor && !deleteBlocked) {
                event.preventDefault();
                void action("delete");
              }
              return;
            }
            if (acceptsRowShortcut(event.nativeEvent) && !event.shiftKey) {
              // 01 단축키: R, U and E run Reply, Mark as unread and Edit when the
              // menu offers them.
              if (key === "r" && writable) {
                event.preventDefault();
                void action("reply");
                return;
              }
              if (
                key === "u" &&
                p.channelFeed &&
                writable &&
                !thread.isPrivate
              ) {
                event.preventDefault();
                void action("mark-unread");
                return;
              }
              if (key === "e" && isAuthor && !thread.transcription) {
                event.preventDefault();
                void action("edit");
                return;
              }
              if (key === "i" && thread.canCreateIssue && !created) {
                event.preventDefault();
                void action("create-issue");
                return;
              }
              if (key === "s" && visibleThread && !thread.isPrivate) {
                event.preventDefault();
                void action("share");
                return;
              }
            }
            const shortcut = singleKeyRowAction(event.nativeEvent, {
              hasLaterCompletion: Boolean(p.later),
            });
            if (!shortcut) return;
            event.preventDefault();
            if (shortcut === "follow")
              void action(displayed.isFollowing ? "unfollow" : "follow");
            else if (shortcut === "later")
              void action(
                displayed.savedState ? "remove-from-later" : "save-for-later",
              );
            else if (shortcut === "complete")
              p.later?.(displayed.savedState !== "completed");
          }}
        >
          {p.children}
        </ContextMenuTrigger>
        <ContextMenuContent className="w-64">{items}</ContextMenuContent>
      </ContextMenu>
      {error && <p role="alert">{error}</p>}
      {contextOpen && (
        <ThreadContext
          {...p}
          threadId={thread.id}
          channelId={thread.channelId}
          onClose={() => setContextOpen(false)}
        />
      )}
    </Items.Provider>
  );
}
