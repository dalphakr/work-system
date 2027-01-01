import { accountCommands } from "@work-system/protocol/account";
import { conversationCommands as c } from "@work-system/protocol/conversations";
import { issueCommands, projectCommands } from "@work-system/protocol/projects";
import {
  hasOriginalTranscript,
  originalTranscriptLabel,
} from "@work-system/ui/patterns/transcription/original-action";
import { gemoji } from "gemoji";
import {
  BellIcon,
  BellOffIcon,
  BookmarkIcon,
  BookmarkMinusIcon,
  BookOpenTextIcon,
  CalendarIcon,
  CheckIcon,
  ChevronRightIcon,
  CopyIcon,
  CornerLeftUpIcon,
  FileTextIcon,
  LinkIcon,
  ListTodoIcon,
  ListXIcon,
  LockOpenIcon,
  type LucideIcon,
  MailIcon,
  MessageCircleIcon,
  PencilIcon,
  SearchIcon,
  SendIcon,
  Share2Icon,
  SmilePlusIcon,
  SparklesIcon,
  TextCursorInputIcon,
  Trash2Icon,
  UserRoundIcon,
  UserRoundPenIcon,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import type { Channel, Thread } from "./api";
import { messageOf, unavailable } from "./api";
import { Composer, IssueSettings } from "./composer";
import { statusIcons, statusNames } from "./composer-issue";
import { visibleText } from "./composer-text";
import type { MenuEntry } from "./ios";
import { threadUrl } from "./links";
import { useDeleteThread } from "./message-delete";
import {
  canEdit,
  canMarkUnread,
  deleteDescription,
  deleteScrollOffset,
  messageExcerpt,
} from "./message-menu";
import { MessageShareDialog } from "./message-share-dialog";
import { appleUI, native } from "./native";
import { openIssueEditor } from "./post-issue-entry";
import { issueAccess, issueDue } from "./post-issue-links";
import {
  type IssueDetail,
  PriorityMark,
  priorityNames,
} from "./post-issue-panel";
import { PrivateBadge } from "./private-badge";
import { usePublication } from "./private-publication";
import { readableBranch, visibleTo } from "./private-threads";
import { pauseChannelReads } from "./reading";
import { isRecordingRoot, unidentified } from "./transcription";
import { showTranscript } from "./transcription-dialog";
import { Confirm, Filter, Problem, State } from "./ui";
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
  post: initial,
  short = false,
}: {
  post: Thread;
  short?: boolean;
}) {
  // A sheet retains the post from the tap that opened it. Observe this one
  // thread while the picker is mounted so other devices can update both the
  // check marks and the choice between adding and removing a reaction.
  const ui = useApp();
  const live = useRead(c.getThread, { threadId: initial.id });
  const post = live.data?.thread ?? initial;
  const action = useReaction(post, true);
  const blocked =
    unavailable(live.error) ||
    !!post.deletedAt ||
    (post.isPrivate && post.authorId !== ui.me.member.id);
  useEffect(() => {
    const node = action.picker.current;
    if (blocked && node?.isConnected && !node.closest("[hidden]")) ui.close();
  }, [blocked, action.picker, ui]);
  const [term, set] = useState("");
  const [limit, more] = useState(0);
  const gridRef = useRef<HTMLDivElement>(null);
  const favorites = useMemo(recent, []);
  const selected = new Set(
    post.reactions.filter((r) => r.mine).map((r) => r.emoji),
  );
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
              short
                ? `React with ${emojiLookup.get(emoji)?.label ?? emoji}`
                : undefined
            }
            aria-pressed={selected.has(emoji)}
            disabled={action.pending || blocked}
            onClick={() => action.toggle(emoji)}
          >
            {short ? emoji : <span>{emoji}</span>}
            {!short && selected.has(emoji) && (
              <span aria-hidden className="m-emoji-check">
                <CheckIcon strokeWidth={3} size={11} />
              </span>
            )}
          </button>
        ))}
        {short && (
          <button
            type="button"
            aria-label="Add reaction"
            disabled={action.pending || blocked}
            onClick={() =>
              ui.show("Add reaction", <PickReaction post={post} />, {
                large: true,
              })
            }
          >
            <SmilePlusIcon size={22} strokeWidth={1.75} aria-hidden />
          </button>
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
          if (gridRef.current) gridRef.current.scrollTop = 0;
          set(v);
          more(v.trim() ? 84 : 0);
        }}
      />
      <div className="m-emoji-results" ref={gridRef}>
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
      </div>
      <Problem error={action.error} />
    </div>
  );
}

function postElement(id: string) {
  return document.querySelector<HTMLElement>(
    `article[data-post="${CSS.escape(id)}"]`,
  );
}

