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
import { Button } from "@work-system/ui/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogTitle,
} from "@work-system/ui/components/ui/dialog";
import { DropdownMenuItem } from "@work-system/ui/components/ui/dropdown-menu";
import {
  postCount,
  recordingStart,
  unidentified,
  voiceIdentity,
} from "@work-system/ui/patterns/transcription/format";
import {
  hasOriginalTranscript,
  OriginalTranscriptButton,
  originalTranscriptLabel,
} from "@work-system/ui/patterns/transcription/original-action";
import { FileText, LoaderCircle, Search, UserRoundPen } from "lucide-react";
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
import { isIPad } from "../../../ipad/platform";
import { key, subscribeConversationInvalidation, usePeople } from "../data";
import { postAuthor } from "../post-author";
import { accessDenied } from "../thread-context-access";
import {
  type Correction,
  Identify,
  Original,
  type OriginalPosition,
} from "./dialogs";
import { originalDestination, recordingRoot, topicPost } from "./native";

type OpenMode = "original" | "search" | "identify";
type View = {
  rootId: string;
  channelId: string;
  mode: OpenMode;
  trigger?: HTMLButtonElement;
  turnId?: string;
  identifying?: boolean;
  topicId?: string;
  topic?: number;
  position?: OriginalPosition;
};
type LastChange = {
  rootId: string;
  turnId: string;
  revision: number;
  before: TranscriptionSpeaker;
  scope: Correction["scope"];
};
type Reader = {
  memberId: string;
  open: (
    row: ConversationThread,
    mode: OpenMode,
    trigger?: HTMLButtonElement,
  ) => void;
};
const Context = createContext<Reader | undefined>(undefined);

function useReader(row: ConversationThread) {
  const reader = useContext(Context);
  if (
    !reader ||
    !hasOriginalTranscript(row) ||
    (row.isPrivate && row.authorId !== reader.memberId)
  )
    return;
  return reader;
}

export function TranscriptAction({
  row,
  showLinks = false,
}: {
  row: ConversationThread;
  showLinks?: boolean;
}) {
  const reader = useReader(row);
  if (!reader) return null;
  const hasLinks =
    showLinks && row.linkCounts && Object.values(row.linkCounts).some(Boolean);
  return (
    <OriginalTranscriptButton
      tooltipSide={isIPad() ? undefined : hasLinks ? "bottom" : "right"}
      onOpen={(trigger) => reader.open(row, "original", trigger)}
    />
  );
}

