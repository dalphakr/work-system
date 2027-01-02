import {
  hashKey,
  useInfiniteQuery,
  useMutation,
  useQueries,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import {
  MarkdownFileProvider,
  type TaskCheckboxToggle,
  useMarkdownFiles,
} from "@work-system/markdown";
import {
  type ConversationChannel,
  type ConversationThread,
  conversationCommands as c,
  subChannelDisplay,
} from "@work-system/protocol/conversations";
import {
  isDataChannel,
  type RowAnchor,
} from "@work-system/protocol/data-channels";
import { listFileActivity } from "@work-system/protocol/file-activity";
import { grantCommands, projectCommands } from "@work-system/protocol/projects";
import { rdbCommands } from "@work-system/protocol/rdb";
import { Badge } from "@work-system/ui/components/ui/badge";
import { Button } from "@work-system/ui/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "@work-system/ui/components/ui/dropdown-menu";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
} from "@work-system/ui/components/ui/empty";
import { Separator } from "@work-system/ui/components/ui/separator";
import { Skeleton } from "@work-system/ui/components/ui/skeleton";
import { Spinner } from "@work-system/ui/components/ui/spinner";
import {
  formatDateSeparator,
  formatPostDate,
} from "@work-system/ui/lib/date-time";
import { cn } from "@work-system/ui/lib/utils";
import type { ComposerRowAnchor } from "@work-system/ui/patterns/composer/composer";
import { ConversationActivityRow } from "@work-system/ui/patterns/dm/conversation-activity-row";
import { DmTabHeader } from "@work-system/ui/patterns/dm/dm-tab-header";
import { ThreadRowSkeletons } from "@work-system/ui/patterns/feed/thread-row-skeletons";
import { FileCommentQuote } from "@work-system/ui/patterns/files/file-comments";
import { NotificationLevelButton } from "@work-system/ui/patterns/notifications/notification-level";
import {
  DataChannelBody,
  DataChannelJoinBar,
  RowThreadLabel,
} from "@work-system/ui/patterns/structured-data/data-channel";
import { ReplyListEmpty } from "@work-system/ui/patterns/thread/reply-list";
import {
  RootPost,
  type ThreadSection,
} from "@work-system/ui/patterns/thread/root-post";
import { ThreadFileList } from "@work-system/ui/patterns/thread/thread-file-list";
import {
  ThreadStatusBadge,
  threadPaddingX,
} from "@work-system/ui/patterns/thread/thread-parts";
import type { ThreadRowProps } from "@work-system/ui/patterns/thread/thread-row";
import { ChannelScreen } from "@work-system/ui/screens/channel/channel-screen";
import {
  DmDeactivatedNotice,
  DmScreen,
} from "@work-system/ui/screens/dm/dm-screen";
import { ThreadScreen } from "@work-system/ui/screens/thread/thread-screen";
import { TabHeader } from "@work-system/ui/shell/tab-header";
import {
  ArchiveIcon,
  ChevronRight,
  CircleAlertIcon,
  EllipsisVertical,
  FlagIcon,
  FolderIcon,
  FolderInputIcon,
  Hash,
  InfoIcon,
  LinkIcon,
  ListTreeIcon,
  LockIcon,
  LogOutIcon,
  MailOpenIcon,
  MessagesSquare,
  RotateCwIcon,
  Search,
  UserRound,
  XIcon,
} from "lucide-react";
import type {
  MouseEvent as ReactMouseEvent,
  ReactNode,
  RefObject,
} from "react";
import {
  Fragment,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { z } from "zod";
import { failureText, notifyFailure } from "../../action-failure";
import { CommandError, serverUnreachable } from "../../api";
import { copyText } from "../../clipboard";
import type { ScreenProps } from "../../feature";
import {
  FrameHeader,
  FrameHeaderAction,
  frameLayouts,
} from "../../frame-header";
import { useFrameToastManager } from "../../frame-toast";
import { useTabletReadingAnchor } from "../../ipad/chat.ts";
import { isIPad } from "../../ipad/platform.ts";
import { visibleReadSignal } from "../../ipad/session-requests.ts";
import { LoadErrorEmpty, LoadErrorLine } from "../../load-error";
import { LocationLink, locationUrl } from "../../location-link";
import { createUuid } from "../../uuid";
import {
  hasLocalRuntime,
  LocalCommandError,
  localCommand,
} from "../local/client";
import { useFileComments } from "../local/file-comment-state";
import { LocalApprovalCards } from "../local/local-approval-cards";
import {
  mergeAgentReplies,
  projectAgentThread,
} from "../local/thread-projection";
import { DevAnswerWidgets } from "../plugins";
import { projectKey, useData } from "../projects/data";
import {
  githubConnectionCancelled,
  withGitHubConnection,
} from "../projects/github-gate";
import { IssueRenameContext } from "../projects/issue-rename";
import { joinActiveProject } from "../projects/join-project";
import { PrivatePullData } from "../projects/private-pull-data";
import { IssueDataPullEntry } from "../projects/pull-composer";
import { ProjectThreadIssue } from "../projects/thread-issue";
import { searchLocation } from "../search/state";
import { tableLocation } from "../structured-data/location";
import {
  formatRowAnchorKey,
  rowAnchorKey,
} from "../structured-data/row-anchor";
import {
  jumpToTableRow,
  rememberTableRowHighlight,
  tableRowCommentScope,
} from "../structured-data/table-row-comments-state";
import {
  activityTimestamp,
  threadTimestamp,
  timelineTimestamp,
} from "../timestamps";
import { isInput } from "./agent-run-cards";
import {
  agentActive,
  useAgentJournals,
  useLocalAgentDetail,
  useLocalAgentJournals,
} from "./agent-run-data";
import {
  AgentRunReply,
  type AgentRunView,
  localAgentRuns,
  useAgentRunPane,
} from "./agent-run-view";
import { agentBadge } from "./agent-thread";
import { canLeaveChannel } from "./channel-actions";
import {
  ArchiveChannel,
  ChannelDetails,
  ChannelMembers,
  channelFamily,
  channelMemberCount,
  MoveChannel,
} from "./channel-dialogs";
import {
  channelFeedItems,
  type FileActivity,
  isChannelReadPost,
  rejectsThreadFeedOption,
} from "./channel-feed";
import {
  CloudAgentRequestCard,
  cloudAgentRequestQuery,
} from "./cloud-agent-request-card";
import { PostComposer } from "./composer";
import { requestReplyFocus, useRequestedReplyFocus } from "./composer-focus";
import {
  ConversationDay,
  timelineDays,
  UnreadBoundary,
} from "./conversation-dividers";
import {
  key,
  threadFirstLine,
  threadLocation,
  useChannels,
  useConversationEvents,
  usePending,
  usePeople,
} from "./data";
import { DateJumpMenu } from "./date-jump-menu";
import { dmFailureTitle, dmView } from "./direct";
import { FileActivityLink, FileActivityThread } from "./file-channel-activity";
import { ConversationMarkdown } from "./file-mentions";
import { type GroupDmDialog, GroupDmDialogs } from "./group-dm";
import { InlineThreadEdit } from "./inline-edit";
import { ThreadRowWithPRSummary, usePRReplySummaries } from "./issue-pr-reply";
import { discardFailedPost, syncPost } from "./local-posts";
import {
  canTogglePostCheckboxes,
  memberMentionResolver,
  togglePostTaskCheckbox,
} from "./markdown-helpers";
import { ParentConversationPost } from "./parent-conversation-post";
import { PendingConversationRow } from "./pending-conversation-row";
import { postAuthor, reactorNames } from "./post-author";
import {
  PostedConversationBody,
  PostedThreadShare,
} from "./posted-conversation-body";
import { PostedThreadActions } from "./posted-thread-actions";
import {
  type ChannelReadCursor,
  channelReadCursorOf,
  isPostAfterReadCursor,
  isReadCursorEarlier,
} from "./read-cursor";
import { type PreviousPrompt, previousPrompt } from "./resend-prompt";
import { useThreadListNavigation } from "./row-shortcuts";
import { useSessionRequestCards } from "./session-requests";
import { ShareRows } from "./share-rows";
import {
  ThreadActionSurface,
  ThreadBodyLink,
  ThreadMore,
} from "./thread-actions-menu";
import { useThreadIssuePages } from "./thread-issue-pages";
import { ThreadIssues } from "./thread-issues";
import { type Selected, ThreadMenu } from "./thread-menu";
import { useDisplayedThreadPreferences } from "./thread-preferences";
import {
  type ThreadReactionChange,
  useDisplayedThreadReactions,
  useThreadReaction,
} from "./thread-reactions";
import { threadRowGutter } from "./thread-row-open";
import { useThreadRunStatuses } from "./thread-run-status";
import {
  firstFollowUp,
  recordingRoot,
  topicPost,
} from "./transcription/native";
import {
  inProgress,
  PendingRecording,
  RecordingProgress,
  transcriptMetadata,
  useReceipts,
} from "./transcription/posts";
import { isRecordingPlaceholder } from "./transcription/posts-title";
import { MeetingReader } from "./transcription/reader";

import { observeVisibleReplies } from "./visible-replies";
import "./private-replies.css";

const date = (row: ConversationThread) =>
  new Date(row.publishedAt ?? row.createdAt);

function replyParentLink({
  sendToChannel,
  parentThreadId,
  parentFirstLine,
  parentLocationKind,
}: ConversationThread): ThreadRowProps["parentThreadLink"] {
  if (!sendToChannel || !parentThreadId || parentFirstLine == null) return;
  const location = {
    kind: parentLocationKind ?? "thread",
    id: parentThreadId,
    title: parentFirstLine,
  };
  return {
    firstLine: parentFirstLine,
    render: (props) => (
      <LocationLink {...props} element="thread" location={location} />
    ),
  };
}

// The focused composer's controls float over the list. Move only its jump
// button above the covered part, keeping the reading position and gap intact.
function positionArrivalButton(area: HTMLElement) {
  const button = area
    .closest("[data-conversation-channel], [data-conversation-thread]")
    ?.querySelector<HTMLElement>(
      '[data-slot="thread-list-new-threads"], [data-slot="thread-screen-new-replies"]',
    );
  const list = button?.parentElement;
  if (!button || !list) return;
  const setInset = (height: number) => {
    const inset = height > 0 ? `${height}px` : "";
    if (button.style.marginBottom === inset) return;
    button.style.marginBottom = inset;
    // Button transitions all properties. Its hit target must clear the controls
    // on the first frame, without interrupting hover or press feedback.
    for (const animation of button.getAnimations()) {
      if (
        animation instanceof CSSTransition &&
        animation.transitionProperty === "margin-bottom"
      )
        animation.finish();
    }
  };
  const measure = () =>
    setInset(
      list.getBoundingClientRect().bottom - area.getBoundingClientRect().top,
    );
  measure();
  const observer = new ResizeObserver(measure);
  observer.observe(area);
  observer.observe(list);
  return () => {
    observer.disconnect();
    setInset(0);
  };
}

// Let the post scroll away in the shared scrollport, keeping its section tabs visible.
function pinReplyTabs(root: HTMLDivElement | null) {
  const scrollport = root?.parentElement;
  if (!root || !scrollport) return;
  const measure = () => {
    const tabs = root.querySelector(
      '[data-slot="root-post-section-tabs"] [role="tablist"]',
    );
    if (!tabs) return;
    const height = tabs.getBoundingClientRect().height;
    root.style.top = `${height - root.getBoundingClientRect().height}px`;
    scrollport.style.setProperty("--reply-tabs-height", `${height}px`);
  };
  measure();
  const observer = new ResizeObserver(measure);
  observer.observe(root);
  return () => {
    observer.disconnect();
    root.style.removeProperty("top");
    scrollport.style.removeProperty("--reply-tabs-height");
  };
}

// A realtime refresh can replace an infinite query's fetchNextPage with a
// refetch of its existing pages. Keep the user's request until that window's
// last page changes, or the server returns an error.
function useEarlierPage(
  query: {
    data?: { pageParams: readonly unknown[] };
    hasNextPage: boolean;
    isFetching: boolean;
    isFetchingNextPage: boolean;
    isError: boolean;
    fetchNextPage: (options: { cancelRefetch: false }) => Promise<unknown>;
  },
  windowKey: readonly unknown[],
  allowed: boolean,
) {
  const [requested, setRequested] = useState<string>();
  const boundary = hashKey([...windowKey, query.data?.pageParams.at(-1)]);
  const pending =
    requested === boundary && allowed && query.hasNextPage && !!query.data;
  const { fetchNextPage, isError, isFetching } = query;
  useEffect(() => {
    if (requested === undefined) return;
    if (!pending || (isError && !isFetching)) setRequested(undefined);
    else if (!isFetching) void fetchNextPage({ cancelRefetch: false });
  }, [fetchNextPage, isError, isFetching, pending, requested]);
  return {
    loading: query.isFetchingNextPage || (pending && (!isError || isFetching)),
    load: () => {
      setRequested(boundary);
      void fetchNextPage({ cancelRefetch: false });
    },
  };
}

/** 01 R-04: the newer page also loads when its button scrolls into view. */
function MessagePageButton({
  direction,
  watching = false,
  loading,
  disabled,
  error,
  onLoad,
}: {
  direction: "earlier" | "newer";
  watching?: boolean;
  loading: boolean;
  disabled: boolean;
  error: unknown;
  onLoad: () => void;
}) {
  const button = useRef<HTMLButtonElement>(null);
  const loadInView = useEffectEvent(onLoad);
  useEffect(() => {
    const target = button.current;
    if (!watching || disabled || error || !target) return;
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) loadInView();
    });
    observer.observe(target);
    return () => observer.disconnect();
  }, [watching, disabled, error]);
  if (error && !loading)
    return (
      <LoadErrorLine
        message={`Couldn't load ${direction} messages.`}
        error={error}
        onRetry={onLoad}
      />
    );
  return (
    <Button
      ref={button}
      variant="ghost"
      disabled={disabled}
      aria-busy={loading || undefined}
      onClick={onLoad}
    >
      {loading && <Spinner aria-hidden />}
      {loading
        ? `Loading ${direction} messages…`
        : `Load ${direction} messages`}
    </Button>
  );
}

/**
 * 01 L-03: the end of a channel feed or of a thread's replies. With the end in
 * view the list follows new rows. With an earlier part in view, rows that
 * arrive keep that part in place and raise New threads or New replies. The
 * viewer's own posts scroll to the end.
 */
function FeedEnd({
  sentinel,
  enabled,
  newestAt,
  newestIsOwn,
  sending,
  windowed,
  onNewBelow,
}: {
  sentinel: RefObject<HTMLDivElement | null>;
  enabled: boolean;
  newestAt: number;
  newestIsOwn: boolean;
  sending: number;
  windowed: boolean;
  onNewBelow: (newBelow: boolean) => void;
}) {
  const endInView = useRef(true);
  const previous = useRef<{
    newestAt: number;
    sending: number;
    windowed: boolean;
    contentTop: number;
  }>(undefined);
  const reportNewBelow = useEffectEvent(onNewBelow);
  useEffect(() => {
    const target = sentinel.current;
    const scroller = feedScroller(target);
    if (!enabled || !target || !scroller) return;
    const observer = new IntersectionObserver(
      (entries) => {
        endInView.current = entries.some((entry) => entry.isIntersecting);
        if (endInView.current) reportNewBelow(false);
      },
      { root: scroller, rootMargin: "0px 0px 4px 0px" },
    );
    observer.observe(target);
    const stopFollowingResize = scroller.closest('[data-slot="file-comments"]')
      ? preserveFileCommentScroll(scroller)
      : undefined;
    const remember = () => {
      if (previous.current)
        previous.current.contentTop = feedContentTop(target, scroller);
    };
    scroller.addEventListener("scroll", remember, { passive: true });
    return () => {
      observer.disconnect();
      stopFollowingResize?.();
      scroller.removeEventListener("scroll", remember);
    };
  }, [enabled, sentinel]);
  // Runs after every commit so the remembered position matches the rows that
  // were on screen right before new ones arrive.
  useLayoutEffect(() => {
    const target = sentinel.current;
    if (!enabled || !target) return;
    const scroller = feedScroller(target);
    const before = previous.current;
    const arrived = !!before && newestAt > before.newestAt;
    if (before && !before.windowed) {
      if (
        sending > before.sending ||
        (arrived && (newestIsOwn || endInView.current))
      )
        target.scrollIntoView({ block: "end" });
      else if (arrived && scroller) {
        scroller.scrollTop +=
          feedContentTop(target, scroller) - before.contentTop;
        reportNewBelow(true);
      }
    }
    previous.current = {
      newestAt,
      sending,
      windowed,
      contentTop: scroller ? feedContentTop(target, scroller) : 0,
    };
  });
  return <div ref={sentinel} />;
}

