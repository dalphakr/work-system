import { useInfiniteQuery, useQueryClient } from "@tanstack/react-query";
import { previewText } from "@work-system/markdown/first-line";
import { conversationCommands as c } from "@work-system/protocol/conversations";
import { issueCommands, issueStatus } from "@work-system/protocol/projects";
import {
  searchCommands,
  searchDate,
  searchQueryLimit,
  searchSort,
  searchType,
  type ThreadSearchResult,
} from "@work-system/protocol/search";
import { notificationSentence } from "@work-system/ui/patterns/notifications/notification-item";
import {
  BellIcon,
  BellOffIcon,
  BookmarkIcon,
  BookmarkMinusIcon,
  BotIcon,
  CalendarIcon,
  CheckCheckIcon,
  CheckIcon,
  ChevronDownIcon,
  CircleCheckIcon,
  CircleDashedIcon,
  CircleDotIcon,
  CircleIcon,
  CircleXIcon,
  CopyIcon,
  CornerDownRightIcon,
  FolderClosedIcon,
  GitPullRequestIcon,
  GlobeIcon,
  HashIcon,
  HistoryIcon,
  LayersIcon,
  LinkIcon,
  ListTodoIcon,
  LoaderCircleIcon,
  type LucideIcon,
  MailIcon,
  MailOpenIcon,
  MessageCircleIcon,
  MessageSquareTextIcon,
  MessagesSquareIcon,
  PencilLineIcon,
  SearchIcon,
  SendIcon,
  Undo2Icon,
  UsersRoundIcon,
  XIcon,
} from "lucide-react";
import {
  Fragment,
  type ReactNode,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { Channel, FeedPost, Notice } from "./api";
import { messageOf, RequestError, refreshChat } from "./api";
import { MessagePerson } from "./channels";
import { draftKey, loadDraft } from "./drafts";
import {
  EmptyList,
  HeldRow,
  LoadError,
  MenuRow,
  Skeleton,
} from "./foundation-list";
import {
  lastPublicReply,
  locationLabel,
  newReplies,
  recentFirst,
} from "./foundation-state";
import { useAppleContext } from "./ios";
import { distinctIssues, issuePages } from "./issue-pages";
import { threadUrl } from "./links";
import { appleUI } from "./native";
import {
  firstLine,
  nameOf,
  postDate,
  type Route,
  relativeTime,
  threadEntry,
} from "./navigation";
import { IssueRow } from "./posts";
import { useHold } from "./press";
import { PrivateBadge } from "./private-badge";
import { readableBranch, visibleTo } from "./private-threads";
import {
  directoryMatcher,
  groupContext,
  hasSearchFilters,
  type SearchConditions,
  searchInput,
} from "./search-state";
import { SentFileLink } from "./sent-chips";
import { sentPreview } from "./sent-files";
import { tabOffset } from "./timeline-state";
import { spokenTime } from "./transcription";
import { SpeakerFace } from "./transcription-dialog";
import { TranscriptBadge } from "./transcription-status";
import {
  Avatar,
  Confirm,
  Empty,
  Filter,
  Header,
  Loading,
  Page,
  Problem,
  State,
  useDebounced,
} from "./ui";
import {
  useApp,
  useChannels,
  useCommand,
  useCopy,
  useDirects,
  usePeople,
  useProjects,
  useRead,
  useScreenState,
  useSummary,
  useWorkspaceConfirmation,
} from "./workspace";
import "./inbox.css";

type FilterMode = "all" | "unread";
const batch = 32;
function unique<T extends { id: string }>(rows: T[]) {
  return Array.from(new Map(rows.map((row) => [row.id, row])).values());
}
export function useMarkAll() {
  const { api, show } = useApp();
  const cache = useQueryClient();
  return useWorkspaceConfirmation(
    "readAll",
    async () => {
      await api.call(c.readAll, {});
      void refreshChat(cache);
    },
    () => show("Mark everything as read?", <MarkAll />, { dialog: true }),
  );
}

function MarkAll() {
  const task = useCommand();
  return (
    <Confirm
      description="This clears unread activity and unread conversations on all your devices."
      action="Mark all as read"
      onAccept={() => task.send(c.readAll, {})}
      pending={task.pending}
      error={task.error}
    />
  );
}
export function notificationEntry(note: Notice) {
  const dedicated =
    (note.event?.type === "mention" && note.event.origin === "edit") ||
    [
      "pr_activity",
      "review_requested",
      "issue_assigned",
      "issue_status_changed",
      "share",
    ].includes(note.type);
  return threadEntry(
    note.thread.id,
    dedicated ? null : note.thread.parentThreadId,
  );
}
const statuses = {
  in_progress: ["In progress", CircleDotIcon],
  need_review: ["Need review", GitPullRequestIcon],
  todo: ["To-do", CircleIcon],
  backlog: ["Backlog", CircleDashedIcon],
  completed: ["Completed", CircleCheckIcon],
  closed: ["Closed", CircleXIcon],
} as const;
function useReplyRooms(enabled = true) {
  const channels = useRead(c.listChannels, { joinedOnly: true }, enabled);
  const directs = useRead(c.listDirect, {}, enabled);
  return useMemo(() => {
    const rooms = new Map<string, Channel>();
    for (const channel of channels.isSuccess ? channels.data : [])
      rooms.set(channel.id, channel);
    for (const channel of directs.isSuccess ? directs.data : [])
      rooms.set(channel.id, channel);
    return rooms;
  }, [channels.data, channels.isSuccess, directs.data, directs.isSuccess]);
}

function NotificationRow({ note, room }: { note: Notice; room?: Channel }) {
  const ui = useApp(),
    read = useCommand();
  const owner = note.actor;
  const name = owner.agent
    ? `@${owner.agent}`
    : owner.github?.login || owner.name;
  const { source, visible } = useVisibleRow<HTMLButtonElement>();
  const other = useRead(
    c.getChannel,
    { channelId: note.thread.channelId },
    !room && visible && !note.thread.deletedAt,
  );
  const channel = room ?? (other.isSuccess ? other.data : undefined);
  const description = locationLabel(
    note.event ? notificationSentence(note.event) : note.detail,
  );
  const excerpt = note.issue
    ? null
    : note.pull?.title || note.excerpt || firstLine(note.thread.body);
  const time = relativeTime(note.createdAt);
  const entry = notificationEntry(note);
  const open = (reply = false) => {
    if (!note.read) read.send(c.readNotes, { ids: [note.id] }, () => {});
    ui.go({ ...entry, reply });
  };
  const mark = () =>
    read.send(note.read ? c.unreadNotes : c.readNotes, { ids: [note.id] });
  const canReply =
    channel?.canPost &&
    !channel.archived &&
    !note.thread.deletedAt &&
    ["reply", "mention", "thread_activity", "dm"].includes(
      note.event?.type ?? note.type,
    );
  const menu = [
    {
      title: note.read ? "Mark as unread" : "Mark as read",
      image: note.read ? "envelope" : "envelope.open",
      icon: note.read ? MailIcon : MailOpenIcon,
      run: mark,
    },
    {
      title: "Open thread",
      image: "text.bubble",
      icon: MessageSquareTextIcon,
      run: () => open(),
    },
    ...(canReply
      ? [
          {
            title: "Reply",
            image: "bubble.left",
            icon: MessageCircleIcon,
            run: () => open(true),
          },
        ]
      : []),
  ];
  const unfollow = note.thread.isFollowing
    ? [
        {
          title: "Unfollow thread",
          image: "bell.slash",
          icon: BellOffIcon,
          run: () => read.send(c.unfollow, { threadId: entry.id }),
        },
      ]
    : [];
  const groups = unfollow.length ? [menu, unfollow] : [menu];
  const context = useAppleContext(name, groups);
  const { toast } = ui;
  useEffect(() => {
    if (read.error) toast(messageOf(read.error));
  }, [read.error, toast]);
  const hold = useHold(() =>
    ui.show(
      `${name} ${description}, ${time}`,
      <HeldRow source={source}>
        {groups.map((group, index) => (
          <Fragment key={group[0]?.title}>
            {index > 0 && <div className="f-menu-sep" />}
            {group.map((item) => (
              <MenuRow
                key={item.title}
                icon={item.icon}
                label={item.title}
                action={() => {
                  ui.close();
                  item.run();
                }}
              />
            ))}
          </Fragment>
        ))}
      </HeldRow>,
    ),
  );
  const status = issueStatus.safeParse(note.issue?.status).data;
  const Status = status ? statuses[status][1] : null;
  return (
    <button
      type="button"
      ref={source}
      className={note.read ? "f-note-row" : "f-note-row unread"}
      {...(appleUI ? {} : hold)}
      data-apple-menu={context.token}
      onClick={() => open()}
      aria-label={`${name} ${description}, ${time}${note.read ? "" : ", unread"}`}
      aria-description={
        excerpt ??
        [
          note.issue?.identifier,
          status && statuses[status][0],
          note.issue?.title,
        ]
          .filter(Boolean)
          .join(", ")
      }
    >
      {owner.cloudAgent ? (
        <span className="f-avatar agent">
          <BotIcon aria-hidden size={20} strokeWidth={1.75} />
        </span>
      ) : (
        <Avatar name={name} size={40} url={owner.avatar} />
      )}
      <span className="txt">
        <span className="sentence">
          <span>
            <b>{name}</b> {description.replaceAll("# ", "#\u00a0")}
          </span>
          <time>{time}</time>
          {note.thread.isPrivate && <PrivateBadge />}
          {!note.read && <i className="f-dot" aria-hidden />}
        </span>
        {excerpt && <span className="excerpt">{excerpt}</span>}
        {note.issue && (
          <span className="issue-line">
            {Status && <Status size={16} aria-hidden />}
            <span className="id">{note.issue.identifier}</span>
            <span className="t">{note.issue.title}</span>
          </span>
        )}
      </span>
    </button>
  );
}

function NextPage({
  query,
  label,
}: {
  query: {
    hasNextPage: boolean;
    isFetching: boolean;
    isFetchNextPageError: boolean;
    fetchNextPage: () => Promise<unknown>;
  };
  label: string;
}) {
  const { connection } = useApp();
  const sentinel = useRef<HTMLDivElement>(null);
  const { hasNextPage, isFetching, isFetchNextPageError, fetchNextPage } =
    query;
  useEffect(() => {
    const el = sentinel.current;
    if (
      !el ||
      !hasNextPage ||
      isFetching ||
      isFetchNextPageError ||
      connection !== "online"
    )
      return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          observer.disconnect();
          void fetchNextPage();
        }
      },
      { root: el.closest(".m-scroll"), rootMargin: "180px" },
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [
    hasNextPage,
    isFetching,
    isFetchNextPageError,
    connection,
    fetchNextPage,
  ]);
  if (!hasNextPage || connection === "offline") return null;
  return (
    <div className="f-more" ref={sentinel}>
      {isFetchNextPageError ? (
        <button
          type="button"
          className="f-btn outlined"
          onClick={() => void fetchNextPage()}
        >
          Try again
        </button>
      ) : isFetching ? (
        <>
          <LoaderCircleIcon size={16} className="spin" aria-hidden />
          {label}
        </>
      ) : null}
    </div>
  );
}
export function Activity() {
  const ui = useApp(),
    summary = useSummary();
  const [filter, set] = useScreenState<FilterMode>("filter", "all");
  const rooms = useReplyRooms();
  const list = useInfiniteQuery({
    queryKey: ["notes", c.notifications.name, filter],
    initialPageParam: undefined as { at: string; id: string } | undefined,
    queryFn: ({ pageParam, signal }) =>
      ui.api.call(
        c.notifications,
        { filter, limit: batch, before: pageParam },
        signal,
      ),
    getNextPageParam: (rows) => {
      const last = rows.at(-1);
      return last && rows.length === batch
        ? { at: last.createdAt, id: last.id }
        : undefined;
    },
  });
  const rows = unique(list.data?.pages.flat() ?? []).filter(
    (n) =>
      visibleTo(n.thread, ui.me.member.id) && n.event?.type !== "agent_run",
  );
  return (
    <Page
      header={
        <div className="f-title">
          <h1>Activity</h1>
          <fieldset className="f-seg" aria-label="Show">
            <button
              type="button"
              aria-pressed={filter === "all"}
              onClick={() => set("all")}
            >
              All
            </button>
            <button
              type="button"
              aria-pressed={filter === "unread"}
              onClick={() => set("unread")}
            >
              Unread
              {summary.data?.notifications
                ? ` ${summary.data.notifications > 99 ? "99+" : summary.data.notifications}`
                : ""}
            </button>
          </fieldset>
        </div>
      }
    >
      <section aria-label="Activity">
        {list.isPending ? (
          <Skeleton
            lead="avatar"
            widths={[180, 150, 200, 140]}
            label="Loading activity"
          />
        ) : list.isError &&
          !list.isFetchNextPageError &&
          (!list.data || ui.connection !== "offline") ? (
          <LoadError
            fill
            title="Couldn’t load activity."
            error={list.error}
            retry={list.refetch}
          />
        ) : (
          <>
            {rows.map((note) => (
              <NotificationRow
                note={note}
                room={rooms.get(note.thread.channelId)}
                key={note.id}
              />
            ))}
            {!rows.length &&
              !list.hasNextPage &&
              (filter === "unread" ? (
                <EmptyList
                  fill
                  icon={CheckCheckIcon}
                  title="You’re all caught up"
                  action={
                    <button
                      className="f-btn outlined"
                      type="button"
                      onClick={() => set("all")}
                    >
                      Show all activity
                    </button>
                  }
                >
                  New mentions, replies and assignments show up here.
                </EmptyList>
              ) : (
                <Empty fill icon={BellIcon}>
                  No notifications yet.
                </Empty>
              ))}
            <NextPage label="Loading earlier activity" query={list} />
          </>
        )}
      </section>
    </Page>
  );
}

