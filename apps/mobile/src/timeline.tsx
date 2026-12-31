import {
  keepPreviousData,
  useInfiniteQuery,
  useQueryClient,
} from "@tanstack/react-query";
import {
  channelFeedItems,
  type FileActivity,
  isChannelReadPost,
} from "@work-system/protocol/channel-feed";
import {
  type ChannelEventItem,
  conversationCommands as c,
} from "@work-system/protocol/conversations";
import { fileCommentCommands } from "@work-system/protocol/file-comments";
import { projectMediaFormat } from "@work-system/protocol/project-media";
import { fileCommands, issueCommands } from "@work-system/protocol/projects";
import {
  ArrowDownIcon,
  BotIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  CircleAlertIcon,
  EllipsisVerticalIcon,
  FileIcon,
  FileTextIcon,
  HashIcon,
  ListTodoIcon,
  LockKeyholeIcon,
  type LucideIcon,
  MessageCircleIcon,
  MessagesSquareIcon,
  PlusIcon,
  RotateCwIcon,
  SendIcon,
} from "lucide-react";
import {
  Fragment,
  type RefObject,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { useMessageMenu } from "./actions";
import {
  type Channel,
  type CommandOutput,
  messageOf,
  type Thread,
  unavailable,
} from "./api";
import { postFileIcon } from "./body";
import { channelItems, channelPages } from "./channel-pages";
import { ChannelActions, Join, useChannelMenu } from "./channels";
import { Composer } from "./composer";
import { DeliveryHost } from "./composer-delivery";
import { visibleText } from "./composer-text";
import { distinctIssues, issuePages } from "./issue-pages";
import { useMessageEdits } from "./message-edit";
import { editScrollOffset } from "./message-edit-state";
import { firstLine, nameOf, publicThreads, type Route } from "./navigation";
import { ParentIssue, useThreadPull } from "./post-issue-panel";
import { IssueRow, ParentPost, Post, SharePost, usePostMenu } from "./posts";
import { keepDraftFocus } from "./press";
import { PrivateBadge } from "./private-badge";
import { PublicationReceipt } from "./private-publication";
import { privateReplies, readableBranch, visibleTo } from "./private-threads";
import { channelReadCursorOf, isPostAfterReadCursor } from "./read-cursor";
import { useReadingPosition, useVisibleRead } from "./reading";
import { postedAt, ReplyDay, replyDay } from "./reply-day";
import { replyPages, visibleReplies } from "./reply-pages";
import { countLabel, sectionCount } from "./thread-counts";
import { loadingThread, threadContext, threadPlace } from "./thread-loading";
import {
  canSuggestIssue,
  discussionFile,
  passageLine,
  type Related,
  relatedFiles,
  sectionTop,
  tabOffset,
  threadFirstLine,
} from "./timeline-state";
import { SpeakerNotice, useTranscriptActions } from "./transcription-dialog";
import { RecordedAncestor, RecordingRoot, Topic } from "./transcription-rows";
import { PendingRecording, useProcessing } from "./transcription-status";
import {
  Avatar,
  Empty,
  Header,
  IconButton,
  Loading,
  Page,
  Problem,
  State,
} from "./ui";
import {
  useApp,
  useChannels,
  useDirects,
  usePeople,
  useProjects,
  useRead,
  useScreenState,
  useSummary,
} from "./workspace";
import "./timeline.css";

type ChannelRoute = Extract<Route, { kind: "channel" }>;
type DetailRoute = Extract<Route, { kind: "thread" }>;
type Section = NonNullable<DetailRoute["section"]>;
type ChannelInfo = CommandOutput<typeof c.getChannel>;
type DetailInfo = CommandOutput<typeof c.getThread>;
export function NewDivider({ day }: { day?: string }) {
  return (
    <div className="m-new" data-anchor="">
      {day && <span className="m-new-day">{day}</span>}
      <span>New</span>
    </div>
  );
}
export function More({
  pending,
  load,
  label = "Show more",
}: {
  pending: boolean;
  load: () => void;
  label?: string;
}) {
  return (
    <button type="button" disabled={pending} onClick={load} className="m-more">
      {pending ? "Loading…" : label}
    </button>
  );
}
export function LineTabs<T extends string>({
  options,
  current,
  select,
  label,
  disabledDescription,
  reserveCounts = false,
}: {
  options: readonly {
    value: T;
    label: string;
    count?: number | "loading";
    disabled?: boolean;
  }[];
  current: T;
  select: (next: T) => void;
  label: string;
  disabledDescription?: string;
  reserveCounts?: boolean;
}) {
  const strip = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const row = strip.current;
    if (!row) return;
    const mark = () => {
      const remaining = row.scrollWidth - row.clientWidth;
      row.toggleAttribute(
        "data-more-start",
        remaining > 1 && row.scrollLeft > 1,
      );
      row.toggleAttribute(
        "data-more-end",
        remaining > 1 && row.scrollLeft < remaining - 1,
      );
    };
    const reveal = () => {
      const chosen = row.querySelector<HTMLElement>('[aria-selected="true"]');
      if (chosen) {
        const gutter = Number.parseFloat(getComputedStyle(row).paddingLeft);
        row.scrollLeft = tabOffset(
          row.scrollLeft,
          row.clientWidth,
          chosen.offsetLeft,
          chosen.offsetWidth,
          gutter,
        );
      }
      mark();
    };
    const resize = new ResizeObserver(reveal);
    resize.observe(row);
    for (const button of row.children) resize.observe(button);
    row.addEventListener("scroll", mark, { passive: true });
    // FI-08. The row unpins for the keyboard. Clip the underline with
    // its label when the label has passed the top of the reading pane.
    const edge = new IntersectionObserver(
      ([entry]) => {
        if (!entry?.rootBounds) return;
        row.toggleAttribute(
          "data-past-label",
          entry.boundingClientRect.top < entry.rootBounds.top &&
            entry.intersectionRatio < 0.5,
        );
      },
      { root: row.closest(".m-scroll"), threshold: [0, 0.5, 1] },
    );
    edge.observe(row);
    reveal();
    return () => {
      resize.disconnect();
      edge.disconnect();
      row.removeEventListener("scroll", mark);
    };
  }, [current, options.length]);
  return (
    <div
      className="m-line-tabs"
      aria-label={label}
      aria-describedby={disabledDescription}
      role="tablist"
      ref={strip}
    >
      {options.map((tab) => (
        <button
          key={tab.value}
          type="button"
          role="tab"
          disabled={tab.disabled}
          aria-label={countLabel(tab.label, tab.count)}
          aria-busy={tab.count === "loading" || undefined}
          aria-describedby={tab.disabled ? disabledDescription : undefined}
          aria-selected={tab.value === current}
          aria-controls="m-thread-panel"
          id={`m-thread-tab-${tab.value}`}
          tabIndex={tab.value === current ? 0 : -1}
          onKeyDown={(event) => {
            const buttons = Array.from(
              strip.current?.querySelectorAll<HTMLButtonElement>(
                "button:enabled",
              ) ?? [],
            );
            const index = buttons.indexOf(event.currentTarget);
            const next = {
              ArrowRight: index + 1,
              ArrowLeft: index - 1,
              Home: 0,
              End: buttons.length - 1,
            }[event.key];
            if (next === undefined) return;
            event.preventDefault();
            const target = buttons[(next + buttons.length) % buttons.length];
            target?.focus({ preventScroll: true });
            target?.click();
          }}
          onClick={() => select(tab.value)}
        >
          {tab.label}
          {reserveCounts && (
            <span className="m-count" aria-hidden>
              {typeof tab.count === "number" ? tab.count : null}
            </span>
          )}
        </button>
      ))}
    </div>
  );
}
function ArrivalJump({ label, move }: { label: string; move: () => void }) {
  return (
    <div className="m-jump">
      <button
        type="button"
        onPointerDown={(event) => {
          if (event.isPrimary && event.button === 0) event.preventDefault();
        }}
        onMouseDown={(event) => event.preventDefault()}
        onClick={move}
      >
        <ArrowDownIcon size={18} strokeWidth={2} aria-hidden />
        {label}
      </button>
    </div>
  );
}

