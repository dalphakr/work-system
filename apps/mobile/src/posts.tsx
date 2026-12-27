import {
  conversationCommands as c,
  type ThreadReaction,
} from "@work-system/protocol/conversations";
import { type Issue, issueCommands } from "@work-system/protocol/projects";
import {
  BookmarkCheckIcon,
  BookmarkIcon,
  BotIcon,
  CalendarIcon,
  EllipsisIcon,
  ForwardIcon,
  GitPullRequestIcon,
  LayersIcon,
  ListTodoIcon,
  MessageCircleIcon,
  SendIcon,
  SmilePlusIcon,
} from "lucide-react";
import { type ReactNode, useState } from "react";
import {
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
import { displayTime, firstLine, postDate } from "./navigation";
import { EditIssue } from "./post-issue";
import { useHold } from "./press";
import { Avatar, Group, IconButton, Problem, Row, State } from "./ui";
import { useApp, usePeople, useRead } from "./workspace";
import "./posts.css";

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
  size = 32,
}: {
  who: Author;
  people: People;
  size?: number;
}) {
  const author = byline(who, people);
  return who.authorAgent ? (
    <span className="m-avatar" style={{ width: size, height: size }}>
      <BotIcon size={Math.floor(size * 0.58)} />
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
  const list = query.data?.find((v) => v.emoji === emoji);
  return (
    <State query={query} empty={!list?.people?.length && "No reactions yet."}>
      <Group>
        {list?.people?.map((v) => {
          const member = people.get(v.memberId);
          const name = v.agent ?? member?.name ?? "Former member";
          return (
            <Row
              key={v.memberId + v.agent + v.reactedAt}
              label={name}
              prefix={
                <Avatar name={name} url={!v.agent ? member?.avatar : null} />
              }
              trail={<small>{postDate(v.reactedAt)}</small>}
              disabled={!!v.agent}
            />
          );
        })}
      </Group>
    </State>
  );
}
function Reaction({
  reaction,
  id,
  pending,
  toggle,
}: {
  reaction: ThreadReaction;
  id: string;
  pending: boolean;
  toggle: (emoji: string) => void;
}) {
  const { show } = useApp();
  const { emoji, mine, count } = reaction;
  const hold = useHold(() =>
    show(`${emoji} · ${count}`, <ReactionPeople emoji={emoji} id={id} />),
  );
  return (
    <button
      {...hold}
      type="button"
      aria-label={`${emoji} ${count}`}
      disabled={pending}
      aria-pressed={mine}
      onClick={() => toggle(emoji)}
    >
      <span>
        <span className="m-emoji">{emoji}</span>
        {count}
      </span>
    </button>
  );
}
function Actions({
  post,
  root,
  unread,
  people,
  open,
}: {
  post: Thread;
  root: boolean;
  unread: boolean;
  people: People;
  open: () => void;
}) {
  const ui = useApp(),
    reaction = useReaction(post);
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
      <div className="m-action-list">
        {post.reactions.map((r) => (
          <Reaction key={r.emoji} reaction={r} id={post.id} {...reaction} />
        ))}
        {(root || post.reactions.length > 0) && !post.deletedAt && (
          <button
            type="button"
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
        {replies && (
          <button
            type="button"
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
                          who.authorId ??
                          who.githubAuthor?.id ??
                          who.authorAgent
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
              {post.replyCount}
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
      <Problem error={reaction.error} />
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
function PostIssue({ post, open }: { post: Thread; open: () => void }) {
  const issue = useRead(issueCommands.get, { threadId: post.id });
  if (issue.isError || !issue.data || issue.data.isPrivate) return null;
  return <IssueRow issue={issue.data} open={open} />;
}

export function Post({
  post,
  channel,
  root = false,
  unread = false,
  location,
  onMarkUnread,
  onReply,
}: {
  post: Thread;
  channel?: Channel;
  root?: boolean;
  unread?: boolean;
  location?: ReactNode;
  onMarkUnread?: () => void;
  onReply?: () => void;
}) {
  const ui = useApp(),
    { people } = usePeople();
  const [expanded, expand] = useState(false);
  const menu = usePostMenu(post, channel, onReply, onMarkUnread);
  const { nativeGroups } = useMessageMenu(post, channel, onReply, onMarkUnread);
  const system = useAppleContext(byline(post, people).name, nativeGroups);
  const hold = useHold(
    menu,
    "a,input,video,audio,textarea,select,button,pre,summary",
  );
  if (post.isPrivate) return null;
  const { name } = byline(post, people);
  const when = post.publishedAt ?? post.createdAt;
  const open = () => {
    if (root) onReply?.();
    else ui.go({ kind: "thread", id: post.id });
  };
  const author = post.authorId;
  const active = !post.deletedAt;
  const own = canEdit(post, ui.me.member.id);
  if (post.type === "activity" && post.activity) {
    const names =
      post.activity.type === "added"
        ? post.activity.addedIds.map(
            (id) => people.get(id)?.name ?? "Former member",
          )
        : [];
    return (
      <div className="m-activity" data-skip-read="" data-post={post.id}>
        {name}{" "}
        {names.length ? `added ${names.join(", ")}` : "left the conversation"} ·{" "}
        {postDate(when)}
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
      data-apple-menu={system.token}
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
      {post.sendToChannel && post.parentThreadId && !root && (
        <button
          type="button"
          className="m-related"
          onClick={() =>
            post.parentThreadId &&
            ui.go({ kind: "thread", id: post.parentThreadId, target: post.id })
          }
        >
          <ForwardIcon size={14} />
          {post.parentFirstLine || "Original message"}
        </button>
      )}
      <div className="m-byline">
        {button}
        <button
          className="m-when"
          type="button"
          onClick={open}
          aria-label={
            (root ? "Reply to " : "Open thread by ") +
            name +
            " at " +
            displayTime(when)
          }
        >
          <time dateTime={when}>{postDate(when)}</time>
          {post.editedAt && active && <small>(edited)</small>}
        </button>
        {post.savedState &&
          (post.savedState === "saved" ? (
            <BookmarkIcon size={14} />
          ) : (
            <BookmarkCheckIcon size={14} />
          ))}
        {!root && (
          <IconButton
            data-apple-trigger={system.token}
            label={`Message actions for ${name}`}
            icon={EllipsisIcon}
            onClick={(e) =>
              appleUI ? system.present(e.currentTarget) : menu()
            }
          />
        )}
      </div>
      <div className="m-post-content">
        {post.viaPlugin && <small>via {post.viaPlugin}</small>}
        {post.authorAgent && author && people.has(author) && (
          <small>via {people.get(author)?.name}</small>
        )}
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
                <DocumentBody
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
                  {byline(source, people).name} · {source.location}
                </small>
                <span>{firstLine(source.body)}</span>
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
          people={people}
          unread={unread}
          open={open}
        />
      </div>
    </article>
  );
}
