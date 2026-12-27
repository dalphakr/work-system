import { useInfiniteQuery } from "@tanstack/react-query";
import { conversationCommands as c } from "@work-system/protocol/conversations";
import { issueCommands, issueStatus } from "@work-system/protocol/projects";
import {
  searchCommands,
  searchDate,
  searchSort,
  searchType,
  type ThreadSearchResult,
} from "@work-system/protocol/search";
import { notificationSentence } from "@work-system/ui/patterns/notifications/notification-item";
import {
  BellIcon,
  BookmarkIcon,
  CheckCheckIcon,
  ChevronDownIcon,
  EllipsisIcon,
  HashIcon,
  MailCheckIcon,
  MailIcon,
  MessagesSquareIcon,
  SearchIcon,
  SendIcon,
  SlidersHorizontalIcon,
  UserIcon,
  UsersRoundIcon,
} from "lucide-react";
import { type ReactNode, useState } from "react";
import type { CommandInput, FeedPost, Notice } from "./api";
import { MessagePerson } from "./channels";
import { distinctIssues, issuePages } from "./issue-pages";
import {
  firstLine,
  nameOf,
  postDate,
  publicThreads,
  type Route,
  threadEntry,
} from "./navigation";
import { IssueRow, Post } from "./posts";
import { useHold } from "./press";
import { LineTabs, More } from "./timeline";
import {
  Avatar,
  Confirm,
  Count,
  Empty,
  Filter,
  Group,
  Header,
  IconButton,
  Page,
  Problem,
  Row,
  State,
  useDebounced,
} from "./ui";
import {
  useApp,
  useChannels,
  useCommand,
  useDirects,
  usePeople,
  useProjects,
  useRead,
  useScreenState,
  useSummary,
} from "./workspace";
import "./inbox.css";

type FilterMode = "all" | "unread";
const readModes = [
  { value: "all", label: "All" },
  { value: "unread", label: "Unread" },
] as const;
const batch = 32;
function unique<T extends { id: string }>(rows: T[]) {
  return Array.from(new Map(rows.map((row) => [row.id, row])).values());
}
export function MarkAll() {
  const task = useCommand();
  return (
    <Confirm
      description="Mark notifications and conversations as read across all your devices?"
      action="Mark all read"
      onAccept={() => task.send(c.readAll, {})}
      pending={task.pending}
      error={task.error}
    />
  );
}
function NoteActions({ note }: { note: Notice }) {
  const task = useCommand();
  return (
    <Group>
      <Row
        icon={note.read ? MailIcon : MailCheckIcon}
        label={note.read ? "Mark as unread" : "Mark as read"}
        disabled={task.pending}
        onClick={() =>
          task.send(note.read ? c.unreadNotes : c.readNotes, { ids: [note.id] })
        }
      />
      <Problem error={task.error} />
    </Group>
  );
}
function notificationEntry(note: Notice) {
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
function NotificationRow({ note }: { note: Notice }) {
  const ui = useApp(),
    read = useCommand();
  const open = () => ui.show("Notification", <NoteActions note={note} />);
  const hold = useHold(open);
  const name = note.actor.agent || note.actor.github?.login || note.actor.name;
  const description = note.event
    ? notificationSentence(note.event)
    : note.detail;
  const excerpt = note.issue
    ? `${note.issue.identifier} · ${note.issue.title}`
    : note.pull?.title || note.excerpt || firstLine(note.thread.body);
  return (
    <article className="m-notification" data-unread={!note.read || undefined}>
      <button
        type="button"
        {...hold}
        onClick={() => {
          if (!note.read) read.send(c.readNotes, { ids: [note.id] }, () => {});
          ui.go(notificationEntry(note));
        }}
      >
        <Avatar name={name} url={note.actor.avatar} />
        <span className="m-note-body">
          <span>
            <b>{name}</b> {description}
          </span>
          <small>{excerpt}</small>
          <small className="m-ellipsis">
            {[note.location, postDate(note.createdAt)]
              .filter(Boolean)
              .join(" · ")}
          </small>
        </span>
      </button>
      <IconButton
        icon={EllipsisIcon}
        label="Notification actions"
        onClick={open}
      />
    </article>
  );
}
export function Activity() {
  const ui = useApp(),
    summary = useSummary();
  const [filter, set] = useScreenState<FilterMode>("filter", "all");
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
    (n) => !n.thread.isPrivate && n.event?.type !== "agent_run",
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
                ? " " + summary.data.notifications
                : ""}
            </button>
          </fieldset>
        </div>
      }
    >
      <State query={list}>
        {rows.map((n) => (
          <NotificationRow key={n.id} note={n} />
        ))}
        {!rows.length && !list.hasNextPage && (
          <Empty icon={BellIcon}>
            {filter === "unread"
              ? "You're all caught up."
              : "No notifications yet."}
          </Empty>
        )}
        {list.hasNextPage && (
          <More
            load={() => void list.fetchNextPage()}
            pending={list.isFetchingNextPage}
          />
        )}
      </State>
    </Page>
  );
}