function Jump({
  initial,
  move,
}: {
  initial: string;
  move: (at?: string) => void;
}) {
  const ui = useApp();
  const [value, set] = useState(initial);
  return (
    <form
      className="m-form"
      onSubmit={(e) => {
        e.preventDefault();
        if (value) {
          ui.close();
          move(new Date(`${value}T00:00:00`).toISOString());
        }
      }}
    >
      <label>
        Date
        <input
          required
          type="date"
          value={value}
          onChange={(event) => set(event.target.value)}
        />
      </label>
      <div className="m-footer-actions">
        <button
          type="button"
          className="m-ghost"
          onClick={() => {
            ui.close();
            move();
          }}
        >
          Latest
        </button>
        <button className="m-primary" type="submit">
          Jump to date
        </button>
      </div>
    </form>
  );
}
function DateDivider({
  date,
  move,
}: {
  date: Date;
  move: (at?: string) => void;
}) {
  const ui = useApp();
  const initial = new Date(date.getTime() - date.getTimezoneOffset() * 60000)
    .toISOString()
    .slice(0, 10);
  return (
    <div className="m-day">
      <button
        type="button"
        onClick={() =>
          ui.show("Jump to date", <Jump initial={initial} move={move} />)
        }
      >
        <span className="m-date-label">
          {date.toDateString() === new Date().toDateString()
            ? "Today"
            : date.toLocaleDateString("en-US", {
                weekday: "long",
                month: "long",
                day: "numeric",
                ...(date.getFullYear() === new Date().getFullYear()
                  ? {}
                  : { year: "numeric" }),
              })}
          <ChevronDownIcon size={14} strokeWidth={1.75} />
        </span>
      </button>
    </div>
  );
}

// Keep the temporary date control out of the scrolling layout. Only the
// control updates as the reader moves across a day boundary.
function ScrollingDay({
  view,
  move,
}: {
  view: ReturnType<typeof useReadingPosition>["el"];
  move: (at?: string) => void;
}) {
  const [at, show] = useState<number>();
  useEffect(() => {
    const port = view.current;
    if (!port) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let frame = 0;
    const update = () => {
      frame = 0;
      const rect = port.getBoundingClientRect();
      const row = document
        .elementFromPoint(rect.left + 4, rect.top + 16)
        ?.closest<HTMLElement>("[data-day]");
      show(row?.dataset.day ? Number(row.dataset.day) : undefined);
    };
    const scroll = () => {
      clearTimeout(timer);
      if (!frame) frame = requestAnimationFrame(update);
      timer = setTimeout(() => show(undefined), 650);
    };
    port.addEventListener("scroll", scroll, { passive: true });
    return () => {
      port.removeEventListener("scroll", scroll);
      cancelAnimationFrame(frame);
      clearTimeout(timer);
    };
  }, [view]);
  return (
    <div className="m-floating-day">
      {at !== undefined && <DateDivider date={new Date(at)} move={move} />}
    </div>
  );
}

function ChannelEvent({ event }: { event: ChannelEventItem }) {
  const ui = useApp();
  return (
    <button
      className="m-event"
      type="button"
      onClick={() => ui.go({ kind: "thread", id: event.threadId })}
    >
      <small>
        {event.sourceChannelName} ·{" "}
        {event.replyCount
          ? event.replyCount + (event.replyCount === 1 ? " reply" : " replies")
          : event.authorAgent || event.authorName}
      </small>
      <span>{event.firstLine}</span>
    </button>
  );
}
const activityTime = new Intl.DateTimeFormat("en-US", {
  hour: "numeric",
  minute: "2-digit",
});
function FileEvent({ activity }: { activity: FileActivity }) {
  const ui = useApp();
  const time = activityTime.format(new Date(activity.postedAt));
  const excerpt = firstLine(visibleText(activity.firstLine, ui.api.origin));
  return (
    <button
      type="button"
      className="m-file-event"
      aria-label={`${activity.authorName} commented on ${activity.path}, ${time}: ${excerpt}`}
      onClick={() => ui.go({ kind: "thread", id: activity.threadId })}
    >
      <FileTextIcon size={20} strokeWidth={1.75} aria-hidden />
      <span>
        <span>
          <b>{activity.authorName}</b> commented on <b>{activity.path}</b>
          <time dateTime={activity.postedAt}>{time}</time>
        </span>
        <span className="m-ellipsis">{excerpt}</span>
      </span>
    </button>
  );
}

function ShareRows({ rows }: { rows: CommandOutput<typeof c.listShares> }) {
  const channels = useChannels();
  const direct = useDirects();
  const places = new Map(
    [
      ...(channels.isSuccess ? channels.data : []),
      ...(direct.isSuccess ? direct.data : []),
    ].map((ch) => [ch.id, ch]),
  );
  return rows.map((post) => (
    <SharePost key={post.id} post={post} channel={places.get(post.channelId)} />
  ));
}

function fileLocation(file: Related) {
  return [file.project, file.path].filter(Boolean).join(" · ");
}

function OriginalFile({
  file,
  channelId,
  threadId,
}: {
  file: Related;
  channelId: string;
  threadId: string;
}) {
  const ui = useApp();
  const { projectId, path } = file;
  const address = { projectId, path };
  const discussion = useRead(fileCommentCommands.get, address);
  const anchor =
    discussion.isSuccess &&
    discussion.data.channelId === channelId &&
    discussion.data.pathState !== "deleted"
      ? discussion.data.anchors.find(
          (row) => visibleTo(row, ui.me.member.id) && row.threadId === threadId,
        )?.anchor
      : undefined;
  // Reuse the reader's query only for a text quote. Never treat the stored
  // line as current after an edit, or fetch media to resolve a text anchor.
  const quote =
    anchor && "quote" in anchor && !projectMediaFormat(path)
      ? anchor
      : undefined;
  const source = useRead(fileCommands.read, address, !!quote, "files");
  const line = useMemo(() => {
    if (
      !quote ||
      !source.isSuccess ||
      source.data.path !== path ||
      source.data.encoding !== "utf8"
    )
      return;
    return passageLine(quote, source.data.content);
  }, [quote, path, source.data, source.isSuccess]);
  return (
    <button
      type="button"
      className="m-thread-file"
      onClick={() => ui.go({ kind: "file", projectId, path, line })}
    >
      <FileTextIcon size={20} strokeWidth={1.75} aria-hidden />
      <span>
        <b className="m-ellipsis">{path.split("/").at(-1)}</b>
        <small>{line ? `Opens at line ${line}` : fileLocation(file)}</small>
      </span>
      <ChevronRightIcon size={16} strokeWidth={2} aria-hidden />
    </button>
  );
}

function RelatedFile({ file }: { file: Related }) {
  const ui = useApp();
  const Icon = postFileIcon(file.path);
  const name = file.path.split("/").at(-1);
  const open = () =>
    ui.go({ kind: "file", projectId: file.projectId, path: file.path });
  return (
    <button
      type="button"
      className="f-row2"
      onClick={open}
      aria-description={
        file.mentionCount
          ? `${file.mentionCount} ${file.mentionCount === 1 ? "mention" : "mentions"}`
          : undefined
      }
    >
      <span className="slot">
        <Icon size={20} strokeWidth={1.75} aria-hidden />
      </span>
      <span className="text">
        <span className="l1">
          <b>{name}</b>
        </span>
        <span className="l2">
          <span className="m-ellipsis">{fileLocation(file)}</span>
        </span>
      </span>
    </button>
  );
}

function itemId(row: ReturnType<typeof channelItems>[number]) {
  if (row.kind === "post") return row.post.id;
  if (row.kind === "activity") return `file:${row.activity.threadId}`;
  return `event:${row.event.id}`;
}

