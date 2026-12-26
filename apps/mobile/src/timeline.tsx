import { useInfiniteQuery } from "@tanstack/react-query";
import {
  type ChannelEventItem,
  conversationCommands as c,
} from "@work-system/protocol/conversations";
import { issueCommands } from "@work-system/protocol/projects";
import {
  ArrowDownIcon,
  ChevronDownIcon,
  EllipsisVerticalIcon,
  FileIcon,
  GitPullRequestIcon,
  HashIcon,
  ListTodoIcon,
  MessageCircleIcon,
  MessagesSquareIcon,
} from "lucide-react";
import { Fragment, useEffect, useRef, useState } from "react";
import { useMessageMenu } from "./actions";
import {
  type Channel,
  type CommandInput,
  type CommandOutput,
  type Thread,
  unavailable,
} from "./api";
import { ChannelActions, Join, useChannelMenu } from "./channels";
import { Composer } from "./composer";
import { isDirect, nameOf, publicThreads, type Route } from "./navigation";
import { IssueRow, Post, usePostMenu } from "./posts";
import { channelReadCursorOf, isPostAfterReadCursor } from "./read-cursor";
import { useReadingPosition, useVisibleRead } from "./reading";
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
import { useApp, useProjects, useRead, useSummary } from "./workspace";
import "./timeline.css";

type ChannelRoute = Extract<Route, { kind: "channel" }>;
type DetailRoute = Extract<Route, { kind: "thread" }>;
type Position = Pick<
  CommandInput<typeof c.listThreads>,
  "before" | "after" | "around"
