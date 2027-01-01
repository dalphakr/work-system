import type {
  LiveTurn,
  TranscriptionState,
} from "@work-system/protocol/transcription-client";
import {
  SpeechViewport,
  TranscriptToggle,
} from "@work-system/ui/patterns/transcription/speech-viewport";
import {
  EllipsisIcon,
  LockIcon,
  LockOpenIcon,
  PauseIcon,
  PenLineIcon,
  PlayIcon,
  SquareIcon,
  Trash2Icon,
  UserRoundIcon,
  UsersRoundIcon,
} from "lucide-react";
import { Fragment, useLayoutEffect, useRef, useState } from "react";
import { messageOf } from "./api";
import {
  exchange,
  fitExchange,
  inputLevel,
  liveCapture,
  offset,
  unclearSpeech,
  unidentified,
} from "./transcription";
import {
  applyRecordingAction,
  needsPhoneConsent,
  privacyLocked,
  protectStopGesture,
  type RecordingAction,
} from "./transcription-model";
import { PrivateConsent } from "./transcription-privacy";
import { useCapture, useClient } from "./transcription-session";
import { type Destination, Setup } from "./transcription-setup";
import { Avatar } from "./ui";
import { useApp, usePeople, useTask } from "./workspace";

type Props = Destination & { hasDraft: boolean; write: () => void };

function Timer({
  state,
  compact = false,
}: {
  state: TranscriptionState;
  compact?: boolean;
}) {
  const paused = state.phase === "paused";
  return (
    <span className="tx-timer" data-paused={paused || undefined}>
      <span aria-hidden="true" />
      {paused && compact ? "Paused" : offset(state.elapsedMs)}
    </span>
  );
}

function Words({ turn, text = turn.text }: { turn: LiveTurn; text?: string }) {
  if (!turn.interim) return text;
  const tail = text.split(" ");
  const latest = tail.splice(-3).join(" ");
  return (
    <>
      {tail.length > 0 && `${tail.join(" ")} `}
      <span className="tx-tentative">{latest}</span>
    </>
  );
}

function RecentMeasure({ state }: { state: TranscriptionState }) {
  const turns = exchange(state.turns);
  const last = turns.at(-1)?.text;
  const previous = turns.at(-2)?.text;
  const box = useRef<HTMLSpanElement>(null);
  const measure = useRef<HTMLSpanElement>(null);
  const [lines, setLines] = useState<string[]>([]);
  useLayoutEffect(() => {
    const area = box.current;
    const probe = measure.current;
    if (!area || !probe || !last) return;
    const resize = () => {
      if (!area.clientWidth) return;
      // Content changes the visible height. Only the CSS ceiling limits speech.
      const style = getComputedStyle(area);
      const next = fitExchange(
        last,
        previous,
        {
          maxHeight: Number.parseFloat(style.maxHeight),
          lineHeight: Number.parseFloat(style.lineHeight),
          gap: Number.parseFloat(style.getPropertyValue("--turn-gap")),
        },
        (trial) => {
          probe.textContent = trial;
          return probe.offsetHeight;
        },
      );
      probe.textContent = "";
      setLines((current) =>
        current.length === next.length &&
        current.every((text, index) => text === next[index])
          ? current
          : next,
      );
    };
    const observer = new ResizeObserver(resize);
    observer.observe(area);
    resize();
    return () => observer.disconnect();
  }, [last, previous]);
  return (
    <span ref={box} className="tx-recent">
      <span ref={measure} aria-hidden="true" className="tx-probe" />
      {!last &&
        (state.phase === "paused" ? "Nothing transcribed yet" : "Listening…")}
      {turns.map((turn, index) => (
        <span className="tx-speech" key={turn.id}>
          <b>{turn.speaker.name}</b>
          <Words turn={turn} text={lines[index]} />
        </span>
      ))}
    </span>
  );
}

