import {
  useMutation,
  useMutationState,
  useQueryClient,
} from "@tanstack/react-query";
import { accountCommands } from "@work-system/protocol/account";
import { contextCommands } from "@work-system/protocol/context";
import { conversationCommands as c } from "@work-system/protocol/conversations";
import { issueCommands, projectCommands } from "@work-system/protocol/projects";
import { gemoji } from "gemoji";
import {
  BellIcon,
  BellOffIcon,
  BookmarkCheckIcon,
  BookmarkIcon,
  BookmarkMinusIcon,
  BookOpenTextIcon,
  CalendarIcon,
  ChevronRightIcon,
  CopyIcon,
  CornerLeftUpIcon,
  LinkIcon,
  ListTodoIcon,
  ListXIcon,
  type LucideIcon,
  MailIcon,
  MessageCircleIcon,
  PencilIcon,
  RotateCcwIcon,
  SendIcon,
  Share2Icon,
  SmilePlusIcon,
  SparklesIcon,
  TextCursorInputIcon,
  Trash2Icon,
  UserRoundIcon,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import type { Channel, Thread } from "./api";
import { messageOf, RequestError, refreshChat } from "./api";
import { DocumentBody } from "./body";
import { Composer, IssueSettings } from "./composer";
import { statusIcons, statusNames } from "./composer-issue";
import { visibleText } from "./composer-text";
import type { MenuEntry } from "./ios";
import { threadUrl } from "./links";
import {
  canEdit,
  canMarkUnread,
  deleteDescription,
  deleteScrollOffset,
  messageExcerpt,
} from "./message-menu";
import { appleUI, native } from "./native";
import { displayTime } from "./navigation";
import { openIssueEditor } from "./post-issue-entry";
import { issueAccess, issueDue } from "./post-issue-links";
import {
  type IssueDetail,
  PriorityMark,
  priorityNames,
} from "./post-issue-panel";
import { Share } from "./post-share";
import { pauseChannelReads } from "./reading";
import { Confirm, Filter, Group, IconButton, Problem, Row, State } from "./ui";
import { useApp, useCommand, useCopy, useRead } from "./workspace";
import "./message-menu.css";

const common = ["👍", "❤️", "🎉", "👀", "✅", "🙌", "👏", "😂"];
const smileys =
  "😀 😁 😄 😅 🤣 🙂 😉 😊 😍 🤔 😐 😴 😮 😢 😭 😡 🥳 🤯 😎 🤝 🙏 💪 👋 🤞".split(
    " ",
  );
const objects = "🔥 ✨ 💡 📌 📎 📈 📉 🧪 🛠️ 🚀 🐛 ⏰ 📅 💬 🔒 ⭐".split(" ");
const emojiLookup = new Map(
  gemoji.map((v) => [
    v.emoji,
    {
      label: v.description,
      words: [v.emoji, v.category, v.description, ...v.tags, ...v.names]
        .join(" ")
        .toLowerCase(),
    },
  ]),
);
const emojiStore = "work-system.mobile.reactions";
let recentEmoji: string[] | undefined;
function recent() {
  if (recentEmoji) return recentEmoji;
  try {
    const list: unknown = JSON.parse(localStorage.getItem(emojiStore) ?? "[]");
    if (Array.isArray(list)) {
      recentEmoji = Array.from(
        new Set<string>([
          ...list.filter((v) => typeof v === "string" && v.length <= 32),
          ...common,
        ]),
      ).slice(0, 8);
      return recentEmoji;
    }
  } catch {}
  return common;
}

export function useReaction(post: Thread, dismissPicker = false) {
  const action = useCommand();
  const ui = useApp();
  const picker = useRef<HTMLDivElement>(null);
  function toggle(emoji: string) {
    const mine = post.reactions.some((r) => r.emoji === emoji && r.mine);
    action.send(
      mine ? c.removeReaction : c.addReaction,
      {
        threadId: post.id,
        emoji,
      },
      () => {
        if (!mine) {
          recentEmoji = [emoji, ...recent().filter((e) => e !== emoji)].slice(
            0,
            8,
          );
          try {
            localStorage.setItem(emojiStore, JSON.stringify(recentEmoji));
          } catch {}
        }
        // A delayed inline toggle must not dismiss a newer menu or editor.
        if (
          dismissPicker &&
          picker.current?.isConnected &&
          !picker.current.closest("[hidden]")
        )
          ui.close();
      },
    );
  }
  return { toggle, picker, ...action };
}

export function PickReaction({
  post,
  short = false,
  palette = false,
}: {
  post: Thread;
  short?: boolean;
  palette?: boolean;
}) {
  const ui = useApp(),
    action = useReaction(post, true);
  const [term, set] = useState("");
  const [limit, more] = useState(0);
  const favorites = useMemo(recent, []);
  const options = useMemo(() => {
    if (short || (!limit && !term.trim())) return [];
    const parts = term.trim().toLowerCase().split(/\s+/);
    const featured = new Set([...favorites, ...smileys, ...objects]);
    return Array.from(emojiLookup)
      .filter(([emoji, { words }]) =>
        term.trim()
          ? parts.every((part) => words.includes(part))
          : !featured.has(emoji),
      )
      .map(([emoji]) => emoji);
  }, [term, short, favorites, limit]);
  function grid(emojis: string[]) {
    return (
      <div
        className="m-emoji-grid"
        data-short={short || undefined}
        ref={short ? action.picker : undefined}
      >
        {emojis.map((emoji) => (
          <button
            key={emoji}
            type="button"
            aria-label={
              palette
                ? `React with ${emojiLookup.get(emoji)?.label ?? emoji}`
                : undefined
            }
            aria-pressed={post.reactions.some(
              (r) => r.emoji === emoji && r.mine,
            )}
            disabled={action.pending}
            onClick={() => action.toggle(emoji)}
          >
            {emoji}
          </button>
        ))}
        {short && (
          <IconButton
            icon={SmilePlusIcon}
            label={palette ? "Add reaction" : "More emoji"}
            onClick={() =>
              ui.show("Add reaction", <PickReaction post={post} />, {
                large: true,
              })
            }
          />
        )}
      </div>
    );
  }
  if (short)
    return (
      <>
        {grid(favorites.slice(0, 6))}
        <Problem error={action.error} />
      </>
    );
  return (
    <div className="m-emoji-picker" ref={action.picker}>
      <Filter
        placeholder="Search emoji"
        value={term}
        onChange={(v) => {
          set(v);
          more(v.trim() ? 84 : 0);
        }}
      />
      {!term.trim() ? (
        <>
          <h3 className="m-emoji-title">Recent</h3>
          {grid(favorites)}
          <h3 className="m-emoji-title">Smileys</h3>
          {grid(smileys)}
          <h3 className="m-emoji-title">Objects</h3>
          {grid(objects)}
        </>
      ) : !options.length ? (
        <p role="status">No emoji found</p>
      ) : null}
      {limit > 0 && grid(options.slice(0, limit))}
      {(!limit || options.length > limit) && (
        <button
          type="button"
          className="m-more"
          onClick={() => more(limit + 140)}
        >
          Show more
        </button>
      )}
      <Problem error={action.error} />
    </div>
  );
}

function useDeleteThread() {
  const ui = useApp();
  const cache = useQueryClient();
  const key = [c.deleteThread.name, ui.entryId];
  return useMutation({
    mutationKey: key,
    mutationFn: (threadId: string) => ui.api.call(c.deleteThread, { threadId }),
    onError: (error) => {
      if (ui.route.kind === "feed") ui.toast(messageOf(error));
    },
    onSuccess: (_, threadId) => {
      if (
        ui.route.kind === "thread" &&
        ui.route.id === threadId &&
        !document.querySelector("dialog[open]")
      )
        ui.popRoute();
      void refreshChat(cache);
    },
  });
}

function postElement(id: string) {
  return document.querySelector<HTMLElement>(
    `article[data-post="${CSS.escape(id)}"]`,
  );
}

// The confirmation goes away on acceptance. The active timeline owns the
// working indicator and retry, even after the confirmation unmounts.
export function DeleteFeedback() {
  const ui = useApp();
  const retry = useDeleteThread();
  const changes = useMutationState({
    filters: { mutationKey: [c.deleteThread.name, ui.entryId] },
    select: ({ state }) => ({
      id: typeof state.variables === "string" ? state.variables : "",
      at: state.submittedAt,
      pending: state.status === "pending",
      error: state.error,
    }),
  });
  const latest = changes.at(-1);
  const [dismissed, dismiss] = useState(() => (latest?.error ? latest.at : 0));
  useEffect(() => {
    const rows = changes
      .filter((change) => change.pending)
      .map((change) => postElement(change.id));
    for (const row of rows) row?.setAttribute("data-removing", "");
    return () => {
      for (const row of rows) row?.removeAttribute("data-removing");
    };
  }, [changes]);
  useEffect(() => {
    if (!latest?.error) return;
    const timer = setTimeout(() => dismiss(latest.at), 6000);
    return () => clearTimeout(timer);
  }, [latest]);
  if (!latest?.error || latest.at <= dismissed) return null;
  return (
    <div className="m-delete-feedback">
      <div className="f-toast in" role="alert">
        <div>
          Couldn't delete this thread.
          <small>
            {latest.error instanceof RequestError && latest.error.status > 0
              ? messageOf(latest.error)
              : "Can't reach the server."}
          </small>
        </div>
        <button
          type="button"
          disabled={retry.isPending}
          onClick={() => retry.mutate(latest.id)}
        >
          Try again
        </button>
      </div>
    </div>
  );
}

function Delete({ post }: { post: Thread }) {
  const task = useDeleteThread(),
    ui = useApp();
  const accepted = useRef(false);
  const detail = useRead(c.getThread, { threadId: post.id }, false);
  const isRoot = ui.route.kind === "thread" && ui.route.id === post.id;
  const privateReplies =
    isRoot && detail.data?.thread.id === post.id
      ? (detail.data.visiblePrivateDirectReplies ?? 0)
      : 0;
  useEffect(() => {
    if (appleUI) return;
    const row = postElement(post.id);
    if (!row) return;
    row.setAttribute("data-deleting", "");
    const box = document.querySelector("dialog[open]")?.getBoundingClientRect();
    const port = row.closest(".m-scroll");
    if (port && box) {
      port.scrollTop += deleteScrollOffset(
        row.getBoundingClientRect(),
        box,
        port.getBoundingClientRect(),
        port.scrollHeight - port.clientHeight - port.scrollTop,
      );
    }
    return () => row.removeAttribute("data-deleting");
  }, [post.id]);
  return (
    <div className="m-delete-confirm">
      <Confirm
        action="Delete"
        danger
        pending={task.isPending}
        description={
          appleUI
            ? "Delete this message? This action can’t be undone."
            : deleteDescription(
                {
                  body: post.body,
                  replyCount: Math.max(0, post.replyCount - privateReplies),
                },
                ui.api.origin,
              )
        }
        onAccept={() => {
          if (accepted.current) return;
          accepted.current = true;
          task.mutate(post.id);
          ui.close();
        }}
      />
    </div>
  );
}

function Edit({ post }: { post: Thread }) {
  const state = useRead(c.getChannel, { channelId: post.channelId }),
    ui = useApp();
  return (
    <State query={state}>
      {state.data && (
        <Composer
          channel={state.data}
          edit={post}
          onSent={ui.close}
          cancel={ui.close}
        />
      )}
    </State>
  );
}

const parts = {
  preceding: "Earlier context",
  body: "This message",
  following: "Replies",
} as const;
export function Context({ id }: { id: string }) {
  const [selected, select] = useState<keyof typeof parts>("preceding");
  const state = useRead(contextCommands.getThread, {
    threadId: id,
    parts: [selected],
    summariesOnly: true,
  });
  const data = state.data;
  const summary = data?.summaries[selected];
  const oldEnvelope =
    selected === "preceding" &&
    data?.preceding !== undefined &&
    !summary?.editedBy;
  return (
    <section className="m-form">
      <label>
        Thread context
        <select
          value={selected}
          onChange={(e) => {
            const value = e.target.value;
            if (
              value === "preceding" ||
              value === "body" ||
              value === "following"
            )
              select(value);
          }}
        >
          {Object.entries(parts).map(([value, label]) => (
            <option key={value} value={value}>
              {label}
            </option>
          ))}
        </select>
      </label>
      <State query={state}>
        {oldEnvelope ? (
          <p>This summary isn’t available on this workspace version.</p>
        ) : summary?.summary ? (
          <DocumentBody source={summary.summary} />
        ) : (
          <p>Sent as written. No summary yet.</p>
        )}
      </State>
    </section>
  );
}

function MakeIssue({ post, projectId }: { post: Thread; projectId?: string }) {
  const ui = useApp(),
    action = useCommand();
  return (
    <>
      <IssueSettings
        apply={(issue) => {
          if (issue)
            action.send(
              issueCommands.attach,
              { threadId: post.id, ...issue },
              (v) => {
                ui.close();
                ui.toast(`Created ${v.identifier}`);
              },
            );
        }}
        action="Create issue"
        projectId={projectId}
      />
      <Problem error={action.error} />
    </>
  );
}

type IssueAction = MenuEntry & {
  icon?: LucideIcon;
  drill?: boolean;
  priority?: IssueDetail["priority"];
};

function useIssueActions(
  threadId: string,
  enabled: boolean,
  task: ReturnType<typeof useCommand>,
  copy: ReturnType<typeof useCopy>,
) {
  const ui = useApp();
  const detail = useRead(issueCommands.get, { threadId }, enabled);
  const issue =
    enabled &&
    detail.isSuccess &&
    !detail.data.isPrivate &&
    detail.data.threadId === threadId
      ? detail.data
      : undefined;
  const projects = useRead(projectCommands.list, {}, !!issue, "files");
  const members = useRead(
    accountCommands.listMembers,
    { includeDeactivated: true },
    !!issue?.assigneeId,
    "members",
  );
  const groups: IssueAction[][] = [];
  if (issue) {
    const access = issueAccess(
      issue,
      projects.isSuccess ? projects.data.projects : undefined,
    );
    const busy = !!issue.titlePending || task.pending;
    const edit = (field: Parameters<typeof openIssueEditor>[2]) => () =>
      openIssueEditor(ui, threadId, field);
    const owner = members.isSuccess
      ? members.data.members.find((person) => person.id === issue.assigneeId)
      : undefined;
    const fields: IssueAction[] = [];
    if (access.status)
      fields.push({
        title: "Change status",
        subtitle: statusNames[issue.status],
        icon: statusIcons[issue.status],
        drill: true,
        disabled: busy,
        run: edit("Status"),
      });
    if (access.edit)
      fields.push(
        {
          title: "Set priority",
          subtitle: priorityNames[issue.priority],
          priority: issue.priority,
          drill: true,
          disabled: busy,
          run: edit("Priority"),
        },
        {
          title: "Set due date",
          subtitle: issueDue(issue)?.label,
          icon: CalendarIcon,
          image: "calendar",
          disabled: busy,
          run: edit("Due date"),
        },
        {
          title: "Assign to…",
          subtitle:
            owner?.name ??
            (issue.assigneeId ? "Current assignee" : "No assignee"),
          icon: UserRoundIcon,
          drill: true,
          disabled: busy,
          run: edit("Assignee"),
        },
      );
    if (fields.length) groups.push(fields);
    const titles: IssueAction[] = [];
    if (access.edit)
      titles.push(
        {
          title: "Rename issue",
          icon: TextCursorInputIcon,
          image: "character.cursor.ibeam",
          disabled: busy,
          run: edit("Title"),
        },
        {
          title: "Regenerate title",
          icon: SparklesIcon,
          image: "sparkles",
          disabled: busy,
          run: () => task.send(issueCommands.regenerateTitle, { threadId }),
        },
      );
    titles.push({
      title: "Copy issue ID",
      icon: CopyIcon,
      image: "doc.on.doc",
      disabled: task.pending,
      run: () => {
        copy(issue.identifier);
        ui.close();
      },
    });
    groups.push(titles);
    if (access.remove)
      groups.push([
        {
          title: "Remove issue",
          icon: ListXIcon,
          image: "checklist",
          destructive: true,
          disabled: busy,
          run: edit("Remove issue"),
        },
      ]);
  }
  return { issue, groups, error: task.error };
}

function IssueActions({ threadId }: { threadId: string }) {
  const task = useCommand();
  const copy = useCopy();
  const { groups, error } = useIssueActions(threadId, true, task, copy);
  return (
    <div className="m-issue-actions">
      {groups.map((group) => (
        <div key={group[0]?.title}>
          {group.map(
            ({
              title,
              subtitle,
              disabled,
              destructive,
              drill,
              icon: Icon,
              priority,
              run,
            }) => (
              <button
                type="button"
                key={title}
                disabled={disabled}
                data-danger={destructive || undefined}
                onClick={run}
              >
                {priority ? (
                  <PriorityMark value={priority} size={24} />
                ) : (
                  Icon && <Icon size={24} strokeWidth={1.75} aria-hidden />
                )}
                <span>
                  {title}
                  {subtitle && <small>{subtitle}</small>}
                </span>
                {drill && <ChevronRightIcon size={18} aria-hidden />}
              </button>
            ),
          )}
        </div>
      ))}
      <Problem error={error} />
    </div>
  );
}

type PostCommand = MenuEntry & { icon: LucideIcon };
export function useMessageMenu(
  post: Thread,
  channel?: Channel,
  onReply?: () => void,
  onMarkUnread?: () => void,
  issueIdentifier?: string,
  expanded = false,
) {
  const ui = useApp(),
    copy = useCopy(),
    task = useCommand(),
    reaction = useReaction(post);
  const threadId = post.id,
    input = { threadId };
  const link = threadUrl(ui.api.origin, post.id);
  const grouped = appleUI || expanded;
  const active = !post.isPrivate && !post.deletedAt && post.type !== "activity";
  const writable =
    active &&
    !channel?.archived &&
    (post.subChannel?.canPost ?? channel?.canPost) === true;
  const own = writable && canEdit(post, ui.me.member.id);
  // Project access is independent of the channel's posting grant.
  const actions = useIssueActions(
    threadId,
    active && (post.isIssue ?? !!issueIdentifier),
    task,
    copy,
  );
  const issue = actions.issue;
  const open = (title: string, body: React.ReactNode, large = false) =>
    ui.show(title, body, { nested: true, large });
  const error = task.error ?? reaction.error;
  const toast = ui.toast;
  useEffect(() => {
    if (error && appleUI) toast(messageOf(error));
  }, [error, toast]);
  const main: PostCommand[] = [],
    links: PostCommand[] = [],
    context: PostCommand[] = [],
    edit: PostCommand[] = [],
    status: PostCommand[] = [],
    remove: PostCommand[] = [];
  if (writable)
    main.push({
      icon: MessageCircleIcon,
      image: "message",
      title: "Reply",
      run: () => {
        ui.close();
        if (onReply) onReply();
        else ui.go({ kind: "thread", id: threadId, reply: true });
      },
    });
  if (active && !post.dataReviewDiscussion)
    main.push({
      title: "Share",
      icon: SendIcon,
      image: "paperplane",
      run: () =>
        ui.show("Share thread", <Share post={post} />, { large: true }),
    });
  const copyLink: PostCommand = {
    title: "Copy link",
    icon: LinkIcon,
    image: "link",
    run: () => {
      copy(link);
      ui.close();
    },
  };
  if (!grouped || !post.body || !active) main.push(copyLink);
  else links.push(copyLink);
  if (post.body && active)
    main.push({
      title: "Copy text",
      icon: CopyIcon,
      image: "doc.on.doc",
      run: () => {
        copy(visibleText(post.body, ui.api.origin));
        ui.close();
      },
    });
  links.push({
    title: grouped ? "Send link…" : "Share link…",
    subtitle: grouped ? "To another app" : undefined,
    icon: Share2Icon,
    image: "square.and.arrow.up",
    run: () =>
      task.run(async () => {
        await native("share", { text: link });
        ui.close();
      }),
  });
  context.push({
    title: "View context",
    icon: BookOpenTextIcon,
    image: "book",
    run: () => open("Thread context", <Context id={threadId} />, true),
  });
  const parent = post.parentThreadId;
  if (parent && !(ui.route.kind === "thread" && ui.route.id === parent))
    context.push({
      title: grouped ? "Open parent thread" : "View parent",
      icon: CornerLeftUpIcon,
      image: "bubble.left.and.bubble.right",
      run: () => ui.go({ kind: "thread", id: parent, target: threadId }),
    });
  if (canMarkUnread(post, channel))
    status.push({
      title: "Mark as unread",
      icon: MailIcon,
      image: "envelope",
      run: () =>
        task.send(
          c.markRead,
          { threadId, channelId: post.channelId, unread: true },
          () => {
            pauseChannelReads(ui.screens, post.channelId);
            for (const screen of ui.screens.values()) {
              if (screen.get("timeline-channel") === post.channelId)
                screen.set("channel-divider", threadId);
            }
            onMarkUnread?.();
            ui.close();
            ui.toast("Marked as unread");
          },
        ),
    });
  if (active) {
    status.push({
      title:
        (post.isFollowing ? "Unfollow" : "Follow") + (grouped ? " thread" : ""),
      icon: post.isFollowing ? BellOffIcon : BellIcon,
      image: post.isFollowing ? "bell.slash" : "bell",
      run: () => task.send(post.isFollowing ? c.unfollow : c.follow, input),
    });
    status.push({
      title: post.savedState ? "Remove from Later" : "Save for later",
      icon: post.savedState ? BookmarkMinusIcon : BookmarkIcon,
      image: post.savedState ? "bookmark.slash" : "bookmark",
      run: () => task.send(post.savedState ? c.unsave : c.save, input),
    });
    if (post.savedState)
      status.push({
        title:
          post.savedState === "saved" ? "Mark completed" : "Move back to Later",
        icon: post.savedState === "saved" ? BookmarkCheckIcon : RotateCcwIcon,
        image:
          post.savedState === "saved"
            ? "checkmark.circle"
            : "arrow.uturn.backward",
        run: () =>
          task.send(c.complete, {
            threadId,
            completed: post.savedState === "saved",
          }),
      });
  }
  if (own)
    edit.push({
      title: "Edit",
      icon: PencilIcon,
      image: "pencil",
      run: () => open("Edit message", <Edit post={post} />),
    });
  if (issue && (!issueIdentifier || issueIdentifier === issue.identifier)) {
    const title = `Issue ${issue.identifier}`;
    edit.push({
      title,
      icon: ListTodoIcon,
      children: actions.groups,
      run: () => open(title, <IssueActions threadId={threadId} />),
    });
  }
  if (active && post.canCreateIssue && !post.isIssue && !issueIdentifier)
    edit.push({
      title: grouped ? "Create new issue" : "Create issue",
      icon: ListTodoIcon,
      image: "checklist",
      run: () =>
        open(
          "Create issue",
          <MakeIssue post={post} projectId={channel?.projectId ?? undefined} />,
        ),
    });
  if (own)
    remove.push({
      title: "Delete",
      icon: Trash2Icon,
      image: "trash",
      destructive: true,
      run: () =>
        appleUI
          ? open("Delete message?", <Delete post={post} />)
          : ui.show("Delete this thread?", <Delete post={post} />, {
              dialog: true,
            }),
    });
  const sections = [status, links, context, edit, remove].filter(
    (group) => group.length,
  );
  const groups = [
    [...main, ...links, ...context],
    [...status, ...edit],
    remove,
  ].filter((group) => group.length);
  let nativeGroups: MenuEntry[][] = groups;
  if (appleUI && active) {
    const palette: MenuEntry[] = (writable ? recent() : [])
      .slice(0, 3)
      .map((emoji) => ({
        title: emoji,
        selected: post.reactions.some((r) => r.emoji === emoji && r.mine),
        disabled: reaction.pending,
        run: () => reaction.toggle(emoji),
      }));
    palette.push({
      title: "Add reaction",
      image: "face.smiling",
      run: () =>
        ui.show("Add reaction", <PickReaction post={post} />, { large: true }),
    });
    const small = writable
      ? palette.map((entry): MenuEntry => ({ ...entry, rowSize: "small" }))
      : [];
    const medium = main.map(
      (entry): MenuEntry => ({ ...entry, rowSize: "medium" }),
    );
    nativeGroups = [small, medium, ...sections].filter((group) => group.length);
  }
  return {
    active,
    writable,
    own,
    main,
    sections,
    groups,
    nativeGroups,
    error,
    pending: task.pending,
  };
}
export function PostActions({
  post,
  channel,
  author,
  avatar,
  issueIdentifier,
  onReply,
  onMarkUnread,
}: {
  post: Thread;
  channel?: Channel;
  author: string;
  avatar: React.ReactNode;
  issueIdentifier?: string;
  onReply?: () => void;
  onMarkUnread?: () => void;
}) {
  const ui = useApp();
  const [expanded, expand] = useState(false);
  const heading = useRef<HTMLDivElement>(null);
  const menu = useMessageMenu(
    post,
    channel,
    onReply,
    onMarkUnread,
    issueIdentifier,
    expanded,
  );
  useEffect(() => {
    if (expanded || ui.api.platform !== "android" || !menu.own) return;
    const port = heading.current?.closest(".m-sheet-body");
    if (!port) return;
    const onScroll = () => {
      if (port.scrollTop > 0 && !port.contains(document.activeElement))
        expand(true);
    };
    port.addEventListener("scroll", onScroll, { passive: true });
    return () => port.removeEventListener("scroll", onScroll);
  }, [expanded, ui.api.platform, menu.own]);
  if (expanded) {
    const when = post.publishedAt ?? post.createdAt;
    return (
      <section className="m-message-menu" aria-label={`Message from ${author}`}>
        <div className="m-message-excerpt" aria-hidden>
          {avatar}
          <div>
            <b>
              {author}
              <time dateTime={when}>
                {new Date(when).toLocaleTimeString("en-US", {
                  hour: "numeric",
                  minute: "2-digit",
                })}
              </time>
            </b>
            <span>{messageExcerpt(post.body, ui.api.origin)}</span>
          </div>
        </div>
        {menu.writable && (
          <fieldset aria-label="Reactions">
            <PickReaction post={post} short palette />
          </fieldset>
        )}
        <div className="m-message-tiles">
          {menu.main.map(({ title, icon: Icon, run }) => (
            <button
              type="button"
              key={title}
              onClick={run}
              disabled={menu.pending}
              aria-label={
                title === "Share" ? "Share to a channel or DM" : undefined
              }
            >
              <Icon size={22} strokeWidth={1.75} aria-hidden />
              <span>{title}</span>
            </button>
          ))}
        </div>
        <Problem error={menu.error} />
        {menu.sections.map((group, index) => (
          <div key={group[0]?.title}>
            {index > 0 && <div className="f-menu-sep" />}
            {group.map(
              ({ title, subtitle, icon: Icon, children, destructive, run }) => (
                <button
                  type="button"
                  className="f-menu-row"
                  key={title}
                  data-danger={destructive || undefined}
                  aria-haspopup={children ? "dialog" : undefined}
                  disabled={menu.pending}
                  onClick={run}
                >
                  <Icon size={20} strokeWidth={1.75} aria-hidden />
                  <span>
                    {title}
                    {subtitle && <small>{subtitle}</small>}
                  </span>
                  {children && (
                    <ChevronRightIcon
                      size={18}
                      strokeWidth={1.75}
                      aria-hidden
                    />
                  )}
                </button>
              ),
            )}
          </div>
        ))}
      </section>
    );
  }
  return (
    <>
      <div className="m-menu-byline" ref={heading}>
        <strong>{author}</strong>
        <small>{displayTime(post.createdAt)}</small>
      </div>
      {menu.writable && <PickReaction post={post} short />}
      <Problem error={menu.error} />
      {menu.groups.map((group) => (
        <Group key={group[0]?.title}>
          {group.map((item) => (
            <Row
              key={item.title}
              icon={item.icon}
              label={item.title}
              arrow={!!item.children}
              aria-haspopup={item.children ? "dialog" : undefined}
              danger={item.destructive}
              disabled={menu.pending}
              onClick={item.run}
            />
          ))}
        </Group>
      ))}
    </>
  );
}