function ChatError({
  thread,
  fill,
  error,
  retry,
}: {
  thread?: boolean;
  fill?: boolean;
  error: unknown;
  retry: () => void;
}) {
  return (
    <div className="m-chat-state" role="alert" data-fill={fill || undefined}>
      <CircleAlertIcon size={24} strokeWidth={1.75} />
      <strong>
        {thread ? "Couldn't load this thread." : "Couldn't load threads."}
      </strong>
      <span>
        {unavailable(error) ? messageOf(error) : "Can't reach the server."}
      </span>
      <button className="m-outline" type="button" onClick={retry}>
        <RotateCwIcon size={16} strokeWidth={1.75} /> Try again
      </button>
    </div>
  );
}

function ChannelLoading() {
  return (
    <div className="m-chat-loading" role="status" aria-label="Loading threads">
      {[4, 3, 3].map((lines, i) => (
        <div key={["first", "second", "third"][i]} aria-hidden="true">
          <span />
          <span />
          <span />
          {lines === 4 && <span />}
        </div>
      ))}
    </div>
  );
}

function useHistoryScroll(
  view: ReturnType<typeof useReadingPosition>,
  earlier: () => void,
  later: () => void,
) {
  const previous = useRef(0);
  return (port: HTMLDivElement) => {
    view.onScroll(port);
    const top = port.scrollTop;
    if (top < previous.current && top < 120) earlier();
    if (
      top > previous.current &&
      port.scrollHeight - port.clientHeight - top < 120
    )
      later();
    previous.current = top;
  };
}

function ChannelHeader({
  channel,
  route,
}: {
  channel: ChannelInfo;
  route: ChannelRoute;
}) {
  const ui = useApp(),
    projects = useProjects();
  const name = nameOf(channel, ui.me.member.id);
  const title = [
    projects.data?.projects.find((p) => p.id === channel.projectId)?.name,
    channel.folderPath,
  ]
    .filter(Boolean)
    .join(" / ");
  const ordinary = channel.type === "workspace" || channel.type === "project";
  const actions = () => ui.show(name, <ChannelActions channel={channel} />);
  const channelMenu = useChannelMenu(channel);
  return (
    <Header
      title={ordinary ? `# ${name}` : name}
      context={
        channel.type === "group_dm"
          ? `${channel.memberCount} people`
          : title || route.subtitle
      }
      menu={channelMenu}
      action={
        <IconButton
          icon={EllipsisVerticalIcon}
          label="Conversation menu"
          onClick={actions}
        />
      }
      onTitle={actions}
    />
  );
}

type FirstComment = {
  id?: string;
  title: string;
  database?: string;
  schema?: string;
  mentionSource?: string | null;
  receipt?: Thread;
  sent: (post: Thread) => void;
};