function Delete({ post }: { post: Thread }) {
  const task = useDeleteThread(),
    ui = useApp();
  const accepted = useRef(false);
  useEffect(() => {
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
          isRecordingRoot(post)
            ? "This deletes the transcript and its transcribed replies. Replies written by people will stay. This can't be undone."
            : deleteDescription(
                {
                  body: post.body,
                  replyCount: post.replyCount,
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

function EditFallback({ post }: { post: Thread }) {
  const state = useRead(c.getChannel, { channelId: post.channelId }),
    ui = useApp();
  const denied =
    unavailable(state.error) ||
    (state.data && (!state.data.canPost || state.data.archived));
  useEffect(() => {
    if (denied) ui.close();
  }, [denied, ui.close]);
  if (denied) return null;
  if (!state.data) return <State query={state} />;
  return (
    <Composer
      channel={state.data}
      edit={post}
      onSent={ui.close}
      cancel={ui.close}
    />
  );
}

function MakeIssue({ post, projectId }: { post: Thread; projectId?: string }) {
  const ui = useApp(),
    action = useCommand();
  return (
    <>
      <IssueSettings
        privatePost={post.isPrivate}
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
    enabled && detail.isSuccess && detail.data.threadId === threadId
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
          image: "person",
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
export function useShareThread(post: Thread) {
  const ui = useApp();
  return () => {
    if (
      post.isPrivate ||
      post.dataReviewDiscussion ||
      post.deletedAt ||
      post.type === "activity"
    )
      return;
    ui.show("Share thread", <MessageShareDialog post={post} />, {
      large: true,
      fullScreen: ui.api.platform === "android",
    });
  };
}

export function useMessageMenu(
  post: Thread,
  channel?: Channel,
  onReply?: () => void,
  onMarkUnread?: () => void,
  issueIdentifier?: string,
  onEdit?: (post: Thread) => void,
) {
  const share = useShareThread(post);
  const ui = useApp(),
    copy = useCopy(),
    task = useCommand(),
    reaction = useReaction(post);
  const threadId = post.id,
    input = { threadId };
  const link = threadUrl(ui.api.origin, post.id);
  const active =
    visibleTo(post, ui.me.member.id) &&
    !post.deletedAt &&
    post.type !== "activity";
  const writable =
    active &&
    !channel?.archived &&
    (post.subChannel?.canPost ?? channel?.canPost) === true;
  const own = writable && canEdit(post, ui.me.member.id);
  const publication = usePublication(post, writable);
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
    replyEdit: PostCommand[] = [],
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
        if (onReply) {
          // The modal still owns focus until React commits its removal.
          if (document.querySelector("dialog[open]"))
            requestAnimationFrame(onReply);
          else onReply();
        } else ui.go({ kind: "thread", id: threadId, reply: true });
      },
    });
  if (active && !post.dataReviewDiscussion)
    main.push({
      title: "Share",
      icon: SendIcon,
      image: "paperplane",
      disabled: post.isPrivate,
      subtitle: post.isPrivate
        ? "Make this thread public to share it."
        : "To a channel or DM",
      run: share,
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
  if (!post.body || !active) main.push(copyLink);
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
    title: "Send link…",
    subtitle: "To another app",
    icon: Share2Icon,
    image: "square.and.arrow.up",
    run: () =>
      task.run(async () => {
        await native("share", { text: link });
        ui.close();
      }),
  });
  if (active)
    context.push({
      title: "View context",
      icon: BookOpenTextIcon,
      image: "book",
      run: () => ui.go({ kind: "context", id: threadId }),
    });
  const record = post.transcription;
  if (active && record && hasOriginalTranscript(post)) {
    context.push({
      title: originalTranscriptLabel,
      image: "doc.text",
      icon: FileTextIcon,
      run: () => showTranscript(ui, post),
    });
    if (isRecordingRoot(post))
      context.push({
        title: "Search transcript",
        image: "magnifyingglass",
        icon: SearchIcon,
        run: () => showTranscript(ui, post, "search"),
      });
    else if (
      record.turn &&
      record.canManage &&
      writable &&
      post.authorId === ui.me.member.id
    )
      context.push({
        title: unidentified(record.turn.speaker)
          ? "Identify speaker…"
          : "Change speaker…",
        image: "person.crop.circle.badge.pencil",
        icon: UserRoundPenIcon,
        run: () => showTranscript(ui, post, "identify"),
      });
  }
  const parent = post.parentThreadId;
  if (parent && !(ui.route.kind === "thread" && ui.route.id === parent))
    context.push({
      title: "Open parent thread",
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
      title: post.isFollowing ? "Unfollow thread" : "Follow thread",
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
  }
  if (own)
    (parent ? replyEdit : edit).push({
      title: "Edit",
      icon: PencilIcon,
      image: "pencil",
      run: () => {
        if (onEdit) {
          ui.close();
          onEdit(post);
        } else ui.show("Edit message", <EditFallback post={post} />);
      },
    });
  if (publication)
    edit.push({
      title: "Make public",
      icon: LockOpenIcon,
      image: "lock.open",
      ...publication,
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
      title: "Create new issue",
      icon: ListTodoIcon,
      image: "checklist",
      run: () =>
        open(
          "Create issue",
          <MakeIssue post={post} projectId={channel?.projectId ?? undefined} />,
        ),
    });
  if (
    own ||
    (writable &&
      record?.canManage &&
      isRecordingRoot(post) &&
      post.authorId === ui.me.member.id)
  )
    remove.push({
      title: "Delete",
      icon: Trash2Icon,
      image: "trash",
      destructive: true,
      run: () =>
        ui.show("Delete this thread?", <Delete post={post} />, {
          dialog: true,
        }),
    });
  // Group context and issue actions on the compact iPhone reply menu.
  // Keep Edit beside the quick actions and destructive actions separate.
  const related =
    appleUI && parent && own ? [[...context, ...edit]] : [context, edit];
  const sections = (
    post.isPrivate
      ? [links, [...context, ...status], [...replyEdit, ...edit, ...remove]]
      : [replyEdit, status, links, ...related, remove]
  ).filter((group) => group.length);
  let nativeGroups: MenuEntry[][] = [main, ...sections].filter(
    (group) => group.length,
  );
  if (appleUI && active && !post.isPrivate) {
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
    // Only reactions use compact tiles. Commands with subtitles need a full row.
    nativeGroups = [small, main, ...sections].filter((group) => group.length);
  }
  return {
    writable,
    main,
    sections,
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
  onEdit,
}: {
  post: Thread;
  channel?: Channel;
  author: string;
  avatar: React.ReactNode;
  issueIdentifier?: string;
  onReply?: () => void;
  onMarkUnread?: () => void;
  onEdit?: (post: Thread) => void;
}) {
  const ui = useApp();
  const [expanded, expand] = useState(false);
  const current = useRead(c.getThread, { threadId: post.id }, post.isPrivate);
  const revoked =
    post.isPrivate &&
    (unavailable(current.error) ||
      (!!current.data &&
        (!readableBranch(current.data, ui.me.member.id) ||
          current.data.thread.deletedAt ||
          !current.data.thread.isPrivate)));
  useEffect(() => {
    if (revoked) ui.close();
  }, [revoked, ui.close]);
  const menu = useMessageMenu(
    post,
    channel,
    onReply,
    onMarkUnread,
    issueIdentifier,
    onEdit,
  );
  const when = post.publishedAt ?? post.createdAt;
  if (revoked) return null;
  return (
    <div className="m-message-menu" data-expanded={expanded || undefined}>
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
            {post.isPrivate && <PrivateBadge />}
          </b>
          <span>{messageExcerpt(post.body, ui.api.origin)}</span>
        </div>
      </div>
      <div
        className="m-message-options"
        onScroll={
          expanded
            ? undefined
            : (event) => {
                if (event.currentTarget.scrollTop > 0) expand(true);
              }
        }
      >
        {menu.writable && (
          <fieldset aria-label="Reactions">
            <PickReaction post={post} short />
          </fieldset>
        )}
        <div className="m-message-tiles">
          {menu.main.map(({ title, icon: Icon, disabled, run }) => (
            <button
              type="button"
              key={title}
              onClick={run}
              disabled={menu.pending || disabled}
              aria-description={
                title === "Share" && disabled
                  ? "Make this thread public to share it."
                  : undefined
              }
              aria-label={
                title === "Share" ? "Share to a channel or DM" : undefined
              }
            >
              <Icon size={22} strokeWidth={1.75} aria-hidden />
              <span>{title}</span>
            </button>
          ))}
        </div>
        {post.isPrivate && menu.main.some((item) => item.title === "Share") && (
          <p className="private-share-reason">
            Make this thread public to share it.
          </p>
        )}
        <Problem error={menu.error} />
        {menu.sections.map((group, index) => (
          <div key={group[0]?.title}>
            {index > 0 && <div className="f-menu-sep" />}
            {group.map(
              ({
                title,
                subtitle,
                icon: Icon,
                children,
                destructive,
                disabled,
                run,
              }) => (
                <button
                  type="button"
                  className="f-menu-row"
                  key={title}
                  data-danger={destructive || undefined}
                  aria-haspopup={children ? "dialog" : undefined}
                  disabled={menu.pending || disabled}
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
      </div>
    </div>
  );
}