/** Only hydrate missing metadata near the viewport, never the entire history. */
function useVisibleRow<T extends HTMLElement>() {
  const source = useRef<T>(null);
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    const row = source.current;
    if (!row) return;
    const observer = new IntersectionObserver(
      (entries) => setVisible(entries.some((entry) => entry.isIntersecting)),
      { root: row.closest(".m-scroll"), rootMargin: "96px" },
    );
    observer.observe(row);
    return () => observer.disconnect();
  }, []);
  return { source, visible };
}

function ReplyTime({ post, visible }: { post: FeedPost; visible: boolean }) {
  const latest = useRead(
    c.listReplies,
    { threadId: post.id, limit: 1 },
    visible && post.lastReplyAt === undefined,
  );
  const row = latest.isSuccess
    ? lastPublicReply(post.id, latest.data.threads)
    : undefined;
  const iso =
    post.lastReplyAt === undefined
      ? row && row.type !== "activity"
        ? (row.publishedAt ?? row.createdAt)
        : null
      : post.lastReplyAt;
  if (!iso) return null;
  const label = relativeTime(iso);
  return label ? (
    <time className="last" dateTime={iso}>
      {label === "Now" ? "Just now" : `Last ${label}`}
    </time>
  ) : null;
}

function FeedRow({
  post,
  feed,
  people,
  room,
}: {
  post: FeedPost;
  feed: "Threads" | "Sent" | "Later";
  people: ReturnType<typeof usePeople>["people"];
  room?: Channel;
}) {
  const ui = useApp(),
    task = useCommand(),
    copy = useCopy(),
    cache = useQueryClient();
  const sent = feed === "Sent",
    later = feed === "Later";
  const { source, visible } = useVisibleRow<HTMLElement>();
  const other = useRead(
    c.getChannel,
    { channelId: post.channelId },
    feed === "Threads" && !room && visible && !post.deletedAt,
  );
  const channel = room ?? (other.isSuccess ? other.data : undefined);
  const canReply =
    feed === "Threads" &&
    !post.deletedAt &&
    channel?.canPost &&
    !channel.archived;
  const fresh = feed === "Threads" ? newReplies(post) : 0;
  const location = locationLabel(post.location);
  const entry = threadEntry(
    post.id,
    feed === "Threads" ? null : post.parentThreadId,
  );
  const speaker = post.transcription?.turn?.speaker;
  const member = post.authorId ? people.get(post.authorId) : null;
  const name = post.authorAgent
    ? `@${post.authorAgent}`
    : speaker?.name ||
      post.githubAuthor?.login ||
      member?.name ||
      "Former member";
  const time = post.transcription?.turn
    ? spokenTime(post.transcription, post.transcription.turn.startMs)
    : postDate(post.publishedAt ?? post.createdAt);
  const threadId = post.id;
  const saved = useMemo(
    () =>
      feed === "Threads"
        ? loadDraft(draftKey(ui.api.origin, ui.me, post.channelId, threadId))
        : undefined,
    [feed, post.channelId, threadId, ui.api.origin, ui.me],
  );
  const draft =
    saved && (saved.body.trim() || saved.files.length)
      ? firstLine(saved.body)
      : "";
  const preview = useMemo(() => {
    if (sent && !post.deletedAt)
      return sentPreview(post.body, post.attachmentStates);
    return {
      body: post.deletedAt ? "Deleted message" : previewText(post.body),
      files: [],
    };
  }, [sent, post.body, post.deletedAt, post.attachmentStates]);
  const body = preview.body;
  const hasFiles = preview.files.length > 0;
  const files =
    sent || post.deletedAt
      ? 0
      : post.attachmentStates?.filter((a) => a.status === "ready").length;
  const attachmentText = files
    ? `${files} attachment${files === 1 ? "" : "s"}`
    : "";
  const open = () => ui.go(entry);
  const reply = () => ui.go({ ...entry, reply: true });
  const completed = post.savedState === "completed";
  const toggle = () =>
    task.send(c.complete, { threadId, completed: !completed }, () => {});
  const read = () =>
    task.run(async () => {
      const [detail, page] = await Promise.all([
        ui.api.call(c.getThread, { threadId }),
        ui.api.call(c.listReplies, { threadId, limit: 40 }),
      ]);
      if (!readableBranch(detail, ui.me.member.id)) return;
      const last = lastPublicReply(threadId, page.threads);
      await ui.api.call(c.readThread, {
        threadId,
        lastVisibleReplyId: last?.id ?? null,
        detailNoticeKeys: detail.detailNoticeKeys ?? [],
      });
      void refreshChat(cache);
    });
  const menu = [
    [
      {
        title: "Open thread",
        image: "text.bubble",
        icon: MessageSquareTextIcon,
        run: open,
      },
      ...(canReply
        ? [
            {
              title: draft ? "Continue draft" : "Reply",
              image: "bubble.left",
              icon: MessageCircleIcon,
              run: reply,
            },
          ]
        : []),
    ],
    feed === "Threads"
      ? [
          ...(post.unread
            ? [
                {
                  title: "Mark as read",
                  image: "envelope.open",
                  icon: MailOpenIcon,
                  run: read,
                },
              ]
            : []),
          ...(!post.deletedAt || post.savedState
            ? [
                {
                  title: post.savedState
                    ? "Remove from Later"
                    : "Save for later",
                  image: "bookmark",
                  icon: BookmarkIcon,
                  run: () =>
                    task.send(post.savedState ? c.unsave : c.save, {
                      threadId,
                    }),
                },
              ]
            : []),
          ...(post.isFollowing
            ? [
                {
                  title: "Unfollow thread",
                  image: "bell.slash",
                  icon: BellOffIcon,
                  run: () => task.send(c.unfollow, { threadId }),
                },
              ]
            : []),
        ]
      : later
        ? [
            {
              title: completed ? "Move back to saved" : "Mark as completed",
              image: "checkmark.circle",
              icon: completed ? Undo2Icon : CircleCheckIcon,
              run: toggle,
            },
            {
              title: "Remove from Later",
              image: "bookmark.slash",
              icon: BookmarkMinusIcon,
              run: () => task.send(c.unsave, { threadId }),
            },
          ]
        : [],
    [
      {
        title: "Copy link",
        image: "link",
        icon: LinkIcon,
        run: () => copy(threadUrl(ui.api.origin, threadId)),
      },
    ],
  ];
  const apple = useAppleContext(name, menu);
  const hold = useHold(
    () =>
      ui.show(
        `${name} in ${location}, ${time}`,
        <HeldRow source={source}>
          {menu.map(
            (group) =>
              group.length > 0 && (
                <Fragment key={group[0]?.title}>
                  {group !== menu[0] && <div className="f-menu-sep" />}
                  {group.map((item) => (
                    <MenuRow
                      key={item.title}
                      icon={item.icon}
                      label={item.title}
                      action={() => {
                        ui.close();
                        item.run();
                      }}
                    />
                  ))}
                </Fragment>
              ),
          )}
        </HeldRow>,
      ),
    ".reply-btn,.reply-draft,.done-btn",
  );
  const where = (
    <span className="where">
      <span>{location}</span>
      {sent ? <time>{time}</time> : post.unread && <i className="f-dot" />}
      {sent && post.isPrivate && <PrivateBadge />}
    </span>
  );
  const label = `${post.isPrivate ? "Private, " : ""}${sent ? "You" : name} in ${location}, ${time}${!sent && post.unread ? ", unread" : ""}`;
  const text = (
    <>
      {post.parentThreadId && post.parentFirstLine && (
        <span className="parent">
          <CornerDownRightIcon size={14} aria-hidden />
          <span>Reply to “{post.parentFirstLine}”</span>
        </span>
      )}
      {(body || !hasFiles) && <span className="body">{body}</span>}
    </>
  );
  const item = (
    <>
      {!hasFiles && text}
      {post.isIssue && !sent && !post.deletedAt && (
        <FeedIssue id={post.id} visible={visible} />
      )}
      {(post.replyCount > 0 || sent || later || (canReply && !draft)) && (
        <span className="replies">
          {post.replyCount > 0 ? (
            <>
              <span className="stack">
                {post.replyAuthors?.slice(0, 3).map((author) => {
                  if (author.speaker)
                    return (
                      <SpeakerFace
                        key={author.speaker.id}
                        speaker={author.speaker}
                        url={people.get(author.speaker.memberId ?? "")?.avatar}
                        size={20}
                      />
                    );
                  const person = author.authorId
                    ? people.get(author.authorId)
                    : undefined;
                  const key =
                    author.authorCloudAgent?.id ??
                    author.authorAgent ??
                    author.githubAuthor?.login ??
                    author.authorId;
                  return author.authorAgent ? (
                    <span key={key} className="f-avatar agent s20">
                      <BotIcon size={12} aria-hidden />
                    </span>
                  ) : (
                    <Avatar
                      key={key}
                      name={author.githubAuthor?.login ?? person?.name ?? ""}
                      url={person?.avatar}
                      size={20}
                    />
                  );
                })}
              </span>
              <span>
                {post.replyCount} {post.replyCount === 1 ? "reply" : "replies"}
              </span>
              {fresh > 0 && <span className="new">{fresh} new</span>}
              <ReplyTime post={post} visible={visible} />
            </>
          ) : sent ? (
            <span className="quiet">No replies yet</span>
          ) : null}
          {canReply && !draft && (
            <button
              className="reply-btn"
              type="button"
              aria-label={`Reply to ${name}`}
              onClick={(e) => {
                e.stopPropagation();
                reply();
              }}
            >
              <MessageCircleIcon size={16} aria-hidden /> Reply
            </button>
          )}
          {later && post.savedState && (
            <button
              type="button"
              className="done-btn"
              disabled={task.pending}
              aria-label={completed ? "Move back to saved" : "Complete"}
              aria-description={body}
              onClick={(e) => {
                e.stopPropagation();
                toggle();
              }}
            >
              {completed ? (
                <>
                  <Undo2Icon size={16} aria-hidden /> Move back
                </>
              ) : (
                <>
                  <CircleCheckIcon size={16} aria-hidden /> Complete
                </>
              )}
            </button>
          )}
        </span>
      )}
      {draft && canReply && (
        <button
          type="button"
          className="reply-draft"
          aria-label={`Continue your draft reply: ${draft}`}
          onClick={(e) => {
            e.stopPropagation();
            reply();
          }}
        >
          <PencilLineIcon size={16} aria-hidden />
          <b>Draft</b>
          <span>{draft}</span>
        </button>
      )}
    </>
  );
  return (
    <>
      <article
        ref={source}
        className={`f-post${sent ? " sent" : ""}`}
        data-apple-menu={apple.token}
        {...(appleUI ? {} : hold)}
      >
        {hasFiles ? (
          <SentFileLink
            files={preview.files}
            visible={visible}
            label={label}
            body={body}
            open={open}
          >
            {where}
            {text}
          </SentFileLink>
        ) : (
          <button
            className="feed-link"
            type="button"
            aria-label={label}
            aria-description={[body, attachmentText].filter(Boolean).join(", ")}
            onClick={open}
          >
            {where}
          </button>
        )}
        {sent ? (
          item
        ) : (
          <div className="grid">
            {speaker ? (
              <SpeakerFace
                speaker={speaker}
                url={people.get(speaker.memberId ?? "")?.avatar}
                size={40}
              />
            ) : post.authorAgent ? (
              <span className="f-avatar agent">
                <BotIcon size={20} aria-hidden />
              </span>
            ) : (
              <Avatar name={name} size={40} url={member?.avatar} />
            )}
            <div className="col">
              <span className="nameline">
                <b>{name}</b>
                <time>{time}</time>
                {post.transcription && <TranscriptBadge />}
                {post.isPrivate && <PrivateBadge />}
              </span>
              {item}
            </div>
          </div>
        )}
      </article>
      <Problem error={task.error} />
    </>
  );
}
function FeedIssue({ id, visible }: { id: string; visible: boolean }) {
  const issue = useRead(issueCommands.get, { threadId: id }, visible);
  if (!issue.isSuccess) return null;
  return (
    <span className="issue-chip">
      <ListTodoIcon size={16} aria-hidden />
      <span className="id">{issue.data.identifier}</span>
      <span className="t">{issue.data.title}</span>
    </span>
  );
}
type Continuation = {
  offset: number;
  before?: { postedAt: string; id: string };
};
export function Feed({ feed }: { feed: "Threads" | "Sent" | "Later" }) {
  const ui = useApp();
  const rooms = useReplyRooms(feed === "Threads");
  const [filter, set] = useScreenState<FilterMode>("filter", "all");
  const [completed, change] = useScreenState("completed", false);
  const [channel, choose] = useScreenState("channel", "");
  const channels = useRead(c.sentChannels, {}, feed === "Sent");
  const list = useInfiniteQuery({
    queryKey: ["chat", "feed", feed, filter, completed, channel],
    initialPageParam: { offset: 0 } as Continuation,
    queryFn: ({ pageParam, signal }): Promise<FeedPost[]> => {
      const input = { offset: pageParam.offset, limit: batch };
      if (feed === "Sent")
        return ui.api.call(
          c.sent,
          {
            channelId: channel || undefined,
            before: pageParam.before,
            limit: batch,
          },
          signal,
        );
      if (feed === "Later")
        return ui.api.call(
          c.later,
          { ...input, state: completed ? "completed" : "saved" },
          signal,
        );
      return ui.api.call(c.followed, { ...input, filter }, signal);
    },
    getNextPageParam: (rows, _, page) => {
      const last = rows.at(-1);
      if (!last || rows.length < batch) return undefined;
      return {
        offset: page.offset + rows.length,
        before: { postedAt: last.publishedAt ?? last.createdAt, id: last.id },
      };
    },
  });
  const items = unique(
    list.data?.pages
      .flat()
      .filter((post) => visibleTo(post, ui.me.member.id)) ?? [],
  );
  const { people } = usePeople();
  const summary = useSummary();
  const count = useRead(c.savedCount, {}, feed === "Later");
  const place = channels.data?.find((v) => v.id === channel);
  const unread = summary.data?.threads;
  return (
    <Page
      header={
        <>
          <Header title={feed} />
          {feed === "Sent" ? (
            <div className="filters">
              <button
                type="button"
                className="f-chip"
                aria-label={`Conversation: ${place ? locationLabel(place.name) : "All conversations"}`}
                aria-pressed={!!channel}
                onClick={() =>
                  ui.go({
                    kind: "pick",
                    pick: "sent",
                    origin: ui.entryId,
                    selected: channel || undefined,
                  })
                }
              >
                <span>
                  {place ? locationLabel(place.name) : "All conversations"}
                </span>
                <ChevronDownIcon size={16} aria-hidden />
              </button>
            </div>
          ) : (
            <div className="page-head tight">
              <fieldset className="f-seg wide" aria-label="Show">
                {feed === "Threads" ? (
                  <>
                    <button
                      type="button"
                      aria-pressed={filter === "all"}
                      onClick={() => set("all")}
                    >
                      All
                    </button>
                    <button
                      type="button"
                      aria-pressed={filter === "unread"}
                      onClick={() => set("unread")}
                    >
                      Unread{unread ? ` ${unread > 99 ? "99+" : unread}` : ""}
                    </button>
                  </>
                ) : (
                  <>
                    <button
                      type="button"
                      aria-pressed={!completed}
                      onClick={() => change(false)}
                    >
                      Saved{count.data?.count ? ` ${count.data.count}` : ""}
                    </button>
                    <button
                      type="button"
                      aria-pressed={completed}
                      onClick={() => change(true)}
                    >
                      Completed
                    </button>
                  </>
                )}
              </fieldset>
            </div>
          )}
        </>
      }
    >
      {list.isPending ? (
        feed === "Sent" ? (
          <div
            role="status"
            aria-label="Loading sent messages"
            aria-busy="true"
          >
            {[1, 2, 3].map((id) => (
              <div key={id} className="f-post sent" aria-hidden>
                <i
                  className="f-skel"
                  style={{ width: 140, margin: "3px 0 14px" }}
                />
                <i
                  className="f-skel"
                  style={{ marginBottom: 12, width: "78%" }}
                />
                <i
                  className="f-skel"
                  style={{ marginBottom: 14, width: "52%" }}
                />
                <i className="f-skel" style={{ width: 88 }} />
              </div>
            ))}
          </div>
        ) : (
          <Loading />
        )
      ) : list.isError &&
        !list.isFetchNextPageError &&
        (!list.data || ui.connection !== "offline") ? (
        <LoadError
          fill
          title={
            feed === "Sent"
              ? "Couldn’t load sent messages."
              : feed === "Later"
                ? "Couldn’t load saved messages."
                : "Couldn’t load threads."
          }
          error={list.error}
          retry={list.refetch}
        />
      ) : (
        <section aria-label={feed}>
          {items.map((post) => (
            <FeedRow
              key={post.id}
              post={post}
              feed={feed}
              people={people}
              room={rooms.get(post.channelId)}
            />
          ))}
          {!items.length &&
            !list.hasNextPage &&
            (feed === "Later" ? (
              <EmptyList
                fill
                icon={completed ? CircleCheckIcon : BookmarkIcon}
                title={completed ? "Nothing completed yet" : "Nothing saved"}
              >
                {completed
                  ? "Saved messages you mark as completed move here."
                  : "Long-press a message and choose Save for later."}
              </EmptyList>
            ) : feed === "Sent" ? (
              <Empty fill icon={SendIcon}>
                <span>No sent messages.</span>
                {place && (
                  <button
                    type="button"
                    className="f-btn outlined"
                    onClick={() => choose("")}
                  >
                    Show all conversations
                  </button>
                )}
              </Empty>
            ) : (
              <Empty fill icon={MessagesSquareIcon}>
                {filter === "unread"
                  ? "You’re all caught up."
                  : "Threads you follow will appear here."}
              </Empty>
            ))}
          <NextPage query={list} label="Loading earlier messages" />
        </section>
      )}
    </Page>
  );
}
type Issue = ReturnType<typeof distinctIssues>[number];
function Due({ date }: { date: string }) {
  const value = new Date(`${date}T00:00:00`),
    today = new Date();
  today.setHours(0, 0, 0, 0);
  const soon = new Date(today);
  soon.setDate(soon.getDate() + 2);
  const label = value.toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    ...(value.getFullYear() !== today.getFullYear() ? { year: "numeric" } : {}),
  });
  return (
    <span
      className={`f-badge${value < today ? " red" : value <= soon ? " amber" : ""}`}
    >
      <CalendarIcon aria-hidden size={12} />
      {label}
    </span>
  );
}
function MyIssue({ issue, project }: { issue: Issue; project?: string }) {
  const ui = useApp(),
    copy = useCopy();
  const [status, Icon] = statuses[issue.status],
    closed = issue.status === "closed" || issue.status === "completed";
  const open = () => ui.go({ kind: "thread", id: issue.threadId });
  const actions = [
    { title: "Open issue", icon: ListTodoIcon, image: "checklist", run: open },
    {
      title: "Copy link",
      icon: LinkIcon,
      image: "link",
      run: () => copy(threadUrl(ui.api.origin, issue.threadId)),
    },
    {
      title: "Copy ID",
      icon: CopyIcon,
      image: "doc.on.doc",
      run: () => copy(issue.identifier),
    },
  ];
  const apple = useAppleContext(issue.identifier, [
    actions.slice(0, 1),
    actions.slice(1),
  ]);
  const hold = useHold(() =>
    ui.show(
      issue.identifier,
      actions.map((item) => (
        <MenuRow
          key={item.title}
          label={item.title}
          icon={item.icon}
          action={() => {
            ui.close();
            item.run();
          }}
        />
      )),
    ),
  );
  const priority = { none: 0, low: 1, medium: 2, high: 3 }[issue.priority];
  return (
    <button
      type="button"
      className={`f-issue${closed ? " closed" : ""}`}
      data-apple-menu={apple.token}
      {...(appleUI ? {} : hold)}
      onClick={open}
      aria-label={[
        issue.isPrivate && "Private",
        issue.identifier,
        issue.title,
        status,
        priority ? `${issue.priority} priority` : "",
        issue.dueDate && !closed ? `due ${issue.dueDate}` : "",
      ]
        .filter(Boolean)
        .join(", ")}
    >
      <span
        className={
          "slot" +
          (closed ? " done" : issue.status === "need_review" ? " review" : "")
        }
      >
        <Icon size={20} aria-hidden strokeWidth={1.9} />
      </span>
      <span className="txt">
        <span className="t">{issue.title}</span>
        <span className="meta">
          {issue.isPrivate && <PrivateBadge />}
          {priority > 0 && (
            <svg
              className="prio"
              width={16}
              height={16}
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth={2.4}
              strokeLinecap="round"
              aria-hidden="true"
            >
              <path d="M2 20h.01" />
              {[7, 12, 17].map((x, index) => (
                <path
                  key={x}
                  className={index >= priority ? "off" : undefined}
                  d={`M${x} 20${index >= priority ? "h.01" : `V${16 - index * 4}`}`}
                />
              ))}
            </svg>
          )}
          <span className="id">{issue.identifier}</span>
          <span className="proj-name">{project}</span>
          {!closed && issue.dueDate && <Due date={issue.dueDate} />}
        </span>
      </span>
    </button>
  );
}
const issueOrder = [
  "in_progress",
  "need_review",
  "todo",
  "backlog",
  "completed",
  "closed",
] as const;
export function Issues({ projectId }: { projectId?: string }) {
  const ui = useApp(),
    projects = useProjects().data?.projects;
  const [status, set] = useScreenState<"open" | "all" | Issue["status"]>(
    "status",
    "open",
  );
  const visible = issueOrder.filter(
    (value) =>
      status === "all" ||
      (status === "open"
        ? value !== "completed" && value !== "closed"
        : value === status),
  );
  const list = useInfiniteQuery(
    issuePages(
      (input, signal) => ui.api.call(issueCommands.list, input, signal),
      projectId ? { projectId } : { mine: true },
      visible,
    ),
  );
  const latest = distinctIssues(list.data?.pages);
  const label =
    status === "open" ? "Open" : status === "all" ? "All" : statuses[status][0];
  const options = [
    (["open", "all"] as const).map((value) => ({
      title: value === "open" ? "Open" : "All",
      selected: status === value,
      run: () => set(value),
    })),
    issueOrder.map((value) => ({
      title: statuses[value][0],
      icon: statuses[value][1],
      selected: status === value,
      run: () => set(value),
    })),
  ];
  const groups = visible
    .map((value) => ({
      value,
      rows: latest.filter((row) => row.status === value),
    }))
    .filter((g) => g.rows.length);
  return (
    <Page
      header={
        <>
          <Header
            title={projectId ? "Issues" : "My issues"}
            context={projects?.find((v) => v.id === projectId)?.name}
          />
          <div className="filters">
            <ChoiceChip name="Status" value={label} options={options} />
          </div>
        </>
      }
    >
      {list.isPending ? (
        <Loading />
      ) : list.isError && !list.isFetchNextPageError ? (
        <LoadError
          fill
          title="Couldn’t load issues."
          error={list.error}
          retry={list.refetch}
        />
      ) : (
        <section aria-label="Issues">
          {groups.map(({ value, rows }) => (
            <section key={value}>
              {visible.length > 1 && (
                <div className="f-section">
                  <h2>
                    {statuses[value][0]}
                    {!list.hasNextPage && ` · ${rows.length}`}
                  </h2>
                </div>
              )}
              {rows.map((issue) =>
                projectId ? (
                  <IssueRow
                    key={issue.threadId}
                    issue={issue}
                    list
                    open={() => ui.go({ kind: "thread", id: issue.threadId })}
                  />
                ) : (
                  <MyIssue
                    key={issue.threadId}
                    issue={issue}
                    project={
                      projects?.find((p) => p.id === issue.projectId)?.name
                    }
                  />
                ),
              )}
            </section>
          ))}
          {!groups.length &&
            !list.hasNextPage &&
            (status === "open" ? (
              <EmptyList
                fill
                icon={CircleCheckIcon}
                title={
                  projectId
                    ? "No open issues"
                    : "No open issues assigned to you"
                }
              >
                Issues are created from threads. Open a thread and choose Create
                issue.
              </EmptyList>
            ) : (
              <EmptyList
                fill
                icon={ListTodoIcon}
                title={
                  status === "all"
                    ? "No issues"
                    : `No ${label.toLowerCase()} issues`
                }
                action={
                  <button
                    type="button"
                    className="f-btn outlined"
                    onClick={() => set("open")}
                  >
                    Show open issues
                  </button>
                }
              />
            ))}
          <NextPage query={list} label="Loading issues" />
        </section>
      )}
    </Page>
  );
}
type Item = {
  title: string;
  selected?: boolean;
  run: () => void;
  icon?: LucideIcon;
};
function ChoiceChip({
  name,
  value,
  options,
  pick,
}: {
  name: string;
  value?: string;
  options?: Item[][];
  pick?: () => void;
}) {
  const ui = useApp();
  const source = useRef<HTMLButtonElement>(null);
  const menu = useAppleContext(name, options);
  return (
    <button
      type="button"
      ref={source}
      className="f-chip"
      aria-label={`${name}: ${value || "any"}`}
      aria-pressed={!!value && (name !== "Status" || value !== "Open")}
      data-apple-trigger={menu.token}
      onClick={(e) => {
        if (pick) return pick();
        if (appleUI) return menu.present(e.currentTarget);
        ui.show(
          name,
          <HeldRow source={source} titled>
            {options?.map((group, index) => (
              <Fragment key={group[0]?.title}>
                {index > 0 && <div className="f-menu-sep" />}
                {group.map(({ title, selected, run, icon: Icon }) => (
                  <button
                    type="button"
                    key={title}
                    className="f-menu-row"
                    aria-pressed={!!selected}
                    onClick={() => {
                      run();
                      ui.close();
                    }}
                  >
                    {Icon && <Icon aria-hidden size={20} strokeWidth={1.75} />}
                    <span>{title}</span>
                    {selected && <CheckIcon size={20} aria-hidden />}
                  </button>
                ))}
              </Fragment>
            ))}
          </HeldRow>,
        );
      }}
    >
      {name === "Status" && <span className="k">Status</span>}
      <span>{value || name}</span>
      <ChevronDownIcon size={16} aria-hidden />
    </button>
  );
}