// Keep the same Page, delivery host and draft mounted while the first post
// gives the reader a channel. Only the timeline reads need a channel ID.
export function Conversation({
  channel,
  route,
  first,
}:
  | { channel: ChannelInfo; route: ChannelRoute; first?: never }
  | { channel?: ChannelInfo; route?: never; first: FirstComment }) {
  const ui = useApp(),
    summary = useSummary();
  const discussion =
    ui.route.kind === "discussion" ? ui.route.discussion : undefined;
  const file = discussion?.kind === "file" ? discussion.file : undefined;
  const id = channel?.id ?? first?.id ?? "";
  const rowAnchor = discussion?.kind === "data" ? discussion.anchor : undefined;
  const ordinary = channel?.type === "workspace" || channel?.type === "project";
  const [, rememberChannel] = useScreenState("timeline-channel", id);
  useLayoutEffect(() => {
    if (id) rememberChannel(id);
  }, [id, rememberChannel]);
  const [cursor] = useScreenState(
    "channel-cursor",
    channelReadCursorOf(channel),
  );
  const [start, setStart] = useScreenState<string | null | undefined>(
    "channel-start",
    route?.at ??
      (channel?.unread && cursor && !rowAnchor ? cursor.at : undefined),
  );
  const queries = channelPages(
    ui.api,
    channel ?? {
      id,
      type: file ? "file" : "table",
      projectId: file?.projectId ?? null,
    },
    start,
  );
  const dataParent = channel?.type === "schema" || channel?.type === "rdb";
  const mode = dataParent ? (channel.subChannelDisplay ?? "events") : undefined;
  const posts = useInfiniteQuery({
    ...queries.posts,
    enabled: !!id,
    ...(rowAnchor || dataParent
      ? {
          queryKey: [...queries.posts.queryKey, rowAnchor, mode] as const,
          queryFn: ({
            pageParam,
            signal,
          }: Parameters<typeof queries.posts.queryFn>[0]) => {
            const position = pageParam.after
              ? { after: pageParam.after }
              : pageParam;
            return ui.api.call(
              c.listThreads,
              {
                channelId: id,
                limit: 36,
                ...position,
                subChannels: mode,
                row_anchor: rowAnchor,
              },
              signal,
            );
          },
        }
      : {}),
    placeholderData: (old, query) =>
      query?.queryKey[2] === id &&
      query.queryKey[3] === queries.posts.queryKey[3] &&
      query.queryKey[7] === mode
        ? old
        : undefined,
  });
  const fileFeed = queries.files.enabled;
  const files = useInfiniteQuery({
    ...queries.files,
    placeholderData: keepPreviousData,
  });
  const waiting = posts.isPending || (fileFeed && files.isPending);
  const denied = unavailable(posts.error);
  const receipt = waiting && first?.receipt;
  const rows =
    !id || denied
      ? []
      : receipt
        ? channelFeedItems([receipt], [], false, false)
        : waiting
          ? []
          : channelItems(posts, fileFeed ? files : undefined);
  const unreadThreads = useMemo(
    () => new Set(summary.data?.unreadThreadIds),
    [summary.data?.unreadThreadIds],
  );
  const earlier = posts.hasNextPage || (fileFeed && files.hasNextPage);
  const later = posts.hasPreviousPage || (fileFeed && files.hasPreviousPage);
  const fileError = fileFeed && files.isError && !denied;
  const emptyStream = !rows.length && (denied || (!earlier && !later));
  const busy = posts.isFetching || (fileFeed && files.isFetching);
  const ready =
    !!id &&
    posts.isSuccess &&
    !waiting &&
    !posts.isPlaceholderData &&
    !(fileFeed && files.isPlaceholderData);
  const dateAnchor =
    start && route?.at
      ? rows.find((row) => row.at >= Date.parse(start))
      : undefined;
  const readable: Thread[] = [];
  const visiblePosts: Thread[] = [];
  for (const row of rows) {
    if (row.kind !== "post") continue;
    visiblePosts.push(row.post);
    if (!row.post.subChannel && isChannelReadPost(row.post, id))
      readable.push(row.post);
  }
  const [firstUnread, freeze] = useScreenState<string | null | undefined>(
    "channel-divider",
    undefined,
  );
  const anchor =
    firstUnread === undefined && !route?.at
      ? readable.find(
          (row) => !row.deletedAt && isPostAfterReadCursor(row, cursor),
        )?.id
      : firstUnread;
  const lastRow = rows.at(-1);
  const last = lastRow && itemId(lastRow);
  const view = useReadingPosition(
    ready || !!first,
    last,
    "end",
    ready && !later && (readable.length || !earlier) ? readable : undefined,
  );
  useLayoutEffect(() => {
    if (!ready) return;
    if (firstUnread === undefined && (anchor || !later)) freeze(anchor ?? null);
    else if (!firstUnread && view.newer) freeze(view.newer);
  }, [ready, firstUnread, anchor, later, freeze, view.newer]);
  const hold = useVisibleRead(
    view.el,
    {
      kind: "channel",
      id,
      enabled: ready && !!channel && (channel.joined || !ordinary),
    },
    last,
  );
  function loadEarlier() {
    if (busy || !earlier || denied) return;
    view.preserve();
    if (posts.hasNextPage) void posts.fetchNextPage({ cancelRefetch: false });
    if (fileFeed && files.hasNextPage)
      void files.fetchNextPage({ cancelRefetch: false });
  }
  function loadLater() {
    if (busy || !later || denied) return;
    if (posts.hasPreviousPage)
      void posts.fetchPreviousPage({ cancelRefetch: false });
    if (fileFeed && files.hasPreviousPage)
      void files.fetchPreviousPage({ cancelRefetch: false });
  }
  const onScroll = useHistoryScroll(view, loadEarlier, loadLater);
  const move = (at?: string) => {
    if (at && !discussion) ui.go({ kind: "channel", id, at }, true);
    else if (at) {
      setStart(at);
      freeze(undefined);
    } else {
      // A send at the end stays on this query. Jumping across a gap keeps
      // the current rows until the fresh window is available.
      if (start && later) setStart(null);
      view.bottom();
    }
  };
  useProcessing(visiblePosts, id);
  const canPost =
    !denied && (channel ? channel.canPost && !channel.archived : !!first);
  const edits = useMessageEdits(view.el, canPost, (key) => {
    const match = rows.find(
      (row) => row.kind === "post" && row.post.id === key,
    );
    return match?.kind === "post" ? match.post : undefined;
  });
  const head = first ? (
    <FirstHeader first={first} projectId={file?.projectId} denied={denied} />
  ) : (
    <ChannelHeader channel={channel} route={route} />
  );
  const [deliveryHost, setDeliveryHost] = useState<HTMLDivElement | null>(null);
  const composer = canPost ? (
    <Composer
      channel={channel}
      discussion={discussion}
      firstSource={first?.title}
      mentionSource={first?.mentionSource}
      edits={edits}
      canPost={canPost}
      visiblePosts={visiblePosts}
      onPending={view.bottom}
      onSent={(post) => {
        first?.sent(post);
        if (!edits.editing && view.following()) move();
      }}
    />
  ) : denied || !channel ? null : (
    <Join channel={channel} />
  );
  return (
    <Page
      className="m-timeline"
      header={head}
      scrollRef={view.el}
      customScroll
      onScroll={onScroll}
      footer={
        <>
          {(view.newer || later) && (
            <ArrivalJump
              label={later ? "Jump to latest" : "New messages"}
              move={() => move()}
            />
          )}
          <DeliveryHost value={deliveryHost}>{composer}</DeliveryHost>
        </>
      }
    >
      <div
        className="m-stream m-channel-stream"
        data-first={first ? "" : undefined}
      >
        <ScrollingDay view={view.el} move={move} />
        {first && !id && (
          <div className="m-chat-state m-first-comment" role="status" data-fill>
            <strong>No comments yet</strong>
            <span>Start the first thread.</span>
          </div>
        )}
        {id && waiting && !receipt && !posts.isError && <ChannelLoading />}
        {posts.isError && (
          <ChatError
            fill={emptyStream && !fileError}
            error={posts.error}
            retry={() => {
              if (posts.isFetchNextPageError) loadEarlier();
              else if (posts.isFetchPreviousPageError) loadLater();
              else void posts.refetch();
            }}
          />
        )}
        {fileError && (
          <Problem
            fill={emptyStream && !posts.isError && !waiting}
            error={files.error}
            retry={() => {
              if (files.isFetchNextPageError) loadEarlier();
              else if (files.isFetchPreviousPageError) loadLater();
              else void files.refetch();
            }}
          />
        )}
        {!denied && earlier && (
          <More pending={busy} label="Earlier messages" load={loadEarlier} />
        )}
        {ready && channel && emptyStream && !fileError && (
          <div className="m-chat-state" data-fill>
            {ordinary ? (
              !channel.joined && <HashIcon size={24} strokeWidth={1.75} />
            ) : (
              <MessagesSquareIcon size={24} strokeWidth={1.75} />
            )}
            <strong>{ordinary ? "No threads yet" : "No messages yet."}</strong>
            {canPost && ordinary && (
              <span>
                {channel.joined
                  ? "Start the first thread."
                  : `Start the first thread in # ${channel.name}.`}
              </span>
            )}
          </div>
        )}
        {rows.map((row, index) => {
          const prior = rows[index - 1],
            date = new Date(row.at);
          const key = itemId(row);
          const day =
            !prior || date.toDateString() !== new Date(prior.at).toDateString();
          return (
            <Fragment key={key}>
              {day && <DateDivider date={date} move={move} />}
              {row === dateAnchor && <div data-anchor="" />}
              {key === anchor && <NewDivider />}
              {row.kind === "post" ? (
                <div
                  data-day={row.at}
                  data-child-channel={row.post.subChannel ? "" : undefined}
                  data-skip-read={
                    !isChannelReadPost(row.post, id) ? "" : undefined
                  }
                >
                  <Post
                    post={row.post}
                    edits={canPost ? edits : undefined}
                    channel={row.post.subChannel ? undefined : channel}
                    onMarkUnread={
                      row.post.subChannel
                        ? undefined
                        : () => {
                            hold();
                            freeze(row.post.id);
                          }
                    }
                    unread={unreadThreads.has(row.post.id)}
                  />
                </div>
              ) : (
                <div data-day={row.at} data-post={key} data-skip-read="">
                  {row.kind === "activity" ? (
                    <FileEvent activity={row.activity} />
                  ) : (
                    <ChannelEvent event={row.event} />
                  )}
                </div>
              )}
            </Fragment>
          );
        })}
        {canPost && ordinary && (
          <PendingRecording channelId={id} rows={visiblePosts} move={move} />
        )}
        {!denied && later && (
          <More pending={busy} label="Later messages" load={loadLater} />
        )}
        <div className="m-stream-tail" ref={setDeliveryHost} />
      </div>
    </Page>
  );
}
function FirstHeader({
  first,
  projectId,
  denied,
}: {
  first: FirstComment;
  projectId?: string;
  denied: boolean;
}) {
  const projects = useProjects();
  const project = projects.isSuccess
    ? projects.data.projects.find((row) => row.id === projectId)
    : undefined;
  const label = projectId ? "Comments" : "Discussion";
  if (denied) return <Header title={label} />;
  const location = projectId
    ? project?.name
    : [first.database, first.schema].filter(Boolean).join(" / ");
  return (
    <Header
      title={first.title}
      context={location ? `${label} · ${location}` : label}
    />
  );
}

export function ChannelScreen({
  route,
  postingAllowed = true,
}: {
  route: ChannelRoute;
  postingAllowed?: boolean;
}) {
  const channel = useRead(c.getChannel, { channelId: route.id });
  if (channel.data && !unavailable(channel.error))
    return (
      <Conversation
        key={route.id}
        route={route}
        channel={
          postingAllowed ? channel.data : { ...channel.data, canPost: false }
        }
      />
    );
  return (
    <Page
      customScroll
      header={<Header title={route.subtitle || "Conversation"} />}
    >
      <div className="m-stream m-channel-stream">
        {channel.isPending ? (
          <ChannelLoading />
        ) : (
          <ChatError
            fill
            error={channel.error}
            retry={() => void channel.refetch()}
          />
        )}
      </div>
    </Page>
  );
}

// The iPhone parent quote has no surrounding day divider. Keep the date
// with its time and the existing public issue action below the excerpt.
function ParentQuote({ post, target }: { post: Thread; target: string }) {
  const ui = useApp();
  const { people } = usePeople();
  const linked = useRead(
    issueCommands.get,
    { threadId: post.id },
    !!post.isIssue && !post.deletedAt,
  );
  if (!visibleTo(post, ui.me.member.id)) return null;
  const when = post.publishedAt ?? post.createdAt;
  const date = new Date(when);
  const member = post.authorId ? people.get(post.authorId) : undefined;
  const name =
    post.authorAgent ||
    post.githubAuthor?.login ||
    member?.name ||
    "Former member";
  const open = () => ui.go({ kind: "thread", id: post.id, target }, true);
  return (
    <div className="m-parent-post" data-skip-read="">
      <button className="m-parent-link" type="button" onClick={open}>
        {post.authorAgent ? (
          <span className="f-avatar s32" aria-hidden>
            <BotIcon size={16} strokeWidth={1.75} />
          </span>
        ) : (
          <Avatar name={name} url={member?.avatar} size={32} />
        )}
        <span>
          <span className="m-parent-name">
            <strong>{name}</strong>
            <time dateTime={when}>
              {date.toDateString() !== new Date().toDateString() &&
                `${date.toLocaleDateString("en-US", { month: "short", day: "numeric" })}, `}
              {activityTime.format(date)}
            </time>
            {post.isPrivate && <PrivateBadge />}
          </span>
          <span className="m-parent-excerpt">
            {post.deletedAt
              ? "Message deleted"
              : firstLine(visibleText(post.body, ui.api.origin))}
          </span>
        </span>
      </button>
      {post.isIssue &&
        !post.deletedAt &&
        linked.isSuccess &&
        linked.data.threadId === post.id && (
          <ParentIssue issue={linked.data} open={open} />
        )}
    </div>
  );
}

