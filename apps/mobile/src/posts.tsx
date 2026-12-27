import {
  conversationCommands as c,
  type ThreadReaction,
} from "@work-system/protocol/conversations";
import {
  type Issue,
  issueCommands,
  projectCommands,
} from "@work-system/protocol/projects";
import {
  BookmarkCheckIcon,
  BookmarkIcon,
  BotIcon,
  CalendarIcon,
  CircleCheckIcon,
  CircleDashedIcon,
  CircleDotIcon,
  CircleIcon,
  CircleXIcon,
  CornerDownRightIcon,
  CornerUpRightIcon,
  GitPullRequestIcon,
  LayersIcon,
  ListTodoIcon,
  MessageCircleIcon,
  SendIcon,
  SignalHighIcon,
  SignalLowIcon,
  SignalMediumIcon,
  SmilePlusIcon,
  Trash2Icon,
  UserMinusIcon,
  UserPlusIcon,
} from "lucide-react";
import { memo, type ReactNode, useState } from "react";
import {
  canChangeIssue,
  canEdit,
  PickReaction,
  PostActions,
  useMessageMenu,
  useReaction,
} from "./actions";
import type { Channel, Thread } from "./api";
import { DocumentBody } from "./body";
import { MessagePerson } from "./channels";
import { useAppleContext } from "./ios";
import { appleUI } from "./native";
import {
  displayTime,
  firstLine,
  isDirect,
  nameOf,
  postDate,
} from "./navigation";
import { EditIssue, propertyName } from "./post-issue";
import { useHold } from "./press";
import { Avatar, IconButton, Problem, State } from "./ui";
import {
  useApp,
  useChannels,
  useDirects,
  usePeople,
  useRead,
} from "./workspace";
import "./posts.css";

const Body = memo(DocumentBody);
const timeFormat = new Intl.DateTimeFormat("en-US", {
  hour: "numeric",
  minute: "2-digit",
});
const statusIcon = {
  in_progress: CircleDotIcon,
  need_review: GitPullRequestIcon,
  todo: CircleIcon,
  backlog: CircleDashedIcon,
  completed: CircleCheckIcon,
  closed: CircleXIcon,
};
const priorityIcon = {
  low: SignalLowIcon,
  medium: SignalMediumIcon,
  high: SignalHighIcon,
  none: null,
};

type Author = Pick<
  Thread,
  "authorId" | "authorAgent" | "authorCloudAgent" | "githubAuthor"