function feedScroller(target: HTMLElement | null) {
  return (
    target?.closest<HTMLElement>(
      '[data-slot="thread-list"], [data-slot="thread-screen-body"]',
    ) ?? null
  );
}

// ThreadList uses column-reverse. Zero stays at the newest comment, but a
// reader above it needs the same top row when the inline composer grows.
function preserveFileCommentScroll(list: HTMLElement) {
  let height = list.clientHeight;
  let top = list.scrollTop;
  const remember = () => {
    if (list.clientHeight === height && height) top = list.scrollTop;
  };
  const resize = new ResizeObserver(() => {
    const next = list.clientHeight;
    if (!next || next === height) return;
    if (height && top < -1) list.scrollTop = top + next - height;
    height = next;
    remember();
  });
  resize.observe(list);
  list.addEventListener("scroll", remember, { passive: true });
  return () => {
    resize.disconnect();
    list.removeEventListener("scroll", remember);
  };
}

// Where the feed's rows start, measured from the top of the scrolled area.
function feedContentTop(target: HTMLElement, scroller: HTMLElement) {
  return (
    (target.parentElement ?? target).getBoundingClientRect().top -
    scroller.getBoundingClientRect().top
  );
}
type TimelineProps = ScreenProps & {
  dataDatabase?: {
    id: string;
    displayName: string;
  };
  dataTargetName?: string;
  rowAnchorFilter?: RowAnchor;
  composerRowAnchor?: {
    anchor: RowAnchor;
    display: ComposerRowAnchor;
  };
  onRowAnchorPosted?: () => void;
  renderRowAnchor?: (row: ConversationThread) => ReactNode;
  renderThreadQuote?: (threadId: string) => ReactNode;
  outdatedFileComments?: ReadonlySet<string>;
  renderFileChannel?: (parts: {
    listing: ReactNode;
    composer: ReactNode;
    onShowNewThreads?: () => void;
  }) => ReactNode;
  renderDataChannel?: (parts: {
    listing: ReactNode;
    composer: ReactNode;
    onShowNewThreads?: () => void;
    state: "loading" | "empty" | "ready";
    room: ConversationChannel;
    tableTarget?: {
      rdb: string;
      schema: string;
      table: string;
      rdbDisplayName: string;
      exists: boolean;
    };
  }) => ReactNode;
};
// Visits that already opened their DM, so a remounted screen (a tab shown
// again, a frame reloaded) does not count the same visit twice.
const reopenedVisits = new Set<string>();
const ConversationPane = withGitHubConnection(Pane);
export function Timeline(p: TimelineProps) {
  const people = usePeople(p);
  const markdownFiles = useMarkdownFiles();
  const resolveMemberMention = useMemo(
    () => memberMentionResolver(people.data?.members, p.session.member),
    [people.data?.members, p.session.member],
  );
  return (
    <MarkdownFileProvider value={{ ...markdownFiles, resolveMemberMention }}>
      <ConversationPane
        key={`${p.session.member.id}:${p.location.kind}:${p.location.id}`}
        {...p}
      />
    </MarkdownFileProvider>
  );
}
const networkUnavailable = (error: unknown) =>
  serverUnreachable(error) ||
  (error instanceof CommandError && error.status >= 500);

function locationUnavailable(error: unknown): error is CommandError {
  return (
    error instanceof CommandError &&
    ((error.status === 403 && error.code === "forbidden") ||
      (error.status === 404 && error.code === "not_found"))
  );
}

// A deep link has no mounted file list. Require a fresh read of the same
// channel before displaying an anchor, even when the path was reused.
function FileThreadQuote({
  session,
  projectId,
  path,
  channelId,
  threadId,
}: Pick<ScreenProps, "session"> & {
  projectId: string;
  path: string;
  channelId: string;
  threadId: string;
}) {
  const comments = useFileComments(
    session,
    { projectId, path },
    false,
    channelId,
  );
  if (comments.error || comments.data?.channelId !== channelId) return null;
  const anchor = comments.data.anchors.find(
    (item) => item.threadId === threadId,
  )?.anchor;
  return anchor ? (
    <FileCommentQuote
      passive
      text={"quote" in anchor ? anchor.quote : anchor.label}
    />
  ) : null;
}