function ThreadEmpty({
  icon: Icon,
  title,
  hint,
}: {
  icon: LucideIcon;
  title: string;
  hint?: string;
}) {
  return (
    <div className="m-chat-state">
      <Icon size={24} strokeWidth={1.75} aria-hidden />
      <strong>{title}</strong>
      {hint && <span>{hint}</span>}
    </div>
  );
}

// Measure the original after layout, including a saved label or a wrapped
// byline. Scrolling only compares offsets and updates the header on a crossing.
function useOriginalInView(
  scroll: RefObject<HTMLDivElement | null>,
  enabled: boolean,
) {
  const [past, setPast] = useState(false);
  useLayoutEffect(() => {
    const port = scroll.current;
    const root = port?.querySelector<HTMLElement>(".m-post[data-root]");
    const body = root?.querySelector<HTMLElement>(".m-post-content .m-body");
    if (!enabled || !port || !root || !body) return;
    let boundary = 0;
    let previous: boolean | undefined;
    const update = () => {
      const hidden = port.scrollTop >= boundary;
      if (hidden !== previous) setPast(hidden);
      previous = hidden;
    };
    const measure = () => {
      const box = body.getBoundingClientRect();
      boundary =
        box.top -
        port.getBoundingClientRect().top +
        port.scrollTop +
        Math.min(
          box.height,
          Number.parseFloat(getComputedStyle(body).lineHeight),
        );
      update();
    };
    const resize = new ResizeObserver(measure);
    resize.observe(root);
    resize.observe(port);
    measure();
    port.addEventListener("scroll", update, { passive: true });
    return () => {
      resize.disconnect();
      port.removeEventListener("scroll", update);
    };
  }, [enabled, scroll]);
  return enabled && !past;
}

