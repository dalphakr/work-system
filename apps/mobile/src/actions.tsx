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
  DatabaseIcon,
  HashIcon,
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
  UserIcon,
} from "lucide-react";
import { useEffect, useState } from "react";
import type { Channel, CommandInput, Thread } from "./api";
import { messageOf } from "./api";
import { Composer, IssueSettings } from "./composer";
import type { MenuEntry } from "./ios";
import { threadUrl } from "./links";
import { appleUI, native, randomId } from "./native";
import { displayTime, firstLine, nameOf } from "./navigation";
import { EditIssue } from "./post-issue";
import { pauseChannelReads } from "./reading";
import {
  Confirm,
  Empty,
  Filter,
  Group,
  IconButton,
  Problem,
  Row,
  State,
} from "./ui";
import { useApp, useCommand, useCopy, useRead } from "./workspace";

const common = ["👍", "❤️", "🎉", "👀", "👏", "✅"];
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
      ).slice(0, 6);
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
            [emoji, ...recent().filter((e) => e !== emoji)].slice(0, 6),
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
  const [limit, more] = useState(84);
  const parts = term.trim().toLowerCase().split(/\s+/);
  const options = short
    ? recent()
    : gemoji
        .filter((v) =>
          parts.every((part) =>
            [v.emoji, v.category, v.description, ...v.tags, ...v.names]
              .join(" ")
              .toLowerCase()
              .includes(part),
          ),
        )
        .map((v) => v.emoji);
  return (
    <>
      {!short && (
        <Filter
          placeholder="Find emoji"
          value={term}
          onChange={(v) => {
            set(v);
            more(84);
          }}
        />
      )}
      <div className="m-emoji-grid" data-short={short || undefined}>
        {options.slice(0, limit).map((emoji) => (
          <button
            type="button"
            key={emoji}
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
      {!options.length && <Empty>No matching emoji.</Empty>}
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
    </>
  );
}

type Target = Pick<
  CommandInput<typeof c.shareThread>,
  "channelId" | "memberId" | "data_channel"
> & {
  id: string;
  name: string;
  type: "Channel" | "Person" | "Data";
  partial?: boolean;
};
function Share({ post }: { post: Thread }) {
  const ui = useApp(),
    action = useCommand();
  const targets = useRead(c.shareTargets, { threadId: post.id });
  const [text, set] = useState(""),
    [filter, search] = useState("");
  const [choice, select] = useState<Target>();
  const [key, setKey] = useState(randomId);
  const term = filter.trim().toLowerCase();
  const options: Target[] = targets.data
    ? [
        ...targets.data.channels.map(
          (v): Target => ({
            channelId: v.id,
            id: v.id,
            type: "Channel",
            name: nameOf(v, ui.me.member.id),
            partial: v.has_viewers_without_access,
          }),
        ),
        ...targets.data.people.map(
          (v): Target => ({
            id: v.id,
            memberId: v.id,
            type: "Person",
            name: v.name,
          }),
        ),
        ...targets.data.rdbs.map(
          (v): Target => ({
            id: v.id,
            type: "Data",
            data_channel: { rdb: v.id },
            name: v.display_name,
            partial: v.has_viewers_without_access,
          }),
        ),
      ].filter((v) => v.name.toLowerCase().includes(term))
    : [];
  if (!choice)
    return (
      <>
        <Filter
          value={filter}
          onChange={search}
          placeholder="Find a channel or person"
        />
        <State
          query={targets}
          empty={!options.length && "No destinations found."}
        >
          {(["Channel", "Person", "Data"] as const).map((kind) => {
            const list = options.filter((v) => v.type === kind);
            if (!list.length) return null;
            return (
              <Group
                key={kind}
                title={
                  {
                    Channel: "Channels",
                    Person: "People",
                    Data: "Data conversations",
                  }[kind]
                }
              >
                {list.map((item) => (
                  <Row
                    key={item.id}
                    icon={
                      kind === "Channel"
                        ? HashIcon
                        : kind === "Person"
                          ? UserIcon
                          : DatabaseIcon
                    }
                    label={item.name}
                    onClick={() => {
                      select(item);
                      setKey(randomId());
                    }}
                  />
                ))}
              </Group>
            );
          })}
        </State>
      </>
    );
  return (
    <>
      <Group title="Share to">
        <Row
          label={choice.name}
          trail={<small>Change</small>}
          disabled={action.pending}
          onClick={() => {
            select(undefined);
            action.reset();
          }}
        />
      </Group>
      <div className="m-form">
        <blockquote>{firstLine(post.body)}</blockquote>
        <label>
          Message (optional)
          <textarea
            value={text}
            rows={4}
            maxLength={100000}
            disabled={action.pending}
            onChange={(event) => {
              set(event.target.value);
              setKey(randomId());
            }}
          />
        </label>
        {choice.partial && (
          <p>
            Some people here do not have access to the original conversation.
          </p>
        )}
        <Problem error={action.error} />
        <button
          className="m-primary"
          type="button"
          disabled={action.pending}
          onClick={() =>
            action.send(
              c.shareThread,
              {
                threadId: post.id,
                shareId: key,
                body: text,
                channelId: choice.channelId,
                memberId: choice.memberId,
                data_channel: choice.data_channel,
              },
              () => {
                ui.close();
                ui.toast(`Shared with ${choice.name}`);
              },
            )
          }
        >
          <SendIcon size={16} /> Share
        </button>
      </div>
    </>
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

export function Context({ id }: { id: string }) {
  const state = useRead(contextCommands.getThread, { threadId: id });
  const data = state.data;
  return (
    <State query={state}>
      {data &&
        (["preceding", "body", "following"] as const).map((key) => {
          const text = data.summaries[key]?.summary || data[key];
          if (!text) return null;
          return (
            <section className="m-form" key={key}>
              <h3>
                {
                  {
                    preceding: "Earlier context",
                    body: "This message",
                    following: "Replies",
                  }[key]
                }
              </h3>
              <p className="m-plain">{text}</p>
            </section>
          );
        })}
    </State>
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
  const own = canEdit(post, ui.me.member.id);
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
  if (channel?.canPost !== false && !post.deletedAt)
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
  if (active)
    main.push({
      title: "Share",
      icon: SendIcon,
      image: "paperplane",
      run: () => open("Share message", <Share post={post} />, true),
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
        copy(post.body);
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
  if (!post.subChannel && (!parent || post.sendToChannel))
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