export function TranscriptMenu({ row }: { row: ConversationThread }) {
  const reader = useReader(row);
  const post = row.transcription;
  if (!reader || !post) return null;
  const root = recordingRoot(row);
  const turn = post.turn;
  return (
    <>
      <DropdownMenuItem onClick={() => reader.open(row, "original")}>
        <FileText aria-hidden />
        {originalTranscriptLabel}
      </DropdownMenuItem>
      {root && (
        <DropdownMenuItem onClick={() => reader.open(row, "search")}>
          <Search aria-hidden />
          Search transcript
        </DropdownMenuItem>
      )}
      {turn && post.canManage && (
        <DropdownMenuItem onClick={() => reader.open(row, "identify")}>
          <UserRoundPen aria-hidden />
          {unidentified(turn.speaker) ? "Identify speaker…" : "Change speaker…"}
        </DropdownMenuItem>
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
  const source = body.querySelector(
    `[data-transcript-turn="${CSS.escape(id)}"]`,
  );
  const post = source?.querySelector("article") ?? source?.closest("article");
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
    const tabBar = body
      .querySelector('[data-slot="root-post-section-tabs"] [role="tablist"]')
      ?.getBoundingClientRect();
    // A short list leaves space alongside the root's reactions. When the
    // tabs pin to the top, use the clear area above the composer instead.
    const aboveTabs =
      tabBar &&
      list.contains(post) &&
      tabBar.top > bounds.top + notice.offsetHeight + 12 &&
      tabBar.bottom < edge;
    const anchor = aboveTabs ? tabBar.top : edge;
    notice.style.bottom = `${Math.ceil(pane.getBoundingClientRect().bottom - anchor) + 12}px`;
    const room =
      Math.ceil(
        bounds.bottom - (aboveTabs ? edge : notice.getBoundingClientRect().top),
      ) + 8;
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
}: {
  p: Access;
  children: ReactNode;
}) {
  const cache = useQueryClient();
  const toast = useFrameToastManager();
  const [view, setView] = useState<View>();
  const [notice, setNotice] = useState<{ text: string; undo: LastChange }>();
  const change = notice?.undo;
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
  const navigation = useRef<AbortController | undefined>(undefined);
  const [jumping, setJumping] = useState(false);
  useEffect(() => () => navigation.current?.abort(), [view]);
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
      navigation.current?.abort();
      setRead(undefined);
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
          !recordingRoot(root) ||
          root.id !== view.rootId ||
          root.transcription?.status !== "ready" ||
          root.id !== transcript.rootId ||
          root.channelId !== view.channelId ||
          (root.isPrivate && root.authorId !== session.member.id) ||
          (view.mode === "identify" &&
            (!root.transcription.canManage ||
              !transcript.turns.some((t) => t.id === view.turnId)))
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
      navigation.current?.abort();
      setJumping(false);
      setRead(undefined);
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
    navigation.current?.abort();
    setView(undefined);
    setRead(undefined);
    setFailure("");
  }
  function open(
    row: ConversationThread,
    mode: OpenMode,
    trigger?: HTMLButtonElement,
  ) {
    const post = row.transcription;
    if (row.deletedAt || post?.status !== "ready" || busy.current) return;
    if (mode === "identify" && (!post.turn || !post.canManage)) return;
    setJumping(false);
    setRead(undefined);
    setFailure("");
    setNotice(undefined);
    setView({
      rootId: post.rootId,
      channelId: row.channelId,
      trigger,
      turnId: post.turn?.id,
      topicId: topicPost(row) ? row.id : undefined,
      topic: post.topic,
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
  async function goToPost(turn: TranscriptTurn) {
    if (!view || !read || jumping) return;
    const controller = new AbortController();
    navigation.current?.abort();
    navigation.current = controller;
    setJumping(true);
    setFailure("");
    try {
      const source = await command(
        conversationCommands.getThread,
        { threadId: turn.threadId },
        controller.signal,
      );
      if (controller.signal.aborted || !alive.current) return;
      const destination = originalDestination(read.root, turn, source);
      if (!destination) {
        setRead(undefined);
        setFailure("This post is no longer available.");
        return;
      }
      close();
      p.navigate(
        destination,
        p.location.kind === "thread" && p.location.id === destination.id
          ? { target: "current" }
          : { element: "thread" },
      );
    } catch (error) {
      if (controller.signal.aborted || !alive.current) return;
      if (accessDenied(error)) {
        setRead(undefined);
        close();
        return;
      }
      setFailure(failureText("Couldn't open this post.", error));
    } finally {
      if (navigation.current === controller && alive.current) setJumping(false);
    }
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
    <Context.Provider value={{ open, memberId: session.member.id }}>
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
          <DialogContent
            finalFocus={view.trigger ? () => view.trigger : undefined}
            className="max-h-[min(760px,calc(100dvh-2rem))] gap-0 overflow-hidden rounded-[14px] p-0 sm:max-w-140"
          >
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
                back={!!view.position}
                onCancel={() => {
                  if (!view.position) return close();
                  setFailure("");
                  setView({ ...view, mode: "original" });
                }}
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
                initial={
                  view.turnId ??
                  (view.topicId
                    ? read.transcript.turns.find(
                        (turn) =>
                          turn.topicThreadId === view.topicId ||
                          (!turn.topicThreadId && turn.topic === view.topic),
                      )?.id
                    : undefined)
                }
                position={view.position}
                jumping={jumping}
                error={failure}
                focusSearch={
                  view.mode === "search" || (!view.turnId && !view.topicId)
                }
                onIdentify={
                  read.root.transcription?.canManage
                    ? (turn, position) => {
                        setFailure("");
                        setView({
                          ...view,
                          mode: "identify",
                          turnId: turn.id,
                          identifying: unidentified(turn.speaker),
                          position,
                        });
                      }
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
