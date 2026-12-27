import { contextCommands } from "@work-system/protocol/context";
import { conversationCommands as c } from "@work-system/protocol/conversations";
import { issueCommands } from "@work-system/protocol/projects";
import { gemoji } from "gemoji";
import {
  BellIcon,
  BellOffIcon,
  BookmarkIcon,
  BookmarkMinusIcon,
  BookOpenTextIcon,
  CheckIcon,
  CopyIcon,
  LinkIcon,
  ListTodoIcon,
  type LucideIcon,
  MailOpenIcon,
  MessageCircleIcon,
  MessagesSquareIcon,
  PencilIcon,
  RotateCcwIcon,
  SendIcon,
  ShareIcon,
  SmilePlusIcon,
  Trash2Icon,
} from "lucide-react";
import { useEffect, useState } from "react";
import type { Channel, Thread } from "./api";
import { messageOf } from "./api";
import { DocumentBody } from "./body";
import { Composer, IssueSettings } from "./composer";
import { visibleText } from "./composer-text";
import type { MenuEntry } from "./ios";
import { threadUrl } from "./links";
import { appleUI, native } from "./native";
import { displayTime } from "./navigation";
import { EditIssue } from "./post-issue";
import { Share } from "./post-share";
import { pauseChannelReads } from "./reading";
import { Confirm, Filter, Group, IconButton, Problem, Row, State } from "./ui";
import { useApp, useCommand, useCopy, useRead } from "./workspace";

const common = ["👍", "❤️", "🎉", "👀", "👏", "✅", "🙌", "😂"];
const smileys =
  "😀 😁 😄 😅 🤣 🙂 😉 😊 😍 🤔 😐 😴 😮 😢 😭 😡 🥳 🤯 😎 🤝 🙏 💪 👋 🤞".split(
    " ",
  );
const objects = "🔥 ✨ 💡 📌 📎 📈 📉 🧪 🛠️ 🚀 🐛 ⏰ 📅 💬 🔒 ⭐".split(" ");
const emojiLookup = new Map(
  gemoji.map((v) => [
    v.emoji,
    [v.emoji, v.category, v.description, ...v.tags, ...v.names]
      .join(" ")
      .toLowerCase(),
  ]),
);
const emojiStore = "work-system.mobile.reactions";
function recent() {
  try {
    const list: unknown = JSON.parse(localStorage.getItem(emojiStore) ?? "[]");
    if (Array.isArray(list))
      return Array.from(
        new Set<string>([
          ...list.filter((v) => typeof v === "string" && v.length <= 32),
          ...common,
        ]),
      ).slice(0, 8);
  } catch {}
  return common;
}

export function useReaction(post: Thread) {
  const action = useCommand();
  function toggle(emoji: string) {
    const mine = post.reactions.some((r) => r.emoji === emoji && r.mine);
    if (!mine) {
      try {
        localStorage.setItem(
          emojiStore,
          JSON.stringify(
            [emoji, ...recent().filter((e) => e !== emoji)].slice(0, 8),
          ),
        );
      } catch {}
    }
    action.send(mine ? c.removeReaction : c.addReaction, {
      threadId: post.id,
      emoji,
    });
  }
  return { toggle, ...action };
}