>;
type People = ReturnType<typeof usePeople>["people"];
function byline(post: Author, people: People) {
  const member = post.authorId && people.get(post.authorId);
  const name =
    post.authorAgent ||
    post.githubAuthor?.login ||
    (member ? member.name : "") ||
    "Former member";
  return { name, url: !post.authorAgent && member ? member.avatar : null };
}
function Face({
  who,
  people,
  size = 40,
}: {
  who: Author;
  people: People;
  size?: number;
}) {
  const author = byline(who, people);
  return who.authorAgent ? (
    <span
      aria-hidden="true"
      className="f-avatar"
      style={{ width: size, height: size }}
    >
      <BotIcon size={Math.floor(size * 0.5)} strokeWidth={1.75} />
    </span>
  ) : (
    <Avatar {...author} size={size} />
  );
}
export function usePostMenu(
  post: Thread,
  channel?: Channel,
  onReply?: () => void,
  onMarkUnread?: () => void,
) {
  const { show } = useApp(),
    { people } = usePeople();
  const author = byline(post, people).name;
  return () =>
    show(
      "Message",
      <PostActions
        post={post}
        author={author}
        channel={channel}
        onReply={onReply}
        onMarkUnread={onMarkUnread}
      />,
    );
}
function ReactionPeople({ id, emoji }: { id: string; emoji: string }) {
  const query = useRead(c.listReactions, { threadId: id }),
    { people } = usePeople();
  const { me } = useApp();
  const [selected, set] = useState(emoji);
  const list = query.data?.find((v) => v.emoji === selected) ?? query.data?.[0];
  return (
    <State query={query} empty={!list?.people?.length && "No reactions yet."}>
      <div className="m-reactors">
        <div>
          {query.data?.map((r) => (
            <button
              key={r.emoji}
              type="button"
              aria-pressed={r.emoji === list?.emoji}
              onClick={() => set(r.emoji)}
            >
              <span className="m-reaction-label">
                {r.emoji} {r.count}
              </span>
            </button>
          ))}
        </div>
        {list?.people?.map((v) => {
          const member = people.get(v.memberId);
          const name = v.agent ?? member?.name ?? "Former member";
          return (
            <div
              className="m-reactor"
              key={v.cloudAgent?.id ?? v.memberId + v.agent}
            >
              {v.agent ? (
                <span className="f-avatar">
                  <BotIcon size={16} />
                </span>
              ) : (
                <Avatar name={name} url={member?.avatar} size={32} />
              )}
              <div>
                {name}
                {v.agent && (
                  <span className="f-badge m-agent-label">Agent</span>
                )}
                {!v.agent && v.memberId === me.member.id && <small>You</small>}
              </div>
            </div>
          );
        })}
      </div>
    </State>
  );
}
function Reaction({
  reaction,
  id,
  pending,
  toggle,
  writable,
}: {
  writable: boolean;
  reaction: ThreadReaction;
  id: string;
  pending: boolean;
  toggle: (emoji: string) => void;
}) {
  const { show } = useApp();
  const { emoji, mine, count } = reaction;
  const people = () =>
    show("Reactions", <ReactionPeople emoji={emoji} id={id} />);
  const hold = useHold(people);
  return (
    <button
      {...hold}
      type="button"
      className="m-reaction-button"
      data-reaction=""
      aria-label={`${emoji} ${count}`}
      disabled={pending}
      aria-pressed={writable ? mine : undefined}
      aria-description={writable ? "Hold to see reactions" : "See reactions"}
      onKeyDown={(event) => {
        if (event.key === "F10" && event.shiftKey) {
          event.preventDefault();
          people();
        }
      }}
      onClick={() => (writable ? toggle(emoji) : people())}
    >
      <span>
        <span className="m-emoji">{emoji}</span>
        {count}
      </span>
    </button>
  );
}
function ReactionBar({ post, writable }: { post: Thread; writable: boolean }) {
  const ui = useApp(),
    reaction = useReaction(post);
  return (
    <>
      <div className="m-action-list m-reactions">
        {post.reactions.map((r) => (
          <Reaction
            key={r.emoji}
            reaction={r}
            id={post.id}
            {...reaction}
            writable={writable}
          />
        ))}
        {writable && (
          <button
            type="button"
            className="m-reaction-button"
            aria-label="Add reaction"
            onClick={() =>
              ui.show("Add reaction", <PickReaction post={post} />, {
                large: true,
              })
            }
          >
            <span>
              <SmilePlusIcon size={16} />
            </span>
          </button>
        )}
      </div>
      <Problem error={reaction.error} />
    </>
  );
}
function Actions({
  post,
  root,
  unread,
  writable,
  people,
  open,
}: {
  post: Thread;
  root: boolean;
  unread: boolean;
  writable: boolean;
  people: People;
  open: () => void;
}) {
  const ui = useApp();
  const authors: Author[] =
    post.replyAuthors ??
    (post.replyAuthorIds ?? []).map((authorId) => ({
      authorId,
      authorAgent: null,
    }));
  const linked =
    (post.linkCounts?.draftPullRequests ?? 0) +
    (post.linkCounts?.openPullRequests ?? 0) +
    (post.linkCounts?.mergedPullRequests ?? 0);
  const replies = post.replyCount > 0 && !root;
  if (
    !replies &&
    !post.reactions.length &&
    !root &&
    !post.shareCount &&
    !linked
  )
    return null;
  return (
    <>
      {(post.reactions.length > 0 || root) && !post.deletedAt && (
        <ReactionBar post={post} writable={writable} />
      )}
      {(replies || (!root && (!!post.shareCount || !!linked))) && (
        <div className="m-action-list m-post-links">
          {replies && (
            <button
              type="button"
              data-unread={unread || undefined}
              aria-label={
                post.replyCount +
                (post.replyCount === 1 ? " reply" : " replies") +
                (unread ? ", unread" : "")
              }
              onClick={open}
            >
              <span>
                <span className="m-reply-faces">
                  {authors.length ? (
                    authors
                      .slice(0, 3)
                      .map((who) => (
                        <Face
                          key={
                            who.authorCloudAgent?.id ??
                            who.authorAgent ??
                            who.authorId ??
                            who.githubAuthor?.id
                          }
                          size={20}
                          who={who}
                          people={people}
                        />
                      ))
                  ) : (
                    <MessageCircleIcon size={16} />
                  )}
                  {unread && <span className="m-reply-dot" />}
                </span>
                {post.replyCount} {post.replyCount === 1 ? "reply" : "replies"}
              </span>
            </button>
          )}
          {!root && post.shareCount > 0 && (
            <button
              type="button"
              aria-label={`Shares ${post.shareCount}`}
              onClick={() =>
                ui.go({ kind: "thread", id: post.id, section: "Shares" })
              }
            >
              <span>
                <SendIcon size={15} />
                {post.shareCount}
              </span>
            </button>
          )}
          {!root && linked > 0 && (
            <button
              type="button"
              aria-label={`Pull requests ${linked}`}
              onClick={open}
            >
              <span>
                <GitPullRequestIcon size={15} />
                {linked}
              </span>
            </button>
          )}
        </div>
      )}
    </>
  );
}

