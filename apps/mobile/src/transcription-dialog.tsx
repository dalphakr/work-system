import { useQuery, useQueryClient } from "@tanstack/react-query";
import { conversationCommands as c } from "@work-system/protocol/conversations";
import {
  transcriptionCommands as commands,
  type Transcript,
  type TranscriptionPost,
  type TranscriptionSpeaker,
  type TranscriptTurn,
} from "@work-system/protocol/transcriptions";
import {
  AudioLinesIcon,
  ChevronDownIcon,
  ChevronUpIcon,
  CornerDownRightIcon,
  FileTextIcon,
  LinkIcon,
  MessageCircleIcon,
  SearchIcon,
  UserRoundIcon,
  UserRoundPenIcon,
  XIcon,
} from "lucide-react";
import {
  createContext,
  type ReactNode,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  type Channel,
  type CommandInput,
  messageOf,
  refreshChat,
  type Thread,
  unavailable,
} from "./api";
import { threadUrl } from "./links";
import { readableBranch } from "./private-threads";
import {
  audioPrivacy,
  countLabel,
  duration,
  offset,
  recordingStart,
  restoreSpeaker,
  spokenTime,
  topicNames,
  transcriptMatches,
  unclearSpeech,
  unidentified,
  wallTime,
} from "./transcription";
import { Avatar, Loading, Problem } from "./ui";
import {
  useApp,
  useCopy,
  usePeople,
  useRead,
  useTask,
  type WorkspaceUI,
} from "./workspace";

type Change = CommandInput<typeof commands.identify>;
type Receipt = {
  message: string;
  undo: Change;
  threadId: string;
  entryId: number;
};
type Jump = { rootId: string; parentId: string; threadId: string };
const Actions = createContext<{
  receipt?: Receipt;
  save: (value?: Receipt) => void;
  jump?: Jump;
  reveal: (value?: Jump) => void;
} | null>(null);

export function TranscriptActions({ children }: { children: ReactNode }) {
  const ui = useApp();
  const [receipt, save] = useState<Receipt>();
  const [jump, reveal] = useState<Jump>();
  useEffect(() => {
    if (!receipt) return;
    const timer = setTimeout(() => save(undefined), 8000);
    return () => clearTimeout(timer);
  }, [receipt]);
  useLayoutEffect(() => {
    if (ui.route.kind !== "thread") {
      save(undefined);
      reveal(undefined);
    } else if (jump && ui.route.id !== jump.rootId) reveal(undefined);
  }, [ui.route, jump]);
  return (
    <Actions.Provider value={{ receipt, save, jump, reveal }}>
      {children}
    </Actions.Provider>
  );
}

export function useTranscriptActions() {
  const actions = useContext(Actions);
  if (!actions) throw new Error("No workspace is open.");
  return actions;
}

export function SpeakerNotice({ rootId }: { rootId?: string }) {
  const { receipt, save } = useTranscriptActions();
  const ui = useApp();
  const cache = useQueryClient();
  const task = useTask();
  if (!receipt || receipt.undo.rootId !== rootId) return null;
  return (
    <div className="tx-notice" role="status">
      <span>{task.error ? messageOf(task.error) : receipt.message}</span>
      <button
        type="button"
        className="tx-outline"
        disabled={task.pending}
        onClick={() =>
          task.run(async () => {
            const restored = await ui.api.call(commands.identify, receipt.undo);
            if (cache.getQueryState(transcriptKey(restored.rootId)))
              cache.setQueryData(transcriptKey(restored.rootId), restored);
            save(undefined);
            await refreshChat(cache);
          })
        }
      >
        Undo
      </button>
    </div>
  );
}

export function SpeakerFace({
  speaker,
  size = 32,
  url,
}: {
  speaker: TranscriptionSpeaker;
  size?: number;
  url?: string | null;
}) {
  if (speaker.memberId)
    return <Avatar size={size} name={speaker.name} url={url} />;
  return (
    <span
      className="tx-unlinked"
      aria-hidden
      style={{ width: size, height: size, fontSize: size === 20 ? 8 : 12 }}
    >
      {speaker.name.toLowerCase() === "unknown speaker" ? (
        <UserRoundIcon size={size >= 32 ? 16 : 12} />
      ) : unidentified(speaker) ? (
        speaker.name.split(" ").at(-1)
      ) : (
        speaker.name
          .trim()
          .split(/\s+/)
          .slice(0, 2)
          .map((word) => Array.from(word)[0])
          .join("")
          .toUpperCase()
      )}
    </span>
  );
}

