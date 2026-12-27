import { keepPreviousData, useInfiniteQuery } from "@tanstack/react-query";
import {
  type FileActivity,
  isChannelReadPost,
} from "@work-system/protocol/channel-feed";
import {
  type ChannelEventItem,
  conversationCommands as c,
} from "@work-system/protocol/conversations";
import { issueCommands } from "@work-system/protocol/projects";
import {
  ArrowDownIcon,
  ChevronDownIcon,
  CircleAlertIcon,
  EllipsisVerticalIcon,
  FileTextIcon,
  HashIcon,
  MessageCircleIcon,
  MessagesSquareIcon,
  RotateCwIcon,
} from "lucide-react";
import {
  Fragment,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { DeleteFeedback, useMessageMenu } from "./actions";
import {
  type Channel,
  type CommandOutput,
  messageOf,
  unavailable,
} from "./api";
import { postFileIcon } from "./body";
import { channelItems, channelPages } from "./channel-pages";
import { ChannelActions, Join, useChannelMenu } from "./channels";
import { Composer } from "./composer";
import { DeliveryHost } from "./composer-delivery";
import { visibleText } from "./composer-text";
import { distinctIssues, issuePages } from "./issue-pages";
import { observe } from "./native";
import {
  firstLine,
  isDirect,
  nameOf,
  publicThreads,
  type Route,
} from "./navigation";
import { PullSummary } from "./post-data-summary";
import { IssueRow, ParentPost, Post, SharePost, usePostMenu } from "./posts";
import { channelReadCursorOf, isPostAfterReadCursor } from "./read-cursor";
import { useReadingPosition, useVisibleRead } from "./reading";
import { replyPages, visibleReplies } from "./reply-pages";
import { Empty, Header, IconButton, Loading, Page, Problem, State } from "./ui";
import {
  useApp,
  useChannels,
  useDirects,
  useProjects,
  useRead,
  useScreenState,
  useSummary,
} from "./workspace";
import "./timeline.css";

type ChannelRoute = Extract<Route, { kind: "channel" }>;
type DetailRoute = Extract<Route, { kind: "thread" }>;
type ChannelInfo = CommandOutput<typeof c.getChannel>;
type DetailInfo = CommandOutput<typeof c.getThread>;
export function NewDivider() {
  return (
    <div className="m-new" data-anchor="">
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
}: {
  options: readonly {
    value: T;
    label: string;
    count?: number;
    disabled?: boolean;
  }[];
  current: T;
  select: (next: T) => void;
  label: string;
}) {
  const strip = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const row = strip.current;
    if (!row) return;
    const mark = () => {
      const remaining = row.scrollWidth - row.clientWidth;
      row.toggleAttribute("data-more-start", row.scrollLeft > 1);
      row.toggleAttribute("data-more-end", row.scrollLeft < remaining - 1);
    };
    const reveal = () => {
      const chosen = row.querySelector<HTMLElement>('[aria-selected="true"]');
      if (chosen) {
        const left = chosen.offsetLeft - 16;
        const right =
          chosen.offsetLeft + chosen.offsetWidth + 16 - row.clientWidth;
        row.scrollLeft = Math.min(
          Math.max(row.scrollLeft, right),
          Math.max(0, left),
        );
      }
      mark();
    };
    const resize = new ResizeObserver(reveal);
    resize.observe(row);
    for (const button of row.children) resize.observe(button);
    row.addEventListener("scroll", mark, { passive: true });
    const stop = observe((event) => {
      if (event.event === "insets" && typeof event.keyboard === "number")
        row.toggleAttribute("data-keyboard", event.keyboard > 0);
    });
    reveal();
    return () => {
      resize.disconnect();
      row.removeEventListener("scroll", mark);
      stop();
    };
  }, [current, options.length]);
  return (
    <div className="m-line-tabs" aria-label={label} role="tablist" ref={strip}>
      {options.map((tab) => (
        <button
          key={tab.value}
          type="button"
          role="tab"
          disabled={tab.disabled}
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
          {!!tab.count && <span className="m-count">{tab.count}</span>}
        </button>
      ))}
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
  return (
    <button
      type="button"
      className="m-file-event"
      onClick={() => ui.go({ kind: "thread", id: activity.threadId })}
    >
      <FileTextIcon size={20} strokeWidth={1.75} aria-hidden />
      <span>
        <span>
          <b>{activity.authorName}</b> commented on <b>{activity.path}</b>
          <time dateTime={activity.postedAt}>
            {activityTime.format(new Date(activity.postedAt))}
          </time>
        </span>
        <span className="m-ellipsis">{firstLine(activity.firstLine)}</span>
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

function RelatedFile({
  file,
}: {
  file: CommandOutput<typeof c.listFiles>["files"][number];
}) {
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
      aria-description={`${file.mentionCount} ${file.mentionCount === 1 ? "mention" : "mentions"}`}
    >
      <span className="slot">
        <Icon size={20} strokeWidth={1.75} aria-hidden />
      </span>
      <span className="text">
        <span className="l1">
          <b>{name}</b>
        </span>
        <span className="l2">
          <span className="m-ellipsis">
            {file.project} · {file.path}
          </span>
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
  error,
  retry,
}: {
  thread?: boolean;
  error: unknown;
  retry: () => void;
}) {
  return (
    <div className="m-chat-state" role="alert">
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

function Conversation({
  channel,
  route,
}: {
  channel: ChannelInfo;
  route: ChannelRoute;
}) {
  const ui = useApp(),
    summary = useSummary(),
    projects = useProjects();
  const name = nameOf(channel, ui.me.member.id);
  const id = channel.id;
  const title = [
    projects.data?.projects.find((p) => p.id === channel.projectId)?.name,
    channel.folderPath,
  ]
    .filter(Boolean)
    .join(" / ");
  const discussion =
    ui.route.kind === "discussion" ? ui.route.discussion : undefined;
  const rowAnchor = discussion?.kind === "data" ? discussion.anchor : undefined;
  const ordinary = channel.type === "workspace" || channel.type === "project";
  useScreenState("timeline-channel", id);
  const [cursor] = useScreenState(
    "channel-cursor",
    channelReadCursorOf(channel),
  );
  const [start, setStart] = useScreenState<string | null | undefined>(
    "channel-start",
    route.at ??
      (channel.unread && cursor && !rowAnchor ? cursor.at : undefined),
  );
  const queries = channelPages(ui.api, channel, start);
  const dataParent = channel.type === "schema" || channel.type === "rdb";
  const mode = dataParent ? (channel.subChannelDisplay ?? "events") : undefined;
  const posts = useInfiniteQuery({
    ...queries.posts,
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
  const rows =
    denied || waiting ? [] : channelItems(posts, fileFeed ? files : undefined);
  const earlier = posts.hasNextPage || (fileFeed && files.hasNextPage);
  const later = posts.hasPreviousPage || (fileFeed && files.hasPreviousPage);
  const busy = posts.isFetching || (fileFeed && files.isFetching);
  const ready =
    posts.isSuccess &&
    !waiting &&
    !posts.isPlaceholderData &&
    !(fileFeed && files.isPlaceholderData);
  const first = rows.find((row) =>
    start && route.at
      ? row.at >= Date.parse(start)
      : row.kind === "post" &&
        !row.post.deletedAt &&
        isChannelReadPost(row.post, id) &&
        isPostAfterReadCursor(row.post, cursor),
  );
  const [firstUnread, freeze] = useScreenState<string | null | undefined>(
    "channel-divider",
    undefined,
  );
  const anchor =
    firstUnread === undefined ? first && itemId(first) : firstUnread;
  useEffect(() => {
    if (ready && firstUnread === undefined && (anchor || !later))
      freeze(anchor ?? null);
  }, [ready, firstUnread, anchor, later, freeze]);
  const lastRow = rows.at(-1);
  const last = lastRow && itemId(lastRow);
  const view = useReadingPosition(ready, last, "end", rows.length);
  const hold = useVisibleRead(
    view.el,
    { kind: "channel", id, enabled: ready && (channel.joined || !ordinary) },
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
      if (start) setStart(null);
      freeze(null);
      view.bottom();
    }
  };
  const actions = () => ui.show(name, <ChannelActions channel={channel} />);
  const canPost = channel.canPost && !channel.archived && !denied;
  const channelMenu = useChannelMenu(channel);
  const head = (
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
  const [deliveryHost, setDeliveryHost] = useState<HTMLDivElement | null>(null);
  const composer = canPost ? (
    <Composer
      channel={channel}
      discussion={discussion}
      canPost={canPost}
      visibleIds={rows.flatMap((row) =>
        row.kind === "post" ? [row.post.id] : [],
      )}
      onPending={view.bottom}
      onSent={() => move()}
    />
  ) : denied ? null : (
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
            <div className="m-jump">
              <button
                className="m-outline"
                type="button"
                onClick={() => move()}
              >
                <ArrowDownIcon size={16} />
                {later ? "Jump to latest" : "New messages"}
              </button>
            </div>
          )}
          <DeleteFeedback />
          <DeliveryHost value={deliveryHost}>{composer}</DeliveryHost>
        </>
      }
    >
      <div className="m-stream m-channel-stream">
        <ScrollingDay view={view.el} move={move} />
        {waiting && !posts.isError && <ChannelLoading />}
        {posts.isError && (
          <ChatError
            error={posts.error}
            retry={() => {
              if (posts.isFetchNextPageError) loadEarlier();
              else if (posts.isFetchPreviousPageError) loadLater();
              else void posts.refetch();
            }}
          />
        )}
        {fileFeed && files.isError && !denied && (
          <Problem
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
        {ready &&
          !rows.length &&
          !earlier &&
          !later &&
          !(fileFeed && files.isError) && (
            <div className="m-chat-state">
              {ordinary ? (
                <HashIcon size={24} strokeWidth={1.75} />
              ) : (
                <MessagesSquareIcon size={24} strokeWidth={1.75} />
              )}
              <strong>
                {ordinary ? "No threads yet" : "No messages yet."}
              </strong>
              {canPost && ordinary && (
                <span>Start the first thread in # {name}.</span>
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
              {key === anchor &&
                (route.at ? <div data-anchor="" /> : <NewDivider />)}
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
                    channel={row.post.subChannel ? undefined : channel}
                    onMarkUnread={
                      row.post.subChannel
                        ? undefined
                        : () => {
                            hold();
                            freeze(row.post.id);
                          }
                    }
                    unread={summary.data?.unreadThreadIds.includes(row.post.id)}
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
        {!denied && later && (
          <More pending={busy} label="Later messages" load={loadLater} />
        )}
        <div className="m-stream-tail" ref={setDeliveryHost} />
      </div>
    </Page>
  );
}
export function ChannelScreen({ route }: { route: ChannelRoute }) {
  const channel = useRead(c.getChannel, { channelId: route.id });
  if (channel.data && !unavailable(channel.error))
    return <Conversation key={route.id} route={route} channel={channel.data} />;
  return (
    <Page header={<Header title={route.subtitle || "Conversation"} />}>
      <div className="m-stream m-channel-stream">
        {channel.isPending ? (
          <ChannelLoading />
        ) : (
          <ChatError
            error={channel.error}
            retry={() => void channel.refetch()}
          />
        )}
      </div>
    </Page>
  );
}

function Replies({
  route,
  detail,
  channel,
}: {
  route: DetailRoute;
  detail: DetailInfo;
  channel: Channel;
}) {
  const post = detail.thread,
    threadId = post.id,
    summary = useSummary();
  const ui = useApp();
  const showIssues = !!channel.projectId && post.type !== "pr";
  const [selected, tab] = useScreenState<NonNullable<DetailRoute["section"]>>(
    "thread-section",
    route.section ?? "Replies",
  );
  const section = selected === "Issues" && !showIssues ? "Replies" : selected;
  const projects = useProjects();
  const [entry] = useScreenState("reply-entry", detail.firstUnreadReplyId);
  const [latest, setLatest] = useScreenState("latest-replies", false);
  const target = route.target ?? entry;
  const replies = useInfiniteQuery({
    ...replyPages(ui.api, threadId, latest ? null : target),
    placeholderData: keepPreviousData,
    enabled: section === "Replies",
  });
  const shares = useRead(c.listShares, { threadId }, section === "Shares");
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
  const linked = distinctIssues(issues.data?.pages);
  const list = useMemo(
    () =>
      visibleReplies(replies.data?.pages).filter(
        (row) => row.parentThreadId === threadId,
      ),
    [replies.data?.pages, threadId],
  );
  const visibleIds = useMemo(() => list.map((row) => row.id), [list]);
  const unread = useMemo(
    () => new Set(summary.data?.unreadThreadIds),
    [summary.data?.unreadThreadIds],
  );
  const last = list.at(-1)?.id;
  const seeking =
    !latest &&
    !!target &&
    target !== threadId &&
    !list.some((row) => row.id === target) &&
    replies.data?.pages[0]?.nextAfter === undefined &&
    replies.hasNextPage &&
    !replies.isError &&
    section === "Replies";
  useEffect(() => {
    if (seeking && !replies.isFetching) void replies.fetchNextPage();
  }, [seeking, replies.isFetching, replies.fetchNextPage]);
  const ready =
    section === "Replies"
      ? !seeking && replies.isSuccess && !replies.isPlaceholderData
      : true;
  const view = useReadingPosition(
    ready,
    last,
    "top",
    list.length,
    route.target,
  );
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
  // The shared reading hook restores Back and pagination. On first entry,
  // keep a linked reply clear of the pinned tabs or retain the visible original.
  const opened = useRef(false);
  useLayoutEffect(() => {
    const port = view.el.current;
    if (!ready || !port || opened.current) return;
    opened.current = true;
    if (ui.scroll.has(ui.entryId) || section !== "Replies") return;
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
    view.onScroll(port);
  }, [view, ready, section, ui.entryId, ui.scroll]);
  function showLatest() {
    tab("Replies");
    if (target) setLatest(true);
    view.bottom();
  }
  function reply() {
    tab("Replies");
    const textarea = document.querySelector<HTMLElement>(
      ".m-writing[role=textbox]",
    );
    if (textarea) textarea.focus();
    else
      requestAnimationFrame(() =>
        document
          .querySelector<HTMLElement>(".m-writing[role=textbox]")
          ?.focus(),
      );
  }
  const open = usePostMenu(post, channel, reply);
  const parent = detail.ancestors.at(-1);
  const parentIssue = useRead(
    issueCommands.get,
    { threadId: parent?.id ?? "" },
    !!parent?.isIssue && !parent.deletedAt,
  );
  const name = nameOf(channel, ui.me.member.id);
  const address = (isDirect(channel) ? "" : "# ") + name;
  const deleted = !!post.deletedAt;
  const title = useMemo(() => {
    if (deleted) return "Deleted thread";
    if (issue.isSuccess && !issue.data.isPrivate) return issue.data.identifier;
    const description = firstLine(visibleText(post.body, ui.api.origin)).trim();
    if (!description) return post.type === "pr" ? "Pull request" : "Thread";
    return Array.from(description).slice(0, 80).join("");
  }, [
    deleted,
    issue.data,
    issue.isSuccess,
    post.type,
    post.body,
    ui.api.origin,
  ]);
  const messageMenu = useMessageMenu(
    post,
    channel,
    reply,
    undefined,
    issue.isSuccess && !issue.data.isPrivate
      ? issue.data.identifier
      : undefined,
  );
  const head = (
    <Header
      menu={deleted ? undefined : messageMenu.nativeGroups}
      title={title}
      context={(parent
        ? parentIssue.isSuccess && !parentIssue.data.isPrivate
          ? [address, parentIssue.data.identifier]
          : [`Reply in ${address}`]
        : [
            projects.data?.projects.find((p) => p.id === channel.projectId)
              ?.name ??
              (!isDirect(channel) && !channel.projectId
                ? ui.me.workspace.name
                : undefined),
            address,
          ]
      )
        .filter(Boolean)
        .join(" › ")}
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
      focus={route.reply}
      visibleIds={visibleIds}
      underPullRequest={
        post.type === "pr" || detail.ancestors.some((a) => a.type === "pr")
      }
      onPending={() => {
        tab("Replies");
        view.bottom();
      }}
      channel={channel}
      onSent={showLatest}
    />
  ) : (
    <Join channel={channel} />
  );
  const mentions = files.isSuccess ? files.data.files : [];
  const fileRows =
    section === "Files" &&
    mentions.map((file) => (
      <RelatedFile key={file.projectId + file.path} file={file} />
    ));
  const directCount = Math.max(
    0,
    post.replyCount - (detail.visiblePrivateDirectReplies ?? 0),
  );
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
            <div className="m-jump">
              <button type="button" className="m-outline" onClick={showLatest}>
                <ArrowDownIcon size={16} /> New replies
              </button>
            </div>
          )}
          <DeleteFeedback />
          <DeliveryHost value={deliveryHost}>{composer}</DeliveryHost>
        </>
      }
    >
      <div className="m-stream m-thread-stream">
        {detail.ancestors.map((ancestor, index) => (
          <ParentPost
            key={ancestor.id}
            post={ancestor}
            target={detail.ancestors[index + 1]?.id ?? post.id}
          />
        ))}
        <Post
          post={post}
          root
          channel={channel}
          onReply={reply}
          issueIdentifier={
            issue.isSuccess && !issue.data.isPrivate
              ? issue.data.identifier
              : undefined
          }
          pullSummary={
            post.type === "pr" && !post.deletedAt ? (
              <PullSummary
                threadId={threadId}
                standalone={!!detail.standaloneDataPull}
              />
            ) : undefined
          }
        />
        <LineTabs
          label="Thread sections"
          options={[
            { value: "Replies", label: "Replies", count: directCount },
            { value: "Shares", label: "Shares", count: post.shareCount },
            ...(showIssues
              ? [
                  {
                    value: "Issues" as const,
                    label: "Issues",
                    count:
                      issues.isSuccess && !issues.hasNextPage
                        ? linked.length
                        : undefined,
                  },
                ]
              : []),
            { value: "Files", label: "Files", count: mentions.length },
          ]}
          current={section}
          select={tab}
        />
        <div
          id="m-thread-panel"
          role="tabpanel"
          aria-labelledby={`m-thread-tab-${section}`}
          className="m-thread-panel"
        >
          {section === "Replies" && (
            <>
              {replies.isError && (
                <Problem
                  error={replies.error}
                  retry={() => {
                    if (replies.isFetchNextPageError)
                      void replies.fetchNextPage();
                    else if (replies.isFetchPreviousPageError)
                      void replies.fetchPreviousPage();
                    else void replies.refetch();
                  }}
                />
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
                !list.length && (
                  <div className="m-chat-state">
                    <MessageCircleIcon size={24} strokeWidth={1.75} />
                    <strong>No replies yet</strong>
                  </div>
                )}
              {!unavailable(replies.error) &&
                list.map((row) => (
                  <Fragment key={row.id}>
                    {row.id === entry && <NewDivider />}
                    <div
                      data-target={
                        (!latest && ready && row.id === route.target) ||
                        undefined
                      }
                      data-skip-read={
                        row.parentThreadId !== threadId ? "" : undefined
                      }
                    >
                      <Post
                        post={row}
                        channel={channel}
                        unread={unread.has(row.id)}
                      />
                    </div>
                  </Fragment>
                ))}
              {replies.hasPreviousPage && (
                <More
                  pending={replies.isFetching}
                  label="Later replies"
                  load={laterReplies}
                />
              )}
              <div className="m-stream-tail" ref={setDeliveryHost} />
            </>
          )}
          {section === "Shares" && (
            <State
              query={shares}
              empty={!publicThreads(shares.data).length && "No shares yet."}
            >
              <ShareRows rows={publicThreads(shares.data)} />
            </State>
          )}
          {section === "Files" && (
            <State
              query={files}
              empty={!mentions.length && "No linked project files."}
            >
              {fileRows}
            </State>
          )}
          {section === "Issues" && (
            <State
              query={issues}
              empty={
                !linked.length && !issues.hasNextPage && "No linked issues."
              }
            >
              {linked.map((v) => (
                <IssueRow
                  key={v.threadId}
                  issue={v}
                  list
                  open={() => ui.go({ kind: "thread", id: v.threadId })}
                />
              ))}
              {issues.hasNextPage && (
                <More
                  pending={issues.isFetching}
                  load={() => void issues.fetchNextPage()}
                />
              )}
            </State>
          )}
        </div>
      </div>
    </Page>
  );
}

function ThreadLoading() {
  return (
    <div
      className="m-thread-stream"
      role="status"
      aria-label="Loading thread"
      aria-busy="true"
    >
      <div className="m-chat-loading m-thread-loading" aria-hidden>
        <div>
          <span />
          <span />
          <span />
          <span />
          <span />
        </div>
      </div>
      <div className="m-line-tabs" aria-hidden>
        {["Replies", "Shares", "Issues", "Files"].map((label) => (
          <button type="button" key={label} disabled>
            {label}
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

export function ThreadDetail({ route }: { route: DetailRoute }) {
  const detail = useRead(c.getThread, { threadId: route.id });
  const allowed =
    detail.data &&
    !detail.data.thread.isPrivate &&
    !detail.data.ancestors.some((t) => t.isPrivate);
  const channel = useRead(
    c.getChannel,
    { channelId: detail.data?.thread.channelId ?? "" },
    !!allowed,
  );
  if (
    allowed &&
    !unavailable(detail.error) &&
    channel.data &&
    !unavailable(channel.error)
  )
    return (
      <Replies
        key={route.id}
        route={route}
        detail={detail.data}
        channel={channel.data}
      />
    );
  return (
    <Page header={<Header title="Thread" />}>
      {detail.isError || channel.isError ? (
        <ChatError
          thread
          error={detail.error ?? channel.error}
          retry={() =>
            void (detail.isError ? detail.refetch() : channel.refetch())
          }
        />
      ) : detail.isPending || (allowed && channel.isPending) ? (
        <ThreadLoading />
      ) : (
        <State query={detail}>
          {allowed ? (
            <State query={channel} />
          ) : (
            <Empty>This conversation isn't available on mobile.</Empty>
          )}
        </State>
      )}
    </Page>
  );
}