function ChannelPicker({
  select,
  selected,
}: {
  select: (id: string) => void;
  selected: string;
}) {
  const channels = useRead(c.sentChannels, {}),
    [term, set] = useState("");
  return (
    <>
      <Filter value={term} onChange={set} placeholder="Find a conversation" />
      <Group>
        <Row
          label="All conversations"
          selected={!selected}
          onClick={() => select("")}
        />
        <State query={channels}>
          {channels.data
            ?.filter((v) => v.name.toLowerCase().includes(term.toLowerCase()))
            .map((v) => (
              <Row
                key={v.id}
                label={v.name}
                selected={selected === v.id}
                onClick={() => select(v.id)}
              />
            ))}
        </State>
      </Group>
    </>
  );
}
function FeedRow({ post }: { post: FeedPost }) {
  const ui = useApp();
  return (
    <Post
      post={post}
      unread={post.unread}
      location={
        <button
          type="button"
          onClick={() =>
            ui.go({
              kind: "channel",
              id: post.channelId,
              at: post.publishedAt ?? post.createdAt,
            })
          }
        >
          {post.location}
          {post.parentThreadId && post.parentFirstLine
            ? ` › ${post.parentFirstLine}`
            : ""}
        </button>
      }
    />
  );
}
type Continuation = {
  offset: number;
  before?: { postedAt: string; id: string };
};
export function Feed({ feed }: { feed: "Threads" | "Sent" | "Later" }) {
  const ui = useApp();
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
  const items = unique(publicThreads(list.data?.pages.flat()));
  const search = () => ui.go({ kind: "search", channel: channel || undefined });
  return (
    <Page
      header={
        <Header
          title={feed}
          action={
            <IconButton icon={SearchIcon} label="Search" onClick={search} />
          }
        />
      }
    >
      {feed === "Threads" && (
        <LineTabs
          label={feed}
          options={readModes}
          current={filter}
          select={set}
        />
      )}
      {feed === "Sent" && (
        <button
          className="m-filter-by"
          type="button"
          onClick={() =>
            ui.show(
              "Filter by conversation",
              <ChannelPicker
                selected={channel}
                select={(id) => {
                  choose(id);
                  ui.close();
                }}
              />,
              { large: true },
            )
          }
        >
          <span className="m-ellipsis">
            {channels.data?.find((v) => v.id === channel)?.name ||
              "All conversations"}
          </span>
          <ChevronDownIcon size={15} />
        </button>
      )}
      {feed === "Later" && (
        <LineTabs
          label={feed}
          current={completed ? "completed" : "saved"}
          options={[
            { value: "saved", label: "Saved" },
            { value: "completed", label: "Completed" },
          ]}
          select={(v) => change(v === "completed")}
        />
      )}
      <State query={list}>
        {items.map((post) => (
          <FeedRow key={post.id} post={post} />
        ))}
        {!items.length && !list.hasNextPage && (
          <Empty
            icon={
              feed === "Threads"
                ? MessagesSquareIcon
                : feed === "Sent"
                  ? SendIcon
                  : BookmarkIcon
            }
          >
            {feed === "Later"
              ? completed
                ? "No completed messages."
                : "Save messages to find them here."
              : feed === "Sent"
                ? "No sent messages."
                : filter === "unread"
                  ? "You're all caught up."
                  : "Threads you follow will appear here."}
          </Empty>
        )}
        {list.hasNextPage && (
          <More
            load={() => void list.fetchNextPage()}
            pending={list.isFetchingNextPage}
          />
        )}
      </State>
    </Page>
  );
}

