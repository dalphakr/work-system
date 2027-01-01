import { cloudAgentServiceNames } from "@work-system/protocol/cloud-agent-author";
import {
  conversationCommands as c,
  type ThreadReaction,
} from "@work-system/protocol/conversations";
import { type Issue, issueCommands } from "@work-system/protocol/projects";
import { replyIdentities } from "@work-system/protocol/reply-authors";
import type { TranscriptionSpeaker } from "@work-system/protocol/transcriptions";
import { ThreadActions } from "@work-system/ui/patterns/thread/thread-actions";
import { unknownSpeakerName } from "@work-system/ui/patterns/transcription/format";
import {
  hasOriginalTranscript,
  OriginalTranscriptButton,
} from "@work-system/ui/patterns/transcription/original-action";
import {
  BookmarkCheckIcon,
  BookmarkIcon,
  BotIcon,
  CalendarIcon,
  CalendarXIcon,
  CornerDownRightIcon,
  CornerUpRightIcon,
  GitMergeIcon,
  GitPullRequestDraftIcon,
  GitPullRequestIcon,
  LayersIcon,
  ListTodoIcon,
  MessageCircleIcon,
  PencilIcon,
  SmilePlusIcon,
  Trash2Icon,
  UserMinusIcon,
  UserPlusIcon,
} from "lucide-react";
import { memo, type ReactNode, useId, useState } from "react";
import {
  PickReaction,
  PostActions,
  useMessageMenu,
  useReaction,
  useShareThread,
} from "./actions";
import type { Channel, Thread } from "./api";
import { DocumentBody } from "./body";
import { MessagePerson } from "./channels";
import { statusIcons, statusNames } from "./composer-issue";
import { useAppleContext } from "./ios";
import { DeleteFailure, useDeletion } from "./message-delete";
import type { MessageEdits } from "./message-edit";
import { canEdit } from "./message-menu";
import { appleUI } from "./native";
import {
  displayTime,
  firstLine,
  isDirect,
  nameOf,
  postDate,
} from "./navigation";
import { issueDue } from "./post-issue-links";
import {
  IssuePanel,
  ParentIssue,
  PriorityMark,
  PullDiscussion,
  priorityNames,
  ThreadIssueRow,
  type ThreadPull,
} from "./post-issue-panel";
import { keepDraftFocus, useHold } from "./press";
import { PrivateBadge } from "./private-badge";
import { PublicationShortcut } from "./private-publication";
import { visibleTo } from "./private-threads";
import { processingRecording } from "./transcription";
import { SpeakerFace, showTranscript } from "./transcription-dialog";
import { isRecordingPlaceholder } from "./transcription-model";
import { Status, TranscriptBadge } from "./transcription-status";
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
const threadTime = new Intl.DateTimeFormat("en-US", {
  month: "short",
  day: "numeric",
  hour: "numeric",
  minute: "2-digit",
});
type Author = Pick<
  Thread,
  | "authorId"
  | "authorAgent"
  | "authorCloudAgent"
  | "githubAuthor"
  | "transcription"