export function IssueRow({
  issue,
  open,
  list = false,
}: {
  issue: Issue;
  open: () => void;
  list?: boolean;
}) {
  const { people } = usePeople();
  const owner = issue.assigneeId ? people.get(issue.assigneeId) : undefined;
  const date = issue.dueDate && new Date(`${issue.dueDate}T12:00:00`);
  return (
    <button
      type="button"
      className="m-issue"
      data-list={list || undefined}
      onClick={open}
    >
      <span>
        <ListTodoIcon size={15} />
        <small>{issue.identifier}</small>
        <strong>{issue.title}</strong>
        {date && (
          <small className="m-date">
            <CalendarIcon size={13} />
            {date.toLocaleDateString("en-US", {
              month: "short",
              day: "numeric",
            })}
          </small>
        )}
      </span>
      {list && (
        <small>
          {[
            issue.status.replaceAll("_", " "),
            issue.priority !== "none" && issue.priority,
            owner?.name,
            issue.pullRequest && `PR ${issue.pullRequest}`,
          ]
            .filter(Boolean)
            .join(" · ")}
        </small>
      )}
    </button>
  );
}
function PostIssue({
  post,
  open,
  root,
}: {
  post: Thread;
  open: () => void;
  root: boolean;
}) {
  const state = useRead(issueCommands.get, { threadId: post.id });
  const projects = useRead(projectCommands.list, {}, root, "files");
  const { people } = usePeople();
  const issue = state.data;
  if (!state.isSuccess || !issue || issue.isPrivate) return null;
  const canEditIssue =
    !root ||
    canChangeIssue(
      projects.isSuccess ? projects.data : undefined,
      issue.projectId,
    );
  const owner = issue.assigneeId ? people.get(issue.assigneeId) : undefined;
  const Status = statusIcon[issue.status],
    Priority = priorityIcon[issue.priority];
  const date = issue.dueDate && new Date(`${issue.dueDate}T00:00:00`);
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const soon = new Date(today);
  soon.setDate(soon.getDate() + 2);
  const due = date && (
    <span
      className={`f-badge${date < today ? " red" : date <= soon ? " amber" : ""}`}
    >
      <CalendarIcon size={root ? 16 : 12} />
      {date.toLocaleDateString("en-US", {
        month: "short",
        day: "numeric",
        ...(today.getFullYear() !== date.getFullYear()
          ? { year: "numeric" }
          : {}),
      })}
    </span>
  );
  const status = (
    <Status
      className={issue.status === "need_review" ? "m-review" : undefined}
      size={16}
    />
  );
  const priority = Priority && <Priority size={16} />;
  const avatar = owner && (
    <Avatar size={20} name={owner.name} url={owner.avatar} />
  );
  return (
    <button
      type="button"
      className="m-post-issue"
      disabled={!canEditIssue}
      data-expanded={root || undefined}
      onClick={open}
      aria-label={[
        root ? (canEditIssue ? "Edit issue" : "Issue") : "Open issue",
        issue.identifier,
        issue.title,
        propertyName(issue.status),
        `${propertyName(issue.priority)} priority`,
        owner?.name,
        issue.dueDate,
      ]
        .filter(Boolean)
        .join(", ")}
    >
      <span className="m-issue-id">
        {root ? (
          <ListTodoIcon size={16} />
        ) : (
          <>
            {status}
            {priority}
          </>
        )}
        <span className="m-issue-number">{issue.identifier}</span>
        {!root && (
          <>
            {avatar}
            {due}
          </>
        )}
      </span>
      <strong className={issue.titlePending ? "dim" : undefined}>
        {issue.titlePending ? "Generating title…" : issue.title}
      </strong>
      {root && (
        <span className="m-issue-properties">
          <span>
            {status}
            {propertyName(issue.status)}
          </span>
          <span>
            {priority}
            {propertyName(issue.priority)}
          </span>
          <span>
            {avatar}
            {owner?.name ?? (issue.assigneeId ? "Former member" : "Unassigned")}
          </span>
          {due}
        </span>
      )}
    </button>
  );
}