function Replies({
  route,
  detail,
  channel,
  size,
}: {
  route: DetailRoute;
  detail: DetailInfo;
  channel: Channel;
  size: ReturnType<typeof threadSize>;
}) {
  const post = detail.thread,
    threadId = post.id,
    summary = useSummary();
  const ui = useApp();
  useProcessing([post]);
  const recording = post.transcription;
  const meeting =
    recording?.status === "ready" && !recording.turn && !post.deletedAt;
  const { jump, reveal, receipt } = useTranscriptActions();
  const ios = ui.api.platform === "ios";
  const fullSections = ios || size !== "compact";
  const wideOriginal = size === "regular" || (!ios && size === "large");
  const Ancestor = ios ? ParentQuote : ParentPost;
  const showIssues = !!channel.projectId && post.type !== "pr";
  const [selected, tab] = useScreenState<Section>(
    "thread-section",
    route.section ?? "Replies",
  );
  const section = selected === "Issues" && !showIssues ? "Replies" : selected;
  const [offsets, saveOffsets] = useScreenState<
    Partial<Record<Section, number>>
  >("thread-offsets", {});
  const restore = useRef<number | "end" | undefined>(undefined);
  const projects = useProjects();
  const projectName = projects.isSuccess
    ? projects.data.projects.find((project) => project.id === channel.projectId)
        ?.name
    : undefined;
  const sourceFile = discussionFile(channel, projectName);
  const [entry] = useScreenState("reply-entry", detail.firstUnreadReplyId);
  const [divider, setDivider] = useScreenState("reply-divider", entry);
  const [latest, setLatest] = useScreenState("latest-replies", false);
  const openRecording = meeting && !route.reply && !route.target;
  const target = route.target ?? (openRecording ? undefined : entry);
  const replies = useInfiniteQuery({
    ...replyPages(ui.api, threadId, latest ? null : target),
    placeholderData: keepPreviousData,
    enabled: section === "Replies",
  });
  // shareCount includes destinations the viewer cannot open. Resolve the
  // accessible list alongside the other tabs, even before selecting Shares.
  const shares = useRead(c.listShares, { threadId }, !post.isPrivate);
  const issues = useInfiniteQuery({
    ...issuePages(
      (input, signal) => ui.api.call(issueCommands.list, input, signal),
      { ancestorId: threadId },
      [],
    ),
    enabled: showIssues,
  });
  const files = useRead(c.listFiles, { threadId });
  const issue = useRead(issueCommands.get, { threadId }, !!post.isIssue);
  const linked = useMemo(
    () => distinctIssues(issues.data?.pages),
    [issues.data?.pages],
  );
  const shared = publicThreads(shares.data);
  const {
    direct,
    count: privateCount,
    loaded,
  } = useMemo(
    () =>
      privateReplies(
        detail,
        visibleReplies(replies.data?.pages),
        ui.me.member.id,
      ),
    [detail, replies.data?.pages, ui.me.member.id],
  );
  const [disclosed, disclose] = useScreenState<boolean | undefined>(
    "private-open",
    undefined,
  );
  const expanded =
    !post.isPrivate &&
    (disclosed ??
      direct.some((row) => row.isPrivate && row.id === route.target));
  const list = useMemo(
    () =>
      post.isPrivate || expanded
        ? direct
        : direct.filter((row) => !row.isPrivate),
    [direct, expanded, post.isPrivate],
  );
  const needsPrivatePage = expanded && loaded < privateCount;
  const foldError =
    needsPrivatePage && replies.isError && !unavailable(replies.error);
  function retryReplies() {
    if (replies.isFetchNextPageError) void replies.fetchNextPage();
    else if (replies.isFetchPreviousPageError) void replies.fetchPreviousPage();
    else void replies.refetch();
  }
  useEffect(() => {
    if (
      !needsPrivatePage ||
      section !== "Replies" ||
      replies.isFetching ||
      replies.isError ||
      replies.isPlaceholderData
    )
      return;
    if (replies.hasNextPage)
      void replies.fetchNextPage({ cancelRefetch: false });
    else if (replies.hasPreviousPage)
      void replies.fetchPreviousPage({ cancelRefetch: false });
  }, [
    needsPrivatePage,
    section,
    replies.isFetching,
    replies.isError,
    replies.isPlaceholderData,
    replies.hasNextPage,
    replies.hasPreviousPage,
    replies.fetchNextPage,
    replies.fetchPreviousPage,
  ]);
  const unread = useMemo(
    () => new Set(summary.data?.unreadThreadIds),
    [summary.data?.unreadThreadIds],
  );
  const last = list.at(-1)?.id;
  const seeking =
    !latest &&
    !!target &&
    target !== threadId &&
    !direct.some((row) => row.id === target) &&
    replies.data?.pages[0]?.nextAfter === undefined &&
    replies.hasNextPage &&
    !replies.isError &&
    section === "Replies";
  useEffect(() => {
    if (seeking && !replies.isFetching) void replies.fetchNextPage();
  }, [seeking, replies.isFetching, replies.fetchNextPage]);
  const reading = section === "Replies";
  const panel =
    section === "Shares" ? shares : section === "Files" ? files : issues;
  const ready = reading
    ? !seeking && replies.isSuccess && !replies.isPlaceholderData
    : (post.isPrivate && section === "Shares") || !panel.isPending;
  const view = useReadingPosition(
    ready,
    reading ? last : undefined,
    reading && openRecording && jump?.rootId !== threadId ? "recording" : "top",
    ready && reading && !replies.hasPreviousPage ? list : undefined,
    reading ? route.target : undefined,
  );
  useLayoutEffect(() => {
    if (reading && !divider && view.newer) setDivider(view.newer);
  }, [reading, divider, view.newer, setDivider]);
  useVisibleRead(
    view.el,
    {
      kind: "thread",
      id: threadId,
      enabled: ready && section === "Replies",
      keys: detail.detailNoticeKeys,
    },
    last,
  );
  function earlierReplies() {
    if (!replies.hasNextPage || replies.isFetching || section !== "Replies")
      return;
    view.preserve();
    void replies.fetchNextPage({ cancelRefetch: false });
  }
  function laterReplies() {
    if (!replies.hasPreviousPage || replies.isFetching || section !== "Replies")
      return;
    void replies.fetchPreviousPage({ cancelRefetch: false });
  }
  const onScroll = useHistoryScroll(view, earlierReplies, laterReplies);
  function select(next: Section, end = false) {
    if (next === section) {
      if (end) view.bottom();
      return;
    }
    const port = view.el.current;
    if (port) {
      const strip = port.querySelector<HTMLElement>('[role="tablist"]');
      const top = Math.max(0, port.scrollTop);
      // A sticky strip's offsetTop follows the scroll. Its panel always
      // starts at the original position plus the strip's natural height.
      const content = port.querySelector<HTMLElement>('[role="tabpanel"]');
      const origin = (content?.offsetTop ?? top) - (strip?.offsetHeight ?? 0);
      if (ready) saveOffsets({ ...offsets, [section]: top });
      restore.current = end ? "end" : sectionTop(offsets[next], top, origin);
    }
    tab(next);
  }
  // The reading hook handles Back and older pages. A section change has
  // its own destination, applied once its rows are present, never on push.
  const opened = useRef(false);
  useLayoutEffect(() => {
    const port = view.el.current;
    if (!port) return;
    if (restore.current !== undefined) {
      if (!ready) {
        if (restore.current === "end") view.bottom();
        return;
      }
      opened.current = true;
      if (restore.current === "end") view.bottom();
      else {
        port.scrollTop = restore.current;
        view.remember(port);
      }
      restore.current = undefined;
      return;
    }
    if (!ready || opened.current) return;
    opened.current = true;
    if (ui.scroll.has(ui.entryId) || section !== "Replies" || openRecording)
      return;
    const linked = port.querySelector<HTMLElement>("[data-target]");
    const line = port.querySelector<HTMLElement>(".m-new");
    const marker = linked ?? line;
    if (!marker) return;
    const top =
      marker.getBoundingClientRect().top -
      port.getBoundingClientRect().top +
      port.scrollTop;
    port.scrollTop = linked
      ? top - port.clientHeight * 0.38
      : top > port.clientHeight - 120
        ? top - 96
        : 0;
    view.remember(port);
  }, [view, ready, section, ui.entryId, ui.scroll, openRecording]);
  // Undo and the reply composer are siblings of the scrollport. Keep only
  // the corrected post in view as the keyboard closes and its byline reflows.
  useLayoutEffect(() => {
    const port = view.el.current;
    if (
      !port ||
      !receipt ||
      receipt.entryId !== ui.entryId ||
      receipt.undo.rootId !== recording?.rootId
    )
      return;
    const row = port.querySelector<HTMLElement>(
      `article[data-post="${CSS.escape(receipt.threadId)}"]`,
    );
    if (!row) return;
    const tabs = row.closest(".m-thread-panel")?.previousElementSibling;
    const stop = new AbortController();
    const adjust = () => {
      if (stop.signal.aborted || !row.isConnected || !row.offsetHeight) return;
      const bounds = port.getBoundingClientRect();
      const style = tabs && getComputedStyle(tabs);
      const inset =
        tabs && style?.position === "sticky"
          ? tabs.getBoundingClientRect().height +
            (Number.parseFloat(style.top) || 0)
          : 0;
      const delta = editScrollOffset(
        row.getBoundingClientRect(),
        bounds.top + inset,
        bounds.bottom,
      );
      if (Math.abs(delta) < 0.5) return;
      port.scrollTop += delta;
      view.remember(port);
    };
    adjust();
    const resize = new ResizeObserver(adjust);
    resize.observe(port);
    resize.observe(row);
    if (tabs) resize.observe(tabs);
    if (port.firstElementChild) resize.observe(port.firstElementChild);
    const release = () => {
      stop.abort();
      resize.disconnect();
    };
    for (const type of ["pointerdown", "touchmove", "wheel", "keydown"])
      port.parentElement?.addEventListener(type, release, {
        capture: true,
        passive: true,
        signal: stop.signal,
      });
    return release;
  }, [receipt, recording?.rootId, ui.entryId, view.el, view.remember]);
  function showLatest() {
    if (target && replies.hasPreviousPage) setLatest(true);
    select("Replies", true);
  }
  const edits = useMessageEdits(
    view.el,
    channel.canPost && !channel.archived && !post.deletedAt,
    (id) => (id === post.id ? post : list.find((row) => row.id === id)),
    unavailable(replies.error) ? post.id : undefined,
  );
  function reply() {
    edits.pause();
    select("Replies");
    const textarea = document.querySelector<HTMLElement>(
      ".m-compose:not([data-edit]) .m-writing[role=textbox]",
    );
    if (textarea) textarea.focus();
    else
      requestAnimationFrame(() =>
        document
          .querySelector<HTMLElement>(
            ".m-compose:not([data-edit]) .m-writing[role=textbox]",
          )
          ?.focus(),
      );
  }
  const open = usePostMenu(post, channel, reply, undefined, edits.begin);
  const parent = detail.ancestors.at(-1);
  const parentIssue = useRead(
    issueCommands.get,
    { threadId: parent?.id ?? "" },
    !!parent?.isIssue && !parent.deletedAt,
  );
  const address = threadPlace(channel, ui.me.member.id);
  const deleted = !!post.deletedAt;
  const underPullRequest =
    post.type === "pr" || detail.ancestors.some((a) => a.type === "pr");
  const plainOriginal =
    wideOriginal &&
    !deleted &&
    !post.isIssue &&
    post.type === "thread" &&
    !post.parentThreadId &&
    !parent;
  const originalVisible = useOriginalInView(
    view.el,
    plainOriginal && !recording,
  );
  const identifier =
    post.isIssue &&
    issue.isSuccess &&
    issue.data.threadId === threadId &&
    issue.data.projectId === channel.projectId
      ? issue.data.identifier
      : undefined;
  const pullSummary = useThreadPull(
    post,
    channel.projectId,
    !!detail.standaloneDataPull,
  );
  const title = useMemo(() => {
    if (deleted) return "Deleted thread";
    if (recording) return "Thread";
    if (post.type === "pr") return pullSummary?.pull?.name ?? "Pull request";
    if (identifier) return identifier;
    if (originalVisible || post.isIssue) return "Thread";
    if (plainOriginal) return threadFirstLine(post.body, ui.api.origin);
    const visible = visibleText(post.body, ui.api.origin).trim();
    const description = visible ? firstLine(visible) : "";
    if (!description) return "Thread";
    return Array.from(description).slice(0, 80).join("");
  }, [
    deleted,
    recording,
    pullSummary?.pull?.name,
    identifier,
    originalVisible,
    plainOriginal,
    post.isIssue,
    post.type,
    post.body,
    ui.api.origin,
  ]);
  const messageMenu = useMessageMenu(
    post,
    channel,
    reply,
    undefined,
    identifier,
    edits.begin,
  );
  const head = (
    <Header
      menu={
        deleted || recording?.status === "ready"
          ? undefined
          : messageMenu.nativeGroups
      }
      menuTitle={post.isPrivate ? "Private" : undefined}
      title={title}
      context={
        parent && !recording
          ? parentIssue.isSuccess
            ? [address, parentIssue.data.identifier].filter(Boolean).join(" › ")
            : `Reply in ${address}`
          : threadContext(
              channel,
              projectName,
              ui.me.member.id,
              ui.me.workspace.name,
            )
      }
      onTitle={() => ui.go({ kind: "channel", id: channel.id })}
      action={
        !deleted && (
          <IconButton
            label="Thread menu"
            icon={EllipsisVerticalIcon}
            onClick={open}
          />
        )
      }
    />
  );
  const [deliveryHost, setDeliveryHost] = useState<HTMLDivElement | null>(null);
  const composer = deleted ? (
    <div className="m-deleted-notice">You can't reply to a deleted thread.</div>
  ) : channel.canPost && !channel.archived ? (
    <Composer
      parent={post}
      edits={edits}
      focus={route.reply}
      visiblePosts={direct}
      previousReplyAt={postedAt(list.at(-1) ?? post)}
      underPullRequest={underPullRequest}
      onPending={(privatePost) => {
        if (privatePost && !post.isPrivate) disclose(true);
        showLatest();
      }}
      channel={channel}
      onSent={(sent) => {
        if (sent.isPrivate && !post.isPrivate) disclose(true);
        // A delayed acknowledgement can arrive while reading another
        // section or after scrolling back through older replies.
        if (!reading || edits.editing) return;
        if (view.following()) showLatest();
      }}
    />
  ) : (
    <Join channel={channel} />
  );
  const mentions = relatedFiles(
    sourceFile,
    files.isSuccess ? files.data.files : [],
  );

  // Reply pages and their parent refresh independently. The count on the
  // active tab must include the same visible replies as the disclosure,
  // even when the new reply arrived before the refreshed parent.
  const directCount = Math.max(
    post.replyCount,
    direct.length - loaded + privateCount,
  );
  const topics = meeting ? list.filter((item) => item.transcription?.turn) : [];
  const nestedCount = topics.reduce((sum, item) => sum + item.replyCount, 0);
  useLayoutEffect(() => {
    if (!meeting || jump?.rootId !== threadId) return;
    if (section !== "Replies") {
      tab("Replies");
      return;
    }
    if (ready && !list.some((row) => row.id === jump.parentId)) {
      if (route.target !== jump.parentId)
        ui.go({ kind: "thread", id: threadId, target: jump.parentId }, true);
      else {
        ui.go({ kind: "thread", id: jump.threadId });
        reveal(undefined);
      }
    }
  }, [
    meeting,
    jump,
    threadId,
    section,
    tab,
    ready,
    list,
    route.target,
    ui,
    reveal,
  ]);
  const noShares = !shared.length && !post.shareCount;
  const noIssues = !linked.length && !issues.hasNextPage;
  const showIssueState = wideOriginal;
  return (
    <Page
      header={head}
      className="m-timeline"
      scrollRef={view.el}
      customScroll
      onScroll={onScroll}
      footer={
        <>
          {view.newer && section === "Replies" && (
            <ArrivalJump label="New replies" move={showLatest} />
          )}
          <SpeakerNotice rootId={recording?.rootId} />
          <PublicationReceipt key={post.id} post={post} />
          <DeliveryHost value={deliveryHost}>{composer}</DeliveryHost>
        </>
      }
    >
      <div
        data-transcript={recording ? "" : undefined}
        className="m-stream m-thread-stream"
        data-file-thread={sourceFile && !deleted ? "" : undefined}
      >
        {detail.ancestors.map((ancestor, index) =>
          ancestor.transcription && !ancestor.deletedAt ? (
            <RecordedAncestor
              key={ancestor.id}
              post={ancestor}
              target={detail.ancestors[index + 1]?.id ?? post.id}
            />
          ) : (
            <Ancestor
              key={ancestor.id}
              post={ancestor}
              target={detail.ancestors[index + 1]?.id ?? post.id}
            />
          ),
        )}
        <Post
          post={post}
          edits={edits}
          root
          channel={channel}
          location={
            sourceFile && !deleted ? (
              <OriginalFile
                file={sourceFile}
                channelId={channel.id}
                threadId={threadId}
              />
            ) : undefined
          }
          onReply={reply}
          issueIdentifier={identifier}
          pullSummary={pullSummary}
        />
        <div className="m-thread-tabs">
          <LineTabs
            label="Thread sections"
            reserveCounts
            options={[
              {
                value: "Replies",
                label: "Replies",
                count: directCount + nestedCount,
              },
              {
                value: "Shares",
                label: "Shares",
                count: post.isPrivate
                  ? 0
                  : sectionCount(shares.status, shared.length),
              },
              ...(showIssues
                ? [
                    {
                      value: "Issues" as const,
                      label: "Issues",
                      count: sectionCount(
                        issues.status,
                        linked.length,
                        issues.hasNextPage,
                        ui.me.supportsDiscussionScope
                          ? post.linkCounts?.issues
                          : undefined,
                      ),
                    },
                  ]
                : []),
              {
                value: "Files",
                label: "Files",
                count: sectionCount(files.status, mentions.length),
              },
            ]}
            current={section}
            select={select}
          />
        </div>
        <div
          id="m-thread-panel"
          role="tabpanel"
          aria-labelledby={`m-thread-tab-${section}`}
          className="m-thread-panel"
          data-full={fullSections || undefined}
        >
          {section === "Replies" && (
            <>
              {privateCount > 0 && !unavailable(replies.error) && (
                <div
                  className="private-fold"
                  onPointerDownCapture={keepDraftFocus}
                  onMouseDownCapture={keepDraftFocus}
                >
                  <button
                    type="button"
                    className="fold-toggle"
                    aria-expanded={expanded}
                    onClick={() => disclose(!expanded)}
                  >
                    <LockKeyholeIcon size={15} aria-hidden />
                    {privateCount} private{" "}
                    {privateCount === 1 ? "thread" : "threads"}
                    <ChevronRightIcon size={18} aria-hidden />
                  </button>
                  {foldError && (
                    <div className="fold-error" role="alert">
                      <CircleAlertIcon size={16} aria-hidden />
                      Couldn’t load private replies.
                      <button type="button" onClick={retryReplies}>
                        <RotateCwIcon size={15} aria-hidden />
                        Try again
                      </button>
                    </div>
                  )}
                </div>
              )}
              {replies.isError && !foldError && (
                <Problem error={replies.error} retry={retryReplies} />
              )}
              {(seeking || replies.isPending) && (
                <Loading label="Loading replies…" />
              )}
              {!seeking && replies.hasNextPage && (
                <More
                  pending={replies.isFetching}
                  label="Earlier replies"
                  load={earlierReplies}
                />
              )}
              {replies.isSuccess &&
                !replies.hasNextPage &&
                !replies.hasPreviousPage &&
                !privateCount &&
                !list.length && (
                  <ThreadEmpty
                    icon={MessageCircleIcon}
                    title="No replies yet"
                  />
                )}
              {!unavailable(replies.error) && meeting && (
                <>
                  {topics.map((head, index) => (
                    <Topic
                      key={head.id}
                      head={head}
                      number={index + 1}
                      render={(item) => (
                        <Post
                          post={item}
                          channel={channel}
                          unread={unread.has(item.id)}
                        />
                      )}
                    />
                  ))}
                  {list.some((item) => !item.transcription?.turn) && (
                    <div className="tx-later">Later replies</div>
                  )}
                </>
              )}
              {!unavailable(replies.error) &&
                list.map((row, index) =>
                  meeting && row.transcription?.turn ? null : (
                    <Fragment key={row.id}>
                      {row.id === divider ? (
                        <NewDivider
                          day={replyDay(
                            postedAt(list[index - 1] ?? post),
                            postedAt(row),
                          )}
                        />
                      ) : (
                        <ReplyDay
                          previous={postedAt(list[index - 1] ?? post)}
                          current={postedAt(row)}
                        />
                      )}
                      <div
                        data-target={
                          (!latest && ready && row.id === route.target) ||
                          undefined
                        }
                        data-skip-read={
                          row.isPrivate || row.parentThreadId !== threadId
                            ? ""
                            : undefined
                        }
                      >
                        <Post
                          post={row}
                          edits={deleted ? undefined : edits}
                          channel={channel}
                          unread={unread.has(row.id)}
                        />
                      </div>
                    </Fragment>
                  ),
                )}
              {replies.hasPreviousPage && (
                <More
                  pending={replies.isFetching}
                  label="Later replies"
                  load={laterReplies}
                />
              )}
            </>
          )}
          {section === "Shares" && post.isPrivate && (
            <div className="private-blocked">
              <LockKeyholeIcon size={19} aria-hidden />
              Make this thread public to share it.
            </div>
          )}
          {section === "Shares" && !post.isPrivate && (
            <State
              query={shares}
              empty={!fullSections && noShares && "No shares yet."}
            >
              {fullSections && noShares && (
                <ThreadEmpty icon={SendIcon} title="Not shared yet" />
              )}
              <ShareRows rows={shared} />
              {post.shareCount > shared.length && (
                <p className="m-thread-note">
                  Shared in channels you can't view.
                </p>
              )}
            </State>
          )}
          {section === "Files" && (
            <State
              query={files}
              empty={
                !fullSections && !mentions.length && "No linked project files."
              }
            >
              {fullSections && !mentions.length && (
                <ThreadEmpty icon={FileIcon} title="No related files" />
              )}
              {mentions.map((file) => (
                <RelatedFile
                  key={JSON.stringify([file.projectId, file.path])}
                  file={file}
                />
              ))}
            </State>
          )}
          {section === "Issues" && (
            <State
              query={issues}
              empty={!showIssueState && noIssues && "No linked issues."}
            >
              {showIssueState && noIssues && (
                <ThreadEmpty
                  icon={ListTodoIcon}
                  title={post.isIssue ? "No sub-issues yet" : "No issues yet"}
                  hint={
                    canSuggestIssue(channel, post, underPullRequest) &&
                    !edits.editing
                      ? "Start a reply and turn on Issue to create one"
                      : undefined
                  }
                />
              )}
              {linked.map((v) => (
                <Fragment key={v.threadId}>
                  {v.isPrivate && (
                    <div className="private-issue">
                      <PrivateBadge />
                    </div>
                  )}
                  <IssueRow
                    issue={v}
                    list
                    open={() => ui.go({ kind: "thread", id: v.threadId })}
                  />
                </Fragment>
              ))}
              {issues.hasNextPage && (
                <More
                  pending={issues.isFetching}
                  load={() => void issues.fetchNextPage()}
                />
              )}
            </State>
          )}
          {/* Keep one portal target for interrupted sends, even across section switches. */}
          <div
            className="m-stream-tail"
            hidden={!reading}
            ref={setDeliveryHost}
          />
        </div>
      </div>
    </Page>
  );
}