function Pane(p: TimelineProps) {
  useConversationEvents(p);
  const localScreen = !isIPad() && p.location.kind === "local-agent-thread";
  const detail = localScreen || p.location.kind === "thread";
  const threadSize =
    p.placement === "split"
      ? "compact"
      : p.placement === "floating" || p.placement === "drawer"
        ? "floating"
        : "standard";
  const id = p.location.id ?? "";
  const localRoot = useLocalAgentDetail(p, localScreen ? id : undefined);
  const threadRunStatuses = useThreadRunStatuses(p, !detail);
  const client = useQueryClient();
  const channels = useChannels(p);
  const people = usePeople(p);
  const togglingCheckboxIds = useRef(new Set<string>());
  const [togglingCheckboxes, setTogglingCheckboxes] = useState<
    ReadonlySet<string>
  >(() => new Set());
  const pending = usePending(p);
  const issuesRequest =
    p.location.kind === "thread" && p.location.issuesRequestId;
  const [privateRepliesOpen, setPrivateRepliesOpen] = useState(false);
  const privateToggle = useRef<HTMLButtonElement>(null);
  const [requestedSection, setSection] = useState<ThreadSection>(
    issuesRequest ? "issues" : "replies",
  );
  useEffect(() => {
    setSection(issuesRequest ? "issues" : "replies");
  }, [issuesRequest]);
  const [detailsOpen, setDetailsOpen] = useState(false);
  const [compactMenu, setCompactMenu] = useState(false);
  const [membersOpen, setMembersOpen] = useState(false);
  // Move to folder and the Archive channel confirmation (01 C-10, C-27).
  const [lifecycleDialog, setLifecycleDialog] = useState<"move" | "archive">();
  const [groupDialog, setGroupDialog] = useState<GroupDmDialog>();
  const [actionError, setActionError] = useState("");
  const [selected, setSelected] = useState<Selected | null>(null);
  // The thread whose row body is an editor (01 I-16).
  const [editing, setEditing] = useState<string | null>(null);
  const select = (choice: Selected) => {
    if (choice.operation === "edit" && !isIPad()) setEditing(choice.thread.id);
    else setSelected(choice);
  };
  const [renaming, setRenaming] = useState<{
    locationId: string;
    threadId: string;
  }>();
  const [resend, setResend] = useState<{
    source: PreviousPrompt;
    locationId: string;
    requestId: string;
  }>();
  const root = useQuery({
    queryKey: [...key(p), "thread", id],
    queryFn: ({ signal }) => p.command(c.getThread, { threadId: id }, signal),
    enabled: detail,
    refetchOnMount: "always",
    refetchInterval: (query) =>
      recordingRoot(query.state.data?.thread) &&
      inProgress(query.state.data?.thread.transcription) &&
      !query.state.error
        ? 3000
        : localScreen &&
            localRoot.data?.rootSynced === false &&
            (!query.state.error ||
              networkUnavailable(query.state.error) ||
              (query.state.error instanceof CommandError &&
                query.state.error.status === 404))
          ? 900
          : false,
  });
  const serverPost = root.data?.thread;
  const reportTabIcon = detail ? p.reportThreadTabIcon : undefined;
  type IconVisit = {
    id: string;
    report: NonNullable<ScreenProps["reportThreadTabIcon"]>;
  };
  const [checkedVisit, setCheckedVisit] = useState<IconVisit>();
  const [checkedLocalVisit, setCheckedLocalVisit] = useState<IconVisit>();
  const checkLocalOwner = localScreen && hasLocalRuntime();
  const refetchRoot = root.refetch;
  const refetchLocalRoot = localRoot.refetch;
  useEffect(() => {
    if (!reportTabIcon || !id) return;
    let current = true;
    const visit = { id, report: reportTabIcon };
    // Join the screen's in-flight read. Cached content alone cannot confirm a new visit.
    void refetchRoot({ cancelRefetch: false }).then(() => {
      if (current) setCheckedVisit(visit);
    });
    if (checkLocalOwner) {
      void refetchLocalRoot({ cancelRefetch: false }).then(() => {
        if (current) setCheckedLocalVisit(visit);
      });
    }
    return () => {
      current = false;
    };
  }, [reportTabIcon, id, refetchRoot, checkLocalOwner, refetchLocalRoot]);
  const nearestAgentRoot =
    serverPost && !serverPost.deletedAt && !root.error
      ? [...(root.data?.ancestors ?? []), serverPost].findLast(
          (row) => row.agentPostKind === "thread",
        )
      : undefined;
  const serverAgentRoot =
    nearestAgentRoot?.authorId === p.session.member.id &&
    !nearestAgentRoot.deletedAt
      ? nearestAgentRoot
      : undefined;
  const relatedAgent = useLocalAgentDetail(
    p,
    localScreen || isIPad() ? undefined : serverAgentRoot?.id,
  );
  const local = localScreen ? localRoot : relatedAgent;
  const localData =
    localScreen &&
    localRoot.data?.thread.id === id &&
    localRoot.data.ownerId === p.session.member.id &&
    localRoot.data.sync?.state !== "rejected" &&
    (!serverPost ||
      (serverPost.authorId === p.session.member.id && !serverPost.deletedAt))
      ? localRoot.data
      : undefined;
  const relatedData =
    serverAgentRoot &&
    relatedAgent.data?.thread.id === serverAgentRoot.id &&
    relatedAgent.data.ownerId === p.session.member.id &&
    relatedAgent.data.sync?.state !== "rejected"
      ? relatedAgent.data
      : undefined;
  const localRead = localScreen ? localData : relatedData;
  // Posts saved on this device that haven't reached the server show
  // cloud-off after their time (04 13-4).
  const notSynced = new Set(localRead?.pendingReplyIds);
  if (localRead?.rootSynced === false) notSynced.add(localRead.thread.id);
  const firstSyncPending =
    !serverPost &&
    localData?.rootSynced === false &&
    (!root.error ||
      (root.error instanceof CommandError && root.error.status === 404));
  const rootOffline =
    networkUnavailable(root.error) ||
    (!root.error && root.fetchStatus === "paused");
  const projection = useMemo(
    () =>
      localRead && (!root.error || firstSyncPending || rootOffline)
        ? projectAgentThread(p.session, localRead, id, serverPost)
        : undefined,
    [
      localRead,
      p.session,
      id,
      serverPost,
      root.error,
      firstSyncPending,
      rootOffline,
    ],
  );
  const localRootVisible =
    !!projection && localScreen && (firstSyncPending || rootOffline);
  const post = serverPost ?? (localRootVisible ? projection?.root : undefined);
  const agentRoot = serverAgentRoot ?? (localRootVisible ? post : undefined);
  const channelId = detail ? post?.channelId : id;
  const channel = useQuery({
    queryKey: [...key(p), "channel", channelId],
    queryFn: ({ signal }) =>
      p.command(c.getChannel, { channelId: channelId ?? "" }, signal),
    enabled: !!channelId,
  });
  const room =
    channel.data ??
    (networkUnavailable(channel.error) || (localRootVisible && !channel.error)
      ? projection?.channel
      : undefined);
  const section =
    requestedSection === "issues" && !room?.projectId
      ? "replies"
      : requestedSection;
  const serverAvailable =
    !!channel.data &&
    !channel.error &&
    (!detail ||
      (!!serverPost &&
        !root.error &&
        (!localScreen || (!rootOffline && channel.fetchStatus !== "paused"))));
  // 06 DM: visiting a DM opens it in my list again, however the link reached
  // it (search, Home, a thread's channel, History, an address). A visit is
  // opening the screen, focusing the frame that already shows it, or opening
  // the window at its address. Closing it from the list while it stays on
  // screen sticks until the next visit.
  const visitedDirect =
    !detail &&
    channel.data &&
    ["dm", "group_dm", "self"].includes(channel.data.type)
      ? channel.data.id
      : undefined;
  const visitMark = p.visitMark;
  useEffect(() => {
    if (!visitedDirect || visitMark === undefined) return;
    const visit = `${visitedDirect}:${visitMark}`;
    if (reopenedVisits.has(visit)) return;
    reopenedVisits.add(visit);
    void p
      .command(c.openDirect, { channelId: visitedDirect })
      .then(() => client.invalidateQueries({ queryKey: [...key(p), "dm"] }))
      // The screen still shows the conversation; the list catches up on the
      // next visit or post.
      .catch(() => undefined);
  }, [visitedDirect, visitMark, client, p]);
  const project = useData(
    p,
    projectCommands.get,
    { projectId: room?.projectId ?? "" },
    !!room?.projectId,
  );
  // An archived channel, or any channel of an archived project, only reads
  // (C-10, D-37).
  const readOnlyArchive = !!room?.archived || !!project.data?.archived;
  // 01 L-03: archiving closes the edit row and open Dialogs; the composer's
  // place shows the archive notice.
  useEffect(() => {
    if (!readOnlyArchive) return;
    setEditing(null);
    setSelected(null);
  }, [readOnlyArchive]);
  const unreadAtOpen = useRef<ChannelReadCursor | null | undefined>(undefined);
  const unreadOnOpen = useRef(false);
  // A comment pane can have unread posts before its first stored read position.
  const readCursor =
    channelReadCursorOf(room) ??
    (room?.unread && (room.type === "file" || isDataChannel(room.type))
      ? { at: new Date(0).toISOString() }
      : null);
  // 01 R-04: the opening position follows the channel as the server has it
  // now, so a copy cached from an earlier visit waits for its refetch.
  const roomSettled =
    !channel.data ||
    channel.isFetchedAfterMount ||
    channel.fetchStatus === "paused";
  if (room && roomSettled && unreadAtOpen.current === undefined) {
    unreadOnOpen.current = room.unread;
    unreadAtOpen.current = readCursor;
  }
  const openingKnown = detail || unreadAtOpen.current !== undefined;
  // undefined keeps the opening position. A date jump sets a time, and Most
  // recent sets null (01 C-14).
  const [jumpAt, setJumpAt] = useState<string | null>();
  // 01 R-04: a channel with unread items opens around the last read point,
  // unless returning to a saved scroll position.
  // A channel opened from Home can already have cached detail. Either summary
  // can start a read, but this visit's channel.get determines which page to show.
  const provisionalRoom =
    !openingKnown && !channel.error && p.focused !== false
      ? (channels.data?.find((entry) => entry.id === id) ?? channel.data)
      : undefined;
  const openingHint =
    provisionalRoom?.type === "workspace" || provisionalRoom?.type === "project"
      ? provisionalRoom
      : undefined;
  const openingCursor = openingHint
    ? channelReadCursorOf(openingHint)
    : unreadAtOpen.current;
  const waitingForChannel =
    !openingKnown && (room?.type === "workspace" || room?.type === "project");
  const windowAt = detail
    ? null
    : jumpAt === undefined
      ? !p.restoredScroll && (openingHint?.unread ?? unreadOnOpen.current)
        ? (openingCursor?.at ?? null)
        : null
      : jumpAt;
  // A string is a before cursor. search/reply.tsx shares the reply list key
  // with string page params, so replies keep that shape.
  const feedRoom = openingHint ?? room;
  const projectParentFeed =
    !detail && feedRoom?.type === "project" && !!feedRoom.projectId;
  const parentFeed =
    projectParentFeed ||
    (!detail && (room?.type === "rdb" || room?.type === "schema"));
  const mode = feedRoom?.subChannelDisplay ?? "events";
  const wantsThreads = parentFeed && mode === "threads";
  const [legacyThreadFeed, setLegacyThreadFeed] = useState(false);
  const mixedThreads = wantsThreads && !legacyThreadFeed;
  const fileThreads = projectParentFeed && wantsThreads && legacyThreadFeed;
  const showEvents = parentFeed && mode === "events";
  const showActivity = (projectParentFeed && showEvents) || fileThreads;
  const subChannels = mixedThreads
    ? "threads"
    : showEvents
      ? "events"
      : undefined;
  // Coalesce pending pages by server input when a frame remounts or revalidates.
  const fetchMessagePage = <T,>(
    command: string,
    input: object,
    request: () => Promise<T>,
  ) =>
    client.fetchQuery({
      queryKey: [...key(p), "message-page", command, input],
      queryFn: request,
      gcTime: 0,
      staleTime: 0,
      retry: false,
    });
  const listKey = [
    ...key(p),
    "list",
    detail,
    id,
    ...(p.rowAnchorFilter
      ? ["row-anchor", rowAnchorKey(p.rowAnchorFilter)]
      : []),
    ...(subChannels ? [subChannels] : []),
    ...(windowAt ? [windowAt] : []),
  ];
  const page = useInfiniteQuery({
    queryKey: listKey,
    initialPageParam: (windowAt ? { around: { at: windowAt } } : undefined) as
      | string
      | { after: string; eventCursor?: boolean }
      | { around: { at: string } | { threadId: string } | { eventId: string } }
      | undefined,
    queryFn: (context): Promise<z.output<typeof c.listThreads.output>> => {
      const { pageParam } = context;
      if (detail) {
        const input = { threadId: id };
        if (typeof pageParam === "string") {
          const older = { ...input, before: pageParam };
          return fetchMessagePage(c.listReplies.name, older, () =>
            p.command(c.listReplies, older),
          );
        }
        return p.command(c.listReplies, input, context.signal);
      }
      const scope = {
        channelId: id,
        ...(p.rowAnchorFilter && { row_anchor: p.rowAnchorFilter }),
        subChannels,
      } satisfies z.input<typeof c.listThreads.input>;
      if (typeof pageParam === "string") {
        const input = { ...scope, before: pageParam };
        return fetchMessagePage(c.listThreads.name, input, () =>
          p.command(c.listThreads, input),
        );
      }
      if (pageParam && "after" in pageParam) {
        const input = { ...scope, after: pageParam.after };
        return fetchMessagePage(c.listThreads.name, input, () =>
          p.command(c.listThreads, input),
        );
      }
      return p.command(
        c.listThreads,
        { ...scope, ...pageParam },
        context.signal,
      );
    },
    refetchInterval: (query) =>
      !query.state.error &&
      query.state.data?.pages.some((page) =>
        page.threads.some(
          (t) => recordingRoot(t) && inProgress(t.transcription),
        ),
      )
        ? 3000
        : false,
    // A refetch starts again from a newer page. When the items after its
    // cursor are gone, the next page starts at that cursor so it stays listed.
    getNextPageParam: (page, _pages, param) =>
      typeof param === "object" &&
      "after" in param &&
      !page.threads.length &&
      !page.events?.length
        ? {
            around: param.eventCursor
              ? { eventId: param.after }
              : { threadId: param.after },
          }
        : (page.nextBefore ?? undefined),
    getPreviousPageParam: (page) =>
      "nextAfter" in page && typeof page.nextAfter === "string"
        ? {
            after: page.nextAfter,
            eventCursor: page.events?.some(
              (event) => event.id === page.nextAfter,
            ),
          }
        : undefined,
    enabled:
      !!openingHint ||
      (openingKnown &&
        (localScreen
          ? serverAvailable && !serverPost?.deletedAt
          : detail || !!room)),
  });
  const unsupportedThreads =
    mixedThreads && rejectsThreadFeedOption(page.error);
  useEffect(() => {
    if (!wantsThreads) setLegacyThreadFeed(false);
    else if (unsupportedThreads && page.fetchStatus === "idle")
      setLegacyThreadFeed(true);
  }, [wantsThreads, unsupportedThreads, page.fetchStatus]);
  type ActivityCursor = Pick<FileActivity, "postedAt" | "threadId">;
  const activityKey = [
    ...key(p),
    "file-activity",
    id,
    ...(windowAt ? [windowAt] : []),
  ];
  const activity = useInfiniteQuery({
    queryKey: activityKey,
    initialPageParam: (windowAt ? { around: windowAt } : {}) as
      | { before?: ActivityCursor }
      | { after: ActivityCursor }
      | { around: string },
    queryFn: (context) => {
      const input = { channelId: id, ...context.pageParam };
      return "after" in input || "before" in input
        ? fetchMessagePage(listFileActivity.name, input, () =>
            p.command(listFileActivity, input),
          )
        : p.command(listFileActivity, input, context.signal);
    },
    getNextPageParam: (page, _pages, param) =>
      "after" in param && !page.items.length
        ? { around: param.after.postedAt }
        : page.nextBefore
          ? { before: page.nextBefore }
          : undefined,
    getPreviousPageParam: (page) =>
      page.nextAfter ? { after: page.nextAfter } : undefined,
    enabled:
      showActivity && (!!openingHint || (serverAvailable && openingKnown)),
  });
  const accessDenied = [
    localRootVisible ? null : root.error,
    channel.error,
    page.error,
  ].some(
    (error) =>
      error instanceof CommandError && [401, 403, 404].includes(error.status),
  );
  const earlierPosts = useEarlierPage(page, listKey, !accessDenied);
  const earlierActivity = useEarlierPage(
    activity,
    activityKey,
    showActivity && !accessDenied,
  );
  const waitForLocalRoot =
    localScreen &&
    hasLocalRuntime() &&
    !localRoot.data &&
    !(
      localRoot.error instanceof LocalCommandError &&
      ["not_found", "forbidden", "wrong_account"].includes(localRoot.error.code)
    );
  const localDraft =
    p.location.kind === "thread" &&
    (pending.isPending ||
      pending.data?.some(
        (row) =>
          row.id === id &&
          row.visibility === "private" &&
          row.state !== "synced",
      ));
  // A list request can fail because its pagination cursor became unreadable.
  const missingLocation =
    locationUnavailable(channel.error) ||
    (locationUnavailable(root.error) &&
      (root.error.status === 403 ||
        !!serverPost ||
        !(firstSyncPending || waitForLocalRoot || localDraft)));
  const newerPageError =
    page.data && page.isFetchPreviousPageError && networkUnavailable(page.error)
      ? page.error
      : null;
  const newerActivityError =
    showActivity &&
    activity.data &&
    activity.isFetchPreviousPageError &&
    networkUnavailable(activity.error)
      ? activity.error
      : null;
  const newerError = newerPageError ?? newerActivityError;
  const earlierPageError =
    page.data && page.isFetchNextPageError && networkUnavailable(page.error)
      ? page.error
      : null;
  const earlierActivityError =
    showActivity &&
    activity.data &&
    activity.isFetchNextPageError &&
    networkUnavailable(activity.error)
      ? activity.error
      : null;
  const earlierError = earlierPageError ?? earlierActivityError;
  const readError =
    (!localRootVisible && root.error) ||
    (!(projection && networkUnavailable(channel.error)) && channel.error) ||
    (!newerPageError &&
      !earlierPageError &&
      !(projection && networkUnavailable(page.error)) &&
      page.error);
  // A failed background read must not unmount the editor during typing.
  // Keep only a pane authorized on this visit. A previous visit's query
  // cache, an access error, or a different account never qualifies.
  const [verifiedPane, setVerifiedPane] = useState<string>();
  const scope =
    isIPad() &&
    room?.id === channelId &&
    room?.joined &&
    (!detail || (post?.id === id && !post.deletedAt)) &&
    !accessDenied &&
    !missingLocation &&
    !readOnlyArchive &&
    !locationUnavailable(project.error)
      ? JSON.stringify([...key(p), p.location.kind, id, channelId])
      : undefined;
  const currentRead =
    channel.isSuccess &&
    channel.isFetchedAfterMount &&
    (!detail || (root.isSuccess && root.isFetchedAfterMount));
  const lostConnection =
    serverUnreachable(readError) &&
    [root.error, channel.error, page.error].every(
      (problem) => !problem || serverUnreachable(problem),
    );
  useLayoutEffect(() => {
    if (!isIPad()) return;
    if (!scope || (readError && !lostConnection)) setVerifiedPane(undefined);
    else if (currentRead && !readError) setVerifiedPane(scope);
  }, [scope, readError, lostConnection, currentRead]);
  const refreshError =
    scope && scope === verifiedPane && lostConnection ? readError : null;
  const error = refreshError ? null : readError;
  const serverChecked =
    checkedVisit?.id === id && checkedVisit.report === reportTabIcon;
  const canReportAuthor = localScreen
    ? checkLocalOwner &&
      checkedLocalVisit?.id === id &&
      checkedLocalVisit.report === reportTabIcon &&
      localRoot.isSuccess &&
      !!localData &&
      !!room &&
      !error &&
      post?.isPrivate &&
      post.agentPostKind === "thread" &&
      post.authorId === p.session.member.id &&
      (serverPost
        ? serverChecked && serverAvailable
        : localRootVisible &&
          localData.rootSynced === false &&
          (serverChecked || rootOffline))
    : serverChecked && root.isSuccess && !serverPost?.isPrivate;
  const visibleTabPost =
    reportTabIcon &&
    canReportAuthor &&
    post?.id === id &&
    post.type === "thread" &&
    !post.deletedAt &&
    !accessDenied &&
    !missingLocation
      ? post
      : undefined;
  const issueTab =
    !localScreen &&
    !!reportTabIcon &&
    serverChecked &&
    root.isSuccess &&
    post?.id === id &&
    post.type === "thread" &&
    !post.deletedAt &&
    !accessDenied &&
    !missingLocation &&
    !!post.isIssue;
  const visibleSpeaker = visibleTabPost?.transcription?.turn?.speaker;
  const visibleAuthorId = issueTab
    ? undefined
    : visibleSpeaker
      ? visibleSpeaker.memberId
      : visibleTabPost?.authorId;
  const tabMember = visibleAuthorId
    ? (people.data?.members.find((person) => person.id === visibleAuthorId) ??
      (p.session.member.id === visibleAuthorId ? p.session.member : undefined))
    : undefined;
  const tabAuthor =
    tabMember && visibleTabPost
      ? postAuthor(visibleTabPost, [tabMember])
      : undefined;
  const tabAuthorName = tabAuthor?.name;
  const tabAvatarName = tabAuthor?.avatarName;
  const tabAvatar = tabAuthor?.avatarSrc;
  useEffect(() => {
    if (issueTab) {
      reportTabIcon?.({ threadId: id, icon: "list-todo" });
      return;
    }
    reportTabIcon?.(
      visibleAuthorId && tabAuthorName
        ? {
            threadId: id,
            memberId: visibleAuthorId,
            name: tabAuthorName,
            avatarName: tabAvatarName,
            avatarSrc: tabAvatar,
          }
        : null,
    );
  }, [
    reportTabIcon,
    id,
    issueTab,
    visibleAuthorId,
    tabAuthorName,
    tabAvatarName,
    tabAvatar,
  ]);
  const threadTitle = localScreen ? "Private thread" : "Thread";
  const roomTitle = detail
    ? post?.deletedAt
      ? "Deleted thread"
      : accessDenied
        ? threadTitle
        : post
          ? threadFirstLine(post) || threadTitle
          : null
    : room && (room.type === "project" || room.type === "workspace")
      ? room.projectId
        ? project.data
          ? `${project.data.name} | ${room.name}`
          : null
        : `# ${room.name}`
      : // A DM opened by address has no title until the screen names it. A
        // file channel inside the file comments screen is named by that
        // screen.
        room &&
          (room.type !== "file" || !p.renderFileChannel) &&
          (!isDataChannel(room.type) || !p.renderDataChannel)
        ? room.name
        : null;
  const { reportNotFound, setTitle } = p;
  useLayoutEffect(() => {
    if (missingLocation) {
      if (reportNotFound) reportNotFound();
      else setTitle("Not found");
    } else if (roomTitle) setTitle(roomTitle);
  }, [missingLocation, reportNotFound, roomTitle, setTitle]);
  const serverRows =
    (waitingForChannel ? undefined : page.data)?.pages
      .slice()
      .reverse()
      .flatMap((row) => row.threads) ?? [];
  const { receipts, setPicking, heldId } = useReceipts(
    p,
    !detail && room?.canPost ? room.id : undefined,
    serverRows,
  );
  const serverRowsById = new Map(serverRows.map((row) => [row.id, row]));
  const replyIssueId =
    detail &&
    section === "replies" &&
    serverAvailable &&
    page.isSuccess &&
    serverPost?.id === id &&
    serverPost.isIssue &&
    !serverPost.deletedAt
      ? id
      : undefined;
  // PR threads sent to the channel show the same summary in its feed (PT-08).
  const feedIssueIds = detail
    ? []
    : [
        ...new Set(
          serverRows.flatMap((row) =>
            row.type === "pr" &&
            row.sendToChannel &&
            row.parentThreadId &&
            !row.deletedAt
              ? [row.parentThreadId]
              : [],
          ),
        ),
      ];
  // The root Issue card already loads and refreshes its Issue's list.
  const prReplySummary = usePRReplySummaries(
    p,
    replyIssueId ? [replyIssueId] : feedIssueIds,
    !detail,
  );
  const repliesOffline =
    localRootVisible ||
    networkUnavailable(channel.error) ||
    networkUnavailable(page.error) ||
    (!page.error && page.fetchStatus === "paused");
  const localReplies =
    !page.data && repliesOffline
      ? projection?.replies
      : projection?.pendingReplies;
  const replyPairs =
    post?.isPrivate && !post.deletedAt && agentRoot?.isPrivate
      ? projection?.replyPairs
      : undefined;
  const rows =
    localReplies?.length || replyPairs?.length
      ? mergeAgentReplies(serverRows, localReplies ?? [], replyPairs)
      : serverRows;
  // A cloud Agent's answer to a mention may carry an approval card (P-134).
  // Only replies that have one, or failed to load it, get an attachment so the
  // others keep their layout.
  const agentReplies = [...(root.data?.ancestors ?? []), ...rows].filter(
    (row) => row.authorCloudAgent && row.parentThreadId && !row.deletedAt,
  );
  const agentRequests = useQueries({
    queries: agentReplies.map((row) =>
      cloudAgentRequestQuery({
        session: p.session,
        command: p.command,
        threadId: row.id,
      }),
    ),
  });
  const carriesRequest = new Set(
    agentReplies
      .filter(
        (_, i) => agentRequests[i]?.data?.request || agentRequests[i]?.error,
      )
      .map((row) => row.id),
  );
  const shares = useQuery({
    queryKey: [...key(p), "shares", id],
    queryFn: () => p.command(c.listShares, { threadId: id }),
    enabled:
      detail && section === "shares" && (!localScreen || serverAvailable),
  });
  const files = useQuery({
    queryKey: [...key(p), "thread-files", id],
    queryFn: () => p.command(c.listFiles, { threadId: id }),
    enabled: detail && !!post && (!localScreen || serverAvailable),
  });
  const issues = useThreadIssuePages(
    p,
    id,
    detail &&
      !!room?.projectId &&
      !accessDenied &&
      !missingLocation &&
      (!localScreen || serverAvailable),
  );
  const join = useMutation({
    mutationFn: (apply: () => Promise<unknown>) => apply(),
    onSuccess: () =>
      Promise.all([
        client.invalidateQueries({ queryKey: key(p) }),
        client.invalidateQueries({ queryKey: projectKey(p) }),
        client.invalidateQueries({
          queryKey: ["rdb", p.session.workspace.id, p.session.member.id],
        }),
      ]),
  });
  // Set as main channel (C-26) and Unarchive (C-10) run without a Dialog.
  const setMain = useMutation({
    mutationFn: (channelId: string) =>
      p.command(c.setMainChannel, { channelId }),
    onSuccess: () => client.invalidateQueries({ queryKey: key(p) }),
  });
  const unarchive = useMutation({
    mutationFn: (channelId: string) =>
      p.command(c.unarchiveChannel, { channelId }),
    onSuccess: () => client.invalidateQueries({ queryKey: key(p) }),
  });
  const recent = rows.findLast((row) => isChannelReadPost(row, channelId));
  const latestId = recent?.id;
  const readCursorKey = readCursor
    ? `${readCursor.at}|${readCursor.createdAt ?? ""}|${readCursor.id ?? ""}|${readCursor.exclusive ? "1" : "0"}`
    : "";
  const active = useRef<HTMLDivElement>(null);
  useThreadListNavigation(active);
  useRequestedReplyFocus(detail ? post?.id : undefined, active);
  const agentRows = [...serverRows, ...(serverPost ? [serverPost] : [])].filter(
    (row) => row.agentPostKind === "answer" && !row.deletedAt,
  );
  const logQueries = useAgentJournals(
    p,
    agentRows.map((row) => row.id),
  );
  const localJournals = useLocalAgentJournals(p, localRead);
  const runViews = new Map<string, AgentRunView>();
  for (const query of logQueries) {
    if (!query.isSuccess || !query.data.run) continue;
    const run = query.data.run;
    const row = agentRows.find(({ id }) => id === run.answerId);
    runViews.set(run.answerId, {
      run,
      own: row?.authorId === p.session.member.id,
      contextOnOtherDevice:
        !hasLocalRuntime() ||
        (local.error instanceof LocalCommandError &&
          local.error.code === "not_found") ||
        (local.isSuccess &&
          !!localRead &&
          !localRead.runs.some((item) => item.id === run.runId)),
      items: query.data.items,
    });
  }
  if (localRead)
    for (const view of localAgentRuns(
      localRead,
      localJournals,
      local.refetch,
      p.session,
      setActionError,
    )) {
      const remote = runViews.get(view.run.answerId);
      if (
        remote &&
        view.local &&
        (!remote.own ||
          remote.run.runId !== view.run.runId ||
          !remote.run.logsVisible)
      )
        view.local.contextOwner = undefined;
      if (
        remote ||
        (post && (view.run.parentThreadId ?? view.run.threadId) === post.id)
      )
        runViews.set(view.run.answerId, view);
    }
  const runPane = useAgentRunPane(active, [...runViews.values()]);
  const fallbackApprovals =
    localScreen &&
    localRead?.approvals.length &&
    ![...runViews.values()].some(
      ({ items, local }) =>
        local &&
        items.some(
          ({ entry, resolution }) =>
            entry.kind === "request" &&
            !isInput(entry.request.kind) &&
            resolution?.status === "pending",
        ),
    )
      ? localRead.approvals
      : undefined;
  const localRunActive = localScreen
    ? localRead?.runs.findLast(
        ({ state }) => state !== "queued" && agentActive(state),
      )
    : undefined;
  const sessionRequests = useSessionRequestCards(
    p,
    detail &&
      post?.agentPostKind === "thread" &&
      post.authorId === p.session.member.id &&
      !post.deletedAt
      ? post.id
      : undefined,
    !localScreen || serverAvailable,
  );
  const pendingAgentAnswers = [...runViews.values()].filter(
    ({ run }) =>
      (run.parentThreadId ?? run.threadId) === post?.id &&
      !rows.some((row) => row.id === run.answerId) &&
      run.answerId !== post?.id,
  );
  const groupPrivate = detail && !!post && !post.isPrivate;
  const loadedPrivate = rows.filter((row) => row.isPrivate);
  const pendingPosts =
    pending.data?.filter(
      (row) =>
        !p.rowAnchorFilter &&
        row.state !== "synced" &&
        row.channelId === room?.id &&
        row.parentThreadId === (detail ? id : undefined) &&
        !rows.some((r) => r.id === row.id),
    ) ?? [];
  const localPrivateIds = new Set([
    ...loadedPrivate
      .filter((row) => !serverRowsById.has(row.id))
      .map((row) => row.id),
    ...pendingAgentAnswers.map((view) => view.run.answerId),
    ...pendingPosts
      .filter((row) => row.visibility === "private")
      .map((row) => row.id),
  ]);
  const privateCount = groupPrivate
    ? Math.max(
        root.data?.visiblePrivateDirectReplies ?? 0,
        loadedPrivate.filter((row) => serverRowsById.has(row.id)).length,
      ) + localPrivateIds.size
    : 0;
  // An older private reply can be outside the initial loaded page.
  const { fetchNextPage, hasNextPage, isFetching, isFetchNextPageError } = page;
  const findingPrivate =
    privateCount > 0 && privateRepliesOpen && !loadedPrivate.length;
  const privateBusy = findingPrivate && earlierPosts.loading;
  const privateError = findingPrivate && !privateBusy && earlierPageError;
  useEffect(() => {
    if (findingPrivate && hasNextPage && !isFetching && !isFetchNextPageError)
      void fetchNextPage({ cancelRefetch: false });
  }, [
    findingPrivate,
    hasNextPage,
    isFetching,
    isFetchNextPageError,
    fetchNextPage,
  ]);
  const sendingPrivate =
    groupPrivate && pendingPosts.some((row) => row.visibility === "private");
  useEffect(() => {
    if (sendingPrivate) setPrivateRepliesOpen(true);
  }, [sendingPrivate]);
  const privateCollapsed = groupPrivate && !privateRepliesOpen;
  const { navigate, focused } = p;
  const searchChannelId = !detail && focused ? room?.id : undefined;
  useEffect(() => {
    if (!searchChannelId) return;
    const id = searchChannelId;
    function shortcut(event: KeyboardEvent) {
      if (
        event.defaultPrevented ||
        event.isComposing ||
        event.altKey ||
        event.shiftKey ||
        !(event.metaKey || event.ctrlKey) ||
        event.key.toLowerCase() !== "f"
      )
        return;
      const target =
        event.target instanceof Element ? event.target : document.activeElement;
      if (
        target?.closest(
          "input,textarea,select,[contenteditable=true],[role=textbox],[role=combobox],[role=menu]",
        )
      )
        return;
      const dialog =
        target?.closest("[role=dialog],[role=alertdialog]") ??
        document.querySelector("[aria-modal=true]");
      const frame = active.current?.closest("[data-frame]");
      if (dialog && (!frame || !dialog.contains(frame))) return;
      event.preventDefault();
      if (!event.repeat)
        navigate(searchLocation({ channel: id }), { element: "button" });
    }
    window.addEventListener("keydown", shortcut);
    return () => window.removeEventListener("keydown", shortcut);
  }, [searchChannelId, navigate]);
  const toast = useFrameToastManager();
  const displayedReactions = useDisplayedThreadReactions(p);
  const displayedPreferences = useDisplayedThreadPreferences(p);
  const { change: changeReaction } = useThreadReaction(p);
  function toggleReaction(change: ThreadReactionChange) {
    changeReaction(change, {
      onError: (error) =>
        notifyFailure(toast, "Couldn't update the reaction.", error, () =>
          toggleReaction(change),
        ),
    });
  }
  const stopCurrentRun =
    runPane.composer?.onStop ??
    (localRunActive
      ? () =>
          void localCommand("local.agent.stop", {
            threadId: id,
            runId: localRunActive.id,
            expectedMemberId: p.session.member.id,
          })
            .then(() => localRoot.refetch())
            .catch((error: unknown) =>
              setActionError(
                error instanceof Error
                  ? error.message
                  : "Couldn't stop this run.",
              ),
            )
      : undefined);
  // 04 화면(AI 스레드 단축키): ⌘. stops the latest active local run in this tab.
  useEffect(() => {
    if (!focused || !stopCurrentRun) return;
    function stopShortcut(event: KeyboardEvent) {
      if (
        event.defaultPrevented ||
        event.isComposing ||
        event.altKey ||
        event.shiftKey ||
        !(event.metaKey || event.ctrlKey) ||
        event.key !== "."
      )
        return;
      event.preventDefault();
      if (!event.repeat) stopCurrentRun?.();
    }
    window.addEventListener("keydown", stopShortcut);
    return () => window.removeEventListener("keydown", stopShortcut);
  }, [focused, stopCurrentRun]);
  const bottom = useRef<HTMLDivElement>(null);
  const firstUnread = useRef<HTMLDivElement>(null);
  const retryAttempts = useRef(
    new Map<string, { id: string; pending: boolean }>(),
  );
  async function retryAgentRun(view: AgentRunView) {
    const retry = view.local?.retry;
    if (!retry) return;
    const runId = view.run.runId;
    const existing = retryAttempts.current.get(runId);
    if (existing?.pending) return;
    const requestId = existing?.id ?? createUuid();
    retryAttempts.current.set(runId, { id: requestId, pending: true });
    setActionError("");
    try {
      await retry(requestId);
      retryAttempts.current.delete(runId);
    } catch (error) {
      retryAttempts.current.set(runId, { id: requestId, pending: false });
      setActionError(
        error instanceof Error ? error.message : "Couldn't retry this run.",
      );
    }
  }
  // 05 UR-05, UR-06: all channels except self chat track unread replies and
  // thread-detail New dividers; detailNoticeKeys runs on every thread detail.
  const tracksUnreadReplies = !!room && room.type !== "self";
  const unreadSummary = useQuery({
    queryKey: [...key(p), "unread-summary"],
    queryFn: ({ signal }) => p.command(c.summary, {}, signal),
    enabled: tracksUnreadReplies && !accessDenied && !missingLocation,
  });
  const unreadReplyThreadIds = new Set(unreadSummary.data?.unreadThreadIds);
  const [firstUnreadReplyId, setFirstUnreadReplyId] = useState<string | null>();
  useEffect(() => {
    if (
      room &&
      firstUnreadReplyId === undefined &&
      root.isSuccess &&
      root.isFetchedAfterMount
    )
      setFirstUnreadReplyId(root.data.firstUnreadReplyId ?? null);
  }, [
    room,
    firstUnreadReplyId,
    root.isSuccess,
    root.isFetchedAfterMount,
    root.data,
  ]);
  // Native deep links point at the topic's direct reply, which may be
  // outside the latest page. The frame handles highlighting once it mounts.
  const targetReply =
    detail && topicPost(post) && !accessDenied && !missingLocation
      ? p.location.replyId
      : undefined;
  const reveal = targetReply ? p.revealMark : undefined;
  useEffect(() => {
    if (targetReply) setSection("replies");
  }, [targetReply, reveal]);
  const [positioned, setPositioned] = useState(false);
  const openingReply =
    targetReply ?? (!p.restoredScroll ? firstUnreadReplyId : undefined);
  const findingOpeningReply =
    detail &&
    !!openingReply &&
    !serverRowsById.has(openingReply) &&
    page.hasNextPage;
  useEffect(() => {
    if (
      findingOpeningReply &&
      section === "replies" &&
      !page.isFetching &&
      !page.error
    )
      void page.fetchNextPage({ cancelRefetch: false });
  }, [
    findingOpeningReply,
    section,
    page.isFetching,
    page.error,
    page.fetchNextPage,
  ]);
  const readRequest = useRef("");
  const observedReadCursor = useRef<ChannelReadCursor | null>(null);
  const autoReadPaused = useRef(false);
  // 01 R-08, 05 UR-04: if the read cursor moves backwards (Mark as unread) while
  // this frame is open, stop advancing automatically until the channel is reopened.
  if (readCursor) {
    if (
      observedReadCursor.current &&
      isReadCursorEarlier(readCursor, observedReadCursor.current)
    )
      autoReadPaused.current = true;
    observedReadCursor.current = readCursor;
  }
  const canMarkChannelRead =
    !!room && (room.joined || room.type === "file" || isDataChannel(room.type));
  useEffect(() => {
    if (
      detail ||
      autoReadPaused.current ||
      !recent ||
      !latestId ||
      !canMarkChannelRead ||
      !channelId ||
      !readCursor ||
      !isPostAfterReadCursor(recent, readCursor)
    )
      return;
    const read = () => {
      if (
        document.visibilityState !== "visible" ||
        !document.hasFocus() ||
        !active.current?.getClientRects().length ||
        readRequest.current === latestId
      )
        return;
      readRequest.current = latestId;
      void p
        .command(
          c.markRead,
          { channelId, threadId: latestId },
          visibleReadSignal(),
        )
        .then(() => client.invalidateQueries({ queryKey: key(p) }))
        .catch(() => {
          readRequest.current = "";
        });
    };
    read();
    window.addEventListener("focus", read);
    document.addEventListener("visibilitychange", read);
    return () => {
      window.removeEventListener("focus", read);
      document.removeEventListener("visibilitychange", read);
    };
  }, [
    detail,
    recent,
    latestId,
    readCursorKey,
    readCursor,
    canMarkChannelRead,
    channelId,
    client,
    p,
  ]);
  const lastReadReply = useRef<{ id: string | null; keys: string[] }>(
    undefined,
  );
  const detailNoticeKeys = root.data?.detailNoticeKeys;
  const readingThreadId =
    room &&
    detail &&
    section === "replies" &&
    page.isSuccess &&
    firstUnreadReplyId !== undefined &&
    !findingOpeningReply &&
    !accessDenied &&
    !missingLocation &&
    !serverPost?.deletedAt
      ? serverPost?.id
      : undefined;
  useEffect(() => {
    if (!readingThreadId || !active.current) return;
    return observeVisibleReplies(active.current, (lastVisibleReplyId) => {
      const keys = detailNoticeKeys ?? [];
      const prior = lastReadReply.current;
      if (
        prior?.id === lastVisibleReplyId &&
        keys.every((key) => prior.keys.includes(key))
      )
        return;
      const observation = { id: lastVisibleReplyId, keys };
      lastReadReply.current = observation;
      void p
        .command(
          c.readThread,
          {
            threadId: readingThreadId,
            lastVisibleReplyId,
            detailNoticeKeys: keys,
          },
          visibleReadSignal(),
        )
        .then(
          () => client.invalidateQueries({ queryKey: key(p) }),
          () => {
            if (lastReadReply.current === observation)
              lastReadReply.current = undefined;
          },
        );
    });
  }, [
    readingThreadId,
    detailNoticeKeys,
    p.command,
    client,
    p.session,
    page.dataUpdatedAt,
  ]);
  const opened = useRef(false);
  const selectedLocation =
    !detail && !accessDenied && !missingLocation
      ? p.oppositeSplitLocation
      : undefined;
  // The linked issue and its channel message open the same thread.
  const readingRow = detail
    ? !p.restoredScroll && !p.location.replyId && section === "replies"
      ? (firstUnreadReplyId ?? undefined)
      : undefined
    : selectedLocation?.kind === "thread" || selectedLocation?.kind === "issue"
      ? selectedLocation.id
      : undefined;
  useTabletReadingAnchor(
    active,
    positioned ? readingRow : undefined,
    positioned && !detail && !p.restoredScroll ? firstUnread : undefined,
  );
  const [newThreadsBelow, setNewThreadsBelow] = useState(false);
  // Counts the times a hidden feed got its layout, so the opening runs again.
  const [shownAfterHidden, setShownAfterHidden] = useState(0);
  useEffect(() => {
    if (opened.current || !page.data || !room || !active.current) return;
    // 01 R-04: the channel feed opens once its position and the merged
    // sub-channel activity are known, so the New line doesn't move after.
    if (
      !detail &&
      (unreadAtOpen.current === undefined ||
        (showActivity && serverAvailable && activity.isPending))
    )
      return;
    if (
      detail &&
      (section !== "replies" ||
        (!(localRootVisible && !serverAvailable) &&
          (firstUnreadReplyId === undefined || findingOpeningReply)))
    )
      return;
    // A frame still checking access or a parked tab hides the feed, and a
    // hidden feed can't scroll. The opening waits until it is shown.
    const feed = active.current;
    if (feed.checkVisibility?.() === false) {
      const observer = new ResizeObserver(() => {
        if (feed.checkVisibility()) setShownAfterHidden((count) => count + 1);
      });
      observer.observe(feed);
      return () => observer.disconnect();
    }
    opened.current = true;
    setPositioned(true);
    if (p.restoredScroll || targetReply) return;
    // Keep the author in view when the unread answer already fits. A long
    // thread still opens at the unread marker, below the pinned section tabs.
    if (isIPad() && detail && firstUnread.current) {
      const port = feedScroller(firstUnread.current);
      const reply = firstUnread.current.nextElementSibling;
      if (
        port &&
        reply &&
        reply.getBoundingClientRect().bottom <=
          port.getBoundingClientRect().bottom
      )
        return;
    }
    (firstUnread.current ?? bottom.current)?.scrollIntoView({
      block: firstUnread.current ? "start" : "end",
    });
    // An unread marker sets the reading position. On iPad only a reply
    // request should bring up the keyboard and move past unread answers.
    if (
      !isIPad() &&
      detail &&
      firstUnread.current &&
      p.focused &&
      document.hasFocus() &&
      !active.current?.contains(document.activeElement) &&
      !document.querySelector('[aria-modal="true"]')
    )
      active.current
        ?.querySelector<HTMLElement>(
          '[data-slot="composer"] [contenteditable="true"]',
        )
        ?.focus({ preventScroll: true });
  }, [
    page.data,
    room,
    detail,
    section,
    serverAvailable,
    localRootVisible,
    firstUnreadReplyId,
    findingOpeningReply,
    p.focused,
    p.restoredScroll,
    showActivity,
    activity.isPending,
    shownAfterHidden,
    targetReply,
  ]);
  // A date jump scrolls once its window has loaded: the first item at or after
  // the chosen time goes to the top, or the bottom when nothing is after it
  // (01 C-14).
  const [jumpTarget, setJumpTarget] = useState<number | null>(null);
  const jumpAnchor = useRef<HTMLDivElement>(null);
  const jumpLoaded =
    page.isSuccess &&
    !page.isFetching &&
    (!showActivity || !activity.isFetching);
  useEffect(() => {
    if (jumpTarget === null || !jumpLoaded) return;
    (jumpAnchor.current ?? bottom.current)?.scrollIntoView({
      block: jumpAnchor.current ? "start" : "end",
    });
    setJumpTarget(null);
  }, [jumpTarget, jumpLoaded]);
  const jump = (at: Date | null) => {
    setJumpTarget(at ? at.getTime() : Number.POSITIVE_INFINITY);
    setJumpAt(at ? at.toISOString() : null);
  };
  // Sending from an older window returns to the most recent items, where the
  // new post appears.
  const sentFromWindow =
    !detail &&
    !!windowAt &&
    page.hasPreviousPage &&
    !!pending.data?.some(
      (row) =>
        row.state !== "synced" &&
        row.channelId === id &&
        row.parentThreadId === undefined,
    );
  useEffect(() => {
    if (!sentFromWindow) return;
    setJumpTarget(Number.POSITIVE_INFINITY);
    setJumpAt(null);
  }, [sentFromWindow]);
  const loading = (
    <div
      className="flex size-full min-h-0 flex-col"
      role="status"
      aria-label="Loading conversation"
      aria-busy
    >
      <FrameHeader>
        <div className="shrink-0 border-b p-2">
          <Skeleton
            className={p.placement === "floating" ? "h-6 w-40" : "h-9 w-40"}
          />
        </div>
      </FrameHeader>
      <div className="min-h-0 flex-1 overflow-hidden">
        <ThreadRowSkeletons size={threadSize} count={3} />
      </div>
      <div className={cn("shrink-0 border-t py-4", threadPaddingX[threadSize])}>
        <Skeleton className="h-8 w-full" />
      </div>
    </div>
  );
  if (unsupportedThreads) return loading;
  if (error)
    return p.renderDataChannel ? (
      <DataChannelBody
        size={threadSize}
        targetName=""
        content={{ state: missingLocation ? "no-access" : "error" }}
        onRetry={() => void client.invalidateQueries({ queryKey: key(p) })}
      />
    ) : (
      <LoadErrorEmpty
        message={
          detail ? "Couldn't load this thread." : "Couldn't load threads."
        }
        error={error}
        onRetry={() => void client.invalidateQueries({ queryKey: key(p) })}
      />
    );
  if (!room || (detail && !post))
    return p.renderDataChannel ? (
      <DataChannelBody
        size={threadSize}
        targetName=""
        content={{ state: "loading" }}
      />
    ) : (
      loading
    );
  const serverRow = (row: ConversationThread) =>
    !localScreen ||
    (serverAvailable &&
      (serverPost?.id === row.id || serverRowsById.has(row.id)));
  const ancestors = root.data?.ancestors ?? [];
  const storedPost = (row: ConversationThread) =>
    serverAvailable && !accessDenied && !missingLocation
      ? serverPost?.id === row.id
        ? serverPost
        : (serverRowsById.get(row.id) ??
          ancestors.find(({ id }) => id === row.id))
      : undefined;
  function open(row: ConversationThread) {
    p.navigate(threadLocation(row), { element: "thread" });
  }
  function openIssues(row: ConversationThread) {
    p.navigate(
      { ...threadLocation(row), kind: "thread", issuesRequestId: createUuid() },
      { element: "thread" },
    );
  }
  function memberAuthor(id: string) {
    return postAuthor({ authorId: id }, people.data?.members, p.session.member);
  }
  function author(row: ConversationThread) {
    const person = postAuthor(row, people.data?.members, p.session.member);
    return {
      unknownSpeaker: !row.deletedAt && person.unknownSpeaker,
      name: row.deletedAt
        ? "Deleted"
        : row.agentPostKind === "answer" && row.authorAgent
          ? row.authorAgent
          : person.name,
      avatarName:
        row.deletedAt || row.agentPostKind === "answer"
          ? undefined
          : person.avatarName,
      avatarSrc: row.deletedAt ? undefined : person.avatarSrc,
      isAgent: !row.deletedAt && row.agentPostKind === "answer",
      isGitHub: !row.deletedAt && person.isGitHub,
      cloudAgent: row.deletedAt ? undefined : person.cloudAgent,
      viaPlugin: row.deletedAt ? undefined : (row.viaPlugin ?? undefined),
    };
  }
  function toggleCheckbox(row: ConversationThread, toggle: TaskCheckboxToggle) {
    if (togglingCheckboxIds.current.has(row.id)) return;
    togglingCheckboxIds.current.add(row.id);
    setTogglingCheckboxes(new Set(togglingCheckboxIds.current));
    setActionError("");
    void togglePostTaskCheckbox({
      post: row,
      toggle,
      editThread: (input) =>
        p.command(c.editThread, {
          ...input,
          ...(isIPad() && {
            expectedPost: { isPrivate: row.isPrivate, body: row.body },
          }),
        }),
    })
      .then((changed) => {
        if (changed) return client.invalidateQueries({ queryKey: key(p) });
      })
      .catch((err: unknown) => {
        setActionError(
          err instanceof Error ? err.message : "Couldn't update this thread.",
        );
        return client.invalidateQueries({ queryKey: key(p) });
      })
      .finally(() => {
        togglingCheckboxIds.current.delete(row.id);
        setTogglingCheckboxes(new Set(togglingCheckboxIds.current));
      });
  }
  const toggleHandler = (row: ConversationThread, writable: boolean) =>
    serverRow(row) &&
    canTogglePostCheckboxes(row, p.session.member.id, writable)
      ? (toggle: TaskCheckboxToggle) => toggleCheckbox(row, toggle)
      : undefined;
  const renderRowLabel = (row: ConversationThread, preview: boolean) => {
    if (!preview && p.renderRowAnchor) return p.renderRowAnchor(row);
    const target = channel.data?.tableTarget;
    if (!row.row_anchor || !target) return null;
    const anchor = row.row_anchor;
    const databaseSlug =
      target.rdb === p.session.workspace.id ? "workspace" : undefined;
    const rowDeleted = row.row_deleted === true || !target.exists;
    return (
      <RowThreadLabel
        passive={preview}
        table={target.table}
        primaryKey={formatRowAnchorKey(anchor)}
        rowDeleted={rowDeleted}
        onOpenRow={
          !rowDeleted && databaseSlug
            ? () => {
                const scope = tableRowCommentScope(
                  p.session,
                  databaseSlug,
                  target.schema,
                  target.table,
                );
                if (!jumpToTableRow(scope, anchor)) {
                  rememberTableRowHighlight(scope, anchor);
                  p.navigate(
                    tableLocation(databaseSlug, target.schema, target.table),
                  );
                }
              }
            : undefined
        }
      />
    );
  };
  // 01 I-16: the author's edit takes the body's place in the row. A shared
  // thread keeps its original card under the editor (T-41).
  const editor = (row: ConversationThread, writable: boolean) =>
    editing === row.id && writable && !row.deletedAt && !row.transcription ? (
      <>
        <InlineThreadEdit
          {...p}
          thread={row}
          projectId={room.projectId}
          onDone={() => setEditing(null)}
        />
        <PostedThreadShare {...p} thread={row} members={people.data?.members} />
      </>
    ) : undefined;
  const content = (
    row: ConversationThread,
    {
      writable = false,
      preview = false,
    }: { writable?: boolean; preview?: boolean },
  ) =>
    isRecordingPlaceholder(row) ? null : (
      <PostedConversationBody
        {...p}
        thread={row}
        stored={storedPost(row)}
        projectId={room.projectId}
        members={people.data?.members}
        preview={preview}
        onToggleTaskCheckbox={
          preview ? undefined : toggleHandler(row, writable)
        }
        taskCheckboxesDisabled={togglingCheckboxes.has(row.id)}
        prefix={
          <>
            {detail &&
            room.type === "file" &&
            room.projectId &&
            row.channelId === room.id &&
            !row.parentThreadId &&
            !row.deletedAt &&
            storedPost(row) ? (
              <FileThreadQuote
                session={p.session}
                projectId={room.projectId}
                path={room.name}
                channelId={room.id}
                threadId={row.id}
              />
            ) : (
              p.renderThreadQuote?.(row.id)
            )}
            {renderRowLabel(row, preview)}
          </>
        }
      />
    );
  const actions = (row: ConversationThread, canReact: boolean) =>
    serverRow(row) &&
    !row.deletedAt &&
    row.type !== "activity" && (
      <PostedThreadActions
        thread={row}
        members={people.data?.members}
        viewer={p.session.member}
        reactions={displayedReactions(row)}
        unreadReplies={tracksUnreadReplies && unreadReplyThreadIds.has(row.id)}
        showLinks={!!room.projectId}
        onAction={(action) => {
          if (action === "reply") {
            if (canReact) requestReplyFocus(row.id);
            open(row);
          } else if (action === "react" && !canReact) {
            open(row);
          } else if (action === "react" || action === "share")
            setSelected({ thread: row, operation: action });
          else if (
            action === "issues" ||
            action === "draft-pull-requests" ||
            action === "open-pull-requests" ||
            action === "merged-pull-requests"
          )
            openIssues(row);
        }}
      />
    );
  function renderAgentAnswer(
    view: AgentRunView | undefined,
    row?: ConversationThread,
  ) {
    if (!view) return null;
    const { run } = view;
    const source = view.local ? run.body : (row?.body ?? run.body);
    const stored = row?.body === source ? storedPost(row) : undefined;
    const answer =
      row && stored?.body === source ? (
        <PostedConversationBody
          {...p}
          thread={row}
          stored={stored}
          projectId={room?.projectId}
          members={people.data?.members}
        />
      ) : (
        <ConversationMarkdown
          {...p}
          projectId={room?.projectId}
          source={source}
          requireSelectedFiles={!view.local}
          preferLocalOriginal={view.own}
        />
      );
    return (
      <AgentRunReply
        key={run.runId}
        p={p}
        view={view}
        contextReader={runPane.contextReader}
        contextVisible={
          serverAvailable &&
          !accessDenied &&
          !missingLocation &&
          local.isSuccess &&
          (!row || (!row.deletedAt && row.authorId === p.session.member.id))
        }
        source={source}
        bodyLink={
          source &&
          row &&
          row.id !== post?.id &&
          serverRow(row) && (
            <ThreadBodyLink
              element="thread"
              location={threadLocation(row)}
              className={threadRowGutter}
            >
              <span className="sr-only">Open thread details</span>
            </ThreadBodyLink>
          )
        }
        size={threadSize}
        projectId={room?.projectId}
        agentName={
          row?.authorAgent?.trim() ||
          localRead?.runs
            .find((item) => item.id === run.runId)
            ?.agentName?.trim() ||
          undefined
        }
        ownerName={
          row?.authorId
            ? memberAuthor(row.authorId).name
            : post?.authorId
              ? memberAuthor(post.authorId).name
              : undefined
        }
        open={runPane.open[run.runId]}
        onOpenChange={(open) => runPane.onOpenChange(run.runId, open)}
        actions={
          row && row.id !== post?.id ? (
            isIPad() && serverRow(row) ? (
              <div className="flex items-center gap-2">
                {actions(row, !!room?.canPost)}
                <ThreadMore author={author(row).name} />
              </div>
            ) : (
              actions(row, !!room?.canPost)
            )
          ) : undefined
        }
        attachments={
          view.own && view.local && !row?.deletedAt ? (
            <DevAnswerWidgets
              session={p.session}
              threadId={run.threadId}
              answerId={run.answerId}
            />
          ) : undefined
        }
        inline={row?.id === post?.id}
        notSynced={notSynced.has(run.answerId)}
        showPrivateBadge={
          row?.id !== post?.id && (row?.isPrivate ?? true) && !post?.isPrivate
        }
      >
        {source ? answer : undefined}
      </AgentRunReply>
    );
  }
  const activityRows =
    activity.error && !newerActivityError
      ? []
      : (activity.data?.pages.flatMap((page) => page.items) ?? []);
  const channelEvents = showEvents
    ? (page.data?.pages.flatMap((p) => p.events ?? []) ?? [])
    : [];
  const feedItems =
    (showActivity && activityRows.length) || channelEvents.length
      ? channelFeedItems(
          rows,
          activityRows,
          page.hasNextPage,
          activity.hasNextPage,
          page.hasPreviousPage,
          activity.hasPreviousPage,
          channelEvents,
        )
      : rows.map((post) => ({
          kind: "post" as const,
          post,
          at: date(post).getTime(),
        }));
  const hasMoreActivity = showActivity && activity.hasNextPage;
  const hasNewerActivity = showActivity && activity.hasPreviousPage;
  const newestFeedEntry = feedItems.at(-1);
  const newestFeedPost =
    newestFeedEntry?.kind === "post" ? newestFeedEntry.post : undefined;
  const jumpIndex =
    jumpTarget === null
      ? -1
      : feedItems.findIndex((entry) => entry.at >= jumpTarget);
  const newest = unreadAtOpen.current;
  // Found among the merged items, which can stop short of the loaded posts.
  const unreadRow =
    !detail && newest
      ? feedItems
          .flatMap((entry) => (entry.kind === "post" ? [entry.post] : []))
          .find(
            (row) =>
              isChannelReadPost(row, channelId) &&
              row.authorId !== p.session.member.id &&
              isPostAfterReadCursor(row, newest),
          )
      : null;
  function renameIssue(threadId: string) {
    setRenaming({ locationId: id, threadId });
  }
  function issueCard(row: ConversationThread) {
    if (!row.isIssue || row.deletedAt) return null;
    const editing = renaming?.locationId === id && renaming.threadId === row.id;
    return (
      <IssueRenameContext.Provider
        value={
          editing
            ? {
                threadId: row.id,
                close: () =>
                  setRenaming((current) =>
                    current === renaming ? undefined : current,
                  ),
              }
            : null
        }
      >
        <ProjectThreadIssue p={p} threadId={row.id} />
      </IssueRenameContext.Provider>
    );
  }
  // An Issue card, and the approval card a cloud Agent's reply may carry.
  function postAttachments(row: ConversationThread) {
    if (recordingRoot(row) && row.transcription?.status !== "ready") {
      if (detail && row.id !== post?.id) return;
      return <RecordingProgress p={p} row={row} />;
    }
    const issue =
      detail &&
      row.id === post?.id &&
      row.isPrivate &&
      row.type === "pr" &&
      !row.deletedAt ? (
        <PrivatePullData p={p} threadId={row.id} />
      ) : (
        issueCard(row)
      );
    if (!carriesRequest.has(row.id)) return issue;
    return (
      <>
        {issue}
        <CloudAgentRequestCard
          session={p.session}
          command={p.command}
          threadId={row.id}
        />
      </>
    );
  }
  const activeResend =
    projection &&
    resend?.locationId === id &&
    resend.source.threadId === localRead?.thread.id
      ? resend
      : undefined;
  function resendAction(row: ConversationThread) {
    if (isIPad()) return;
    if (
      !detail ||
      !projection ||
      !localRead ||
      row.authorId !== p.session.member.id ||
      row.deletedAt ||
      !room?.canPost ||
      // The local copy stands in for the channel offline and doesn't know
      // the project was archived.
      readOnlyArchive
    )
      return;
    const source = previousPrompt(localRead, row.id);
    if (!source) return;
    return () => setResend({ source, locationId: id, requestId: createUuid() });
  }
  const grouped = !detail && room.type !== "file" && !isDataChannel(room.type);
  const renderRow = (
    row: ConversationThread,
    writable: boolean,
    location?: string,
  ) => {
    const runView = detail ? runViews.get(row.id) : undefined;
    const runBadge =
      !detail && !row.deletedAt ? threadRunStatuses.get(row.id) : undefined;
    const agentReply =
      runView?.local?.stop || runView?.local?.retry
        ? {
            onStop: runView.local.stop,
            onRetry: runView.local.retry
              ? () => retryAgentRun(runView)
              : undefined,
          }
        : undefined;
    return (
      <ThreadActionSurface
        {...p}
        thread={row}
        onRenameIssue={renameIssue}
        select={select}
        enabled={serverRow(row)}
        resendPrompt={resendAction(row)}
        agentReply={agentReply}
        channelFeed={!detail}
        visibleReplyId={
          detail &&
          row.parentThreadId === id &&
          !row.deletedAt &&
          !row.isPrivate &&
          serverRowsById.has(row.id)
            ? row.id
            : undefined
        }
        writable={writable && !row.deletedAt}
        parentPrivate={!!post?.isPrivate}
        rowFocusable
      >
        {runView ? (
          renderAgentAnswer(runView, row)
        ) : (
          <ThreadRowWithPRSummary
            size={threadSize}
            saved={
              !detail &&
              !row.deletedAt &&
              !!displayedPreferences(row).savedState
            }
            notSynced={notSynced.has(row.id)}
            selected={
              selectedLocation?.id === row.id &&
              !row.deletedAt &&
              (selectedLocation.kind === threadLocation(row).kind ||
                (isIPad() &&
                  selectedLocation.kind === "issue" &&
                  row.isIssue) ||
                (selectedLocation.kind === "local-agent-thread" &&
                  row.agentPostKind === "thread" &&
                  row.authorId === p.session.member.id))
            }
            author={author(row)}
            parentThreadLink={
              !detail && row.channelId === room.id
                ? replyParentLink(row)
                : undefined
            }
            location={location}
            {...(grouped
              ? timelineTimestamp(row)
              : threadTimestamp(row, threadSize))}
            afterTimestamp={transcriptMetadata(row, serverRow(row))}
            withAgent={agentBadge(row)}
            status={
              row.isPrivate && !(detail && post?.isPrivate)
                ? "private"
                : undefined
            }
            runStatus={runBadge?.runStatus}
            pendingRequests={runBadge?.pendingRequests}
            headerAction={
              isIPad() && serverRow(row) && !row.deletedAt ? (
                <div className="flex items-center gap-1">
                  {p.outdatedFileComments?.has(row.id) && (
                    <ThreadStatusBadge status="outdated" />
                  )}
                  <ThreadMore author={author(row).name} />
                </div>
              ) : !row.deletedAt && p.outdatedFileComments?.has(row.id) ? (
                <ThreadStatusBadge status="outdated" />
              ) : undefined
            }
            attachments={postAttachments(row)}
            summary={prReplySummary(row)}
            actions={actions(row, writable)}
            openLink={
              serverRow(row) && (
                <ThreadBodyLink
                  element="thread"
                  location={threadLocation(row)}
                  className={threadRowGutter}
                >
                  <span className="sr-only">
                    {row.type === "pr"
                      ? "Open pull request"
                      : "Open thread details"}
                  </span>
                </ThreadBodyLink>
              )
            }
            collapseLongBody={editing !== row.id}
            editor={editor(
              row,
              row.channelId === room.id ? room.canPost : writable,
            )}
          >
            {content(row, {
              writable: row.channelId === room.id ? room.canPost : writable,
            })}
          </ThreadRowWithPRSummary>
        )}
      </ThreadActionSurface>
    );
  };
  const followUp = detail
    ? firstFollowUp(post, serverRows, privateCollapsed)
    : undefined;
  const followUpRule = (
    <Separator
      data-slot="transcript-follow-up"
      className="h-px bg-foreground/16"
    />
  );
  const listingItems = [
    ...feedItems,
    ...pendingPosts.map((post) => ({
      kind: "pending" as const,
      post,
      at: new Date(post.createdAt).getTime(),
    })),
  ];
  const showEarlier =
    !privateBusy && !privateError && (page.hasNextPage || hasMoreActivity);
  const listingRows = (
    render: (
      entry: (typeof listingItems)[number],
      index: number,
      startsDay: boolean,
    ) => ReactNode,
  ) =>
    grouped
      ? timelineDays(
          listingItems,
          {
            size: threadSize,
            date: (entry) => new Date(entry.at),
            onJump: jump,
          },
          render,
        )
      : listingItems.map((entry, i) => {
          // File and data comments only separate changes of day. Thread
          // details have no day separators.
          const previous = listingItems[i - 1];
          return render(
            entry,
            i,
            !detail &&
              !!previous &&
              new Date(entry.at).toDateString() !==
                new Date(previous.at).toDateString(),
          );
        });
  const listing = (
    <>
      {showActivity &&
        activity.error &&
        !newerActivityError &&
        !earlierActivityError && (
          <p role="alert">
            Couldn't load sub-channel activity.{" "}
            <Button variant="ghost" onClick={() => activity.refetch()}>
              <RotateCwIcon data-icon="inline-start" />
              Try again
            </Button>
          </p>
        )}
      {privateCount > 0 && (
        <div className={cn("pt-3", threadPaddingX[threadSize])}>
          <Button
            ref={privateToggle}
            type="button"
            variant="ghost"
            className="private-replies-toggle"
            aria-expanded={privateRepliesOpen}
            aria-busy={privateBusy || undefined}
            onClick={() => setPrivateRepliesOpen((open) => !open)}
          >
            <span
              className={cn(
                "grid place-items-center text-muted-foreground",
                threadSize === "floating" ? "w-6" : "w-8",
              )}
              aria-hidden
            >
              <LockIcon strokeWidth={1.75} />
            </span>
            <span>
              {privateCount} private {privateCount === 1 ? "thread" : "threads"}
            </span>
            {privateBusy ? (
              <Spinner
                className="motion-reduce:animate-none"
                aria-label="Loading private threads"
              />
            ) : (
              <ChevronRight aria-hidden strokeWidth={1.75} />
            )}
          </Button>
          {privateError && (
            <div className="mt-2 flex items-center gap-2 text-destructive">
              <CircleAlertIcon aria-hidden className="size-4 shrink-0" />
              <LoadErrorLine
                className="min-w-0 flex-1 flex-wrap text-destructive [&_button]:min-h-8 [&_button]:text-foreground"
                message="Couldn’t load private replies."
                error={privateError}
                onRetry={() => {
                  const toggle = privateToggle.current;
                  if (toggle?.parentElement?.contains(document.activeElement))
                    toggle.focus({ preventScroll: true });
                  earlierPosts.load();
                }}
              />
            </div>
          )}
        </div>
      )}
      {showEarlier && (
        <MessagePageButton
          direction="earlier"
          loading={earlierPosts.loading || earlierActivity.loading}
          disabled={
            earlierPosts.loading ||
            earlierActivity.loading ||
            (page.hasNextPage && page.isFetching) ||
            (hasMoreActivity && activity.isFetching)
          }
          error={earlierError}
          onLoad={() => {
            if (page.hasNextPage && (!earlierError || earlierPageError))
              earlierPosts.load();
            if (hasMoreActivity && (!earlierError || earlierActivityError))
              earlierActivity.load();
          }}
        />
      )}
      {listingRows((entry, i, startsNewDay) => {
        if (
          privateCollapsed &&
          ((entry.kind === "post" && entry.post.isPrivate) ||
            (entry.kind === "pending" && entry.post.visibility === "private"))
        )
          return null;
        const divider = (
          <>
            {i === jumpIndex && (
              <div
                ref={jumpAnchor}
                className={grouped ? "scroll-mt-12" : "scroll-mt-4"}
              />
            )}
            {!grouped && startsNewDay && (
              <ConversationDay size={threadSize}>
                <DateJumpMenu
                  label={formatDateSeparator(new Date(entry.at))}
                  onJump={jump}
                />
              </ConversationDay>
            )}
          </>
        );
        if (entry.kind === "pending") {
          const local = entry.post;
          return (
            <Fragment key={local.id}>
              {divider}
              <PendingConversationRow
                {...p}
                post={local}
                size={threadSize}
                grouped={grouped}
                context={detail ? "thread" : "channel"}
                projectId={room.projectId}
                author={memberAuthor(p.session.member.id)}
                members={people.data?.members}
                parentPrivate={!!post?.isPrivate}
                onRetry={() =>
                  void syncPost(p.session, p.command, local, () =>
                    client.invalidateQueries({ queryKey: key(p) }),
                  ).catch(() => {})
                }
                onDelete={() => void discardFailedPost(p.session, local.id)}
              />
            </Fragment>
          );
        }
        if (entry.kind === "channel-event") {
          const { event } = entry;
          const ActivityIcon =
            event.kind === "thread_active" ? MessagesSquare : Hash;
          return (
            <Fragment key={event.id}>
              {divider}
              <LocationLink
                element="thread"
                location={{
                  kind: "thread",
                  id: event.threadId,
                  title: event.firstLine,
                }}
                className={cn(
                  "flex min-w-0 items-center gap-2 pb-1 text-sm text-muted-foreground hover:underline focus-visible:outline",
                  threadPaddingX[threadSize],
                  startsNewDay ? "pt-4" : "pt-1",
                )}
              >
                <ActivityIcon aria-hidden className="size-4 shrink-0" />
                <span className="min-w-0 truncate">
                  {event.kind === "thread_active" ? (
                    `${event.replyCount} new replies in`
                  ) : (
                    <>
                      {event.authorAgent ??
                        event.authorName ??
                        "Unknown member"}
                      {event.authorCloudAgent && (
                        <Badge variant="secondary" className="ml-1">
                          Agent
                        </Badge>
                      )}{" "}
                      posted a thread in
                    </>
                  )}{" "}
                  # {event.sourceChannelName}: {event.firstLine}
                </span>
              </LocationLink>
            </Fragment>
          );
        }
        if (entry.kind === "activity")
          return (
            <Fragment key={entry.activity.threadId}>
              {divider}
              {fileThreads ? (
                <FileActivityThread
                  p={p}
                  activity={entry.activity}
                  render={(post, writable) =>
                    renderRow(post, writable, `# ${entry.activity.path}`)
                  }
                />
              ) : (
                <FileActivityLink activity={entry.activity} />
              )}
            </Fragment>
          );
        const row = entry.post;
        if (row.id === heldId) return null;
        if (row.activity && !row.deletedAt)
          return (
            <Fragment key={row.id}>
              {divider}
              <ConversationActivityRow
                size={threadSize}
                activity={
                  row.activity.type === "added"
                    ? {
                        type: "added",
                        actor: author(row),
                        added: row.activity.addedIds.map(memberAuthor),
                        history: row.activity.sharedByDefault
                          ? undefined
                          : row.activity.history,
                      }
                    : { type: "left", actor: author(row) }
                }
                {...(grouped
                  ? timelineTimestamp(row)
                  : activityTimestamp(row.createdAt))}
              />
            </Fragment>
          );
        const startsUnread = detail
          ? firstUnreadReplyId === row.id
          : unreadRow?.id === row.id;
        return (
          <Fragment key={row.id}>
            {divider}
            {startsUnread && (
              <UnreadBoundary
                ref={firstUnread}
                size={threadSize}
                detail={detail}
                afterDay={startsNewDay}
                grouped={grouped}
              />
            )}
            {!startsUnread && followUp === row.id && followUpRule}
            {renderRow(
              row,
              row.subChannel?.canPost ?? room.canPost,
              row.subChannel && `# ${row.subChannel.name}`,
            )}
          </Fragment>
        );
      })}
      {receipts.map((receipt) => (
        <PendingRecording
          key={receipt.rootId}
          p={p}
          receipt={receipt}
          setPicking={setPicking}
          size={threadSize}
        />
      ))}
      {(page.hasPreviousPage || hasNewerActivity) && (
        <MessagePageButton
          direction="newer"
          watching={positioned && jumpTarget === null}
          loading={
            page.isFetchingPreviousPage || activity.isFetchingPreviousPage
          }
          disabled={
            (page.hasPreviousPage && page.isFetching) ||
            (hasNewerActivity && activity.isFetching)
          }
          error={newerError}
          onLoad={() => {
            if (page.hasPreviousPage && (!newerError || newerPageError))
              void page.fetchPreviousPage({ cancelRefetch: false });
            if (hasNewerActivity && (!newerError || newerActivityError))
              void activity.fetchPreviousPage({ cancelRefetch: false });
          }}
        />
      )}
      {!privateCollapsed &&
        pendingAgentAnswers.map((view) => renderAgentAnswer(view))}
      {(page.isSuccess ||
        localRootVisible ||
        (!!refreshError && !!page.data)) &&
        feedItems.length === 0 &&
        !receipts.length &&
        !privateCount &&
        !pendingPosts.length &&
        (!showActivity || activity.isSuccess) &&
        pendingAgentAnswers.length === 0 &&
        (detail ? (
          <ReplyListEmpty>No replies yet</ReplyListEmpty>
        ) : (
          <Empty>
            <EmptyHeader>
              <EmptyTitle>No threads yet</EmptyTitle>
              <EmptyDescription>
                Start the first thread in # {room.name}.
              </EmptyDescription>
            </EmptyHeader>
          </Empty>
        ))}
      <FeedEnd
        sentinel={bottom}
        enabled={positioned && (!detail || section === "replies")}
        newestAt={newestFeedEntry?.at ?? 0}
        newestIsOwn={newestFeedPost?.authorId === p.session.member.id}
        sending={pendingPosts.length + receipts.length}
        windowed={page.hasPreviousPage || hasNewerActivity}
        onNewBelow={setNewThreadsBelow}
      />
    </>
  );
  // 05 NS-01 & 알림 수준 메뉴: keep the button visible (disabled with Tooltip)
  // on unjoined workspace/project channels, and show a Sonner toast on failure.
  const level = (room.type === "workspace" || room.type === "project") &&
    !room.archived && (
      <NotificationLevelButton
        disabled={!room.joined}
        level={
          room.notificationLevel === "all"
            ? "all-threads"
            : room.notificationLevel === "muted"
              ? "mute"
              : "mentions"
        }
        onLevelChange={(level) => {
          const update = () =>
            void p
              .command(c.setLevel, {
                channelId: room.id,
                level:
                  level === "all-threads"
                    ? "all"
                    : level === "mute"
                      ? "muted"
                      : "mentions",
              })
              .then(() => client.invalidateQueries({ queryKey: key(p) }))
              .catch((error) =>
                notifyFailure(
                  toast,
                  `Couldn't update notifications for # ${room.name}.`,
                  error,
                  update,
                ),
              );
          update();
        }}
      />
    );
  const leave = () => {
    void p
      .command(c.leaveChannel, { channelId: room.id })
      .then(() => {
        setDetailsOpen(false);
        return client.invalidateQueries({ queryKey: key(p) });
      })
      .catch((e) =>
        notifyFailure(toast, `Couldn't leave # ${room.name}.`, e, leave),
      );
  };
  // Channel managers move, archive and unarchive a channel (C-10, C-27);
  // channel.get already says false in an archived project. The project's
  // owners and admins pick its folder's main channel (C-26, D-22). An
  // archived channel only reads, so only Unarchive stays (C-10).
  const managesRoom =
    !!channel.data?.canManage &&
    (room.type === "workspace" || room.type === "project");
  const roomProject = room.type === "project" ? project.data : undefined;
  const writableRoom = !readOnlyArchive;
  const canMove = managesRoom && !!roomProject && writableRoom;
  const canArchive = managesRoom && writableRoom;
  const canUnarchive = managesRoom && room.archived;
  const roomFamily = channelFamily(channel.data ?? room, channels.data ?? []);
  const roomIsMain = room.isMain ?? roomFamily.isMain;
  // Like channel.setMain, an owner or admin whose repository access is still
  // pending can't yet.
  const canSetMain =
    room.type === "project" &&
    writableRoom &&
    !roomIsMain &&
    roomProject?.access === "granted" &&
    (roomProject?.role === "owner" || roomProject?.role === "admin");
  const setAsMain = () => {
    if (!setMain.isPending) setMain.mutate(room.id);
  };
  // Floating and Drawer windows keep only the screen menu beside the window actions (S-43).
  const overlayHeader = p.placement === "floating" || p.placement === "drawer";
  const headerProject =
    room.projectId && project.isSuccess ? project.data : undefined;
  const projectLink = headerProject && {
    label: headerProject.name,
    onSelect: () =>
      p.navigate({
        kind: "project",
        id: headerProject.id,
        title: headerProject.name,
      }),
  };
  const channelMenu = (size: "icon-xs" | "icon-lg") => (
    <DropdownMenu
      onOpenChange={(open, details) => {
        if (open && isIPad())
          setCompactMenu(
            !!details.trigger?.closest(
              '[data-slot="tab-header"][data-ipad-compact]',
            ),
          );
      }}
    >
      <DropdownMenuTrigger
        render={
          <Button variant="ghost" size={size} aria-label="Channel actions" />
        }
      >
        <EllipsisVertical />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-48">
        <DropdownMenuItem onClick={() => setDetailsOpen(true)}>
          <InfoIcon aria-hidden />
          Channel details
        </DropdownMenuItem>
        {compactMenu && !detail && !overlayHeader && projectLink && (
          <DropdownMenuItem onClick={projectLink.onSelect}>
            <FolderIcon aria-hidden />
            Open project
          </DropdownMenuItem>
        )}
        {room.joined &&
          parentFeed &&
          (mode !== "events" ||
            activityRows.length > 0 ||
            channelEvents.length > 0 ||
            roomFamily.subChannels.length > 0) && (
            <DropdownMenuSub>
              <DropdownMenuSubTrigger>
                <ListTreeIcon aria-hidden />
                Sub-channel activity
              </DropdownMenuSubTrigger>
              <DropdownMenuSubContent>
                <DropdownMenuRadioGroup
                  value={mode}
                  onValueChange={(value) => {
                    const result = subChannelDisplay.safeParse(value);
                    if (result.success)
                      void p
                        .command(c.setSubChannelDisplay, {
                          channelId: room.id,
                          mode: result.data,
                        })
                        .then(() =>
                          client.invalidateQueries({
                            queryKey: key(p),
                          }),
                        )
                        .catch(() =>
                          setActionError(
                            "Couldn't change sub-channel activity.",
                          ),
                        );
                  }}
                >
                  <DropdownMenuRadioItem value="events">
                    Show as events
                  </DropdownMenuRadioItem>
                  <DropdownMenuRadioItem value="threads">
                    Show threads
                  </DropdownMenuRadioItem>
                  <DropdownMenuRadioItem value="hidden">
                    Hide
                  </DropdownMenuRadioItem>
                </DropdownMenuRadioGroup>
              </DropdownMenuSubContent>
            </DropdownMenuSub>
          )}
        {canMove && (
          <DropdownMenuItem onClick={() => setLifecycleDialog("move")}>
            <FolderInputIcon aria-hidden />
            Move to folder
          </DropdownMenuItem>
        )}
        {canSetMain && (
          <DropdownMenuItem onClick={setAsMain}>
            <FlagIcon aria-hidden />
            Set as main channel
          </DropdownMenuItem>
        )}
        {canLeaveChannel(room) && (
          <DropdownMenuItem onClick={leave}>
            <LogOutIcon aria-hidden />
            Leave channel
          </DropdownMenuItem>
        )}
        {canArchive && (
          <DropdownMenuItem onClick={() => setLifecycleDialog("archive")}>
            <ArchiveIcon aria-hidden />
            Archive channel
          </DropdownMenuItem>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
  const overlayButtonSize = p.placement === "floating" ? "icon-xs" : "icon-lg";
  const memberCount = channelMemberCount(room);
  const header = (
    <FrameHeader>
      <TabHeader
        layout={frameLayouts(p.placement ?? "main").header}
        path={[
          ...(projectLink ? [projectLink] : []),
          ...(room.folderPath ? [room.folderPath] : []),
        ]}
        current={{
          label: room.name,
          icon: (room.type === "project" || room.type === "workspace") && (
            <Hash />
          ),
          onSelect: () =>
            p.navigate({ kind: "channel", id: room.id, title: room.name }),
        }}
        moreAction={
          detail && post ? (
            <FrameHeaderAction>
              <ThreadActionSurface
                {...p}
                thread={post}
                onRenameIssue={renameIssue}
                select={select}
                enabled={serverRow(post)}
                resendPrompt={resendAction(post)}
                writable={room.canPost && !post.deletedAt}
                parentPrivate={root.data?.ancestors.some((t) => t.isPrivate)}
              >
                <ThreadMore
                  header
                  disabled={!serverRow(post) && !resendAction(post)}
                />
              </ThreadActionSurface>
            </FrameHeaderAction>
          ) : overlayHeader ? (
            <FrameHeaderAction>
              {channelMenu(overlayButtonSize)}
            </FrameHeaderAction>
          ) : (
            <div className="flex shrink-0 items-center gap-1">
              <Button
                size="lg"
                variant="ghost"
                aria-label={`${memberCount} ${memberCount === 1 ? "member" : "members"}`}
                onClick={() => setMembersOpen(true)}
              >
                <UserRound />
                {memberCount}
              </Button>
              {level}
              <Button
                variant="ghost"
                size="icon-lg"
                aria-label="Search in channel"
                onClick={() =>
                  p.navigate(searchLocation({ channel: room.id }), {
                    element: "button",
                  })
                }
              >
                <Search />
              </Button>
              {channelMenu("icon-lg")}
            </div>
          )
        }
      />
    </FrameHeader>
  );
  const dm = ["dm", "group_dm", "self"].includes(room.type)
    ? dmView(room, p.session.member.id)
    : null;
  const peer = room.participants.find(
    (person) => person.id !== p.session.member.id,
  );
  function editDM(
    action: Parameters<typeof dmFailureTitle>[0],
    work: () => Promise<unknown>,
  ) {
    void work()
      .then(() => client.invalidateQueries({ queryKey: key(p) }))
      .catch((error: unknown) =>
        notifyFailure(
          toast,
          dmFailureTitle(action, dm?.name ?? "this conversation"),
          error,
          () => editDM(action, work),
        ),
      );
  }
  const dmHeader = dm && (
    <>
      <FrameHeader>
        <DmTabHeader
          layout={frameLayouts(p.placement ?? "main").header}
          conversation={dm}
          memberCount={room.memberCount}
          muted={room.notificationLevel === "muted"}
          onOpenMembers={() =>
            room.type === "group_dm"
              ? setGroupDialog("members")
              : setMembersOpen(true)
          }
          onMutedChange={(muted) =>
            editDM(muted ? "mute" : "unmute", () =>
              p.command(c.setLevel, {
                channelId: room.id,
                level: muted ? "muted" : "all",
              }),
            )
          }
          onSearch={() =>
            p.navigate(searchLocation({ channel: room.id }), {
              element: "button",
            })
          }
          onMarkAsRead={() =>
            editDM("mark-as-read", () =>
              p.command(c.markRead, { channelId: room.id }),
            )
          }
          onCopyLink={() =>
            editDM("copy-link", () =>
              copyText(locationUrl({ kind: "channel", id: room.id }).href),
            )
          }
          onClose={() =>
            editDM("close", () =>
              p.command(c.closeDirect, { channelId: room.id }),
            )
          }
          onOpenDetails={() => setGroupDialog("details")}
          onLeave={() => setGroupDialog("leave")}
        />
      </FrameHeader>
      {overlayHeader && (
        <FrameHeaderAction>
          <DropdownMenu>
            <DropdownMenuTrigger
              render={
                <Button
                  variant="ghost"
                  size={overlayButtonSize}
                  aria-label="More"
                />
              }
            >
              <EllipsisVertical />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-50">
              {room.type !== "self" && (
                <DropdownMenuItem
                  onClick={() =>
                    editDM("mark-as-read", () =>
                      p.command(c.markRead, { channelId: room.id }),
                    )
                  }
                >
                  <MailOpenIcon aria-hidden />
                  Mark as read
                </DropdownMenuItem>
              )}
              <DropdownMenuItem
                onClick={() =>
                  editDM("copy-link", () =>
                    copyText(
                      locationUrl({ kind: "channel", id: room.id }).href,
                    ),
                  )
                }
              >
                <LinkIcon aria-hidden />
                Copy link
              </DropdownMenuItem>
              {room.type !== "self" && (
                <DropdownMenuItem
                  onClick={() =>
                    editDM("close", () =>
                      p.command(c.closeDirect, { channelId: room.id }),
                    )
                  }
                >
                  <XIcon aria-hidden />
                  Close conversation
                </DropdownMenuItem>
              )}
              {room.type === "group_dm" && (
                <>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem onClick={() => setGroupDialog("details")}>
                    <InfoIcon aria-hidden />
                    Conversation details
                  </DropdownMenuItem>
                  <DropdownMenuItem onClick={() => setGroupDialog("leave")}>
                    <LogOutIcon aria-hidden />
                    Leave conversation
                  </DropdownMenuItem>
                </>
              )}
            </DropdownMenuContent>
          </DropdownMenu>
        </FrameHeaderAction>
      )}
    </>
  );
  const projectRoom = room.type === "project";
  const projectInfo = projectRoom ? project.data : undefined;
  const accessPending = !!projectInfo?.role && projectInfo.access !== "granted";
  const joinProject = projectInfo?.visibility === "public" && !projectInfo.role;
  // A file channel belongs to the project too, so it also reads as archived.
  const noticeBar = cn(
    "flex shrink-0 flex-wrap items-center gap-2 border-t py-4 text-sm text-muted-foreground wrap-anywhere",
    threadPaddingX[threadSize],
  );
  const composerBody = project.data?.archived ? (
    <p className={noticeBar}>This project is archived</p>
  ) : room.archived ? (
    <div className={noticeBar}>
      <p>This channel is archived.</p>
      {canUnarchive && (
        <Button
          size="sm"
          variant="outline"
          className="ms-auto max-w-full whitespace-normal"
          disabled={unarchive.isPending}
          onClick={() => unarchive.mutate(room.id)}
        >
          {unarchive.isPending && <Spinner />}
          Unarchive
        </Button>
      )}
      {canUnarchive && unarchive.isError && (
        <p role="alert" className="w-full text-sm text-destructive">
          {failureText("Couldn't unarchive this channel.", unarchive.error)}
        </p>
      )}
    </div>
  ) : accessPending ? (
    <>
      <div className={noticeBar}>
        <p className="min-w-0 flex-1 basis-48">
          {detail &&
          room.joined &&
          serverPost?.id === id &&
          serverPost.isIssue &&
          !serverPost.isPrivate &&
          !serverPost.deletedAt
            ? `Get access to ${projectInfo.repository} on GitHub to post regular messages or send file pull requests.`
            : `You can post after you get access to ${projectInfo.repository}`}
        </p>
        {projectInfo.access === "pending" && (
          <Button
            size="sm"
            variant="outline"
            className="ms-auto max-w-full whitespace-normal"
            disabled={join.isPending}
            onClick={() => {
              if (projectInfo.invitationUrl)
                window.open(
                  projectInfo.invitationUrl,
                  "_blank",
                  "noopener,noreferrer",
                );
              else
                join.mutate(() =>
                  p.command(grantCommands.accept, {
                    projectId: projectInfo.id,
                  }),
                );
            }}
          >
            Accept invitation on GitHub
          </Button>
        )}
        {projectInfo.access === "failed" && (
          <Button
            size="sm"
            variant="outline"
            className="ms-auto max-w-full whitespace-normal"
            disabled={join.isPending}
            onClick={() =>
              join.mutate(() =>
                p.command(grantCommands.retry, {
                  projectId: projectInfo.id,
                  userId: p.session.member.id,
                }),
              )
            }
          >
            Try again
          </Button>
        )}
        {join.error && (
          <p role="alert" className="w-full text-destructive">
            {join.error.message}
          </p>
        )}
      </div>
      {detail &&
        room.joined &&
        serverPost?.id === id &&
        serverPost.isIssue &&
        !serverPost.deletedAt && (
          <IssueDataPullEntry
            key={serverPost.id}
            p={p}
            issueId={serverPost.id}
          />
        )}
    </>
  ) : room.joined && !room.canPost ? (
    room.type === "dm" && peer ? (
      <DmDeactivatedNotice name={peer.name} />
    ) : (
      <p className={noticeBar}>This conversation is read-only.</p>
    )
  ) : room.type === "file" && !room.joined ? (
    <p className={noticeBar}>Join the project to comment.</p>
  ) : isDataChannel(room.type) && !room.joined ? (
    <div>
      <DataChannelJoinBar
        databaseName={
          p.dataDatabase?.displayName ??
          channel.data?.dataTarget?.rdbDisplayName ??
          channel.data?.tableTarget?.rdbDisplayName ??
          "database"
        }
        onJoin={() => {
          if (!join.isPending)
            join.mutate(() =>
              p.command(rdbCommands.join, {
                rdbId:
                  p.dataDatabase?.id ??
                  channel.data?.dataTarget?.rdb ??
                  channel.data?.tableTarget?.rdb ??
                  p.session.workspace.id,
              }),
            );
        }}
      />
      {join.error && (
        <p role="alert" className="px-4 pb-2 text-xs text-destructive">
          {failureText(
            `Couldn't join ${
              p.dataDatabase?.displayName ??
              channel.data?.dataTarget?.rdbDisplayName ??
              channel.data?.tableTarget?.rdbDisplayName ??
              "the database"
            }.`,
            join.error,
          )}
        </p>
      )}
    </div>
  ) : projectRoom && !room.joined && !projectInfo ? (
    project.error ? (
      <LoadErrorLine
        className="p-4"
        message="Couldn't check project access."
        error={project.error}
        onRetry={() => void project.refetch()}
      />
    ) : (
      <Skeleton aria-label="Loading project access" className="m-4 h-5 w-40" />
    )
  ) : !room.joined ? (
    <div className="flex flex-col gap-2 p-4">
      <div className="flex flex-wrap items-center gap-3">
        <p className="text-sm text-muted-foreground">
          {joinProject
            ? `Join ${projectInfo.name} to post and reply.`
            : `Join # ${room.name} to post and reply.`}
        </p>
        <Button
          disabled={join.isPending}
          onClick={() =>
            join.mutate(() =>
              joinProject
                ? joinActiveProject(p, projectInfo.id)
                : p.command(c.joinChannel, { channelId: room.id }),
            )
          }
        >
          {joinProject ? "Join project" : "Join channel"}
        </Button>
      </div>
      {join.error && !githubConnectionCancelled(join.error) && (
        <p role="alert" className="text-sm text-destructive">
          {failureText(
            joinProject
              ? `Couldn't join ${projectInfo.name}.`
              : `Couldn't join #${room.name}.`,
            join.error,
          )}
        </p>
      )}
    </div>
  ) : post?.deletedAt ? (
    <p className={noticeBar}>You can't reply to a deleted thread.</p>
  ) : (
    <>
      {sessionRequests.notice}
      <PostComposer
        key={activeResend?.requestId ?? (detail ? post?.id : room.id)}
        {...p}
        observeContextArea={
          !isIPad() && newThreadsBelow && (!detail || section === "replies")
            ? positionArrivalButton
            : undefined
        }
        registerPluginDraftReceiver={
          serverAvailable &&
          !accessDenied &&
          !missingLocation &&
          // 07 AG-06: a channel's composer, a thread's reply composer and
          // the author's reply composer in a private thread that isn't an AI
          // thread take an unconnected app's draft.
          ((!detail && p.location.kind === "channel") ||
            (serverPost?.id === id &&
              !serverPost.deletedAt &&
              ((!serverPost.isPrivate && p.location.kind === "thread") ||
                (serverPost.isPrivate &&
                  !nearestAgentRoot &&
                  p.location.kind === "thread" &&
                  serverPost.authorId === p.session.member.id) ||
                (serverPost.isPrivate &&
                  localScreen &&
                  localRoot.isSuccess &&
                  localData?.thread.id === id &&
                  localData.thread.imported === false &&
                  serverAgentRoot?.id === id))))
            ? p.registerPluginDraftReceiver
            : undefined
        }
        parent={detail ? post : undefined}
        inlineReviewDiscussion={root.data?.inlineReviewDiscussion}
        dataReviewDiscussion={root.data?.thread.dataReviewDiscussion}
        channel={room}
        projectName={project.data?.name}
        dataTargetName={p.dataTargetName ?? channel.data?.tableTarget?.table}
        rowAnchor={p.composerRowAnchor}
        onRowAnchorPosted={p.onRowAnchorPosted}
        agentRootId={isIPad() ? undefined : agentRoot?.id}
        resend={isIPad() ? undefined : activeResend}
        onFinishResend={() => setResend(undefined)}
        localAgent={localRead}
        agentRun={
          runPane.composer ??
          (localRunActive
            ? {
                state: fallbackApprovals ? "waiting_approval" : "running",
                onStop: () =>
                  void localCommand("local.agent.stop", {
                    threadId: id,
                    runId: localRunActive.id,
                    expectedMemberId: p.session.member.id,
                  })
                    .then(() => localRoot.refetch())
                    .catch((error: unknown) =>
                      setActionError(
                        error instanceof Error
                          ? error.message
                          : "Couldn't stop this run.",
                      ),
                    ),
              }
            : undefined)
        }
      />
      {localScreen && localRoot.data?.sync?.state === "rejected" && (
        <div
          role="alert"
          className="flex flex-wrap items-center gap-2 px-4 py-1.5 text-xs text-destructive"
        >
          <span>
            This thread couldn't be synced:{" "}
            {localRoot.data.sync.reason ?? "Rejected by server."}
          </span>
          <Button
            size="sm"
            variant="outline"
            onClick={() => {
              const transcript = [
                localRoot.data?.thread.body ?? "",
                ...(localRoot.data?.runs ?? []).flatMap((r) => [
                  r.prompt,
                  r.answer,
                ]),
              ]
                .filter(Boolean)
                .join("\n\n");
              void copyText(transcript).catch(() =>
                setActionError("Couldn't copy conversation."),
              );
            }}
          >
            Copy conversation
          </Button>
          <Button
            size="sm"
            variant="destructive"
            onClick={() => {
              void localCommand("local.agent.deleteThread", {
                threadId: id,
                expectedMemberId: p.session.member.id,
              })
                .then(() => {
                  void client.invalidateQueries({
                    queryKey: ["private-threads"],
                  });
                  p.navigate({ kind: "agents", title: "Agents" });
                })
                .catch((error: unknown) =>
                  setActionError(
                    error instanceof Error
                      ? error.message
                      : "Couldn't delete this thread.",
                  ),
                );
            }}
          >
            Delete
          </Button>
        </div>
      )}
    </>
  );
  // The screen fills its frame, so a failure shows above the composer where
  // it stays in view.
  const composerAlert =
    actionError ||
    (setMain.isError && !detailsOpen
      ? failureText("Couldn't set the main channel.", setMain.error)
      : "");
  // 01 L-03 for every conversation type (C-01): channels, DMs, file comments
  // and data channels show the same button.
  const onShowNewThreads = newThreadsBelow
    ? () => bottom.current?.scrollIntoView({ block: "end" })
    : undefined;
  const keepDraftFocus = (event: ReactMouseEvent<HTMLDivElement>) => {
    const current = document.activeElement;
    if (
      event.button === 0 &&
      event.target instanceof Element &&
      event.target.closest("button") &&
      current?.closest("[data-ipad-composer]") &&
      active.current?.contains(current)
    )
      event.preventDefault();
  };
  const composer = (
    <>
      {refreshError && (
        <div
          data-ipad-conversation-refresh=""
          onMouseDownCapture={keepDraftFocus}
          onPointerDownCapture={keepDraftFocus}
        >
          <LoadErrorLine
            className="px-4 text-destructive"
            message={
              detail
                ? "Couldn't refresh this thread."
                : "Couldn't refresh messages."
            }
            error={refreshError}
            onRetry={() => {
              // Reread the failed queries only. Never replay a mutation.
              if (detail && serverUnreachable(root.error))
                void root.refetch({ cancelRefetch: false });
              if (serverUnreachable(channel.error))
                void channel.refetch({ cancelRefetch: false });
              if (serverUnreachable(page.error))
                void page.refetch({ cancelRefetch: false });
            }}
          />
        </div>
      )}
      {composerAlert && (
        <p role="alert" className="px-4 text-sm text-destructive">
          {composerAlert}
        </p>
      )}
      {composerBody}
    </>
  );
  const dataChannelState = page.isPending
    ? "loading"
    : feedItems.length === 0 &&
        pendingAgentAnswers.length === 0 &&
        !pendingPosts.length
      ? "empty"
      : "ready";
  const pinTabs = section === "replies" && rows.length > 0;
  return (
    <div
      ref={active}
      data-conversation-channel={detail ? undefined : room.id}
      data-conversation-thread={detail ? id : undefined}
      // In a split, cap the editor at half its pane. Half the whole window
      // can leave the reply list at zero height and push Send below the clip.
      className={cn(
        "relative min-h-0 [.ws-pane[data-split-side]_&]:[container-type:size] [.ws-pane[data-split-side]_&_[data-slot=composer-panel]]:max-h-[50cqh]",
        !detail && room.type === "file" && p.renderFileChannel
          ? "flex flex-1 flex-col"
          : "h-full",
      )}
    >
      <MeetingReader p={p}>
        {detail && post ? (
          <ThreadScreen
            header={header}
            parents={ancestors.map((row) => (
              <ParentConversationPost
                key={row.id}
                thread={row}
                enabled={serverRow(row)}
                preview
                size={threadSize}
                author={author(row)}
                {...threadTimestamp(row, threadSize)}
                withAgent={agentBadge(row)}
                status={row.isPrivate ? "private" : undefined}
              >
                {content(row, { preview: true })}
              </ParentConversationPost>
            ))}
            rootPost={
              <div
                ref={pinTabs ? pinReplyTabs : undefined}
                className={
                  pinTabs ? "sticky z-20 shrink-0 bg-background" : undefined
                }
              >
                <ThreadActionSurface
                  {...p}
                  thread={post}
                  onRenameIssue={renameIssue}
                  select={select}
                  enabled={serverRow(post)}
                  resendPrompt={resendAction(post)}
                  onStopAgent={stopCurrentRun}
                  writable={room.canPost && !post.deletedAt}
                  parentPrivate={root.data?.ancestors.some((t) => t.isPrivate)}
                >
                  <RootPost
                    showIssues={!!room.projectId}
                    size={threadSize}
                    author={author(post)}
                    afterTimestamp={transcriptMetadata(post, serverRow(post))}
                    editor={editor(post, room.canPost)}
                    notSynced={notSynced.has(post.id)}
                    withAgent={agentBadge(
                      post,
                      localRead?.runs[0]?.agentName ??
                        rows.find(
                          (item) =>
                            item.agentPostKind === "answer" && item.authorAgent,
                        )?.authorAgent,
                    )}
                    attachments={postAttachments(post)}
                    onMakePublic={
                      serverRow(post) &&
                      !post.transcription &&
                      room.canPost &&
                      !post.deletedAt &&
                      post.isPrivate &&
                      (!root.data?.ancestors.some((t) => t.isPrivate) ||
                        (post.type === "pr" &&
                          root.data.ancestors.at(-1)?.isIssue &&
                          !root.data.ancestors
                            .slice(0, -1)
                            .some((t) => t.isPrivate)))
                        ? () =>
                            setSelected({ thread: post, operation: "publish" })
                        : undefined
                    }
                    {...threadTimestamp(post, threadSize)}
                    status={post.isPrivate ? "private" : undefined}
                    reactions={displayedReactions(post).map((reaction) => ({
                      emoji: reaction.emoji,
                      count: reaction.count,
                      mine: reaction.mine,
                      names: reactorNames(
                        reaction,
                        people.data?.members,
                        p.session.member,
                      ),
                    }))}
                    reactionsDisabled={
                      !serverRow(post) || !room.canPost || !!post.deletedAt
                    }
                    section={section}
                    sectionCounts={{
                      replies: Math.max(post.replyCount, rows.length),
                      shares: post.shareCount,
                      files: files.data?.files.length ?? 0,
                      issues: issues.denied
                        ? undefined
                        : (post.linkCounts?.issues ??
                          issues.data?.issues.length),
                    }}
                    onSectionChange={setSection}
                    onReact={
                      serverRow(post) && room.canPost && !post.deletedAt
                        ? (emoji) => {
                            if (!emoji) {
                              setSelected({ thread: post, operation: "react" });
                              return;
                            }
                            toggleReaction({
                              threadId: post.id,
                              emoji,
                              add: !displayedReactions(post).some(
                                (reaction) =>
                                  reaction.emoji === emoji && reaction.mine,
                              ),
                            });
                          }
                        : undefined
                    }
                  >
                    {!isRecordingPlaceholder(post) && (
                      <>
                        {runViews.has(post.id)
                          ? renderAgentAnswer(runViews.get(post.id), post)
                          : content(post, {
                              writable: room.canPost && !post.deletedAt,
                            })}
                        {sessionRequests.cards}
                        {fallbackApprovals && (
                          <LocalApprovalCards
                            threadId={id}
                            memberId={p.session.member.id}
                            approvals={fallbackApprovals}
                            onResolved={localRoot.refetch}
                          />
                        )}
                      </>
                    )}
                  </RootPost>
                </ThreadActionSurface>
              </div>
            }
            composer={composer}
            onShowNewReplies={
              section === "replies" ? onShowNewThreads : undefined
            }
          >
            {section === "files" ? (
              !serverRow(post) ? (
                <ThreadFileList status="ready" files={[]} />
              ) : files.isError ? (
                <ThreadFileList
                  status="error"
                  onRetry={() => void files.refetch()}
                />
              ) : files.data ? (
                <ThreadFileList
                  status="ready"
                  files={files.data.files}
                  onOpenFile={(file) => {
                    const match = files.data.files.find((row) => row === file);
                    if (match)
                      p.navigate(
                        {
                          kind: "project-files",
                          id: JSON.stringify({
                            projectId: match.projectId,
                            path: match.path,
                          }),
                          title: match.path.split("/").at(-1),
                        },
                        { element: "file" },
                      );
                  }}
                />
              ) : (
                <ThreadFileList status="loading" />
              )
            ) : section === "replies" ? (
              listing
            ) : section === "shares" ? (
              shares.error ? (
                <LoadErrorLine
                  className={cn(threadPaddingX[threadSize], "text-destructive")}
                  message="Couldn't load shares."
                  error={shares.error}
                  onRetry={() => void shares.refetch()}
                />
              ) : !shares.data ? (
                <ThreadRowSkeletons size={threadSize} count={3} />
              ) : (
                <ShareRows
                  p={p}
                  post={post}
                  rows={shares.data}
                  size={threadSize}
                />
              )
            ) : issues.error && !issues.nextPageError ? (
              <LoadErrorLine
                className={cn(threadPaddingX[threadSize], "text-destructive")}
                message="Couldn't load issues."
                error={issues.error}
                onRetry={() => void issues.refresh()}
              />
            ) : !issues.data ? (
              <ThreadRowSkeletons size={threadSize} count={3} />
            ) : (
              <>
                <ThreadIssues
                  p={p}
                  issues={issues.data.issues}
                  members={people.data?.members ?? [p.session.member]}
                  size={threadSize}
                  isLoadingMore={issues.isLoadingMore}
                  onLoadMore={
                    issues.hasMore && !issues.nextPageError
                      ? issues.loadMore
                      : undefined
                  }
                  onOpen={(threadId) =>
                    p.navigate({ kind: "thread", id: threadId })
                  }
                  onRefresh={issues.refresh}
                />
                {issues.nextPageError && (
                  <LoadErrorLine
                    className={cn(
                      threadPaddingX[threadSize],
                      "text-destructive",
                    )}
                    message="Couldn't load more issues."
                    error={issues.error}
                    onRetry={issues.loadMore}
                  />
                )}
              </>
            )}
          </ThreadScreen>
        ) : dm ? (
          <DmScreen
            conversation={dm}
            size={threadSize}
            header={dmHeader}
            composer={composer}
            content={
              page.isPending
                ? { state: "loading" }
                : rows.length === 0 &&
                    !pending.data?.some(
                      (r) => r.channelId === room.id && r.state !== "synced",
                    )
                  ? { state: "empty" }
                  : { state: "ready", threads: listing, onShowNewThreads }
            }
          />
        ) : room.type === "file" && p.renderFileChannel ? (
          p.renderFileChannel({ listing, composer, onShowNewThreads })
        ) : isDataChannel(room.type) && p.renderDataChannel ? (
          p.renderDataChannel({
            listing,
            composer,
            onShowNewThreads,
            state: dataChannelState,
            room,
            tableTarget: channel.data?.tableTarget,
          })
        ) : (
          <ChannelScreen
            header={header}
            composer={composer}
            onShowNewThreads={onShowNewThreads}
          >
            {waitingForChannel ||
            (isIPad() &&
              !listingItems.length &&
              !pendingAgentAnswers.length &&
              (page.isPending || (showActivity && activity.isPending))) ? (
              <ThreadRowSkeletons size={threadSize} count={3} />
            ) : (
              listing
            )}
          </ChannelScreen>
        )}
      </MeetingReader>
      {detailsOpen && channel.data && !channel.error && (
        <ChannelDetails
          session={p.session}
          command={p.command}
          room={channel.data}
          onOpenChange={(open) => {
            setDetailsOpen(open);
            if (!open) setMain.reset();
          }}
          defaultBranch={roomProject?.defaultBranch}
          failure={
            setMain.isError
              ? failureText("Couldn't set the main channel.", setMain.error)
              : undefined
          }
          info={{
            folder: room.projectId ? room.folderPath || "/" : undefined,
            ...roomFamily,
            isMain: roomIsMain,
            createdBy: memberAuthor(channel.data.creatorId).name,
            createdAt: formatPostDate(channel.data.createdAt),
            onMoveToFolder: canMove
              ? () => {
                  setDetailsOpen(false);
                  setLifecycleDialog("move");
                }
              : undefined,
            onSetAsMain: canSetMain ? setAsMain : undefined,
            onLeave: canLeaveChannel(room) ? leave : undefined,
            onArchive: canArchive
              ? () => {
                  setDetailsOpen(false);
                  setLifecycleDialog("archive");
                }
              : undefined,
          }}
        />
      )}
      {lifecycleDialog === "move" && canMove && roomProject && (
        <MoveChannel
          session={p.session}
          command={p.command}
          room={room}
          projectName={roomProject.name}
          onOpenChange={() => setLifecycleDialog(undefined)}
        />
      )}
      {lifecycleDialog === "archive" && canArchive && (
        <ArchiveChannel
          session={p.session}
          command={p.command}
          room={room}
          onOpenChange={() => setLifecycleDialog(undefined)}
        />
      )}
      {groupDialog && room.type === "group_dm" && (
        <GroupDmDialogs
          session={p.session}
          command={p.command}
          channelId={room.id}
          dialog={groupDialog}
          onDialogChange={setGroupDialog}
        />
      )}
      {membersOpen && (
        <ChannelMembers
          session={p.session}
          command={p.command}
          room={room}
          eligibleIds={
            room.projectId
              ? new Set(
                  (project.data?.members ?? [])
                    .filter((member) => member.access === "granted")
                    .map((member) => member.userId),
                )
              : undefined
          }
          onOpenChange={setMembersOpen}
        />
      )}
      {selected && serverRow(selected.thread) && (
        <ThreadMenu
          key={selected.thread.id + selected.operation}
          {...p}
          selected={selected}
          channel={room}
          agentRunning={[...runViews.values()].some(
            ({ run }) =>
              (run.threadId === selected.thread.id ||
                run.answerId === selected.thread.id) &&
              agentActive(run.state),
          )}
          agentWaitingToSync={pendingAgentAnswers.some(
            ({ run }) => run.threadId === selected.thread.id,
          )}
          parentPrivate={
            selected.thread.id === post?.id
              ? !!root.data?.ancestors.some((t) => t.isPrivate)
              : !!post?.isPrivate
          }
          onClose={() => setSelected(null)}
        />
      )}
    </div>
  );
}