export function SharePost({
  post,
  channel,
}: {
  post: Thread;
  channel?: Channel;
}) {
  const ui = useApp();
  const { people } = usePeople();
  const when = post.publishedAt ?? post.createdAt;
  const label =
    channel &&
    (isDirect(channel) ? "" : "# ") + nameOf(channel, ui.me.member.id);
  return (
    <button
      type="button"
      className="m-share-post"
      onClick={() => ui.go({ kind: "thread", id: post.id })}
    >
      <Face who={post} people={people} />
      <span>
        <span>
          <b>{byline(post, people).name}</b>{" "}
          {label ? (
            <>
              shared in <b>{label}</b>
            </>
          ) : (
            "shared this thread"
          )}
          <time dateTime={when}>{timeFormat.format(new Date(when))}</time>
        </span>
        {post.body && (
          <span className="m-ellipsis">{firstLine(post.body)}</span>
        )}
      </span>
    </button>
  );
}

export function ParentPost({ post, target }: { post: Thread; target: string }) {
  const ui = useApp();
  const { people } = usePeople();
  const when = post.publishedAt ?? post.createdAt;
  const open = () => ui.go({ kind: "thread", id: post.id, target }, true);
  return (
    <div className="m-parent-post" data-skip-read="">
      <button type="button" className="m-parent-link" onClick={open}>
        <Face who={post} people={people} size={32} />
        <span>
          <span className="m-parent-name">
            <strong>{byline(post, people).name}</strong>
            <time dateTime={when}>{timeFormat.format(new Date(when))}</time>
          </span>
          <span className="m-parent-excerpt">
            {post.deletedAt ? "Message deleted" : firstLine(post.body)}
          </span>
        </span>
      </button>
      {post.isIssue && !post.deletedAt && (
        <PostIssue post={post} open={open} root={false} />
      )}
    </div>
  );
}

type PostProps = {
  post: Thread;
  channel?: Channel;
  issueIdentifier?: string;
  root?: boolean;
  unread?: boolean;
  location?: ReactNode;
  onMarkUnread?: () => void;
  onReply?: () => void;
};

export function Post(props: PostProps) {
  if (props.post.isPrivate) return null;
  if (!props.channel && !props.post.subChannel) return <FeedPost {...props} />;
  return <VisiblePost {...props} />;
}

// Feed items do not carry the channel's write grant. Use the same server
// projection as the conversation, shared by every item from that channel.
function FeedPost(props: PostProps) {
  const channelId = props.post.channelId;
  const channels = useChannels();
  const dms = useDirects();
  const known =
    (channels.isSuccess && channels.data.find((row) => row.id === channelId)) ||
    (dms.isSuccess && dms.data.find((row) => row.id === channelId));
  const channel = useRead(
    c.getChannel,
    { channelId },
    !known && !channels.isPending && !dms.isPending,
  );
  return (
    <VisiblePost
      {...props}
      channel={known || (channel.isSuccess ? channel.data : undefined)}
    />
  );
}