function WaitingForThread() {
  return (
    <div className="m-compose m-thread-wait" aria-hidden>
      <div className="m-compose-card">
        <PlusIcon size={22} strokeWidth={1.9} />
        <span className="m-ellipsis">Reply…</span>
      </div>
    </div>
  );
}

function IssueSkeleton() {
  return (
    <div className="m-loading-issue">
      <span />
      <span />
      <div className="m-loading-chips">
        <i />
        <i />
        <i />
        <i />
      </div>
      <div className="m-loading-pull">
        <span />
        <span />
      </div>
    </div>
  );
}

function ThreadLoading({
  expanded,
  source,
}: {
  expanded: boolean;
  source?: ReturnType<typeof loadingThread>;
}) {
  const tabs =
    source?.showIssues === false
      ? ["Replies", "Shares", "Files"]
      : ["Replies", "Shares", "Issues", "Files"];
  return (
    <div
      className="m-thread-stream"
      data-loading-original={expanded || undefined}
      role="status"
      aria-label="Loading thread"
      aria-busy="true"
    >
      <div className="m-chat-loading m-thread-loading" aria-hidden>
        <div>
          <span />
          <span />
          <span />
          {expanded ? (
            <>
              {source?.issue && <IssueSkeleton />}
              <div className="m-loading-reactions">
                <i />
                <i />
                <i />
              </div>
            </>
          ) : (
            <>
              <span />
              <span />
            </>
          )}
        </div>
      </div>
      <div className="m-line-tabs" role="tablist" aria-hidden>
        {tabs.map((label) => (
          <button
            type="button"
            key={label}
            role="tab"
            disabled
            aria-selected={label === "Replies"}
          >
            {label}
            <span className="m-count" aria-hidden />
          </button>
        ))}
      </div>
      <div className="m-chat-loading m-thread-loading" aria-hidden>
        <div>
          <span />
          <span />
          <span />
        </div>
        <div>
          <span />
          <span />
        </div>
      </div>
    </div>
  );
}