export function PickReaction({
  post,
  short = false,
}: {
  post: Thread;
  short?: boolean;
}) {
  const ui = useApp(),
    action = useReaction(post);
  const [term, set] = useState("");
  const [limit, more] = useState(0);
  const parts = term.trim().toLowerCase().split(/\s+/);
  const favorites = recent();
  const featured = new Set([...favorites, ...smileys, ...objects]);
  const options = short
    ? []
    : Array.from(emojiLookup)
        .filter(([emoji, words]) =>
          term.trim()
            ? parts.every((part) => words.includes(part))
            : !featured.has(emoji),
        )
        .map(([emoji]) => emoji);
  function grid(emojis: string[]) {
    return (
      <div className="m-emoji-grid" data-short={short || undefined}>
        {emojis.map((emoji) => (
          <button
            key={emoji}
            type="button"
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
            label="More emoji"
            onClick={() =>
              ui.show("Add reaction", <PickReaction post={post} />, {
                nested: true,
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
    <div className="m-emoji-picker">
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
      {options.length > limit && (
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

function Delete({ post }: { post: Thread }) {
  const task = useCommand(),
    ui = useApp();
  return (
    <Confirm
      action="Delete"
      danger
      pending={task.pending}
      error={task.error}
      description="Delete this message? This action can’t be undone."
      onAccept={() =>
        task.send(c.deleteThread, { threadId: post.id }, () => {
          if (ui.route.kind === "thread" && ui.route.id === post.id)
            ui.popRoute();
          else ui.close();
          ui.toast("Message deleted");
        })
      }
    />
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

export function canEdit(post: Thread, memberId: string) {
  return (
    post.authorId === memberId &&
    !post.githubAuthor &&
    !post.authorAgent &&
    !post.authorCloudAgent &&
    !post.deletedAt &&
    post.type === "thread"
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

type PostCommand = MenuEntry & { icon: LucideIcon };
export function useMessageMenu(
  post: Thread,
  channel?: Channel,
  onReply?: () => void,
  onMarkUnread?: () => void,
) {
  const ui = useApp(),
    copy = useCopy(),
    task = useCommand(),
    reaction = useReaction(post);
  const threadId = post.id,
    input = { threadId };
  const link = threadUrl(ui.api.origin, post.id);
  const own =
    canEdit(post, ui.me.member.id) &&
    !channel?.archived &&
    (post.subChannel?.canPost ?? channel?.canPost) !== false;
  const active = !post.deletedAt && post.type !== "activity";
  const open = (title: string, body: React.ReactNode, large = false) =>
    ui.show(title, body, { nested: true, large });
  const error = task.error ?? reaction.error;
  const toast = ui.toast;
  useEffect(() => {
    if (error && appleUI) toast(messageOf(error));
  }, [error, toast]);
  const main: PostCommand[] = [],
    status: PostCommand[] = [],
    remove: PostCommand[] = [];
  if (
    (post.subChannel?.canPost ?? channel?.canPost) !== false &&
    !channel?.archived &&
    active
  )
    main.push({
      icon: MessageCircleIcon,
      image: "arrowshape.turn.up.left",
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
  main.push({
    title: "Copy link",
    icon: LinkIcon,
    image: "link",
    run: () => {
      copy(link);
      ui.close();
    },
  });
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
  main.push({
    title: "Share link…",
    icon: ShareIcon,
    image: "square.and.arrow.up",
    run: () =>
      task.run(async () => {
        await native("share", { text: link });
        ui.close();
      }),
  });
  main.push({
    title: "View context",
    icon: BookOpenTextIcon,
    image: "book",
    run: () => open("Thread context", <Context id={threadId} />, true),
  });
  const parent = post.parentThreadId;
  if (parent)
    main.push({
      title: "View parent",
      icon: MessagesSquareIcon,
      image: "bubble.left.and.bubble.right",
      run: () => ui.go({ kind: "thread", id: parent, target: threadId }),
    });
  if (
    active &&
    post.publishedAt &&
    !post.subChannel &&
    (!parent || post.sendToChannel)
  )
    status.push({
      title: "Mark as unread",
      icon: MailOpenIcon,
      image: "envelope.badge",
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
      title: post.isFollowing ? "Unfollow" : "Follow",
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
        icon: post.savedState === "saved" ? CheckIcon : RotateCcwIcon,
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
    status.push({
      title: "Edit",
      icon: PencilIcon,
      image: "pencil",
      run: () => open("Edit message", <Edit post={post} />),
    });
  if (active && post.isIssue)
    status.push({
      title: "Edit issue",
      icon: ListTodoIcon,
      image: "checklist",
      run: () => open("Edit issue", <EditIssue threadId={post.id} />, true),
    });
  if (active && post.canCreateIssue && !post.isIssue)
    status.push({
      title: "Create issue",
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
      run: () => open("Delete message?", <Delete post={post} />),
    });
  const groups = [main, status, remove].filter((g) => g.length);
  const nativeGroups: MenuEntry[][] =
    appleUI && active
      ? [
          recent()
            .slice(0, 5)
            .map((emoji) => ({
              title: emoji,
              selected: post.reactions.some((r) => r.emoji === emoji && r.mine),
              disabled: reaction.pending,
              run: () => reaction.toggle(emoji),
            })),
          [
            {
              title: "Add reaction",
              image: "face.smiling",
              run: () =>
                ui.show("Add reaction", <PickReaction post={post} />, {
                  large: true,
                }),
            },
          ],
          ...groups,
        ]
      : groups;
  return { active, groups, nativeGroups, error, pending: task.pending };
}
export function PostActions({
  post,
  channel,
  author,
  onReply,
  onMarkUnread,
}: {
  post: Thread;
  channel?: Channel;
  author: string;
  onReply?: () => void;
  onMarkUnread?: () => void;
}) {
  const menu = useMessageMenu(post, channel, onReply, onMarkUnread);
  return (
    <>
      <div className="m-menu-byline">
        <strong>{author}</strong>
        <small>{displayTime(post.createdAt)}</small>
      </div>
      {menu.active && <PickReaction post={post} short />}
      <Problem error={menu.error} />
      {menu.groups.map((group) => (
        <Group key={group[0]?.title}>
          {group.map((item) => (
            <Row
              key={item.title}
              icon={item.icon}
              label={item.title}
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