export function Guest({ speaker }: { speaker: TranscriptionSpeaker }) {
  return !speaker.memberId && !unidentified(speaker) ? (
    <span className="tx-badge">Guest</span>
  ) : null;
}

type Mode = "view" | "search" | "identify";
export function showTranscript(
  ui: WorkspaceUI,
  post: Thread,
  mode: Mode = "view",
) {
  const record = post.transcription;
  if (
    post.deletedAt ||
    record?.status !== "ready" ||
    (mode === "identify" && !record.canManage)
  )
    return;
  ui.show(
    mode === "identify" ? "Change speaker" : "Original transcript",
    <TranscriptDialog
      rootId={record.rootId}
      mode={mode}
      selected={record.turn?.id}
    />,
  );
}

export function RecordingMenu({
  post,
  channel,
  onReply,
}: {
  post: Thread;
  channel?: Channel;
  onReply?: () => void;
}) {
  const ui = useApp();
  const copy = useCopy();
  const { people } = usePeople();
  const read = useRead(c.getThread, { threadId: post.id });
  const current = read.data?.thread ?? post;
  const record = current.transcription;
  const denied =
    unavailable(read.error) ||
    !!current.deletedAt ||
    record?.status !== "ready" ||
    record.rootId !== post.transcription?.rootId ||
    (read.data && !readableBranch(read.data, ui.me.member.id));
  useLayoutEffect(() => {
    if (denied) ui.close();
  }, [denied, ui]);
  if (denied || !record) return null;
  const turn = record.turn;
  const who = current.authorId ? people.get(current.authorId) : undefined;
  const name = turn?.speaker.name ?? who?.name ?? "Former member";
  const link = (
    <button
      type="button"
      onClick={() => {
        copy(threadUrl(ui.api.origin, current.id));
        ui.close();
      }}
    >
      <LinkIcon size={20} />
      Copy link
    </button>
  );
  return (
    <div className="tx-menu tx-sheet">
      <div>
        <div className="tx-head">
          {turn ? (
            <SpeakerFace
              speaker={turn.speaker}
              size={20}
              url={people.get(turn.speaker.memberId ?? "")?.avatar}
            />
          ) : (
            <Avatar name={name} url={who?.avatar} size={20} />
          )}
          <b>{name}</b>
          {turn && <Guest speaker={turn.speaker} />}
          <time>
            {turn
              ? spokenTime(record, turn.startMs)
              : wallTime(current.createdAt)}
          </time>
          {turn && <span className="tx-badge">Transcribed</span>}
        </div>
        <p>
          {current.body}
          {!turn && " · Recorded conversation"}
        </p>
        {turn && <small>{offset(turn.startMs)} into recording</small>}
      </div>
      {turn && (
        <>
          {channel?.canPost && !channel.archived && (
            <button
              type="button"
              onClick={() => {
                if (!onReply)
                  ui.go({ kind: "thread", id: current.id, reply: true });
                else {
                  ui.close();
                  requestAnimationFrame(onReply);
                }
              }}
            >
              <MessageCircleIcon size={20} />
              Reply
            </button>
          )}
          {link}
          <hr />
        </>
      )}
      <button type="button" onClick={() => showTranscript(ui, current)}>
        <FileTextIcon size={20} />
        View original transcript
      </button>
      {turn ? (
        <>
          {record.canManage && (
            <button
              type="button"
              onClick={() => showTranscript(ui, current, "identify")}
            >
              <UserRoundPenIcon size={20} />
              {unidentified(turn.speaker)
                ? "Identify speaker…"
                : "Change speaker…"}
            </button>
          )}
          <small>
            Transcribed from {who?.name ?? "a former member"}'s recording
          </small>
        </>
      ) : (
        <>
          <button
            type="button"
            onClick={() => showTranscript(ui, current, "search")}
          >
            <SearchIcon size={20} />
            Search transcript
          </button>
          {link}
        </>
      )}
    </div>
  );
}

const transcriptKey = (rootId: string) =>
  ["chat", commands.get.name, { rootId }] as const;

