import { useQueryClient } from "@tanstack/react-query";
import {
  type ConversationThread,
  conversationCommands,
} from "@work-system/protocol/conversations";
import {
  type Transcript,
  type TranscriptionSpeaker,
  type TranscriptTurn,
  transcriptionCommands,
} from "@work-system/protocol/transcriptions";
import { Badge } from "@work-system/ui/components/ui/badge";
import { Button } from "@work-system/ui/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogTitle,
} from "@work-system/ui/components/ui/dialog";
import {
  DropdownMenuItem,
  DropdownMenuSeparator,
} from "@work-system/ui/components/ui/dropdown-menu";
import {
  offset,
  postCount,
  recordingStart,
  spokenAt,
  unidentified,
  voiceIdentity,
} from "@work-system/ui/patterns/transcription/format";
import {
  AudioLines,
  FileText,
  Link,
  LoaderCircle,
  MessageCircle,
  Search,
  Undo2,
  UserRoundPen,
} from "lucide-react";
import {
  createContext,
  type ReactNode,
  useContext,
  useEffect,
  useRef,
  useState,
} from "react";
import { failureText, notifyFailure } from "../../../action-failure";
import type { ScreenProps } from "../../../feature";
import { useFrameToastManager } from "../../../frame-toast";
import { historyAccessChanged } from "../../../history-access";
import { key, subscribeConversationInvalidation, usePeople } from "../data";
import { postAuthor } from "../post-author";
import { accessDenied } from "../thread-context-access";
import { type Correction, Identify, Original } from "./dialogs";

type OpenMode = "original" | "search" | "identify";
type View = {
  rootId: string;
  channelId: string;
  mode: OpenMode;
  turnId?: string;
  identifying?: boolean;
};
type LastChange = {
  rootId: string;
  turnId: string;
  revision: number;
  before: TranscriptionSpeaker;
  scope: Correction["scope"];
};
type Destination = Pick<TranscriptTurn, "topic" | "threadId">;
type Reader = {
  open: (row: ConversationThread, mode: OpenMode) => void;
  restore: (row: ConversationThread) => void;
  change?: LastChange;
  jump?: Destination;
  recorder: (row: ConversationThread) => string;
};
const Context = createContext<Reader | undefined>(undefined);

export function useMeetingReader() {
  return useContext(Context);
}

export function TranscriptMenu({
  row,
  onCopy,
  onReply,
}: {
  row: ConversationThread;
  onCopy?: () => void;
  onReply?: () => void;
}) {
  const reader = useMeetingReader();
  const post = row.transcription;
  if (!reader || !post || row.deletedAt || post.status !== "ready") return null;
  const turn = post.turn;
  const last = reader.change;
  const revert =
    last &&
    last.rootId === post.rootId &&
    last.revision === post.revision &&
    turn?.id === last.turnId
      ? last.before
      : undefined;
  const copyLink = onCopy && (
    <DropdownMenuItem onClick={onCopy}>
      <Link />
      Copy link
    </DropdownMenuItem>
  );
  return (
    <>
      {turn && onCopy && (
        <>
          {onReply && (
            <DropdownMenuItem onClick={onReply}>
              <MessageCircle />
              Reply
            </DropdownMenuItem>
          )}
          {copyLink}
          <DropdownMenuSeparator />
        </>
      )}
      <DropdownMenuItem onClick={() => reader.open(row, "original")}>
        <FileText />
        <span>
          <span>View original transcript</span>
          {turn && (
            <span className="block text-xs text-muted-foreground">
              {offset(turn.startMs)} into recording
            </span>
          )}
        </span>
      </DropdownMenuItem>
      {!turn && (
        <DropdownMenuItem onClick={() => reader.open(row, "search")}>
          <Search />
          Search transcript
        </DropdownMenuItem>
      )}
      {turn && post.canManage && (
        <>
          <DropdownMenuItem onClick={() => reader.open(row, "identify")}>
            <UserRoundPen />
            {unidentified(turn.speaker)
              ? "Identify speaker…"
              : "Change speaker…"}
          </DropdownMenuItem>
          {(revert || !unidentified(turn.speaker)) && (
            <DropdownMenuItem onClick={() => reader.restore(row)}>
              <Undo2 />
              <span className="truncate">
                {revert ? `Revert to ${revert.name}` : "Unlink speaker"}
              </span>
            </DropdownMenuItem>
          )}
        </>
      )}
      {onCopy ? (
        turn ? (
          <div className="flex items-center gap-1.5 px-2 py-1.5 text-xs text-muted-foreground">
            <AudioLines className="size-3 shrink-0" />
            <span className="wrap-anywhere">
              Transcribed from {reader.recorder(row)}'s recording
            </span>
          </div>
        ) : (
          copyLink
        )
      ) : (
        <DropdownMenuSeparator />
      )}
    </>
  );
}