export function Issues({ projectId }: { projectId?: string }) {
  const ui = useApp(),
    project = useProjects().data?.projects.find((v) => v.id === projectId);
  const [status, set] = useScreenState("status", "open");
  const statuses = [
    "in_progress",
    "need_review",
    "todo",
    "backlog",
    "completed",
    "closed",
  ] as const;
  const visible = statuses.filter(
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
  const rows = visible.flatMap((value) =>
    latest.filter((issue) => issue.status === value),
  );
  const options = ["open", "all", ...issueStatus.options].map((value) => ({
    value,
    label: value[0]?.toUpperCase() + value.slice(1).replaceAll("_", " "),
  }));
  return (
    <Page
      header={
        <Header
          title={projectId ? "Issues" : "My issues"}
          context={project?.name}
        />
      }
    >
      <LineTabs
        label="Issue status"
        current={status}
        options={options}
        select={set}
      />
      <State
        query={list}
        empty={!rows.length && !list.hasNextPage && "No matching issues."}
      >
        {rows.map((issue) => (
          <IssueRow
            key={issue.threadId}
            issue={issue}
            list
            open={() => ui.go({ kind: "thread", id: issue.threadId })}
          />
        ))}
        {list.hasNextPage && (
          <More
            load={() => void list.fetchNextPage()}
            pending={list.isFetchingNextPage}
          />
        )}
      </State>
    </Page>
  );
}

type Conditions = Omit<
  CommandInput<typeof searchCommands.threads>,
  "query" | "offset"
>;
function Filters({
  initial,
  apply,
}: {
  initial: Conditions;
  apply: (v: Conditions) => void;
}) {
  const ui = useApp(),
    projects = useProjects(),
    channels = useChannels(),
    dm = useDirects(),
    people = usePeople();
  const [v, set] = useState(initial);
  return (
    <form
      className="m-form"
      onSubmit={(e) => {
        e.preventDefault();
        apply(v);
        ui.close();
      }}
    >
      <label>
        Conversation
        <select
          value={v.channel ?? ""}
          onChange={(e) =>
            set({
              ...v,
              channel: e.target.value || undefined,
              project: undefined,
            })
          }
        >
          <option value="">All conversations</option>
          {unique([...(channels.data ?? []), ...(dm.data ?? [])]).map((ch) => (
            <option key={ch.id} value={ch.id}>
              {nameOf(ch, ui.me.member.id)}
            </option>
          ))}
        </select>
      </label>
      <label>
        Project
        <select
          value={v.project ?? ""}
          onChange={(e) =>
            set({
              ...v,
              project: e.target.value || undefined,
              channel: undefined,
            })
          }
        >
          <option value="">All projects</option>
          {projects.data?.projects.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </select>
      </label>
      <label>
        From
        <select
          value={v.author ?? ""}
          onChange={(e) => set({ ...v, author: e.target.value || undefined })}
        >
          <option value="">Everyone</option>
          {people.data?.members.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </select>
      </label>
      <label>
        Type
        <select
          value={v.type ?? "all"}
          onChange={(e) =>
            set({ ...v, type: searchType.parse(e.target.value) })
          }
        >
          <option value="all">All messages</option>
          <option value="top_level">Top-level threads</option>
          <option value="issue">Issues</option>
          <option value="pr">Pull requests</option>
        </select>
      </label>
      <label>
        Within
        <select
          value={v.date ?? "any"}
          onChange={(e) =>
            set({ ...v, date: searchDate.parse(e.target.value) })
          }
        >
          <option value="any">Any time</option>
          <option value="week">Past week</option>
          <option value="month">Past month</option>
          <option value="year">Past year</option>
        </select>
      </label>
      <label>
        Sort by
        <select
          value={v.sort ?? "relevance"}
          onChange={(e) =>
            set({ ...v, sort: searchSort.parse(e.target.value) })
          }
        >
          <option value="relevance">Relevance</option>
          <option value="newest">Newest first</option>
          <option value="oldest">Oldest first</option>
        </select>
      </label>
      <div className="m-footer-actions">
        <button className="m-ghost" type="button" onClick={() => set({})}>
          Reset
        </button>
        <button className="m-primary" type="submit">
          Apply filters
        </button>
      </div>
    </form>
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
  const [criteria, update] = useScreenState<Conditions>("filters", {
    channel: route.channel,
  });
  const query = useDebounced(term.trim());
  const valid = !!query && query.length <= 500;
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
    enabled: valid && section === "threads",
  });
  const channels = useRead(
    searchCommands.channels,
    { query },
    valid && section === "channels",
    "search",
  );
  const people = useRead(
    searchCommands.members,
    { query },
    valid && section === "people",
    "search",
  );
  const conditions = Object.values(criteria).filter(
    (v) => v && v !== "any" && v !== "all" && v !== "relevance",
  ).length;
  const rows = unique(
    results.data?.pages
      .flatMap((page) => page.results)
      .filter((v) => !v.isPrivate) ?? [],
  );
  const empty = "No matches.";
  return (
    <Page
      header={
        <>
          <Header
            title="Search"
            action={
              section === "threads" && (
                <button
                  className="m-filter-control"
                  type="button"
                  aria-label="Search filters"
                  onClick={() =>
                    ui.show(
                      "Filter messages",
                      <Filters initial={criteria} apply={update} />,
                    )
                  }
                >
                  <SlidersHorizontalIcon size={18} />
                  <Count value={conditions} />
                </button>
              )
            }
          />
          <Filter
            value={term}
            onChange={set}
            initial={!term}
            placeholder="Search workspace"
          />
          <LineTabs
            label="Search results"
            current={section}
            options={sections}
            select={choose}
          />
        </>
      }
    >
      {!valid ? (
        <Empty icon={SearchIcon}>
          {query
            ? "Use up to 500 characters."
            : "Search messages, channels and people."}
        </Empty>
      ) : (
        <>
          {section === "threads" && (
            <State
              query={results}
              empty={!rows.length && !results.hasNextPage && empty}
            >
              {rows.map((v) => (
                <button
                  className="m-hit"
                  type="button"
                  key={v.id}
                  onClick={() => ui.go(threadEntry(v.id, v.parent?.id))}
                >
                  <small>
                    {v.location} · {postDate(v.publishedAt ?? v.createdAt)}
                  </small>
                  <strong>{v.authorAgent || v.authorName}</strong>
                  {v.issue && (
                    <span>
                      {v.issue.identifier} · {v.issue.title}
                    </span>
                  )}
                  {v.parent && (
                    <small className="m-ellipsis">↳ {v.parent.firstLine}</small>
                  )}
                  <span>{highlight(v.snippet, v.highlights)}</span>
                </button>
              ))}
              {results.hasNextPage && (
                <More
                  pending={results.isFetchingNextPage}
                  load={() => void results.fetchNextPage()}
                />
              )}
            </State>
          )}
          {section === "channels" && (
            <State
              query={channels}
              empty={!channels.data?.results.length && empty}
            >
              <Group>
                {channels.data?.results.map((v) => (
                  <Row
                    key={v.id}
                    icon={HashIcon}
                    label={v.name}
                    detail={v.project?.name || v.description}
                    trail={<small>{v.memberCount}</small>}
                    onClick={() => ui.go({ kind: "channel", id: v.id })}
                  />
                ))}
              </Group>
            </State>
          )}
          {section === "people" && (
            <State
              query={people}
              empty={
                !people.data?.members.length &&
                !people.data?.groups.length &&
                empty
              }
            >
              <Group>
                {people.data?.members.map((v) => (
                  <Row
                    key={v.id}
                    icon={UserIcon}
                    label={v.name}
                    detail={v.email}
                    onClick={() => ui.show(v.name, <MessagePerson id={v.id} />)}
                  />
                ))}
                {people.data?.groups.map((v) => (
                  <Row
                    key={v.id}
                    icon={UsersRoundIcon}
                    label={v.name}
                    onClick={() => ui.go({ kind: "channel", id: v.id })}
                  />
                ))}
              </Group>
            </State>
          )}
        </>
      )}
    </Page>
  );
}