function TranscriptDialog({
  rootId,
  mode,
  selected,
}: {
  rootId: string;
  mode: Mode;
  selected?: string;
}) {
  const ui = useApp();
  const { people } = usePeople();
  const root = useRead(c.getThread, { threadId: rootId });
  const read = useQuery({
    queryKey: transcriptKey(rootId),
    queryFn: ({ signal }) => ui.api.call(commands.get, { rootId }, signal),
    gcTime: 0,
    staleTime: 0,
    refetchOnMount: "always",
  });
  const post = root.data?.thread;
  const meta = post?.transcription;
  const denied =
    unavailable(read.error) ||
    unavailable(root.error) ||
    (root.data &&
      (!readableBranch(root.data, ui.me.member.id) ||
        post?.deletedAt ||
        meta?.status !== "ready" ||
        meta.rootId !== rootId ||
        (mode === "identify" && !meta.canManage))) ||
    (read.data && read.data.rootId !== rootId);
  useLayoutEffect(() => {
    if (denied) ui.close();
  }, [denied, ui]);
  if (denied) return null;
  const error = read.error ?? root.error;
  if (error)
    return (
      <Problem
        error={error}
        retry={() => {
          void read.refetch();
          void root.refetch();
        }}
      />
    );
  if (!post || !meta || !read.data || !read.isFetchedAfterMount)
    return <Loading />;
  const recorder = people.get(post.authorId ?? "")?.name ?? "Former member";
  const turn = read.data.turns.find((t) => t.id === selected);
  if (mode === "identify") {
    if (!turn) return <p>This post is no longer available.</p>;
    return (
      <Identify
        transcript={read.data}
        turn={turn}
        recorder={recorder}
        record={meta}
      />
    );
  }
  return (
    <Original
      transcript={read.data}
      recorder={recorder}
      record={meta}
      selected={selected}
      search={mode === "search"}
    />
  );
}

function Highlight({ text, query }: { text: string; query: string }) {
  if (!query) return text;
  const lower = text.toLowerCase();
  const key = query.toLowerCase();
  const parts: ReactNode[] = [];
  let start = 0;
  let pos = lower.indexOf(key);
  while (pos >= 0) {
    parts.push(
      text.slice(start, pos),
      <mark key={pos}>{text.slice(pos, pos + query.length)}</mark>,
    );
    start = pos + query.length;
    pos = lower.indexOf(key, start);
  }
  parts.push(text.slice(start));
  return parts;
}

function TopicCaption({
  turn,
  topics,
}: {
  turn: TranscriptTurn;
  topics: Map<number, string>;
}) {
  const name = turn.topicTitle ?? topics.get(turn.topic);
  return (
    <small className="m-ellipsis tx-topic-name" title={name}>
      {name}
    </small>
  );
}