export function DirectoryPicker({
  route,
}: {
  route: Extract<Route, { kind: "pick" }>;
}) {
  const ui = useApp(),
    [term, set] = useState("");
  const { pick, origin, selected } = route;
  const isFrom = pick === "from",
    sent = pick === "sent";
  const projects = useProjects(),
    channels = useRead(
      c.listChannels,
      sent ? { archived: true } : { joinedOnly: true },
    ),
    dm = useDirects(),
    people = usePeople(),
    posted = useRead(c.sentChannels, {}, sent);
  const title = isFrom ? "From" : sent ? "Conversation" : "Search in";
  const projectNames = new Map(
    projects.data?.projects.map((p) => [p.id, p.name]),
  );
  const match = (text: string) =>
    text.toLowerCase().includes(term.trim().toLowerCase());
  function select(key: "channel" | "author" | "project", id?: string) {
    const slot = ui.screens.get(origin);
    if (slot) {
      if (sent) slot.set("channel", id ?? "");
      else {
        const filter = slot.get("filters");
        const existing = filter && typeof filter === "object" ? filter : {};
        slot.set("filters", {
          ...existing,
          ...(key === "author"
            ? { author: id }
            : { project: undefined, channel: undefined, [key]: id }),
        });
      }
      ui.scroll.delete(origin);
    }
    ui.popRoute();
  }
  const row = (
    id: string | undefined,
    name: string,
    icon: ReactNode,
    field: "channel" | "project" | "author" = "channel",
    extra?: string,
  ) => (
    <button
      type="button"
      key={id ?? "all"}
      aria-pressed={id === selected}
      className="f-row"
      onClick={() => select(field, id)}
    >
      <span className="slot">{icon}</span>
      <span className="label">
        {name}
        {extra && <span className="dim"> {extra}</span>}
      </span>
      {selected === id && <CheckIcon size={20} aria-hidden />}
    </button>
  );
  const directRow = (ch: Channel) => {
    const person =
      ch.participants.find((p) => p.id !== ui.me.member.id) ?? ui.me.member;
    return row(
      ch.id,
      ch.type === "self" ? ui.me.member.name : nameOf(ch, ui.me.member.id),
      ch.type === "group_dm" ? (
        <span className="f-avatar group s24">
          <UsersRoundIcon size={14} strokeWidth={1.75} aria-hidden />
        </span>
      ) : (
        <Avatar size={24} name={person.name} url={person.avatar} />
      ),
      "channel",
      ch.type === "self" ? "(you)" : undefined,
    );
  };
  const rooms = useMemo(() => {
    const index = new Map<string, Channel>();
    if (sent) {
      for (const ch of channels.data ?? []) index.set(ch.id, ch);
      for (const ch of dm.data ?? []) index.set(ch.id, ch);
    }
    return index;
  }, [sent, channels.data, dm.data]);
  const section = (name: string, items: ReactNode[]) =>
    items.length > 0 && (
      <>
        <div className="f-section">
          <h2>{name}</h2>
        </div>
        {items}
      </>
    );
  return (
    <Page
      header={
        <>
          <Header title={title} />
          <div className="f-searchbar">
            <Filter
              value={term}
              onChange={set}
              placeholder={
                isFrom
                  ? "Find a person"
                  : sent
                    ? "Find a conversation"
                    : "Find a project or conversation"
              }
            />
          </div>
        </>
      }
    >
      {isFrom ? (
        <>
          {row(
            undefined,
            "Anyone",
            <UsersRoundIcon size={20} aria-hidden />,
            "author",
          )}
          <State query={people}>
            {section(
              "People",
              Array.from(people.people.values())
                .filter((m) => match(`${m.name} ${m.email}`))
                .map((m) =>
                  row(
                    m.id,
                    m.name,
                    <Avatar name={m.name} url={m.avatar} size={24} />,
                    "author",
                    m.id === ui.me.member.id ? "(you)" : undefined,
                  ),
                ),
            )}
          </State>
        </>
      ) : sent ? (
        <>
          {row(
            undefined,
            "All conversations",
            <LayersIcon size={20} aria-hidden />,
          )}
          <State query={posted}>
            {section(
              "Where you posted",
              (posted.data ?? [])
                .filter((c) => match(c.name))
                .map((item) => {
                  const room = rooms.get(item.id);
                  // File and data comments have location labels, not channel names.
                  if (!room)
                    return row(
                      item.id,
                      locationLabel(item.name),
                      <MessageCircleIcon size={20} aria-hidden />,
                    );
                  if (room.type !== "workspace" && room.type !== "project")
                    return directRow(room);
                  const project = projectNames.get(room.projectId ?? "");
                  if (room.projectId && !project)
                    return row(
                      item.id,
                      locationLabel(item.name),
                      <MessageCircleIcon size={20} aria-hidden />,
                    );
                  return row(
                    room.id,
                    room.name,
                    <HashIcon size={20} aria-hidden />,
                    "channel",
                    project,
                  );
                }),
            )}
          </State>
        </>
      ) : (
        <>
          {row(undefined, "Anywhere", <GlobeIcon size={20} aria-hidden />)}
          <State query={projects}>
            {section(
              "Projects",
              (projects.data?.projects ?? [])
                .filter((p) => match(p.name))
                .map((p) =>
                  row(
                    p.id,
                    p.name,
                    <FolderClosedIcon size={20} aria-hidden />,
                    "project",
                  ),
                ),
            )}
          </State>
          <State query={channels}>
            {section(
              "Channels",
              (channels.data ?? [])
                .filter(
                  (ch) =>
                    ch.joined &&
                    match(
                      [
                        ch.name,
                        ch.folderPath,
                        projectNames.get(ch.projectId ?? ""),
                      ].join(" "),
                    ),
                )
                .sort((a, b) => Number(!!a.projectId) - Number(!!b.projectId))
                .map((ch) =>
                  row(
                    ch.id,
                    ch.folderPath ? `${ch.folderPath} / ${ch.name}` : ch.name,
                    <HashIcon size={20} aria-hidden />,
                    "channel",
                    projectNames.get(ch.projectId ?? ""),
                  ),
                ),
            )}
          </State>
          <State query={dm}>
            {section(
              "Direct messages",
              (dm.data ?? [])
                .filter((ch) =>
                  match(
                    ch.type === "self"
                      ? `${ui.me.member.name} (you)`
                      : nameOf(ch, ui.me.member.id),
                  ),
                )
                .sort(
                  (a, b) =>
                    Number(a.type === "self") - Number(b.type === "self") ||
                    recentFirst(a, b),
                )
                .map(directRow),
            )}
          </State>
        </>
      )}
    </Page>
  );
}
const types = {
  all: "All messages",
  top_level: "Top-level threads",
  issue: "Issues",
  pr: "Pull requests",
};
const dates = {
  any: "Any time",
  week: "Past week",
  month: "Past month",
  year: "Past year",
};
const sorts = {
  relevance: "Relevance",
  newest: "Newest first",
  oldest: "Oldest first",
};
function SearchStrip({
  children,
  layout,
}: {
  children: ReactNode;
  layout?: "scope" | "default" | "applied";
}) {
  const strip = useRef<HTMLElement>(null);
  const bind = (row: HTMLElement | null) => {
    strip.current = row;
  };
  useLayoutEffect(() => {
    const row = strip.current;
    if (!row) return;
    const markEdges = () => {
      const end = row.scrollWidth - row.clientWidth;
      row.toggleAttribute("data-more-start", end > 1 && row.scrollLeft > 1);
      row.toggleAttribute("data-more-end", end > 1 && row.scrollLeft < end - 1);
    };
    const reveal = (button: HTMLElement) => {
      if (row.scrollWidth <= row.clientWidth) return;
      row.scrollLeft = tabOffset(
        row.scrollLeft,
        row.clientWidth,
        button.offsetLeft,
        button.offsetWidth,
        Number.parseFloat(getComputedStyle(row).paddingLeft),
      );
    };
    const focus = (event: FocusEvent) => {
      if (event.target instanceof HTMLButtonElement) reveal(event.target);
    };
    const resize = new ResizeObserver(markEdges);
    resize.observe(row);
    for (const child of row.children) resize.observe(child);
    const selected =
      !layout && row.querySelector<HTMLElement>('[aria-selected="true"]');
    if (selected) reveal(selected);
    row.addEventListener("focusin", focus);
    row.addEventListener("scroll", markEdges, { passive: true });
    markEdges();
    return () => {
      resize.disconnect();
      row.removeEventListener("focusin", focus);
      row.removeEventListener("scroll", markEdges);
    };
  }, [layout]);
  return layout ? (
    <section
      ref={bind}
      className="search-strip filters"
      aria-label="Search filters"
      data-layout={layout}
    >
      {children}
    </section>
  ) : (
    <div
      ref={bind}
      className="search-strip f-tabs"
      role="tablist"
      aria-label="Results"
    >
      {children}
    </div>
  );
}

