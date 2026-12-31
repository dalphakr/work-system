import { useInfiniteQuery } from "@tanstack/react-query";
import type {
  TranscriptionPost,
  TranscriptionSpeaker,
} from "@work-system/protocol/transcriptions";
import {
  AudioLinesIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  EllipsisVerticalIcon,
  FileTextIcon,
  MessageCircleIcon,
} from "lucide-react";
import {
  createContext,
  type ReactNode,
  useContext,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { type Channel, type Thread, unavailable } from "./api";
import { PrivateBadge } from "./private-badge";
import { visibleTo } from "./private-threads";
import { replyPages, visibleReplies } from "./reply-pages";
import {
  countLabel,
  offset,
  recordingSpan,
  spokenTime,
  topicLabel,
  unclearSpeech,
  unidentified,
  wallTime,
} from "./transcription";
import {
  Guest,
  RecordingMenu,
  SpeakerFace,
  showTranscript,
  useTranscriptActions,
} from "./transcription-dialog";
import { Status } from "./transcription-status";
import { Avatar, Loading, Problem } from "./ui";
import { useApp, usePeople } from "./workspace";

export const RecordingRoot = createContext<Thread | undefined>(undefined);

export function RecordedAncestor({
  post,
  target,
}: {
  post: Thread;
  target: string;
}) {
  const ui = useApp();
  const { people } = usePeople();
  const speaker = post.transcription?.turn?.speaker;
  const member = people.get((speaker ? speaker.memberId : post.authorId) ?? "");
  const name = speaker?.name ?? member?.name ?? "Former member";
  if (!visibleTo(post, ui.me.member.id) || post.deletedAt) return null;
  return (
    <button
      className="tx-ancestor"
      data-skip-read=""
      type="button"
      onClick={() => ui.go({ kind: "thread", id: post.id, target }, true)}
    >
      {speaker ? (
        <SpeakerFace speaker={speaker} url={member?.avatar} />
      ) : (
        <Avatar name={name} url={member?.avatar} />
      )}
      <span>
        <span className="tx-head">
          <b>{name}</b>
          {speaker && <AudioLinesIcon size={14} />}
          <time>
            {post.transcription?.turn
              ? spokenTime(post.transcription, post.transcription.turn.startMs)
              : wallTime(post.createdAt)}
          </time>
        </span>
        <span>
          {post.body}
          {!speaker && " · Recorded conversation"}
        </span>
      </span>
    </button>
  );
}

export function RecordingCard({ post }: { post: Thread }) {
  const ui = useApp();
  const record = post.transcription;
  if (
    record?.status !== "ready" ||
    record.turn ||
    record.rootId !== post.id ||
    post.deletedAt ||
    !visibleTo(post, ui.me.member.id)
  )
    return null;
  return (
    <>
      <div className="tx-record">
        <AudioLinesIcon size={16} />
        <span>
          Recorded conversation
          <small>
            {recordingSpan(record)} ·{" "}
            {countLabel(record.speakerCount, "speaker")}
          </small>
        </span>
        <button type="button" onClick={() => showTranscript(ui, post)}>
          <FileTextIcon size={16} />
          Transcript
        </button>
      </div>
      {record.incomplete && <small>Part of this recording is missing.</small>}
    </>
  );
}

export function RecordedRow({
  post,
  record,
  focused,
  channel,
  actions,
  onReply,
  open,
  location,
}: {
  post: Thread;
  record: TranscriptionPost;
  focused: boolean;
  channel?: Channel;
  actions: ReactNode;
  onReply?: () => void;
  open: () => void;
  location?: ReactNode;
}) {
  const ui = useApp();
  const { people } = usePeople();
  const root = useContext(RecordingRoot);
  const { turn } = record;
  const speaker = turn?.speaker;
  const member = people.get((speaker ? speaker.memberId : post.authorId) ?? "");
  const name = speaker?.name ?? member?.name ?? "Former member";
  const clock = turn
    ? spokenTime(record, turn.startMs)
    : wallTime(post.createdAt);
  const show = () => showTranscript(ui, post);
  const faces: TranscriptionSpeaker[] = [];
  for (const author of post.replyAuthors ?? []) {
    const face =
      author.speaker ??
      (author.authorId
        ? {
            id: author.authorId,
            name: people.get(author.authorId)?.name ?? "Former member",
            memberId: author.authorId,
          }
        : undefined);
    if (face && !faces.some((row) => row.id === face.id)) faces.push(face);
    if (faces.length === 3) break;
  }
  const avatar = speaker ? (
    <SpeakerFace speaker={speaker} url={member?.avatar} />
  ) : (
    <Avatar name={name} url={member?.avatar} />
  );
  const head = (
    <div className="tx-head">
      {focused && avatar}
      <b>{name}</b>
      {turn ? (
        <>
          <Guest speaker={turn.speaker} />
          <button
            type="button"
            className="tx-time"
            aria-label={`Spoken at ${clock}. Open the original transcript at ${offset(turn.startMs)}`}
            onClick={show}
          >
            <AudioLinesIcon size={14} />
            {clock}
          </button>
          {focused && <span className="tx-badge">Transcribed</span>}
          {unidentified(turn.speaker) && record.canManage && (
            <button
              className="tx-outline"
              type="button"
              onClick={() => showTranscript(ui, post, "identify")}
            >
              Identify
            </button>
          )}
        </>
      ) : (
        <time>{clock}</time>
      )}
      {post.isPrivate && (focused || !root?.isPrivate) && <PrivateBadge />}
    </div>
  );
  return (
    <article
      className={focused ? "tx-focus" : "tx-row"}
      data-post={post.id}
      data-root={focused || undefined}
    >
      {!focused && avatar}
      <div>
        {location}
        {head}
        {focused ? (
          <p>
            {!turn && record.status !== "ready"
              ? "Transcribed conversation"
              : post.body}
          </p>
        ) : (
          <button type="button" className="tx-words" onClick={open}>
            {post.body}
          </button>
        )}
        {turn?.uncertain && <small>{unclearSpeech(turn.startMs)}</small>}
        {!turn &&
          (record.status === "ready" ? (
            <RecordingCard post={post} />
          ) : (
            <Status post={record} />
          ))}
        <div className="tx-engage">
          {actions}
          {!focused && (
            <button
              type="button"
              onClick={() =>
                ui.go({ kind: "thread", id: post.id, reply: !post.replyCount })
              }
              aria-label={
                post.replyCount
                  ? post.replyCount +
                    (post.replyCount === 1 ? " reply" : " replies")
                  : "Reply"
              }
            >
              {faces.map((face) => (
                <SpeakerFace
                  key={face.id}
                  speaker={face}
                  size={20}
                  url={people.get(face.memberId ?? "")?.avatar}
                />
              ))}
              {!faces.length && <MessageCircleIcon size={16} />}
              {!!post.replyCount && post.replyCount}
            </button>
          )}
        </div>
      </div>
      {!focused && (
        <button
          type="button"
          className="tx-more"
          aria-label={`More actions for ${name}`}
          onClick={() =>
            ui.show(
              "Message actions",
              <RecordingMenu post={post} channel={channel} onReply={onReply} />,
            )
          }
        >
          <EllipsisVerticalIcon size={16} />
        </button>
      )}
    </article>
  );
}

// A topic is a real first reply. Its branch uses the same authorized,
// cursor-paged list as a normal thread, including any later human replies.
export function Topic({
  head,
  number,
  render,
}: {
  head: Thread;
  number: number;
  render: (post: Thread) => ReactNode;
}) {
  const ui = useApp();
  const { jump, reveal } = useTranscriptActions();
  const target = jump?.parentId === head.id ? jump.threadId : undefined;
  const [folded, fold] = useState(false);
  const [anchor, setAnchor] = useState<string>();
  const wrap = useRef<HTMLDivElement>(null);
  const replies = useInfiniteQuery({
    ...replyPages(ui.api, head.id, anchor),
    enabled:
      !folded && (head.replyCount > 0 || (!!target && target !== head.id)),
  });
  const children = visibleReplies(replies.data?.pages).filter(
    (post) =>
      post.channelId === head.channelId &&
      post.parentThreadId === head.id &&
      visibleTo(post, ui.me.member.id) &&
      (head.isPrivate ? post.isPrivate : !post.isPrivate),
  );
  const count = Math.max(head.replyCount, children.length) + 1;
  const title = topicLabel(head.transcription?.turn, number);
  const childIndex = children.findIndex((post) => post.id === target);
  useLayoutEffect(() => {
    if (!target) return;
    if (folded) {
      fold(false);
      return;
    }
    if (target !== head.id && childIndex < 0) {
      if (anchor !== target) setAnchor(target);
      else if (!replies.isPending && !replies.isFetching) {
        reveal(undefined);
        ui.go({ kind: "thread", id: target });
      }
      return;
    }
    const row = wrap.current?.querySelector<HTMLElement>(
      `[data-post="${CSS.escape(target)}"]`,
    );
    if (!row) return;
    const frame = requestAnimationFrame(() => {
      const passage = row.closest<HTMLElement>(".tx-child") ?? row;
      passage.scrollIntoView({
        block: "center",
        behavior: matchMedia("(prefers-reduced-motion: reduce)").matches
          ? "instant"
          : "smooth",
      });
      passage.animate(
        [
          { backgroundColor: "var(--tx-flash)" },
          { backgroundColor: "var(--tx-flash)", offset: 0.7 },
          { backgroundColor: "transparent" },
        ],
        { duration: 2000 },
      );
      reveal(undefined);
    });
    return () => cancelAnimationFrame(frame);
  }, [
    target,
    anchor,
    childIndex,
    folded,
    replies.isPending,
    replies.isFetching,
    head.id,
    reveal,
    ui,
  ]);
  const denied = unavailable(replies.error);
  let previous = head.transcription?.turn?.startMs ?? 0;
  const loading = !folded && head.replyCount > 0 && replies.isPending;
  return (
    <div className="tx-topic" ref={wrap} aria-busy={loading || undefined}>
      <div>
        <button
          type="button"
          aria-expanded={!folded}
          aria-label={`${title}, ${countLabel(count, "post")}`}
          title={title}
          onClick={() => fold(!folded)}
        >
          <span className="m-ellipsis tx-topic-name">{title}</span>
          <span className="tx-topic-count">{count}</span>
          {folded ? (
            <ChevronRightIcon size={14} />
          ) : (
            <ChevronDownIcon size={14} />
          )}
        </button>
      </div>
      {!folded && (
        <>
          <div
            className="tx-head-post"
            data-branch={!!children.length || undefined}
          >
            {render(head)}
          </div>
          {loading && <Loading />}
          <Problem error={replies.error} retry={() => void replies.refetch()} />
          {replies.hasNextPage && (
            <button
              type="button"
              disabled={replies.isFetching}
              onClick={() => void replies.fetchNextPage()}
            >
              Earlier replies
            </button>
          )}
          {!denied &&
            children.map((child, i) => {
              const at = child.transcription?.turn?.startMs;
              const gap =
                at !== undefined ? Math.floor((at - previous) / 60000) : 0;
              if (at !== undefined) previous = at;
              return (
                <div
                  data-skip-read=""
                  key={child.id}
                  className="tx-child"
                  data-last={i === children.length - 1 || undefined}
                  data-gap={gap >= 5 || undefined}
                >
                  {gap >= 5 && <span>{gap} min later</span>}
                  {render(child)}
                </div>
              );
            })}
          {replies.hasPreviousPage && (
            <button
              type="button"
              disabled={replies.isFetching}
              onClick={() => void replies.fetchPreviousPage()}
            >
              Later replies
            </button>
          )}
        </>
      )}
    </div>
  );
}