> & {
  speaker?: TranscriptionSpeaker;
};
type People = ReturnType<typeof usePeople>["people"];
function byline(post: Author, people: People) {
  const speaker = post.transcription?.turn?.speaker ?? post.speaker;
  if (speaker)
    return {
      name: speaker.name,
      url: speaker.memberId ? people.get(speaker.memberId)?.avatar : null,
    };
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
  const speaker = who.transcription?.turn?.speaker ?? who.speaker;
  if (speaker)
    return (
      <SpeakerFace
        speaker={speaker}
        size={size}
        url={people.get(speaker.memberId ?? "")?.avatar}
      />
    );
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
  onEdit?: (post: Thread) => void,
) {
  const { show } = useApp(),
    { people } = usePeople();
  const author = byline(post, people).name;
  return () =>
    show(
      `Message from ${author}`,
      <PostActions
        post={post}
        author={author}
        avatar={<Face who={post} people={people} size={32} />}
        channel={channel}
        onReply={onReply}
        onMarkUnread={onMarkUnread}
        onEdit={onEdit}
      />,
    );
}
function ReactionPeople({ id, emoji }: { id: string; emoji: string }) {
  const query = useRead(c.listReactions, { threadId: id }),
    { people } = usePeople();
  const { me } = useApp();
  const [selected, set] = useState(emoji);
  const panel = useId();
  const choices = query.data ?? [];
  const active = Math.max(
    0,
    choices.findIndex((v) => v.emoji === selected),
  );
  const list = choices[active];
  return (
    <div className="m-reactors">
      <State query={query} empty={!list?.people?.length && "No reactions yet."}>
        <div
          className="m-reactor-filters"
          role="tablist"
          aria-label="Reactions"
        >
          {choices.map((r, index) => (
            <button
              key={r.emoji}
              type="button"
              role="tab"
              id={`${panel}-tab-${index}`}
              aria-selected={index === active}
              aria-controls={panel}
              tabIndex={index === active ? 0 : -1}
              onKeyDown={(event) => {
                const next = {
                  ArrowRight: index + 1,
                  ArrowLeft: index - 1,
                  Home: 0,
                  End: choices.length - 1,
                }[event.key];
                if (next === undefined) return;
                event.preventDefault();
                const target = (next + choices.length) % choices.length;
                const choice = choices[target];
                if (choice) {
                  document.getElementById(`${panel}-tab-${target}`)?.focus();
                  set(choice.emoji);
                }
              }}
              onClick={() => set(r.emoji)}
            >
              <span>{r.emoji}</span> {r.count}
            </button>
          ))}
        </div>
        <div
          role="tabpanel"
          id={panel}
          aria-labelledby={`${panel}-tab-${active}`}
          // biome-ignore lint/a11y/noNoninteractiveTabindex: Keyboard users need to reach this scrollable tab panel of names.
          tabIndex={0}
          key={list?.emoji}
        >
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
                  {!v.agent && v.memberId === me.member.id && (
                    <small>You</small>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      </State>
    </div>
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
export function TranscriptMetadata({
  post,
  children,
}: {
  post?: Thread;
  children: ReactNode;
}) {
  const ui = useApp();
  if (
    !post ||
    !hasOriginalTranscript(post) ||
    !visibleTo(post, ui.me.member.id)
  )
    return children;
  return (
    <span className="m-source-meta">
      {children}
      <OriginalTranscriptButton onOpen={() => showTranscript(ui, post)} />
    </span>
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
        {writable && post.isPrivate && !post.transcription && (
          <PublicationShortcut post={post} />
        )}
      </div>
      <Problem error={reaction.error} />
    </>
  );
}
export function RowActions({
  post,
  unread,
  writable,
  people,
  open,
}: {
  post: Thread;
  unread: boolean;
  writable: boolean;
  people: People;
  open: () => void;
}) {
  const ui = useApp();
  const share = useShareThread(post);
  if (post.deletedAt || post.type === "activity") return null;
  const linked =
    (post.linkCounts?.draftPullRequests ?? 0) +
    (post.linkCounts?.openPullRequests ?? 0) +
    (post.linkCounts?.mergedPullRequests ?? 0);
  return (
    <div className="m-row-actions">
      <ThreadActions
        showLinks={false}
        reactions={{
          count: post.reactions.reduce((sum, group) => sum + group.count, 0),
          emojis: post.reactions.map(({ emoji }) => emoji),
          people: [],
        }}
        replies={{
          count: post.replyCount,
          people: replyIdentities(post).map(({ id, local, author: who }) => {
            if (local)
              return { id, name: who.authorAgent || "Agent", isAgent: true };
            const cloud = who.authorCloudAgent;
            if (cloud)
              return {
                id,
                name: who.authorAgent || "Agent",
                cloudAgent: {
                  service: cloudAgentServiceNames[cloud.service],
                  connectedBy: people.get(who.authorId ?? "")?.name ?? "Member",
                  disconnected: cloud.disconnected,
                },
              };
            const { name, url } = byline({ ...who, authorAgent: null }, people);
            return {
              id,
              name,
              avatarSrc: url ?? who.githubAuthor?.avatarUrl ?? undefined,
              unknownSpeaker:
                !!who.speaker &&
                !who.speaker.memberId &&
                unknownSpeakerName(name),
              isGitHub: !!who.githubAuthor && !who.authorId,
            };
          }),
        }}
        unreadReplies={unread}
        shares={post.shareCount}
        isPrivate={post.isPrivate}
        canShare={!post.dataReviewDiscussion}
        onAction={(action) => {
          if (action === "share") return share();
          if (!writable) return open();
          if (action === "reply")
            ui.go({ kind: "thread", id: post.id, reply: true });
          if (action === "react")
            ui.show("Add reaction", <PickReaction post={post} />, {
              large: true,
            });
        }}
      />
      {linked > 0 && (
        <button
          type="button"
          aria-label={`Pull requests ${linked}`}
          onClick={open}
        >
          <GitPullRequestIcon size={15} />
          {linked}
        </button>
      )}
    </div>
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
  const ui = useApp();
  const { people } = usePeople();
  if (list && ui.route.kind === "thread")
    return <ThreadIssueRow issue={issue} open={open} />;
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
            statusNames[issue.status],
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
  parent,
}: {
  post: Thread;
  open: () => void;
  root: boolean;
  parent?: boolean;
}) {
  const state = useRead(issueCommands.get, { threadId: post.id });
  const { people } = usePeople();
  const issue = state.data;
  if (!state.isSuccess || !issue || issue.threadId !== post.id) return null;
  if (root) return <IssuePanel issue={issue} />;
  if (parent) return <ParentIssue issue={issue} open={open} />;
  const owner = issue.assigneeId ? people.get(issue.assigneeId) : undefined;
  const Status =
    issue.status === "in_progress" && issue.pullRequest === "draft"
      ? GitPullRequestDraftIcon
      : issue.status === "completed" && issue.pullRequest === "merged"
        ? GitMergeIcon
        : statusIcons[issue.status];
  const ready = issue.status === "need_review" && issue.pullRequest === "open";
  const due = issueDue(issue);
  const Calendar = due?.tone === "overdue" ? CalendarXIcon : CalendarIcon;
  const title = issue.titlePending ? "Generating title…" : issue.title;
  const avatar = owner && (
    <Avatar size={20} name={owner.name} url={owner.avatar} />
  );
  return (
    <button
      type="button"
      className="m-post-issue"
      onClick={open}
      aria-label={[
        "Open issue",
        issue.identifier,
        title,
        priorityNames[issue.priority],
        statusNames[issue.status],
        owner?.name,
        due?.spoken,
      ]
        .filter(Boolean)
        .join(", ")}
    >
      <span className="m-issue-id">
        <PriorityMark value={issue.priority} />
        <Status
          aria-hidden
          className={ready ? "m-issue-ready" : undefined}
          size={16}
        />
        <span className="m-issue-number">{issue.identifier}</span>
        {avatar}
        {due && (
          <span
            className={`f-badge${due.tone === "overdue" ? " red" : due.tone === "soon" ? " amber" : ""}`}
          >
            <Calendar size={12} aria-hidden />
            {due.label}
          </span>
        )}
      </span>
      <strong className={issue.titlePending ? "dim" : undefined}>
        {title}
      </strong>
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
        {post.body && !isRecordingPlaceholder(post) && (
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
  if (!visibleTo(post, ui.me.member.id)) return null;
  const open = () => ui.go({ kind: "thread", id: post.id, target }, true);
  return (
    <div className="m-parent-post" data-skip-read="">
      <button type="button" className="m-parent-link" onClick={open}>
        <Face who={post} people={people} size={32} />
        <span>
          <span className="m-parent-name">
            <strong>{byline(post, people).name}</strong>
            <time dateTime={when}>{timeFormat.format(new Date(when))}</time>
            {post.isPrivate && <PrivateBadge />}
          </span>
          {(post.deletedAt || !isRecordingPlaceholder(post)) && (
            <span className="m-parent-excerpt">
              {post.deletedAt ? "Message deleted" : firstLine(post.body)}
            </span>
          )}
        </span>
      </button>
      {post.isIssue && !post.deletedAt && (
        <PostIssue post={post} open={open} root={false} parent />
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
  pullSummary?: ThreadPull;
  onMarkUnread?: () => void;
  onReply?: () => void;
  edits?: MessageEdits;
};

export function Post(props: PostProps) {
  const { me } = useApp();
  if (!visibleTo(props.post, me.member.id)) return null;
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
    props.edits?.begin,
  );
  const system = useAppleContext(
    post.isPrivate ? "Private" : "",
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
  pullSummary,
  issueIdentifier,
  onReply,
  onMarkUnread,
  edits,
  system,
}: PostProps & { system?: ReturnType<typeof useAppleContext> }) {
  const ui = useApp(),
    { people } = usePeople();
  const [expanded, expand] = useState(false);
  const { name } = byline(post, people);
  const deletion = useDeletion(post.id);
  const menu = () =>
    ui.show(
      `Message from ${name}`,
      <PostActions
        post={post}
        author={name}
        avatar={<Face who={post} people={people} size={32} />}
        issueIdentifier={issueIdentifier}
        onEdit={edits?.begin}
        channel={channel}
        onReply={onReply}
        onMarkUnread={onMarkUnread}
      />,
    );
  const hold = useHold(
    menu,
    "a,input,video,audio,textarea,select,button,pre,summary,.fr-context",
  );
  const when = post.publishedAt ?? post.createdAt;
  const open = () => {
    if (root) onReply?.();
    else ui.go({ kind: "thread", id: post.id });
  };
  const speaker = post.transcription?.turn?.speaker;
  const author = speaker ? speaker.memberId : post.authorId;
  const active = !post.deletedAt;
  if (!active) {
    return (
      <article
        className="m-post m-deleted-thread"
        data-post={post.id}
        data-skip-read=""
        data-root={root || undefined}
        data-apple-menu={system?.token}
        {...(root || appleUI ? {} : hold)}
      >
        {location && <div className="m-location">{location}</div>}
        <span aria-hidden>
          <Trash2Icon size={18} />
        </span>
        <div>
          {root ? (
            <p>This thread was deleted.</p>
          ) : (
            <button type="button" className="m-deleted-link" onClick={open}>
              This thread was deleted.
            </button>
          )}
        </div>
      </article>
    );
  }
  const writable =
    !channel?.archived &&
    (post.subChannel?.canPost ?? channel?.canPost) === true;
  const own = writable && canEdit(post, ui.me.member.id);
  const editing = own && edits?.editing === post.id;
  const processing = processingRecording(post);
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
  const content = (
    <div
      className="m-body"
      data-folded={(!root && !expanded && post.body.length > 900) || undefined}
    >
      {/* biome-ignore lint/a11y/noStaticElementInteractions: Rich text can contain its own links and controls. WebKit needs a direct click target to keep the first line separate from the timestamp. */}
      {/* biome-ignore lint/a11y/useKeyWithClickEvents: The adjacent Open thread button provides keyboard and screen reader access to the same action. */}
      <div
        onClick={
          root
            ? undefined
            : (e) => {
                const target = e.target;
                if (
                  !e.defaultPrevented &&
                  target instanceof Element &&
                  !target.closest(
                    "a,button,input,video,audio,summary,pre,code,table,details,select,[role=button],.fr-context",
                  ) &&
                  !window.getSelection()?.toString()
                )
                  open();
              }
        }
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
        <button type="button" className="m-more" onClick={() => expand(true)}>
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
            {processingRecording(source) && <TranscriptBadge />}
            <span className="m-ellipsis">
              {source.location} · {postDate(source.postedAt)}
            </span>
          </small>
          {!isRecordingPlaceholder(source) && (
            <span className="m-share-snippet">{firstLine(source.body)}</span>
          )}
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
  );
  return (
    <article
      data-post={post.id}
      className="m-post"
      onPointerDownCapture={keepDraftFocus}
      onMouseDownCapture={keepDraftFocus}
      data-root={root || undefined}
      data-editing={editing || undefined}
      data-edit-saved={edits?.saved === post.id || undefined}
      tabIndex={edits?.saved === post.id ? -1 : undefined}
      data-removing={deletion?.pending || undefined}
      aria-busy={deletion?.pending || undefined}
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
              {post.parentFirstLine === "This thread was deleted." ? (
                "Replied to a deleted thread"
              ) : (
                <>
                  Replied to a thread:{" "}
                  <strong>
                    {post.parentFirstLine
                      ? firstLine(post.parentFirstLine)
                      : "Original message"}
                  </strong>
                </>
              )}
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
        <TranscriptMetadata post={post}>
          <button
            className="m-when"
            type="button"
            data-transcript={
              (!root && post.transcription?.status === "ready") || undefined
            }
            data-apple-trigger={root ? undefined : system?.token}
            onClick={(e) => {
              if (root) return open();
              // Otherwise the closing sheet restores the extended touch target
              // as a keyboard focus ring over the first line of speech.
              if (
                post.transcription?.status === "ready" &&
                document.documentElement.dataset.input === "touch" &&
                e.detail > 0
              )
                e.currentTarget.blur();
              if (system) {
                system.present(e.currentTarget);
                const draft = document.activeElement;
                if (
                  draft instanceof HTMLElement &&
                  draft.matches(".m-writing[contenteditable=true]")
                )
                  draft.blur();
              } else menu();
            }}
            aria-haspopup={root ? undefined : system ? "menu" : "dialog"}
            aria-label={
              root
                ? `Reply to ${name} at ${displayTime(when)}`
                : `Message actions for ${name}`
            }
            aria-description={displayTime(when)}
          >
            <time dateTime={when}>
              {(root ? threadTime : timeFormat).format(new Date(when))}
            </time>
            <span className="m-removing-time" aria-hidden>
              Deleting…
            </span>
            {!editing && !post.isPrivate && post.editedAt && (
              <small>(edited)</small>
            )}
          </button>
          {post.isPrivate && <PrivateBadge />}
        </TranscriptMetadata>
        {processing && <TranscriptBadge />}
        {editing && (
          <span className="m-edit-marker">
            <PencilIcon size={14} aria-hidden />
            Editing
          </span>
        )}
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
        {!root && post.type === "pr" && (
          <small className="m-flag">
            <GitPullRequestIcon size={14} /> Pull request
          </small>
        )}
        {processing ? (
          <>
            {post.body && !isRecordingPlaceholder(post) && content}
            <Status
              post={processing}
              recorder={post.authorId === ui.me.member.id}
            />
          </>
        ) : root && post.type === "pr" ? (
          <PullDiscussion post={post} summary={pullSummary}>
            {content}
          </PullDiscussion>
        ) : (
          content
        )}
        {post.isIssue && <PostIssue post={post} root={root} open={open} />}
        {root ? (
          (post.reactions.length > 0 || writable) && (
            <ReactionBar post={post} writable={writable} />
          )
        ) : (
          <RowActions
            post={post}
            writable={writable}
            people={people}
            unread={unread}
            open={open}
          />
        )}
        {deletion?.error && <DeleteFailure id={post.id} outcome={deletion} />}
      </div>
    </article>
  );
}