function SearchFilters({
  filter,
  set,
  full,
  applied,
}: {
  filter: SearchConditions;
  set: (next: SearchConditions) => void;
  full: boolean;
  applied: boolean;
}) {
  const ui = useApp(),
    people = usePeople(),
    channels = useChannels(),
    directs = useDirects(),
    projects = useProjects();
  const known =
    (channels.isSuccess
      ? channels.data.find((ch) => ch.id === filter.channel)
      : undefined) ??
    (directs.isSuccess
      ? directs.data.find((ch) => ch.id === filter.channel)
      : undefined);
  // A conversation can be readable without being in the joined directory.
  const other = useRead(
    c.getChannel,
    { channelId: filter.channel ?? "" },
    !!filter.channel && !known && !channels.isPending && !directs.isPending,
  );
  const place = known ?? (other.isSuccess ? other.data : undefined);
  const label = place
    ? nameOf(place, ui.me.member.id)
    : projects.data?.projects.find((p) => p.id === filter.project)?.name;
  const pick = (key: "in" | "from") =>
    ui.go({
      kind: "pick",
      pick: key,
      origin: ui.entryId,
      selected:
        key === "from" ? filter.author : (filter.project ?? filter.channel),
    });
  if (!full && !filter.channel && !filter.project) return null;
  return (
    <SearchStrip layout={!full ? "scope" : applied ? "applied" : "default"}>
      <ChoiceChip name="In" value={label} pick={() => pick("in")} />
      {full && (
        <>
          <ChoiceChip
            name="From"
            value={
              filter.author ? people.people.get(filter.author)?.name : undefined
            }
            pick={() => pick("from")}
          />
          <ChoiceChip
            name="Type"
            value={
              filter.type && filter.type !== "all"
                ? types[filter.type]
                : undefined
            }
            options={[
              searchType.options.map((type) => ({
                title: types[type],
                selected: (filter.type ?? "all") === type,
                run: () => set({ ...filter, type }),
              })),
            ]}
          />
          <ChoiceChip
            name="Date"
            value={
              filter.date && filter.date !== "any"
                ? dates[filter.date]
                : undefined
            }
            options={[
              searchDate.options.map((date) => ({
                title: dates[date],
                selected: (filter.date ?? "any") === date,
                run: () => set({ ...filter, date }),
              })),
            ]}
          />
          <ChoiceChip
            name="Sort"
            value={
              filter.sort && filter.sort !== "relevance"
                ? sorts[filter.sort]
                : undefined
            }
            options={[
              searchSort.options.map((sort) => ({
                title: sorts[sort],
                selected: (filter.sort ?? "relevance") === sort,
                run: () => set({ ...filter, sort }),
              })),
            ]}
          />
          {applied && (
            <button
              type="button"
              className="f-btn ghost dim sm"
              aria-label="Clear search filters"
              onClick={() => set({})}
            >
              Clear
            </button>
          )}
        </>
      )}
    </SearchStrip>
  );
}
function highlight(snippet: string, spans: ThreadSearchResult["highlights"]) {
  const parts: ReactNode[] = [];
  let from = 0;
  for (const { start, end } of spans) {
    if (start < from || end > snippet.length || end <= start) continue;
    parts.push(
      snippet.slice(from, start),
      <mark key={start}>{snippet.slice(start, end)}</mark>,
    );
    from = end;
  }
  return [...parts, snippet.slice(from)];
}