function watchThreadWidth(changed: () => void) {
  window.addEventListener("resize", changed);
  return () => window.removeEventListener("resize", changed);
}

function threadSize() {
  if (window.innerWidth < 360) return "compact";
  return Number.parseFloat(
    getComputedStyle(document.documentElement).fontSize,
  ) >= 32
    ? "large"
    : "regular";
}

export function ThreadDetail({ route }: { route: DetailRoute }) {
  const ui = useApp();
  const cache = useQueryClient();
  const size = useSyncExternalStore(watchThreadWidth, threadSize);
  const detail = useRead(c.getThread, { threadId: route.id }, !!route.id);
  const allowed =
    detail.data &&
    detail.data.thread.id === route.id &&
    !!detail.data.thread.channelId &&
    !unavailable(detail.error) &&
    readableBranch(detail.data, ui.me.member.id);
  const channel = useRead(
    c.getChannel,
    { channelId: detail.data?.thread.channelId ?? "" },
    !!allowed,
  );
  if (
    allowed &&
    channel.data &&
    channel.data.id === detail.data.thread.channelId &&
    !unavailable(channel.error)
  )
    return (
      <RecordingRoot.Provider
        value={detail.data.ancestors[0] ?? detail.data.thread}
      >
        <Replies
          key={route.id}
          route={route}
          size={size}
          detail={detail.data}
          channel={channel.data}
        />
      </RecordingRoot.Provider>
    );
  const waiting =
    !!route.id &&
    !detail.isError &&
    !channel.isError &&
    (detail.isPending || (!!allowed && channel.isPending));
  if (
    unavailable(detail.error) ||
    unavailable(channel.error) ||
    (detail.data && !allowed)
  ) {
    return (
      <Page header={<Header title="Thread" />}>
        <div
          role="alert"
          className="private-blocked private-unavailable"
          data-fill
        >
          <LockKeyholeIcon size={19} aria-hidden />
          <span>Private conversation</span>
        </div>
      </Page>
    );
  }
  const expanded = waiting && size !== "compact";
  const source = expanded
    ? loadingThread(cache, route.id, detail.data?.thread)
    : undefined;
  // A placeholder must never save its zero offset over a pending target
  // or the reading position of a thread restored from the back stack.
  return (
    <Page
      customScroll
      header={
        <Header
          title={source?.identifier ?? "Thread"}
          context={
            source?.channel &&
            threadContext(
              source.channel,
              source.project,
              ui.me.member.id,
              ui.me.workspace.name,
            )
          }
          action={
            expanded && (
              <IconButton
                label="Thread menu"
                icon={EllipsisVerticalIcon}
                disabled
              />
            )
          }
        />
      }
      footer={
        waiting &&
        (!source?.channel ||
          (source.channel.canPost && !source.channel.archived)) ? (
          <WaitingForThread />
        ) : undefined
      }
    >
      {detail.isError || channel.isError ? (
        <ChatError
          thread
          fill
          error={detail.error ?? channel.error}
          retry={() =>
            void (detail.isError ? detail.refetch() : channel.refetch())
          }
        />
      ) : waiting ? (
        <ThreadLoading expanded={expanded} source={source} />
      ) : (
        <Empty fill>This conversation isn't available on mobile.</Empty>
      )}
    </Page>
  );
}