function useRecordingActions(state: TranscriptionState) {
  const ui = useApp();
  const client = useClient();
  const task = useTask();
  const [prompt, setPrompt] = useState<{
    rootId: string;
    action: RecordingAction;
  }>();
  const open =
    prompt &&
    liveCapture(state) &&
    prompt.rootId === state.rootId &&
    needsPhoneConsent(state, prompt.action);
  useLayoutEffect(() => {
    if (prompt && !open) setPrompt(undefined);
  }, [prompt, open]);
  function request(action: RecordingAction) {
    const { rootId } = state;
    if (!rootId || task.pending) return;
    if (needsPhoneConsent(state, action)) setPrompt({ rootId, action });
    else task.run(() => applyRecordingAction(client, rootId, action));
  }
  function stop(event: React.MouseEvent<HTMLButtonElement>) {
    const { rootId } = state;
    if (!rootId || ui.api.lifetime.signal.aborted) return;
    if (needsPhoneConsent(state, "stop")) {
      request("stop");
      return;
    }
    protectStopGesture(event.nativeEvent);
    // Invoke Stop inside the gesture. A mutation queue or a closed sheet
    // must never delay the recorder's synchronous selection event.
    void applyRecordingAction(client, rootId, "stop").catch((error) => {
      if (!ui.api.lifetime.signal.aborted && !client.snapshot().error)
        ui.toast(messageOf(error));
    });
  }
  const consent = open && (
    <PrivateConsent
      cancel={() => setPrompt(undefined)}
      allow={() => {
        setPrompt(undefined);
        task.run(() =>
          applyRecordingAction(client, prompt.rootId, prompt.action, true),
        );
      }}
    />
  );
  return { task, request, stop, consent };
}

function StopOptions({ channel }: Destination) {
  const client = useClient();
  const state = useCapture();
  const ui = useApp();
  const { task, request, stop, consent } = useRecordingActions(state);
  const [discarding, setDiscarding] = useState(false);
  useLayoutEffect(() => {
    if (!liveCapture(state) || state.channelId !== channel.id) ui.close();
  }, [channel.id, state, ui]);
  const locked = privacyLocked(state);
  const AudienceIcon = locked || !state.isPrivate ? LockIcon : LockOpenIcon;
  const audienceLabel = locked
    ? "Private"
    : state.isPrivate
      ? "Make public"
      : "Make private";
  return (
    <div className="tx-stop tx-sheet">
      <button type="button" disabled={discarding} onClick={stop}>
        <SquareIcon fill="currentColor" aria-hidden />
        <span>Stop and post thread</span>
      </button>
      <hr />
      <button
        type="button"
        data-fixed={locked || undefined}
        disabled={task.pending || locked}
        aria-description={
          locked ? "Privacy cannot be changed for this recording." : undefined
        }
        onClick={() => request(state.isPrivate ? "public" : "private")}
      >
        <AudienceIcon aria-hidden />
        <span>{audienceLabel}</span>
      </button>
      <hr />
      <button
        type="button"
        className="tx-error"
        disabled={task.pending}
        onClick={() =>
          task.run(async () => {
            const current = client.snapshot();
            if (!liveCapture(current) || current.rootId !== state.rootId)
              return;
            setDiscarding(true);
            try {
              await client.discard();
              if (
                client.snapshot().phase === "idle" &&
                !ui.api.lifetime.signal.aborted
              )
                ui.toast("Transcript discarded. Nothing was posted.");
            } finally {
              setDiscarding(false);
            }
          })
        }
      >
        <Trash2Icon aria-hidden />
        <span>
          Discard transcript
          <small>
            {discarding
              ? "Waiting for confirmation…"
              : state.source === "mac"
                ? "Discard the recording on your Mac"
                : "Nothing is posted"}
          </small>
        </span>
      </button>
      {(task.error || state.error) && (
        <span className="tx-error" role="alert">
          {task.error ? messageOf(task.error) : state.error}
        </span>
      )}
      {consent}
    </div>
  );
}