function SearchGroup({
  group,
  room,
  pending,
  match,
  open,
}: {
  group: { id: string; name: string };
  room?: Channel;
  pending: boolean;
  match: ReturnType<typeof directoryMatcher>;
  open: () => void;
}) {
  const ui = useApp();
  const { source, visible } = useVisibleRow<HTMLButtonElement>();
  // A closed group can match even though it is absent from dm.list.
  const detail = useRead(
    c.getChannel,
    { channelId: group.id },
    visible && !pending && !room,
  );
  const names = groupContext(
    group,
    room ?? (detail.isSuccess ? detail.data : undefined),
    ui.me.member.id,
  );
  return (
    <button ref={source} type="button" className="f-row2" onClick={open}>
      <span className="slot">
        <UsersRoundIcon size={20} strokeWidth={1.75} aria-hidden />
      </span>
      <span className="text">
        <span className="l1">
          <b>{highlight(group.name, match(group.name))}</b>
        </span>
        {names && (
          <span className="l2">
            <span>{highlight(names, match(names))}</span>
          </span>
        )}
      </span>
    </button>
  );
}

function SearchIssue({
  id,
  issue,
}: {
  id: string;
  issue: NonNullable<ThreadSearchResult["issue"]>;
}) {
  const { source, visible } = useVisibleRow<HTMLSpanElement>();
  const detail = useRead(issueCommands.get, { threadId: id }, visible);
  const status =
    detail.isSuccess && detail.data.identifier === issue.identifier
      ? issueStatus.safeParse(detail.data.status).data
      : undefined;
  const Icon = status && statuses[status][1];
  return (
    <span className="ctx" ref={source}>
      {Icon && status && (
        <Icon
          aria-label={statuses[status][0]}
          role="img"
          size={14}
          strokeWidth={1.75}
        />
      )}
      <span>
        {issue.identifier} · {issue.title}
      </span>
    </span>
  );
}