>;
type ChannelInfo = CommandOutput<typeof c.getChannel>;
type DetailInfo = CommandOutput<typeof c.getThread>;
type ChannelItem =
  | { at: string; id: string; post: Thread }
  | { at: string; id: string; event: ChannelEventItem };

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
        <span>
          {date.toLocaleDateString("en-US", {
            weekday: "long",
            month: "long",
            day: "numeric",
            ...(date.getFullYear() === new Date().getFullYear()
              ? {}
              : { year: "numeric" }),
          })}
          <ChevronDownIcon size={15} />
        </span>
      </button>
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
function mergePages(pages: CommandOutput<typeof c.listThreads>[]) {
  const items = new Map<string, ChannelItem>();
  for (const page of pages.slice().reverse()) {
    for (const post of publicThreads(page.threads))
      items.set(post.id, {
        at: post.publishedAt ?? post.createdAt,
        id: post.id,
        post,
      });
    for (const event of page.events ?? [])
      items.set(event.id, { at: event.postedAt, id: event.id, event });
  }
  return Array.from(items.values()).sort(
    (a, b) =>
      Date.parse(a.at) - Date.parse(b.at) ||
      Date.parse("post" in a ? a.post.createdAt : a.at) -
        Date.parse("post" in b ? b.post.createdAt : b.at) ||
      a.id.localeCompare(b.id),
  );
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
    projects = useProjects(),
    dm = isDirect(channel);
  const name = nameOf(channel, ui.me.member.id);
  const id = channel.id;
  const title = [
    projects.data?.projects.find((p) => p.id === channel.projectId)?.name,
    channel.folderPath,
  ]
    .filter(Boolean)
    .join(" / ");
  const cursor = useRef(channelReadCursorOf(channel)).current;
  const [start, setStart] = useState<string | null | undefined>(
    route.at === undefined
      ? channel.unread && cursor
        ? cursor.at
        : undefined
      : route.at,
  );
  const subChannels =
    channel.type === "project"
      ? (channel.subChannelDisplay ?? "events")
      : undefined;
  const state = useInfiniteQuery({
    queryKey: ["chat", c.listThreads.name, id, subChannels, start],
    queryFn: ({ pageParam, signal }) =>
      ui.api.call(
        c.listThreads,
        { channelId: id, limit: 36, subChannels, ...pageParam },
        signal,
      ),
    initialPageParam: (start ? { around: { at: start } } : {}) as Position,
    getNextPageParam: (page, _pages, param): Position | undefined => {
      if (param.after && !page.threads.length && !page.events?.length)
        return { around: { threadId: param.after } };
      return page.nextBefore ? { before: page.nextBefore } : undefined;
    },
    getPreviousPageParam: (page): Position | undefined =>
      page.nextAfter ? { after: page.nextAfter } : undefined,
  });
  const rows = mergePages(state.data?.pages ?? []);
  const first = rows.find((row) =>
    start && route.at
      ? Date.parse(row.at) >= Date.parse(start)
      : "post" in row &&
        !row.post.subChannel &&
        isPostAfterReadCursor(row.post, cursor),
  )?.id;
  const [firstUnread, freeze] = useState<string | null>();
  useEffect(() => {
    if (state.isSuccess && firstUnread === undefined) freeze(first ?? null);
  }, [firstUnread, first, state.isSuccess]);
  const anchor = firstUnread === undefined ? first : firstUnread;
  const last = rows.at(-1)?.id;
  const view = useReadingPosition(state.isSuccess, last, "end", rows.length);
  const hold = useVisibleRead(
    view.el,
    { kind: "channel", id, enabled: state.isSuccess && (channel.joined || dm) },
    last,
  );
  const move = (at?: string) => {
    if (at) ui.go({ kind: "channel", id, at }, true);
    else {
      setStart(null);
      freeze(null);
      view.bottom();
      if (state.hasPreviousPage) requestAnimationFrame(view.bottom);
    }
  };
  const actions = () => ui.show(name, <ChannelActions channel={channel} />);
  const canPost =
    channel.canPost &&
    !channel.archived &&
    ["workspace", "project", "dm", "self", "group_dm"].includes(channel.type);
  const channelMenu = useChannelMenu(channel);
  const head = (
    <Header
      title={name}
      context={title || route.subtitle}
      icon={dm ? undefined : HashIcon}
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
    <Composer channel={channel} onSent={() => move()} />
  ) : (
    <Join channel={channel} />
  );
  return (
    <Page
      className="m-timeline"
      header={head}
      scrollRef={view.el}
      customScroll
      onScroll={view.onScroll}
      footer={
        <>
          {(view.newer || state.hasPreviousPage) && (
            <div className="m-jump">
              <button
                className="m-outline"
                type="button"
                onClick={() => move()}
              >
                <ArrowDownIcon size={16} />
                {state.hasPreviousPage ? "Jump to latest" : "New messages"}
              </button>
            </div>
          )}
          {composer}
        </>
      }
    >
      <div className="m-stream">
        {state.isPending && <Loading />}
        {state.isError && (
          <Problem
            error={state.error}
            retry={() => (start ? move() : void state.refetch())}
          />
        )}
        {state.hasNextPage && (
          <More
            pending={state.isFetchingNextPage}
            label="Earlier messages"
            load={() => {
              view.preserve();
              void state.fetchNextPage();
            }}
          />
        )}
        {state.isSuccess && !rows.length && (
          <Empty icon={MessagesSquareIcon}>
            {canPost ? "Start the conversation." : "No messages yet."}
          </Empty>
        )}
        {!unavailable(state.error) &&
          rows.map((row, index) => {
            const date = new Date(row.at),
              prior = rows[index - 1];
            const day =
              !prior ||
              date.toDateString() !== new Date(prior.at).toDateString();
            return (
              <Fragment key={row.id}>
                {day && <DateDivider date={date} move={move} />}
                {row.id === anchor &&
                  (route.at ? <div data-anchor="" /> : <NewDivider />)}
                {"post" in row ? (
                  row.post.subChannel ? (
                    <div data-child-channel="">
                      <Post
                        post={row.post}
                        unread={summary.data?.unreadThreadIds.includes(row.id)}
                      />
                    </div>
                  ) : (
                    <Post
                      post={row.post}
                      channel={channel}
                      onMarkUnread={hold}
                      unread={summary.data?.unreadThreadIds.includes(row.id)}
                    />
                  )
                ) : (
                  <ChannelEvent event={row.event} />
                )}
              </Fragment>
            );
          })}
        {state.hasPreviousPage && (
          <More
            pending={state.isFetchingPreviousPage}
            label="Later messages"
            load={() => void state.fetchPreviousPage()}
          />
        )}
      </div>
    </Page>
  );
}
export function ChannelScreen({ route }: { route: ChannelRoute }) {
  const channel = useRead(c.getChannel, { channelId: route.id });
  if (channel.isSuccess)
    return <Conversation route={route} channel={channel.data} />;
  return (
    <Page header={<Header title={route.subtitle || "Conversation"} />}>
      <State query={channel} />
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
  const [section, tab] = useState<NonNullable<DetailRoute["section"]>>(
    route.section ?? "Replies",
  );
  const replies = useInfiniteQuery({
    queryKey: ["chat", c.listReplies.name, threadId],
    queryFn: ({ pageParam, signal }) =>
      ui.api.call(
        c.listReplies,
        { threadId, limit: 40, before: pageParam },
        signal,
      ),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (page) => page.nextBefore ?? undefined,
    enabled: section === "Replies",
  });
  const shares = useRead(c.listShares, { threadId }, section === "Shares");
  const issues = useRead(
    issueCommands.list,
    { ancestorId: threadId, limit: 500 },
    !!channel.projectId,
  );
  const files = useRead(c.listFiles, { threadId });
  const issue = useRead(issueCommands.get, { threadId }, !!post.isIssue);
  const linked = issues.data?.issues.filter((row) => !row.isPrivate) ?? [];
  const full = publicThreads(
    replies.data?.pages
      .slice()
      .reverse()
      .flatMap((page) => page.threads),
  );
  const list = Array.from(
    new Map(full.map((item) => [item.id, item])).values(),
  );
  const last = list.at(-1)?.id;
  const entry = useRef(detail.firstUnreadReplyId).current;
  const seeking =
    !!entry &&
    !list.some((row) => row.id === entry) &&
    replies.hasNextPage &&
    !replies.isError &&
    section === "Replies";
  useEffect(() => {
    if (seeking && !replies.isFetching) void replies.fetchNextPage();
  }, [seeking, replies.isFetching, replies.fetchNextPage]);
  const ready = section === "Replies" ? !seeking && replies.isSuccess : true;
  const view = useReadingPosition(ready, last, "top", list.length);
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
  function reply() {
    tab("Replies");
    const textarea = document.querySelector<HTMLTextAreaElement>(
      ".m-compose textarea",
    );
    if (textarea) textarea.focus();
    else
      requestAnimationFrame(() =>
        document
          .querySelector<HTMLTextAreaElement>(".m-compose textarea")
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
      icon={
        post.isIssue
          ? ListTodoIcon
          : post.type === "pr"
            ? GitPullRequestIcon
            : MessageCircleIcon
      }
      title={
        issue.data?.identifier ??
        (post.type === "pr" ? "Pull request" : "Thread")
      }
      context={(isDirect(channel) ? "" : "# ") + name}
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
        channel={channel}
        onSent={() => view.bottom()}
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
      onScroll={view.onScroll}
      footer={
        <>
          {view.newer && section === "Replies" && (
            <div className="m-jump">
              <button type="button" className="m-outline" onClick={view.bottom}>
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
            onClick={() => ui.go({ kind: "thread", id: parent.id }, true)}
          >
            <MessagesSquareIcon size={16} />
            <span className="m-ellipsis">
              {parent.deletedAt
                ? "Message deleted"
                : parent.body.split("\n")[0] || "Parent message"}
            </span>
          </button>
        )}
        <Post post={post} root channel={channel} onReply={reply} />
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
                    count: linked.length,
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
                retry={() => void replies.refetch()}
              />
            )}
            {(seeking || replies.isPending) && (
              <Loading label="Loading replies…" />
            )}
            {!seeking && replies.hasNextPage && (
              <More
                pending={replies.isFetchingNextPage}
                label="Earlier replies"
                load={() => {
                  view.preserve();
                  void replies.fetchNextPage();
                }}
              />
            )}
            {replies.isSuccess && !list.length && (
              <Empty>No replies yet.</Empty>
            )}
            {!unavailable(replies.error) &&
              list.map((row) => (
                <Fragment key={row.id}>
                  {row.id === entry && <NewDivider />}
                  <Post
                    post={row}
                    channel={channel}
                    unread={summary.data?.unreadThreadIds.includes(row.id)}
                  />
                </Fragment>
              ))}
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
          <State query={issues} empty={!linked.length && "No linked issues."}>
            {linked.map((v) => (
              <IssueRow
                key={v.threadId}
                issue={v}
                list
                open={() => ui.go({ kind: "thread", id: v.threadId })}
              />
            ))}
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
  if (allowed && detail.isSuccess && channel.isSuccess)
    return (
      <Replies route={route} detail={detail.data} channel={channel.data} />
    );
  return (
    <Page header={<Header title="Thread" />}>
      <State query={detail}>
        {allowed ? (
          <State query={channel} />
        ) : (
          <Empty>This conversation isn't available on mobile.</Empty>
        )}
      </State>
    </Page>
  );
}