function InputLevel({ level, paused }: { level: number; paused: boolean }) {
  const value = inputLevel(level, paused);
  return (
    <span className="tx-level">
      <meter
        className="sr-only"
        aria-label="Input level"
        min={0}
        max={100}
        value={Math.round(value * 100)}
      />
      {[5, 12, 7, 9].map((peak) => (
        <i key={peak} style={{ height: 2 + Math.round(value * peak) }} />
      ))}
    </span>
  );
}

function LiveList({ state }: { state: TranscriptionState }) {
  const { people } = usePeople();
  const { me } = useApp();
  const paused = state.phase === "paused";
  return (
    <SpeechViewport className="tx-live-list">
      <div className="tx-live-rows">
        {state.turns.map((turn) => {
          const speaker = turn.speaker;
          const member =
            speaker.memberId === me.member.id
              ? me.member
              : people.get(speaker.memberId ?? "");
          return (
            <Fragment key={turn.id}>
              <div className="tx-live-row">
                {unidentified(speaker) ||
                (!speaker.memberId && speaker.id === "unknown") ? (
                  <span className="f-avatar" aria-hidden="true">
                    <UserRoundIcon size={16} />
                  </span>
                ) : (
                  <Avatar size={32} name={speaker.name} url={member?.avatar} />
                )}
                <div>
                  <div>
                    <b>{speaker.name}</b> <small>{offset(turn.startMs)}</small>
                  </div>
                  <Words turn={turn} />
                </div>
              </div>
              {turn.uncertain && (
                <div className="tx-live-note">
                  <span>
                    <UsersRoundIcon size={16} aria-hidden />
                  </span>
                  <span>{unclearSpeech(turn.startMs)}</span>
                </div>
              )}
            </Fragment>
          );
        })}
        {state.incomplete && <small>Part of this recording is missing.</small>}
        {paused ? (
          <div className="tx-pause-rule">
            Paused at {offset(state.elapsedMs)}
          </div>
        ) : (
          !state.turns.at(-1)?.interim &&
          state.phase === "recording" && <small>Listening…</small>
        )}
      </div>
    </SpeechViewport>
  );
}