type OriginalProps = {
  transcript: Transcript;
  recorder: string;
  record: TranscriptionPost;
};
function Original({
  transcript,
  recorder,
  record,
  selected,
  search,
}: OriginalProps & {
  selected?: string;
  search: boolean;
}) {
  const ui = useApp();
  const { people } = usePeople();
  const { reveal } = useTranscriptActions();
  const start = recordingStart(record);
  const [value, setValue] = useState("");
  const [active, setActive] = useState(selected);
  const input = useRef<HTMLInputElement>(null);
  const current = useRef<HTMLLIElement>(null);
  const turns = useMemo(
    () => [...transcript.turns].sort((a, b) => a.startMs - b.startMs),
    [transcript.turns],
  );
  const topics = useMemo(() => topicNames(turns), [turns]);
  const query = value.trim();
  const matches = useMemo(
    () => transcriptMatches(turns, query),
    [turns, query],
  );
  const index = matches.findIndex((t) => t.id === active);
  useLayoutEffect(() => {
    if (search) input.current?.focus({ preventScroll: true });
  }, [search]);
  useLayoutEffect(() => {
    current.current?.scrollIntoView({ block: "center" });
  }, [active, query]);
  const step = (direction: number) => {
    if (!matches.length) return;
    const next =
      index === -1
        ? direction === 1
          ? 0
          : matches.length - 1
        : (matches.length + index + direction) % matches.length;
    setActive(matches[next]?.id);
  };
  const goToPost = (turn: TranscriptTurn) => {
    const parent = turns.find((t) => t.topic === turn.topic);
    if (!parent) return;
    const rootId = transcript.rootId;
    ui.close();
    reveal({ rootId, parentId: parent.threadId, threadId: turn.threadId });
    if (ui.route.kind !== "thread" || ui.route.id !== rootId)
      ui.go({ kind: "thread", id: rootId, target: parent.threadId });
  };
  return (
    <div className="tx-original tx-sheet">
      <SpeakerNotice rootId={transcript.rootId} />
      <div className="tx-title">
        <div>
          <h2>Original transcript</h2>
          <p>
            {transcript.title} ·{" "}
            {record.source === "file" ? "Imported by" : "Recorded by"}{" "}
            {recorder}
            {start && (
              <>
                {" "}
                ·{" "}
                {new Date(start).toLocaleString("en-US", {
                  dateStyle: "medium",
                  timeStyle: "short",
                })}
              </>
            )}{" "}
            · {duration(record.durationMs)}
          </p>
        </div>
        <button type="button" aria-label="Close" onClick={ui.close}>
          <XIcon size={16} />
        </button>
      </div>
      <div className="tx-search">
        <SearchIcon size={16} />
        <input
          type="search"
          aria-label="Search transcript"
          placeholder="Search transcript"
          autoComplete="off"
          ref={input}
          value={value}
          onChange={(e) => {
            setValue(e.target.value);
            setActive(transcriptMatches(turns, e.target.value)[0]?.id);
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.nativeEvent.isComposing) {
              e.preventDefault();
              step(e.shiftKey ? -1 : 1);
            }
          }}
        />
        {query && (
          <span aria-live="polite">
            {matches.length
              ? `${Math.max(1, index + 1)} of ${matches.length}`
              : "No matches"}
          </span>
        )}
        <button
          type="button"
          aria-label="Previous match"
          disabled={!matches.length}
          onClick={() => step(-1)}
        >
          <ChevronUpIcon size={16} />
        </button>
        <button
          type="button"
          aria-label="Next match"
          disabled={!matches.length}
          onClick={() => step(1)}
        >
          <ChevronDownIcon size={16} />
        </button>
      </div>
      <ol>
        {turns.map((turn) => (
          <li
            key={turn.id}
            data-active={active === turn.id || undefined}
            ref={active === turn.id ? current : undefined}
          >
            <button
              type="button"
              aria-label={`Select ${offset(turn.startMs)}`}
              aria-description={`${turn.speaker.name} · ${turn.topicTitle ?? topics.get(turn.topic)}. ${turn.text}`}
              aria-current={active === turn.id}
              onClick={() => setActive(turn.id)}
            >
              <time>{offset(turn.startMs)}</time>
              <span>
                <span className="tx-head">
                  <SpeakerFace
                    speaker={turn.speaker}
                    size={20}
                    url={people.get(turn.speaker.memberId ?? "")?.avatar}
                  />
                  <b>
                    <Highlight text={turn.speaker.name} query={query} />
                  </b>
                  <Guest speaker={turn.speaker} />
                  <TopicCaption turn={turn} topics={topics} />
                </span>
                <Highlight text={turn.text} query={query} />
                {turn.uncertain && <small>{unclearSpeech(turn.startMs)}</small>}
              </span>
            </button>
            {active === turn.id && (
              <button
                type="button"
                className="tx-go"
                onClick={() => goToPost(turn)}
              >
                Go to post
                <CornerDownRightIcon size={12} />
              </button>
            )}
          </li>
        ))}
      </ol>
      <div className="tx-help">
        <AudioLinesIcon size={14} />
        <span>
          {record.incomplete && "Part of this recording is missing. "}Recognized
          text before filler words were removed. {audioPrivacy}
        </span>
      </div>
    </div>
  );
}
function Identify({
  transcript,
  turn,
  recorder,
  record,
}: OriginalProps & { turn: TranscriptTurn }) {
  const { speaker } = turn;
  const ui = useApp();
  const members = usePeople();
  const task = useTask();
  const cache = useQueryClient();
  const { save } = useTranscriptActions();
  const { rootId, revision } = transcript;
  const [initial] = useState(revision);
  const [choice, choose] = useState<string>();
  const [guest, setGuest] = useState("");
  const topics = useMemo(
    () => topicNames(transcript.turns),
    [transcript.turns],
  );
  const unknown = unidentified(speaker);
  const same = transcript.turns.filter((t) => t.speaker.id === speaker.id);
  const [scope, setScope] = useState<Change["scope"]>(
    unknown || same.length === 1 ? "speaker" : "turn",
  );
  const all = scope === "speaker";
  const count = countLabel(all ? same.length : 1, "post");
  const changed = initial !== revision;
  const roster = [...members.people.values()].filter(
    (person) => person.active && person.id !== speaker.memberId,
  );
  const selected = roster.find((person) => person.id === choice);
  const name = (choice === "guest" ? guest.trim() : selected?.name) ?? "";
  const unlink = choice === "unlink";
  const valid = (unlink || !!name) && !task.pending && !changed;
  const guestInput = useRef<HTMLInputElement>(null);
  useLayoutEffect(() => {
    if (choice === "guest") {
      guestInput.current?.focus();
      guestInput.current?.scrollIntoView({ block: "nearest" });
    }
  }, [choice]);
  function submit() {
    if (!valid) return;
    task.run(async () => {
      const target = { rootId, turnId: turn.id, scope };
      const result = await ui.api.call(commands.identify, {
        ...target,
        revision,
        ...(unlink ? {} : selected ? { memberId: selected.id } : { name }),
      });
      const corrected = result.turns.find((row) => row.id === turn.id);
      if (corrected) {
        const newName = corrected.speaker.name;
        save({
          threadId: corrected.threadId,
          entryId: ui.entryId,
          message: `${speaker.name} is now ${newName}${choice === "guest" ? " (guest)" : ""} on ${count}.`,
          undo: {
            ...target,
            revision: result.revision,
            ...restoreSpeaker(speaker),
          },
        });
      }
      cache.setQueryData(transcriptKey(rootId), result);
      ui.close();
      await refreshChat(cache);
    });
  }
  const sameLabel = countLabel(same.length, "post");
  return (
    <div className="tx-identify tx-sheet">
      <div className="tx-title">
        <div>
          <h2>{unknown ? `Who is ${speaker.name}?` : "Change speaker"}</h2>
          <p>
            {unknown
              ? `Pick who said this. The name changes on ${count} and the matching transcript ${all && same.length > 1 ? "lines" : "line"} in this conversation only.`
              : "Pick who actually said this. The change applies to this conversation only."}
          </p>
        </div>
        <button type="button" aria-label="Close" onClick={ui.close}>
          <XIcon size={16} />
        </button>
      </div>
      <div className="tx-speakers">
        <div>
          <div className="tx-quote">
            <div className="tx-head">
              <SpeakerFace
                speaker={speaker}
                url={members.people.get(speaker.memberId ?? "")?.avatar}
                size={20}
              />
              <b>{speaker.name}</b>
              <span>
                {all ? `${sameLabel} in this conversation` : "Selected post"}
              </span>
            </div>
            {(all ? same : [turn]).map((row) => (
              <p key={row.id}>
                <time>{spokenTime(record, row.startMs)}</time>
                <span className="tx-quote-context">
                  <TopicCaption turn={row} topics={topics} />
                  {row.text}
                </span>
              </p>
            ))}
          </div>
          <div className="tx-help">
            <AudioLinesIcon size={14} />
            <span>
              Posts stay marked as transcribed from {recorder}'s recording and
              won't count as messages {name || "this person"} sent.
            </span>
          </div>
        </div>
        {same.length > 1 && (
          <fieldset>
            <legend>Apply to</legend>
            <div>
              <label>
                <input
                  type="radio"
                  name="scope"
                  checked={!all}
                  onChange={() => setScope("turn")}
                />
                Only this post<small>{offset(turn.startMs)}</small>
              </label>
              <label>
                <input
                  type="radio"
                  name="scope"
                  checked={all}
                  onChange={() => setScope("speaker")}
                />
                All {sameLabel} from {speaker.name}
                <small>This conversation</small>
              </label>
            </div>
          </fieldset>
        )}
        <fieldset>
          <legend>Speaker</legend>
          <Problem error={members.error} retry={() => void members.refetch()} />
          <div>
            {roster.map((person) => (
              <label key={person.id}>
                <input
                  type="radio"
                  name="who"
                  checked={choice === person.id}
                  onChange={() => choose(person.id)}
                />
                <Avatar size={24} name={person.name} url={person.avatar} />
                <span>
                  {person.name}
                  {person.id === ui.me.member.id && <small> (you)</small>}{" "}
                  {roster.some(
                    (other) =>
                      other.id !== person.id && other.name === person.name,
                  ) && <small>{person.email}</small>}
                </span>
              </label>
            ))}
            <label>
              <input
                type="radio"
                name="who"
                checked={choice === "guest"}
                onChange={() => choose("guest")}
              />
              <span className="tx-unlinked">
                <UserRoundIcon size={12} />
              </span>
              Someone outside the workspace
            </label>
            {!unknown && (
              <label>
                <input
                  type="radio"
                  name="who"
                  checked={unlink}
                  onChange={() => choose("unlink")}
                />
                Unlink speaker
              </label>
            )}
          </div>
          {choice === "guest" && (
            <input
              type="text"
              ref={guestInput}
              aria-label="Guest name"
              placeholder="Guest name"
              maxLength={80}
              value={guest}
              onChange={(event) => setGuest(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter" && !event.nativeEvent.isComposing)
                  submit();
              }}
            />
          )}
        </fieldset>
      </div>
      <div className="tx-confirm">
        {changed && (
          <span className="tx-error" role="alert">
            The transcript changed. Open it again before correcting the speaker.
          </span>
        )}
        <Problem error={task.error} />
        <button className="tx-outline" type="button" onClick={ui.close}>
          Cancel
        </button>
        <button
          className="tx-primary"
          type="button"
          disabled={!valid}
          onClick={submit}
        >
          Apply to {count}
        </button>
      </div>
    </div>
  );
}