function VisiblePost(props: PostProps) {
  return appleUI && props.post.type !== "activity" ? (
    <ApplePost {...props} />
  ) : (
    <Message {...props} />
  );
}

// The other hosts only build a menu for the message that was pressed.
function ApplePost(props: PostProps) {
  const { post, channel, onReply, onMarkUnread } = props;
  const { nativeGroups } = useMessageMenu(
    post,
    channel,
    onReply,
    onMarkUnread,
    props.issueIdentifier,
  );
  const system = useAppleContext(
    "",
    post.deletedAt && props.root ? undefined : nativeGroups,
  );
  return <Message {...props} system={system} />;
}

function Message({
  post,
  channel,
  root = false,
  unread = false,
  location,
  onReply,
  onMarkUnread,
  system,
}: PostProps & { system?: ReturnType<typeof useAppleContext> }) {
  const ui = useApp(),
    { people } = usePeople();
  const [expanded, expand] = useState(false);
  const { name } = byline(post, people);
  const menu = () =>
    ui.show(
      "Message",
      <PostActions
        post={post}
        author={name}
        channel={channel}
        onReply={onReply}
        onMarkUnread={onMarkUnread}
      />,
    );
  const hold = useHold(
    menu,
    "a,input,video,audio,textarea,select,button,pre,summary",
  );
  const when = post.publishedAt ?? post.createdAt;
  const open = () => {
    if (root) onReply?.();
    else ui.go({ kind: "thread", id: post.id });
  };
  const author = post.authorId;
  const active = !post.deletedAt;
  if (!active && root) {
    return (
      <article
        className="m-post m-deleted-thread"
        data-post={post.id}
        data-skip-read=""
        data-root=""
      >
        <span>
          <Trash2Icon size={18} />
        </span>
        This thread was deleted.
      </article>
    );
  }
  const writable =
    !channel?.archived &&
    (post.subChannel?.canPost ?? channel?.canPost) === true;
  const own = writable && canEdit(post, ui.me.member.id);
  if (post.type === "activity" && post.activity) {
    const names =
      post.activity.type === "added"
        ? post.activity.addedIds.map(
            (id) => people.get(id)?.name ?? "Former member",
          )
        : [];
    return (
      <div className="m-activity" data-skip-read="" data-post={post.id}>
        {names.length ? (
          <UserPlusIcon size={16} />
        ) : (
          <UserMinusIcon size={16} />
        )}
        <span>
          {name}{" "}
          {names.length ? `added ${names.join(", ")}` : "left the conversation"}
        </span>
        <time dateTime={when}>{timeFormat.format(new Date(when))}</time>
      </div>
    );
  }
  const button = (
    <button
      type="button"
      className="m-author"
      onClick={() => {
        if (author && !post.githubAuthor && !post.authorAgent)
          ui.show(name, <MessagePerson id={author} />);
        else menu();
      }}
    >
      <Face who={post} people={people} />
      <strong className="m-ellipsis">{name}</strong>
    </button>
  );
  const source = post.source;
  return (
    <article
      data-post={post.id}
      className="m-post"
      data-root={root || undefined}
      data-skip-read={post.deletedAt ? "" : undefined}
      data-apple-menu={system?.token}
      {...(appleUI ? {} : hold)}
    >
      {location && <div className="m-location">{location}</div>}
      {!!post.subChannel && (
        <button
          type="button"
          className="m-related"
          onClick={() => ui.go({ kind: "channel", id: post.channelId })}
        >
          <LayersIcon size={13} />
          {post.subChannel.name}
        </button>
      )}
      {post.savedState && (
        <div className="m-related">
          {post.savedState === "saved" ? (
            <BookmarkIcon size={14} />
          ) : (
            <BookmarkCheckIcon size={14} />
          )}
          {post.savedState === "saved" ? "Saved for later" : "Completed"}
        </div>
      )}
      {post.sendToChannel &&
        post.parentThreadId &&
        !root &&
        ui.route.kind !== "thread" && (
          <button
            type="button"
            className="m-related"
            onClick={() =>
              post.parentThreadId &&
              ui.go({
                kind: "thread",
                id: post.parentThreadId,
                target: post.id,
              })
            }
          >
            <CornerDownRightIcon size={14} />
            <span className="m-ellipsis">
              Replied to a thread:{" "}
              <strong>
                {post.parentFirstLine
                  ? firstLine(post.parentFirstLine)
                  : "Original message"}
              </strong>
            </span>
          </button>
        )}
      {post.sendToChannel &&
        post.parentThreadId &&
        channel &&
        !root &&
        ui.route.kind === "thread" && (
          <div className="m-related">
            <CornerUpRightIcon size={14} />
            <span className="m-ellipsis">
              Also sent to {isDirect(channel) ? "" : "# "}
              {nameOf(channel, ui.me.member.id)}
            </span>
          </div>
        )}
      <div className="m-byline">
        {button}
        {post.authorAgent && ui.route.kind === "thread" && (
          <span className="f-badge m-agent-label">Agent</span>
        )}
        <button
          className="m-when"
          type="button"
          data-apple-trigger={root ? undefined : system?.token}
          onClick={(e) =>
            root ? open() : system ? system.present(e.currentTarget) : menu()
          }
          aria-haspopup={root ? undefined : "menu"}
          aria-label={
            root
              ? `Reply to ${name} at ${displayTime(when)}`
              : `Message actions for ${name}`
          }
          aria-description={displayTime(when)}
        >
          <time dateTime={when}>
            {root &&
              `${new Date(when).toLocaleDateString("en-US", {
                month: "long",
                day: "numeric",
              })} at `}
            {timeFormat.format(new Date(when))}
          </time>
          {post.editedAt && active && <small>(edited)</small>}
        </button>
        {!root && (
          <IconButton
            label={`Open thread by ${name} at ${displayTime(when)}`}
            icon={MessageCircleIcon}
            onClick={open}
          />
        )}
      </div>
      <div className="m-post-content">
        {post.viaPlugin && <small>via {post.viaPlugin}</small>}
        {post.authorAgent &&
          ui.route.kind !== "thread" &&
          author &&
          people.has(author) && <small>via {people.get(author)?.name}</small>}
        {post.type === "pr" && (
          <small className="m-flag">
            <GitPullRequestIcon size={14} /> Pull request
          </small>
        )}
        {active ? (
          <div
            className="m-body"
            data-folded={
              (!root && !expanded && post.body.length > 900) || undefined
            }
          >
            <div
              onClickCapture={(e) => {
                const target = e.target;
                if (
                  !root &&
                  target instanceof Element &&
                  !target.closest(
                    "a,button,input,video,audio,summary,pre,code,table,details,select,[role=button]",
                  ) &&
                  !window.getSelection()?.toString()
                )
                  open();
              }}
            >
              {post.body && (
                <Body
                  source={post.body}
                  thread={post}
                  projectId={channel?.projectId ?? undefined}
                  editable={own}
                />
              )}
            </div>
            {!root && !expanded && post.body.length > 900 && (
              <button
                type="button"
                className="m-more"
                onClick={() => expand(true)}
              >
                Show more
              </button>
            )}
            {source && (
              <button
                type="button"
                className="m-shared"
                onClick={() => ui.go({ kind: "thread", id: source.id })}
              >
                <small>
                  <Face who={source} size={20} people={people} />
                  <strong>{byline(source, people).name}</strong>
                  <span className="m-ellipsis">
                    {source.location} · {postDate(source.postedAt)}
                  </span>
                </small>
                <span className="m-share-snippet">
                  {firstLine(source.body)}
                </span>
              </button>
            )}
            {post.shared && !source && (
              <small>
                {post.sourceDeleted
                  ? "The original message was deleted."
                  : "Private conversation"}
              </small>
            )}
          </div>
        ) : (
          <span className="dim">Message deleted</span>
        )}
        {post.isIssue && active && (
          <PostIssue
            root={root}
            post={post}
            open={
              root
                ? () =>
                    ui.show("Edit issue", <EditIssue threadId={post.id} />, {
                      large: true,
                    })
                : open
            }
          />
        )}
        <Actions
          post={post}
          root={root}
          writable={writable}
          people={people}
          unread={unread}
          open={open}
        />
      </div>
    </article>
  );
}