export function LivePanel({
  expanded,
  ...props
}: Props & { expanded?: boolean }) {
  const ui = useApp();
  const client = useClient();
  const state = useCapture();
  const { task, stop, consent } = useRecordingActions(state);
  const { channel, hasDraft, write } = props;
  const paused = state.phase === "paused";
  const eligible = state.channelId === channel.id && liveCapture(state);
  useLayoutEffect(() => {
    if (expanded && !eligible) ui.close();
  }, [expanded, eligible, ui]);
  if (!eligible) return null;
  const pause = state.cannotResume ? null : (
    <button
      className="tx-round"
      type="button"
      aria-label={paused ? "Resume" : "Pause"}
      data-resume={paused || undefined}
      disabled={task.pending}
      onClick={() =>
        task.run(() => (paused ? client.resume() : client.pause()))
      }
    >
      {paused ? <PlayIcon size={20} /> : <PauseIcon size={20} />}
    </button>
  );
  const compose = (
    <button
      className="tx-round"
      type="button"
      aria-label="Write a message"
      onClick={() => {
        if (expanded) ui.close();
        write();
      }}
    >
      <PenLineIcon size={20} />
      {hasDraft && <span className="tx-draft-dot" />}
    </button>
  );
  const stopMenu = () =>
    ui.show("More options", <StopOptions {...props} />, { nested: expanded });
  const expand = () =>
    ui.show("Live transcript", <LivePanel {...props} expanded />, {
      grab: <TranscriptToggle expanded onToggle={ui.close} />,
    });
  const source =
    state.source === "mac"
      ? (state.macName ?? "Meeting on my Mac")
      : ui.api.platform === "ios"
        ? "iPhone microphone"
        : "Phone microphone";
  const error = task.error
    ? messageOf(task.error)
    : (state.error ??
      (state.cannotResume
        ? "Recording interrupted. Stop and post the captured speech or discard the transcript."
        : undefined));
  if (expanded)
    return (
      <div className="tx-expanded tx-sheet" data-paused={paused || undefined}>
        <div className="tx-title">
          <Timer state={state} />
          {state.source === "room" && state.level !== undefined && (
            <InputLevel level={state.level} paused={paused} />
          )}
          <small className="m-ellipsis">
            {paused && "Paused · "}
            {source}
          </small>
        </div>
        <LiveList state={state} />
        <div className="tx-footer">
          {error && (
            <span role="alert" className="tx-error">
              {error}
            </span>
          )}
          {state.isPrivate && (
            <small className="tx-private">
              <LockIcon size={14} aria-hidden />
              Private
            </small>
          )}
          <div className="tx-live-buttons">
            {pause}
            {compose}
            <button
              className="tx-round"
              type="button"
              aria-label="More options"
              onClick={stopMenu}
            >
              <EllipsisIcon size={20} />
            </button>
            <button
              type="button"
              className="tx-primary"
              disabled={task.pending}
              onClick={stop}
            >
              <SquareIcon size={12} fill="currentColor" />
              Stop
            </button>
          </div>
        </div>
        {consent}
      </div>
    );
  return (
    <div className="tx-live" data-paused={paused || undefined}>
      <div>
        <div className="tx-preview">
          <TranscriptToggle expanded={false} onToggle={expand} />
          <SpeechViewport
            preview={{
              expand,
              measure: state.turns.length <= 2 && (
                <RecentMeasure state={state} />
              ),
            }}
          >
            <div className="tx-recent">
              {!state.turns.length &&
                (paused ? "Nothing transcribed yet" : "Listening…")}
              {state.turns.map((turn) => (
                <span className="tx-speech" key={turn.id}>
                  <b>{turn.speaker.name}</b>
                  <Words turn={turn} />
                </span>
              ))}
            </div>
          </SpeechViewport>
        </div>
        {error && (
          <span role="alert" className="tx-error">
            {error}
          </span>
        )}
        <div className="tx-live-buttons">
          <div className="tx-live-status">
            <Timer state={state} compact />
            {state.isPrivate && (
              <span className="tx-badge">
                <LockIcon size={12} />
                Private
              </span>
            )}
          </div>
          <div className="tx-live-actions">
            {compose}
            {pause}
            <button
              type="button"
              className="tx-round"
              aria-label="More options"
              onClick={stopMenu}
            >
              <EllipsisIcon size={20} />
            </button>
            <button
              type="button"
              className="tx-round tx-finish"
              aria-label="Stop"
              disabled={task.pending}
              onClick={stop}
            >
              <SquareIcon size={20} fill="currentColor" />
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

export function CaptureStrip({
  showLive,
  destination,
}: {
  showLive: () => void;
  destination: Destination;
}) {
  const state = useCapture();
  const ui = useApp();
  const last = state.turns.at(-1);
  const waiting = state.phase === "requesting";
  return (
    <button
      type="button"
      className="tx-strip"
      aria-label={waiting ? "Waiting for your Mac" : "Show live transcript"}
      onClick={() => {
        if (waiting)
          ui.show(
            "Transcribe conversation",
            <Setup {...destination} privateDraft={state.isPrivate} />,
          );
        else showLive();
      }}
    >
      <Timer state={state} />
      {state.isPrivate && <LockIcon size={14} />}
      {state.error ? (
        <span className="tx-error" role="alert">
          {state.error}
        </span>
      ) : waiting ? (
        "Waiting for your Mac"
      ) : last ? (
        <>
          <b>{last.speaker.name}</b>
          <span className="tx-tail">
            <span>{last.text}</span>
          </span>
        </>
      ) : state.phase === "paused" ? (
        "Paused"
      ) : (
        "Listening…"
      )}
    </button>
  );
}