const sections = [
  { value: "threads", label: "Messages" },
  { value: "channels", label: "Channels" },
  { value: "people", label: "People" },
] as const;
export function Search({
  route,
}: {
  route: Extract<Route, { kind: "search" }>;
}) {
  const ui = useApp();
  const [term, set] = useScreenState("term", route.query ?? "");
  const [section, choose] = useScreenState<(typeof sections)[number]["value"]>(
    "section",
    "threads",
  );
  const [criteria, update] = useScreenState<SearchConditions>("filters", {
    channel: route.channel,
  });
  // Filter focuses on changes to initial. Clearing via Cancel must not rearm it.
  const [initial] = useState(() => !term);
  const [composing, setComposing] = useState(false);
  const [large, setLarge] = useState(false);
  const field = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const input = field.current?.querySelector("input");
    if (!input) return;
    const mark = () =>
      input.toggleAttribute("data-scrolled", input.scrollLeft > 1);
    const measure = () => {
      setLarge(Number.parseFloat(getComputedStyle(input).fontSize) >= 24);
      mark();
    };
    const start = () => setComposing(true);
    const finish = () => setComposing(false);
    const observer = new ResizeObserver(measure);
    observer.observe(input);
    input.addEventListener("compositionstart", start);
    input.addEventListener("compositionend", finish);
    input.addEventListener("blur", finish);
    input.addEventListener("scroll", mark, { passive: true });
    measure();
    return () => {
      observer.disconnect();
      input.removeEventListener("compositionstart", start);
      input.removeEventListener("compositionend", finish);
      input.removeEventListener("blur", finish);
      input.removeEventListener("scroll", mark);
    };
  }, []);
  const settled = useDebounced(composing ? "" : term.trim());
  const { query, searching, tooLong } = searchInput(term, settled, composing);
  const valid = !!query;
  const match = useMemo(() => directoryMatcher(query), [query]);
  const resetScroll = () => {
    if (list.current) list.current.scrollTop = 0;
  };
  const changeTerm = (next: string) => {
    if (!next) setComposing(false);
    set(next);
    resetScroll();
  };
  const changeFilter = (next: SearchConditions) => {
    update(next);
    resetScroll();
  };
  const results = useInfiniteQuery({
    queryKey: ["search", "messages", query, criteria],
    queryFn: ({ pageParam, signal }) =>
      ui.api.call(
        searchCommands.threads,
        { ...criteria, query, offset: pageParam },
        signal,
      ),
    initialPageParam: 0,
    getNextPageParam: (page) => page.nextOffset ?? undefined,
    enabled: valid,
  });
  const channels = useRead(searchCommands.channels, { query }, valid, "search");
  const people = useRead(searchCommands.members, { query }, valid, "search");
  const rows = useMemo(
    () =>
      unique(
        results.data?.pages
          .flatMap((page) => page.results)
          .filter((v) => visibleTo(v, ui.me.member.id)) ?? [],
      ),
    [results.data, ui.me.member.id],
  );
  const directory = usePeople();
  const [recent, setRecent] = useState(() => ui.recent);
  const remember = () => {
    const value = term.trim();
    if (!value || value.length > searchQueryLimit) return;
    ui.recent.splice(
      0,
      ui.recent.length,
      value,
      ...ui.recent.filter((v) => v !== value),
    );
    setRecent([...ui.recent]);
  };
  // A lost transport may interrupt a refresh. A server denial must always
  // take precedence over cached results, even while reconnecting.
  const keepRows = (error: unknown) =>
    ui.connection !== "online" && !(error instanceof RequestError);
  const members =
    people.isSuccess || keepRows(people.error) ? people.data : undefined;
  const groups = members?.groups ?? [];
  const directs = useRead(
    c.listDirect,
    {},
    section === "channels" && groups.length > 0,
  );
  const rooms = useMemo(() => {
    const index = new Map<string, Channel>();
    if (directs.isSuccess) {
      for (const room of directs.data) index.set(room.id, room);
    }
    return index;
  }, [directs.isSuccess, directs.data]);
  const channelCount = (channels.data?.count ?? 0) + groups.length;
  const counts = {
    threads:
      results.isSuccess || keepRows(results.error)
        ? results.data?.pages[0]
        : undefined,
    channels:
      channels.data &&
      (channels.isSuccess || keepRows(channels.error)) &&
      members
        ? {
            count: Math.min(channelCount, 100),
            countCapped:
              channels.data.countCapped ||
              channelCount > 100 ||
              (members.countCapped && groups.length > 0),
          }
        : undefined,
    people: members
      ? { count: members.members.length, countCapped: false }
      : undefined,
  };
  const active =
    section === "threads"
      ? results
      : section === "channels"
        ? channels
        : people;
  const filtered = section === "threads" && hasSearchFilters(criteria);
  const noMatches =
    section === "threads"
      ? !rows.length && !results.hasNextPage
      : section === "channels"
        ? !channels.data?.results.length && !!members && !groups.length
        : !members?.members.length;
  return (
    <Page
      className={large ? "m-search-page enlarged" : "m-search-page"}
      scrollRef={list}
      header={
        <>
          <Header title="Search" />
          <div className="search-top" ref={field}>
            <Filter
              value={term}
              onChange={changeTerm}
              initial={initial}
              label="Search"
              placeholder={
                large || route.channel
                  ? "Search"
                  : `Search ${ui.me.workspace.name}`
              }
              onSubmit={remember}
            />
          </div>
          {searching && (
            <SearchStrip>
              {sections.map(({ value, label }, index) => {
                const item = counts[value];
                return (
                  <button
                    type="button"
                    role="tab"
                    aria-selected={section === value}
                    key={value}
                    tabIndex={section === value ? 0 : -1}
                    onKeyDown={(event) => {
                      const next =
                        event.key === "ArrowRight"
                          ? (index + 1) % sections.length
                          : event.key === "ArrowLeft"
                            ? (index + sections.length - 1) % sections.length
                            : event.key === "Home"
                              ? 0
                              : event.key === "End"
                                ? sections.length - 1
                                : -1;
                      if (next < 0) return;
                      event.preventDefault();
                      const tab =
                        event.currentTarget.parentElement?.querySelectorAll(
                          "button",
                        )[next];
                      tab?.focus({ preventScroll: true });
                      tab?.click();
                    }}
                    onClick={() => {
                      if (section === value) return;
                      choose(value);
                      resetScroll();
                    }}
                  >
                    {label}
                    {valid && item && (
                      <small>
                        {item.count}
                        {item.countCapped ? "+" : ""}
                      </small>
                    )}
                  </button>
                );
              })}
            </SearchStrip>
          )}
          {section === "threads" &&
            !tooLong &&
            (searching || criteria.channel || criteria.project) && (
              <SearchFilters
                full={searching}
                applied={filtered}
                filter={criteria}
                set={changeFilter}
              />
            )}
        </>
      }
    >
      {!searching ? (
        tooLong ? (
          <EmptyList
            fill
            icon={SearchIcon}
            title={`Use up to ${searchQueryLimit} characters.`}
          />
        ) : recent.length ? (
          <>
            <div className="f-section">
              <h2>Recent</h2>
            </div>
            {recent.map((v) => (
              <div className="f-flex" key={v}>
                <button
                  className="f-row"
                  type="button"
                  onClick={() => changeTerm(v)}
                >
                  <span className="slot">
                    <HistoryIcon size={20} strokeWidth={1.75} aria-hidden />
                  </span>
                  <span className="label">{v}</span>
                </button>
                <button
                  type="button"
                  className="f-iconbtn recent-x"
                  aria-label={`Remove ${v} from recent searches`}
                  onClick={() => {
                    ui.recent.splice(ui.recent.indexOf(v), 1);
                    setRecent([...ui.recent]);
                  }}
                >
                  <XIcon size={18} aria-hidden />
                </button>
              </div>
            ))}
          </>
        ) : (
          <p className="scope-hint" data-fill>
            <span>Search messages, channels and people.</span>
          </p>
        )
      ) : !valid || active.isPending ? (
        <div aria-busy="true">
          <span className="f-sr">Searching</span>
          {[1, 2, 3].map((id) => (
            <div className="f-result" key={id} aria-hidden>
              <i className="f-skel" style={{ width: 150, marginBottom: 12 }} />
              <span className="who">
                <i
                  className="f-skel circle"
                  style={{ width: 24, height: 24 }}
                />
                <i className="f-skel" style={{ width: 96 }} />
              </span>
              <i
                className="f-skel"
                style={{ margin: "10px 0 0 32px", width: "78%" }}
              />
            </div>
          ))}
        </div>
      ) : active.isError &&
        !(active.data && keepRows(active.error)) &&
        !(
          section === "threads" &&
          results.isFetchNextPageError &&
          !(results.error instanceof RequestError)
        ) ? (
        <LoadError
          fill
          title="Couldn’t search."
          error={active.error}
          retry={() => active.refetch()}
        />
      ) : (
        <section className="search-results" aria-label="Results">
          {noMatches && (
            <EmptyList
              fill
              icon={SearchIcon}
              title={`No ${section === "threads" ? "messages" : section} match “${query}”`}
              action={
                filtered && (
                  <button
                    type="button"
                    className="f-btn outlined"
                    onClick={() => changeFilter({})}
                  >
                    Clear filters
                  </button>
                )
              }
            >
              {filtered
                ? "Remove a filter or try other words."
                : "Try other words or check the spelling."}
            </EmptyList>
          )}
          {section === "threads" && (
            <>
              {rows.map((v) => {
                const speaker = v.transcription?.turn?.speaker;
                const author = v.authorAgent
                  ? `@${v.authorAgent}`
                  : speaker?.name || v.githubAuthor?.login || v.authorName;
                const person = v.authorId
                  ? directory.people.get(v.authorId)
                  : undefined;
                return (
                  <button
                    type="button"
                    className="f-result"
                    key={v.id}
                    onClick={() => {
                      remember();
                      ui.go(threadEntry(v.id, v.parent?.id));
                    }}
                  >
                    <span className="where">
                      <span>{locationLabel(v.location)}</span>
                      <time>
                        {v.transcription?.turn
                          ? spokenTime(
                              v.transcription,
                              v.transcription.turn.startMs,
                            )
                          : postDate(v.publishedAt ?? v.createdAt)}
                      </time>
                      {v.isPrivate && <PrivateBadge />}
                    </span>
                    <span className="who">
                      {speaker ? (
                        <SpeakerFace
                          size={24}
                          speaker={speaker}
                          url={
                            directory.people.get(speaker.memberId ?? "")?.avatar
                          }
                        />
                      ) : v.authorCloudAgent ? (
                        <span className="f-avatar agent s24">
                          <BotIcon size={14} aria-hidden />
                        </span>
                      ) : (
                        <Avatar size={24} name={author} url={person?.avatar} />
                      )}
                      <span>{author}</span>
                      {v.transcription && <TranscriptBadge />}
                    </span>
                    {v.parent && (
                      <span className="ctx">
                        <CornerDownRightIcon size={14} aria-hidden />
                        <span>Reply to “{v.parent.firstLine}”</span>
                      </span>
                    )}
                    <span className="snippet">
                      {highlight(v.snippet, v.highlights)}
                    </span>
                    {v.issue && <SearchIssue id={v.id} issue={v.issue} />}
                  </button>
                );
              })}
              <NextPage query={results} label="Searching" />
            </>
          )}
          {section === "channels" && (
            <>
              {channels.data?.results.map((v) => (
                <button
                  type="button"
                  className="f-row2"
                  key={v.id}
                  onClick={() => {
                    remember();
                    ui.go({ kind: "channel", id: v.id });
                  }}
                >
                  <span className="slot">
                    <HashIcon aria-hidden size={20} strokeWidth={1.75} />
                  </span>
                  <span className="text">
                    <span className="l1">
                      <b>{highlight(v.name, match(v.name))}</b>
                    </span>
                    <span className="l2">
                      <span>
                        {v.project?.name || "Workspace"} ·{" "}
                        {v.memberCount === 1
                          ? "1 member"
                          : `${v.memberCount} members`}
                        {v.joined && " · Joined"}
                      </span>
                    </span>
                  </span>
                </button>
              ))}
              {groups.length > 0 && (
                <>
                  <div className="f-section">
                    <h2>Direct messages</h2>
                  </div>
                  {groups.map((group) => (
                    <SearchGroup
                      key={group.id}
                      group={group}
                      room={rooms.get(group.id)}
                      pending={directs.isPending}
                      match={match}
                      open={() => {
                        remember();
                        ui.go({ kind: "channel", id: group.id });
                      }}
                    />
                  ))}
                </>
              )}
              {people.isError && !members && (
                <Problem
                  fill={!channels.data?.results.length && !groups.length}
                  error={people.error}
                  retry={() => void people.refetch()}
                />
              )}
            </>
          )}
          {section === "people" &&
            members?.members.map((v) => {
              const member = directory.people.get(v.id);
              const inactive = member?.active === false;
              return (
                <button
                  type="button"
                  className="f-row2 a32"
                  key={v.id}
                  disabled={inactive}
                  onClick={() => {
                    remember();
                    ui.show(v.name, <MessagePerson id={v.id} />, {
                      subtitle: v.email,
                    });
                  }}
                >
                  <Avatar name={v.name} url={member?.avatar} size={32} />
                  <span className="text">
                    <span className="l1">
                      <b>
                        {v.name}
                        {v.id === ui.me.member.id && (
                          <span className="you"> (you)</span>
                        )}
                      </b>
                    </span>
                    <span className="l2">
                      <span>{inactive ? "Deactivated" : v.email}</span>
                    </span>
                  </span>
                </button>
              );
            })}
        </section>
      )}
    </Page>
  );
}
