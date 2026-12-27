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
  FileIcon,
  HashIcon,
  MessagesSquareIcon,
  RotateCwIcon,
} from "lucide-react";
import { Fragment, useEffect, useRef, useState } from "react";
import { useMessageMenu } from "./actions";
import {
  type Channel,
  type CommandOutput,
  messageOf,
  unavailable,
} from "./api";
import { channelItems, channelPages } from "./channel-pages";
import { ChannelActions, Join, useChannelMenu } from "./channels";
import { Composer } from "./composer";
import { distinctIssues, issuePages } from "./issue-pages";
import {
  firstLine,
  isDirect,
  nameOf,
  publicThreads,
  type Route,
} from "./navigation";
import { PullSummary } from "./post-issue";
import { IssueRow, Post, usePostMenu } from "./posts";
import { channelReadCursorOf, isPostAfterReadCursor } from "./read-cursor";
import { useReadingPosition, useVisibleRead } from "./reading";
import { replyPages, visibleReplies } from "./reply-pages";
import {
  Count,
  Empty,
  Group,
  Header,
  IconButton,
  Loading,
  Page,
  Problem,
  Row,
  State,
} from "./ui";
import {
  useApp,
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
  return (
    <nav className="m-line-tabs" aria-label={label}>
      {options.map((tab) => (
        <button
          key={tab.value}
          type="button"
          disabled={tab.disabled}
          aria-current={tab.value === current ? "page" : undefined}
          onClick={() => select(tab.value)}
        >
          {tab.label}
          {tab.count !== undefined && <Count value={tab.count} />}
        </button>
      ))}
    </nav>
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
function FileEvent({ activity }: { activity: FileActivity }) {
  const ui = useApp();
  return (
    <button
      type="button"
      className="m-event"
      onClick={() => ui.go({ kind: "thread", id: activity.threadId })}
    >
      <small>
        {activity.authorName} · {activity.path}
      </small>
      <span>{firstLine(activity.firstLine)}</span>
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
          {composer}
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
  const [section, tab] = useScreenState<NonNullable<DetailRoute["section"]>>(
    "thread-section",
    route.section ?? "Replies",
  );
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
    enabled: !!channel.projectId,
  });
  const files = useRead(c.listFiles, { threadId });
  const issue = useRead(issueCommands.get, { threadId }, !!post.isIssue);
  const linked = distinctIssues(issues.data?.pages);
  const list = visibleReplies(replies.data?.pages).filter(
    (row) => row.parentThreadId === threadId,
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
  function showLatest() {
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
  const parent = detail.ancestors.filter((v) => !v.isPrivate).at(-1);
  const name = nameOf(channel, ui.me.member.id);
  const messageMenu = useMessageMenu(post, channel, reply);
  const head = (
    <Header
      menu={messageMenu.nativeGroups}
      title={
        issue.data?.identifier ??
        (post.type === "pr" ? "Pull request" : "Thread")
      }
      context={[
        projects.data?.projects.find((p) => p.id === channel.projectId)?.name,
        (isDirect(channel) ? "" : "# ") + name,
      ]
        .filter(Boolean)
        .join(" › ")}
      onTitle={() => ui.go({ kind: "channel", id: channel.id })}
      action={
        <IconButton
          label="Thread menu"
          icon={EllipsisVerticalIcon}
          onClick={open}
        />
      }
    />
  );
  const composer =
    section !== "Replies" ? undefined : channel.canPost &&
      !channel.archived &&
      !post.deletedAt ? (
      <Composer
        parent={post}
        focus={route.reply}
        visibleIds={list.map((row) => row.id)}
        underPullRequest={
          post.type === "pr" || detail.ancestors.some((a) => a.type === "pr")
        }
        onPending={view.bottom}
        channel={channel}
        onSent={showLatest}
      />
    ) : (
      <Join channel={channel} />
    );
  const mentions = files.data?.files ?? [];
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
          {composer}
        </>
      }
    >
      <div className="m-stream">
        {parent && (
          <button
            className="m-parent"
            type="button"
            onClick={() =>
              ui.go({ kind: "thread", id: parent.id, target: post.id }, true)
            }
          >
            <MessagesSquareIcon size={16} />
            <span className="m-ellipsis">
              {parent.deletedAt ? "Message deleted" : firstLine(parent.body)}
            </span>
          </button>
        )}
        <Post post={post} root channel={channel} onReply={reply} />
        {post.type === "pr" && !post.deletedAt && (
          <PullSummary
            threadId={threadId}
            standalone={!!detail.standaloneDataPull}
          />
        )}
        <LineTabs
          label="Thread details"
          options={[
            { value: "Replies", label: "Replies", count: directCount },
            { value: "Shares", label: "Shares", count: post.shareCount },
            ...(channel.projectId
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
              !list.length && <Empty>No replies yet.</Empty>}
            {!unavailable(replies.error) &&
              list.map((row) => (
                <Fragment key={row.id}>
                  {row.id === entry && <NewDivider />}
                  <div
                    data-target={
                      (!latest && ready && row.id === route.target) || undefined
                    }
                    data-skip-read={
                      row.parentThreadId !== threadId ? "" : undefined
                    }
                  >
                    <Post
                      post={row}
                      channel={channel}
                      unread={summary.data?.unreadThreadIds.includes(row.id)}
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
          </>
        )}
        {section === "Shares" && (
          <State
            query={shares}
            empty={!publicThreads(shares.data).length && "No shares yet."}
          >
            {publicThreads(shares.data).map((v) => (
              <Post post={v} key={v.id} />
            ))}
          </State>
        )}
        {section === "Files" && (
          <State
            query={files}
            empty={!mentions.length && "No linked project files."}
          >
            <Group>
              {mentions.map((file) => (
                <Row
                  key={file.projectId + file.path}
                  icon={FileIcon}
                  label={file.path.split("/").at(-1)}
                  detail={`${file.project} / ${file.path}`}
                  trail={<Count value={file.mentionCount} />}
                  onClick={() =>
                    ui.go({
                      kind: "file",
                      projectId: file.projectId,
                      path: file.path,
                    })
                  }
                />
              ))}
            </Group>
          </State>
        )}
        {section === "Issues" && (
          <State
            query={issues}
            empty={!linked.length && !issues.hasNextPage && "No linked issues."}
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
    </Page>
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