export function SpokenTime({
  row,
  start,
  focused,
  recorder,
}: {
  row: ConversationThread;
  start?: string;
  focused: boolean;
  recorder: string;
}) {
  const reader = useMeetingReader();
  const post = row.transcription;
  const turn = post?.turn;
  if (!turn || !post || !reader) return null;
  const time = spokenAt(post.recordedAt ?? start, turn.startMs);
  const unknown = unidentified(turn.speaker);
  return (
    <>
      {!turn.speaker.memberId && !unknown && (
        <Badge variant="secondary">Guest</Badge>
      )}
      <button
        type="button"
        className="relative inline-flex items-center gap-1 rounded text-sm text-muted-foreground hover:underline"
        data-transcript-turn={turn.id}
        aria-label={`Spoken at ${time}. Open the original transcript at ${offset(turn.startMs)}`}
        title={`${offset(turn.startMs)} into ${recorder}'s recording`}
        onClick={() => reader.open(row, "original")}
      >
        <AudioLines className="size-3.5" />
        {time}
      </button>
      {focused && <Badge variant="secondary">Transcribed</Badge>}
      {turn.uncertain && <Badge variant="secondary">Unclear speech</Badge>}
      {unknown && post.canManage && (
        <Button
          className="relative"
          size="xs"
          variant="outline"
          onClick={() => reader.open(row, "identify")}
        >
          Identify
        </Button>
      )}
    </>
  );
}

// Give the last reply enough scroll space to clear Undo, including a wrapped
// notice or the composer's floating context bar. Only move the owning pane.
export function fitCorrectionNotice(notice: HTMLDivElement | null) {
  const pane = notice?.closest<HTMLElement>("[data-conversation-thread]");
  const body = pane?.querySelector<HTMLElement>(
    '[data-slot="thread-screen-body"]',
  );
  const list = body?.querySelector<HTMLElement>('[data-slot="reply-list"]');
  const id = notice?.dataset.correctionTurn;
  if (!notice || !pane || !body || !list || !id) return;
  const post = body
    .querySelector(`[data-transcript-turn="${CSS.escape(id)}"]`)
    ?.closest("article");
  if (!post) return;
  const padding = list.style.paddingBottom;
  const scrollPadding = body.style.scrollPaddingBottom;
  let follow = true;
  const release = () => {
    follow = false;
  };
  const measure = () => {
    const bounds = body.getBoundingClientRect();
    if (!bounds.height || !post.isConnected) return;
    const controls = pane
      .querySelector('[data-slot="composer-context-area"]')
      ?.getBoundingClientRect();
    const edge = controls?.height
      ? Math.min(bounds.bottom, controls.top)
      : bounds.bottom;
    notice.style.bottom = `${Math.ceil(pane.getBoundingClientRect().bottom - edge) + 14}px`;
    const room =
      Math.ceil(bounds.bottom - notice.getBoundingClientRect().top) + 8;
    list.style.paddingBottom = `${room}px`;
    body.style.scrollPaddingBottom = `${room}px`;
    if (!follow) return;
    const tabs = list.contains(post)
      ? Number.parseFloat(body.style.getPropertyValue("--reply-tabs-height")) ||
        0
      : 0;
    const top = bounds.top + tabs;
    const bottom = bounds.bottom - room;
    const row = post.getBoundingClientRect();
    if (bottom <= top || !row.height) return;
    if (row.top < top || row.height > bottom - top)
      body.scrollTop += Math.floor(row.top - top);
    else if (row.bottom > bottom)
      body.scrollTop += Math.ceil(row.bottom - bottom);
  };
  const input = new AbortController();
  for (const event of ["wheel", "touchstart", "pointerdown", "keydown"]) {
    pane.addEventListener(event, release, {
      passive: true,
      capture: true,
      signal: input.signal,
    });
  }
  const observer = new ResizeObserver(measure);
  for (const target of [body, list, post, notice]) observer.observe(target);
  measure();
  return () => {
    input.abort();
    observer.disconnect();
    list.style.paddingBottom = padding;
    body.style.scrollPaddingBottom = scrollPadding;
  };
}

type Read = { transcript: Transcript; root: ConversationThread };
type Access = Pick<
  ScreenProps,
  "command" | "session" | "navigate" | "location"
>;
export function MeetingReader({
  p,
  children,
  showReplies,
  topics,
  loadEarlier,
}: {
  p: Access;
  children: ReactNode;
  showReplies?: () => void;
  topics?: readonly ConversationThread[];
  loadEarlier?: () => void;
}) {
  const cache = useQueryClient();
  const toast = useFrameToastManager();
  const [view, setView] = useState<View>();
  const [change, setChange] = useState<LastChange>();
  const [jump, setJump] = useState<Destination>();
  const [notice, setNotice] = useState<{ text: string; undo: LastChange }>();
  const busy = useRef(false);
  const people = usePeople(p);
  const { session, command } = p;
  const members = people.data?.members ?? [];
  const [read, setRead] = useState<Read>();
  const [failure, setFailure] = useState("");
  const [saving, setSaving] = useState(false);
  const [attempt, refresh] = useState(0);
  const request = useRef(0);
  const alive = useRef(false);
  const rootId = topics ? p.location.id : undefined;
  const replyId = p.location.replyId;
  // A cross-pane jump may point to an older page of a nested branch.
  useEffect(() => {
    if (!rootId || !replyId) return;
    const controller = new AbortController();
    void command(
      conversationCommands.getThread,
      { threadId: replyId },
      controller.signal,
    )
      .then(({ thread }) => {
        if (
          controller.signal.aborted ||
          thread.deletedAt ||
          thread.transcription?.rootId !== rootId
        )
          return;
        const turn = thread.transcription.turn;
        if (turn) setJump({ topic: turn.topic, threadId: turn.threadId });
      })
      .catch(() => {});
    return () => controller.abort();
  }, [command, rootId, replyId]);
  useEffect(() => {
    if (
      jump &&
      topics &&
      !topics.some((t) => t.transcription?.turn?.topic === jump.topic)
    )
      loadEarlier?.();
  }, [jump, topics, loadEarlier]);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      request.current++;
    };
  }, []);
  useEffect(() => {
    if (!notice) return;
    const timer = window.setTimeout(() => setNotice(undefined), 6000);
    return () => window.clearTimeout(timer);
  }, [notice]);
  useEffect(() => {
    if (!view && !change) return;
    let sequence = 0;
    const revoke = () => {
      sequence++;
      request.current++;
      setRead(undefined);
      setChange(undefined);
      setNotice(undefined);
      setView(undefined);
      setFailure("");
    };
    const controller = new AbortController();
    const load = async () => {
      if (!view) return;
      const current = ++sequence;
      try {
        const [transcript, { thread: root }] = await Promise.all([
          command(
            transcriptionCommands.get,
            { rootId: view.rootId },
            controller.signal,
          ),
          command(
            conversationCommands.getThread,
            { threadId: view.rootId },
            controller.signal,
          ),
        ]);
        if (controller.signal.aborted || current !== sequence || busy.current)
          return;
        if (
          root.deletedAt ||
          root.transcription?.status !== "ready" ||
          root.id !== transcript.rootId ||
          root.channelId !== view.channelId ||
          (view.mode === "identify" && !root.transcription.canManage)
        ) {
          setRead(undefined);
          setView(undefined);
          return;
        }
        setRead({ transcript, root });
        setFailure("");
      } catch (error) {
        if (controller.signal.aborted || current !== sequence || busy.current)
          return;
        setRead(undefined);
        setChange(undefined);
        setNotice(undefined);
        if (accessDenied(error)) {
          revoke();
          return;
        }
        setFailure(
          failureText("Couldn't read the original transcript.", error),
        );
      }
    };
    void load();
    const recheck = () => {
      if (!busy.current) void load();
    };
    const verifyAccess = () => {
      if (busy.current) return revoke();
      setRead(undefined);
      setChange(undefined);
      setNotice(undefined);
      recheck();
    };
    const unsubscribe = subscribeConversationInvalidation(session, (event) => {
      if (event.type === "thread.updated") {
        if (!event.threadId || event.threadId === view?.rootId) recheck();
        return;
      }
      if (
        event.type === "thread.deleted" &&
        event.threadId &&
        event.threadId !== view?.rootId &&
        event.threadId !== change?.rootId
      )
        return;
      if (
        !/^(thread\.deleted|connection\.closed|channel\.|member\.|projects\.)/.test(
          event.type,
        )
      )
        return;
      if (view && event.channelId && event.channelId !== view.channelId) return;
      if (
        event.memberId &&
        event.memberId !== session.member.id &&
        !event.threadId
      )
        return;
      if (
        event.type === "thread.deleted" ||
        event.type === "connection.closed" ||
        (event.type === "channel.memberLeft" &&
          event.memberId === session.member.id)
      )
        revoke();
      else verifyAccess();
    });
    window.addEventListener("focus", recheck);
    window.addEventListener(historyAccessChanged, verifyAccess);
    window.addEventListener("work-system:reconnected", verifyAccess);
    window.addEventListener("work-system:unauthenticated", revoke);
    window.addEventListener("offline", revoke);
    return () => {
      controller.abort();
      unsubscribe();
      window.removeEventListener("focus", recheck);
      window.removeEventListener(historyAccessChanged, verifyAccess);
      window.removeEventListener("work-system:reconnected", verifyAccess);
      window.removeEventListener("work-system:unauthenticated", revoke);
      window.removeEventListener("offline", revoke);
    };
  }, [view, command, session, attempt, change]);
  function close() {
    if (busy.current) return;
    setView(undefined);
    setRead(undefined);
    setFailure("");
  }
  function open(row: ConversationThread, mode: OpenMode) {
    const post = row.transcription;
    if (row.deletedAt || post?.status !== "ready" || busy.current) return;
    setRead(undefined);
    setFailure("");
    setNotice(undefined);
    setView({
      rootId: post.rootId,
      channelId: row.channelId,
      turnId: post.turn?.id,
      identifying: post.turn && unidentified(post.turn.speaker),
      mode,
    });
  }
  async function update(
    input: { rootId: string; turnId: string; revision: number } & Correction,
    before?: TranscriptionSpeaker,
  ) {
    if (busy.current) return;
    const current = ++request.current;
    busy.current = true;
    setSaving(true);
    setFailure("");
    try {
      const next = await command(transcriptionCommands.identify, input);
      void cache.invalidateQueries({ queryKey: key(p) });
      if (!alive.current || request.current !== current) return;
      setView(undefined);
      setRead(undefined);
      setNotice(undefined);
      setChange(undefined);
      const turn = next.turns.find((item) => item.id === input.turnId);
      if (turn && before) {
        const undo = {
          rootId: next.rootId,
          turnId: turn.id,
          scope: input.scope,
          revision: next.revision,
          before,
        };
        const count =
          input.scope === "turn"
            ? 1
            : next.turns.filter((t) => t.speaker.id === turn.speaker.id).length;
        setChange(undo);
        setNotice({
          text: `${before.name} is now ${turn.speaker.name}${input.name ? " (guest)" : ""} on ${postCount(count)}.`,
          undo,
        });
      }
    } catch (error) {
      if (!alive.current || request.current !== current) return;
      if (accessDenied(error)) {
        setView(undefined);
        setRead(undefined);
        setChange(undefined);
        setNotice(undefined);
      } else if (view)
        setFailure(failureText("Couldn't change the speaker.", error));
      else notifyFailure(toast, "Couldn't change the speaker.", error);
      void cache.invalidateQueries({ queryKey: key(p) });
    } finally {
      busy.current = false;
      setSaving(false);
    }
  }
  function undo(value: LastChange) {
    const { rootId, turnId, revision, scope, before } = value;
    void update({ rootId, turnId, revision, scope, ...voiceIdentity(before) });
  }
  function restore(row: ConversationThread) {
    const post = row.transcription;
    const turn = post?.turn;
    if (!turn || !post?.canManage) return;
    if (
      change &&
      change.rootId === post.rootId &&
      change.turnId === turn.id &&
      change.revision === post.revision
    )
      undo(change);
    else
      void update(
        {
          rootId: post.rootId,
          turnId: turn.id,
          revision: post.revision,
          scope: "turn",
        },
        turn.speaker,
      );
  }
  function goToPost(turn: TranscriptTurn) {
    if (!view) return;
    close();
    if (p.location.kind === "thread" && p.location.id === view.rootId) {
      showReplies?.();
      setJump({ topic: turn.topic, threadId: turn.threadId });
    } else
      p.navigate(
        {
          kind: "thread",
          id: view.rootId,
          replyId: turn.threadId,
          transcriptionChannelId: view.channelId,
        },
        { element: "thread" },
      );
  }
  const selected = read?.transcript.turns.find(
    (item) => item.id === view?.turnId,
  );
  const details = read
    ? {
        transcript: read.transcript,
        started: recordingStart(read.root.transcription?.recordedAt),
        imported: read.root.transcription?.source === "file",
        recorder: postAuthor(read.root, members, session.member).name,
        members,
      }
    : undefined;
  return (
    <Context.Provider
      value={{
        open,
        change,
        restore,
        jump,
        recorder: (row) =>
          postAuthor({ authorId: row.authorId }, members, session.member).name,
      }}
    >
      {children}
      {notice && (
        <div
          key={notice.undo.revision}
          ref={fitCorrectionNotice}
          data-correction-turn={notice.undo.turnId}
          role="status"
          className="absolute right-2 bottom-29 z-30 flex max-w-[calc(100%-1rem)] items-center gap-3 rounded-[10px] border border-input bg-popover px-3 py-2 text-[13px] shadow-sm"
        >
          <span className="wrap-anywhere">{notice.text}</span>
          <Button
            variant="outline"
            size="xs"
            onClick={() => undo(notice.undo)}
            disabled={saving}
          >
            Undo
          </Button>
        </div>
      )}
      {view && (
        <Dialog
          open
          onOpenChange={(value) => {
            if (!value) close();
          }}
        >
          <DialogContent className="max-h-[min(760px,calc(100dvh-2rem))] gap-0 overflow-hidden rounded-[14px] p-0 sm:max-w-140">
            {!read || !details ? (
              <div className="space-y-3 p-4">
                <DialogTitle>
                  {view.mode === "identify"
                    ? view.identifying
                      ? "Identify speaker"
                      : "Change speaker"
                    : "Original transcript"}
                </DialogTitle>
                {failure ? (
                  <>
                    <p role="alert">{failure}</p>
                    <Button
                      variant="outline"
                      onClick={() => {
                        setFailure("");
                        refresh((n) => n + 1);
                      }}
                    >
                      Try again
                    </Button>
                  </>
                ) : (
                  <LoaderCircle
                    className="size-4 animate-spin"
                    aria-label="Loading transcript"
                  />
                )}
              </div>
            ) : view.mode === "identify" && selected ? (
              <Identify
                key={read.transcript.revision}
                {...details}
                viewer={session.member.id}
                turn={selected}
                saving={saving}
                error={failure}
                onCancel={close}
                onSubmit={(value) =>
                  void update(
                    {
                      ...value,
                      rootId: read.transcript.rootId,
                      turnId: selected.id,
                      revision: read.transcript.revision,
                    },
                    selected.speaker,
                  )
                }
              />
            ) : (
              <Original
                {...details}
                durationMs={read.root.transcription?.durationMs ?? 0}
                incomplete={read.root.transcription?.incomplete}
                initial={view.turnId}
                focusSearch={view.mode === "search" || !view.turnId}
                onIdentify={
                  read.root.transcription?.canManage
                    ? (turn) =>
                        setView({
                          ...view,
                          mode: "identify",
                          turnId: turn.id,
                          identifying: true,
                        })
                    : undefined
                }
                onJump={goToPost}
              />
            )}
          </DialogContent>
        </Dialog>
      )}
    </Context.Provider>
  );
}
